// Login com Google pelo Google Identity Services (GIS), no modo "token client": o navegador
// recebe um token de acesso de curta duração (cerca de 1 hora) direto do Google.
//
// - Não há "client secret" nem servidor: é o fluxo indicado pelo Google para apps só de navegador.
// - O token fica SÓ na memória desta aba. Nada é gravado no localStorage nem no IndexedDB. O
//   navegador só deixa pedir um token novo logo após um clique, então ao recarregar a página ou
//   perto de vencer, o app renova no próximo clique da pessoa (driveSession.renewOnGesture): com a
//   autorização já dada, a janela do Google abre e fecha sozinha.
// - Escopo: drive.file (só os arquivos criados ou abertos pelo app). Opcional, pedido só quando a
//   pessoa configura a análise com Gemini: drive.appdata (pasta oculta do app no Drive dela, onde
//   fica a chave do Gemini — js/ai/geminiKeyStore.js).
import { SyncError } from '../syncEngine.js';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const APPDATA_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const GIS_SRC = 'https://accounts.google.com/gsi/client';
const EXPIRY_MARGIN_MS = 60 * 1000;

const scriptPromises = new Map();

// Erros da janela do Google (Google Identity Services) → códigos que a tela sabe explicar.
const AUTH_ERROR_BY_TYPE = Object.freeze({ popup_closed: 'cancelled', popup_failed_to_open: 'popupBlocked' });

// Carrega um script do Google uma única vez.
export function loadScript(src) {
  if (scriptPromises.has(src)) return scriptPromises.get(src);
  const promise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptPromises.delete(src);
      reject(new SyncError('network', 'Não foi possível carregar o login do Google. Verifique a conexão.', { retryable: true }));
    };
    document.head.appendChild(script);
  });
  scriptPromises.set(src, promise);
  return promise;
}

/**
 * @param {{ clientId: string, loginHint?: string }} options
 *   loginHint: e-mail da conta usada da última vez, para o Google não perguntar de novo qual conta.
 */
export function createGoogleAuth({ clientId, loginHint = '' }) {
  let tokenClient = null;
  let token = null; // { accessToken, expiresAt, scopes }
  let pending = null;
  let hint = loginHint;

  async function ensureClient() {
    if (tokenClient) return tokenClient;
    if (!clientId) throw new SyncError('config', 'Falta o Client ID do Google.');
    if (!globalThis.google?.accounts?.oauth2) await loadScript(GIS_SRC);
    tokenClient = globalThis.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      callback: () => {}, // substituído a cada pedido
    });
    return tokenClient;
  }

  // prompt '' = silencioso se a pessoa já autorizou; 'consent' = sempre mostra a janela do Google.
  // extraScopes: permissões a mais pedidas agora (autorização incremental: as já dadas continuam).
  async function requestToken(prompt, extraScopes = []) {
    const client = await ensureClient();
    // Já há um pedido aberto (ex.: a renovação automática do mesmo clique): usa o mesmo. Se este
    // pedia uma permissão a mais que o outro não trouxe, pede em seguida.
    if (pending) {
      const shared = await pending;
      if (!extraScopes.length || extraScopes.every((scope) => token?.scopes?.includes(scope))) return shared;
      return requestToken(prompt, extraScopes);
    }
    pending = new Promise((resolve, reject) => {
      client.callback = (response) => {
        if (response.error) {
          reject(new SyncError('auth', response.error_description || response.error));
          return;
        }
        if (!globalThis.google.accounts.oauth2.hasGrantedAllScopes(response, DRIVE_SCOPE)) {
          reject(new SyncError('auth', 'Sem a permissão de acesso aos arquivos do app no Drive.'));
          return;
        }
        if (extraScopes.length && !globalThis.google.accounts.oauth2.hasGrantedAllScopes(response, ...extraScopes)) {
          reject(new SyncError('scopeDenied', 'A permissão pedida não foi concedida.'));
          return;
        }
        token = {
          accessToken: response.access_token,
          expiresAt: Date.now() + Number(response.expires_in || 3600) * 1000,
          scopes: String(response.scope || '').split(/\s+/).filter(Boolean),
        };
        resolve(token.accessToken);
      };
      client.error_callback = (error) => {
        // Janela fechada pela pessoa ou bloqueada pelo navegador.
        reject(new SyncError(AUTH_ERROR_BY_TYPE[error?.type] || 'auth', error?.message || 'Login cancelado.'));
      };
      // include_granted_scopes: o token novo mantém as permissões já dadas (ex.: drive.appdata).
      const scope = extraScopes.length ? [DRIVE_SCOPE, ...extraScopes].join(' ') : undefined;
      client.requestAccessToken({ prompt, login_hint: hint || undefined, include_granted_scopes: true, ...(scope ? { scope } : {}) });
    });
    try {
      return await pending;
    } finally {
      pending = null;
    }
  }

  return {
    // Carrega o login do Google antes do clique. O navegador só deixa abrir a janela do Google
    // logo após um clique; se o script ainda estivesse sendo baixado nessa hora, a janela poderia
    // ser bloqueada.
    preload() {
      return ensureClient();
    },

    // Login interativo (precisa ser chamado num clique, senão o navegador bloqueia a janela).
    signIn() {
      return requestToken(hint ? '' : 'consent');
    },

    // Token válido para as chamadas à API. Renova sem janela quando possível; se o Google exigir
    // interação, falha com 'auth' e a tela pede para conectar de novo.
    async getToken() {
      if (token && token.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return token.accessToken;
      return requestToken('');
    },

    // Renova o acesso (num clique). Com a autorização já dada, a janela do Google abre e fecha
    // sozinha.
    renew() {
      return requestToken('');
    },

    // Sem token, ou ele vence dentro de marginMs: hora de renovar no próximo clique.
    expiresWithin(marginMs) {
      return !token || token.expiresAt - marginMs <= Date.now();
    },

    // Há um pedido ao Google em andamento (janela aberta).
    isRequesting() {
      return Boolean(pending);
    },

    // Há token que getToken devolve sem pedir outro ao Google (e, portanto, sem abrir janela).
    hasToken() {
      return Boolean(token && token.expiresAt - EXPIRY_MARGIN_MS > Date.now());
    },

    // O token atual inclui esta permissão (ex.: APPDATA_SCOPE).
    hasScope(scope) {
      return Boolean(this.hasToken() && token.scopes?.includes(scope));
    },

    // Pede uma permissão a mais (num clique: pode abrir a janela do Google).
    requestScopes(scopes) {
      return requestToken(hint ? '' : 'consent', scopes);
    },

    setLoginHint(email) {
      hint = email || '';
    },

    // Esquece o token nesta aba e revoga o acesso concedido ao app.
    async signOut({ revoke = true } = {}) {
      const current = token?.accessToken;
      token = null;
      if (revoke && current && globalThis.google?.accounts?.oauth2) {
        await new Promise((resolve) => globalThis.google.accounts.oauth2.revoke(current, () => resolve()));
      }
    },

    // Uma chamada à API voltou 401: o token não vale mais.
    invalidate() {
      token = null;
    },
  };
}
