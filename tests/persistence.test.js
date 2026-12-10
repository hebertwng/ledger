import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADAPTER_METHODS, missingAdapterMethods, assertAdapter, SYNC_STATES } from '../js/storage/persistence.js';
import { createLocalAdapter } from '../js/storage/localAdapter.js';
import { STORE_NAMES, STORE_KEY_PATHS, LOCAL_ONLY_STORES } from '../js/storage/schema.js';
import * as database from '../js/core/database.js';

test('o contrato de adaptador tem os seis métodos combinados', () => {
  assert.deepEqual([...ADAPTER_METHODS], ['init', 'load', 'save', 'subscribe', 'disconnect', 'getStatus']);
});

test('missingAdapterMethods aponta o que falta num adaptador incompleto', () => {
  assert.deepEqual(missingAdapterMethods(null), [...ADAPTER_METHODS]);
  assert.deepEqual(missingAdapterMethods({ init() {}, load() {}, save() {} }), ['subscribe', 'disconnect', 'getStatus']);
  assert.throws(() => assertAdapter({ init() {} }), /faltam/);
});

test('o LocalAdapter cumpre o contrato e começa no estado "local"', () => {
  // Criar o adaptador não toca no IndexedDB (só ao chamar init/load/save...), por isso roda no Node.
  const adapter = createLocalAdapter({ indexedDB: null });
  assert.deepEqual(missingAdapterMethods(adapter), []);
  assert.equal(adapter.provider, 'local');
  assert.equal(adapter.getStatus().state, SYNC_STATES.LOCAL);
  assert.equal(adapter.getStatus().pendingCount, 0);
});

test('subscribe devolve a função que cancela a assinatura', () => {
  const adapter = createLocalAdapter({ indexedDB: null });
  const unsubscribe = adapter.subscribe(() => {});
  assert.equal(typeof unsubscribe, 'function');
  assert.equal(unsubscribe(), true);
  assert.equal(unsubscribe(), false);
});

test('o esquema mantém as coleções e chaves de antes (compatível com o banco e as cópias atuais)', () => {
  assert.equal(STORE_NAMES.length, 15);
  assert.equal(STORE_KEY_PATHS.transactions, 'id');
  assert.equal(STORE_KEY_PATHS.outbox, 'opId');
  assert.equal(STORE_KEY_PATHS.appMeta, 'key');
  assert.deepEqual([...LOCAL_ONLY_STORES], ['outbox', 'appMeta']);
});

test('a fachada database.js continua exportando a mesma API', () => {
  for (const name of ['onDataChange', 'openDatabase', 'putRecord', 'getRecord', 'getAllRecords', 'getAllByIndex', 'putRecordsAtomic', 'readStores', 'replaceStores', 'deleteRecord']) {
    assert.equal(typeof database[name], 'function', name);
  }
  assert.equal(database.STORE_NAMES, STORE_NAMES);
});
