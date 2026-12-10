// Chamada à API do Gemini direto do navegador, com a chave da própria pessoa (D32). Não há
// servidor do LEDGER no meio: a requisição vai do navegador ao Google.
const API = 'https://generativelanguage.googleapis.com/v1beta';
// Apelido mantido pelo Google para o modelo Flash mais recente; se ele deixar de existir, o app
// procura na lista de modelos da chave.
export const DEFAULT_MODEL = 'gemini-flash-latest';

export class GeminiError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'GeminiError';
    this.code = code;
  }
}

// Pura: confere o formato básico da chave (sem espaços, tamanho razoável). A validade de verdade
// é testada no Google antes de salvar.
export function normalizeGeminiKey(value) {
  const key = String(value || '').trim();
  return /^[A-Za-z0-9._-]{20,200}$/.test(key) ? key : null;
}

// Pura: resposta de erro do Google → código estável que a tela sabe explicar.
//   invalidKey · quota · unavailable · blocked · notFound · failed
export function geminiErrorCode(status, detail = {}) {
  const reason = JSON.stringify(detail || {});
  if (/API_KEY_INVALID|API key not valid|API_KEY_/i.test(reason)) return 'invalidKey';
  if (status === 400 && /api key/i.test(reason)) return 'invalidKey';
  if (status === 401 || status === 403) return 'invalidKey';
  if (status === 404) return 'notFound';
  if (status === 429) return 'quota';
  if (status >= 500) return 'unavailable';
  return 'failed';
}

// Pura: escolhe na lista de modelos da chave o Flash estável mais novo que gera texto.
export function pickFlashModel(models = []) {
  const candidates = models
    .filter((model) => (model.supportedGenerationMethods || []).includes('generateContent'))
    .map((model) => String(model.name || '').replace(/^models\//, ''))
    .filter((name) => /^gemini-[\d.]+-flash$/.test(name));
  const version = (name) => Number(name.match(/^gemini-([\d.]+)-/)?.[1].split('.').slice(0, 2).join('.') || 0);
  return candidates.sort((a, b) => version(b) - version(a))[0] || null;
}

// Pura: texto da resposta (junta as partes; ignora "pensamentos" do modelo).
export function answerText(data) {
  const candidate = data?.candidates?.[0];
  const text = (candidate?.content?.parts || [])
    .filter((part) => typeof part.text === 'string' && !part.thought)
    .map((part) => part.text)
    .join('')
    .trim();
  if (text) return text;
  if (data?.promptFeedback?.blockReason || candidate?.finishReason === 'SAFETY') throw new GeminiError('blocked');
  throw new GeminiError('empty');
}

export function createGeminiClient({ apiKey, fetchImpl = (...args) => fetch(...args) }) {
  async function call(path, { method = 'GET', body } = {}) {
    let response;
    try {
      response = await fetchImpl(`${API}/${path}`, {
        method,
        headers: { 'x-goog-api-key': apiKey, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new GeminiError('network');
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) throw new GeminiError(geminiErrorCode(response.status, data), data?.error?.message);
    return data;
  }

  let model = DEFAULT_MODEL;

  // contents: [{ role: 'user' | 'model', parts: [{ text }] }]
  function request(systemInstruction, contents, generationConfig) {
    return call(`models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      body: {
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents,
        generationConfig: { temperature: 0.4, maxOutputTokens: 2048, ...generationConfig },
      },
    });
  }

  // Se o apelido do modelo deixar de existir, troca pelo Flash estável mais novo e tenta de novo.
  async function generate(systemInstruction, contents, generationConfig = {}) {
    try {
      return await request(systemInstruction, contents, generationConfig);
    } catch (error) {
      if (error.code !== 'notFound') throw error;
      const list = await call('models?pageSize=100');
      const fallback = pickFlashModel(list.models);
      if (!fallback) throw error;
      model = fallback;
      return request(systemInstruction, contents, generationConfig);
    }
  }

  return {
    // Confere a chave (lista os modelos). Lança GeminiError se não servir.
    async validate() {
      await call('models?pageSize=100');
      return true;
    },

    async analyze({ systemInstruction, text }) {
      return answerText(await generate(systemInstruction, [{ role: 'user', parts: [{ text }] }]));
    },

    // Conversa com resposta em JSON (responseSchema). Devolve o objeto já lido.
    async chat({ systemInstruction, contents, schema }) {
      const data = await generate(systemInstruction, contents, { responseMimeType: 'application/json', responseSchema: schema });
      try {
        return JSON.parse(answerText(data));
      } catch (error) {
        if (error instanceof GeminiError) throw error;
        throw new GeminiError('empty');
      }
    },
  };
}
