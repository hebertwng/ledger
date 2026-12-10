// DriveAdapter: o provedor "Google Drive". Os dados do grupo ficam num único arquivo JSON
// (controle-financeiro.json) no Drive de quem o criou, compartilhado pelo próprio Google Drive.
//
// Cumpre o contrato comum dos adaptadores (persistence.js) e oferece ao motor de sincronização
// (syncEngine.js) a interface "remote": getRevision / read / write.
//
// Importante: o app continua local-first. As telas gravam no LocalAdapter; o gerenciador
// (syncManager.js) leva as alterações para cá pelo motor de sincronização.
import { SyncError } from '../syncEngine.js';
import { buildSyncDocument, parseSyncDocument } from '../syncDocument.js';
import { revisionOf } from './driveApi.js';
import { DATA_STORES } from '../../storage/recordModel.js';
import { STORE_KEY_PATHS } from '../../storage/schema.js';

export const POLL_INTERVAL_MS = 15000;

const PARSE_ERRORS = { newerVersion: 'newerVersion', invalid: 'invalidRemote' };

// Pura: papel de quem está conectado, pelo que o Google informa sobre o arquivo.
export function roleOf(file) {
  if (file?.ownedByMe) return 'owner';
  return file?.capabilities?.canEdit ? 'editor' : 'viewer';
}

/**
 * @param {{ api: ReturnType<import('./driveApi.js').createDriveApi>, fileId: string,
 *   deviceId: string, now?: () => string, pollIntervalMs?: number,
 *   isActive?: () => boolean }} options
 *   isActive: a verificação periódica só roda quando devolve true (aba visível e online).
 */
export function createDriveAdapter({ api, fileId, deviceId, now = () => new Date().toISOString(), pollIntervalMs = POLL_INTERVAL_MS, isActive = () => true }) {
  let file = null;
  const timers = new Set();
  let status = { provider: 'drive', state: 'syncing', account: null, lastSyncAt: null, pendingCount: 0 };

  async function fetchFile() {
    const meta = await api.getFile(fileId);
    if (meta.trashed) throw new SyncError('notFound', 'O arquivo de sincronização está na lixeira do Google Drive.');
    file = meta;
    return meta;
  }

  const adapter = {
    provider: 'drive',

    // --- Interface "remote" do motor de sincronização ---------------------------------

    async getRevision() {
      const meta = await fetchFile();
      return { revision: revisionOf(meta), canEdit: meta.capabilities?.canEdit !== false };
    },

    // Metadados ANTES do conteúdo: se o arquivo mudar entre as duas leituras, a revisão guardada é
    // a mais antiga e o próximo ciclo apenas lê de novo — nunca o contrário (achar que está em dia).
    async read() {
      const meta = await fetchFile();
      const text = await api.download(fileId);
      const parsed = parseSyncDocument(text, { now: now() });
      if (!parsed.ok) {
        // Arquivo vazio (ex.: criado por fora do app): tratado como um documento sem registros.
        if (parsed.reason === 'empty') return { revision: revisionOf(meta), document: buildSyncDocument({}, { now: now(), deviceId: null }) };
        throw new SyncError(PARSE_ERRORS[parsed.reason] || 'invalidRemote', 'O arquivo do Google Drive não pôde ser lido.');
      }
      return { revision: revisionOf(meta), document: parsed.document };
    },

    async write(document) {
      const updated = await api.updateContent(fileId, JSON.stringify(document));
      file = updated;
      return { revision: revisionOf(updated), modifiedTime: updated.modifiedTime };
    },

    getFileInfo() {
      return file;
    },

    // --- Contrato comum ----------------------------------------------------------------

    async init() {
      await fetchFile();
    },

    async load(storeNames = DATA_STORES) {
      const { document } = await adapter.read();
      return Object.fromEntries(storeNames.map((name) => [name, document.stores[name] || []]));
    },

    // Grava um lote direto no arquivo (ler → aplicar → gravar). O app não usa: ele grava no
    // LocalAdapter e sincroniza pelo motor, que trata gravações concorrentes.
    async save(changes) {
      const { document } = await adapter.read();
      const stores = { ...document.stores };
      for (const change of changes) {
        const keyPath = STORE_KEY_PATHS[change.store] || 'id';
        const key = change.delete ? change.key : change.record[keyPath];
        const others = (stores[change.store] || []).filter((record) => record[keyPath] !== key);
        stores[change.store] = change.delete ? others : [...others, change.record];
      }
      await adapter.write(buildSyncDocument(stores, { now: now(), deviceId, members: document.members }));
    },

    // Verificação periódica: avisa quando a revisão do arquivo mudar (outro aparelho gravou).
    subscribe(callback) {
      let lastRevision = file ? revisionOf(file) : null;
      const timer = setInterval(async () => {
        if (!isActive()) return;
        try {
          const { revision } = await adapter.getRevision();
          if (revision !== lastRevision) {
            lastRevision = revision;
            callback(DATA_STORES);
          }
        } catch {
          // Erros aparecem na próxima sincronização; a verificação só observa.
        }
      }, pollIntervalMs);
      timers.add(timer);
      return () => {
        clearInterval(timer);
        timers.delete(timer);
      };
    },

    async disconnect() {
      for (const timer of timers) clearInterval(timer);
      timers.clear();
    },

    getStatus() {
      return status;
    },

    setStatus(next) {
      status = { ...status, ...next, provider: 'drive' };
    },
  };

  return adapter;
}
