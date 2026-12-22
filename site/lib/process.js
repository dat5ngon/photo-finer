import { Renderer } from '../gl/renderer.js';
import { crc32 } from './crc32.js';

// iOS Safari refuses canvases above about 16.7 MP; used only as a retry when a full-size render fails.
const SAFE_CANVAS_AREA = 16_777_216;

export function fitWithin(width, height, maxWidth, maxHeight) {
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Decodes, adjusts and encodes one photo at full size. Works in a worker (OffscreenCanvas) and on the main thread.
 * @param {File} file
 * @param {object} params slider values, see DEFAULT_PARAMS
 * @param {{ type: string, quality: number, output?: 'blob' | 'bitmap', maxPixels?: number }} options
 *   'bitmap' skips encoding, for AI Enhance; maxPixels reduces larger photos before adjusting them
 * @param {() => HTMLCanvasElement | OffscreenCanvas} makeCanvas
 * @returns {Promise<{ blob?: Blob, crc?: number, bitmap?: ImageBitmap, width: number, height: number, resized: boolean }>}
 */
export async function processImage(file, params, options, makeCanvas) {
  const result =
    (await attempt(file, params, options, makeCanvas, options.maxPixels ?? Infinity)) ??
    (await attempt(file, params, options, makeCanvas, SAFE_CANVAS_AREA));
  if (!result) throw new Error('not enough graphics memory for this photo');
  if (!result.blob) return result;
  const crc = crc32(new Uint8Array(await result.blob.arrayBuffer()));
  return { ...result, crc };
}

/** Returns null when the GPU or canvas cannot hold this size, so the caller can retry smaller. */
async function attempt(file, params, options, makeCanvas, maxArea) {
  const canvas = makeCanvas();
  const renderer = new Renderer(canvas, { preserveDrawingBuffer: true });
  let bitmap;
  try {
    bitmap = await decode(file, renderer.maxTextureSize, maxArea);
    try {
      const { gl } = renderer;
      renderer.setImage(bitmap.image);
      renderer.render(params);
      if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) return null;
      const { width, height } = bitmap.image;
      if (options.output === 'bitmap') {
        const image = 'transferToImageBitmap' in canvas ? canvas.transferToImageBitmap() : await createImageBitmap(canvas);
        return { bitmap: image, width, height, resized: bitmap.resized };
      }
      const blob = await encode(canvas, options.type, options.quality);
      return blob ? { blob, width, height, resized: bitmap.resized } : null;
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

/** Decodes a photo at full size, or reduced to fit the limits. The caller closes the image. */
export async function decode(file, maxEdge, maxArea) {
  let full;
  try {
    // Browsers apply the EXIF orientation by default.
    full = await createImageBitmap(file);
  } catch (e) {
    throw new Error(`cannot decode this file (${e instanceof Error ? e.message : String(e)})`);
  }
  let { width, height } = fitWithin(full.width, full.height, maxEdge, maxEdge);
  if (width * height > maxArea) {
    const k = Math.sqrt(maxArea / (width * height));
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

function encode(canvas, type, quality) {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type, quality });
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}
