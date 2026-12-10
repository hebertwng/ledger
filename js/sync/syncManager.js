// Fachada da sincronização: as telas e o app falam só com este módulo, que repassa para a sessão
// do Google Drive (google/driveSession.js). O que é comum (situação, fila, cópia ao entrar num
// arquivo, modo leitor) fica em syncShared.js.
//
// Guardado neste navegador (localStorage): id e nome do arquivo e a conta, para reconectar.
// Nunca tokens nem senhas.
import { readSyncConfig, setStatus, getSyncStatus } from './syncShared.js';
import { SYNC_STATES } from '../storage/persistence.js';
import { initDrive, reconnectDrive, disconnectDrive, syncNow as syncDriveNow } from './google/driveSession.js';

export {
  readSyncConfig,
  isSyncConfigured,
  getSyncStatus,
  onRemoteChanges,
  getJoinBackup,
  discardJoinBackup,
  JOIN_BACKUP_META_KEY,
} from './syncShared.js';

export {
  memberFromAccount,
  preloadGoogleSignIn,
  startGoogleConnection,
  pickSharedFile,
  createSyncFile,
  inspectSyncFile,
  joinSyncFile,
  listShares,
  shareWith,
  removeShare,
  getSyncFileLink,
  hasAppDataAccess,
  ensureAppDataAccess,
  readAppDataFile,
  writeAppDataFile,
  deleteAppDataFile,
  renewOnGesture,
  shouldRenewOnGesture,
} from './google/driveSession.js';

// Na abertura do app: volta a usar a conexão de antes, se houver.
export async function initSync() {
  const config = readSyncConfig();
  if (!config || config.provider !== 'drive') {
    setStatus({ provider: 'local', state: SYNC_STATES.LOCAL });
    return;
  }
  await initDrive(config);
}

export async function syncNow(options) {
  return readSyncConfig()?.provider === 'drive' ? syncDriveNow(options) : null;
}

// Clique em "Reconectar".
export async function reconnect() {
  const config = readSyncConfig();
  return config?.provider === 'drive' ? reconnectDrive(config) : null;
}

/**
 * Desconecta este aparelho. Os dados continuam neste navegador (modo local) e no Google Drive.
 * Alterações ainda não enviadas ficam só aqui.
 */
export async function disconnectSync() {
  await disconnectDrive();
}
