/**
 * A part of the app loaded only when it's needed (D-21), and what to say when it can't be (review I-1).
 *
 * A part that fails to load, with no connection or after a release replaced its file, fails the same way on every try
 * in that page: the browser keeps the failed module, and pressing again sends nothing. So the words say to reload.
 */
export const PART_FAILED = "Couldn't load part of the app (no connection, or it was just updated). Reload the page, then try again.";

/** A part of the app that couldn't load; its message is PART_FAILED. */
export class PartLoadError extends Error {
  constructor() {
    super(PART_FAILED);
    this.name = "PartLoadError";
  }
}

// Each browser's words for a module that wouldn't load: Chrome and Edge, Safari, Firefox; and Vite's for a part's CSS.
const NOT_LOADED = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i;

// What Vite reported as a part it couldn't load (its vite:preloadError event), known whatever the words.
const reported = new WeakSet<object>();
if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", (event) => {
    const payload = (event as Event & { payload?: unknown }).payload;
    if (payload && typeof payload === "object") reported.add(payload);
  });
}

/** Whether an error is a part of the app that couldn't load. */
export function isPartLoadFailure(error: unknown): boolean {
  if (error && typeof error === "object" && reported.has(error)) return true;
  return error instanceof Error && NOT_LOADED.test(error.message);
}

/** Loads a part of the app; one that can't load rejects with a PartLoadError, which says to reload. */
export async function loadPart<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    throw isPartLoadFailure(error) ? new PartLoadError() : error;
  }
}
