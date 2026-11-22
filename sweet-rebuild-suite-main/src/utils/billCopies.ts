/**
 * The bill form's device copies, one owner at a time (the save key's root fix, 22 Nov: notes/walkthrough/rootfix/
 * DESIGN.md §2). One slot was offered to any Add bill, so a second tab restored the first tab's typing while that tab
 * was still open, both held one key, and the page had to guess whether a bill under it was this sale or another: a sale
 * was lost (the final check's CK-1) and one billed twice (CK-2). Now each form has a copy of its own, held by a Web Lock
 * for as long as the form lives; the browser keeps the lock while the tab is hidden or asleep and frees it when the page
 * goes. A copy is offered only when it is free, so a key is never on two forms that can hold different sales.
 */
import { newIntentKey } from "@/utils/intentKey";
import { USER_KEYS, writeUserKey } from "@/utils/userStorage";

/** Each copy's slot: `gst_invoice_draft:<copyId>`. The old slot, `gst_invoice_draft`, is the copy main's code wrote. */
export const COPY_PREFIX = `${USER_KEYS.draft}:`;
export const OLD_SLOT = "old";
const LOCK_PREFIX = "gst-bill-copy:";
const slotOf = (copyId: string) => (copyId === OLD_SLOT ? USER_KEYS.draft : COPY_PREFIX + copyId);

type Locks = Pick<LockManager, "request" | "query">;
function lockManager(): Locks | null {
  try {
    const locks = (globalThis.navigator as Navigator | undefined)?.locks;
    return locks && typeof locks.request === "function" ? locks : null;
  } catch {
    return null;
  }
}

/** Whether this browser can tell a live form's copy from one whose page has gone: Web Locks, https only (§2.2). */
export const locksHere = () => lockManager() !== null;

/** This tab's id, kept by a reload and Back, new in a new tab: which tab wrote a copy, where there are no locks (§2.5). */
export function tabHere(): string {
  try {
    let id = sessionStorage.getItem("gst_tab_id");
    if (!id) {
      id = newIntentKey();
      sessionStorage.setItem("gst_tab_id", id);
    }
    return id;
  } catch {
    return "";
  }
}

/** A copy as stored: its slot's id, and what it holds (a copy written before a field was added lacks it). */
export type StoredCopy = { copyId: string; data: Record<string, unknown> };

/** Every copy on this device, the old slot's too; unreadable ones are left out. */
export function readCopies(): StoredCopy[] {
  const found: StoredCopy[] = [];
  try {
    const names: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i);
      if (name && (name === USER_KEYS.draft || name.startsWith(COPY_PREFIX))) names.push(name);
    }
    for (const name of names) {
      try {
        const data = JSON.parse(localStorage.getItem(name) ?? "null");
        if (data && typeof data === "object") found.push({ copyId: name === USER_KEYS.draft ? OLD_SLOT : name.slice(COPY_PREFIX.length), data });
      } catch { /* unreadable: left out */ }
    }
  } catch { /* storage blocked: no copies */ }
  return found;
}

/** One copy, or null. */
export function readCopy(copyId: string): Record<string, unknown> | null {
  try {
    const data = JSON.parse(localStorage.getItem(slotOf(copyId)) ?? "null");
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

/** Writes a copy while `owner` is still the one signed in here (writeUserKey); false when it didn't land (storage full). */
export function writeCopy(copyId: string, value: string, owner: string | null): boolean {
  return writeUserKey(slotOf(copyId), value, owner);
}

export function removeCopy(copyId: string) {
  try {
    localStorage.removeItem(slotOf(copyId));
  } catch { /* blocked: nothing kept */ }
}

/** Holds this form's own copy for as long as the form lives; the function returned lets it go (§2.2). */
export function holdCopy(copyId: string): () => void {
  const locks = lockManager();
  if (!locks) return () => {};
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  locks.request(LOCK_PREFIX + copyId, () => held).catch(() => {});
  return () => release();
}

/**
 * A copy's lock when no live form holds it, else null (§2.3: Restore and Discard): the browser gives it to one asker
 * only. Without locks, at once (§2.5). The function returned lets it go.
 */
export function takeCopy(copyId: string): Promise<(() => void) | null> {
  const locks = lockManager();
  if (!locks) return Promise.resolve(() => {});
  return new Promise((answer) => {
    locks.request(LOCK_PREFIX + copyId, { ifAvailable: true }, (lock) => {
      if (!lock) {
        answer(null);
        return undefined;
      }
      let release = () => {};
      const held = new Promise<void>((resolve) => { release = resolve; });
      answer(() => release());
      return held;
    }).catch(() => answer(null));
  });
}

/** The copies a live form holds now. Without locks none is known (§2.5 decides by tab instead). */
export async function heldCopies(): Promise<Set<string>> {
  const locks = lockManager();
  if (!locks) return new Set();
  try {
    const { held = [] } = await locks.query();
    return new Set(held.map((l) => l.name ?? "").filter((n) => n.startsWith(LOCK_PREFIX)).map((n) => n.slice(LOCK_PREFIX.length)));
  } catch {
    return new Set();
  }
}

/** A new copy's id. */
export const newCopyId = () => newIntentKey();
