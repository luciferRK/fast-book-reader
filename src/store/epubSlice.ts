import {
  createAsyncThunk,
  createSlice,
  type PayloadAction,
} from "@reduxjs/toolkit";
import type { PersistedEpubState } from "../lib/epubPersistence";
import {
  clearPersistedEpubState,
  loadPersistedEpubState,
  persistBook,
  persistSelectedChapterId,
} from "../lib/epubPersistence";

export type EpubChapter = {
  /** Stable-ish id for routing/selection (not guaranteed across different books). */
  id: string;
  /** Chapter label/title shown in the TOC. */
  title: string;
  /** Plain-text chapter content. */
  text: string;
  /** Optional hint about source file inside the EPUB (if you want to debug). */
  href?: string;
  /** Chapter index in reading order. */
  index: number;
};

export type EpubBook = {
  /** Original filename uploaded by the user. */
  filename: string;
  /** Book title if discovered. */
  title?: string;
  /** Author/creator if discovered. */
  author?: string;
  /** When it was loaded (epoch ms). */
  loadedAt: number;
  chapters: EpubChapter[];
};

export type EpubState = {
  book: EpubBook | null;
  /**
   * Selected chapter id for the reader route.
   * (Route param can drive this too, but we keep it here for persistence.)
   */
  selectedChapterId: string | null;
  /**
   * Status includes hydration to reflect async IndexedDB load on app start.
   */
  status: "idle" | "hydrating" | "parsing" | "ready" | "error";
  error: string | null;
  /**
   * Helps avoid wiping out persisted state if an early persist happens before hydration finishes.
   */
  hasHydrated: boolean;
};

type SetBookPayload = {
  book: EpubBook;
  /**
   * Optional: choose which chapter should be selected right away.
   * If omitted, defaults to the first chapter (if any).
   */
  selectChapterId?: string | null;
};

const initialState: EpubState = {
  book: null,
  selectedChapterId: null,
  status: "idle",
  error: null,
  hasHydrated: false,
};

/**
 * Hydrate persisted EPUB state from IndexedDB.
 *
 * Call once during app bootstrap (e.g., in `main.tsx` or a top-level component effect).
 */
export const hydrateEpubFromIndexedDb = createAsyncThunk<
  PersistedEpubState,
  void,
  { rejectValue: string }
>("epub/hydrateFromIndexedDb", async (_, { rejectWithValue }) => {
  try {
    return await loadPersistedEpubState();
  } catch (e) {
    const msg =
      e instanceof Error ? e.message : "Failed to hydrate from IndexedDB.";
    return rejectWithValue(msg);
  }
});

/**
 * Persist the full book to IndexedDB.
 * (Not required for correctness; the slice also best-effort persists in reducers.)
 */
export const persistBookToIndexedDb = createAsyncThunk<
  void,
  EpubBook | null,
  { rejectValue: string }
>("epub/persistBookToIndexedDb", async (book, { rejectWithValue }) => {
  try {
    await persistBook(book);
  } catch (e) {
    const msg =
      e instanceof Error ? e.message : "Failed to persist book to IndexedDB.";
    return rejectWithValue(msg);
  }
});

/**
 * Persist reading position to IndexedDB.
 */
export const persistSelectedChapterIdToIndexedDb = createAsyncThunk<
  void,
  string | null,
  { rejectValue: string }
>(
  "epub/persistSelectedChapterIdToIndexedDb",
  async (selectedChapterId, { rejectWithValue }) => {
    try {
      await persistSelectedChapterId(selectedChapterId);
    } catch (e) {
      const msg =
        e instanceof Error
          ? e.message
          : "Failed to persist reading position to IndexedDB.";
      return rejectWithValue(msg);
    }
  },
);

/**
 * Clear all persisted state from IndexedDB.
 */
export const clearPersistedEpubFromIndexedDb = createAsyncThunk<
  void,
  void,
  { rejectValue: string }
>("epub/clearPersistedFromIndexedDb", async (_, { rejectWithValue }) => {
  try {
    await clearPersistedEpubState();
  } catch (e) {
    const msg =
      e instanceof Error ? e.message : "Failed to clear IndexedDB state.";
    return rejectWithValue(msg);
  }
});

export const epubSlice = createSlice({
  name: "epub",
  initialState,
  reducers: {
    setHydrating(state) {
      state.status = "hydrating";
      state.error = null;
    },

    setParsing(state) {
      state.status = "parsing";
      state.error = null;
    },

    setBook(state, action: PayloadAction<SetBookPayload>) {
      const { book, selectChapterId } = action.payload;

      state.book = book;
      state.status = "ready";
      state.error = null;

      const firstId = book.chapters[0]?.id ?? null;
      state.selectedChapterId =
        selectChapterId !== undefined ? selectChapterId : firstId;

      // Best-effort persistence:
      // - only attempt to persist once we've hydrated to avoid overwriting existing persisted state
      if (state.hasHydrated) {
        // fire-and-forget
        void persistBook(book);
        void persistSelectedChapterId(state.selectedChapterId);
      }
    },

    clearBook(state) {
      state.book = null;
      state.selectedChapterId = null;
      state.status = "idle";
      state.error = null;

      if (state.hasHydrated) {
        // fire-and-forget
        void clearPersistedEpubState();
      }
    },

    setSelectedChapterId(state, action: PayloadAction<string | null>) {
      state.selectedChapterId = action.payload;

      if (state.hasHydrated) {
        // fire-and-forget
        void persistSelectedChapterId(state.selectedChapterId);
      }
    },

    setError(state, action: PayloadAction<string>) {
      state.status = "error";
      state.error = action.payload;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(hydrateEpubFromIndexedDb.pending, (state) => {
        state.status = "hydrating";
        state.error = null;
      })
      .addCase(hydrateEpubFromIndexedDb.fulfilled, (state, action) => {
        state.book = action.payload.book ?? null;
        state.selectedChapterId = action.payload.selectedChapterId ?? null;
        state.status = state.book ? "ready" : "idle";
        state.error = null;
        state.hasHydrated = true;
      })
      .addCase(hydrateEpubFromIndexedDb.rejected, (state, action) => {
        // Hydration failure should not prevent the app from working.
        // We mark hydrated so subsequent actions can still attempt persistence.
        state.status = state.book ? "ready" : "idle";
        state.error =
          action.payload ??
          action.error.message ??
          "Failed to hydrate from IndexedDB.";
        state.hasHydrated = true;
      })

      // These thunks are optional; keep reducers as the primary API.
      .addCase(persistBookToIndexedDb.rejected, (state, action) => {
        state.error = action.payload ?? state.error;
      })
      .addCase(
        persistSelectedChapterIdToIndexedDb.rejected,
        (state, action) => {
          state.error = action.payload ?? state.error;
        },
      )
      .addCase(clearPersistedEpubFromIndexedDb.rejected, (state, action) => {
        state.error = action.payload ?? state.error;
      });
  },
});

export const {
  setHydrating,
  setParsing,
  setBook,
  clearBook,
  setSelectedChapterId,
  setError,
} = epubSlice.actions;

export default epubSlice.reducer;
