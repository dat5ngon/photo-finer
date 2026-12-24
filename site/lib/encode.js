const HEAD_BYTES = 256 * 1024;

/**
 * Encodes a canvas and checks the result: when iOS runs short of memory it can return a picture of 1 x 1 pixel without an error.
 * @param {HTMLCanvasElement | OffscreenCanvas} canvas
 */
export async function encodeCanvas(canvas, type, quality) {
  const { width, height } = canvas;
  const blob = 'convertToBlob' in canvas
    ? await canvas.convertToBlob({ type, quality })
    : await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  const size = blob && imageSize(await blob.slice(0, HEAD_BYTES).arrayBuffer());
  if (size?.width !== width || size.height !== height) throw new Error('memory ran out while saving this photo. Close other tabs or apps, then try again');
  return blob;
}

/** @param {ArrayBuffer} buffer the start of a JPEG, PNG or WebP file @returns {{ width: number, height: number } | null} */
export function imageSize(buffer) {
  const view = new DataView(buffer);
  if (view.byteLength < 30) return null;
  if (view.getUint32(0) === 0x89504e47) return { width: view.getUint32(16), height: view.getUint32(20) };
  if (view.getUint32(0) === 0x52494646) return webpSize(view);
  if (view.getUint16(0) !== 0xffd8) return null;
  let at = 2;
  while (at + 9 < view.byteLength && view.getUint8(at) === 0xff) {
    const marker = view.getUint8(at + 1);
    // Frame headers are C0 to CF, without C4, C8 and CC.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
    at += 2 + view.getUint16(at + 2);
  }
  return null;
}

function webpSize(view) {
  const kind = view.getUint32(12);
  const uint24 = (at) => view.getUint16(at, true) | (view.getUint8(at + 2) << 16);
  if (kind === 0x56503858) return { width: uint24(24) + 1, height: uint24(27) + 1 }; // VP8X
  if (kind === 0x56503820) return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff }; // VP8
  if (kind !== 0x5650384c) return null; // VP8L
  const bits = view.getUint32(21, true);
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
}
