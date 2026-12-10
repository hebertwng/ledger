import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSyncEngine, backoffDelay, isClockSkewed, SyncError } from '../js/sync/syncEngine.js';
import { buildSyncDocument, parseSyncDocument, hasUserData } from '../js/sync/syncDocument.js';
import { DATA_STORES, stampLocalWrite } from '../js/storage/recordModel.js';
import { STORE_KEY_PATHS } from '../js/storage/schema.js';
import { driveError, revisionOf } from '../js/sync/google/driveApi.js';
import { createDriveAdapter, roleOf } from '../js/sync/google/driveAdapter.js';
import { GOOGLE_CONFIG, canUsePicker } from '../js/sync/google/googleConfig.js';
import { outboxEntriesFor } from '../js/core/database.js';
import { memberFromAccount } from '../js/sync/syncManager.js';

// --- Simuladores -----------------------------------------------------------------------------

let clock = Date.parse('2026-12-09T12:00:00.000Z');
const tick = () => new Date((clock += 1000)).toISOString();

function account(id, fields = {}) {
  const at = tick();
  return { id, spaceId: 's1', name: id, type: 'checking', initialBalanceCents: 0, createdAt: at, createdBy: 'ana', updatedAt: at, updatedBy: 'ana', deletedAt: null, deleted: false, rev: 1, version: 1, ...fields };
}

// Aparelho: armazenamento local em memória com fila de envio (o papel do IndexedDB + outbox).
function fakeDevice(name) {
  const stores = Object.fromEntries(DATA_STORES.map((store) => [store, new Map()]));
  let outbox = [];
  let state = {};
  let opCounter = 0;
  return {
    name,
    stores,
    // Gravação feita pelo app (carimbada e enfileirada, como em core/database.js).
    write(store, record) {
      const existing = stores[store].get(record.id);
      const stamped = stampLocalWrite({ ...record, updatedBy: name }, existing, { now: tick() });
      stores[store].set(record.id, stamped);
      outbox.push({ opId: `${name}-${(opCounter += 1)}`, store, key: record.id });
      return stamped;
    },
    get: (store, id) => stores[store].get(id),
    async load(names) {
      return Object.fromEntries(names.map((store) => [store, [...stores[store].values()]]));
    },
    async applyRemote(changes) {
      for (const change of changes) {
        const keyPath = STORE_KEY_PATHS[change.store];
        if (change.delete) stores[change.store].delete(change.key);
        else stores[change.store].set(change.record[keyPath], change.record);
      }
    },
    listPendingOps: async () => [...outbox],
    clearPendingOps: async (ids) => {
      outbox = outbox.filter((op) => !ids.includes(op.opId));
    },
    getSyncState: async () => state,
    setSyncState: async (next) => {
      state = next;
    },
    pendingCount: () => outbox.length,
    getState: () => state,
  };
}

// "Google Drive" em memória: um arquivo com revisão que muda a cada gravação.
function fakeRemote({ canEdit = true } = {}) {
  let revision = 1;
  let text = JSON.stringify(buildSyncDocument({}, { now: tick(), deviceId: 'x' }));
  const remote = {
    reads: 0,
    writes: 0,
    canEdit,
    beforeWrite: null,
    async getRevision() {
      return { revision: `r${revision}`, canEdit: remote.canEdit };
    },
    async read() {
      remote.reads += 1;
      const parsed = parseSyncDocument(text, { now: tick() });
      if (!parsed.ok) throw new SyncError('invalidRemote');
      return { revision: `r${revision}`, document: parsed.document };
    },
    async write(document) {
      remote.writes += 1;
      text = JSON.stringify(document);
      revision += 1;
      return { revision: `r${revision}`, modifiedTime: new Date(clock).toISOString() };
    },
    // Outro aparelho grava "por fora" (sem passar pelo motor).
    external(mutate) {
      const doc = JSON.parse(text);
      mutate(doc);
      text = JSON.stringify(doc);
      revision += 1;
    },
    document: () => JSON.parse(text),
  };
  return remote;
}

