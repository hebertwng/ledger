// Cliente mínimo da API REST do Google Drive (v3), chamado direto do navegador com o token do
// próprio usuário. Não há servidor no meio: as requisições vão do navegador ao Google.
//
// Escopo usado: drive.file — o app só enxerga os arquivos que ele mesmo criou ou que o usuário
// abriu nele pelo Google Picker. Nunca o resto do Drive.
import { SyncError } from '../syncEngine.js';

const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

export const SYNC_FILE_NAME = 'controle-financeiro.json';
// Marca gravada nas "appProperties" do arquivo para o app reconhecê-lo depois.
export const APP_PROPERTY_KEY = 'ledgerSync';
export const APP_PROPERTY_VALUE = '1';

const FILE_FIELDS = 'id,name,modifiedTime,headRevisionId,version,ownedByMe,trashed,capabilities(canEdit,canShare),owners(displayName,emailAddress,me),webViewLink';

// Pura: traduz a resposta de erro do Google para um SyncError com um código estável.
export function driveError(status, reason = '', message = '') {
  const text = message || `Google Drive respondeu ${status}.`;
  if (status === 401) return new SyncError('auth', 'O acesso ao Google expirou. Conecte de novo.', {});
  if (status === 429 || (status === 403 && /rateLimit/i.test(reason))) return new SyncError('rateLimit', text, { retryable: true });
  if (status === 403) return new SyncError('forbidden', text);
  if (status === 404) return new SyncError('notFound', 'O arquivo não foi encontrado (apagado, ou o acesso a ele foi removido).');
  if (status >= 500) return new SyncError('server', text, { retryable: true });
  return new SyncError('server', text);
}

// Pura: revisão de conteúdo do arquivo (muda a cada gravação do conteúdo).
export function revisionOf(file) {
  return file.headRevisionId || (file.version != null ? `v${file.version}` : null);
}

function multipartBody(metadata, content, boundary) {
  return (
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${content}\r\n` +
    `--${boundary}--`
  );
}

/**
 * @param {{ getToken: () => Promise<string>, fetchImpl?: typeof fetch }} options
 *   getToken devolve um token de acesso válido (ver googleAuth.js).
 */
export function createDriveApi({ getToken, fetchImpl = (...args) => fetch(...args) }) {
  async function request(url, { method = 'GET', headers = {}, body, parse = 'json' } = {}) {
    const token = await getToken();
    let response;
    try {
      response = await fetchImpl(url, { method, headers: { Authorization: `Bearer ${token}`, ...headers }, body });
    } catch (cause) {
      throw new SyncError('network', 'Sem conexão com o Google Drive.', { cause, retryable: true });
    }
    if (response.ok) {
      if (parse === 'none') return null;
      return parse === 'text' ? response.text() : response.json();
    }
    let detail = null;
    try {
      detail = await response.json();
    } catch {
      // Corpo sem JSON.
    }
    throw driveError(response.status, detail?.error?.errors?.[0]?.reason || detail?.error?.status || '', detail?.error?.message || '');
  }

  return {
    // Arquivos de sincronização que o app consegue ver (criados por ele ou abertos pelo Picker).
    async findSyncFiles() {
      const q = encodeURIComponent(`appProperties has { key='${APP_PROPERTY_KEY}' and value='${APP_PROPERTY_VALUE}' } and trashed=false`);
      const data = await request(`${DRIVE}/files?q=${q}&orderBy=modifiedTime%20desc&fields=files(${FILE_FIELDS})&spaces=drive`);
      return data.files || [];
    },

    getFile(fileId) {
      return request(`${DRIVE}/files/${encodeURIComponent(fileId)}?fields=${FILE_FIELDS}`);
    },

    download(fileId) {
      return request(`${DRIVE}/files/${encodeURIComponent(fileId)}?alt=media`, { parse: 'text' });
    },

    createFile(content) {
      const boundary = `ledger${Math.random().toString(16).slice(2)}`;
      const metadata = { name: SYNC_FILE_NAME, mimeType: 'application/json', appProperties: { [APP_PROPERTY_KEY]: APP_PROPERTY_VALUE } };
      return request(`${UPLOAD}/files?uploadType=multipart&fields=${FILE_FIELDS}`, {
        method: 'POST',
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body: multipartBody(metadata, content, boundary),
      });
    },

    updateContent(fileId, content) {
      return request(`${UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=${FILE_FIELDS}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: content,
      });
    },

    // --- Pasta oculta do app (escopo drive.appdata) -------------------------------------
    // Só o LEDGER enxerga essa pasta; ela não aparece no Drive da pessoa nem pode ser
    // compartilhada. Guarda apenas configurações do app (hoje: a chave do Gemini).
    async findAppDataFile(name) {
      const q = encodeURIComponent(`name='${name.replace(/'/g, '')}' and trashed=false`);
      const data = await request(`${DRIVE}/files?spaces=appDataFolder&q=${q}&fields=files(id,name)&pageSize=10`);
      return data.files?.[0] || null;
    },

    createAppDataFile(name, content) {
      const boundary = `ledger${Math.random().toString(16).slice(2)}`;
      const metadata = { name, mimeType: 'application/json', parents: ['appDataFolder'] };
      return request(`${UPLOAD}/files?uploadType=multipart&fields=id,name`, {
        method: 'POST',
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body: multipartBody(metadata, content, boundary),
      });
    },

    updateAppDataFile(fileId, content) {
      return request(`${UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=id,name`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: content,
      });
    },

    deleteFile(fileId) {
      return request(`${DRIVE}/files/${encodeURIComponent(fileId)}`, { method: 'DELETE', parse: 'none' });
    },

    // Conta conectada (nome e e-mail), para mostrar na tela e identificar quem alterou cada registro.
    async getAccount() {
      const data = await request(`${DRIVE}/about?fields=user(displayName,emailAddress)`);
      return { displayName: data.user?.displayName || '', email: data.user?.emailAddress || '' };
    },

    async listPermissions(fileId) {
      const data = await request(`${DRIVE}/files/${encodeURIComponent(fileId)}/permissions?fields=permissions(id,type,role,emailAddress,displayName)`);
      return data.permissions || [];
    },

    // Compartilha o arquivo com uma pessoa. O Google envia a ela um e-mail avisando.
    share(fileId, emailAddress, role) {
      return request(`${DRIVE}/files/${encodeURIComponent(fileId)}/permissions?sendNotificationEmail=true&fields=id`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'user', role, emailAddress }),
      });
    },

    removePermission(fileId, permissionId) {
      return request(`${DRIVE}/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(permissionId)}`, { method: 'DELETE', parse: 'none' });
    },
  };
}
