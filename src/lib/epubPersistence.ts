import type {
  EpubBook,
  SpeedReadingPosition,
  SpeedReadingSettings,
} from "../store/epubSlice";

/**
 * IndexedDB values must be "structured cloneable".
 *
 * This helper:
 * - maps `undefined` to `null`
 * - lets us probe cloneability via `structuredClone` (when available)
 * - avoids JSON.stringify() on values that might be proxies (can throw "revoked proxy")
 */
function sanitizeForIdb(value: unknown): unknown {
  if (value === undefined) return null;
  return value;
}

function canStructuredClone(value: unknown): boolean {
  try {
    // structuredClone exists in modern browsers. If it's missing, assume ok.
    if (typeof structuredClone === "function") {
      structuredClone(value);
    }
    return true;
  } catch {
    return false;
  }
}

function safePreview(value: unknown): string {
  try {
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    const t = typeof value;
    if (t === "string" || t === "number" || t === "boolean" || t === "bigint")
      return String(value);
    if (t === "function") return "[function]";
    if (t === "symbol") return "[symbol]";
    // Avoid JSON.stringify on proxies / cyclic structures. Just show tag.
    return Object.prototype.toString.call(value);
  } catch {
    return "[unpreviewable]";
  }
}

/**
 * IndexedDB persistence for the parsed EPUB + reading position + speed-reading settings.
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
 *   - "speedReadingSettings" -> SpeedReadingSettings
 *   - "speedReadingPosition" -> SpeedReadingPosition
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
const KEY_SPEED_READING_SETTINGS = "speedReadingSettings";
const KEY_SPEED_READING_POSITION = "speedReadingPosition";
const KEY_META = "meta";

type MetaRecord = {
  version: number;
  updatedAt: number;
};

export type PersistedEpubState = {
  book: EpubBook | null;
  selectedChapterId: string | null;
  speedReading?: SpeedReadingSettings;
  speedReadingPosition?: SpeedReadingPosition;
};

type AnyRecord =
  | EpubBook
  | string
  | null
  | MetaRecord
  | SpeedReadingSettings
  | SpeedReadingPosition;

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
    req.onerror = () =>
      reject(req.error ?? new Error("Failed to open IndexedDB."));
  });
}

function withStore<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode);
    const store = tx.objectStore(STORE_NAME);

    let request: IDBRequest<T>;
    try {
      request = run(store);
    } catch (e) {
      reject(e);
      return;
    }

    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed."));

    tx.onerror = () =>
      reject(tx.error ?? new Error("IndexedDB transaction failed."));
    tx.onabort = () =>
      reject(tx.error ?? new Error("IndexedDB transaction aborted."));
  });
}

async function getRecord<T extends AnyRecord>(
  key: string,
): Promise<T | undefined> {
  const db = await openDb();
  try {
    const result = await withStore<T | undefined>(db, "readonly", (store) =>
      store.get(key),
    );
    return result;
  } finally {
    db.close();
  }
}

async function setRecord<T extends AnyRecord>(
  key: string,
  value: T,
): Promise<void> {
  const db = await openDb();
  try {
    // Avoid DataCloneError: some IndexedDB implementations throw when cloning/storing `null`.
    // For nullable values we prefer deleting the key rather than storing null.
    if (value === null) {
      await withStore<undefined>(db, "readwrite", (store) => store.delete(key));
      return;
    }

    const safeValue = sanitizeForIdb(value);

    // If it isn't cloneable, don't attempt to persist it. This also prevents
    // crashes from proxies / revoked proxies being traversed by JSON.stringify.
    if (!canStructuredClone(safeValue)) {
      // eslint-disable-next-line no-console
      console.warn("[IndexedDB] Skipping persist of non-cloneable value", {
        key,
        valueType: typeof value,
        preview: safePreview(value),
      });
      return;
    }

    try {
      await withStore<IDBValidKey>(db, "readwrite", (store) =>
        store.put(safeValue as AnyRecord, key),
      );
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[IndexedDB] Failed to persist record", {
        key,
        valueType: typeof value,
        isNull: value === null,
        isUndefined: value === undefined,
        preview: safePreview(value),
        error: e,
      });
      throw e;
    }
  } finally {
    db.close();
  }
}

async function deleteRecord(key: string): Promise<void> {
  const db = await openDb();
  try {
    await withStore<undefined>(db, "readwrite", (store) => store.delete(key));
  } finally {
    db.close();
  }
}

async function clearStore(): Promise<void> {
  const db = await openDb();
  try {
    await withStore<undefined>(db, "readwrite", (store) => store.clear());
  } finally {
    db.close();
  }
}

/**
 * Load persisted EPUB state.
 *
 * Returns defaults if nothing is stored.
 */
