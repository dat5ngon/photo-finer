// Auto: picks slider values from simple measurements of one photo. No AI model involved.
const TONE_EDGE = 256;
const CROP = 192;
/** Centers of the full-size crops used to measure noise and sharpness, 0..1. */
const CROP_CENTERS = [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]];
const BLOCK = 8;
/** Edges below this brightness step are too weak to judge sharpness from. */
const EDGE_STEP = 0.12;

/** @typedef {{ data: Uint8ClampedArray, width: number, height: number }} Pixels */

/**
 * Slider values for one full-size photo.
 * @param {ImageBitmap} image
 * @param {() => HTMLCanvasElement | OffscreenCanvas} makeCanvas
 */
export function autoParams(image, makeCanvas) {
  const canvas = makeCanvas();
  const read = (sx, sy, sw, sh, width, height) => {
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, sx, sy, sw, sh, 0, 0, width, height);
    return ctx.getImageData(0, 0, width, height);
  };
  const scale = Math.min(1, TONE_EDGE / Math.max(image.width, image.height));
  const small = read(0, 0, image.width, image.height, Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  const w = Math.min(CROP, image.width);
  const h = Math.min(CROP, image.height);
  const crops = CROP_CENTERS.map(([cx, cy]) => read(Math.round((image.width - w) * cx), Math.round((image.height - h) * cy), w, h, w, h));
  canvas.width = 1;
  canvas.height = 1;
  return suggest({ ...measureTone(small), ...measureDetail(crops) });
}

/** The AI modes clean up and sharpen by themselves, so with AI on Auto sets only light and color. */
export function withoutDetail(params) {
  return { ...params, sharpen: 0, denoise: 0 };
}

/** Brightness percentiles and mean color strength, all 0..1. @param {Pixels} pixels */
export function measureTone({ data }) {
  const histogram = new Uint32Array(256);
  let chroma = 0;
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    histogram[Math.round(luma(r, g, b))]++;
    chroma += Math.max(r, g, b) - Math.min(r, g, b);
    count++;
  }
  if (!count) return { low: 0, middle: 0.5, high: 1, chroma: 0 };
  const percentile = (p) => {
    let left = p * count;
    let level = 0;
    while (level < 255 && (left -= histogram[level]) > 0) level++;
    return level / 255;
  };
  return { low: percentile(0.01), middle: percentile(0.5), high: percentile(0.98), chroma: chroma / count / 255 };
}

/**
 * Noise (standard deviation, 0..1) from the calmest blocks, and edge sharpness (0..1, 1 for a one-pixel edge).
 * Sharpness is null when there is no clear edge. @param {Pixels[]} crops at full size
 */
export function measureDetail(crops) {
  const blocks = [];
  const edges = [];
  for (const { data, width, height } of crops) {
    const light = new Float32Array(width * height);
    for (let i = 0; i < light.length; i++) light[i] = luma(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) / 255;
    const at = (x, y) => light[y * width + x];

    for (let by = 1; by + BLOCK < height; by += BLOCK) {
      for (let bx = 1; bx + BLOCK < width; bx += BLOCK) {
        let sum = 0;
        let mean = 0;
        for (let y = by; y < by + BLOCK; y++) {
          for (let x = bx; x < bx + BLOCK; x++) {
            // Removes flat areas and slopes, leaving noise and fine texture; 36 is its gain on pure noise.
            const d =
              at(x - 1, y - 1) + at(x + 1, y - 1) + at(x - 1, y + 1) + at(x + 1, y + 1) -
              2 * (at(x, y - 1) + at(x - 1, y) + at(x + 1, y) + at(x, y + 1)) +
              4 * at(x, y);
            sum += d * d;
            mean += at(x, y);
          }
        }
        mean /= BLOCK * BLOCK;
        // Pure black and white hide noise.
        if (mean > 0.06 && mean < 0.94) blocks.push(Math.sqrt(sum / (BLOCK * BLOCK) / 36));
      }
    }

    for (let y = 0; y < height; y += 2) {
      for (let x = 3; x + 4 < width; x++) {
        const wide = Math.abs(at(x + 3, y) - at(x - 2, y));
        if (wide > EDGE_STEP) edges.push(Math.min(1, Math.abs(at(x + 1, y) - at(x, y)) / wide));
      }
    }
  }
  return {
    noise: blocks.length ? quantile(blocks, 0.1) : 0,
    sharpness: edges.length > 200 ? quantile(edges, 0.9) : null,
  };
}

/** Turns measurements into gentle slider values, on the sliders' own steps. */
export function suggest({ low, middle, high, chroma, noise, sharpness }) {
  // Exposure: part of the way to a normal middle brightness, as far as the highlights allow.
  let exposure = 0;
  if (middle < 0.4) {
    const wanted = 0.7 * Math.log2(toLinear(0.42) / toLinear(Math.max(middle, 0.05)));
    const room = Math.log2(toLinear(0.97) / toLinear(Math.max(high, 0.05)));
    exposure = clamp(Math.min(wanted, room), 0, 1.3);
  } else if (middle > 0.7) {
    exposure = -clamp((middle - 0.7) * 1.5, 0, 0.3);
  }
  exposure = toStep(exposure, 20);

  // Contrast: stretch the used range toward black and white. The slider pivots on middle gray.
  const lift = (v) => toSrgb(Math.min(1, toLinear(v) * 2 ** exposure));
  const below = Math.max(0.5 - lift(low), 0.01);
  const above = Math.max(lift(high) - 0.5, 0.01);
  const contrast = toStep(clamp(0.7 * (Math.min(0.48 / below, 0.48 / above) - 1), 0, 0.5), 100);

  // Saturation: only for dull color, never for black and white photos.
  const color = chroma * (1 + contrast);
  const saturation = chroma < 0.02 ? 0 : toStep(clamp((0.2 - color) * 1.5, 0, 0.25), 100);

  // Tuned on eight Kodak photos with added noise and blur, on the careful side of the best values.
  const denoise = toStep(clamp((noise - 0.011) * 28, 0, 0.9), 100);
  // Sharpening brings noise back, so noisy photos get none.
  const sharpen = sharpness === null || denoise > 0.05 ? 0 : toStep(clamp((0.55 - sharpness) * 4, 0, 0.8), 100);
  return { exposure, contrast, saturation, sharpen, denoise };
}

function luma(r, g, b) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function toLinear(v) {
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function toSrgb(v) {
  return v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

function toStep(v, perUnit) {
  return Math.round(v * perUnit) / perUnit || 0; // never -0
}

function quantile(values, q) {
  values.sort((a, b) => a - b);
  return values[Math.floor(q * (values.length - 1))];
}
