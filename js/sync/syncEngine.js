// Motor de sincronização para provedores baseados em UM documento (Google Drive): ler o
// documento remoto → mesclar registro a registro com os dados locais → gravar o resultado
// localmente e, se houver diferença, de volta no provedor.
//
// Não conhece IndexedDB nem a API do Google: recebe "local" e "remote" prontos (injeção de
// dependência), o que permite testá-lo no Node com um Drive simulado.
//
//   local = {
//     load(storeNames)          → { [store]: registros[] }
//     applyRemote(changes)      grava [{ store, record }] / [{ store, key, delete: true }] SEM carimbo
//     listPendingOps()          → itens da outbox (alterações locais ainda não enviadas)
//     clearPendingOps(opIds)    remove esses itens da outbox
//     getSyncState()            → { lastRevision, lastSyncAt, clockSkewMs }
//     setSyncState(state)
//   }
//   remote = {
//     getRevision()             → { revision, canEdit }
//     read()                    → { revision, document }   (document já validado: parseSyncDocument)
//     write(document)           → { revision, modifiedTime }
//   }
//
// Gravação concorrente: o Google Drive não oferece "gravar só se ninguém gravou antes". Por isso,
// logo antes de gravar, o motor confere se a revisão remota ainda é a que ele leu; se mudou, o
// ciclo recomeça (ler → mesclar → gravar) com espera crescente. Se mesmo assim duas gravações se
// cruzarem, nenhum dado se perde: cada aparelho continua com os seus registros e, no ciclo
// seguinte, a mescla percebe o que faltou no arquivo e grava de novo (a mescla é determinística
// e não depende da ordem).
import { mergeStores, purgeTombstones } from './merge.js';
import { buildSyncDocument } from './syncDocument.js';
import { DATA_STORES } from '../storage/recordModel.js';
import { STORE_KEY_PATHS } from '../storage/schema.js';

export class SyncError extends Error {
  // code: 'conflict' | 'auth' | 'forbidden' | 'notFound' | 'rateLimit' | 'network' | 'server' | 'invalidRemote' | 'encrypted' | 'newerVersion'
  constructor(code, message, { cause, retryable = false } = {}) {
    super(message || code);
    this.name = 'SyncError';
    this.code = code;
    this.retryable = retryable;
    if (cause) this.cause = cause;
  }
}

const RETRYABLE_CODES = new Set(['conflict', 'rateLimit', 'server', 'network']);
const CLOCK_SKEW_WARNING_MS = 5 * 60 * 1000;

export function isClockSkewed(clockSkewMs) {
  return typeof clockSkewMs === 'number' && Math.abs(clockSkewMs) > CLOCK_SKEW_WARNING_MS;
}

// Espera antes da tentativa "attempt" (1, 2, 3...): 1 s, 2 s, 4 s... com uma pequena variação
// aleatória para dois aparelhos em conflito não tentarem de novo no mesmo instante.
export function backoffDelay(attempt, random = Math.random) {
  return Math.min(30000, 1000 * 2 ** (attempt - 1)) + Math.floor(random() * 250);
}

function countRecords(byStore) {
  return Object.values(byStore).reduce((sum, list) => sum + list.length, 0);
}

