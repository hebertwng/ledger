// Sessão de sincronização com o Google Drive: login, escolha do arquivo, ciclo de sincronização
// (syncEngine.js), compartilhamento. A interface fala com js/sync/syncManager.js, que repassa
// para cá quando o provedor é o Drive.
//
// O token de acesso do Google fica só na memória da aba (googleAuth.js, D17).
import { createSyncEngine, SyncError, isClockSkewed } from '../syncEngine.js';
import { buildSyncDocument, parseSyncDocument, hasUserData } from '../syncDocument.js';
import { createDriveApi, revisionOf } from './driveApi.js';
import { createDriveAdapter, roleOf } from './driveAdapter.js';
import { createGoogleAuth, APPDATA_SCOPE } from './googleAuth.js';
import { pickSyncFile } from './picker.js';
import { getGoogleConfig, canUsePicker } from './googleConfig.js';
import { getLocalAdapter, setRemoteAdapter, SYNC_STATES } from '../../storage/persistence.js';
import { DATA_STORES } from '../../storage/recordModel.js';
import { getDeviceId } from '../../storage/device.js';
import { onDataChange } from '../../core/database.js';
import { deterministicId } from '../../utils/ids.js';
import {
  nowISO,
  readSyncConfig,
  writeSyncConfig,
  memberColor,
  setStatus,
  setStatusSink,
  resetStatus,
  getSyncStatus,
  emitRemoteChanges,
  isOnline,
  isPageActive,
  stateForError,
  activateIdentity,
  applyReadOnly,
  deactivateIdentity,
  createLocalSyncStore,
  countPending,
  replaceLocalWithGroupData,
  clearLocalSyncState,
} from '../syncShared.js';

const PUSH_DEBOUNCE_MS = 2000;

// Pura: membro do grupo a partir da conta Google. O id é derivado do e-mail (igual em todos os
// aparelhos da pessoa) e não contém o e-mail em si — ele aparece em updatedBy de cada registro.
export function memberFromAccount(account) {
  const email = String(account?.email || '').trim().toLowerCase();
  const id = deterministicId('google-member', email);
  return { id, displayName: String(account?.displayName || '').slice(0, 120), email, color: memberColor(id) };
}

let auth = null;
let api = null;
let adapter = null;
let engine = null;
let session = null; // { config, member }
let unsubscribers = [];
let pushTimer = null;
let syncing = false;

export async function syncNow({ force = false } = {}) {
  if (!engine) return null;
  if (!auth.hasToken()) {
    setStatus({ state: SYNC_STATES.ERROR, errorCode: 'auth', pendingCount: await countPending() });
    return null;
  }
  if (!isOnline()) {
    setStatus({ state: SYNC_STATES.OFFLINE, pendingCount: await countPending() });
    return null;
  }
  syncing = true;
  setStatus({ state: SYNC_STATES.SYNCING });
  try {
    const result = await engine.syncOnce({ force });
    const file = adapter.getFileInfo();
    const role = roleOf(file);
    applyReadOnly(role === 'viewer');
    setStatus({
      state: SYNC_STATES.SYNCED,
      errorCode: null,
      lastSyncAt: nowISO(),
      role,
      fileName: file?.name || getSyncStatus().fileName,
      readOnly: role === 'viewer',
      clockSkewed: isClockSkewed(result.clockSkewMs),
      pendingCount: await countPending(),
    });
    emitRemoteChanges(result.pulled);
    return result;
  } catch (error) {
    if (error?.code === 'auth') auth.invalidate();
    setStatus({ ...stateForError(error), pendingCount: await countPending().catch(() => getSyncStatus().pendingCount) });
    console.warn('Sincronização falhou:', error);
    return null;
  } finally {
    syncing = false;
  }
}

function schedulePush() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => syncNow(), PUSH_DEBOUNCE_MS);
}

function startWatching() {
  stopWatching();
  // Alteração local entrou na fila → envia em seguida (com um pequeno atraso para juntar várias).
  unsubscribers.push(onDataChange((storeNames) => {
    if (syncing || !storeNames.includes('outbox')) return;
    countPending().then((pendingCount) => setStatus({ pendingCount }));
    schedulePush();
  }));
  // Outro aparelho gravou → busca.
  unsubscribers.push(adapter.subscribe(() => syncNow()));
  if (typeof window !== 'undefined') {
    const onOnline = () => syncNow();
    const onOffline = () => setStatus({ state: SYNC_STATES.OFFLINE });
    const onVisible = () => {
      if (document.visibilityState === 'visible') syncNow();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);
    unsubscribers.push(() => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
    });
  }
}

