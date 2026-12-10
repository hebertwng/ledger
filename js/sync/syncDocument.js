// Documento de sincronização: o conteúdo do arquivo "controle-financeiro.json" no Google Drive. Puro.
//
// Formato:
//   {
//     format: 'ledger-sync',
//     formatVersion: 1,
//     schemaVersion: 2,              versão do modelo dos registros (js/storage/recordModel.js)
//     updatedAt: ISO,                última gravação do arquivo
//     updatedByDevice: deviceId,     aparelho que gravou por último
//     members: { [id]: { id, displayName, email, color, joinedAt } },
//     stores: { accounts: [...], transactions: [...], ... }   só as coleções sincronizáveis
//   }
import { SCHEMA_VERSION, DATA_STORES, migrateStores } from '../storage/recordModel.js';
import { STORE_KEY_PATHS } from '../storage/schema.js';
import { validateRecordCollections } from '../storage/recordValidation.js';

export const SYNC_FORMAT = 'ledger-sync';
export const SYNC_FORMAT_VERSION = 1;

const SAFE_TEXT_MAX = 120;
const MEMBER_ID = /^[A-Za-z0-9_.:@+-]{1,160}$/;
const COLOR = /^#[0-9a-fA-F]{3,8}$/;

export function buildSyncDocument(stores, { now, deviceId, members = {} }) {
  const picked = {};
  for (const name of DATA_STORES) picked[name] = stores[name] || [];
  return {
    format: SYNC_FORMAT,
    formatVersion: SYNC_FORMAT_VERSION,
    schemaVersion: SCHEMA_VERSION,
    updatedAt: now,
    updatedByDevice: deviceId || null,
    members,
    stores: picked,
  };
}

// Pura: membros vêm de outro aparelho — só texto curto e cor no formato esperado passam.
function sanitizeMembers(raw) {
  const members = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return members;
  for (const [id, member] of Object.entries(raw)) {
    if (!MEMBER_ID.test(id) || !member || typeof member !== 'object') continue;
    members[id] = {
      id,
      displayName: typeof member.displayName === 'string' ? member.displayName.slice(0, SAFE_TEXT_MAX) : '',
      email: typeof member.email === 'string' ? member.email.slice(0, SAFE_TEXT_MAX) : '',
      color: typeof member.color === 'string' && COLOR.test(member.color) ? member.color : null,
      joinedAt: typeof member.joinedAt === 'string' ? member.joinedAt.slice(0, 40) : null,
    };
  }
  return members;
}

/**
 * Pura: lê e valida um documento baixado (texto JSON ou objeto já lido).
 * Devolve { ok: true, document } — com os registros já levados ao esquema atual — ou
 * { ok: false, reason }, onde reason é:
 *   'empty'         arquivo vazio (ex.: recém-criado por fora do app)
 *   'invalid'       não é JSON, não é do LEDGER ou tem registros malformados
 *   'newerVersion'  foi gravado por uma versão mais nova do app
 */
export function parseSyncDocument(input, { now }) {
  let data = input;
  if (typeof input === 'string') {
    if (!input.trim()) return { ok: false, reason: 'empty' };
    try {
      data = JSON.parse(input);
    } catch {
      return { ok: false, reason: 'invalid' };
    }
  }
  if (!data || typeof data !== 'object') return { ok: false, reason: 'invalid' };
  if (data.format !== SYNC_FORMAT) return { ok: false, reason: 'invalid' };
  if (Number.isInteger(data.formatVersion) && data.formatVersion > SYNC_FORMAT_VERSION) return { ok: false, reason: 'newerVersion' };
  if (Number.isInteger(data.schemaVersion) && data.schemaVersion > SCHEMA_VERSION) return { ok: false, reason: 'newerVersion' };
  const stores = validateRecordCollections(data.stores, DATA_STORES, STORE_KEY_PATHS);
  if (!stores) return { ok: false, reason: 'invalid' };
  return {
    ok: true,
    document: {
      ...data,
      members: sanitizeMembers(data.members),
      stores: migrateStores(stores, { now }),
    },
  };
}

// Pura: há dados do usuário (além do espaço e das categorias padrão)? Usado para decidir, ao
// conectar um aparelho a um arquivo que já existe, se os dados locais podem ser descartados.
const USER_DATA_STORES = ['accounts', 'creditCards', 'transactions', 'transactionSeries', 'transfers', 'budgets', 'investments', 'investmentEntries'];

export function hasUserData(stores) {
  return USER_DATA_STORES.some((name) => (stores[name] || []).some((record) => !record.deleted && !record.deletedAt));
}

export function activeSpaceIds(stores) {
  return (stores.spaces || []).filter((space) => !space.deleted && !space.deletedAt).map((space) => space.id);
}