const engineFor = (device, remote, extra = {}) =>
  createSyncEngine({ local: device, remote, deviceId: device.name, member: { id: `m-${device.name}`, displayName: device.name, email: '', color: null }, now: tick, sleep: async () => {}, ...extra });

// --- Motor -------------------------------------------------------------------------------------

test('dois aparelhos: o que um grava chega ao outro, e a edição volta', async () => {
  const remote = fakeRemote();
  const ana = fakeDevice('ana');
  const beto = fakeDevice('beto');
  ana.write('accounts', account('acc-1', { name: 'Conta conjunta' }));

  const first = await engineFor(ana, remote).syncOnce();
  assert.equal(first.result, 'synced');
  assert.equal(first.pushed, true);
  assert.equal(ana.pendingCount(), 0);

  const received = await engineFor(beto, remote).syncOnce();
  assert.equal(received.pulled, 1);
  assert.equal(beto.get('accounts', 'acc-1').name, 'Conta conjunta');

  beto.write('accounts', { ...beto.get('accounts', 'acc-1'), name: 'Conta da casa' });
  await engineFor(beto, remote).syncOnce();
  await engineFor(ana, remote).syncOnce();
  assert.equal(ana.get('accounts', 'acc-1').name, 'Conta da casa');
  assert.equal(ana.get('accounts', 'acc-1').updatedBy, 'beto');

  // Os dois membros ficam registrados no arquivo.
  assert.deepEqual(Object.keys(remote.document().members).sort(), ['m-ana', 'm-beto']);
});

test('alterações em registros diferentes feitas offline nos dois aparelhos: nenhuma se perde', async () => {
  const remote = fakeRemote();
  const ana = fakeDevice('ana');
  const beto = fakeDevice('beto');
  ana.write('accounts', account('acc-ana'));
  beto.write('accounts', account('acc-beto'));

  await engineFor(ana, remote).syncOnce();
  await engineFor(beto, remote).syncOnce();
  await engineFor(ana, remote).syncOnce();

  for (const device of [ana, beto]) {
    assert.ok(device.get('accounts', 'acc-ana'));
    assert.ok(device.get('accounts', 'acc-beto'));
  }
  assert.equal(remote.document().stores.accounts.length, 2);
});

test('exclusão chega ao outro aparelho como exclusão (não some nem ressuscita)', async () => {
  const remote = fakeRemote();
  const ana = fakeDevice('ana');
  const beto = fakeDevice('beto');
  const created = ana.write('accounts', account('acc-1'));
  await engineFor(ana, remote).syncOnce();
  await engineFor(beto, remote).syncOnce();

  ana.write('accounts', { ...created, deletedAt: tick() });
  await engineFor(ana, remote).syncOnce();
  await engineFor(beto, remote).syncOnce();
  assert.equal(beto.get('accounts', 'acc-1').deleted, true);
});

test('arquivo alterado entre a leitura e a gravação: o ciclo recomeça e junta as duas alterações', async () => {
  const remote = fakeRemote();
  const ana = fakeDevice('ana');
  ana.write('accounts', account('acc-ana'));
  let interfered = false;
  const realGetRevision = remote.getRevision;
  let calls = 0;
  // Na 2ª consulta de revisão (a que antecede a gravação), outro aparelho grava antes.
  remote.getRevision = async () => {
    calls += 1;
    if (calls === 2 && !interfered) {
      interfered = true;
      remote.external((doc) => doc.stores.accounts.push(account('acc-beto')));
    }
    return realGetRevision();
  };
  const result = await engineFor(ana, remote).syncOnce();
  assert.equal(result.result, 'synced');
  const ids = remote.document().stores.accounts.map((record) => record.id).sort();
  assert.deepEqual(ids, ['acc-ana', 'acc-beto']);
  assert.ok(ana.get('accounts', 'acc-beto'));
});

test('conflito que não se resolve: desiste depois do limite de tentativas, sem perder a fila', async () => {
  const remote = fakeRemote();
  const ana = fakeDevice('ana');
  ana.write('accounts', account('acc-1'));
  let n = 0;
  remote.getRevision = async () => ({ revision: `x${(n += 1)}`, canEdit: true });
  await assert.rejects(engineFor(ana, remote, { maxAttempts: 3 }).syncOnce(), (error) => error.code === 'conflict');
  assert.equal(ana.pendingCount(), 1);
  assert.equal(remote.writes, 0);
});

