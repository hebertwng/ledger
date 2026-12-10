import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRecord, stampLocalWrite, migrateStores, SCHEMA_VERSION, DATA_STORES } from '../js/storage/recordModel.js';
import { planSchemaMigration } from '../js/storage/migrations.js';
import { deterministicId } from '../js/utils/ids.js';

const now = '2026-12-09T12:00:00.000Z';

// Registro como o app gravava antes da sincronização (esquema 1).
const legacy = {
  id: '3f1c2a9e-0000-4000-8000-000000000001',
  spaceId: 's1',
  name: 'Conta',
  initialBalanceCents: 1000,
  createdAt: '2026-01-10T00:00:00.000Z',
  updatedAt: '2026-02-10T00:00:00.000Z',
  createdBy: 'local-user',
  updatedBy: 'local-user',
  deletedAt: null,
  version: 4,
};

test('normalizeRecord acrescenta rev e deleted sem mudar os dados do usuário', () => {
  const migrated = normalizeRecord(legacy, { now });
  assert.equal(migrated.rev, 4);
  assert.equal(migrated.version, 4);
  assert.equal(migrated.deleted, false);
  assert.equal(migrated.name, 'Conta');
  assert.equal(migrated.initialBalanceCents, 1000);
  assert.equal(migrated.updatedAt, legacy.updatedAt);
});

test('normalizeRecord completa campos ausentes de registros muito antigos', () => {
  const migrated = normalizeRecord({ id: 'x', name: 'Sem metadados' }, { now });
  assert.equal(migrated.createdAt, now);
  assert.equal(migrated.updatedAt, now);
  assert.equal(migrated.createdBy, 'local-user');
  assert.equal(migrated.updatedBy, 'local-user');
  assert.equal(migrated.rev, 1);
  assert.equal(migrated.deletedAt, null);
});

test('normalizeRecord marca deleted a partir de deletedAt (e vice-versa)', () => {
  assert.equal(normalizeRecord({ ...legacy, deletedAt: '2026-03-01T00:00:00.000Z' }, { now }).deleted, true);
  const fromFlag = normalizeRecord({ ...legacy, deleted: true }, { now });
  assert.equal(fromFlag.deletedAt, legacy.updatedAt);
});

test('normalizeRecord é idempotente', () => {
  const once = normalizeRecord(legacy, { now });
  assert.deepEqual(normalizeRecord(once, { now }), once);
});

test('stampLocalWrite incrementa rev mesmo quando quem gravou não incrementou', () => {
  const existing = normalizeRecord(legacy, { now });
  const written = stampLocalWrite({ ...existing, name: 'Nova', updatedAt: now }, existing, { now });
  assert.equal(written.rev, 5);
  assert.equal(written.version, 5);
  assert.equal(written.createdAt, legacy.createdAt);
});

test('stampLocalWrite de um registro novo começa em rev 1', () => {
  const written = stampLocalWrite({ id: 'n1', name: 'Nova', createdAt: now, updatedAt: now, createdBy: 'ana', updatedBy: 'ana', version: 1 }, undefined, { now });
  assert.equal(written.rev, 1);
  assert.equal(written.deleted, false);
});

test('migrateStores migra só as coleções de dados (não outbox/appMeta)', () => {
  const migrated = migrateStores({ accounts: [legacy], outbox: [{ opId: 'o1' }] }, { now });
  assert.equal(migrated.accounts[0].rev, 4);
  assert.equal('outbox' in migrated, false);
  assert.deepEqual(migrated.transactions, []);
  assert.equal(DATA_STORES.includes('appMeta'), false);
});

test('planSchemaMigration: dados antigos são migrados com cópia de segurança antes', () => {
  const plan = planSchemaMigration(undefined, { accounts: [legacy] }, { now });
  assert.equal(plan.fromVersion, 1);
  assert.equal(plan.toVersion, SCHEMA_VERSION);
  assert.equal(plan.needsBackup, true);
  assert.equal(plan.stores.accounts[0].rev, 4);
});

test('planSchemaMigration: banco novo (vazio) não precisa de cópia; banco já migrado não faz nada', () => {
  assert.equal(planSchemaMigration(undefined, {}, { now }).needsBackup, false);
  assert.equal(planSchemaMigration(SCHEMA_VERSION, { accounts: [legacy] }, { now }), null);
});

test('deterministicId: mesmas partes → mesmo id, em formato UUID; partes diferentes → ids diferentes', () => {
  const a = deterministicId('occurrence', 'serie-1', 3);
  assert.equal(a, deterministicId('occurrence', 'serie-1', 3));
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(a, deterministicId('occurrence', 'serie-1', 4));
  assert.notEqual(a, deterministicId('occurrence', 'serie-2', 3));
  assert.notEqual(deterministicId('a', 'bc'), deterministicId('ab', 'c'));
});
