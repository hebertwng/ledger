// LocalAdapter: persistência no IndexedDB deste navegador.
//
// É o adaptador SEMPRE ativo: mesmo conectado ao Google Drive, toda leitura e escrita do app
// acontece primeiro aqui — ele é o cache offline e a fonte que a interface lê. O Drive só
// sincroniza com ele.
//
// Além do contrato comum (init/load/save/subscribe/disconnect/getStatus, ver persistence.js),
// expõe consultas locais (get/getAll/getAllByIndex) e replace(), usadas pela fachada
// js/core/database.js.
import { DB_NAME, DB_VERSION, STORE_DEFINITIONS, REMOVED_STORES } from './schema.js';

function promisifyRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Promessa que resolve no commit da transação (oncomplete) e rejeita se ela falhar ou abortar.
function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transação cancelada.'));
  });
}

// Executa "enqueue" (que só enfileira requisições na transação) e espera o commit. Se
// "enqueue" lançar na hora (ex.: put() de um registro sem chave), aborta a transação —
// sem abort() ela faria commit do que já foi enfileirado e o banco ficaria pela metade.
async function runWriteTransaction(tx, enqueue) {
  const done = transactionDone(tx);
  try {
    enqueue();
  } catch (error) {
    try {
      tx.abort();
    } catch {
      // Já abortada.
    }
    await done.catch(() => {});
    throw error;
  }
  await done;
}

/**
 * Cria um LocalAdapter.
 * @param {{ indexedDB?: IDBFactory, dbName?: string, dbVersion?: number }} [options]
 *   "indexedDB" e "dbName" existem para testes (ex.: um banco separado); o app usa os padrões.
 */
export function createLocalAdapter({ indexedDB: factory = globalThis.indexedDB, dbName = DB_NAME, dbVersion = DB_VERSION } = {}) {
  let dbPromise = null;
  const listeners = new Set();

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const request = factory.open(dbName, dbVersion);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const name of REMOVED_STORES) {
          if (db.objectStoreNames.contains(name)) db.deleteObjectStore(name);
        }
        for (const store of STORE_DEFINITIONS) {
          if (db.objectStoreNames.contains(store.name)) continue;
          const objectStore = db.createObjectStore(store.name, { keyPath: store.keyPath });
          for (const index of store.indexes || []) objectStore.createIndex(index.name, index.keyPath);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    // Uma falha ao abrir não pode ficar em cache para sempre: a próxima chamada tenta de novo.
    dbPromise.catch(() => {
      dbPromise = null;
    });
    return dbPromise;
  }

  // Avisa os assinantes de que estas coleções mudaram. Um ouvinte com erro não pode impedir a
  // gravação de terminar nem os demais ouvintes de serem avisados.
  function notify(storeNames) {
    for (const listener of listeners) {
      try {
        listener(storeNames);
      } catch {
        // Ignora.
      }
    }
  }

  async function readOnly(storeName, read) {
    const db = await open();
    return promisifyRequest(read(db.transaction(storeName, 'readonly').objectStore(storeName)));
  }

  return {
    provider: 'local',

    // --- Contrato comum ---------------------------------------------------------------

    async init() {
      await open();
    },

    // Lê o conteúdo de várias coleções numa única transação (ex.: cópia de segurança).
    async load(storeNames) {
      const db = await open();
      const tx = db.transaction(storeNames, 'readonly');
      const entries = await Promise.all(storeNames.map(async (name) => [name, await promisifyRequest(tx.objectStore(name).getAll())]));
      return Object.fromEntries(entries);
    },

    /**
     * Grava um lote de alterações numa única transação: ou tudo é gravado, ou nada muda.
     * Cada alteração é { store, record } (grava/atualiza) ou { store, key, delete: true } (apaga
     * de verdade — o app usa exclusão lógica; isto é para dados internos e limpeza de testes).
     * Só resolve depois do commit, então quem lê em seguida sempre vê o que foi gravado.
     */
    //
    // "prepare(storeName, record, existing)" (opcional) transforma cada registro antes de gravar,
    // recebendo a versão hoje gravada — lida na MESMA transação, então não há como outra
    // gravação se intrometer entre a leitura e a escrita. Devolver null mantém o registro como veio.
    async save(changes, { prepare = null } = {}) {
      if (!changes.length) return;
      const storeNames = [...new Set(changes.map((change) => change.store))];
      const db = await open();
      const tx = db.transaction(storeNames, 'readwrite');
      let callbackError = null;
      try {
        await runWriteTransaction(tx, () => {
          for (const change of changes) {
            const store = tx.objectStore(change.store);
            if (change.delete) {
              store.delete(change.key);
            } else if (prepare) {
              const request = store.get(change.record[store.keyPath]);
              request.onsuccess = () => {
                try {
                  store.put(prepare(change.store, change.record, request.result) ?? change.record);
                } catch (error) {
                  // Erro dentro do callback: aborta a transação inteira (nada é gravado).
                  callbackError = error;
                  tx.abort();
                }
              };
            } else {
              store.put(change.record);
            }
          }
        });
      } catch (error) {
        throw callbackError || error;
      }
      notify(storeNames);
    },

    // Assina avisos de mudança; devolve a função que cancela a assinatura.
    subscribe(callback) {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },

    async disconnect() {
      if (!dbPromise) return;
      const db = await dbPromise.catch(() => null);
      db?.close();
      dbPromise = null;
    },

    getStatus() {
      return { provider: 'local', state: 'local', account: null, lastSyncAt: null, pendingCount: 0 };
    },

    // --- Exclusivo do LocalAdapter (consultas do cache local) -----------------------

    get(storeName, key) {
      return readOnly(storeName, (store) => store.get(key));
    },

    getAll(storeName) {
      return readOnly(storeName, (store) => store.getAll());
    },

    getAllByIndex(storeName, indexName, value) {
      return readOnly(storeName, (store) => store.index(indexName).getAll(value));
    },

    // Esvazia as coleções indicadas e, opcionalmente, grava registros novos nelas — tudo numa
    // única transação (restaurar cópia, apagar dados).
    async replace(storeNames, recordsByStore = {}) {
      const db = await open();
      const tx = db.transaction(storeNames, 'readwrite');
      await runWriteTransaction(tx, () => {
        for (const name of storeNames) {
          const store = tx.objectStore(name);
          store.clear();
          for (const record of recordsByStore[name] || []) store.put(record);
        }
      });
      notify(storeNames);
    },
  };
}
