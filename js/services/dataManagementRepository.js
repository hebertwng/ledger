import { STORE_NAMES, STORE_KEY_PATHS, readStores, replaceStores } from '../core/database.js';
import { getLocalAdapter } from '../storage/persistence.js';
import { SCHEMA_VERSION, DATA_STORES, migrateStores } from '../storage/recordModel.js';
import { readPreMigrationBackup } from '../storage/migrations.js';
import { nowISOTimestamp } from '../utils/dates.js';
import { readSyncConfig } from '../sync/syncShared.js';

// Com a sincronização ativa, substituir ou apagar os dados locais seria desfeito pela próxima
// mescla com o arquivo do grupo. A tela bloqueia os botões; isto protege qualquer outro caminho.
function assertNotSyncing() {
  if (readSyncConfig()) throw new Error('Desconecte a sincronização antes de restaurar ou apagar dados.');
}

export const BACKUP_FORMAT = 'ledger-backup';
// Formato do arquivo de cópia: 1 = antes da sincronização (registros sem rev/deleted);
// 2 = modelo mesclável (traz também schemaVersion). Os dois são aceitos na restauração —
// uma cópia no formato 1 é migrada automaticamente ao restaurar.
export const BACKUP_VERSION = 2;

// Coleções de movimentação: apagá-las zera lançamentos, séries (parcelas/recorrências),
// transferências e faturas, mas mantém espaço, contas, cartões, categorias e limites de gastos.
export const MOVEMENT_STORES = Object.freeze(['transactions', 'transactionSeries', 'transfers', 'invoices', 'auditLogs', 'outbox']);

// Preferências locais ligadas aos dados (não às escolhas de interface como tema e idioma).
const DATA_LINKED_STORAGE_PREFIXES = ['ledger.categoryIconsApplied.', 'ledger.overviewCollapsed', 'ledger.hideValues'];

// A cópia leva só as coleções de dados do usuário: outbox e appMeta são internas deste navegador
// (a appMeta guarda inclusive a cópia automática pré-migração, que não deve se acumular).
export async function buildBackup() {
  const stores = await readStores([...DATA_STORES]);
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, schemaVersion: SCHEMA_VERSION, exportedAt: nowISOTimestamp(), stores };
}

// Cópia automática feita antes de atualizar o formato dos dados (ou null se não houver).
export async function getPreMigrationBackup() {
  const record = await readPreMigrationBackup(getLocalAdapter());
  return record?.backup || null;
}

import { isValidBackupRecord, validateRecordCollections } from '../storage/recordValidation.js';

export { isValidBackupRecord };


// Pura: confere se um objeto lido de arquivo é uma cópia do LEDGER que dá para restaurar.
// Devolve { ok: true, stores } ou { ok: false, reason }.
export function validateBackup(data) {
  if (!data || typeof data !== 'object') return { ok: false, reason: 'invalidFile' };
  if (data.format !== BACKUP_FORMAT || typeof data.stores !== 'object' || data.stores === null) return { ok: false, reason: 'notLedger' };
  if (!Number.isInteger(data.version) || data.version < 1) return { ok: false, reason: 'invalidFile' };
  if (data.version > BACKUP_VERSION) return { ok: false, reason: 'newerVersion' };
  const stores = validateRecordCollections(data.stores, STORE_NAMES, STORE_KEY_PATHS);
  if (!stores) return { ok: false, reason: 'invalidFile' };
  if (!stores.spaces.length) return { ok: false, reason: 'empty' };
  return { ok: true, stores };
}

// Pura: resumo de uma cópia (para o usuário confirmar o que vai ser restaurado).
export function summarizeBackup(stores) {
  const live = (name) => (stores[name] || []).filter((record) => !record.deletedAt).length;
  return {
    accounts: live('accounts'),
    creditCards: live('creditCards'),
    categories: live('categories'),
    transactions: live('transactions'),
  };
}

// Restaura os dados do usuário. Registros de uma cópia antiga (formato 1) ganham os campos do
// modelo mesclável. A fila de envio (outbox) é esvaziada — ela se referia aos dados substituídos.
// A appMeta (versão do esquema, cópia pré-migração) é preservada.
export async function restoreBackup(stores) {
  assertNotSyncing();
  const migrated = migrateStores(stores, { now: nowISOTimestamp() });
  await replaceStores([...DATA_STORES, 'outbox'], migrated);
  clearDataLinkedStorage();
}

export async function deleteMovements() {
  assertNotSyncing();
  await replaceStores([...MOVEMENT_STORES]);
}

// Apaga tudo o que está gravado no navegador. Ao recarregar, o app cria de novo um espaço vazio
// com as categorias padrão — como numa primeira instalação.
export async function deleteAllData() {
  assertNotSyncing();
  await replaceStores([...STORE_NAMES]);
  clearDataLinkedStorage();
}

function clearDataLinkedStorage() {
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (DATA_LINKED_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) window.localStorage.removeItem(key);
    }
  } catch {
    // Sem localStorage: não há o que limpar.
  }
}
