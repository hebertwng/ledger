// Quem está usando o app neste aparelho. Vai nos campos createdBy/updatedBy de cada registro.
//
// No modo local é sempre 'local-user'. Conectado a um provedor (Etapa 3: Google Drive), passa a
// ser o id do membro — derivado da conta, igual em todos os aparelhos da mesma pessoa — para que
// a mescla e o histórico saibam quem alterou cada registro.
export const LOCAL_USER_ID = 'local-user';

const LOCAL_USER = Object.freeze({ uid: LOCAL_USER_ID, mode: 'local', displayName: '', email: '' });
let currentUser = LOCAL_USER;

export function getCurrentUser() {
  return currentUser;
}

// user: { uid, displayName, email, mode } ou null para voltar ao modo local.
export function setCurrentUser(user) {
  currentUser = user ? Object.freeze({ mode: 'remote', displayName: '', email: '', ...user }) : LOCAL_USER;
}
