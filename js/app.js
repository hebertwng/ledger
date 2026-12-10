import { getAllByIndex } from './core/database.js';
import { initPersistence } from './storage/persistence.js';
import { ensureDefaultSpace, getActiveSpace, applyDefaultCategoryIcons, spaceDisplayName } from './core/bootstrap.js';
import { registerRoute, initRouter } from './core/router.js';
import { t, getLocale, setLocale, onLocaleChange, SUPPORTED_LOCALES } from './core/i18n.js';
import { initTheme } from './core/theme.js';
import { hydrateIcons } from './utils/icons.js';
import { attachMoneyMask } from './utils/moneyInput.js';
import { autoEnhanceSelects } from './utils/selectEnhancer.js';
import { autoEnhanceDatePickers } from './utils/datePicker.js';
import { ensureOccurrencesThrough } from './services/transactionRepository.js';
import { todayISODate } from './utils/dates.js';
import { endOfMonth } from './utils/recurrence.js';
import { getAppState, onAppStateChange, getConnectivity, onConnectivityChange } from './core/app-state.js';
import { initMascot, refreshMascotTexts, mascotReact, setMascotPanelProvider } from './core/mascot.js';
import { lediChatProvider } from './ai/lediChat.js';
import { initSync, onRemoteChanges, getSyncStatus, renewOnGesture, shouldRenewOnGesture } from './sync/syncManager.js';

import * as dashboardModule from './modules/dashboard/index.js';
import * as accountsModule from './modules/accounts/index.js';
import * as transactionsModule from './modules/transactions/index.js';
import * as categoriesModule from './modules/categories/index.js';
import * as creditCardsModule from './modules/credit-cards/index.js';
import * as invoicesModule from './modules/invoices/index.js';
import * as budgetsModule from './modules/budgets/index.js';
import * as transfersModule from './modules/transfers/index.js';
import * as reportsModule from './modules/reports/index.js';
import * as settingsModule from './modules/settings/index.js';
import * as syncModule from './modules/sync/index.js';
import * as privacyModule from './modules/privacy/index.js';
import * as investmentsModule from './modules/investments/index.js';

const LOCALE_OPTION_LABEL_KEYS = { 'pt-BR': 'language.ptBR', 'en-US': 'language.enUS' };
const SIDEBAR_KEY = 'ledger.sidebarCollapsed';

function renderStaticText() {
  document.title = t('app.title');
  document.documentElement.lang = getLocale();
  document.querySelectorAll('[data-i18n]').forEach((element) => {
    element.textContent = t(element.getAttribute('data-i18n'));
  });
  // O nome também vira "title" — é o que aparece quando o menu está recolhido (só ícones).
  document.querySelectorAll('.sidebar__section a').forEach((link) => {
    const label = link.querySelector('[data-i18n]');
    if (label) link.title = label.textContent;
  });
  renderStateBadges(); // o título da Sincronização inclui a situação
  const collapse = document.getElementById('sidebar-collapse');
  if (collapse) collapse.title = t('nav.collapse');
}

function renderStateBadges() {
  const stateBadge = document.getElementById('app-state-badge');
  const connectivityBadge = document.getElementById('connectivity-badge');
  if (stateBadge) stateBadge.textContent = t(`state.${getAppState()}`);
  if (connectivityBadge) connectivityBadge.textContent = t(`connectivity.${getConnectivity()}`);
  // A bolinha no ícone da nuvem: verde = sincronizado, azul = sincronizando, laranja = atenção.
  const syncLink = document.getElementById('sidebar-sync');
  if (syncLink) {
    const state = getConnectivity() === 'offline' ? 'offline' : getAppState();
    syncLink.dataset.state = state;
    syncLink.title = `${t('nav.sync')} · ${stateBadge?.textContent || ''} · ${connectivityBadge?.textContent || ''}`;
  }
}

function setupLanguageSwitcher() {
  const select = document.getElementById('language-switcher');
  if (!select) return;
  select.innerHTML = SUPPORTED_LOCALES.map((locale) => `<option value="${locale}">${t(LOCALE_OPTION_LABEL_KEYS[locale])}</option>`).join('');
  select.value = getLocale();
  select.onchange = (event) => setLocale(event.target.value);
}

