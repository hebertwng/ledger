// Tela de Sincronização (#/sync): um botão "Entrar com Google" que guarda os dados no Google Drive
// da própria pessoa, a situação da sincronização e o convite para a família.
//
// Tudo que vem do Google ou de outro aparelho (nome de arquivo, nomes e e-mails de pessoas) é
// inserido com escapeHtml.
import { t, getLocale } from '../../core/i18n.js';
import { iconSvg } from '../../utils/icons.js';
import { escapeHtml } from '../../utils/html.js';
import { openModal, onSubmitOnce, confirmDialog } from '../../utils/ui.js';
import { onPersistenceStatusChange } from '../../storage/persistence.js';
import {
  getSyncStatus,
  preloadGoogleSignIn,
  syncNow,
  reconnect,
  startGoogleConnection,
  pickSharedFile,
  createSyncFile,
  inspectSyncFile,
  joinSyncFile,
  disconnectSync,
  getJoinBackup,
  discardJoinBackup,
  listShares,
  shareWith,
  removeShare,
  getSyncFileLink,
} from '../../sync/syncManager.js';
import { buildBackup } from '../../services/dataManagementRepository.js';
import { todayISODate } from '../../utils/dates.js';
import { mascotReact } from '../../core/mascot.js';
import { resetLediChat } from '../../ai/lediChat.js';

// Primeiro nome da conta Google, para a Ledi cumprimentar.
function firstName(account) {
  return String(account?.displayName || '').trim().split(/\s+/)[0] || '';
}

const EMAIL = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[^\s@<>"']{2,}$/;

function downloadJson(data, filename) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function downloadCurrentData() {
  downloadJson(await buildBackup(), `ledger-copia-${todayISODate()}.json`);
}

function formatDateTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString(getLocale(), { dateStyle: 'short', timeStyle: 'short' });
}

function errorText(code) {
  const key = `sync.error.${code}`;
  const text = t(key);
  return text === key ? t('sync.error.unknown') : text;
}

function showError(container, selector, message) {
  const element = container.querySelector(selector);
  if (!element) return;
  element.textContent = message;
  element.hidden = false;
}

function hideError(container, selector) {
  const element = container.querySelector(selector);
  if (element) element.hidden = true;
}

// --- Desconectado: o botão ------------------------------------------------------------------

function connectHtml() {
  const points = ['free', 'devices', 'family', 'yours'];
  return `
    <div class="sync-card sync-connect">
      <div class="sync-card__head">
        <span class="settings-row__icon">${iconSvg('cloud', { size: 18 })}</span>
        <div>
          <strong>${t('sync.connect.headline')}</strong>
          <p class="form-hint">${t('sync.status.localDescription')}</p>
        </div>
      </div>
      <ul class="sync-points">${points.map((point) => `<li>${iconSvg('check', { size: 14 })} ${t(`sync.connect.points.${point}`)}</li>`).join('')}</ul>
      <div class="form-actions">
        <button type="button" class="button button--primary sync-google-button" id="sync-connect-drive">${googleMark()} ${t('sync.connect.button')}</button>
      </div>
    </div>
  `;
}

// "G" colorido do Google, desenhado aqui (sem baixar nada de fora).
function googleMark() {
  return `<svg class="sync-google-mark" width="18" height="18" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
    <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z"/>
    <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 2.9-2.2 5.4-4.7 7.1l7.6 5.9c4.4-4.1 6.9-10.1 6.9-17.5z"/>
    <path fill="#FBBC05" d="M10.6 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.1z"/>
    <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.6-5.9c-2.1 1.4-4.9 2.3-8.3 2.3-6.2 0-11.5-4.1-13.4-9.9l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/>
  </svg>`;
}

// --- Conectado: situação --------------------------------------------------------------------

