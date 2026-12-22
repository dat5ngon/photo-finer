import { processImage } from '../lib/process.js';

function hasWebGL2() {
  try {
    const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return Boolean(gl);
  } catch {
    return false;
  }
}

self.postMessage({ type: 'ready', webgl: typeof OffscreenCanvas !== 'undefined' && hasWebGL2() });

self.onmessage = async ({ data }) => {
  const { file, params, options } = data;
  try {
    const result = await processImage(file, params, options, () => new OffscreenCanvas(1, 1));
    self.postMessage({ ok: true, ...result }, result.bitmap ? [result.bitmap] : []);
  } catch (e) {
    self.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
