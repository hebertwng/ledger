import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLediSystemPrompt,
  buildContents,
  parseLediReply,
  matchCategory,
  matchSource,
  toFormPrefill,
  MAX_HISTORY_MESSAGES,
} from '../js/ai/lediAssistant.js';

const categories = [
  { id: 'c-food', name: 'Alimentação', kind: 'expense' },
  { id: 'c-market', name: 'Mercado', kind: 'expense' },
  { id: 'c-salary', name: 'Salário', kind: 'income' },
  { id: 'c-old', name: 'Antiga', kind: 'expense', deletedAt: '2026-01-01' },
];
const accounts = [
  { id: 'a1', name: 'Nubank Conta' },
  { id: 'a2', name: 'Carteira' },
  { id: 'a3', name: 'Itaú antigo', archived: true },
];
const cards = [{ id: 'k1', name: 'Nubank Roxinho' }, { id: 'k2', name: 'Visa Itaú' }];

test('ledi: o prompt leva só nomes de categorias (nunca contas ou cartões) e muda com idioma e gênero', () => {
  const prompt = buildLediSystemPrompt({ locale: 'pt-BR', today: '2026-12-10', gender: 'f', categories });
  assert.match(prompt, /a Ledi, a mascote/);
  assert.match(prompt, /Hoje é 2026-12-10/);
  assert.match(prompt, /Categorias de despesa: Alimentação \| Mercado/);
  assert.match(prompt, /Categorias de receita: Salário/);
  assert.ok(!prompt.includes('Antiga'));
  for (const name of ['Nubank', 'Carteira', 'Visa']) assert.ok(!prompt.includes(name));
  assert.ok(!prompt.includes('Resumo do mês que a pessoa aceitou'));
  assert.match(buildLediSystemPrompt({ locale: 'pt-BR', today: '2026-12-10', gender: 'm', categories }), /o Ledi, o mascote/);
  assert.match(buildLediSystemPrompt({ locale: 'en-US', today: '2026-12-10', categories, summaryText: 'Income: $1' }), /agreed to share:\nIncome: \$1/);
});

test('ledi: histórico enviado tem só as últimas mensagens, sem as locais', () => {
  const history = Array.from({ length: 20 }, (_, index) => ({ role: index % 2 ? 'ledi' : 'user', text: `m${index}` }));
  history.push({ role: 'ledi', text: 'aviso local', local: true });
  const contents = buildContents(history.filter((message) => !message.local));
  assert.equal(contents.length, MAX_HISTORY_MESSAGES);
  assert.equal(contents.at(-1).parts[0].text, 'm19');
  assert.equal(contents.at(-1).role, 'model');
  assert.equal(buildContents([{ role: 'user', text: 'x'.repeat(5000) }])[0].parts[0].text.length, 1000);
});

test('ledi: resposta do Gemini é conferida antes de virar lançamento', () => {
  const parsed = parseLediReply(
    {
      reply: 'Anotei!',
      transactions: [
        { kind: 'expense', amount: 52.9, date: '2026-12-09', description: 'Mercado\n<b>x</b>', category: 'Mercado', source: 'cartão Nubank', paid: true },
        { kind: 'income', amount: '3500', date: '2026-02-30', description: 'Salário', category: 'Salário', source: '' },
        { kind: 'transfer', amount: 10, date: '2026-12-09', description: 'x', category: '', source: '' },
        { kind: 'expense', amount: -0, date: '2026-12-09', description: 'zero', category: '', source: '' },
        { kind: 'expense', amount: 'abc', date: '2026-12-09', description: 'nan', category: '', source: '' },
      ],
    },
    { today: '2026-12-10' }
  );
  assert.equal(parsed.reply, 'Anotei!');
  assert.equal(parsed.transactions.length, 2);
  assert.deepEqual(parsed.transactions[0], { kind: 'expense', amountCents: 5290, date: '2026-12-09', description: 'Mercado <b>x</b>', category: 'Mercado', source: 'cartão Nubank', paid: true });
  assert.equal(parsed.transactions[1].date, '2026-12-10'); // 30/02 não existe → hoje
  assert.equal(parsed.transactions[1].paid, null);
  assert.deepEqual(parseLediReply(null, { today: '2026-12-10' }), { reply: '', transactions: [] });
});

test('ledi: categoria e conta/cartão são procurados no aparelho', () => {
  assert.equal(matchCategory('mercado', categories, 'expense'), 'c-market');
  assert.equal(matchCategory('Alimentacao', categories, 'expense'), 'c-food');
  assert.equal(matchCategory('Salário', categories, 'expense'), null);
  assert.equal(matchCategory('', categories, 'expense'), null);

  assert.equal(matchSource('cartão Nubank', { accounts, cards, kind: 'expense' }), 'card:k1');
  assert.equal(matchSource('conta do Nubank', { accounts, cards, kind: 'expense' }), 'account:a1');
  assert.equal(matchSource('no Nubank', { accounts, cards, kind: 'income' }), 'account:a1');
  assert.equal(matchSource('carteira', { accounts, cards, kind: 'expense' }), 'account:a2');
  assert.equal(matchSource('Itaú', { accounts, cards, kind: 'income' }), '');
  assert.equal(matchSource('Bradesco', { accounts, cards, kind: 'expense' }), '');
  assert.equal(matchSource('', { accounts, cards, kind: 'expense' }), '');
});

test('ledi: lançamento entendido vira campos do formulário', () => {
  const prefill = toFormPrefill(
    { kind: 'expense', amountCents: 125090, date: '2026-12-09', description: 'Mercado', category: 'Mercado', source: 'cartão Visa', paid: null },
    { categories, accounts, cards, locale: 'pt-BR' }
  );
  assert.deepEqual(prefill, { description: 'Mercado', amount: '1.250,90', date: '2026-12-09', categoryId: 'c-market', target: 'card:k2', settled: false });
});
