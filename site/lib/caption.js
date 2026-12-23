// Text on a photo's frame, drawn in the band under the photo.
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const SEPARATOR = '  \u00b7  ';
const TITLE_SIZE = 1.35;
const LINE_HEIGHT = 1.35;
/** Long lines shrink to this share of the normal size, then get cut. */
const MIN_SHRINK = 0.6;

/**
 * @typedef {{ location: string, author: string | null, camera: string | null, lens: string | null, settings: string | null, date: string | null }} CaptionText
 *   Except for location: null leaves it out, '' takes it from the photo, other text replaces the photo's
 */

/**
 * The caption's lines, without empty ones.
 * @param {CaptionText} text
 * @param {string} title
 * @param {import('./exif.js').Exif} exif
 * @returns {{ text: string, title: boolean }[]}
 */
export function captionLines(text, title, exif) {
  const join = (...parts) => parts.map((part) => part?.trim()).filter(Boolean).join(SEPARATOR);
  const pick = (key) => (text[key] === null ? '' : text[key].trim() || exif[key]);
  return [
    { text: title.trim(), title: true },
    { text: join(pick('author'), text.location), title: false },
    { text: join(pick('camera'), pick('lens')), title: false },
    { text: join(pick('settings'), pick('date')), title: false },
  ].filter((line) => line.text);
}

/**
 * Fills the band under the photo and writes the lines centered in it.
 * @param {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D} ctx
 * @param {ReturnType<typeof import('./frame.js').placeInFrame>} place
 * @param {number} top where the band starts on this canvas
 */
export function drawCaption(ctx, place, top) {
  const { band, lines, ink, width, x } = place;
  ctx.fillStyle = place.color;
  ctx.fillRect(0, top, width, band);
  const units = lines.reduce((sum, line) => sum + (line.title ? TITLE_SIZE : 1), 0) * LINE_HEIGHT;
  const size = Math.min((band * 0.76) / units, band * 0.19);
  const room = width - 2 * x;
  ctx.fillStyle = ink;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let y = top + (band - units * size) / 2;
  for (const line of lines) {
    const full = size * (line.title ? TITLE_SIZE : 1);
    const font = (px) => `${line.title ? 600 : 400} ${px}px ${FONT}`;
    ctx.font = font(full);
    const shrink = Math.max(MIN_SHRINK, Math.min(1, room / ctx.measureText(line.text).width));
    ctx.font = font(full * shrink);
    ctx.fillText(fit(ctx, line.text, room), width / 2, y + (full * LINE_HEIGHT) / 2);
    y += full * LINE_HEIGHT;
  }
}

function fit(ctx, text, room) {
  if (ctx.measureText(text).width <= room) return text;
  const letters = [...text];
  while (letters.length && ctx.measureText(`${letters.join('')}...`).width > room) letters.pop();
  return `${letters.join('').trimEnd()}...`;
}
