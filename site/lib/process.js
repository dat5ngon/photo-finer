import { Renderer } from '../gl/renderer.js';
import { autoParams, withoutDetail } from './auto.js';
import { crc32 } from './crc32.js';
import { planEdit } from './crop.js';
import { encodeCanvas } from './encode.js';
import { MAX_AREA_GROWTH, MAX_EDGE_GROWTH } from './frame.js';

// iOS Safari refuses canvases above about 16.7 MP; used only as a retry when a full-size render fails.
const SAFE_CANVAS_AREA = 16_777_216;

// iOS resets graphics when memory runs short; they come back a moment later.
const RESET_WAITS_MS = [300, 1000];

export function fitWithin(width, height, maxWidth, maxHeight) {
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Decodes, adjusts and encodes one photo at full size. Works in a worker (OffscreenCanvas) and on the main thread.
 * @param {File} file
 * @param {object} params slider values, see DEFAULT_PARAMS, or { auto: 'all' | 'tone' } to measure the photo and pick them;
 *   'tone' leaves Sharpen and Denoise at 0
 * @param {{ type: string, quality: number, output?: 'blob' | 'bitmap', maxPixels?: number, frame?: import('./frame.js').Frame | null, edit?: import('./crop.js').Edit | null }} options
 *   'bitmap' skips the frame and encoding, for AI Enhance; maxPixels reduces larger photos before adjusting them, counted after the crop
 * @param {() => HTMLCanvasElement | OffscreenCanvas} makeCanvas
 * @returns {Promise<{ blob?: Blob, crc?: number, bitmap?: ImageBitmap, width: number, height: number, resized: boolean }>}
 */
export async function processImage(file, params, options, makeCanvas) {
  const result =
    (await attempt(file, params, options, makeCanvas, options.maxPixels ?? Infinity)) ??
    (await attempt(file, params, options, makeCanvas, SAFE_CANVAS_AREA / (frameOf(options) ? MAX_AREA_GROWTH : 1)));
  if (!result) throw new Error('not enough graphics memory for this photo');
  if (!result.blob) return result;
  const crc = crc32(new Uint8Array(await result.blob.arrayBuffer()));
  return { ...result, crc };
}

function frameOf({ output, frame }) {
  return output === 'bitmap' ? null : (frame ?? null);
}

/** Starts again on a new canvas when the graphics were reset before drawing began. */
async function startRenderer(makeCanvas) {
  for (let i = 0; ; i++) {
    const canvas = makeCanvas();
    let problem;
    try {
      const renderer = new Renderer(canvas, { preserveDrawingBuffer: true });
      if (!renderer.gl.isContextLost()) return { canvas, renderer };
    } catch (e) {
      problem = e;
    }
    if (problem && !canvas.getContext('webgl2')?.isContextLost()) throw problem;
    if (i === RESET_WAITS_MS.length) throw new Error('graphics memory ran out. Close other tabs or apps, then try again');
    await new Promise((resolve) => setTimeout(resolve, RESET_WAITS_MS[i]));
  }
}

/** Returns null when the GPU or canvas cannot hold this size, so the caller can retry smaller. */
async function attempt(file, params, options, makeCanvas, maxArea) {
  const { canvas, renderer } = await startRenderer(makeCanvas);
  const frame = frameOf(options);
  let values = params;
  // Measured before any reduction, so the values match the ones shown for this photo.
  const measure = (full) => {
    const auto = autoParams(full, makeCanvas);
    values = params.auto === 'tone' ? withoutDetail(auto) : auto;
  };
  let bitmap;
  try {
    const maxEdge = Math.floor(renderer.maxTextureSize / (frame ? MAX_EDGE_GROWTH : 1));
    bitmap = await decode(file, maxEdge, maxArea, params.auto ? measure : undefined, options.edit);
    try {
      const { gl } = renderer;
      const { width, height } = planEdit(bitmap.image.width, bitmap.image.height, options.edit);
      renderer.setEdit(options.edit ?? null);
      renderer.setFrame(frame);
      renderer.setImage(bitmap.image, { closeSource: true });
      renderer.render(values);
      renderer.dropImage(); // encoding is the memory peak
      // Browsers may silently give a smaller buffer than asked for.
      if (gl.drawingBufferWidth !== canvas.width || gl.drawingBufferHeight !== canvas.height) return null;
      if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) return null;
      if (options.output === 'bitmap') {
        const image = 'transferToImageBitmap' in canvas ? canvas.transferToImageBitmap() : await createImageBitmap(canvas);
        return { bitmap: image, width, height, resized: bitmap.resized };
      }
      const blob = await encodeCanvas(canvas, options.type, options.quality);
      return gl.isContextLost() ? null : { blob, width, height, resized: bitmap.resized };
    } catch {
      return null;
    }
  } finally {
    renderer.dispose();
    bitmap?.image.close();
    canvas.width = 1;
    canvas.height = 1;
  }
}

/**
 * Decodes a photo at full size, or reduced to fit the limits. The caller closes the image.
 * @param {number} maxArea of the picture after the edit
 * @param {(full: ImageBitmap) => void} [inspect] sees the photo before it is reduced
 * @param {import('./crop.js').Edit | null} [edit]
 */
export async function decode(file, maxEdge, maxArea, inspect, edit) {
  let full;
  try {
    // Browsers apply the EXIF orientation by default.
    full = await createImageBitmap(file);
  } catch (e) {
    throw decodeError(file, e);
  }
  try {
    inspect?.(full);
  } catch (e) {
    full.close();
    throw e;
  }
  let { width, height } = fitWithin(full.width, full.height, maxEdge, maxEdge);
  const { width: w, height: h } = planEdit(width, height, edit);
  if (w * h > maxArea) {
    const k = Math.sqrt(maxArea / (w * h));
    width = Math.floor(width * k);
    height = Math.floor(height * k);
  }
  if (width === full.width && height === full.height) return { image: full, resized: false };
  try {
    const image = await createImageBitmap(full, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
    return { image, resized: true };
  } finally {
    full.close();
  }
}

/** Why a photo did not open, in words that help. */
export function decodeError(file, e) {
  if (isHeic(file)) return new Error('this browser cannot open HEIC photos. Use Safari, or save the photo as JPEG first');
  return new Error(`cannot decode this file (${e instanceof Error ? e.message : String(e)})`);
}

/** By name too: Windows does not know the type. */
export function isHeic(file) {
  return /^image\/hei[cf]/.test(file.type) || /\.hei[cf]$/i.test(file.name);
}
