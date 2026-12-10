// Conversa com Ledi (D33). Com a chave do Gemini configurada, clicar em Ledi abre este painel
// (no lugar da saúde financeira, que continua a um toque). Quem responde é o Gemini, no papel de
// Ledi (lediAssistant.js). A conversa fica só na memória da aba: ao recarregar, recomeça.
//
// Lançar por texto: o Gemini devolve os lançamentos que entendeu; cada um vira um cartão com
// "Conferir e salvar", que abre o formulário de lançamento de sempre já preenchido. Nada é
// gravado sem a pessoa tocar em Salvar no formulário.
import { t, getLocale } from '../core/i18n.js';
import { getActiveSpace } from '../core/bootstrap.js';
import { navigateTo } from '../core/router.js';
import { mascotReact, getMascotSettings, openMascotPanel, MASCOT_NAME } from '../core/mascot.js';
import { iconSvg } from '../utils/icons.js';
import { escapeHtml } from '../utils/html.js';
import { todayISODate, formatDateDisplay } from '../utils/dates.js';
import { centsToDisplay } from '../utils/currency.js';
import { listCategories } from '../services/categoryRepository.js';
import { listAccounts } from '../services/accountRepository.js';
import { listCreditCards } from '../services/creditCardRepository.js';
import { openCreateForm, setTransactionsMonth } from '../modules/transactions/index.js';
import { createGeminiClient } from './gemini.js';
import { summaryToText } from './financialSummary.js';
import { markdownToSafeHtml } from './answerFormat.js';
import { loadMonthSummary, monthLabel } from './monthData.js';
import { LEDI_REPLY_SCHEMA, MAX_MESSAGE_LENGTH, buildLediSystemPrompt, buildContents, parseLediReply, toFormPrefill } from './lediAssistant.js';
import { isGeminiAvailable, isGeminiConfigured, getGeminiKey, forgetGeminiKey } from './geminiKeyStore.js';

let messages = []; // { id, role: 'user'|'ledi', text, local?, transactions?, preview?, error? }
let sharedSummary = null; // { month, text } — só depois de a pessoa aceitar enviar
let busy = false;
let pendingAnalyzeMonth = null;
let nextId = 1;
let view = null; // { container, showHealth, close }

const SUGGESTIONS = ['expense', 'income'];

function errorMessage(error) {
  const code = error?.code || error?.message;
  const known = ['invalidKey', 'quota', 'unavailable', 'blocked', 'empty', 'network', 'notSynced'];
  if (known.includes(code)) return t(`gemini.error.${code}`);
  if (['auth', 'cancelled', 'popupBlocked', 'scopeDenied'].includes(code)) return t('gemini.error.access');
  return t('gemini.error.failed');
}

function add(message) {
  messages.push({ id: nextId++, ...message });
  draw();
}

/* ------------------------------------------------------------------ */
/* Desenho                                                             */
/* ------------------------------------------------------------------ */
function transactionCardHtml(message, transaction, index) {
  const kindLabel = t(transaction.kind === 'income' ? 'lediChat.tx.income' : 'lediChat.tx.expense');
  const amount = centsToDisplay(transaction.amountCents, getLocale());
  const facts = [
    formatDateDisplay(transaction.date, getLocale()),
    transaction.categoryName || t('lediChat.tx.noCategory'),
    transaction.sourceName || t('lediChat.tx.chooseSource'),
  ];
  return `
    <li class="ledi-tx ledi-tx--${transaction.kind}">
      <span class="ledi-tx__icon">${iconSvg(transaction.kind === 'income' ? 'arrowUp' : 'arrowDown', { size: 16 })}</span>
      <span class="ledi-tx__main">
        <strong>${escapeHtml(transaction.description || kindLabel)}</strong>
        <small>${facts.map(escapeHtml).join(' · ')}</small>
      </span>
      <span class="ledi-tx__side">
        <strong class="ledi-tx__amount">${transaction.kind === 'expense' ? '−' : '+'} ${escapeHtml(amount)}</strong>
        <button type="button" class="button button--soft button--small" data-open-tx="${message.id}:${index}" data-ledi-hint="mascot.hint.lediChatReview">${t(transaction.opened ? 'lediChat.tx.reopen' : 'lediChat.tx.review')}</button>
      </span>
    </li>
  `;
}

