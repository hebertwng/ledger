// Fachada de acesso a dados usada por repositórios e telas. Mantém a mesma API de sempre
// (putRecord, getRecord, getAllByIndex...), mas quem grava de fato é o adaptador local
// (js/storage/localAdapter.js, IndexedDB), obtido pelo gerenciador de persistência.
//
// Toda gravação do app passa por aqui. Com um provedor remoto conectado, é também aqui que cada
// alteração entra na fila de envio (outbox) — na MESMA transação da gravação, então não existe
// alteração gravada que fique fora da fila. Os repositórios não precisam saber disso.
import { getLocalAdapter } from '../storage/persistence.js';
import { LOCAL_ONLY_STORES, STORE_KEY_PATHS } from '../storage/schema.js';
import { stampLocalWrite } from '../storage/recordModel.js';
import { nowISOTimestamp } from '../utils/dates.js';
import { createId } from '../utils/ids.js';
import { t } from './i18n.js';

export { STORE_NAMES, STORE_KEY_PATHS } from '../storage/schema.js';

const local = () => getLocalAdapter();

let outboxActive = false;
let readOnly = false;

// Ligado pelo gerenciador de sincronização enquanto houver um provedor remoto conectado.
export function setOutboxActive(active) {
  outboxActive = Boolean(active);
}

// Papel "leitor" num grupo: as telas não podem gravar dados do grupo.
export class ReadOnlyError extends Error {
  constructor() {
    super(t('sync.readOnlyError'));
    this.name = 'ReadOnlyError';
    this.code = 'readOnly';
  }
}

export function setReadOnly(value) {
  readOnly = Boolean(value);
}

export function isReadOnly() {
  return readOnly;
}

// Pura: o leitor só pode criar registros gerados automaticamente (parcelas e faturas que as telas
// geram ao abrir um mês) — iguais em todos os aparelhos (ids determinísticos, D7) e nunca enviados.
export function isAllowedWhenReadOnly(storeName, record, existing) {
  if (LOCAL_ONLY_STORES.includes(storeName)) return true;
  return record?.generated === true && !existing;
}

// Pura: itens da fila para um lote de alterações (só coleções sincronizáveis).
export function outboxEntriesFor(changes, { now, makeId = createId }) {
  return changes
    .filter((change) => !LOCAL_ONLY_STORES.includes(change.store))
    .map((change) => ({
      store: 'outbox',
      record: { opId: makeId(), store: change.store, key: change.delete ? change.key : change.record[STORE_KEY_PATHS[change.store]], at: now },
    }));
}

// Toda gravação feita pelo app neste aparelho ganha os campos do modelo mesclável (rev que só
// cresce, updatedAt que nunca anda para trás, deleted). Os repositórios não precisam saber disso.
// Coleções internas (outbox, appMeta) são gravadas como vieram.
function stampForSync(storeName, record, existing) {
  // Recusa dentro da transação: a gravação inteira é desfeita e a tela recebe o erro.
  if (readOnly && !isAllowedWhenReadOnly(storeName, record, existing)) throw new ReadOnlyError();
  if (LOCAL_ONLY_STORES.includes(storeName)) return record;
  return stampLocalWrite(record, existing, { now: nowISOTimestamp() });
}

function saveStamped(changes) {
  const batch = outboxActive ? [...changes, ...outboxEntriesFor(changes, { now: nowISOTimestamp() })] : changes;
  return local().save(batch, { prepare: stampForSync });
}

// Aviso de "dados mudaram": quem precisa reagir a qualquer mudança (ex.: Ledi recalculando a
// saúde financeira) assina aqui. Devolve a função que cancela a assinatura.
export function onDataChange(listener) {
  return local().subscribe(listener);
}

export function openDatabase() {
  return local().init();
}

export async function putRecord(storeName, record) {
  await saveStamped([{ store: storeName, record }]);
  return record;
}

export function getRecord(storeName, key) {
  return local().get(storeName, key);
}

export function getAllRecords(storeName) {
  return local().getAll(storeName);
}

export function getAllByIndex(storeName, indexName, value) {
  return local().getAllByIndex(storeName, indexName, value);
}

// Grava vários registros, em uma ou mais coleções, numa única transação: ou tudo é gravado, ou
// nada muda (ex.: os dois lados de uma transferência). "entries" é [[store, registro], ...].
export async function putRecordsAtomic(entries) {
  await saveStamped(entries.map(([store, record]) => ({ store, record })));
}

// Lê o conteúdo de várias coleções numa única transação (cópia de segurança).
export function readStores(storeNames) {
  return local().load(storeNames);
}

// Esvazia as coleções indicadas e, opcionalmente, grava registros novos nelas — tudo numa única
// transação: ou tudo é aplicado, ou nada muda (uma falha no meio não deixa o banco pela metade).
export function replaceStores(storeNames, recordsByStore = {}) {
  return local().replace(storeNames, recordsByStore);
}

export async function deleteRecord(storeName, key) {
  await local().save([{ store: storeName, key, delete: true }]);
}
