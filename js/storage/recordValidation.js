// Validação dos registros que chegam de fora deste navegador (arquivo de cópia de segurança).
// Pura.
//
// Cuidado: um arquivo adulterado não pode quebrar o app nem
// injetar HTML na página (vários campos são inseridos no HTML sem escape).

// Regras por nome de campo para os registros de uma cópia. Vários desses campos são inseridos
// no HTML sem escape (ids em data-atributos, tipos/situações em chaves de tradução, cores em
// style), então um arquivo adulterado não pode trazer neles nada além do formato esperado.
const SAFE_TOKEN = /^[A-Za-z0-9_.:-]{1,128}$/;
const ENUM_TOKEN = /^[A-Za-z0-9_-]{1,40}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIMESTAMP = /^[0-9TZ:.+-]{10,40}$/;
const ENUM_FIELDS = new Set(['type', 'kind', 'status', 'frequency', 'closingDayRule', 'role', 'icon', 'firstStatus']);
const DATE_FIELDS = new Set(['date', 'startDate', 'endDate', 'initialBalanceDate', 'resumeFrom', 'closingDate', 'dueDate']);
const INTEGER_FIELDS = new Set(['closingDay', 'dueDay', 'installmentNumber', 'installmentsTotal', 'version', 'rev', 'schemaVersion']);
// Só os campos novos do modelo mesclável: campos antigos não são endurecidos para não recusar
// cópias legítimas feitas por versões anteriores do app.
const BOOLEAN_FIELDS = new Set(['deleted', 'generated']);

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidField(field, value) {
  if (value === null || value === undefined) return true;
  // Texto vazio não injeta nada e aparece em registros antigos (ex.: data final em branco).
  if (value === '' && (DATE_FIELDS.has(field) || field === 'color')) return true;
  if (field === 'id' || field === 'opId' || field.endsWith('Id')) return typeof value === 'string' && SAFE_TOKEN.test(value);
  if (field.endsWith('Cents')) return Array.isArray(value) ? value.every(Number.isInteger) : Number.isInteger(value);
  if (ENUM_FIELDS.has(field)) return typeof value === 'string' && ENUM_TOKEN.test(value);
  if (DATE_FIELDS.has(field)) return typeof value === 'string' && ISO_DATE.test(value);
  if (field === 'referenceMonth') return typeof value === 'string' && /^\d{4}-\d{2}$/.test(value);
  if (INTEGER_FIELDS.has(field)) return Number.isInteger(value);
  if (BOOLEAN_FIELDS.has(field)) return typeof value === 'boolean';
  if (field === 'color') return typeof value === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(value);
  if (field.endsWith('At')) return typeof value === 'string' && ISO_TIMESTAMP.test(value);
  if (isPlainObject(value)) return Object.entries(value).every(([key, nested]) => isValidField(key, nested));
  return true;
}

/**
 * Pura: valida um conjunto de coleções ({ [store]: registros[] }) vindo de fora.
 * Coleções ausentes viram listas vazias. Devolve as coleções (só as de "storeNames") ou null se
 * algo for inválido: coleção que não é lista, registro malformado ou chave repetida (registros
 * com a mesma chave se sobrescreveriam em silêncio — sinal de arquivo alterado ou corrompido).
 */
export function validateRecordCollections(rawStores, storeNames, keyPaths) {
  if (!isPlainObject(rawStores)) return null;
  const stores = {};
  for (const name of storeNames) {
    const records = rawStores[name] ?? [];
    if (!Array.isArray(records)) return null;
    const keyPath = keyPaths[name];
    if (!records.every((record) => isValidBackupRecord(record, keyPath))) return null;
    if (new Set(records.map((record) => record[keyPath])).size !== records.length) return null;
    stores[name] = records;
  }
  return stores;
}

// Pura: devolve true se o registro tem a chave da coleção e todos os campos no formato esperado.
export function isValidBackupRecord(record, keyPath) {
  if (!isPlainObject(record)) return false;
  const key = record[keyPath];
  if (typeof key !== 'string' || key.length === 0) return false;
  if (keyPath !== 'key' && !SAFE_TOKEN.test(key)) return false;
  return Object.entries(record).every(([field, value]) => (field === keyPath && keyPath === 'key') || isValidField(field, value));
}
