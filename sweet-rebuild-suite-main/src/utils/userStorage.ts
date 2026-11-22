/**
 * What this browser keeps for the person signed in, not for the shop (D-17): the next person to log in was offered the
 * last one's half-made bill ("You have an unsaved draft…"), and saw their phone and company on Profile, and their
 * notifications. Logging out clears these, and so does someone else signing in after a session ran out. The theme,
 * phone mode and year picked are the device's, and stay.
 *
 * A bill being typed is kept: each has a copy of its own, `gst_invoice_draft:<copyId>`, marked with the person it was
 * typed as, and the bill form offers it only to them (CHECK-2's fixes, DESIGN.md §3.3, C2-6). Signed out mid-bill, they
 * find it again when they sign in; the next person never sees it.
 */
export const USER_KEYS = {
  // The old slot, one for the whole browser, as main kept it: cleared (L1-15). Each bill's own copy is named from it.
  draft: "gst_invoice_draft",
  profile: "gst_app_profile",
  notificationPrefs: "gst_app_notifications",
  notifications: "gst_notifications",
  // The person's own preferences, kept here for offline: the next person saw the last one's default firm, prefix and
  // GST rate on Settings, and a Save filed them under their own account (review of G7).
  settings: "gst_app_settings",
  // Set while those settings are a save that didn't reach the server: Settings opened again said "All changes saved"
  // over them (review "wave", W6).
  settingsUnsent: "gst_app_settings_unsent",
  // The day the ITC-aging scan last ran: with the notifications it fills gone, the next person got none that day.
  complianceScan: "gst_compliance_scan_date",
  // Practice bills (utils/practiceStore): this person's, on this device only, never sent anywhere.
  practice: "gst_practice_bills",
  // The one slot db76d7ca kept a new challan's sent copy in, never released: cleared here, never read (CHECK-2's fixes,
  // DR2-6). Each challan form's sent copy now has a slot of its own, `gst_challan_sent:<copyId>`, which is kept.
  challanSent: "gst_challan_sent",
} as const;

/**
 * A person's own IndexedDB databases: the AI import page's bill photos and reads, kept until each is created or
 * removed (A-19). Photos don't fit in localStorage (about 5 MB for the whole site; one phone photo is 2-15 MB).
 */
export const USER_DATABASES = {
  aiReads: "gst_ai_reads",
} as const;

// Who was signed in last on this browser, by id.
export const LAST_USER_KEY = "gst_last_user";

/**
 * Set in this tab's sessionStorage by the bill form when it kept its copy as the person was signed out (DR2-10): the
 * sign-in page reads it, clears it and says the bill is kept or saved. Not one of USER_KEYS: the person's storage is
 * cleared before that page reads it.
 */
export const KEPT_ON_SIGNOUT = "gst_kept_on_signout";

/** Who is signed in on this browser now, by id, or null. */
export function signedInHere(): string | null {
  try {
    return localStorage.getItem(LAST_USER_KEY);
  } catch {
    return null;
  }
}

/**
 * Write one of USER_KEYS only while `owner` (gst_last_user when the work began) is still the one signed in here: a
 * reply or a closing tab that landed after someone else signed in from another tab wrote the last person's draft,
 * notifications or preferences for the next (review of G7, round 2).
 */
export function writeUserKey(key: string, value: string, owner: string | null): boolean {
  try {
    if (localStorage.getItem(LAST_USER_KEY) !== owner) return false;
    localStorage.setItem(key, value);
    return true;
  } catch {
    // Storage full or blocked: nothing kept, which the bill form says (the save key's root fix, DESIGN.md §2.6).
    return false;
  }
}

/** Remove one of USER_KEYS only while `owner` is still the one signed in here, as writeUserKey writes. */
export function removeUserKey(key: string, owner: string | null) {
  try {
    if (localStorage.getItem(LAST_USER_KEY) !== owner) return;
    localStorage.removeItem(key);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

/** Whether the settings kept here are a save that didn't reach the server (review "wave", W6). */
export function settingsUnsentHere(): boolean {
  try {
    return localStorage.getItem(USER_KEYS.settingsUnsent) !== null;
  } catch {
    return false;
  }
}

/**
 * Clears what is the person's (D-17). Not a challan's sent copy, `gst_challan_sent:<copyId>` (CHECK-2's fixes, DR2-6,
 * C2-6's twin): that challan may be booked and its answer lost, and sign-out dropped it unsaid. Each is tagged with its
 * owner and offered to them only (InvoiceForm), so the next person never sees it.
 */
export function clearUserStorage() {
  for (const key of Object.values(USER_KEYS)) {
    try {
      localStorage.removeItem(key);
    } catch {
      // Storage blocked: nothing was kept.
    }
  }
  // Not each bill's own copy, `gst_invoice_draft:<copyId>`: it is kept for its owner, and offered to no one else (§3.3).
  // Deleted once every connection to it closes: the page's own close on "versionchange" (keptReads).
  for (const name of Object.values(USER_DATABASES)) {
    try {
      globalThis.indexedDB?.deleteDatabase(name);
    } catch {
      // IndexedDB blocked: nothing was kept.
    }
  }
}

/**
 * A page the browser brings back from its back-forward cache is loaded again: after logout, Back could show the last
 * person's AI-read bills (photos, parties, GSTINs) from the page's memory on a shared PC, no login asked. Loaded again,
 * the app sends it to the login page (review R4's S-10). Set once, as the app starts; gives back its undoing.
 */
export function reloadWhenRestored(win: Window = window): () => void {
  const onShow = (e: Event) => {
    if ((e as PageTransitionEvent).persisted) win.location.reload();
  };
  win.addEventListener("pageshow", onShow);
  return () => win.removeEventListener("pageshow", onShow);
}
