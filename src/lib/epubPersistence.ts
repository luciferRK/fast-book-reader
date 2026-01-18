import type { EpubBook } from "../store/epubSlice";

/**
 * IndexedDB persistence for the parsed EPUB + reading position.
 *
 * Why:
 * - localStorage is synchronous and has tight quotas
 * - large books (plain text chapters) can exceed localStorage limits easily
 *
 * Design:
 * - single DB: `book-reader`
 * - single store: `epub`
 * - keys:
 *   - "book" -> EpubBook
 *   - "selectedChapterId" -> string | null
 *   - (optional) "meta" -> { version, updatedAt }
 *
 * Notes:
 * - This module is framework-agnostic (no Redux dependency).
 * - It uses best-effort operations; callers can decide how to handle failures.
 */

const DB_NAME = "book-reader";
const DB_VERSION = 1;
const STORE_NAME = "epub";

const KEY_BOOK = "book";
const KEY_SELECTED_CHAPTER_ID = "selectedChapterId";
const KEY_META = "meta";

type MetaRecord = {
  version: number;
  updatedAt: number;
};

export type PersistedEpubState = {
  book: EpubBook | null;
  selectedChapterId: string | null;
};

type AnyRecord = EpubBook | string | null | MetaRecord;

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

function hasIndexedDB(): boolean {
  return isBrowser() && typeof window.indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!hasIndexedDB()) {
      reject(new Error("IndexedDB is not available in this environment."));
      return;
    }

    const req = window.indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;

      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Failed to open IndexedDB."));
  });
}

function withStore<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode);
    const store = tx.objectStore(STORE_NAME);

    let request: IDBRequest<T> | void;
    try {
      request = run(store);
    } catch (e) {
      reject(e);
      return;
    }

    tx.oncomplete = () => resolve((request as IDBRequest<T> | undefined)?.result);
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed."));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted."));

    if (request) {
      request.onerror = () => {
        // The transaction will also error/abort, but reject here for clearer root cause.
        reject(request!.error ?? new Error("IndexedDB request failed."));
      };
    }
  });
}

async function getRecord<T extends AnyRecord>(key: string): Promise<T | undefined> {
  const db = await openDb();
  try {
    const result = (await withStore<T>(db, "readonly", (store) =>
      store.get(key),
    )) as T | undefined;
    return result;
  } finally {
    db.close();
  }
}

async function setRecord<T extends AnyRecord>(key: string, value: T): Promise<void> {
  const db = await openDb();
  try {
    await withStore(db, "readwrite", (store) => store.put(value, key));
  } finally {
    db.close();
  }
}

async function deleteRecord(key: string): Promise<void> {
  const db = await openDb();
  try {
    await withStore(db, "readwrite", (store) => store.delete(key));
  } finally {
    db.close();
  }
}

async function clearStore(): Promise<void> {
  const db = await openDb();
  try {
    await withStore(db, "readwrite", (store) => store.clear());
  } finally {
    db.close();
  }
}

/**
 * Load persisted EPUB state.
 *
 * Returns `{ book: null, selectedChapterId: null }` if nothing is stored.
 */
export async function loadPersistedEpubState(): Promise<PersistedEpubState> {
  if (!hasIndexedDB()) {
    return { book: null, selectedChapterId: null };
  }

  const [book, selectedChapterId] = await Promise.all([
    getRecord<EpubBook | null>(KEY_BOOK).catch(() => null),
    getRecord<string | null>(KEY_SELECTED_CHAPTER_ID).catch(() => null),
  ]);

  return {
    book: book ?? null,
    selectedChapterId: selectedChapterId ?? null,
  };
}

/**
 * Persist the entire book.
 *
 * Tip:
 * - Call this after parsing finishes (not on every keystroke).
 */
export async function persistBook(book: EpubBook | null): Promise<void> {
  if (!hasIndexedDB()) return;

  await Promise.all([
    setRecord<EpubBook | null>(KEY_BOOK, book),
    setRecord<MetaRecord>(KEY_META, { version: 1, updatedAt: Date.now() }),
  ]);
}

/**
 * Persist only the current reading position (selectedChapterId).
 */
export async function persistSelectedChapterId(selectedChapterId: string | null): Promise<void> {
  if (!hasIndexedDB()) return;

  await Promise.all([
    setRecord<string | null>(KEY_SELECTED_CHAPTER_ID, selectedChapterId),
    setRecord<MetaRecord>(KEY_META, { version: 1, updatedAt: Date.now() }),
  ]);
}

/**
 * Persist both book and selected chapter in one transaction sequence.
 * (Still uses separate puts, but keeps caller API simple.)
 */
export async function persistEpubState(state: PersistedEpubState): Promise<void> {
  if (!hasIndexedDB()) return;

  // Write book, selection, and meta
  await Promise.all([
    setRecord<EpubBook | null>(KEY_BOOK, state.book),
    setRecord<string | null>(KEY_SELECTED_CHAPTER_ID, state.selectedChapterId),
    setRecord<MetaRecord>(KEY_META, { version: 1, updatedAt: Date.now() }),
  ]);
}

/**
 * Clear all persisted EPUB state from IndexedDB.
 */
export async function clearPersistedEpubState(): Promise<void> {
  if (!hasIndexedDB()) return;
  await clearStore();
}

/**
 * Remove only the book (keeps reading position unless you also clear it).
 * Useful if you want to keep last chapter id for analytics/debug.
 */
export async function clearPersistedBookOnly(): Promise<void> {
  if (!hasIndexedDB()) return;
  await deleteRecord(KEY_BOOK);
  await setRecord<MetaRecord>(KEY_META, { version: 1, updatedAt: Date.now() });
}

/**
 * Remove only reading position (keeps book).
 */
export async function clearPersistedReadingPositionOnly(): Promise<void> {
  if (!hasIndexedDB()) return;
  await deleteRecord(KEY_SELECTED_CHAPTER_ID);
  await setRecord<MetaRecord>(KEY_META, { version: 1, updatedAt: Date.now() });
}

/**
 * Optional helper to check if something is persisted.
 */
export async function hasPersistedBook(): Promise<boolean> {
  if (!hasIndexedDB()) return false;
  const book = await getRecord<EpubBook | null>(KEY_BOOK).catch(() => null);
  return !!book;
}

/**
 * Optional helper: read meta info (version + updatedAt).
 */
export async function loadPersistenceMeta(): Promise<MetaRecord | null> {
  if (!hasIndexedDB()) return null;
  const meta = await getRecord<MetaRecord>(KEY_META).catch(() => null);
  return meta ?? null;
}