// Situações que se resolvem com um clique em "Reconectar" (entrar de novo na conta).
const RECONNECT_ERRORS = new Set(['auth', 'network']);
const BADGE_BY_STATE = { local: '', synced: 'badge--success', syncing: '', offline: 'badge--warning', error: 'badge--danger' };

function statusHtml(status) {
  const needsReconnect = status.state === 'error' && RECONNECT_ERRORS.has(status.errorCode);
  const rows = [
    [t('sync.status.account'), escapeHtml(status.account?.email || '—')],
    [t('sync.status.role'), status.role ? t(`sync.role.${status.role}`) : '—'],
    [t('sync.status.lastSync'), formatDateTime(status.lastSyncAt)],
    [t('sync.status.pending'), String(status.pendingCount || 0)],
  ];
  return `
    <div class="sync-card" aria-live="polite">
      <div class="sync-card__head">
        <span class="settings-row__icon">${iconSvg('cloud', { size: 18 })}</span>
        <div>
          <strong>${t('sync.providers.drive')}</strong>
          <p><span class="badge ${BADGE_BY_STATE[status.state] || ''}">${t(`sync.state.${needsReconnect && status.errorCode === 'auth' ? 'reconnect' : status.state}`)}</span></p>
        </div>
      </div>
      ${needsReconnect && status.errorCode === 'auth' ? `<div class="form-note"><p>${t('sync.reconnectNote')}</p></div>` : ''}
      ${status.state === 'error' && !needsReconnect ? `<div class="form-note sync-note--danger"><p>${errorText(status.errorCode)}</p></div>` : ''}
      ${status.state === 'offline' ? `<div class="form-note"><p>${t('sync.offlineNote')}</p></div>` : ''}
      ${status.readOnly && status.state !== 'error' ? `<div class="form-note"><p>${t('sync.readOnlyNote')}</p></div>` : ''}
      ${status.clockSkewed ? `<div class="form-note"><p>${t('sync.clockSkewNote')}</p></div>` : ''}
      <ul class="settings-summary">
        ${rows.map(([label, value]) => `<li><span>${label}</span><strong>${value}</strong></li>`).join('')}
      </ul>
      <div class="form-actions sync-card__actions">
        ${needsReconnect
          ? `<button type="button" class="button button--primary" id="sync-reconnect">${googleMark()} ${t('sync.reconnect')}</button>`
          : `<button type="button" class="button button--primary" id="sync-now" ${status.state === 'syncing' ? 'disabled' : ''}>${iconSvg('repeat', { size: 16 })} ${t('sync.syncNow')}</button>`}
        <button type="button" class="button" id="sync-disconnect">${t('sync.disconnect')}</button>
      </div>
      <p class="form-error" id="sync-action-error" hidden></p>
    </div>
  `;
}

// --- Família -------------------------------------------------------------------------------

function shareSectionHtml(status) {
  if (status.provider !== 'drive') return '';
  if (status.role && status.role !== 'owner') {
    return `
      <p class="section-title">${iconSvg('users', { size: 16 })} ${t('sync.share.title')}</p>
      <p class="form-hint">${t('sync.share.notOwner')}</p>
    `;
  }
  return `
    <p class="section-title">${iconSvg('users', { size: 16 })} ${t('sync.share.title')}</p>
    <p class="form-hint" style="margin-bottom:12px">${t('sync.share.howItWorks')}</p>
    <form class="sync-share-form" id="sync-share-form" autocomplete="off" novalidate>
      <div class="form-field">
        <label for="sync-share-email">${t('sync.share.email')}</label>
        <input id="sync-share-email" type="email" maxlength="254" required placeholder="${escapeHtml(t('sync.share.emailPlaceholder'))}" />
      </div>
      <div class="form-field">
        <label for="sync-share-role">${t('sync.share.role')}</label>
        <select id="sync-share-role">
          <option value="editor">${t('sync.role.editor')}</option>
          <option value="viewer">${t('sync.role.viewer')}</option>
        </select>
      </div>
      <button type="submit" class="button button--primary">${iconSvg('share', { size: 16 })} ${t('sync.share.button')}</button>
    </form>
    <p class="form-error" id="sync-share-error" hidden></p>
    <ul class="entity-list settings-list" id="sync-share-list"><li class="entity-row"><span class="form-hint">${t('common.loading')}</span></li></ul>
  `;
}

