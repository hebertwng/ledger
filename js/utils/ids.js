export function createId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback apenas para ambientes sem Web Crypto (não esperado em navegadores/Node atuais).
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const random = (Math.random() * 16) | 0;
    const value = char === 'x' ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

// Hash de 32 bits (FNV-1a) com uma semente — base do id determinístico.
function fnv1a(text, seed) {
  let hash = (0x811c9dc5 ^ seed) >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Id determinístico no formato UUID (versão 8, "definido pela aplicação"): as mesmas partes
 * sempre geram o mesmo id, em qualquer aparelho.
 *
 * Usado nos registros que o app cria sozinho (ex.: a parcela 3 de uma série, a fatura de
 * novembro de um cartão). Sem isso, dois aparelhos que geram a mesma parcela antes de
 * sincronizar criariam dois registros com ids diferentes — e a mescla manteria os dois.
 *
 *   deterministicId('occurrence', seriesId, 3)
 */
export function deterministicId(...parts) {
  const text = parts.map((part) => String(part)).join('␟');
  const hex = [0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f]
    .map((seed) => fnv1a(text, seed).toString(16).padStart(8, '0'))
    .join('');
  // Marca a versão 8 e a variante RFC 4122 para o id continuar sendo um UUID válido.
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