function setupSidebarCollapse() {
  const button = document.getElementById('sidebar-collapse');
  button?.addEventListener('click', () => {
    const collapsed = document.documentElement.classList.toggle('sidebar-collapsed');
    try {
      window.localStorage.setItem(SIDEBAR_KEY, collapsed ? '1' : '0');
    } catch {
      // Sem localStorage: vale só nesta sessão.
    }
  });
}

// Nome do espaço no rodapé do menu e contadores de contas/cartões ativos ao lado dos itens.
async function refreshSidebarSummary() {
  const space = await getActiveSpace();
  if (!space) return;
  const nameElement = document.getElementById('sidebar-space-name');
  const avatar = document.getElementById('sidebar-avatar');
  // Sem nome informado (ainda o padrão "Pessoal"), o rodapé não mostra nome: só o modo e a conexão.
  const displayName = spaceDisplayName(space);
  if (nameElement) {
    nameElement.textContent = displayName;
    nameElement.hidden = !displayName;
  }
  if (avatar) avatar.textContent = (displayName || 'LEDGER').charAt(0).toUpperCase();

  const [accounts, cards] = await Promise.all([getAllByIndex('accounts', 'bySpace', space.id), getAllByIndex('creditCards', 'bySpace', space.id)]);
  const count = (items) => items.filter((item) => !item.deletedAt && !item.archived).length;
  for (const [id, value] of [['nav-count-accounts', count(accounts)], ['nav-count-cards', count(cards)]]) {
    const element = document.getElementById(id);
    if (!element) continue;
    element.textContent = String(value);
    element.hidden = value === 0;
  }
}

// Campos de data (dia e mês): continuam digitáveis e, ao clicar, abrem o calendário próprio no
// estilo dos seletores (js/utils/datePicker.js) em vez do calendário nativo do navegador.
function setupDatePickers() {
  autoEnhanceDatePickers({
    locale: getLocale,
    texts: () => ({
      today: t('datepicker.today'),
      thisMonth: t('datepicker.thisMonth'),
      clear: t('datepicker.clear'),
      previous: t('datepicker.previous'),
      next: t('datepicker.next'),
    }),
  });
}

// Roda uma única vez por espaço (as categorias criadas antes dos ícones ganham ícone e cor).
async function applyDefaultCategoryIconsOnce(spaceId) {
  const key = `ledger.categoryIconsApplied.${spaceId}`;
  try {
    if (window.localStorage.getItem(key) === '1') return;
  } catch {
    // Sem localStorage: aplica de novo (só afeta categorias padrão ainda sem ícone).
  }
  try {
    await applyDefaultCategoryIcons(spaceId);
  } catch (error) {
    // Papel "leitor" num grupo: não pode alterar categorias — quem é editor aplica os ícones.
    if (error?.code === 'readOnly') return;
    throw error;
  }
  try {
    window.localStorage.setItem(key, '1');
  } catch {
    // Ignora.
  }
}

