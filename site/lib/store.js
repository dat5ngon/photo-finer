// The app's one IndexedDB store. Works on the page and in workers.
const DB_NAME = 'photo-finer';
const STORE = 'kv';

/** Runs one request against the store and resolves with its result once the transaction is complete. */
export function withStore(mode, action) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      tx.oncomplete = () => {
        db.close();
        resolve(request.result);
      };
      tx.onerror = tx.onabort = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

/** Every key that starts with prefix. */
export function keysFrom(prefix) {
  return IDBKeyRange.bound(prefix, `${prefix}~`);
}

export function paddedKey(prefix, ...numbers) {
  return prefix + numbers.map((n) => String(n).padStart(6, '0')).join(':');
}
