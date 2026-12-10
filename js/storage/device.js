// Identificador deste aparelho (navegador). Gerado uma vez e guardado só neste navegador; não
// identifica a pessoa nem o equipamento fora do app. Serve para saber, no arquivo sincronizado,
// qual aparelho gravou por último (diagnóstico de conflitos).
import { createId } from '../utils/ids.js';

const DEVICE_KEY = 'ledger.deviceId';
let cached = null;

export function getDeviceId() {
  if (cached) return cached;
  try {
    cached = globalThis.localStorage?.getItem(DEVICE_KEY) || null;
    if (!cached) {
      cached = createId();
      globalThis.localStorage?.setItem(DEVICE_KEY, cached);
    }
  } catch {
    cached = cached || createId();
  }
  return cached;
}
