// Credenciais PÚBLICAS do app no Google Cloud (identificam o app, não o usuário). Nenhuma delas
// é segredo: o Client ID e a chave de API aparecem para qualquer navegador que abra o site. A
// proteção vem do próprio Google: só as origens autorizadas (o site publicado e o localhost)
// conseguem usá-las, e cada pessoa autoriza o acesso na tela de login do Google.
// NUNCA coloque aqui um "client secret": apps de navegador não usam.
//
// Cadastro feito uma vez por quem publica o app (docs/decisoes-tecnicas.md, D30). Quem usa o app
// só clica em "Entrar com Google" — não configura nada.
// O teste "credenciais públicas do Google" (tests/sync-engine.test.js) confere o formato.
export const GOOGLE_CONFIG = Object.freeze({
  clientId: '151519235667-qff7to9kl6sn17241gv031nc5sbhhclg.apps.googleusercontent.com',
  apiKey: 'AIzaSyAOP8pL1byMIfzluSBI56j6CL2gbQvYU54', // restrita ao Google Picker e ao site
  appId: '151519235667', // número do projeto no Google Cloud (usado pelo Google Picker)
});

export function getGoogleConfig() {
  return GOOGLE_CONFIG;
}

export function canUsePicker(config = GOOGLE_CONFIG) {
  return Boolean(config.clientId && config.apiKey && config.appId);
}