test('nada mudou no arquivo e nada a enviar: não baixa o arquivo de novo', async () => {
  const remote = fakeRemote();
  const ana = fakeDevice('ana');
  ana.write('accounts', account('acc-1'));
  const engine = engineFor(ana, remote);
  await engine.syncOnce();
  const reads = remote.reads;
  const again = await engine.syncOnce();
  assert.equal(again.result, 'unchanged');
  assert.equal(remote.reads, reads);
});

test('somente leitura: recebe as alterações, não grava no arquivo e mantém a fila', async () => {
  const remote = fakeRemote();
  const ana = fakeDevice('ana');
  ana.write('accounts', account('acc-ana'));
  await engineFor(ana, remote).syncOnce();

  remote.canEdit = false;
  const leitor = fakeDevice('leitor');
  leitor.write('accounts', account('acc-leitor'));
  const writes = remote.writes;
  const result = await engineFor(leitor, remote).syncOnce();
  assert.equal(result.result, 'readonly');
  assert.ok(leitor.get('accounts', 'acc-ana'));
  assert.equal(remote.writes, writes);
  assert.equal(leitor.pendingCount(), 1);
  assert.ok(!remote.document().stores.accounts.some((record) => record.id === 'acc-leitor'));
});

test('ciclos simultâneos no mesmo aparelho viram um só', async () => {
  const remote = fakeRemote();
  const ana = fakeDevice('ana');
  ana.write('accounts', account('acc-1'));
  const engine = engineFor(ana, remote);
  const [a, b] = await Promise.all([engine.syncOnce(), engine.syncOnce()]);
  assert.equal(a, b);
  assert.equal(remote.writes, 1);
});

test('exclusões antigas e já sincronizadas saem de vez dos dois lados', async () => {
  const remote = fakeRemote();
  const ana = fakeDevice('ana');
  const old = '2026-01-01T00:00:00.000Z';
  ana.stores.accounts.set('acc-old', account('acc-old', { deleted: true, deletedAt: old, updatedAt: old }));
  ana.stores.accounts.set('acc-live', account('acc-live'));
  await ana.setSyncState({ lastSyncAt: '2026-12-01T00:00:00.000Z' });
  const result = await engineFor(ana, remote).syncOnce({ force: true });
  assert.equal(result.purged, 1);
  assert.equal(ana.get('accounts', 'acc-old'), undefined);
  assert.deepEqual(remote.document().stores.accounts.map((record) => record.id), ['acc-live']);
});

test('diferença de relógio: calculada a partir do horário do Google', async () => {
  const remote = fakeRemote();
  const realWrite = remote.write;
  remote.write = async (document) => ({ ...(await realWrite(document)), modifiedTime: new Date(clock - 10 * 60 * 1000).toISOString() });
  const ana = fakeDevice('ana');
  ana.write('accounts', account('acc-1'));
  const result = await engineFor(ana, remote).syncOnce();
  assert.ok(isClockSkewed(result.clockSkewMs));
  assert.equal(isClockSkewed(60 * 1000), false);
});

test('espera entre tentativas cresce e tem teto', () => {
  const noJitter = () => 0;
  assert.equal(backoffDelay(1, noJitter), 1000);
  assert.equal(backoffDelay(3, noJitter), 4000);
  assert.equal(backoffDelay(20, noJitter), 30000);
});

// --- Documento ---------------------------------------------------------------------------------

