// Saved slider settings ("styles"), kept in this browser. lib/sync.js copies them to Safe Place when asked.
const KEY = 'styles';
export const MAX_NAME = 30;
export const MAX_STYLES = 50;

/** @typedef {{ name: string, params: Record<string, number>, changedAt?: number }} Style */

/** Keeps only well-formed styles, with a number for every slider. @returns {Style[]} */
export function cleanStyles(raw, defaults, limit = MAX_STYLES) {
  if (!Array.isArray(raw)) return [];
  const styles = [];
  for (const entry of raw) {
    const name = typeof entry?.name === 'string' ? entry.name.trim().slice(0, MAX_NAME) : '';
    if (!name || findStyle(styles, name)) continue;
    const params = {};
    for (const [key, value] of Object.entries(defaults)) params[key] = Number.isFinite(entry.params?.[key]) ? entry.params[key] : value;
    styles.push({ name, params, ...(entry.changedAt > 0 && Number.isFinite(entry.changedAt) && { changedAt: entry.changedAt }) });
  }
  return styles.slice(0, limit);
}

/** Names match whatever their case. */
export function findStyle(styles, name) {
  const wanted = name.trim().toLowerCase();
  return styles.find((style) => style.name.toLowerCase() === wanted);
}

/** Adds a style, or replaces the one with that name in its place. */
export function putStyle(styles, name, params) {
  const style = { name: name.trim().slice(0, MAX_NAME), params: { ...params }, changedAt: Date.now() };
  const old = findStyle(styles, style.name);
  return old ? styles.map((s) => (s === old ? style : s)) : [...styles, style];
}

export function sameParams(a, b) {
  return Object.keys(a).every((key) => a[key] === b[key]);
}

export function loadStyles(defaults) {
  try {
    return cleanStyles(JSON.parse(localStorage.getItem(KEY)), defaults);
  } catch {
    return [];
  }
}

/** Throws when the browser refuses to store them. */
export function storeStyles(styles) {
  localStorage.setItem(KEY, JSON.stringify(styles));
}
