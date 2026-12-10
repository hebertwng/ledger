// Atalho para as telas saberem se há um provedor remoto conectado. A sincronização em si fica em
// js/sync/syncManager.js; a fila de envio (outbox) é alimentada por js/core/database.js, na mesma
// transação de cada gravação. Sem provedor, o app roda só no modo local, que é uma condição normal
// de funcionamento, não um erro.
import { getPersistenceStatus } from '../storage/persistence.js';

// Há um provedor remoto conectado?
export function isSyncActive() {
  return getPersistenceStatus().provider !== 'local';
}