async function fillShareList(container) {
  const list = container.querySelector('#sync-share-list');
  if (!list) return;
  if (getSyncStatus().errorCode === 'auth') {
    list.innerHTML = `<li class="entity-row"><span class="form-hint">${t('sync.share.needsReconnect')}</span></li>`;
    return;
  }
  let people = [];
  try {
    people = await listShares();
  } catch (error) {
    list.innerHTML = `<li class="entity-row"><span class="form-error">${escapeHtml(errorText(error.code))}</span></li>`;
    return;
  }
  if (!document.body.contains(list)) return;
  list.innerHTML = people
    .map(
      (person) => `
      <li class="entity-row settings-row">
        <span class="settings-row__icon">${iconSvg('users', { size: 18 })}</span>
        <span class="entity-row__main">
          <span class="entity-row__title">${escapeHtml(person.displayName || person.email)}</span>
          <span class="entity-row__subtitle">${escapeHtml(person.email)} · ${t(`sync.role.${person.role}`)}</span>
        </span>
        <span class="entity-row__actions">
          ${person.role === 'owner' ? '' : `<button type="button" class="button button--danger" data-remove-share="${escapeHtml(person.id)}" data-name="${escapeHtml(person.email || person.displayName)}">${t('sync.share.remove')}</button>`}
        </span>
      </li>`
    )
    .join('');
  for (const button of list.querySelectorAll('[data-remove-share]')) {
    button.addEventListener('click', async () => {
      const ok = await confirmDialog(t('sync.share.removeConfirm', { name: escapeHtml(button.dataset.name) }), { confirmLabel: t('sync.share.remove') });
      if (!ok) return;
      button.disabled = true;
      try {
        await removeShare(button.dataset.removeShare);
        mascotReact('syncShareRemoved');
        await fillShareList(container);
      } catch (error) {
        button.disabled = false;
        showError(container, '#sync-share-error', errorText(error.code));
      }
    });
  }
}

function bindShareSection(container) {
  const form = container.querySelector('#sync-share-form');
  if (!form) return;
  fillShareList(container);
  onSubmitOnce(form, async (event) => {
    event.preventDefault();
    const email = form.querySelector('#sync-share-email').value.trim();
    const role = form.querySelector('#sync-share-role').value;
    if (!EMAIL.test(email)) {
      showError(container, '#sync-share-error', t('sync.share.invalidEmail'));
      return;
    }
    try {
      await shareWith(email, role);
      mascotReact('syncInviteSent', { email });
      form.reset();
      hideError(container, '#sync-share-error');
      await fillShareList(container);
    } catch (error) {
      showError(container, '#sync-share-error', errorText(error.code));
    }
  });
}

// --- Cópia guardada ao entrar num arquivo ---------------------------------------------------

function joinBackupHtml(backup) {
  if (!backup) return '';
  return `
    <ul class="entity-list settings-list">
      <li class="entity-row settings-row">
        <span class="settings-row__icon">${iconSvg('arrowDown', { size: 18 })}</span>
        <span class="entity-row__main">
          <span class="entity-row__title">${t('sync.joinBackup.title')}</span>
          <span class="entity-row__subtitle">${t('sync.joinBackup.description', { date: formatDateTime(backup.exportedAt) })}</span>
        </span>
        <span class="entity-row__actions">
          <button type="button" class="button" id="sync-join-backup">${iconSvg('arrowDown', { size: 16 })} ${t('settings.backup.button')}</button>
          <button type="button" class="button" id="sync-join-backup-discard">${t('sync.joinBackup.discard')}</button>
        </span>
      </li>
    </ul>
  `;
}

