import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionOf, hintFor } from '../js/core/mascotHints.js';

// Elemento falso, o suficiente para as regras (roda no Node, sem navegador).
function fakeElement({ label = '', classes = [], attrs = {}, matches = [] } = {}) {
  const element = {
    textContent: label,
    classList: { contains: (name) => classes.includes(name) },
    getAttribute: (name) => (name in attrs ? attrs[name] : null),
    matches: (selector) => matches.some((item) => selector.includes(item)),
    closest: (selector) => (selector === '[data-ledi-hint]' && attrs['data-ledi-hint'] ? element : null),
  };
  return element;
}

// Tradução falsa: devolve "T:" + chave (uma chave sem tradução voltaria igual a ela mesma).
const t = (key, params = {}) => `T:${key}${params.label ? `|${params.label}` : ''}`;

test('dicas: o tipo da ação vem do rótulo, em português e inglês', () => {
  assert.equal(actionOf(fakeElement(), 'Excluir'), 'danger');
  assert.equal(actionOf(fakeElement(), 'Delete'), 'danger');
  assert.equal(actionOf(fakeElement(), 'Nova conta'), 'create');
  assert.equal(actionOf(fakeElement(), 'New account'), 'create');
  assert.equal(actionOf(fakeElement(), 'Salvar'), 'save');
  assert.equal(actionOf(fakeElement(), 'Cancelar'), 'cancel');
  assert.equal(actionOf(fakeElement(), 'Baixar cópia'), 'download');
  assert.equal(actionOf(fakeElement(), 'Entrar com Google'), 'sync');
  assert.equal(actionOf(fakeElement({ classes: ['button--danger'] }), 'Sair'), 'danger');
  assert.equal(actionOf(fakeElement(), 'Relatórios'), null);
  assert.equal(actionOf(fakeElement(), 'Voltar para o mês atual'), 'month');
  assert.equal(actionOf(fakeElement(), 'Voltar'), 'cancel');
});

test('dicas: menu, tela atual, texto próprio e opção desativada', () => {
  const nav = fakeElement({ label: 'Contas', attrs: { 'data-route': '/accounts' } });
  assert.equal(hintFor(nav, t, { currentRoute: '/dashboard' }).text, 'T:mascot.hint.route./accounts');
  assert.equal(hintFor(nav, t, { currentRoute: '/accounts' }).text, 'T:mascot.hint.here');
  const own = fakeElement({ label: 'x', attrs: { 'data-ledi-hint': 'mascot.hint.collapse' } });
  assert.equal(hintFor(own, t).text, 'T:mascot.hint.collapse');
  const disabled = fakeElement({ label: 'Salvar', matches: [':disabled'] });
  assert.equal(hintFor(disabled, t).text, 'T:mascot.hint.disabled|Salvar');
  const empty = fakeElement({ label: '   ' });
  assert.equal(hintFor(empty, t), null);
});

test('dicas: rótulo longo é encurtado e vai como texto', () => {
  const long = fakeElement({ label: `<b>${'a'.repeat(100)}</b>` });
  const hint = hintFor(long, t);
  assert.equal(hint.text.split('|')[1].length, 60);
  assert.ok(hint.text.startsWith('T:mascot.hint.generic|<b>'));
});
