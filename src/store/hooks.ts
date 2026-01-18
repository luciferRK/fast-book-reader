import { useDispatch, useSelector } from "react-redux";
import type { TypedUseSelectorHook } from "react-redux";
import type { AppDispatch, RootState } from "../store";

/**
 * Typed Redux hooks for the app.
 *
 * Usage:
 * - `const dispatch = useAppDispatch()`
 * - `const book = useAppSelector(s => s.epub.book)`
 */
export const useAppDispatch: () => AppDispatch = useDispatch;
export const useAppSelector: TypedUseSelectorHook<RootState> = useSelector;
