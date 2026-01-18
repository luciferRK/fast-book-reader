import { configureStore } from "@reduxjs/toolkit";
import epubReducer from "./store/epubSlice";

/**
 * Simple Redux store setup.
 *
 * Persistence is handled inside `epubSlice` via localStorage hydration + saves.
 * This keeps `store.ts` clean and avoids extra middleware.
 */
export const store = configureStore({
  reducer: {
    epub: epubReducer,
  },
  devTools: true,
});

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;