function refreshCurrentRoute() {
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

// Chegaram registros de outro aparelho: gera as parcelas do mês do espaço (que pode ter mudado
// ao entrar num arquivo do grupo) e redesenha a tela. Se a pessoa estiver no meio de um
// formulário ou janela, espera ela terminar — redesenhar agora apagaria o que está digitando.
let remoteRefreshTimer = null;
function isUserEditing() {
  if (document.querySelector('[data-modal-overlay], .modal-overlay--confirm')) return true;
  const active = document.activeElement;
  return Boolean(active && active.closest('#app-main') && active.matches('input, textarea, select, [contenteditable="true"]'));
}

async function refreshAfterRemoteChanges() {
  clearTimeout(remoteRefreshTimer);
  if (isUserEditing()) {
    remoteRefreshTimer = setTimeout(() => refreshAfterRemoteChanges().catch((error) => console.warn(error)), 2000);
    return;
  }
  const space = await getActiveSpace();
  if (space) {
    await applyDefaultCategoryIconsOnce(space.id);
    await ensureOccurrencesThrough(space.id, endOfMonth(todayISODate()));
  }
  refreshCurrentRoute();
}

async function bootstrapApp() {
  // Abre o armazenamento local (sempre ativo).
  await initPersistence();
  // Provedor remoto escolhido antes (se houver): volta a usá-lo, aguardando o clique em Reconectar.
  await initSync();
  await ensureDefaultSpace();

  // Parcelas e recorrências são geradas sob demanda: ao abrir o app, garante só as do mês atual.
  const activeSpace = await getActiveSpace();
  if (activeSpace) await applyDefaultCategoryIconsOnce(activeSpace.id);
  if (activeSpace) await ensureOccurrencesThrough(activeSpace.id, endOfMonth(todayISODate()));

  registerRoute('/dashboard', dashboardModule.render);
  registerRoute('/accounts', accountsModule.render);
  registerRoute('/transactions', transactionsModule.render);
  registerRoute('/categories', categoriesModule.render);
  registerRoute('/credit-cards', creditCardsModule.render);
  registerRoute('/invoices', invoicesModule.render);
  registerRoute('/budgets', budgetsModule.render);
  registerRoute('/transfers', transfersModule.render);
  registerRoute('/reports', reportsModule.render);
  registerRoute('/settings', settingsModule.render);
  registerRoute('/investments', investmentsModule.render);
  registerRoute('/sync', syncModule.render);
  registerRoute('/privacy', privacyModule.render);
  onRemoteChanges((count) => {
    refreshAfterRemoteChanges().catch((error) => console.warn(error));
    mascotReact('syncRemoteChanges', { count });
  });

  initRouter({
    outlet: document.getElementById('app-main'),
    nav: document.getElementById('app-nav'),
  });

  await refreshSidebarSummary();
  window.addEventListener('hashchange', () => {
    refreshSidebarSummary().catch(() => {});
  });

  // Ledi: personagem animado no menu lateral; no primeiro acesso se apresenta e pede a escolha do visual.
  await initMascot();
  // Com a chave do Gemini configurada, clicar em Ledi abre a conversa (js/ai/lediChat.js).
  setMascotPanelProvider(lediChatProvider);
  setupGoogleRenewal();
  remindSyncSignIn();
}

// Conectado ao Google Drive, mas o acesso não fica salvo entre aberturas: a Ledi lembra de entrar
// de novo (uma vez por aba, depois do cumprimento de abertura).
const SYNC_REMINDER_KEY = 'ledger.sync.reminded';
function remindSyncSignIn() {
  const status = getSyncStatus();
  if (status.provider !== 'drive' || status.errorCode !== 'auth') return;
  try {
    if (sessionStorage.getItem(SYNC_REMINDER_KEY)) return;
    sessionStorage.setItem(SYNC_REMINDER_KEY, '1');
  } catch {
    // Sem sessionStorage: lembra a cada abertura.
  }
  setTimeout(() => {
    if (getSyncStatus().errorCode === 'auth') mascotReact('syncNeedsSignIn');
  }, 7000);
}

initTheme();
hydrateIcons();
renderStaticText();
setupLanguageSwitcher();
setupSidebarCollapse();
setupDatePickers();
// Todo <select> ganha o mesmo visual do seletor de categorias (sem busca).
autoEnhanceSelects();
attachMoneyMask(document, getLocale);
renderStateBadges();

onLocaleChange(() => {
  renderStaticText();
  setupLanguageSwitcher();
  renderStateBadges();
  refreshMascotTexts();
  refreshCurrentRoute();
});
onAppStateChange(renderStateBadges);
onConnectivityChange(renderStateBadges);

bootstrapApp().catch((error) => {
  console.error('Falha ao iniciar o LEDGER', error);
  const main = document.getElementById('app-main');
  if (main) {
    main.innerHTML = `<section class="view"><h1>${t('app.title')}</h1><p class="error-banner">${error.message}</p></section>`;
  }
});

// O acesso ao Google vale cerca de 1 hora e fica só na memória da aba (D35). O navegador só deixa
// pedir outro logo após um clique: então o primeiro clique (ou Enter) depois de abrir o app, ou
// perto de vencer, renova — a janela do Google abre e fecha sozinha. Ledi conta quando reconecta.
function setupGoogleRenewal() {
  const onGesture = (event) => {
    if (!event.isTrusted || !shouldRenewOnGesture()) return;
    if (event.type === 'keydown' && (event.key !== 'Enter' || event.isComposing)) return;
    renewOnGesture()
      .then((result) => {
        if (result?.reconnected) mascotReact('syncRenewed');
      })
      .catch((error) => {
        if (error?.code === 'cancelled' || error?.code === 'popupBlocked' || error?.code === 'auth') mascotReact('syncNeedsSignIn');
      });
  };
  // Fase de captura: o pedido sai no mesmo instante do clique, antes de qualquer outra ação.
  document.addEventListener('click', onGesture, true);
  document.addEventListener('keydown', onGesture, true);
}
