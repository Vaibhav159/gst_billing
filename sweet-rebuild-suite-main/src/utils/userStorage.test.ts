/**
 * A person's own keys are written only while they're the one signed in on this browser (review of G7, round 2): a
 * reply or a closing tab that landed after someone else signed in from another tab wrote the last person's draft,
 * notifications or preferences for the next.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearUserStorage, KEPT_ON_SIGNOUT, LAST_USER_KEY, reloadWhenRestored, USER_KEYS, writeUserKey } from "./userStorage";

afterEach(() => { localStorage.clear(); sessionStorage.clear(); vi.unstubAllGlobals(); });

describe("writeUserKey", () => {
  it("writes for the person still signed in", () => {
    localStorage.setItem(LAST_USER_KEY, "7");
    writeUserKey(USER_KEYS.notifications, "[1]", "7");
    expect(localStorage.getItem(USER_KEYS.notifications)).toBe("[1]");
  });

  it("writes nothing once someone else signed in, or they signed out", () => {
    localStorage.setItem(LAST_USER_KEY, "9");
    writeUserKey(USER_KEYS.notifications, "[1]", "7");
    localStorage.removeItem(LAST_USER_KEY);
    writeUserKey(USER_KEYS.settings, "{}", "7");
    expect([localStorage.getItem(USER_KEYS.notifications), localStorage.getItem(USER_KEYS.settings)]).toEqual([null, null]);
  });
});

// The AI import page keeps a person's bill photos and reads in this browser's IndexedDB until they are created or
// removed (A-19): photos don't fit in localStorage. What is theirs goes with them.
describe("clearUserStorage and the reads kept on this device (D-17)", () => {
  it("clearing a person's storage deletes the AI reads kept on this device too (D-17)", () => {
    const deleteDatabase = vi.fn();
    vi.stubGlobal("indexedDB", { deleteDatabase });
    localStorage.setItem(USER_KEYS.draft, "x");
    clearUserStorage();
    expect(deleteDatabase).toHaveBeenCalledWith("gst_ai_reads");
    expect(localStorage.getItem(USER_KEYS.draft)).toBeNull();
  });

  // CHECK-2's fixes, DR2-6: a challan's sent copy may be booked with its answer lost; kept for its owner, who alone is
  // offered it. The one-slot key before it, never released, is cleared. (A guard: the slots are names this clears none of.)
  it("keeps each challan's sent copy, and clears the old one-slot key", () => {
    localStorage.setItem("gst_challan_sent:copy-1", '{"owner":"7"}');
    localStorage.setItem(USER_KEYS.challanSent, "{}");
    clearUserStorage();
    expect(localStorage.getItem("gst_challan_sent:copy-1")).toBe('{"owner":"7"}');
    expect(localStorage.getItem(USER_KEYS.challanSent)).toBeNull();
  });

  it("with IndexedDB blocked or missing, clearing still clears the rest and doesn't throw", () => {
    // Missing, as in an old WebView (and jsdom).
    localStorage.setItem(USER_KEYS.draft, "x");
    expect(() => clearUserStorage()).not.toThrow();
    expect(localStorage.getItem(USER_KEYS.draft)).toBeNull();
    // Blocked: a private window refusing it.
    vi.stubGlobal("indexedDB", { deleteDatabase: () => { throw new DOMException("The operation is insecure.", "SecurityError"); } });
    localStorage.setItem(USER_KEYS.settings, "x");
    expect(() => clearUserStorage()).not.toThrow();
    expect(localStorage.getItem(USER_KEYS.settings)).toBeNull();
  });
});

// Each bill being typed has a copy of its own, `gst_invoice_draft:<copyId>`, marked with its owner, and the bill form
// offers it only to them (CHECK-2's fixes, DESIGN.md §3.3, C2-6): sign-out, or another person's sign-in, keeps it for
// its owner's return. Main's one shared slot still goes (L1-15).
describe("clearUserStorage and the bills being typed (C2-6)", () => {
  it("keeps each bill's own copy, whoever's it is, and still clears the old shared slot and the rest", () => {
    localStorage.setItem(USER_KEYS.draft, "x");
    localStorage.setItem(USER_KEYS.settings, "{}");
    localStorage.setItem(`${USER_KEYS.draft}:copy-1`, JSON.stringify({ owner: "7" }));
    localStorage.setItem(`${USER_KEYS.draft}:copy-2`, JSON.stringify({ owner: "9" }));
    clearUserStorage();
    expect(localStorage.getItem(`${USER_KEYS.draft}:copy-1`)).toBe(JSON.stringify({ owner: "7" }));
    expect(localStorage.getItem(`${USER_KEYS.draft}:copy-2`)).toBe(JSON.stringify({ owner: "9" }));
    for (const key of Object.values(USER_KEYS)) expect(localStorage.getItem(key)).toBeNull();
  });

  it("leaves the tab's word for the sign-in page, that its bill was kept, for that page to read", () => {
    expect(KEPT_ON_SIGNOUT).toBe("gst_kept_on_signout");
    sessionStorage.setItem(KEPT_ON_SIGNOUT, "1");
    clearUserStorage();
    expect(sessionStorage.getItem(KEPT_ON_SIGNOUT)).toBe("1");
  });
});

describe("reloadWhenRestored (review R4's S-10)", () => {
  // After logout, Back could bring a page back from the browser's back-forward cache with the last person's bills in
  // its memory, no login asked: such a page is loaded again, and the app sends it to the login page.
  const browser = () => Object.assign(new EventTarget(), { location: { reload: vi.fn() } });
  const shown = (persisted: boolean) => Object.assign(new Event("pageshow"), { persisted });

  it("loads a page again when the browser brings it back from its cache", () => {
    const win = browser();
    reloadWhenRestored(win as unknown as Window);
    win.dispatchEvent(shown(false));
    expect(win.location.reload).not.toHaveBeenCalled();
    win.dispatchEvent(shown(true));
    expect(win.location.reload).toHaveBeenCalledTimes(1);
  });

  it("is set once for the app, as it starts", async () => {
    const main = await import("../main.tsx?raw");
    expect(main.default).toMatch(/reloadWhenRestored\(\)/);
  });
});