function privacyHtml() {
  const items = ['direct', 'noServer', 'scope', 'family', 'tokens', 'leave'];
  return `
    <p class="section-title">${iconSvg('eye', { size: 16 })} ${t('sync.privacy.title')}</p>
    <ul class="sync-privacy">${items.map((item) => `<li>${t(`sync.privacy.${item}`)}</li>`).join('')}</ul>
    <p class="form-hint"><a href="#/privacy">${t('sync.privacy.policy')}</a></p>
  `;
}

// --- Assistente: depois do login --------------------------------------------------------------

function wizard(container) {
  const slot = container.querySelector('#sync-modal-slot');
  const close = () => {
    slot.innerHTML = '';
  };
  let account = null;

  const show = (body) => openModal(slot, { title: t('sync.wizard.title'), size: 'md', onClose: close, body: `<div class="modal__body">${body}</div>` });
  const closeModal = () => slot.querySelector('[data-modal-close]')?.click();

  function showFailure(error) {
    mascotReact('syncError', { message: errorText(error?.code) });
    const modal = show(`
      <div class="form-note sync-note--danger"><p>${escapeHtml(errorText(error?.code))}</p></div>
      <div class="form-actions"><button type="button" class="button" id="wizard-close">${t('common.close')}</button></div>
    `);
    modal.querySelector('#wizard-close').addEventListener('click', closeModal);
  }

  function busy(message) {
    show(`<p class="sync-busy" role="status">${message}</p>`);
  }

  // Já existe arquivo do LEDGER visível para esta conta (criado em outro aparelho ou aberto antes):
  // o caminho comum é só continuar com ele.
  function chooseStep(files) {
    const modal = show(`
      <p>${t('sync.wizard.signedInAs', { email: `<strong>${escapeHtml(account.email)}</strong>` })}</p>
      ${files.length
        ? `<p class="form-label">${t('sync.wizard.foundFiles')}</p>
           <ul class="entity-list sync-file-list">
             ${files
               .map(
                 (file) => `
               <li class="entity-row">
                 <span class="entity-row__main">
                   <span class="entity-row__title">${escapeHtml(file.name)}</span>
                   <span class="entity-row__subtitle">${t(`sync.role.${file.role}`)}${file.owner ? ` · ${escapeHtml(file.owner)}` : ''} · ${formatDateTime(file.modifiedTime)}</span>
                 </span>
                 <span class="entity-row__actions"><button type="button" class="button button--primary" data-use-file="${escapeHtml(file.id)}">${t('sync.wizard.useFile')}</button></span>
               </li>`
               )
               .join('')}
           </ul>`
        : ''}
      <div class="sync-choice">
        <button type="button" class="button ${files.length ? '' : 'button--primary'}" id="wizard-create">${iconSvg('plus', { size: 16 })} ${t('sync.wizard.create')}</button>
        <p class="form-hint">${t('sync.wizard.createHint')}</p>
      </div>
      <div class="sync-choice">
        <button type="button" class="button" id="wizard-pick">${iconSvg('users', { size: 16 })} ${t('sync.wizard.openShared')}</button>
        <p class="form-hint">${t('sync.wizard.openSharedHint')}</p>
      </div>
    `);
    modal.querySelector('#wizard-create').addEventListener('click', confirmCreate);
    modal.querySelector('#wizard-pick').addEventListener('click', async () => {
      try {
        const picked = await pickSharedFile({ locale: getLocale(), title: t('sync.wizard.pickerTitle') });
        if (picked) await confirmJoin(picked.id);
      } catch (error) {
        showFailure(error);
      }
    });
    for (const button of modal.querySelectorAll('[data-use-file]')) {
      button.addEventListener('click', () => confirmJoin(button.dataset.useFile));
    }
  }

  function confirmCreate() {
    const modal = show(`
      <p>${t('sync.wizard.createConfirm')}</p>
      <div class="form-actions">
        <button type="button" class="button" id="wizard-cancel">${t('common.cancel')}</button>
        <button type="button" class="button button--primary" id="wizard-run">${t('sync.wizard.createRun')}</button>
      </div>
    `);
    modal.querySelector('#wizard-cancel').addEventListener('click', closeModal);
    modal.querySelector('#wizard-run').addEventListener('click', async () => {
      busy(t('sync.wizard.working'));
      try {
        await createSyncFile(account);
        closeModal();
        mascotReact('syncConnected');
        render(container);
      } catch (error) {
        showFailure(error);
      }
    });
  }

  async function confirmJoin(fileId) {
    busy(t('sync.wizard.reading'));
    let info;
    try {
      info = await inspectSyncFile(fileId);
    } catch (error) {
      showFailure(error);
      return;
    }
    if (!info.ok) {
      showFailure({ code: info.reason === 'invalid' ? 'invalidRemote' : info.reason });
      return;
    }
    const members = info.members.map((member) => escapeHtml(member.displayName || member.email)).filter(Boolean);
    const modal = show(`
      <p>${t('sync.wizard.joinIntro', { name: `<strong>${escapeHtml(info.file.name)}</strong>`, owner: escapeHtml(info.file.owner || '—') })}</p>
      ${members.length ? `<p class="form-hint">${t('sync.wizard.members', { names: members.join(', ') })}</p>` : ''}
      ${info.remoteHasData
        ? `<div class="form-note ${info.localHasUserData ? 'sync-note--danger' : ''}"><p>${t(info.localHasUserData ? 'sync.wizard.replaceWarning' : 'sync.wizard.replaceInfo')}</p></div>
           ${info.localHasUserData ? `<button type="button" class="button" id="wizard-backup">${iconSvg('arrowDown', { size: 16 })} ${t('settings.backupFirst')}</button>` : ''}`
        : `<div class="form-note"><p>${t('sync.wizard.emptyFile')}</p></div>`}
      ${info.file.role === 'viewer' ? `<div class="form-note"><p>${t('sync.readOnlyNote')}</p></div>` : ''}
      <div class="form-actions">
        <button type="button" class="button" id="wizard-cancel">${t('common.cancel')}</button>
        <button type="button" class="button button--primary" id="wizard-run">${t('sync.wizard.joinRun')}</button>
      </div>
    `);
    modal.querySelector('#wizard-backup')?.addEventListener('click', downloadCurrentData);
    modal.querySelector('#wizard-cancel').addEventListener('click', closeModal);
    modal.querySelector('#wizard-run').addEventListener('click', async () => {
      busy(t('sync.wizard.working'));
      try {
        await joinSyncFile(fileId, account);
        closeModal();
        mascotReact('syncJoined');
        render(container);
      } catch (error) {
        showFailure(error);
      }
    });
  }

  return async function start() {
    busy(t('sync.wizard.signingIn'));
    mascotReact('syncSigningIn');
    try {
      const result = await startGoogleConnection();
      account = result.account;
      mascotReact('syncSignedIn', { name: firstName(account) });
      chooseStep(result.files);
    } catch (error) {
      if (error?.code === 'cancelled') {
        closeModal();
        return;
      }
      showFailure(error);
    }
  };
}

