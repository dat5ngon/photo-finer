// Crop, turn and straighten: the math only. Drawing is in gl/renderer.js, the handles in lib/crop-box.js.

export const MAX_ANGLE = 15;
/** The smallest crop, as a share of each side. */
const MIN_SHARE = 0.05;

/**
 * What a photo's crop looks like. Shares are of the photo after turning and straightening.
 * @typedef {{ x: number, y: number, w: number, h: number }} Crop shares, 0..1
 * @typedef {{ turn: 0 | 1 | 2 | 3, angle: number, crop: Crop | null, shape: string, wide: boolean }} Edit
 *   turn: quarter turns clockwise; angle: degrees clockwise; wide: which way round the shape is
 */

/** @type {Readonly<Edit>} */
export const NO_EDIT = Object.freeze({ turn: 0, angle: 0, crop: null, shape: 'free', wide: true });
const FULL = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });

/** Long side to short side; null follows the photo. */
export const SHAPES = { free: 0, original: null, '1:1': 1, '4:5': 5 / 4, '3:2': 3 / 2, '4:3': 4 / 3, '16:9': 16 / 9 };

/** Whether an edit leaves the picture as it is. */
export function isPlain(edit) {
  return !edit || (edit.turn === 0 && edit.angle === 0 && !edit.crop);
}

function turnedSize(width, height, turn) {
  return turn % 2 ? { width: height, height: width } : { width, height };
}

/**
 * The size of the result, and where each of its points comes from. No photo pixel is lost or repeated by a crop or a
 * quarter turn. Straightening zooms in just enough to leave no empty corner, without adding pixels.
 * @param {Edit | null} [edit]
 * @returns {{ width: number, height: number, map: number[] }} map: a 3x3 matrix, column by column, from result to photo, both 0..1 from the top left
 */
export function planEdit(width, height, edit) {
  const { turn, angle, crop } = edit ?? NO_EDIT;
  const size = turnedSize(width, height, turn);
  const area = crop ?? FULL;
  const radians = (angle * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const zoom = cos + Math.abs(sin) * Math.max(size.width / size.height, size.height / size.width);

  let left = area.x * size.width;
  let top = area.y * size.height;
  let w = area.w * size.width;
  let h = area.h * size.height;
  if (angle === 0) {
    // Whole pixels, so every pixel is copied and none is blended.
    const right = Math.round(left + w);
    const bottom = Math.round(top + h);
    left = Math.min(size.width - 1, Math.round(left));
    top = Math.min(size.height - 1, Math.round(top));
    w = Math.max(1, right - left);
    h = Math.max(1, bottom - top);
  }

  const source = (u, v) => {
    const x = left + u * w - size.width / 2;
    const y = top + v * h - size.height / 2;
    const tx = ((x * cos + y * sin) / zoom) / size.width + 0.5;
    const ty = ((y * cos - x * sin) / zoom) / size.height + 0.5;
    return [[tx, ty], [ty, 1 - tx], [1 - tx, 1 - ty], [1 - ty, tx]][turn];
  };
  const [ox, oy] = source(0, 0);
  const [ux, uy] = source(1, 0);
  const [vx, vy] = source(0, 1);
  return {
    width: Math.max(1, Math.round(w / zoom)),
    height: Math.max(1, Math.round(h / zoom)),
    map: [ux - ox, uy - oy, 0, vx - ox, vy - oy, 0, ox, oy, 1],
  };
}

/** Turns the photo and what is cropped out of it. @param {1 | -1} direction clockwise or back @returns {Edit} */
export function turnEdit(edit, direction) {
  const { crop } = edit;
  const turned = crop && (direction > 0 ? { x: 1 - crop.y - crop.h, y: crop.x, w: crop.h, h: crop.w } : { x: crop.y, y: 1 - crop.x - crop.w, w: crop.h, h: crop.w });
  return { ...edit, turn: (edit.turn + direction + 4) % 4, crop: turned, wide: !edit.wide };
}

/**
 * Width to height that the crop must keep, in shares; 0 when free.
 * @param {number} width of the photo before turning
 */
export function shapeRatio({ shape, wide, turn }, width, height) {
  const size = turnedSize(width, height, turn);
  const long = SHAPES[shape] ?? Math.max(width, height) / Math.min(width, height);
  if (!long) return 0;
  return ((wide ? long : 1 / long) * size.height) / size.width;
}

/** The largest crop with this ratio, as near as possible to the middle of the old one. @returns {Crop} */
export function fitShape(ratio, crop) {
  const { x, y, w, h } = crop ?? FULL;
  const width = Math.min(1, ratio);
  const height = Math.min(1, 1 / ratio);
  return { x: clamp(x + w / 2 - width / 2, 0, 1 - width), y: clamp(y + h / 2 - height / 2, 0, 1 - height), w: width, h: height };
}

/** @param {Crop} crop @param {number} dx share of the width @param {number} dy share of the height @returns {Crop} */
export function moveCrop(crop, dx, dy) {
  return { ...crop, x: clamp(crop.x + dx, 0, 1 - crop.w), y: clamp(crop.y + dy, 0, 1 - crop.h) };
}

/**
 * Drags an edge or a corner; the opposite one stays.
 * @param {Crop} crop where it was when the drag began
 * @param {string} handle 'n', 's', 'w', 'e' or two of them, such as 'nw'
 * @param {number} ratio see shapeRatio
 * @returns {Crop}
 */
export function resizeCrop(crop, handle, dx, dy, ratio) {
  const west = handle.includes('w');
  const north = handle.includes('n');
  const across = west || handle.includes('e');
  const down = north || handle.includes('s');
  // Room from the side that stays; an edge with a fixed ratio grows both ways across it.
  const middleX = crop.x + crop.w / 2;
  const middleY = crop.y + crop.h / 2;
  const roomX = across ? (west ? crop.x + crop.w : 1 - crop.x) : 2 * Math.min(middleX, 1 - middleX);
  const roomY = down ? (north ? crop.y + crop.h : 1 - crop.y) : 2 * Math.min(middleY, 1 - middleY);
  let w = across ? clamp(crop.w + (west ? -dx : dx), MIN_SHARE, roomX) : crop.w;
  let h = down ? clamp(crop.h + (north ? -dy : dy), MIN_SHARE, roomY) : crop.h;
  if (ratio) {
    if (across && down) w = Math.max(w, h * ratio);
    else if (down) w = h * ratio;
    w = clamp(w, MIN_SHARE * Math.max(1, ratio), Math.min(roomX, roomY * ratio));
    h = w / ratio;
  }
  return {
    x: across ? (west ? crop.x + crop.w - w : crop.x) : middleX - w / 2,
    y: down ? (north ? crop.y + crop.h - h : crop.y) : middleY - h / 2,
    w,
    h,
  };
}

/** Null for a crop that keeps everything. */
export function tidyCrop(crop) {
  const all = crop && crop.x < 0.001 && crop.y < 0.001 && crop.w > 0.998 && crop.h > 0.998;
  return all ? null : crop;
}

function clamp(v, min, max) {
  return Math.min(Math.max(max, min), Math.max(min, v));
}
