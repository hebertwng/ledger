// Esquema das coleções do LEDGER — compartilhado por todos os adaptadores de persistência.
// Puro (sem acesso a IndexedDB), para poder ser importado também nos testes em Node.
//
// Um "store" por coleção (espelha a seção 4 da especificação), mais "outbox" e "appMeta", que
// são internos: a outbox guarda as alterações à espera de envio ao Google Drive e a appMeta guarda
// metadados locais do app.

export const DB_NAME = 'ledger';
// Versão 5: a "outbox" volta (a versão 4 a tinha removido junto com a sincronização antiga).
export const DB_VERSION = 5;

// Coleções que existiram em versões anteriores e são apagadas ao abrir o banco.
export const REMOVED_STORES = Object.freeze([]);

export const STORE_DEFINITIONS = Object.freeze([
  { name: 'spaces', keyPath: 'id' },
  { name: 'members', keyPath: 'id', indexes: [{ name: 'bySpace', keyPath: 'spaceId' }] },
  { name: 'categories', keyPath: 'id', indexes: [{ name: 'bySpace', keyPath: 'spaceId' }] },
  { name: 'accounts', keyPath: 'id', indexes: [{ name: 'bySpace', keyPath: 'spaceId' }] },
  { name: 'creditCards', keyPath: 'id', indexes: [{ name: 'bySpace', keyPath: 'spaceId' }] },
  {
    name: 'invoices',
    keyPath: 'id',
    indexes: [
      { name: 'bySpace', keyPath: 'spaceId' },
      { name: 'byCreditCard', keyPath: 'creditCardId' },
    ],
  },
  { name: 'transactionSeries', keyPath: 'id', indexes: [{ name: 'bySpace', keyPath: 'spaceId' }] },
  {
    name: 'transactions',
    keyPath: 'id',
    indexes: [
      { name: 'bySpace', keyPath: 'spaceId' },
      { name: 'byAccount', keyPath: 'accountId' },
      { name: 'byCreditCard', keyPath: 'creditCardId' },
      { name: 'byInvoice', keyPath: 'invoiceId' },
      { name: 'bySeries', keyPath: 'seriesId' },
    ],
  },
  { name: 'transfers', keyPath: 'id', indexes: [{ name: 'bySpace', keyPath: 'spaceId' }] },
  { name: 'budgets', keyPath: 'id', indexes: [{ name: 'bySpace', keyPath: 'spaceId' }, { name: 'byCategory', keyPath: 'categoryId' }] },
  // Investimentos (versão 3): ficam à parte dos lançamentos — não entram nas somas do mês.
  { name: 'investments', keyPath: 'id', indexes: [{ name: 'bySpace', keyPath: 'spaceId' }] },
  {
    name: 'investmentEntries',
    keyPath: 'id',
    indexes: [
      { name: 'bySpace', keyPath: 'spaceId' },
      { name: 'byInvestment', keyPath: 'investmentId' },
    ],
  },
  { name: 'auditLogs', keyPath: 'id', indexes: [{ name: 'bySpace', keyPath: 'spaceId' }] },
  { name: 'outbox', keyPath: 'opId' },
  { name: 'appMeta', keyPath: 'key' },
]);

export const STORE_NAMES = Object.freeze(STORE_DEFINITIONS.map((store) => store.name));
export const STORE_KEY_PATHS = Object.freeze(Object.fromEntries(STORE_DEFINITIONS.map((store) => [store.name, store.keyPath])));

// Coleções internas: nunca vão para o Google Drive nem para a cópia de segurança.
export const LOCAL_ONLY_STORES = Object.freeze(['outbox', 'appMeta']);
