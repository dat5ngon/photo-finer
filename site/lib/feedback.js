// Ratings of AI results. Sends only: up or down, AI mode, model version, output scale, GPU or CPU, phone or desktop.
// No photo, file name, size, date or user id. Off unless config.json names an endpoint.
const CONFIG_URL = new URL('../config.json', import.meta.url);

let endpoint = null;

/** Reads config.json; returns true when ratings are enabled. */
export async function initFeedback() {
  try {
    const response = await fetch(CONFIG_URL, { cache: 'no-cache' });
    const config = response.ok ? await response.json() : {};
    endpoint = typeof config.feedbackUrl === 'string' && config.feedbackUrl ? new URL(config.feedbackUrl, CONFIG_URL).href : null;
  } catch {
    endpoint = null;
  }
  return endpoint !== null;
}

/**
 * @param {{ rating: 'up' | 'down', mode: string, modelVersion: string, backend: 'webgpu' | 'wasm', device: 'mobile' | 'desktop', scale: number }} rating
 * @returns {Promise<boolean>} true when the server accepted it
 */
export async function sendRating(rating) {
  if (!endpoint) return false;
  const body = JSON.stringify({
    rating: rating.rating,
    mode: rating.mode,
    modelVersion: rating.modelVersion,
    backend: rating.backend,
    device: rating.device,
    scale: rating.scale,
  });
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      keepalive: true,
    });
    return response.ok;
  } catch {
    return false;
  }
}
