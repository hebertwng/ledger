import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareRecordVersions, mergeRecordLists, mergeStores, purgeTombstones } from '../js/sync/merge.js';
import { stampLocalWrite } from '../js/storage/recordModel.js';

const base = {
  id: 't1',
  spaceId: 's1',
  description: 'Mercado',
  amountCents: -10000,
  createdAt: '2026-12-01T10:00:00.000Z',
  createdBy: 'ana',
  updatedAt: '2026-12-01T10:00:00.000Z',
  updatedBy: 'ana',
  deleted: false,
  deletedAt: null,
  rev: 1,
  version: 1,
};

const edit = (record, changes) => ({ ...record, ...changes, rev: record.rev + 1, version: record.rev + 1 });

test('conflito: a edição com updatedAt mais recente vence, dos dois lados da mescla', () => {
  const byAna = edit(base, { description: 'Mercado do mês', updatedAt: '2026-12-02T09:00:00.000Z', updatedBy: 'ana' });
  const byBeto = edit(base, { amountCents: -12000, updatedAt: '2026-12-02T09:05:00.000Z', updatedBy: 'beto' });

  const onAna = mergeRecordLists([byAna], [byBeto]);
  const onBeto = mergeRecordLists([byBeto], [byAna]);
  assert.deepEqual(onAna.merged, [byBeto]);
  assert.deepEqual(onBeto.merged, [byBeto]);
  assert.deepEqual(onAna.toLocal, [byBeto]); // Ana precisa gravar a versão do Beto.
  assert.equal(onAna.remoteChanged, false); // O remoto já tem o vencedor.
  assert.equal(onBeto.remoteChanged, true); // Beto precisa enviar a versão dele.
});

test('mesmo registro editado por dois membros no mesmo instante: desempata por rev e depois por autor', () => {
  const sameTime = '2026-12-02T09:00:00.000Z';
  const byAna = { ...base, description: 'A', updatedAt: sameTime, updatedBy: 'ana', rev: 3, version: 3 };
  const byBeto = { ...base, description: 'B', updatedAt: sameTime, updatedBy: 'beto', rev: 2, version: 2 };
  assert.ok(compareRecordVersions(byAna, byBeto) > 0); // rev maior vence

  const byBetoSameRev = { ...byBeto, rev: 3, version: 3 };
  assert.ok(compareRecordVersions(byBetoSameRev, byAna) > 0); // 'beto' > 'ana'
  // O resultado não depende de quem mescla.
  assert.deepEqual(mergeRecordLists([byAna], [byBetoSameRev]).merged, mergeRecordLists([byBetoSameRev], [byAna]).merged);
});

test('exclusão × edição: a exclusão mais recente remove o registro', () => {
  const edited = edit(base, { description: 'Editado', updatedAt: '2026-12-02T09:00:00.000Z', updatedBy: 'ana' });
  const deleted = edit(base, { deleted: true, deletedAt: '2026-12-02T10:00:00.000Z', updatedAt: '2026-12-02T10:00:00.000Z', updatedBy: 'beto' });
  const { merged } = mergeRecordLists([edited], [deleted]);
  assert.equal(merged[0].deleted, true);
});

test('exclusão × edição: a edição feita depois da exclusão mantém o registro', () => {
  const deleted = edit(base, { deleted: true, deletedAt: '2026-12-02T09:00:00.000Z', updatedAt: '2026-12-02T09:00:00.000Z', updatedBy: 'beto' });
  const edited = edit(base, { description: 'Editado depois', updatedAt: '2026-12-02T10:00:00.000Z', updatedBy: 'ana' });
  const { merged } = mergeRecordLists([deleted], [edited]);
  assert.equal(merged[0].deleted, false);
  assert.equal(merged[0].description, 'Editado depois');
});

