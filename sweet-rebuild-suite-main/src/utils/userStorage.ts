/**
 * What this browser keeps for the person signed in, not for the shop (D-17): the next person to log in was offered the
 * last one's half-made bill ("You have an unsaved draft…"), and saw their phone and company on Profile, and their
 * notifications. Logging out clears these, and so does someone else signing in after a session ran out. The theme,
 * phone mode and year picked are the device's, and stay.
 */
export const USER_KEYS = {
  draft: "gst_invoice_draft",
  profile: "gst_app_profile",
  notificationPrefs: "gst_app_notifications",
  notifications: "gst_notifications",
} as const;

// Who was signed in last on this browser, by id.
export const LAST_USER_KEY = "gst_last_user";

export function clearUserStorage() {
  for (const key of Object.values(USER_KEYS)) {
    try {
      localStorage.removeItem(key);
    } catch {
      // Storage blocked: nothing was kept.
    }
  }
}
