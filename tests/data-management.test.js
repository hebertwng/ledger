import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateBackup, summarizeBackup, BACKUP_FORMAT, MOVEMENT_STORES } from '../js/services/dataManagementRepository.js';

const validBackup = {
  format: BACKUP_FORMAT,
  version: 1,
  exportedAt: '2026-11-11T12:00:00.000Z',
  stores: {
    spaces: [{ id: 's1' }],
    accounts: [{ id: 'a1' }, { id: 'a2', deletedAt: '2026-11-01' }],
    categories: [{ id: 'c1' }],
    transactions: [{ id: 't1' }, { id: 't2' }],
  },
};

test('cópia válida é aceita e coleções ausentes viram listas vazias', () => {
  const result = validateBackup(validBackup);
  assert.equal(result.ok, true);
  assert.deepEqual(result.stores.creditCards, []);
  assert.equal(result.stores.transactions.length, 2);
});

test('arquivo que não é cópia do LEDGER é recusado', () => {
  assert.deepEqual(validateBackup(null), { ok: false, reason: 'invalidFile' });
  assert.deepEqual(validateBackup({ foo: 1 }), { ok: false, reason: 'notLedger' });
});

test('cópia no formato novo (2, com rev/deleted/generated) é aceita, assim como a antiga (1)', () => {
  const v2 = {
    ...validBackup,
    version: 2,
    schemaVersion: 2,
    stores: { ...validBackup.stores, transactions: [{ id: 't1', rev: 3, version: 3, deleted: false, generated: true, deletedAt: null }] },
  };
  assert.equal(validateBackup(v2).ok, true);
  assert.equal(validateBackup({ ...validBackup, version: 1 }).ok, true);
});

test('campos novos com tipo errado são recusados', () => {
  const withTransactions = (transactions) => validateBackup({ ...validBackup, version: 2, stores: { ...validBackup.stores, transactions } });
  assert.equal(withTransactions([{ id: 't1', deleted: 'sim' }]).ok, false);
  assert.equal(withTransactions([{ id: 't1', rev: 1.5 }]).ok, false);
});

test('cópia de versão mais nova é recusada', () => {
  assert.deepEqual(validateBackup({ ...validBackup, version: 99 }), { ok: false, reason: 'newerVersion' });
});

test('coleção que não é lista torna o arquivo inválido', () => {
  assert.deepEqual(validateBackup({ ...validBackup, stores: { ...validBackup.stores, accounts: 'x' } }), { ok: false, reason: 'invalidFile' });
});

test('cópia sem espaço financeiro é recusada', () => {
  assert.deepEqual(validateBackup({ ...validBackup, stores: { ...validBackup.stores, spaces: [] } }), { ok: false, reason: 'empty' });
});

test('registro com HTML em campo de tipo, id ou cor é recusado', () => {
  const withStores = (stores) => validateBackup({ ...validBackup, stores: { ...validBackup.stores, ...stores } });
  assert.deepEqual(withStores({ accounts: [{ id: 'a1', type: '<img src=x onerror=alert(1)>' }] }), { ok: false, reason: 'invalidFile' });
  assert.deepEqual(withStores({ accounts: [{ id: '"><script>x</script>' }] }), { ok: false, reason: 'invalidFile' });
  assert.deepEqual(withStores({ categories: [{ id: 'c1', color: 'red;background:url(x)' }] }), { ok: false, reason: 'invalidFile' });
  assert.deepEqual(withStores({ transactions: [{ id: 't1', accountId: 'a1" onclick="x' }] }), { ok: false, reason: 'invalidFile' });
});

test('registro sem chave, com valor não inteiro ou chave repetida é recusado', () => {
  const withStores = (stores) => validateBackup({ ...validBackup, stores: { ...validBackup.stores, ...stores } });
  assert.deepEqual(withStores({ accounts: [{ name: 'sem id' }] }), { ok: false, reason: 'invalidFile' });
  assert.deepEqual(withStores({ transactions: [{ id: 't1', amountCents: '100' }] }), { ok: false, reason: 'invalidFile' });
  assert.deepEqual(withStores({ transactions: [{ id: 't1', amountCents: 10.5 }] }), { ok: false, reason: 'invalidFile' });
  assert.deepEqual(withStores({ transactions: [{ id: 't1' }, { id: 't1' }] }), { ok: false, reason: 'invalidFile' });
  assert.deepEqual(withStores({ transactions: [{ id: 't1', date: '2026-1-5' }] }), { ok: false, reason: 'invalidFile' });
});

test('cópia sem versão numérica é recusada', () => {
  assert.deepEqual(validateBackup({ ...validBackup, version: undefined }), { ok: false, reason: 'invalidFile' });
  assert.deepEqual(validateBackup({ ...validBackup, version: 'abc' }), { ok: false, reason: 'invalidFile' });
});

test('registros completos no formato real do app são aceitos', () => {
  const result = validateBackup({
    ...validBackup,
    stores: {
      spaces: [{ id: '3f1c2a9e-0000-4000-8000-000000000001', name: 'Pessoal', createdBy: 'local-user', createdAt: '2026-11-11T12:00:00.000Z' }],
      transactionSeries: [
        {
          id: 's1', spaceId: 'sp', kind: 'installment', installmentAmountsCents: [-334, -333, -333], frequency: 'monthly', startDate: '2026-11-10', endDate: null,
          template: { kind: 'expense', description: 'TV <4K>', amountCents: -334, categoryId: null, accountId: 'a1', creditCardId: null, firstStatus: 'pending' },
          version: 2,
        },
      ],
      categories: [{ id: 'c1', name: 'Mercado & Cia', kind: 'expense', icon: 'utensils', color: '#2bb5a9', parentId: null }],
      invoices: [{ id: 'i1', creditCardId: 'k1', referenceMonth: '2026-11', closingDate: '2026-11-05', dueDate: '2026-11-12', paidAt: null }],
      appMeta: [{ key: 'qualquer coisa', value: { nested: true } }],
    },
  });
  assert.equal(result.ok, true);
});

test('resumo ignora registros excluídos', () => {
  const { stores } = validateBackup(validBackup);
  assert.deepEqual(summarizeBackup(stores), { accounts: 1, creditCards: 0, categories: 1, transactions: 2 });
});

test('apagar movimentações não inclui os cadastros', () => {
  for (const store of ['spaces', 'accounts', 'creditCards', 'categories', 'budgets']) {
    assert.equal(MOVEMENT_STORES.includes(store), false);
  }
  assert.ok(MOVEMENT_STORES.includes('transactions'));
  assert.ok(MOVEMENT_STORES.includes('invoices'));
});
