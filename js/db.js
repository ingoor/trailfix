// Everything is kept in the browser's database on this device.
const STORES = { edits: 'id', tracks: 'id', areas: 'id', fixes: ['track', 'n'], kv: 'key' };
let opening;
function open() {
  return opening ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('trailfix', 1);
    req.onupgradeneeded = () => { for (const [name, keyPath] of Object.entries(STORES)) req.result.createObjectStore(name, { keyPath }); };
    req.onsuccess = () => { req.result.onversionchange = () => { req.result.close(); opening = null; }; resolve(req.result); };
    req.onerror = () => { opening = null; reject(req.error); };
  });
}
async function run(store, mode, fn) {
  const tx = (await open()).transaction(store, mode), req = fn(tx.objectStore(store));
  return new Promise((resolve, reject) => { tx.oncomplete = () => resolve(req?.result); tx.onerror = tx.onabort = () => reject(tx.error); });
}
export const all = store => run(store, 'readonly', s => s.getAll());
export const get = (store, key) => run(store, 'readonly', s => s.get(key));
export const put = (store, value) => run(store, 'readwrite', s => s.put(value));
export const remove = (store, key) => run(store, 'readwrite', s => s.delete(key));
export const setting = async (key, fallback) => (await get('kv', key))?.value ?? fallback;
export const setSetting = (key, value) => put('kv', { key, value });

const ofTrack = id => IDBKeyRange.bound([id, 0], [id, Infinity]);
export const fixesOf = id => run('fixes', 'readonly', s => s.getAll(ofTrack(id)));
export const dropFixes = id => run('fixes', 'readwrite', s => s.delete(ofTrack(id)));

export const queueStore = { edits: () => all('edits'), edit: id => get('edits', id), save: e => put('edits', e) };
