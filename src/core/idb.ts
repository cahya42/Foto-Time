/** Pembungkus kecil IndexedDB untuk FotoTime. */
const DB_NAME = 'fototime';
const DB_VERSION = 1;

export type StoreName = 'kv' | 'photos' | 'videos' | 'attendance' | 'checklists' | 'presets' | 'tiles';

const KEYED: StoreName[] = ['photos', 'videos', 'attendance', 'checklists', 'presets'];
const KEYVAL: StoreName[] = ['kv', 'tiles'];

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of KEYED) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' });
      for (const s of KEYVAL) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB gagal dibuka'));
  });
  return dbPromise;
}

function tx<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB error'));
      })
  );
}

export function idbGet<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
  return tx<T | undefined>(store, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
}

export function idbGetAll<T>(store: StoreName): Promise<T[]> {
  return tx<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
}

export function idbPut(store: StoreName, value: unknown, key?: IDBValidKey): Promise<IDBValidKey> {
  return tx<IDBValidKey>(store, 'readwrite', (s) => (key === undefined ? s.put(value) : s.put(value, key)));
}

export function idbDel(store: StoreName, key: IDBValidKey): Promise<undefined> {
  return tx<undefined>(store, 'readwrite', (s) => s.delete(key));
}

export function idbClear(store: StoreName): Promise<undefined> {
  return tx<undefined>(store, 'readwrite', (s) => s.clear());
}

export function idbKeys(store: StoreName): Promise<IDBValidKey[]> {
  return tx<IDBValidKey[]>(store, 'readonly', (s) => s.getAllKeys());
}