test('documento: rejeita arquivos que não são do LEDGER, malformados ou com conteúdo perigoso', () => {
  const now = tick();
  assert.equal(parseSyncDocument('', { now }).reason, 'empty');
  assert.equal(parseSyncDocument('{', { now }).reason, 'invalid');
  assert.equal(parseSyncDocument({ format: 'outro' }, { now }).reason, 'invalid');
  assert.equal(parseSyncDocument({ format: 'ledger-sync-encrypted' }, { now }).reason, 'invalid');
  assert.equal(parseSyncDocument({ format: 'ledger-sync', formatVersion: 99, stores: {} }, { now }).reason, 'newerVersion');
  const evil = buildSyncDocument({ accounts: [account('"><img src=x onerror=alert(1)>')] }, { now, deviceId: 'd' });
  assert.equal(parseSyncDocument(JSON.stringify(evil), { now }).reason, 'invalid');
  const duplicated = buildSyncDocument({ accounts: [account('a'), account('a')] }, { now, deviceId: 'd' });
  assert.equal(parseSyncDocument(duplicated, { now }).reason, 'invalid');
  const badColor = buildSyncDocument({ categories: [{ ...account('c1'), color: 'red;background:url(x)' }] }, { now, deviceId: 'd' });
  assert.equal(parseSyncDocument(badColor, { now }).reason, 'invalid');
});

test('documento: membros são limpos, registros antigos são migrados e coleções internas ficam de fora', () => {
  const now = tick();
  const doc = buildSyncDocument({ accounts: [{ id: 'a1', spaceId: 's1', name: 'Antiga', version: 4, createdAt: now, updatedAt: now }], outbox: [{ opId: 'x' }] }, { now, deviceId: 'd' });
  doc.members = { 'm-1': { displayName: 'Ana'.repeat(100), email: 'ana@x.com', color: 'javascript:alert(1)', extra: 'x' }, '<bad>': { displayName: 'X' } };
  const parsed = parseSyncDocument(JSON.stringify(doc), { now });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.document.stores.accounts[0].rev, 4);
  assert.equal(parsed.document.stores.accounts[0].deleted, false);
  assert.equal('outbox' in parsed.document.stores, false);
  assert.deepEqual(Object.keys(parsed.document.members), ['m-1']);
  assert.equal(parsed.document.members['m-1'].color, null);
  assert.equal(parsed.document.members['m-1'].displayName.length, 120);
  assert.equal('extra' in parsed.document.members['m-1'], false);
});

test('hasUserData: o espaço e as categorias padrão sozinhos não contam como dados', () => {
  assert.equal(hasUserData({ spaces: [account('s1')], categories: [account('c1')] }), false);
  assert.equal(hasUserData({ transactions: [account('t1', { deleted: true, deletedAt: tick() })] }), false);
  assert.equal(hasUserData({ transactions: [account('t1')] }), true);
});

// --- Google Drive ----------------------------------------------------------------------------

function fakeDriveApi(initialText = '') {
  const state = { text: initialText, version: 1, trashed: false, canEdit: true };
  const meta = () => ({ id: 'f1', name: 'controle-financeiro.json', headRevisionId: `h${state.version}`, modifiedTime: new Date(clock).toISOString(), trashed: state.trashed, ownedByMe: true, capabilities: { canEdit: state.canEdit } });
  return {
    state,
    getFile: async () => meta(),
    download: async () => state.text,
    updateContent: async (fileId, content) => {
      state.text = content;
      state.version += 1;
      return meta();
    },
  };
}

test('DriveAdapter: arquivo vazio vira documento sem registros; gravar muda a revisão', async () => {
  const api = fakeDriveApi('');
  const adapter = createDriveAdapter({ api, fileId: 'f1', deviceId: 'd1', now: tick });
  const { revision, document } = await adapter.read();
  assert.equal(revision, 'h1');
  assert.deepEqual(document.stores.accounts, []);
  const written = await adapter.write(buildSyncDocument({ accounts: [account('a1')] }, { now: tick(), deviceId: 'd1' }));
  assert.equal(written.revision, 'h2');
  assert.equal((await adapter.load(['accounts'])).accounts[0].id, 'a1');
});

test('DriveAdapter: arquivo na lixeira e conteúdo inválido viram erros com código', async () => {
  const api = fakeDriveApi('não é json');
  const adapter = createDriveAdapter({ api, fileId: 'f1', deviceId: 'd1', now: tick });
  await assert.rejects(adapter.read(), (error) => error.code === 'invalidRemote');
  api.state.trashed = true;
  await assert.rejects(adapter.getRevision(), (error) => error.code === 'notFound');
});