// --- Tela ------------------------------------------------------------------------------------

export async function render(container) {
  const status = getSyncStatus();
  const connected = status.provider !== 'local';
  const joinBackup = await getJoinBackup().catch(() => null);
  container.innerHTML = `
    <section class="view sync-view">
      <div class="view__header"><h1>${t('sync.title')}</h1></div>
      <div id="sync-status">${connected ? statusHtml(status) : connectHtml()}</div>
      ${joinBackupHtml(joinBackup)}
      ${shareSectionHtml(status)}
      ${privacyHtml()}
      <div id="sync-modal-slot"></div>
    </section>
  `;

  bindStatus(container);
  bindShareSection(container);
  if (!connected || status.errorCode === 'auth') preloadGoogleSignIn();
  container.querySelector('#sync-join-backup')?.addEventListener('click', () => downloadJson(joinBackup, `ledger-copia-antes-de-conectar-${(joinBackup.exportedAt || '').slice(0, 10)}.json`));
  container.querySelector('#sync-join-backup-discard')?.addEventListener('click', async () => {
    const ok = await confirmDialog(t('sync.joinBackup.discardConfirm'), { confirmLabel: t('sync.joinBackup.discard') });
    if (!ok) return;
    await discardJoinBackup();
    render(container);
  });

  // Mantém o quadro de situação atualizado enquanto a tela estiver aberta.
  const section = container.querySelector('.sync-view');
  // Conectou, desconectou, mudou o papel ou entrou/saiu de erro: as seções mudam, redesenha tudo.
  const shapeOf = (value) => `${value.provider}|${value.role}|${value.state === 'error' ? value.errorCode : 'ok'}`;
  let lastShape = shapeOf(status);
  const unsubscribe = onPersistenceStatusChange(() => {
    if (!document.body.contains(section)) {
      unsubscribe();
      return;
    }
    const next = getSyncStatus();
    if (shapeOf(next) !== lastShape && !slotHasModal(container)) {
      lastShape = shapeOf(next);
      unsubscribe();
      render(container);
      return;
    }
    if (next.provider === 'local') return;
    const box = container.querySelector('#sync-status');
    if (box) {
      box.innerHTML = statusHtml(next);
      bindStatus(container);
    }
  });
}

