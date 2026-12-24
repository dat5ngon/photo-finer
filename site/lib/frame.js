// Photo frames: extra canvas around the photo, drawn before its only encode, so the photo's pixels stay as they are.

/** Widths as shares of the photo's shorter side. */
const WIDTHS = { thin: 0.025, medium: 0.05, wide: 0.075 };
const KINDS = {
  white: { color: '#ffffff', ink: '#2b2b2b' },
  black: { color: '#000000', ink: '#e8e8e8' },
  instant: { color: '#f8f6f0', ink: '#2b2b2b', side: 0.05, bottom: 0.16 },
  // These are for camera details. text: how drawCaption lays them out, dim is the second line's color.
  'info-white': { color: '#ffffff', ink: '#1c1c1c', side: 0, caption: 0.12, text: { layout: 'split', dim: '#767676', rule: '#cfcfcf' } },
  'info-black': { color: '#111111', ink: '#f2f2f2', side: 0, caption: 0.12, text: { layout: 'split', dim: '#9a9a9a', rule: '#4a4a4a' } },
  museum: { color: '#ffffff', ink: '#1c1c1c', side: 0.05, bottom: 0.18, text: { layout: 'left', dim: '#767676' } },
  film: { color: '#0d0d0d', ink: '#ff9a3c', side: 0.025, caption: 0.12, text: { layout: 'split', dim: '#d97b22', mono: true } },
};
/** Bottom border that has room for text. */
const CAPTION_BOTTOM = 0.16;
/**
 * No frame may grow the area or an edge by more than this. It keeps a 12 MP photo (AI results on phones
 * included) under Safari's canvas limit of 16.7 MP.
 */
export const MAX_AREA_GROWTH = 4 / 3;
export const MAX_EDGE_GROWTH = 1.24;

/** @typedef {{ kind: keyof typeof KINDS, width: 'thin' | 'medium' | 'wide', lines?: import('./caption.js').Line[] }} Frame lines: see captionLines */

/**
 * Where the photo sits inside its frame, in pixels, and the height of the band under it. Without a frame the photo fills it.
 * @param {number} width photo width
 * @param {number} height photo height
 * @param {Frame | null} [frame]
 */
export function placeInFrame(width, height, frame) {
  const kind = frame && KINDS[frame.kind];
  if (!kind) return { width, height, x: 0, y: 0, band: 0, color: null, ink: null, lines: [] };
  const short = Math.min(width, height);
  const side = Math.floor(short * (kind.side ?? WIDTHS[frame.width] ?? WIDTHS.medium));
  const lines = frame.lines ?? [];
  const wanted = Math.floor(short * Math.max(kind.bottom ?? 0, lines.length ? (kind.caption ?? CAPTION_BOTTOM) : 0));
  const allowed = Math.floor((width * height * MAX_AREA_GROWTH) / (width + 2 * side)) - height - side;
  const band = Math.max(side, Math.min(wanted, allowed));
  return { width: width + 2 * side, height: height + side + band, x: side, y: side, band, color: kind.color, ink: kind.ink, lines, ...kind.text };
}

/** Whether the frame comes in several widths. */
export function hasWidths(kind) {
  return Boolean(KINDS[kind]) && KINDS[kind].side === undefined;
}

/** How a frame made for camera details lays them out; undefined for the plain frames. */
export function detailsLayout(kind) {
  return KINDS[kind]?.text?.layout;
}