test('DriveAdapter cumpre o contrato e funciona com o motor de ponta a ponta', async () => {
  const api = fakeDriveApi('');
  const adapter = createDriveAdapter({ api, fileId: 'f1', deviceId: 'd1', now: tick });
  for (const method of ['init', 'load', 'save', 'subscribe', 'disconnect', 'getStatus']) assert.equal(typeof adapter[method], 'function');
  const ana = fakeDevice('ana');
  ana.write('accounts', account('a1'));
  const result = await createSyncEngine({ local: ana, remote: adapter, deviceId: 'd1', now: tick, sleep: async () => {} }).syncOnce();
  assert.equal(result.pushed, true);
  assert.equal(JSON.parse(api.state.text).stores.accounts[0].id, 'a1');
  await adapter.save([{ store: 'accounts', key: 'a1', delete: true }]);
  assert.equal(JSON.parse(api.state.text).stores.accounts.length, 0);
});

test('erros do Google viram códigos estáveis', () => {
  assert.equal(driveError(401).code, 'auth');
  assert.equal(driveError(403, 'userRateLimitExceeded').code, 'rateLimit');
  assert.equal(driveError(403, 'insufficientFilePermissions').code, 'forbidden');
  assert.equal(driveError(404).code, 'notFound');
  assert.equal(driveError(503).retryable, true);
  assert.equal(revisionOf({ version: '7' }), 'v7');
});

test('papel no arquivo: dono, editor ou leitor', () => {
  assert.equal(roleOf({ ownedByMe: true }), 'owner');
  assert.equal(roleOf({ ownedByMe: false, capabilities: { canEdit: true } }), 'editor');
  assert.equal(roleOf({ ownedByMe: false, capabilities: { canEdit: false } }), 'viewer');
});

test('credenciais públicas do Google embutidas no app: formato válido e nenhum segredo', () => {
  assert.deepEqual(Object.keys(GOOGLE_CONFIG).sort(), ['apiKey', 'appId', 'clientId']);
  assert.match(GOOGLE_CONFIG.clientId, /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/);
  assert.match(GOOGLE_CONFIG.apiKey, /^AIza[A-Za-z0-9_-]{35}$/);
  assert.match(GOOGLE_CONFIG.appId, /^[0-9]{5,20}$/);
  // O número do projeto é o começo do Client ID: os dois vêm do mesmo cadastro.
  assert.ok(GOOGLE_CONFIG.clientId.startsWith(GOOGLE_CONFIG.appId + '-'));
  assert.equal(canUsePicker(), true);
  assert.ok(Object.isFrozen(GOOGLE_CONFIG));
  // Chave secreta do cliente (começa com GOCSPX-) nunca pode estar no código.
  assert.ok(!JSON.stringify(GOOGLE_CONFIG).includes('GOCSPX'));
});

test('membro: id igual em todos os aparelhos da pessoa e sem o e-mail dentro', () => {
  const a = memberFromAccount({ email: 'Ana@Gmail.com', displayName: 'Ana' });
  const b = memberFromAccount({ email: 'ana@gmail.com', displayName: 'Ana Souza' });
  assert.equal(a.id, b.id);
  assert.ok(!a.id.includes('ana'));
  assert.match(a.id, /^[0-9a-f-]{36}$/);
});

test('fila de envio: uma entrada por registro sincronizável, nenhuma para coleções internas', () => {
  let n = 0;
  const entries = outboxEntriesFor(
    [
      { store: 'accounts', record: { id: 'a1' } },
      { store: 'appMeta', record: { key: 'x' } },
      { store: 'transactions', key: 't1', delete: true },
    ],
    { now: 'agora', makeId: () => `op${(n += 1)}` }
  );
  assert.deepEqual(entries, [
    { store: 'outbox', record: { opId: 'op1', store: 'accounts', key: 'a1', at: 'agora' } },
    { store: 'outbox', record: { opId: 'op2', store: 'transactions', key: 't1', at: 'agora' } },
  ]);
});