function messageHtml(message) {
  if (message.role === 'user') {
    return `<li class="ledi-msg ledi-msg--user"><p>${escapeHtml(message.text)}</p></li>`;
  }
  const body = message.error ? `<p>${escapeHtml(message.text)}</p>` : markdownToSafeHtml(message.text);
  const preview = message.preview
    ? `
      <details class="gemini-preview" ${message.preview.done ? '' : 'open'}>
        <summary>${t('gemini.analysis.preview')}</summary>
        <pre>${escapeHtml(message.preview.text)}</pre>
      </details>
      ${
        message.preview.done
          ? ''
          : `<div class="ledi-msg__actions">
              <button type="button" class="button button--primary button--small" data-preview-send="${message.id}" data-ledi-hint="mascot.hint.geminiSend">${iconSvg('sparkles', { size: 14 })} ${t('lediChat.preview.send')}</button>
              <button type="button" class="button button--small" data-preview-cancel="${message.id}">${t('lediChat.preview.cancel')}</button>
            </div>`
      }`
    : '';
  const transactions = message.transactions?.length
    ? `<ul class="ledi-tx-list">${message.transactions.map((transaction, index) => transactionCardHtml(message, transaction, index)).join('')}</ul>`
    : '';
  const settingsLink = message.needsKey ? `<a href="#/settings" class="ledi-msg__link" data-close-chat>${t('gemini.analysis.goToSettings')}</a>` : '';
  return `<li class="ledi-msg ledi-msg--ledi ${message.error ? 'is-error' : ''}">${body}${preview}${transactions}${settingsLink}</li>`;
}

function draw() {
  if (!view?.container?.isConnected) return;
  const list = view.container.querySelector('.ledi-chat__messages');
  if (!list) return;
  list.innerHTML = messages.map(messageHtml).join('') + (busy ? `<li class="ledi-msg ledi-msg--ledi ledi-msg--typing" aria-label="${escapeHtml(t('lediChat.typing'))}"><i></i><i></i><i></i></li>` : '');
  list.scrollTop = list.scrollHeight;
  const form = view.container.querySelector('.ledi-chat__form');
  form.querySelector('textarea').disabled = busy;
  form.querySelector('button[type="submit"]').disabled = busy;
  for (const chip of view.container.querySelectorAll('[data-chip]')) chip.disabled = busy && chip.dataset.chip !== 'health';
}

