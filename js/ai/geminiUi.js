// Telas da análise com Gemini (D32): seção em Configurações (chave + passo a passo) e janela de
// análise (aberta pelos Relatórios). Tudo só aparece com a sincronização do Google ligada.
import { t, getLocale } from '../core/i18n.js';
import { iconSvg } from '../utils/icons.js';
import { escapeHtml } from '../utils/html.js';
import { openModal, onSubmitOnce } from '../utils/ui.js';
import { loadMonthSummary, monthLabel } from './monthData.js';
import { preloadGoogleSignIn, ensureAppDataAccess } from '../sync/syncManager.js';
import { mascotReact } from '../core/mascot.js';
import { createGeminiClient } from './gemini.js';
import { summaryToText, buildGeminiPrompt } from './financialSummary.js';
import { markdownToSafeHtml } from './answerFormat.js';
import {
  isGeminiAvailable,
  getGeminiKeyStatus,
  getGeminiKey,
  saveGeminiKey,
  removeGeminiKey,
  normalizeGeminiKey,
  forgetGeminiKey,
} from './geminiKeyStore.js';

export const AI_STUDIO_KEY_URL = 'https://aistudio.google.com/apikey';

export { isGeminiAvailable };

// Erro (do Gemini, do Google ou do formato da chave) → texto para a pessoa.
function errorMessage(error) {
  const code = error?.code || error?.message;
  const known = ['invalidKey', 'quota', 'unavailable', 'blocked', 'empty', 'network', 'notSynced', 'invalidFormat'];
  if (known.includes(code)) return t(`gemini.error.${code}`);
  if (['auth', 'cancelled', 'popupBlocked', 'scopeDenied'].includes(code)) return t('gemini.error.access');
  return t('gemini.error.failed');
}

/* ------------------------------------------------------------------ */
/* Configurações                                                       */
/* ------------------------------------------------------------------ */
function stepsHtml() {
  const link = `<a href="${AI_STUDIO_KEY_URL}" target="_blank" rel="noopener noreferrer">${t('gemini.steps.link')}</a>`;
  return `
    <ol class="gemini-steps">
      <li>${t('gemini.steps.open', { link })}</li>
      <li>${t('gemini.steps.terms')}</li>
      <li>${t('gemini.steps.create')}</li>
      <li>${t('gemini.steps.copy')}</li>
      <li>${t('gemini.steps.paste')}</li>
    </ol>
  `;
}

function keyFormHtml(status) {
  return `
    <form class="gemini-key-form" id="gemini-key-form" autocomplete="off">
      ${stepsHtml()}
      <div class="form-field">
        <label for="gemini-key">${t('gemini.key.label')}</label>
        <div class="settings-profile__row">
          <input id="gemini-key" type="password" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="${escapeHtml(t('gemini.key.placeholder'))}" />
          <button type="submit" class="button button--primary" data-ledi-hint="mascot.hint.geminiSave">${iconSvg('key', { size: 16 })} ${t('gemini.key.save')}</button>
        </div>
        <small class="form-hint">${t('gemini.key.where')}</small>
      </div>
      ${status === 'unknown' ? `<button type="button" class="button button--soft" id="gemini-check">${iconSvg('cloud', { size: 16 })} ${t('gemini.key.check')}</button>` : ''}
      <p class="form-error" id="gemini-error" role="alert" hidden></p>
    </form>
  `;
}

export async function geminiSettingsHtml() {
  const status = await getGeminiKeyStatus();
  let content;
  if (status === 'unavailable') {
    content = `
      <p>${t('gemini.settings.onlySync')}</p>
      <a class="button" href="#/sync">${iconSvg('cloud', { size: 16 })} ${t('gemini.settings.enableSync')}</a>
    `;
  } else if (status === 'configured') {
    content = `
      <p class="gemini-status">${iconSvg('check', { size: 16 })} ${t('gemini.settings.configured')}</p>
      <div class="gemini-actions">
        <button type="button" class="button" id="gemini-replace">${iconSvg('key', { size: 16 })} ${t('gemini.key.replace')}</button>
        <button type="button" class="button button--danger" id="gemini-remove">${iconSvg('trash', { size: 16 })} ${t('gemini.key.remove')}</button>
      </div>
      <p class="form-error" id="gemini-error" role="alert" hidden></p>
      <div id="gemini-replace-slot"></div>
    `;
  } else {
    content = keyFormHtml(status);
  }
  return `
    <p class="section-title">${iconSvg('sparkles', { size: 16 })} ${t('gemini.settings.title')}</p>
    <p class="form-hint" style="margin-bottom:12px">${t('gemini.settings.description')}</p>
    <div class="mascot-settings gemini-settings" id="gemini-settings">
      ${content}
      <p class="form-hint gemini-privacy">${iconSvg('info', { size: 14 })} ${t('gemini.settings.privacy')}</p>
    </div>
  `;
}

function showError(root, error) {
  const element = root.querySelector('#gemini-error');
  const message = errorMessage(error);
  if (element) {
    element.textContent = message;
    element.hidden = false;
  }
  mascotReact('geminiError', { message });
}

