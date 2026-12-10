// Chave do Gemini da própria pessoa (D32).
//
// - Só existe para quem sincroniza com o Google: a chave fica num arquivo na PASTA OCULTA do
//   LEDGER no Google Drive da pessoa (escopo drive.appdata). Não vai para o arquivo de dados
//   (que pode ser compartilhado com a família), nem para o localStorage ou IndexedDB, nem para
//   o desenvolvedor do app.
// - Neste aparelho a chave fica só na memória da aba, depois de lida do Drive.
// - Ao trocar de conta ou desconectar, a chave em memória é esquecida.
import {
  readSyncConfig,
  hasAppDataAccess,
  ensureAppDataAccess,
  readAppDataFile,
  writeAppDataFile,
  deleteAppDataFile,
} from '../sync/syncManager.js';
import { normalizeGeminiKey } from './gemini.js';

export { normalizeGeminiKey };

export const GEMINI_KEY_FILE = 'gemini.json';

let cache = null; // { email, key } — key null = verificado: não há chave

function syncedEmail() {
  const config = readSyncConfig();
  return config?.provider === 'drive' ? String(config.account?.email || '').toLowerCase() : null;
}

// Disponível só com a sincronização do Google ligada.
export function isGeminiAvailable() {
  return syncedEmail() !== null;
}

function cached() {
  const email = syncedEmail();
  if (!email || !cache || cache.email !== email) {
    cache = null;
    return undefined;
  }
  return cache.key;
}

// Marca (sem a chave!) de que esta conta já configurou o Gemini: decide, sem abrir janela do
// Google, se o clique em Ledi abre a conversa. Guarda só o e-mail da conta, neste navegador.
const CONFIGURED_HINT_KEY = 'ledger.gemini.configuredFor';

function setConfiguredHint(configured) {
  try {
    if (configured) window.localStorage.setItem(CONFIGURED_HINT_KEY, syncedEmail() || '');
    else window.localStorage.removeItem(CONFIGURED_HINT_KEY);
  } catch {
    // Sem localStorage: vale só a memória.
  }
}

export function isGeminiConfigured() {
  const email = syncedEmail();
  if (!email) return false;
  const known = cached();
  if (known !== undefined) return Boolean(known);
  try {
    return window.localStorage.getItem(CONFIGURED_HINT_KEY) === email;
  } catch {
    return false;
  }
}

/**
 * Situação da chave sem abrir janela do Google:
 *   'unavailable' (sem sincronização) · 'configured' · 'missing' · 'unknown' (precisa de um clique
 *   para olhar no Drive).
 */
export async function getGeminiKeyStatus() {
  if (!isGeminiAvailable()) return 'unavailable';
  const known = cached();
  if (known !== undefined) return known ? 'configured' : 'missing';
  if (!hasAppDataAccess()) return isGeminiConfigured() ? 'configured' : 'unknown';
  try {
    return (await loadKey()) ? 'configured' : 'missing';
  } catch {
    return 'unknown';
  }
}

async function loadKey() {
  const text = await readAppDataFile(GEMINI_KEY_FILE);
  let key = null;
  try {
    key = normalizeGeminiKey(JSON.parse(text || 'null')?.apiKey);
  } catch {
    key = null;
  }
  cache = { email: syncedEmail(), key };
  setConfiguredHint(Boolean(key));
  return key;
}

// Num clique: devolve a chave (lendo do Drive se preciso). null = não configurada.
export async function getGeminiKey() {
  const known = cached();
  if (known !== undefined) return known;
  await ensureAppDataAccess();
  return loadKey();
}

// Num clique: grava a chave no Drive da pessoa.
export async function saveGeminiKey(key) {
  const normalized = normalizeGeminiKey(key);
  if (!normalized) throw new Error('invalidFormat');
  await ensureAppDataAccess();
  await writeAppDataFile(GEMINI_KEY_FILE, JSON.stringify({ apiKey: normalized, savedAt: new Date().toISOString() }));
  cache = { email: syncedEmail(), key: normalized };
  setConfiguredHint(true);
}

// Num clique: apaga a chave do Drive e da memória.
export async function removeGeminiKey() {
  await ensureAppDataAccess();
  await deleteAppDataFile(GEMINI_KEY_FILE);
  cache = { email: syncedEmail(), key: null };
  setConfiguredHint(false);
}

// Para os testes.
export function forgetGeminiKey() {
  cache = null;
}
