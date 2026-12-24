// Photo frames: extra canvas around the photo, drawn before its only encode, so the photo's pixels stay as they are.

/** What the thickness was called before it became a number; still found in stored settings. */
const OLD_WIDTHS = { thin: 2.5, medium: 5, wide: 7.5 };
/** side: thickness to start with, in percent of the photo's shorter side. below: what the bottom has on top of it. */
const KINDS = {
  white: { color: '#ffffff', ink: '#2b2b2b', side: 5 },
  black: { color: '#000000', ink: '#e8e8e8', side: 5 },
  instant: { color: '#f8f6f0', ink: '#2b2b2b', side: 5, below: 11 },
  // These are for camera details. text: how drawCaption lays them out, dim is the second line's color.
  'info-white': { color: '#ffffff', ink: '#1c1c1c', side: 0, caption: 0.12, text: { layout: 'split', dim: '#767676', rule: '#cfcfcf' } },
  'info-black': { color: '#111111', ink: '#f2f2f2', side: 0, caption: 0.12, text: { layout: 'split', dim: '#9a9a9a', rule: '#4a4a4a' } },
  museum: { color: '#ffffff', ink: '#1c1c1c', side: 5, below: 13, text: { layout: 'left', dim: '#767676' } },
  film: { color: '#0d0d0d', ink: '#ff9a3c', side: 2.5, caption: 0.12, text: { layout: 'split', dim: '#d97b22', mono: true } },
};
/** Bottom border that has room for text. */
const CAPTION_BOTTOM = 0.16;
/**
 * Frames up to the thickness they start with may not grow the area by more than this. It keeps a 12 MP photo
 * (AI results on phones included) under Safari's canvas limit of 16.7 MP. For thicker ones see frameGrowth.
 */
const MAX_AREA_GROWTH = 4 / 3;

/** @typedef {{ kind: keyof typeof KINDS, width?: number, lines?: import('./caption.js').Line[] }} Frame width: thickness in percent of the photo's shorter side; lines: see captionLines */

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
  const percent = frameWidth(frame.kind, frame.width);
  const side = Math.floor((short * percent) / 100);
  const lines = frame.lines ?? [];
  const bottom = kind.below ? (percent + kind.below) / 100 : 0;
  const wanted = Math.floor(short * Math.max(bottom, lines.length ? (kind.caption ?? CAPTION_BOTTOM) : 0));
  const allowed = percent > kind.side ? Infinity : Math.floor((width * height * MAX_AREA_GROWTH) / (width + 2 * side)) - height - side;
  const band = Math.max(side, Math.min(wanted, allowed));
  return { width: width + 2 * side, height: height + side + band, x: side, y: side, band, color: kind.color, ink: kind.ink, lines, ...kind.text };
}

/** The thickness to use, in percent: the wanted one, or what the frame starts with. */
export function frameWidth(kind, wanted) {
  const start = KINDS[kind]?.side ?? 0;
  // Info bars had no border under the old names, whichever was stored.
  const number = start ? Number(OLD_WIDTHS[wanted] ?? wanted) : Number(wanted);
  return KINDS[kind] && number >= 0 ? number : start;
}

/** How many times larger a frame can make a photo's area and its longer edge. A square photo grows most. */
export function frameGrowth(frame) {
  const size = 10_000;
  const { width, height } = placeInFrame(size, size, frame);
  return { area: (width * height) / size ** 2, edge: Math.max(width, height) / size };
}

/** How a frame made for camera details lays them out; undefined for the plain frames. */
export function detailsLayout(kind) {
  return KINDS[kind]?.text?.layout;
}
