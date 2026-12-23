// Photo frames: extra canvas around the photo, drawn before its only encode, so the photo's pixels stay as they are.

/** Widths as shares of the photo's shorter side. */
const WIDTHS = { thin: 0.025, medium: 0.05, wide: 0.075 };
const KINDS = {
  white: { color: '#ffffff' },
  black: { color: '#000000' },
  instant: { color: '#f8f6f0', side: 0.05, bottom: 0.16 },
};
/**
 * No frame may grow the area or an edge by more than this. It keeps a 12 MP photo (AI results on phones
 * included) under Safari's canvas limit of 16.7 MP.
 */
export const MAX_AREA_GROWTH = 4 / 3;
export const MAX_EDGE_GROWTH = 1.21;

/** @typedef {{ kind: 'white' | 'black' | 'instant', width: 'thin' | 'medium' | 'wide' }} Frame */

/**
 * Where the photo sits inside its frame, in pixels. Without a frame the photo fills it.
 * @param {number} width photo width
 * @param {number} height photo height
 * @param {Frame | null} [frame]
 */
export function placeInFrame(width, height, frame) {
  const kind = frame && KINDS[frame.kind];
  if (!kind) return { width, height, x: 0, y: 0, color: null };
  const short = Math.min(width, height);
  const side = Math.floor(short * (kind.side ?? WIDTHS[frame.width] ?? WIDTHS.medium));
  const bottom = kind.bottom ? Math.floor(short * kind.bottom) : side;
  return { width: width + 2 * side, height: height + side + bottom, x: side, y: side, color: kind.color };
}

/** Whether the frame comes in several widths. */
export function hasWidths(kind) {
  return Boolean(KINDS[kind]) && !KINDS[kind].side;
}
