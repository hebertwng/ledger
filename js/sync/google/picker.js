// Google Picker: a janela do próprio Google em que a pessoa escolhe um arquivo do Drive.
//
// Com o escopo drive.file, o app NÃO consegue ver arquivos que não criou — nem os que outra
// pessoa compartilhou com quem está usando. Escolher o arquivo no Picker é o que concede ao app
// acesso àquele arquivo (e só a ele). É assim que um membro da família entra num arquivo
// compartilhado pelo dono.
import { SyncError } from '../syncEngine.js';
import { loadScript } from './googleAuth.js';

const API_SRC = 'https://apis.google.com/js/api.js';

let pickerReady = null;

function loadPicker() {
  if (pickerReady) return pickerReady;
  pickerReady = loadScript(API_SRC)
    .then(() => new Promise((resolve, reject) => {
      globalThis.gapi.load('picker', { callback: resolve, onerror: () => reject(new SyncError('network', 'Não foi possível carregar o seletor de arquivos do Google.')) });
    }))
    .catch((error) => {
      pickerReady = null;
      throw error;
    });
  return pickerReady;
}

/**
 * Abre o Picker mostrando só arquivos JSON. Resolve com { id, name } ou null (cancelado).
 * @param {{ accessToken: string, apiKey: string, appId: string, locale?: string }} options
 */
export async function pickSyncFile({ accessToken, apiKey, appId, locale = 'pt-BR', title = '' }) {
  await loadPicker();
  const { picker } = globalThis.google;
  return new Promise((resolve) => {
    const view = new picker.DocsView(picker.ViewId.DOCS).setMimeTypes('application/json').setIncludeFolders(false).setOwnedByMe(false);
    const mine = new picker.DocsView(picker.ViewId.DOCS).setMimeTypes('application/json').setIncludeFolders(false).setOwnedByMe(true);
    const builder = new picker.PickerBuilder()
      .setOAuthToken(accessToken)
      .setDeveloperKey(apiKey)
      .setAppId(appId)
      .setLocale(locale)
      .addView(view)
      .addView(mine)
      .setCallback((data) => {
        const action = data[picker.Response.ACTION];
        if (action === picker.Action.PICKED) {
          const doc = data[picker.Response.DOCUMENTS]?.[0];
          resolve(doc ? { id: doc[picker.Document.ID], name: doc[picker.Document.NAME] } : null);
        } else if (action === picker.Action.CANCEL) {
          resolve(null);
        }
      });
    if (title) builder.setTitle(title);
    builder.build().setVisible(true);
  });
}
