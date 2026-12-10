// Guia Política de Privacidade (#/privacy). O texto mora num lugar só: privacidade.html, a página
// avulsa que o Google exige num endereço fixo. Aqui ela é lida e mostrada dentro do app, como as
// outras guias (sem recarregar a página nem perder o menu).
import { t } from '../../core/i18n.js';
import { hydrateIcons } from '../../utils/icons.js';

let cached = null;

async function loadPolicy() {
  if (cached) return cached;
  const response = await fetch('privacidade.html', { cache: 'no-cache' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const page = new DOMParser().parseFromString(await response.text(), 'text/html');
  const view = page.querySelector('main .view');
  if (!view) throw new Error('privacidade.html sem conteúdo');
  // Dentro do app o menu já leva de volta: o botão "Voltar ao LEDGER" só serve na página avulsa.
  view.querySelector('.policy__back')?.remove();
  // Só conteúdo estático do próprio site; scripts nunca são copiados.
  view.querySelectorAll('script').forEach((script) => script.remove());
  cached = view;
  return cached;
}

export async function render(container) {
  try {
    const view = await loadPolicy();
    container.replaceChildren(document.importNode(view, true));
    hydrateIcons(container);
  } catch {
    container.innerHTML = `
      <section class="view">
        <div class="view__header"><h1>${t('privacy.title')}</h1></div>
        <p class="form-hint"><a href="privacidade.html">${t('privacy.openPage')}</a></p>
      </section>
    `;
  }
}
