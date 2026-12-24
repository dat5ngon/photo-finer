// Text on a photo's frame, drawn in the band under the photo.
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const MONO_FONT = 'ui-monospace, Menlo, Consolas, "Roboto Mono", monospace';
const SEPARATOR = '  \u00b7  ';
const TITLE_SIZE = 1.35;
const LINE_HEIGHT = 1.35;
/** Long lines shrink to this share of the normal size, then get cut. */
const MIN_SHRINK = 0.6;

/** @typedef {{ text: string, title: boolean, right?: boolean }} Line title: the large one; right: in the right column */

/**
 * @typedef {{ location: string, author: string | null, camera: string | null, lens: string | null, settings: string | null, date: string | null }} CaptionText
 *   Except for location: null leaves it out, '' takes it from the photo, other text replaces the photo's
 */

/**
 * The caption's lines, without empty ones.
 * @param {CaptionText} text
 * @param {string} title
 * @param {import('./exif.js').Exif} exif
 * @param {'split' | 'left'} [layout] see detailsLayout; without it, plain centered lines
 * @returns {Line[]}
 */
export function captionLines(text, title, exif, layout) {
  const join = (...parts) => parts.map((part) => part?.trim()).filter(Boolean).join(SEPARATOR);
  const pick = (key) => (text[key] === null ? '' : text[key].trim() || exif[key]);
  if (layout) {
    const camera = pick('camera');
    const lens = shortLens(pick('lens'), camera);
    const left = [title, camera, lens];
    const right = [pick('settings'), pick('date'), pick('author'), text.location];
    if (layout === 'split') return [...headed(left, join), ...headed(right, join).map((line) => ({ ...line, right: true }))];
    const [first, ...rest] = headed(left, join);
    const more = [...rest.map((line) => line.text), join(...right.slice(0, 2)), join(...right.slice(2))].filter(Boolean);
    return [first?.text ?? more.shift(), ...more].filter(Boolean).map((line, i) => ({ text: line, title: i === 0 }));
  }
  return [
    { text: title.trim(), title: true },
    { text: join(pick('author'), text.location), title: false },
    { text: join(pick('camera'), pick('lens')), title: false },
    { text: join(pick('settings'), pick('date')), title: false },
  ].filter((line) => line.text);
}

/** The first text that is there as the large line, the others on one line under it. */
function headed(texts, join) {
  const [first, ...rest] = texts.map((text) => text?.trim()).filter(Boolean);
  return [{ text: first, title: true }, { text: join(...rest), title: false }].filter((line) => line.text);
}

/** iPhones repeat the camera in the lens name: "iPhone SE back camera 3.99mm f/1.8" becomes "Back camera 3.99mm f/1.8". */
function shortLens(lens = '', camera = '') {
  if (!camera || !lens.startsWith(`${camera} `)) return lens;
  const rest = lens.slice(camera.length + 1);
  return rest[0].toUpperCase() + rest.slice(1);
}

/**
 * Fills the band under the photo and writes the lines in it, centered unless the frame has its own layout.
 * @param {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D} ctx
 * @param {ReturnType<typeof import('./frame.js').placeInFrame>} place
 * @param {number} top where the band starts on this canvas
 */
export function drawCaption(ctx, place, top) {
  const { band, lines, ink, width, x } = place;
  ctx.fillStyle = place.color;
  ctx.fillRect(0, top, width, band);
  if (place.layout) {
    drawDetails(ctx, place, top);
    return;
  }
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

/** One or two columns with the same text sizes, the right one after a thin rule if the frame has one. */
function drawDetails(ctx, place, top) {
  const { band, lines, width, x, ink, dim, rule, mono } = place;
  const columns = [lines.filter((line) => !line.right), lines.filter((line) => line.right)].filter((column) => column.length);
  const rows = Math.max(...columns.map((column) => column.length));
  const size = Math.min(band * 0.2, (band * 0.74) / ((TITLE_SIZE + rows - 1) * LINE_HEIGHT));
  const margin = Math.max(x, band * 0.3);
  const gap = columns.length > 1 ? band * 0.4 : 0;
  const room = width - 2 * margin - gap;
  const setFont = (line, k) => {
    ctx.font = `${line.title ? 600 : 400} ${size * k * (line.title ? TITLE_SIZE : 1)}px ${mono ? MONO_FONT : FONT}`;
  };
  const widthOf = (column, k) =>
    Math.max(...column.map((line) => {
      setFont(line, k);
      return ctx.measureText(line.text).width;
    }));
  const wanted = columns.map((column) => widthOf(column, 1));
  const k = Math.max(MIN_SHRINK, Math.min(1, room / wanted.reduce((a, b) => a + b)));
  let widths = columns.map((column) => widthOf(column, k));
  if (widths.length > 1 && widths[0] + widths[1] > room) {
    // Too long even when shrunk: the longer one is cut.
    const second = Math.min(widths[1], Math.max(room / 2, room - widths[0]));
    widths = [room - second, second];
  } else if (widths.length === 1) widths = [room];
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  columns.forEach((column, i) => {
    const right = column[0].right;
    const left = right ? width - margin - Math.min(widths[i], widthOf(column, k)) : margin;
    const height = column.reduce((sum, line) => sum + (line.title ? TITLE_SIZE : 1), 0) * LINE_HEIGHT * size * k;
    let y = top + (band - height) / 2;
    if (right && rule) {
      ctx.fillStyle = rule;
      ctx.fillRect(Math.round(left - gap / 2), Math.round(top + band * 0.26), Math.max(1, Math.round(band * 0.012)), Math.round(band * 0.48));
    }
    for (const line of column) {
      const step = (line.title ? TITLE_SIZE : 1) * LINE_HEIGHT * size * k;
      setFont(line, k);
      ctx.fillStyle = line.title ? ink : dim;
      ctx.fillText(fit(ctx, line.text, widths[i] + 1), left, y + step / 2);
      y += step;
    }
  });
}

function fit(ctx, text, room) {
  if (ctx.measureText(text).width <= room) return text;
  const letters = [...text];
  while (letters.length && ctx.measureText(`${letters.join('')}...`).width > room) letters.pop();
  return `${letters.join('').trimEnd()}...`;
}
