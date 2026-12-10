// Dicas da Ledi ao passar o mouse (ou o dedo) por uma opção: o que acontece se a pessoa escolher.
//
// hintFor(element, t) devolve { text, state, tone } ou null. A ordem das regras:
//   1. data-ledi-hint="chave"   texto escrito para aquela opção
//   2. itens do menu (data-route) uma frase por tela; na tela aberta, "você já está aqui"
//   3. o tipo da ação, pelo rótulo (excluir, criar, editar, salvar, cancelar, baixar...)
//   4. opções de listas e seletores
//   5. qualquer outra opção: a Ledi só lê o rótulo
// O texto vai para o balão com textContent (nunca como HTML).

// Opções que a Ledi comenta. Campos de digitar ficam de fora: ali a pessoa já sabe o que faz.
export const HINT_TARGETS = 'a[href], button, [role="option"], [role="radio"], [role="tab"], [role="menuitem"], label.switch, label.button, summary, select';

const MAX_LABEL = 60;

// Rótulo visível ou acessível da opção, numa linha só.
export function labelOf(element) {
  const raw = element.getAttribute('aria-label') || element.getAttribute('title') || element.textContent || '';
  const label = raw.replace(/\s+/g, ' ').trim();
  return label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL - 1)}…` : label;
}

// Tipo da ação pelo rótulo (português e inglês) ou pela classe do botão.
const ACTION_RULES = [
  ['danger', /\b(excluir|apagar|remover|descartar|desconectar|delete|remove|discard|disconnect|erase)\b/i],
  ['create', /^(\+\s*)?(nov[oa]s?|adicionar|criar|convidar|new|add|create|invite)\b/i],
  ['edit', /^(editar|alterar|renomear|edit|change|rename)\b/i],
  ['save', /^(salvar|aplicar|confirmar|concluir|save|apply|confirm|done)\b/i],
  ['month', /(m[eê]s anterior|pr[oó]ximo m[eê]s|m[eê]s atual|previous month|next month|current month)/i],
  ['cancel', /^(cancelar|fechar|cancel|close)\b|^(voltar|back)$/i],
  ['download', /\b(baixar|exportar|imprimir|download|export|print)\b/i],
  ['restore', /\b(restaurar|importar|escolher arquivo|restore|import|choose file)\b/i],
  ['pay', /\b(pagar|marcar como pag[oa]|receber|pay|mark as paid|receive)\b/i],
  ['sync', /\b(sincronizar|entrar com google|entrar de novo|sync|sign in)\b/i],
  ['open', /^(abrir|ver|open|view|show)\b/i],
];

export function actionOf(element, label) {
  if (element.classList.contains('button--danger')) return 'danger';
  for (const [action, pattern] of ACTION_RULES) {
    if (pattern.test(label)) return action;
  }
  if (element.matches('button[type="submit"]')) return 'save';
  return null;
}

const ACTION_STYLE = {
  danger: ['think', 'warn'],
  create: ['wave', ''],
  save: ['ok', 'money'],
  pay: ['ok', 'money'],
};

// O <select> original por trás do seletor do app (fica ao lado do botão, escondido).
function enhancedSelectOf(button) {
  const combo = button.closest?.('.combo');
  if (!combo) return null;
  if (combo.previousElementSibling?.tagName === 'SELECT') return combo.previousElementSibling;
  return combo.parentElement?.querySelector('select') || null;
}

/**
 * @param {Element} element a opção sob o mouse/dedo (já resolvida com closest(HINT_TARGETS))
 * @param {(key: string, params?: object) => string} t tradução
 * @param {{ currentRoute?: string }} context
 */
export function hintFor(element, t, { currentRoute = '' } = {}) {
  if (!element) return null;
  // Opção desativada: a Ledi explica que ainda não dá (em vez de ficar calada).
  if (element.matches(':disabled, [aria-disabled="true"], .is-disabled')) {
    return labelOf(element) ? { text: t('mascot.hint.disabled', { label: labelOf(element) }), state: 'think', tone: '' } : null;
  }

  const explicit = element.closest('[data-ledi-hint]')?.getAttribute('data-ledi-hint');
  if (explicit) return { text: t(explicit), state: 'look', tone: '' };

  const newKind = element.getAttribute('data-new-kind');
  if (newKind) return { text: t(`mascot.hint.newKind.${newKind}`), state: 'wave', tone: '' };

  const route = element.getAttribute('data-route');
  if (route) {
    if (route === currentRoute) return { text: t('mascot.hint.here'), state: 'wave', tone: '' };
    const key = `mascot.hint.route.${route}`;
    const text = t(key);
    if (text !== key) return { text, state: 'look', tone: '' };
  }

  if (element.matches('select')) {
    // Rótulo do campo, nunca o texto das opções (o select contém todas elas).
    const forLabel = element.id ? element.ownerDocument.querySelector(`label[for="${CSS.escape(element.id)}"]`) : null;
    const fieldLabel = element.getAttribute('aria-label') || forLabel?.textContent || element.closest('.form-field')?.querySelector('label')?.textContent || '';
    const name = fieldLabel.replace(/\s+/g, ' ').trim();
    return { text: name ? t('mascot.hint.select', { label: name }) : t('mascot.hint.selectPlain'), state: 'look', tone: '' };
  }
  // Seletor do app (js/utils/selectEnhancer.js): aria-label = "Campo: valor atual".
  if (element.matches('[aria-haspopup="listbox"]')) {
    const [field, ...rest] = labelOf(element).split(': ');
    const value = rest.join(': ');
    // Sem nada escolhido (o filtro mostra só o nome do campo): convida a escolher.
    const select = enhancedSelectOf(element);
    if (field && select && !select.value) return { text: t('mascot.hint.comboEmpty', { field }), state: 'look', tone: '' };
    if (field && value) return { text: t('mascot.hint.combo', { field, value }), state: 'look', tone: '' };
  }

  const label = labelOf(element);
  if (!label) return null;

  const action = actionOf(element, label);
  if (action) {
    const [state, tone] = ACTION_STYLE[action] || ['look', ''];
    return { text: t(`mascot.hint.action.${action}`, { label }), state, tone };
  }

  if (element.matches('[role="option"], [role="radio"], [role="tab"]')) {
    return { text: t('mascot.hint.option', { label }), state: 'look', tone: '' };
  }
  if (element.matches('label.switch')) return { text: t('mascot.hint.switch', { label }), state: 'look', tone: '' };
  if (element.matches('a[target="_blank"]')) return { text: t('mascot.hint.external', { label }), state: 'look', tone: '' };
  return { text: t('mascot.hint.generic', { label }), state: 'look', tone: '' };
}