function slotHasModal(container) {
  return Boolean(container.querySelector('#sync-modal-slot [data-modal-overlay]'));
}

// Resultado de um ciclo pedido pela pessoa (Sincronizar agora / Entrar de novo): null = não
// sincronizou, e a situação diz o motivo.
function reactToSync(result) {
  if (result) {
    mascotReact('syncDone', { pulled: result.pulled || 0 });
    return;
  }
  const status = getSyncStatus();
  if (status.state === 'offline') mascotReact('syncOffline');
  else if (status.state === 'error' && status.errorCode !== 'auth') mascotReact('syncError', { message: errorText(status.errorCode) });
}

function bindStatus(container) {
  // Precisa rodar dentro do clique: o navegador só deixa abrir a janela do Google assim.
  container.querySelector('#sync-connect-drive')?.addEventListener('click', () => wizard(container)());
  const run = (selector, action) => {
    const button = container.querySelector(selector);
    button?.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await action();
      } catch (error) {
        if (error?.code !== 'cancelled') showError(container, '#sync-action-error', errorText(error?.code));
      } finally {
        button.disabled = false;
      }
    });
  };
  run('#sync-now', async () => reactToSync(await syncNow({ force: true })));
  run('#sync-reconnect', async () => {
    reactToSync(await reconnect());
    // A lista da família precisava do acesso ao Google: redesenha a tela inteira.
    render(container);
  });
  run('#sync-disconnect', async () => {
    const pending = getSyncStatus().pendingCount || 0;
    const message = pending ? t('sync.disconnectConfirmPending', { count: pending }) : t('sync.disconnectConfirm');
    const ok = await confirmDialog(message, { confirmLabel: t('sync.disconnect') });
    if (!ok) return;
    await disconnectSync();
    resetLediChat();
      mascotReact('syncDisconnected');
    render(container);
  });
  const link = getSyncFileLink();
  if (link && getSyncStatus().role === 'owner') {
    const actions = container.querySelector('.sync-card__actions');
    if (actions && !actions.querySelector('#sync-open-drive')) {
      actions.insertAdjacentHTML('beforeend', `<a class="button" id="sync-open-drive" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${t('sync.openInDrive')}</a>`);
    }
  }
}
