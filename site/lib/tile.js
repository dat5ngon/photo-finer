// Pixel math for AI tiles. Images are planar RGB Float32Arrays of a square tile, values 0..1.
const MAX_EDGE = 16384;
/** Pixels around each tile that the model sees but that are cut from its output. */
export const TILE_PAD = 16;
/** Section heights are multiples of this, so every engine's tile size (128 or 256) fits the same plan. */
export const SECTION_ROW = 256;
const SECTION_TILES = 24;
const SECTION_BYTES = 8e6;

/** Largest input size whose output (scale times larger) stays within maxOutputPixels and the canvas edge limit. */
export function inputSize(width, height, scale, maxOutputPixels) {
  const maxEdge = MAX_EDGE / scale;
  const k = Math.min(1, maxEdge / width, maxEdge / height, Math.sqrt(maxOutputPixels / (width * height * scale * scale)));
  return { width: Math.max(1, Math.floor(width * k)), height: Math.max(1, Math.floor(height * k)), resized: k < 1 };
}

/** Reflects an index that falls outside 0..length-1 back inside, without repeating the edge pixel. */
export function mirror(index, length) {
  const i = index < 0 ? -index : index >= length ? 2 * (length - 1) - index : index;
  return Math.min(length - 1, Math.max(0, i));
}

/**
 * Splits an image into full-width sections of whole rows of SECTION_ROW: at most about 1.5 MP, and about 8 MB of output.
 * @returns {{ y: number, height: number }[]} in input pixels
 */
export function planSections(width, height, scale) {
  const tile = SECTION_ROW;
  const rowBytes = width * scale * tile * scale * 4;
  const rows = Math.max(1, Math.floor(Math.min(SECTION_TILES / Math.ceil(width / tile), SECTION_BYTES / rowBytes)));
  const sections = [];
  for (let y = 0; y < height; y += rows * tile) sections.push({ y, height: Math.min(rows * tile, height - y) });
  return sections;
}

export function tileCount(width, height, tile) {
  return Math.ceil(width / tile) * Math.ceil(height / tile);
}

function lanczosWeights(factor) {
  const taps = 6 * factor;
  const weights = new Float32Array(taps);
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = (i + 0.5) / factor - 3;
    const px = Math.PI * x;
    weights[i] = (3 * Math.sin(px) * Math.sin(px / 3)) / (px * px);
    sum += weights[i];
  }
  return weights.map((w) => w / sum);
}

/** Shrinks a size x size tile by a whole factor with a Lanczos-3 filter. */
export function downscale(data, size, factor) {
  if (factor === 1) return data;
  const weights = lanczosWeights(factor);
  const taps = weights.length;
  const first = (factor - taps) / 2;
  const n = size / factor;
  const half = new Float32Array(n * size);
  const out = new Float32Array(3 * n * n);
  const last = size - 1;

  for (let c = 0; c < 3; c++) {
    const plane = c * size * size;
    for (let y = 0; y < size; y++) {
      const row = plane + y * size;
      for (let x = 0; x < n; x++) {
        const start = x * factor + first;
        let sum = 0;
        for (let t = 0; t < taps; t++) {
          const v = data[row + Math.min(last, Math.max(0, start + t))];
          sum += weights[t] * (v < 0 ? 0 : v > 1 ? 1 : v);
        }
        half[y * n + x] = sum;
      }
    }
    for (let y = 0; y < n; y++) {
      const start = y * factor + first;
      for (let x = 0; x < n; x++) {
        let sum = 0;
        for (let t = 0; t < taps; t++) sum += weights[t] * half[Math.min(last, Math.max(0, start + t)) * n + x];
        out[c * n * n + y * n + x] = sum;
      }
    }
  }
  return out;
}

/** Unsharp mask with a 3x3 Gaussian. The outermost pixel is left as is: it is always tile padding. */
export function sharpen(data, size, amount) {
  if (!amount) return data;
  const out = Float32Array.from(data);
  for (let c = 0; c < 3; c++) {
    const plane = c * size * size;
    for (let y = 1; y < size - 1; y++) {
      for (let x = 1; x < size - 1; x++) {
        const i = plane + y * size + x;
        const blur =
          (data[i - size - 1] + data[i - size + 1] + data[i + size - 1] + data[i + size + 1]) * 0.0625 +
          (data[i - size] + data[i - 1] + data[i + 1] + data[i + size]) * 0.125 +
          data[i] * 0.25;
        out[i] = data[i] + amount * (data[i] - blur);
      }
    }
  }
  return out;
}