export function createSyncEngine({
  local,
  remote,
  deviceId,
  member = null,
  now = () => new Date().toISOString(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  maxAttempts = 4,
  storeNames = DATA_STORES,
  keyPaths = STORE_KEY_PATHS,
}) {
  let running = null;

  // rewrite: grava o arquivo mesmo sem diferença nos dados (ativar, trocar ou tirar a senha da
  // criptografia muda só a forma como ele é guardado).
  async function cycle({ force, rewrite = false }) {
    const state = (await local.getSyncState()) || {};
    const meta = await remote.getRevision();
    // A outbox é lida ANTES dos dados locais: o que for gravado depois fica para o próximo ciclo.
    const pending = await local.listPendingOps();
    const memberMissing = (doc) => member && !doc?.members?.[member.id];

    // Nada mudou no arquivo e nada a enviar (para um leitor, alterações locais nunca são enviadas).
    const nothingToSend = pending.length === 0 || meta.canEdit === false;
    if (!force && !rewrite && meta.revision === state.lastRevision && nothingToSend) {
      return { result: 'unchanged', pulled: 0, pushed: false };
    }

    const { revision: baseRevision, document } = await remote.read();
    const localStores = await local.load(storeNames);
    const { merged, toLocal, remoteChanged } = mergeStores(localStores, document.stores, storeNames, keyPaths);

    // Exclusões antigas e já sincronizadas saem de vez dos dois lados.
    let purgedCount = 0;
    const purgedChanges = [];
    for (const name of storeNames) {
      const kept = purgeTombstones(merged[name], { now: now(), lastConfirmedSyncAt: state.lastSyncAt });
      if (kept.length !== merged[name].length) {
        const keptIds = new Set(kept.map((record) => record[keyPaths[name] || 'id']));
        for (const record of merged[name]) {
          const key = record[keyPaths[name] || 'id'];
          if (!keptIds.has(key)) purgedChanges.push({ store: name, key, delete: true });
        }
        purgedCount += merged[name].length - kept.length;
        merged[name] = kept;
      }
    }

    const toLocalChanges = [];
    for (const name of storeNames) for (const record of toLocal[name]) toLocalChanges.push({ store: name, record });
    if (toLocalChanges.length || purgedChanges.length) await local.applyRemote([...toLocalChanges, ...purgedChanges]);

    const members = { ...(document.members || {}) };
    if (memberMissing(document)) members[member.id] = { ...member, joinedAt: member.joinedAt || now() };
    const needsWrite = rewrite || remoteChanged || purgedCount > 0 || memberMissing(document);

    // Sem permissão de edição (papel "leitor"): recebe as alterações dos outros, mas não envia as
    // suas — elas continuam na fila e só neste aparelho.
    if (meta.canEdit === false) {
      await local.setSyncState({ ...state, lastRevision: baseRevision, lastSyncAt: now() });
      return { result: 'readonly', pulled: toLocalChanges.length, pushed: false, pendingKept: pending.length };
    }

    let revision = baseRevision;
    let clockSkewMs = state.clockSkewMs ?? null;
    if (needsWrite) {
      const current = await remote.getRevision();
      if (current.revision !== baseRevision) throw new SyncError('conflict', 'O arquivo mudou durante a sincronização.', { retryable: true });
      const startedAt = now();
      const written = await remote.write(buildSyncDocument(merged, { now: startedAt, deviceId, members }));
      revision = written.revision;
      if (written.modifiedTime) clockSkewMs = Date.parse(startedAt) - Date.parse(written.modifiedTime);
    }

    if (pending.length) await local.clearPendingOps(pending.map((op) => op.opId));
    const syncedAt = now();
    await local.setSyncState({ ...state, lastRevision: revision, lastSyncAt: syncedAt, clockSkewMs });
    return { result: 'synced', pulled: countRecords(toLocal), pushed: needsWrite, purged: purgedCount, clockSkewMs };
  }

  // Uma sincronização por vez: chamadas durante um ciclo em andamento recebem o mesmo resultado.
  async function syncOnce({ force = false, rewrite = false } = {}) {
    // Uma regravação pedida durante outro ciclo espera ele terminar (não pode ser descartada).
    if (running && rewrite) await running.catch(() => {});
    if (running) return running;
    running = (async () => {
      for (let attempt = 1; ; attempt += 1) {
        try {
          return await cycle({ force: force || attempt > 1, rewrite });
        } catch (error) {
          const retryable = error?.retryable || RETRYABLE_CODES.has(error?.code);
          if (!retryable || attempt >= maxAttempts) throw error;
          await sleep(backoffDelay(attempt));
        }
      }
    })();
    try {
      return await running;
    } finally {
      running = null;
    }
  }

  return { syncOnce };
}
