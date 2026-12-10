// Regra de mescla entre duas cópias dos dados (este aparelho × provedor remoto). Pura.
//
// A mescla é feita REGISTRO A REGISTRO, nunca sobrescrevendo o conjunto inteiro. Para cada id
// presente nos dois lados, vence uma versão só, escolhida assim (na ordem):
//
//   1. Registro gerado automaticamente e nunca alterado (generated && rev 1) perde para
//      qualquer versão que tenha sido alterada. Ex.: o aparelho B gera a parcela 3 depois de o
//      aparelho A já ter marcado essa parcela como paga — a versão paga vence, mesmo que a
//      versão gerada tenha um updatedAt mais recente.
//   2. updatedAt mais recente vence.
//   3. Empate: rev maior vence.
//   4. Empate: updatedBy em ordem alfabética (só para o resultado não depender da ordem).
//   5. Empate total: comparação do conteúdo — a mescla dá o mesmo resultado nos dois aparelhos.
//
// A exclusão lógica (deleted/deletedAt) participa como qualquer outra alteração: uma exclusão
// mais recente que a última edição remove o registro; uma edição mais recente que a exclusão o
// mantém. Registros que só existem de um lado são mantidos.

function isPristineGenerated(record) {
  return record.generated === true && (record.rev ?? record.version ?? 1) <= 1;
}

function timeOf(record) {
  const time = Date.parse(record.updatedAt);
  return Number.isNaN(time) ? 0 : time;
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

// Pura: > 0 se "a" vence, < 0 se "b" vence, 0 se são idênticos.
export function compareRecordVersions(a, b) {
  const aPristine = isPristineGenerated(a);
  const bPristine = isPristineGenerated(b);
  if (aPristine !== bPristine) return aPristine ? -1 : 1;

  const byTime = timeOf(a) - timeOf(b);
  if (byTime !== 0) return byTime;

  const byRev = (a.rev ?? a.version ?? 0) - (b.rev ?? b.version ?? 0);
  if (byRev !== 0) return byRev;

  const byAuthor = String(a.updatedBy ?? '').localeCompare(String(b.updatedBy ?? ''));
  if (byAuthor !== 0) return byAuthor;

  const aText = stableStringify(a);
  const bText = stableStringify(b);
  return aText === bText ? 0 : aText > bText ? 1 : -1;
}

/**
 * Pura: mescla as listas de uma coleção.
 * Devolve:
 *   merged         a lista resultante (o que os dois lados devem passar a ter)
 *   toLocal        registros que precisam ser gravados NESTE aparelho (novos ou vencedores remotos)
 *   remoteChanged  true se o lado remoto precisa ser regravado (tem algo diferente do resultado)
 */
export function mergeRecordLists(localRecords, remoteRecords, keyPath = 'id') {
  const localById = new Map(localRecords.map((record) => [record[keyPath], record]));
  const remoteById = new Map(remoteRecords.map((record) => [record[keyPath], record]));
  const ids = new Set([...localById.keys(), ...remoteById.keys()]);

  const merged = [];
  const toLocal = [];
  let remoteChanged = false;

  for (const id of ids) {
    const local = localById.get(id);
    const remote = remoteById.get(id);
    if (!remote) {
      merged.push(local);
      remoteChanged = true;
      continue;
    }
    if (!local) {
      merged.push(remote);
      toLocal.push(remote);
      continue;
    }
    const comparison = compareRecordVersions(local, remote);
    if (comparison >= 0) {
      merged.push(local);
      if (comparison > 0) remoteChanged = true;
    } else {
      merged.push(remote);
      toLocal.push(remote);
    }
  }
  return { merged, toLocal, remoteChanged };
}

// Pura: mescla várias coleções de uma vez ({ [store]: registros[] } dos dois lados).
export function mergeStores(localStores, remoteStores, storeNames, keyPaths = {}) {
  const merged = {};
  const toLocal = {};
  let remoteChanged = false;
  for (const name of storeNames) {
    const result = mergeRecordLists(localStores[name] || [], remoteStores[name] || [], keyPaths[name] || 'id');
    merged[name] = result.merged;
    toLocal[name] = result.toLocal;
    remoteChanged = remoteChanged || result.remoteChanged;
  }
  return { merged, toLocal, remoteChanged };
}

export const TOMBSTONE_RETENTION_DAYS = 90;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Pura: remove de vez os registros excluídos há mais de "retentionDays" dias — mas só os
 * excluídos ANTES da última sincronização confirmada (lastConfirmedSyncAt). Um registro
 * excluído depois disso pode ainda não ter chegado aos outros aparelhos; apagá-lo antes faria
 * a versão antiga "ressuscitar" na próxima mescla. Sem sincronização confirmada, nada é removido.
 */
export function purgeTombstones(records, { now, lastConfirmedSyncAt, retentionDays = TOMBSTONE_RETENTION_DAYS }) {
  if (!lastConfirmedSyncAt) return records;
  const cutoff = Math.min(Date.parse(now) - retentionDays * MS_PER_DAY, Date.parse(lastConfirmedSyncAt));
  return records.filter((record) => {
    if (!record.deleted && !record.deletedAt) return true;
    const deletedTime = Date.parse(record.deletedAt || record.updatedAt);
    return Number.isNaN(deletedTime) || deletedTime >= cutoff;
  });
}