function bindKeyForm(root, rerender) {
  const form = root.querySelector('#gemini-key-form');
  if (!form) return;
  const input = form.querySelector('#gemini-key');
  onSubmitOnce(form, async () => {
    const key = normalizeGeminiKey(input.value);
    if (!key) {
      showError(root, { code: 'invalidFormat' });
      input.focus();
      return;
    }
    try {
      // Primeiro a permissão do Drive (pode abrir a janela do Google: precisa ser logo após o
      // clique); depois o teste da chave no Gemini; por fim a gravação.
      await ensureAppDataAccess();
      await createGeminiClient({ apiKey: key }).validate();
      await saveGeminiKey(key);
      input.value = '';
      mascotReact('geminiKeySaved');
      rerender();
    } catch (error) {
      showError(root, error);
    }
  });
  root.querySelector('#gemini-check')?.addEventListener('click', async () => {
    try {
      const key = await getGeminiKey();
      if (key) {
        mascotReact('geminiKeyFound');
        rerender();
      } else {
        const element = root.querySelector('#gemini-error');
        element.textContent = t('gemini.key.notFound');
        element.hidden = false;
        mascotReact('geminiNeedsKey');
      }
    } catch (error) {
      showError(root, error);
    }
  });
}

export function bindGeminiSettings(container, rerender) {
  const root = container.querySelector('#gemini-settings');
  if (!root) return;
  if (isGeminiAvailable()) preloadGoogleSignIn();
  bindKeyForm(root, rerender);
  root.querySelector('#gemini-replace')?.addEventListener('click', (event) => {
    event.currentTarget.disabled = true;
    const slot = root.querySelector('#gemini-replace-slot');
    slot.innerHTML = keyFormHtml('missing');
    bindKeyForm(root, rerender);
    slot.querySelector('#gemini-key')?.focus();
  });
  root.querySelector('#gemini-remove')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await removeGeminiKey();
      mascotReact('geminiKeyRemoved');
      rerender();
    } catch (error) {
      button.disabled = false;
      showError(root, error);
    }
  });
}

/* ------------------------------------------------------------------ */
/* Janela de análise                                                   */
/* ------------------------------------------------------------------ */
/**
 * Abre a análise do mês. slot: elemento onde a janela é montada.
 */
export async function openGeminiAnalysis(slot, month) {
  if (!isGeminiAvailable()) return;
  const locale = getLocale();
  const close = () => {
    slot.innerHTML = '';
  };
  const summary = await loadMonthSummary(month);
  const title = `${iconSvg('sparkles', { size: 18 })} ${t('gemini.analysis.title', { month: escapeHtml(monthLabel(month, locale)) })}`;

  if (!summary || summary.transactionCount === 0) {
    openModal(slot, {
      title,
      size: 'sm',
      onClose: close,
      body: `<div class="modal__body"><div class="form-note" style="margin:0"><p>${t('gemini.analysis.empty')}</p></div></div>`,
    });
    mascotReact('geminiEmpty');
    return;
  }

  const summaryText = summaryToText(summary, locale);
  const modal = openModal(slot, {
    title,
    size: 'md',
    onClose: close,
    body: `
      <div class="modal__body gemini-analysis">
        <p>${t('gemini.analysis.intro')}</p>
        <details class="gemini-preview" open>
          <summary>${t('gemini.analysis.preview')}</summary>
          <pre>${escapeHtml(summaryText)}</pre>
        </details>
        <p class="form-hint">${iconSvg('info', { size: 14 })} ${t('gemini.analysis.freeTier')}</p>
        <div class="gemini-answer" id="gemini-answer" hidden aria-live="polite"></div>
        <p class="form-error" id="gemini-error" role="alert" hidden></p>
        <div class="form-actions" id="gemini-actions">
          <button type="button" class="button" id="gemini-cancel">${t('common.cancel')}</button>
          <button type="button" class="button button--primary" id="gemini-send" data-ledi-hint="mascot.hint.geminiSend">${iconSvg('sparkles', { size: 16 })} ${t('gemini.analysis.send')}</button>
        </div>
      </div>
    `,
  });

  const closeButton = () => modal.querySelector('[data-modal-close]').click();
  modal.querySelector('#gemini-cancel').addEventListener('click', closeButton);
  const send = modal.querySelector('#gemini-send');
  const answer = modal.querySelector('#gemini-answer');
  const errorElement = modal.querySelector('#gemini-error');

  send.addEventListener('click', async () => {
    send.disabled = true;
    errorElement.hidden = true;
    try {
      // A chave vem do Drive da pessoa (pode abrir a janela do Google: primeiro passo do clique).
      const apiKey = await getGeminiKey();
      if (!apiKey) {
        errorElement.innerHTML = `${escapeHtml(t('gemini.analysis.noKey'))} <a href="#/settings">${escapeHtml(t('gemini.analysis.goToSettings'))}</a>`;
        errorElement.hidden = false;
        errorElement.querySelector('a').addEventListener('click', closeButton);
        mascotReact('geminiNeedsKey');
        send.disabled = false;
        return;
      }
      answer.hidden = false;
      answer.innerHTML = `<p class="gemini-answer__loading">${iconSvg('sparkles', { size: 16 })} ${t('gemini.analysis.loading')}</p>`;
      mascotReact('geminiThinking');
      const prompt = buildGeminiPrompt(summaryText, locale);
      const text = await createGeminiClient({ apiKey }).analyze(prompt);
      answer.innerHTML = `${markdownToSafeHtml(text)}<p class="form-hint gemini-answer__note">${t('gemini.analysis.disclaimer')}</p>`;
      modal.querySelector('.gemini-preview').open = false;
      send.hidden = true;
      modal.querySelector('#gemini-cancel').textContent = t('gemini.analysis.close');
      mascotReact('geminiDone');
    } catch (error) {
      answer.hidden = true;
      // Chave recusada pelo Google: esquece a da memória (pode ter sido trocada em outro aparelho).
      if (error?.code === 'invalidKey') forgetGeminiKey();
      errorElement.textContent = errorMessage(error);
      errorElement.hidden = false;
      mascotReact('geminiError', { message: errorMessage(error) });
      send.disabled = false;
    }
  });
}