export async function loadPersistedEpubState(): Promise<PersistedEpubState> {
  if (!hasIndexedDB()) {
    return { book: null, selectedChapterId: null };
  }

  const [book, selectedChapterId, speedReading, speedReadingPosition] =
    await Promise.all([
      getRecord<EpubBook | null>(KEY_BOOK).catch(() => null),
      getRecord<string | null>(KEY_SELECTED_CHAPTER_ID).catch(() => null),
      getRecord<SpeedReadingSettings>(KEY_SPEED_READING_SETTINGS).catch(
        () => undefined,
      ),
      getRecord<SpeedReadingPosition>(KEY_SPEED_READING_POSITION).catch(
        () => undefined,
      ),
    ]);

  return {
    book: book ?? null,
    selectedChapterId: selectedChapterId ?? null,
    speedReading,
    speedReadingPosition,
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
export async function persistSelectedChapterId(
  selectedChapterId: string | null,
): Promise<void> {
  if (!hasIndexedDB()) return;

  await Promise.all([
    // When null, `setRecord` will delete the key to avoid DataCloneError.
    setRecord<string | null>(KEY_SELECTED_CHAPTER_ID, selectedChapterId),
    setRecord<MetaRecord>(KEY_META, { version: 1, updatedAt: Date.now() }),
  ]);
}

/**
 * Persist speed-reading settings (enabled, wpm, punctuation delay).
 */
export async function persistSpeedReadingSettings(
  settings: SpeedReadingSettings,
): Promise<void> {
  if (!hasIndexedDB()) return;

  await Promise.all([
    setRecord<SpeedReadingSettings>(KEY_SPEED_READING_SETTINGS, settings),
    setRecord<MetaRecord>(KEY_META, { version: 1, updatedAt: Date.now() }),
  ]);
}

/**
 * Persist speed-reading position (chapterId + wordIndex).
 */
export async function persistSpeedReadingPosition(
  position: SpeedReadingPosition,
): Promise<void> {
  if (!hasIndexedDB()) return;

  await Promise.all([
    // `position.chapterId` can be null; that's fine because the object itself is cloneable.
    setRecord<SpeedReadingPosition>(KEY_SPEED_READING_POSITION, position),
    setRecord<MetaRecord>(KEY_META, { version: 1, updatedAt: Date.now() }),
  ]);
}

/**
 * Persist both book and selected chapter in one transaction sequence.
 * (Still uses separate puts, but keeps caller API simple.)
 */
export async function persistEpubState(
  state: PersistedEpubState,
): Promise<void> {
  if (!hasIndexedDB()) return;

  // Write book, selection, and meta (and optional speed-reading fields if provided).
  const ops: Promise<void>[] = [
    setRecord<EpubBook | null>(KEY_BOOK, state.book),
    setRecord<string | null>(KEY_SELECTED_CHAPTER_ID, state.selectedChapterId),
    setRecord<MetaRecord>(KEY_META, { version: 1, updatedAt: Date.now() }),
  ];

  if (state.speedReading) {
    ops.push(
      setRecord<SpeedReadingSettings>(
        KEY_SPEED_READING_SETTINGS,
        state.speedReading,
      ),
    );
  }
  if (state.speedReadingPosition) {
    ops.push(
      setRecord<SpeedReadingPosition>(
        KEY_SPEED_READING_POSITION,
        state.speedReadingPosition,
      ),
    );
  }

  await Promise.all(ops);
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
