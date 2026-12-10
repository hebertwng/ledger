// Migração do esquema dos dados guardados neste navegador.
//
// Roda na abertura do app (initPersistence), antes de qualquer tela. É idempotente: a versão do
// esquema fica gravada na appMeta e uma migração já aplicada não roda de novo.
//
// Antes de migrar dados existentes, uma CÓPIA COMPLETA dos dados antigos é guardada na appMeta
// (BACKUP_META_KEY). Configurações → "Cópia automática antes da atualização" permite baixá-la
// como arquivo JSON, no mesmo formato da cópia de segurança comum.
import { SCHEMA_VERSION, DATA_STORES, migrateStores } from './recordModel.js';

export const SCHEMA_META_KEY = 'schemaVersion';
export const BACKUP_META_KEY = 'backup.beforeSchemaMigration';

// Pura: decide o que fazer, dado o que está gravado. Devolve null quando não há nada a fazer.
//   { fromVersion, toVersion, needsBackup, stores } — "stores" já migrado.
export function planSchemaMigration(currentVersion, stores, { now }) {
  const fromVersion = Number.isInteger(currentVersion) ? currentVersion : 1;
  if (fromVersion >= SCHEMA_VERSION) return null;
  const hasData = DATA_STORES.some((name) => (stores[name] || []).length > 0);
  return { fromVersion, toVersion: SCHEMA_VERSION, needsBackup: hasData, stores: migrateStores(stores, { now }) };
}

/**
 * Aplica a migração pendente, se houver, usando o adaptador local (IndexedDB).
 * Tudo numa única transação: os dados migrados, a cópia dos antigos e a nova versão do
 * esquema são gravados juntos — uma falha no meio não deixa nada pela metade.
 * Devolve o plano aplicado (ou null se os dados já estavam na versão atual).
 */
export async function runSchemaMigration(adapter, { now }) {
  const meta = await adapter.getAll('appMeta');
  const versionRecord = meta.find((record) => record.key === SCHEMA_META_KEY);
  const stores = await adapter.load([...DATA_STORES]);
  const plan = planSchemaMigration(versionRecord?.value, stores, { now });
  if (!plan) return null;

  const keptMeta = meta.filter((record) => record.key !== SCHEMA_META_KEY && record.key !== BACKUP_META_KEY);
  const newMeta = [...keptMeta, { key: SCHEMA_META_KEY, value: plan.toVersion, migratedAt: now }];
  if (plan.needsBackup) {
    newMeta.push({
      key: BACKUP_META_KEY,
      createdAt: now,
      fromVersion: plan.fromVersion,
      // Mesmo formato do arquivo de cópia de segurança (formato antigo, versão 1).
      backup: { format: 'ledger-backup', version: 1, exportedAt: now, stores },
    });
  } else {
    // Mantém uma cópia anterior que ainda não tenha sido descartada.
    const previousBackup = meta.find((record) => record.key === BACKUP_META_KEY);
    if (previousBackup) newMeta.push(previousBackup);
  }

  await adapter.replace([...DATA_STORES, 'appMeta'], { ...plan.stores, appMeta: newMeta });
  return plan;
}

// Versão do esquema gravada neste navegador (1 se nunca foi migrado).
export async function readSchemaVersion(adapter) {
  const record = await adapter.get('appMeta', SCHEMA_META_KEY);
  return Number.isInteger(record?.value) ? record.value : 1;
}

export async function readPreMigrationBackup(adapter) {
  return (await adapter.get('appMeta', BACKUP_META_KEY)) || null;
}
