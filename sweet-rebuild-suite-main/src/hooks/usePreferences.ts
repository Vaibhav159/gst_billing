import api from "@/utils/api";
import { settingsUnsentHere, signedInHere, USER_KEYS, writeUserKey } from "@/utils/userStorage";

/**
 * Per-user preferences, persisted server-side (/api/preferences/) so the
 * Settings page roams across devices, with localStorage as the offline
 * mirror. Device-local concerns (theme, mobile mode) stay in their own
 * localStorage keys on purpose.
 */

export const SETTINGS_STORAGE_KEY = USER_KEYS.settings;

let cache: Record<string, any> | null = null;
let inflight: Promise<Record<string, any>> | null = null;

function readMirror(): Record<string, any> {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

// For the person who asked, and only while they're still signed in here (review of G7, round 2). Storage full or
// unavailable keeps nothing: the server copy is authoritative anyway.
function writeMirror(data: Record<string, any>, owner: string | null) {
  writeUserKey(SETTINGS_STORAGE_KEY, JSON.stringify(data), owner);
}

/** Server copy, memoized per page load; falls back to the local mirror offline. */
export function fetchPreferences(): Promise<Record<string, any>> {
  if (cache) return Promise.resolve(cache);
  if (!inflight) {
    const owner = signedInHere();
    inflight = api
      .get("preferences/")
      .then((res) => {
        cache = res.data?.data || {};
        // Not over a save that didn't reach the server: the mirror keeps it until a save gets through (review "wave",
        // W6), and Settings opens with it unsaved.
        if (!settingsUnsentHere()) writeMirror(cache!, owner);
        return cache!;
      })
      .catch(() => {
        inflight = null; // retry on next call
        return readMirror();
      });
  }
  return inflight;
}

/** Shallow-merge a patch server-side; null values remove keys. */
export async function patchPreferences(patch: Record<string, any>): Promise<Record<string, any>> {
  const owner = signedInHere();
  const res = await api.patch("preferences/", patch);
  cache = res.data?.data || {};
  writeMirror(cache!, owner);
  return cache!;
}