function stopWatching() {
  clearTimeout(pushTimer);
  for (const unsubscribe of unsubscribers) unsubscribe();
  unsubscribers = [];
}

function ensureAuth(loginHint) {
  const { clientId } = getGoogleConfig();
  if (!clientId) throw new SyncError('config', 'Falta o Client ID do Google.');
  if (!auth || auth.clientId !== clientId) {
    auth = Object.assign(createGoogleAuth({ clientId, loginHint }), { clientId });
    // Pedir um token novo abre uma janela do Google, e o navegador só permite isso a partir de
    // um clique. Por isso as chamadas à API nunca pedem token: sem um válido, falham com 'auth'
    // e a tela mostra "Reconectar" (o clique que chama auth.signIn).
    api = createDriveApi({
      getToken: async () => {
        if (!auth.hasToken()) throw new SyncError('auth', 'Reconecte ao Google.');
        return auth.getToken();
      },
    });
  } else if (loginHint) {
    auth.setLoginHint(loginHint);
  }
  return auth;
}

// Ativa a sincronização com um arquivo já escolhido (conexão nova ou reabertura do app).
function activate(config) {
  const member = memberFromAccount(config.account);
  session = { config, member };
  activateIdentity(member);
  applyReadOnly(config.role === 'viewer');
  // Sem token válido a verificação periódica não roda: pedir um token fora de um clique abriria
  // uma janela que o navegador bloqueia.
  adapter = createDriveAdapter({
    api,
    fileId: config.fileId,
    deviceId: getDeviceId(),
    isActive: () => isPageActive() && Boolean(auth?.hasToken()),
  });
  engine = createSyncEngine({ local: createLocalSyncStore(config.fileId), remote: adapter, deviceId: getDeviceId(), member });
  setRemoteAdapter(adapter);
  setStatusSink((next) => adapter?.setStatus(next));
  setStatus({ provider: 'drive', account: config.account, fileName: config.fileName, role: config.role || null, readOnly: config.role === 'viewer' });
  startWatching();
}

/**
 * Na abertura do app: se havia uma conexão, volta a usá-la. O navegador só deixa abrir a janela
 * de login do Google a partir de um clique, então aqui a sincronização fica "aguardando
 * reconexão" até a pessoa clicar em Reconectar — o app funciona normalmente enquanto isso, e
 * as alterações ficam na fila.
 */
export async function initDrive(config) {
  try {
    ensureAuth(config.account?.email);
  } catch {
    activateIdentity(memberFromAccount(config.account));
    setStatus({ provider: 'drive', state: SYNC_STATES.ERROR, errorCode: 'config', account: config.account, fileName: config.fileName });
    return;
  }
  activate(config);
  // Baixa o login do Google já na abertura: o primeiro clique renova o acesso (renewOnGesture),
  // e a janela só abre sem bloqueio se o script já estiver pronto nessa hora.
  auth.preload().catch(() => {});
  const saved = await createLocalSyncStore(config.fileId).getSyncState();
  setStatus({ state: SYNC_STATES.ERROR, errorCode: 'auth', lastSyncAt: saved.lastSyncAt || null, pendingCount: await countPending() });
}

// Renovação automática do acesso ao Google. O token vale cerca de 1 hora e fica só na memória da
// aba; o navegador só deixa pedir outro logo após um clique. Então, a cada clique (ou Enter) da
// pessoa em qualquer lugar do app, se o token não existe (página recém-aberta) ou vence em menos
// de RENEW_MARGIN_MS, pede um novo — com a autorização já dada, a janela do Google abre e fecha
// sozinha. Se a janela for fechada ou bloqueada, espera RENEW_RETRY_MS antes de tentar de novo
// sozinho (o botão Reconectar continua valendo a qualquer hora).
const RENEW_MARGIN_MS = 5 * 60 * 1000;
const RENEW_RETRY_MS = 3 * 60 * 1000;
let lastRenewFailureAt = 0;

export function shouldRenewOnGesture(now = Date.now()) {
  return Boolean(
    session &&
      auth &&
      readSyncConfig()?.provider === 'drive' &&
      isOnline() &&
      !auth.isRequesting() &&
      auth.expiresWithin(RENEW_MARGIN_MS) &&
      now - lastRenewFailureAt >= RENEW_RETRY_MS
  );
}

/**
 * Chamar SÓ de dentro de um clique/tecla da pessoa. Devolve null se não havia o que renovar,
 * senão { reconnected } — true quando a sincronização estava parada esperando o login.
 */
