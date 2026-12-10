// Gerenciador da persistência: guarda o adaptador local (sempre ativo) e, a partir da Etapa 3,
// o provedor remoto escolhido pelo usuário. A interface do app nunca fala com um provedor
// diretamente — repositórios usam js/core/database.js, que delega ao adaptador local, e as
// telas de sincronização usam as funções deste arquivo.
//
// CONTRATO de um adaptador (LocalAdapter, DriveAdapter):
//
//   provider              'local' | 'drive'
//   init()                Promise — prepara o adaptador (abre banco, autentica, etc.).
//   load(storeNames)      Promise<{ [store]: registro[] }> — lê as coleções pedidas.
//   save(changes)         Promise — grava um lote: [{ store, record }] ou [{ store, key, delete: true }].
//   subscribe(callback)   () => void — avisa mudanças (callback(storeNames)); devolve o cancelamento.
//   disconnect()          Promise — encerra conexões e libera recursos.
//   getStatus()           { provider, state, account, lastSyncAt, pendingCount }
//
// "state" é um de SYNC_STATES. No modo local é sempre 'local'.
import { createObservable } from '../utils/observable.js';
import { createLocalAdapter } from './localAdapter.js';
import { runSchemaMigration } from './migrations.js';

export const ADAPTER_METHODS = Object.freeze(['init', 'load', 'save', 'subscribe', 'disconnect', 'getStatus']);

export const SYNC_STATES = Object.freeze({
  LOCAL: 'local', // Somente neste dispositivo: nada a sincronizar.
  SYNCED: 'synced', // Tudo enviado e recebido.
  SYNCING: 'syncing', // Enviando/recebendo agora.
  OFFLINE: 'offline', // Sem conexão: as alterações ficam na fila e vão depois.
  ERROR: 'error', // Falhou (ex.: permissão negada, login expirado) — precisa de ação do usuário.
});

// Pura: devolve a lista de métodos do contrato que faltam no adaptador (vazia = válido).
export function missingAdapterMethods(adapter) {
  if (!adapter || typeof adapter !== 'object') return [...ADAPTER_METHODS];
  return ADAPTER_METHODS.filter((method) => typeof adapter[method] !== 'function');
}

export function assertAdapter(adapter) {
  const missing = missingAdapterMethods(adapter);
  if (missing.length) throw new Error(`Adaptador de persistência incompleto: faltam ${missing.join(', ')}.`);
  return adapter;
}

let localAdapter = null;
let remoteAdapter = null;
const status = createObservable(createLocalAdapterStatus());

function createLocalAdapterStatus() {
  return { provider: 'local', state: SYNC_STATES.LOCAL, account: null, lastSyncAt: null, pendingCount: 0 };
}

// O adaptador local é criado sob demanda (e uma única vez): assim os módulos podem ser
// importados em testes no Node, onde não existe IndexedDB, sem quebrar.
export function getLocalAdapter() {
  if (!localAdapter) localAdapter = assertAdapter(createLocalAdapter());
  return localAdapter;
}

// Só para testes: troca o adaptador local (ex.: por um em memória ou num banco separado).
export function setLocalAdapterForTests(adapter) {
  localAdapter = adapter ? assertAdapter(adapter) : null;
}

export function getRemoteAdapter() {
  return remoteAdapter;
}

// Registra (ou remove, com null) o provedor remoto ativo. Quem chama é o gerenciador de
// sincronização (js/sync/syncManager.js).
export function setRemoteAdapter(adapter) {
  remoteAdapter = adapter ? assertAdapter(adapter) : null;
  publishStatus();
}

// Abre o armazenamento local e atualiza o esquema dos dados, se preciso (com cópia automática
// dos dados antigos antes). Chamado uma vez na inicialização do app, antes de tudo.
export async function initPersistence() {
  const adapter = getLocalAdapter();
  await adapter.init();
  await runSchemaMigration(adapter, { now: new Date().toISOString() });
  publishStatus();
}

// Situação atual da sincronização, para a interface (provedor, conta, última sincronização...).
export function getPersistenceStatus() {
  return status.get();
}

export function onPersistenceStatusChange(listener) {
  return status.subscribe(listener);
}

// Recalcula a situação a partir do provedor ativo (remoto, se houver; senão o local).
export function publishStatus() {
  const adapter = remoteAdapter || getLocalAdapter();
  status.set({ ...createLocalAdapterStatus(), ...adapter.getStatus() });
}
