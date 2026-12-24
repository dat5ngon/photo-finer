// Merges styles and the author name between devices. For each style name the newest change wins, deletions included.
import { cleanStyles } from './styles.js';

const VERSION = 1;
const MAX_SYNCED = 500;

/**
 * @typedef {{ name: string, at: number }} Deletion
 * @typedef {{ value: string, at: number }} Author
 * @typedef {{ styles: import('./styles.js').Style[], deleted: Deletion[], author: Author }} Settings
 */

const time = (value) => (Number.isFinite(value) && value > 0 ? value : 0);
const keyOf = (name) => name.trim().toLowerCase();

/** @returns {Deletion[]} */
export function cleanDeletions(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((d) => typeof d?.name === 'string' && d.name.trim()).map((d) => ({ name: d.name, at: time(d.at) })).slice(-MAX_SYNCED);
}

/** Settings from a stored file, with anything malformed left out. @returns {Settings} */
export function readSettings(data, defaults) {
  if (data?.version > VERSION) throw new Error('the synced settings come from a newer version of this app. Reload the page');
  return {
    styles: cleanStyles(data?.styles, defaults, MAX_SYNCED),
    deleted: cleanDeletions(data?.deleted),
    author: { value: typeof data?.author?.value === 'string' ? data.author.value.slice(0, 80) : '', at: time(data?.author?.at) },
  };
}

/** @param {Settings} settings */
export function toFile(settings) {
  return { version: VERSION, ...settings };
}

/** On a tie the remote side wins, so all devices end up the same. @param {Settings} local @param {Settings} remote @returns {Settings} */
export function mergeSettings(local, remote) {
  const newest = new Map();
  const consider = (name, at, style) => {
    const key = keyOf(name);
    if (!newest.has(key) || at > newest.get(key).at) newest.set(key, { name, at, style });
  };
  for (const side of [remote, local]) {
    for (const style of side.styles) consider(style.name, style.changedAt ?? 0, style);
    for (const { name, at } of side.deleted) consider(name, at, null);
  }
  // This device's order stays; styles from other devices follow.
  const styles = [];
  for (const { name } of [...local.styles, ...remote.styles]) {
    const { style } = newest.get(keyOf(name));
    if (style && !styles.includes(style)) styles.push(style);
  }
  const deleted = [...newest.values()].filter(({ style }) => !style).map(({ name, at }) => ({ name, at }));
  const localAuthor = local.author.at > remote.author.at || (local.author.at === remote.author.at && !remote.author.value);
  return { styles, deleted, author: localAuthor ? local.author : remote.author };
}
