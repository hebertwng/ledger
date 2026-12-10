// Modelo de registro com controle de versão. Puro: sem IndexedDB nem rede.
//
// Todo registro das coleções de dados tem:
//   id                    identificador único (UUID v4; registros gerados automaticamente usam
//                         um id determinístico no mesmo formato — ver deterministicId)
//   createdAt, updatedAt  ISO 8601 em UTC
//   createdBy, updatedBy  quem criou / alterou por último (id do membro)
//   deleted, deletedAt    exclusão lógica ("tombstone"): o registro continua existindo para que a
//                         exclusão também seja sincronizada
//   rev                   contador de alterações do registro (desempate na mescla)
//   version               nome antigo do mesmo contador — mantido igual a "rev" para que o código
//                         e as cópias de segurança anteriores continuem funcionando
//   generated             true quando o app criou o registro sozinho (parcela/recorrência gerada
//                         ao visualizar um mês, fatura do mês). Ver a regra de mescla.
import { LOCAL_ONLY_STORES, STORE_NAMES } from './schema.js';

// Versão do esquema dos dados. 1 = antes da sincronização; 2 = modelo mesclável.
export const SCHEMA_VERSION = 2;

// Coleções de dados do usuário (as que vão para a cópia de segurança).
export const DATA_STORES = Object.freeze(STORE_NAMES.filter((name) => !LOCAL_ONLY_STORES.includes(name)));

const FALLBACK_USER = 'local-user';

function toCounter(value) {
  return Number.isInteger(value) && value > 0 ? value : null;
}

// Pura: completa um registro antigo (esquema 1) com os campos do modelo mesclável, sem mudar
// nenhum dado do usuário. Idempotente: aplicar duas vezes dá o mesmo resultado.
export function normalizeRecord(record, { now }) {
  const createdAt = typeof record.createdAt === 'string' && record.createdAt ? record.createdAt : now;
  const updatedAt = typeof record.updatedAt === 'string' && record.updatedAt ? record.updatedAt : createdAt;
  const createdBy = record.createdBy || FALLBACK_USER;
  const rev = Math.max(toCounter(record.rev) || 0, toCounter(record.version) || 0) || 1;
  const deletedAt = record.deletedAt || (record.deleted ? updatedAt : null);
  return {
    ...record,
    createdAt,
    updatedAt,
    createdBy,
    updatedBy: record.updatedBy || createdBy,
    deletedAt,
    deleted: Boolean(deletedAt),
    rev,
    version: rev,
  };
}

// Pura: soma 1 ms a um instante ISO (ex.: '...00.000Z' → '...00.001Z').
function addMillisecond(isoTimestamp) {
  const time = Date.parse(isoTimestamp);
  return Number.isNaN(time) ? isoTimestamp : new Date(time + 1).toISOString();
}

/**
 * Pura: prepara uma gravação feita NESTE aparelho, dado o registro que está gravado hoje
 * ("existing", ou undefined se é novo). Garante, para a mescla funcionar:
 *  - rev cresce a cada gravação (mesmo quando quem gravou esqueceu de incrementar);
 *  - updatedAt nunca anda para trás: se o registro gravado tem um updatedAt maior que o relógio
 *    deste aparelho (outro aparelho com relógio adiantado), a nova versão fica 1 ms depois dele —
 *    assim uma edição feita depois sempre vence, mesmo com relógios dessincronizados;
 *  - deleted acompanha deletedAt.
 */
export function stampLocalWrite(record, existing, { now }) {
  const base = normalizeRecord(record, { now });
  if (!existing) return base;
  const previous = normalizeRecord(existing, { now });
  const rev = Math.max(base.rev, previous.rev + 1);
  let updatedAt = base.updatedAt;
  if (Date.parse(updatedAt) <= Date.parse(previous.updatedAt)) updatedAt = addMillisecond(previous.updatedAt);
  // Uma edição do usuário "adota" o registro: ele deixa de ser um registro gerado intocado.
  return { ...base, createdAt: previous.createdAt, createdBy: previous.createdBy, updatedAt, rev, version: rev };
}

// Pura: aplica normalizeRecord a todas as coleções sincronizáveis de um conjunto de dados.
export function migrateStores(stores, { now }) {
  const migrated = {};
  for (const name of DATA_STORES) {
    migrated[name] = (stores[name] || []).map((record) => normalizeRecord(record, { now }));
  }
  return migrated;
}