function panelHtml() {
  const name = escapeHtml(MASCOT_NAME);
  return `
    <div class="ledi-chat">
      <header class="ledi-chat__head">
        <div>
          <strong id="mascot-card-title">${t('lediChat.title', { name })}</strong>
          <small>${t('lediChat.poweredBy')}</small>
        </div>
        <button type="button" class="icon-button" data-close-chat aria-label="${escapeHtml(t('lediChat.close'))}">${iconSvg('close', { size: 16 })}</button>
      </header>
      <ol class="ledi-chat__messages" aria-live="polite"></ol>
      <div class="ledi-chat__chips">
        <button type="button" class="ledi-chip" data-chip="analyze" data-ledi-hint="mascot.hint.lediChatAnalyze">${iconSvg('reports', { size: 14 })} ${t('lediChat.chip.analyze')}</button>
        <button type="button" class="ledi-chip" data-chip="health" data-ledi-hint="mascot.hint.lediChatHealth">${iconSvg('budgets', { size: 14 })} ${t('lediChat.chip.health')}</button>
        ${SUGGESTIONS.map((kind) => `<button type="button" class="ledi-chip" data-chip="example-${kind}">${iconSvg(kind === 'income' ? 'arrowUp' : 'arrowDown', { size: 14 })} ${t(`lediChat.chip.${kind}`)}</button>`).join('')}
      </div>
      <form class="ledi-chat__form" autocomplete="off">
        <textarea rows="2" maxlength="${MAX_MESSAGE_LENGTH}" placeholder="${escapeHtml(t('lediChat.placeholder'))}" aria-label="${escapeHtml(t('lediChat.inputLabel'))}"></textarea>
        <button type="submit" class="icon-button ledi-chat__send" aria-label="${escapeHtml(t('lediChat.send'))}" data-ledi-hint="mascot.hint.lediChatSend">${iconSvg('arrowUp', { size: 18 })}</button>
      </form>
      <p class="ledi-chat__privacy">${iconSvg('info', { size: 12 })} ${t('lediChat.privacy')}</p>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* Ações                                                               */
/* ------------------------------------------------------------------ */
async function sendToGemini() {
  busy = true;
  draw();
  mascotReact('lediChatThinking');
  try {
    // Primeiro passo do clique: a chave vem do Drive (pode abrir a janela do Google).
    const apiKey = await getGeminiKey();
    if (!apiKey) {
      add({ role: 'ledi', local: true, needsKey: true, text: t('gemini.analysis.noKey') });
      mascotReact('geminiNeedsKey');
      return;
    }
    const space = await getActiveSpace();
    const [categories, accounts, cards] = space
      ? await Promise.all([listCategories(space.id), listAccounts(space.id), listCreditCards(space.id)])
      : [[], [], []];
    const today = todayISODate();
    const locale = getLocale();
    const systemInstruction = buildLediSystemPrompt({ locale, today, gender: getMascotSettings().gender || 'm', categories, summaryText: sharedSummary?.text || null });
    const contents = buildContents(messages.filter((message) => !message.local));
    const raw = await createGeminiClient({ apiKey }).chat({ systemInstruction, contents, schema: LEDI_REPLY_SCHEMA });
    const { reply, transactions } = parseLediReply(raw, { today });

    const categoriesById = new Map(categories.map((category) => [category.id, category]));
    const sources = new Map([...accounts.map((account) => [`account:${account.id}`, account.name]), ...cards.map((card) => [`card:${card.id}`, card.name])]);
    const prepared = transactions.map((transaction) => {
      const prefill = toFormPrefill(transaction, { categories, accounts, cards, locale });
      return { ...transaction, prefill, categoryName: categoriesById.get(prefill.categoryId)?.name || '', sourceName: sources.get(prefill.target) || '' };
    });
    add({ role: 'ledi', text: reply || t('lediChat.fallbackReply'), transactions: prepared });
    mascotReact(prepared.length ? 'lediChatProposed' : 'lediChatReplied', { count: prepared.length });
  } catch (error) {
    if (error?.code === 'invalidKey') forgetGeminiKey();
    add({ role: 'ledi', local: true, error: true, text: errorMessage(error) });
    mascotReact('geminiError', { message: errorMessage(error) });
  } finally {
    busy = false;
    draw();
  }
}

function sendText(text) {
  const clean = String(text || '').trim().slice(0, MAX_MESSAGE_LENGTH);
  if (!clean || busy) return;
  add({ role: 'user', text: clean });
  sendToGemini();
}

// "Analisar meu mês": mostra antes o resumo exato que iria ao Google.
async function startAnalysis(month = todayISODate().slice(0, 7)) {
  if (busy) return;
  const locale = getLocale();
  const summary = await loadMonthSummary(month);
  if (!summary || summary.transactionCount === 0) {
    add({ role: 'ledi', local: true, text: t('gemini.analysis.empty') });
    mascotReact('geminiEmpty');
    return;
  }
  add({
    role: 'ledi',
    local: true,
    text: t('lediChat.preview.ask', { month: monthLabel(month, locale) }),
    preview: { month, text: summaryToText(summary, locale), done: false },
  });
}

function openTransaction(messageId, index) {
  const message = messages.find((item) => item.id === messageId);
  const transaction = message?.transactions?.[index];
  if (!transaction) return;
  transaction.opened = true;
  openCreateForm(transaction.kind, transaction.prefill);
  setTransactionsMonth(transaction.date.slice(0, 7));
  view?.close();
  if (window.location.hash.replace(/^#/, '') === '/transactions') window.dispatchEvent(new HashChangeEvent('hashchange'));
  else navigateTo('/transactions');
}

function bind(container) {
  const form = container.querySelector('.ledi-chat__form');
  const input = form.querySelector('textarea');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = input.value;
    input.value = '';
    sendText(text);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
    // Esc dentro do campo só limpa o texto (não fecha a conversa sem querer).
    if (event.key === 'Escape' && input.value) {
      event.stopPropagation();
      input.value = '';
    }
  });

  container.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const chip = target.closest('[data-chip]');
    if (chip) {
      const kind = chip.dataset.chip;
      if (kind === 'health') view?.showHealth();
      else if (kind === 'analyze') startAnalysis();
      else if (kind.startsWith('example-')) {
        input.value = t(`lediChat.example.${kind.slice('example-'.length)}`);
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
      return;
    }
    const openTx = target.closest('[data-open-tx]');
    if (openTx) {
      const [messageId, index] = openTx.dataset.openTx.split(':').map(Number);
      openTransaction(messageId, index);
      return;
    }
    const previewSend = target.closest('[data-preview-send]');
    if (previewSend) {
      const message = messages.find((item) => item.id === Number(previewSend.dataset.previewSend));
      if (!message?.preview || busy) return;
      message.preview.done = true;
      sharedSummary = { month: message.preview.month, text: message.preview.text };
      add({ role: 'user', text: t('lediChat.preview.request', { month: monthLabel(message.preview.month, getLocale()) }) });
      sendToGemini();
      return;
    }
    const previewCancel = target.closest('[data-preview-cancel]');
    if (previewCancel) {
      const message = messages.find((item) => item.id === Number(previewCancel.dataset.previewCancel));
      if (message?.preview) message.preview.done = true;
      add({ role: 'ledi', local: true, text: t('lediChat.preview.cancelled') });
      return;
    }
    if (target.closest('[data-close-chat]')) view?.close();
  });
}

/* ------------------------------------------------------------------ */
/* Ligação com o painel de Ledi (js/core/mascot.js)                    */
/* ------------------------------------------------------------------ */
export const lediChatProvider = {
  // Abre a conversa no lugar da saúde financeira só com a sincronização e a chave configuradas.
  shouldOpen() {
    return isGeminiAvailable() && isGeminiConfigured();
  },

  render(container, { showHealth, close }) {
    view = { container, showHealth, close };
    if (!messages.length) {
      add({ role: 'ledi', local: true, text: t('lediChat.greeting', { name: MASCOT_NAME }) });
    }
    container.innerHTML = panelHtml();
    bind(container);
    draw();
    if (pendingAnalyzeMonth) {
      const month = pendingAnalyzeMonth;
      pendingAnalyzeMonth = null;
      startAnalysis(month);
    } else {
      container.querySelector('textarea')?.focus();
    }
  },
};

/**
 * Abre a conversa já propondo a análise de um mês (botão dos Relatórios). Devolve false se não
 * der (Ledi desligada): aí quem chamou usa a janela de análise.
 */
export function openLediChat({ analyzeMonth = null } = {}) {
  if (!isGeminiAvailable()) return false;
  pendingAnalyzeMonth = analyzeMonth;
  const opened = openMascotPanel('chat');
  if (!opened) pendingAnalyzeMonth = null;
  return opened;
}

// Ao trocar de conta ou desconectar, a conversa recomeça.
export function resetLediChat() {
  messages = [];
  sharedSummary = null;
  busy = false;
}
