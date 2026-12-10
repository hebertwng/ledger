// Peças da sincronização com o Google Drive: a configuração guardada, a situação mostrada na
// interface, a ligação com o armazenamento local, a cópia feita ao entrar num arquivo
// compartilhado e o modo somente leitura.
import { getLocalAdapter, publishStatus, SYNC_STATES } from '../storage/persistence.js';
import { DATA_STORES } from '../storage/recordModel.js';
import { setOutboxActive, setReadOnly } from '../core/database.js';
import { setCurrentUser } from '../core/auth.js';
import { setAppState, APP_STATES } from '../core/app-state.js';
import { createObservable } from '../utils/observable.js';

const CONFIG_KEY = 'ledger.sync.config';
export const SYNC_STATE_META_KEY = 'sync.state';
export const JOIN_BACKUP_META_KEY = 'backup.beforeSyncJoin';
export const MEMBER_COLORS = Object.freeze(['#2563eb', '#db2777', '#059669', '#d97706', '#7c3aed', '#0891b2', '#dc2626', '#4d7c0f']);

export const nowISO = () => new Date().toISOString();

// --- Configuração guardada (sem segredos: id do arquivo e conta, para reconectar) ----------

function isValidConfig(value) {
  if (!value || typeof value !== 'object') return false;
  if (value.provider === 'drive') return typeof value.fileId === 'string';
  return false;
}