test('relógio dessincronizado: editar depois de receber uma versão "do futuro" ainda vence', () => {
  // O aparelho da Ana está 1 hora adiantado e gravou às "11:00" (na verdade, 10:00).
  const fromFastClock = edit(base, { description: 'Ana', updatedAt: '2026-12-02T11:00:00.000Z', updatedBy: 'ana' });
  // Beto recebeu essa versão e editou às 10:30 reais (o relógio dele está certo).
  const betoEdit = stampLocalWrite({ ...fromFastClock, description: 'Beto', updatedAt: '2026-12-02T10:30:00.000Z', updatedBy: 'beto' }, fromFastClock, {
    now: '2026-12-02T10:30:00.000Z',
  });
  assert.equal(betoEdit.updatedAt, '2026-12-02T11:00:00.001Z'); // nunca anda para trás
  assert.equal(betoEdit.rev, fromFastClock.rev + 1);
  const { merged } = mergeRecordLists([fromFastClock], [betoEdit]);
  assert.equal(merged[0].description, 'Beto');
});

test('registro gerado automaticamente e intocado perde para a versão alterada, mesmo sendo mais novo', () => {
  // A gerou a parcela e marcou como paga; B gerou a mesma parcela (mesmo id determinístico) depois.
  const generatedOnA = { ...base, id: 'occ-3', generated: true, status: 'pending' };
  const paidOnA = edit(generatedOnA, { status: 'paid', updatedAt: '2026-12-02T09:00:00.000Z' });
  const generatedOnB = { ...generatedOnA, createdAt: '2026-12-03T08:00:00.000Z', updatedAt: '2026-12-03T08:00:00.000Z', updatedBy: 'beto' };
  const { merged } = mergeRecordLists([generatedOnB], [paidOnA]);
  assert.equal(merged[0].status, 'paid');
});

test('registros que só existem de um lado são mantidos e enviados para o outro', () => {
  const onlyLocal = { ...base, id: 'l1' };
  const onlyRemote = { ...base, id: 'r1' };
  const result = mergeRecordLists([onlyLocal], [onlyRemote]);
  assert.deepEqual(result.merged.map((record) => record.id).sort(), ['l1', 'r1']);
  assert.deepEqual(result.toLocal.map((record) => record.id), ['r1']);
  assert.equal(result.remoteChanged, true);
});

test('lados iguais: nada a gravar em nenhum dos dois', () => {
  const result = mergeRecordLists([base], [{ ...base }]);
  assert.deepEqual(result.toLocal, []);
  assert.equal(result.remoteChanged, false);
});

test('mergeStores mescla cada coleção separadamente', () => {
  const result = mergeStores({ accounts: [{ ...base, id: 'a1' }] }, { transactions: [base] }, ['accounts', 'transactions']);
  assert.equal(result.merged.accounts.length, 1);
  assert.equal(result.merged.transactions.length, 1);
  assert.deepEqual(result.toLocal.transactions, [base]);
});

test('purgeTombstones só remove excluídos antigos e já sincronizados', () => {
  const now = '2026-12-09T00:00:00.000Z';
  const old = { ...base, id: 'old', deleted: true, deletedAt: '2026-08-01T00:00:00.000Z' };
  const recent = { ...base, id: 'recent', deleted: true, deletedAt: '2026-12-01T00:00:00.000Z' };
  const live = { ...base, id: 'live' };
  assert.deepEqual(
    purgeTombstones([old, recent, live], { now, lastConfirmedSyncAt: '2026-12-08T00:00:00.000Z' }).map((record) => record.id),
    ['recent', 'live']
  );
  // Sem sincronização confirmada, nada é removido.
  assert.equal(purgeTombstones([old, recent, live], { now, lastConfirmedSyncAt: null }).length, 3);
  // Excluído há muito tempo, mas depois da última sincronização confirmada: ainda não sai.
  assert.equal(purgeTombstones([old], { now, lastConfirmedSyncAt: '2026-07-01T00:00:00.000Z' }).length, 1);
});