export async function renewOnGesture() {
  if (!shouldRenewOnGesture()) return null;
  const wasPaused = !auth.hasToken();
  try {
    await auth.renew();
    lastRenewFailureAt = 0;
  } catch (error) {
    lastRenewFailureAt = Date.now();
    throw error;
  }
  if (wasPaused) syncNow({ force: true });
  return { reconnected: wasPaused };
}

// Clique em "Reconectar": pede um token novo ao Google e sincroniza.
export async function reconnectDrive(config) {
  ensureAuth(config.account?.email);
  await auth.signIn();
  lastRenewFailureAt = 0;
  if (!engine) activate(config);
  return syncNow({ force: true });
}

// Chamado ao abrir a tela: baixa o login do Google antes do clique em "Entrar com Google".
export function preloadGoogleSignIn() {
  try {
    return ensureAuth(readSyncConfig()?.account?.email).preload().catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

// Passo 1 do assistente (num clique): login no Google, dados da conta e arquivos do app já
// visíveis (criados por ele em outro aparelho ou abertos antes pelo Picker).
export async function startGoogleConnection() {
  ensureAuth();
  await auth.signIn();
  const account = await api.getAccount();
  auth.setLoginHint(account.email);
  const files = await api.findSyncFiles();
  return { account, files: files.map((file) => ({ id: file.id, name: file.name, modifiedTime: file.modifiedTime, role: roleOf(file), owner: file.owners?.[0]?.displayName || '' })) };
}

// Abre o Google Picker para escolher um arquivo compartilhado por outra pessoa.
export async function pickSharedFile({ locale, title }) {
  const config = getGoogleConfig();
  if (!canUsePicker(config)) throw new SyncError('config', 'O seletor de arquivos precisa da chave de API e do número do projeto.');
  const accessToken = await auth.getToken();
  return pickSyncFile({ accessToken, apiKey: config.apiKey, appId: config.appId, locale, title });
}

// Cria um arquivo novo no Drive de quem está conectado, com os dados deste aparelho.
export async function createSyncFile(account) {
  const local = getLocalAdapter();
  const stores = await local.load([...DATA_STORES]);
  const member = memberFromAccount(account);
  const now = nowISO();
  const document = buildSyncDocument(stores, { now, deviceId: getDeviceId(), members: { [member.id]: { ...member, joinedAt: now } } });
  const file = await api.createFile(JSON.stringify(document));
  await local.replace(['outbox'], {});
  const config = { provider: 'drive', fileId: file.id, fileName: file.name, account, role: 'owner', connectedAt: now };
  await createLocalSyncStore(file.id).setSyncState({ lastRevision: revisionOf(file), lastSyncAt: now });
  writeSyncConfig(config);
  activate(config);
  return syncNow({ force: true });
}

async function readRemoteFile(fileId) {
  // Metadados antes do conteúdo (mesmo motivo de driveAdapter.read).
  const file = await api.getFile(fileId);
  const text = await api.download(fileId);
  return { file, parsed: parseSyncDocument(text, { now: nowISO() }) };
}

// Lê um arquivo existente para o assistente mostrar o que tem nele antes de confirmar.
export async function inspectSyncFile(fileId) {
  const { file, parsed } = await readRemoteFile(fileId);
  const localStores = await getLocalAdapter().load([...DATA_STORES]);
  if (!parsed.ok && parsed.reason !== 'empty') return { ok: false, reason: parsed.reason, file: { id: file.id, name: file.name } };
  const remoteStores = parsed.ok ? parsed.document.stores : {};
  return {
    ok: true,
    file: { id: file.id, name: file.name, role: roleOf(file), owner: file.owners?.[0]?.displayName || '' },
    remoteHasData: (remoteStores.spaces || []).length > 0,
    localHasUserData: hasUserData(localStores),
    members: parsed.ok ? Object.values(parsed.document.members) : [],
  };
}

/**
 * Entra num arquivo existente. Os dados deste aparelho são SUBSTITUÍDOS pelos do arquivo (D14),
 * com uma cópia guardada antes. Se o arquivo estiver vazio, ele recebe os dados deste aparelho.
 */
export async function joinSyncFile(fileId, account) {
  const { file, parsed } = await readRemoteFile(fileId);
  if (!parsed.ok && parsed.reason !== 'empty') {
    throw new SyncError(parsed.reason === 'newerVersion' ? 'newerVersion' : 'invalidRemote', 'Arquivo inválido.');
  }
  const config = { provider: 'drive', fileId, fileName: file.name, account, role: roleOf(file), connectedAt: nowISO() };
  const remoteStores = parsed.ok ? parsed.document.stores : {};
  let received = 0;
  if ((remoteStores.spaces || []).length > 0) {
    received = await replaceLocalWithGroupData(remoteStores, { scopeId: fileId, syncState: { lastRevision: revisionOf(file) } });
  } else {
    // Arquivo vazio: recebe os dados deste aparelho no primeiro ciclo.
    await getLocalAdapter().replace(['outbox'], {});
  }
  writeSyncConfig(config);
  activate(config);
  const result = await syncNow({ force: true });
  emitRemoteChanges(received);
  return result;
}

/**
 * Desconecta este aparelho. Os dados continuam neste navegador (modo local) e no arquivo do
 * Drive. Alterações ainda não enviadas ficam só aqui. revoke: também retira a autorização dada
 * ao app na conta Google.
 */
export async function disconnectDrive({ revoke = true } = {}) {
  stopWatching();
  await adapter?.disconnect();
  await auth?.signOut({ revoke }).catch(() => {});
  adapter = null;
  engine = null;
  session = null;
  deactivateIdentity();
  writeSyncConfig(null);
  await clearLocalSyncState();
  setRemoteAdapter(null);
  resetStatus();
}

export function isDriveActive() {
  return Boolean(session) || readSyncConfig()?.provider === 'drive';
}

// --- Compartilhamento (dono do arquivo) ---------------------------------------------------

const DRIVE_ROLE = { editor: 'writer', viewer: 'reader' };

export async function listShares() {
  if (!session) return [];
  const permissions = await api.listPermissions(session.config.fileId);
  return permissions
    .filter((permission) => permission.type === 'user' || permission.type === 'group')
    .map((permission) => ({
      id: permission.id,
      email: permission.emailAddress || '',
      displayName: permission.displayName || '',
      role: permission.role === 'owner' ? 'owner' : permission.role === 'reader' || permission.role === 'commenter' ? 'viewer' : 'editor',
    }));
}

export async function shareWith(email, role) {
  if (!session) throw new SyncError('config', 'Sem arquivo conectado.');
  if (!DRIVE_ROLE[role]) throw new SyncError('config', 'Papel inválido.');
  await api.share(session.config.fileId, email, DRIVE_ROLE[role]);
}

export async function removeShare(permissionId) {
  if (!session) return;
  await api.removePermission(session.config.fileId, permissionId);
}

export function getSyncFileLink() {
  const fileId = session?.config?.fileId;
  return fileId ? `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view` : null;
}

// --- Pasta oculta do app no Drive (configurações pessoais, ex.: chave do Gemini) -----------
// Só funciona com a sincronização ativa: a pasta é da conta Google conectada.

// Já dá para ler/gravar na pasta oculta sem abrir janela do Google.
export function hasAppDataAccess() {
  return Boolean(session && auth?.hasScope(APPDATA_SCOPE));
}

/**
 * Garante a permissão da pasta oculta. Chamar SÓ num clique: pode abrir a janela do Google (na
 * primeira vez, para a pessoa autorizar; ou quando o acesso ao Google expirou).
 */
export async function ensureAppDataAccess() {
  const config = readSyncConfig();
  if (config?.provider !== 'drive') throw new SyncError('notSynced', 'Sincronização com o Google desligada.');
  ensureAuth(config.account?.email);
  if (hasAppDataAccess()) return;
  const hadToken = auth.hasToken();
  await auth.requestScopes([APPDATA_SCOPE]);
  if (!engine) activate(config);
  // O acesso tinha expirado: aproveita o token novo e sincroniza o que estava na fila.
  if (!hadToken) syncNow({ force: true });
}

export async function readAppDataFile(name) {
  if (!hasAppDataAccess()) throw new SyncError('auth', 'Sem acesso à pasta do app no Drive.');
  const file = await api.findAppDataFile(name);
  return file ? api.download(file.id) : null;
}

export async function writeAppDataFile(name, content) {
  if (!hasAppDataAccess()) throw new SyncError('auth', 'Sem acesso à pasta do app no Drive.');
  const file = await api.findAppDataFile(name);
  return file ? api.updateAppDataFile(file.id, content) : api.createAppDataFile(name, content);
}

export async function deleteAppDataFile(name) {
  if (!hasAppDataAccess()) throw new SyncError('auth', 'Sem acesso à pasta do app no Drive.');
  const file = await api.findAppDataFile(name);
  if (file) await api.deleteFile(file.id);
}