export function readSyncConfig() {
  try {
    const value = JSON.parse(globalThis.localStorage?.getItem(CONFIG_KEY) || 'null');
    return isValidConfig(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeSyncConfig(config) {
  if (config) globalThis.localStorage?.setItem(CONFIG_KEY, JSON.stringify(config));
  else globalThis.localStorage?.removeItem(CONFIG_KEY);
}

export function isSyncConfigured() {
  return Boolean(readSyncConfig());
}

// Pura: cor estável para um membro, a partir do id.
export function memberColor(id) {
  let hash = 0;
  for (const char of String(id)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return MEMBER_COLORS[hash % MEMBER_COLORS.length];
}

// --- Situação mostrada na interface -------------------------------------------------------

const INITIAL_STATUS = Object.freeze({
  provider: 'local',
  state: SYNC_STATES.LOCAL,
  account: null,
  fileName: null,
  role: null,
  readOnly: false,
  lastSyncAt: null,
  pendingCount: 0,
  errorCode: null,
  clockSkewed: false,
});

let status = { ...INITIAL_STATUS };
let statusSink = null;
const remoteChanges = createObservable(0);

const APP_STATE_BY_SYNC_STATE = {
  [SYNC_STATES.LOCAL]: APP_STATES.LOCAL,
  [SYNC_STATES.SYNCED]: APP_STATES.AUTHENTICATED,
  [SYNC_STATES.SYNCING]: APP_STATES.SYNCING,
  [SYNC_STATES.OFFLINE]: APP_STATES.OFFLINE,
  [SYNC_STATES.ERROR]: APP_STATES.SYNC_ERROR,
};

// O adaptador remoto ativo recebe cada nova situação (getStatus() do contrato devolve ela).
export function setStatusSink(sink) {
  statusSink = sink;
}

export function setStatus(next) {
  status = { ...status, ...next };
  statusSink?.(status);
  // Aguardar o clique em Reconectar é a situação normal ao reabrir o app, não um erro.
  const needsReconnect = status.state === SYNC_STATES.ERROR && status.errorCode === 'auth';
  let appState = APP_STATE_BY_SYNC_STATE[status.state] || APP_STATES.LOCAL;
  if (needsReconnect) appState = APP_STATES.RECONNECT;
  else if (status.readOnly && status.state === SYNC_STATES.SYNCED) appState = APP_STATES.READ_ONLY;
  setAppState(appState);
  publishStatus();
}

export function resetStatus() {
  status = { ...INITIAL_STATUS };
  statusSink = null;
  setStatus({});
}

export function getSyncStatus() {
  return status;
}

// Avisa quando registros vindos de outro aparelho foram gravados aqui (a tela aberta deve ser
// redesenhada). O valor é a quantidade de registros recebidos.
export function onRemoteChanges(listener) {
  return remoteChanges.subscribe(listener);
}

export function emitRemoteChanges(count) {
  if (count > 0) remoteChanges.set(count);
}

export function isOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

export function isPageActive() {
  return isOnline() && (typeof document === 'undefined' || document.visibilityState !== 'hidden');
}

export function stateForError(error) {
  if (error?.code === 'network' || !isOnline()) return { state: SYNC_STATES.OFFLINE, errorCode: null };
  return { state: SYNC_STATES.ERROR, errorCode: error?.code || 'unknown' };
}

// --- Identidade e modo somente leitura ----------------------------------------------------

// Quem está usando (vai em createdBy/updatedBy) e se as alterações entram na fila de envio.
export function activateIdentity(member) {
  setCurrentUser({ uid: member.id, displayName: member.displayName, email: member.email });
  setOutboxActive(true);
}

/**
 * Papel "leitor": as telas não conseguem gravar (database.js recusa, com uma mensagem) e nada
 * entra na fila. Registros gerados automaticamente (parcelas, faturas) continuam permitidos,
 * para as telas funcionarem — eles são iguais em todos os aparelhos (D7) e nunca são enviados.
 */
export function applyReadOnly(readOnly) {
  setReadOnly(readOnly);
  setOutboxActive(!readOnly);
}

export function deactivateIdentity() {
  setReadOnly(false);
  setOutboxActive(false);
  setCurrentUser(null);
}

// --- Armazenamento local ------------------------------------------------------------------

// Interface "local" dos motores de sincronização. scopeId separa o estado salvo de cada arquivo
// ou grupo (trocar de arquivo não reaproveita a revisão do anterior).
export function createLocalSyncStore(scopeId) {
  const local = getLocalAdapter();
  return {
    load: (storeNames) => local.load(storeNames),
    get: (store, key) => local.get(store, key),
    // Registros vindos do provedor: gravados como vieram (sem carimbo e sem ir para a fila).
    applyRemote: (changes) => local.save(changes),
    listPendingOps: () => local.getAll('outbox'),
    clearPendingOps: (opIds) => local.save(opIds.map((opId) => ({ store: 'outbox', key: opId, delete: true }))),
    async getSyncState() {
      const record = await local.get('appMeta', SYNC_STATE_META_KEY);
      return record?.value?.scopeId === scopeId ? record.value : { scopeId };
    },
    setSyncState: (value) => local.save([{ store: 'appMeta', record: { key: SYNC_STATE_META_KEY, value: { ...value, scopeId } } }]),
  };
}

export async function countPending() {
  const ops = await getLocalAdapter().getAll('outbox');
  return new Set(ops.map((op) => `${op.store}:${op.key}`)).size;
}

/**
 * Entrar num grupo que já tem dados: os dados deste aparelho são SUBSTITUÍDOS pelos do grupo
 * (D14). Numa única transação: dados do grupo no lugar dos locais, cópia dos locais guardada na
 * appMeta, fila vazia e o estado da sincronização. Devolve quantos registros foram recebidos.
 */
export async function replaceLocalWithGroupData(remoteStores, { scopeId, syncState = {} }) {
  const local = getLocalAdapter();
  const now = nowISO();
  const current = await local.load([...DATA_STORES]);
  const meta = await local.getAll('appMeta');
  const keptMeta = meta.filter((record) => record.key !== JOIN_BACKUP_META_KEY && record.key !== SYNC_STATE_META_KEY);
  const backup = { key: JOIN_BACKUP_META_KEY, createdAt: now, backup: { format: 'ledger-backup', version: 2, exportedAt: now, stores: current } };
  const stateRecord = { key: SYNC_STATE_META_KEY, value: { ...syncState, scopeId, lastSyncAt: now } };
  const stores = Object.fromEntries(DATA_STORES.map((name) => [name, remoteStores[name] || []]));
  await local.replace([...DATA_STORES, 'outbox', 'appMeta'], { ...stores, outbox: [], appMeta: [...keptMeta, backup, stateRecord] });
  return DATA_STORES.reduce((sum, name) => sum + stores[name].length, 0);
}

export async function clearLocalSyncState() {
  const local = getLocalAdapter();
  await local.save([{ store: 'appMeta', key: SYNC_STATE_META_KEY, delete: true }]);
  await local.replace(['outbox'], {});
}

export async function getJoinBackup() {
  const record = await getLocalAdapter().get('appMeta', JOIN_BACKUP_META_KEY);
  return record?.backup || null;
}

export async function discardJoinBackup() {
  await getLocalAdapter().save([{ store: 'appMeta', key: JOIN_BACKUP_META_KEY, delete: true }]);
}
