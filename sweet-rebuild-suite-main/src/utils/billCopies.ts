/**
 * The bill form's device copies, one owner at a time (the save key's root fix, 22 Nov: notes/walkthrough/rootfix/
 * DESIGN.md §2). One slot was offered to any Add bill, so a second tab restored the first tab's typing while that tab
 * was still open, both held one key, and the page had to guess whether a bill under it was this sale or another: a sale
 * was lost (the final check's CK-1) and one billed twice (CK-2). Now each form has a copy of its own, held by a Web Lock
 * for as long as the form lives; the browser keeps the lock while the tab is hidden or asleep and frees it when the page
 * goes. A copy is offered only when it is free, so a key is never on two forms that can hold different sales.
 * Where a key is on two forms anyway (a request outliving its form, a draft's key, a browser without Web Locks), the
 * form meets the bill under it by one rule (CHECK-2's fixes, notes/walkthrough/check2fix/DESIGN.md §1).
 */
import { newIntentKey } from "@/utils/intentKey";
import { USER_KEYS } from "@/utils/userStorage";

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

/** A copy as stored: its slot's id, and what it holds (a copy written before a field was added lacks it). */
export type StoredCopy = { copyId: string; data: Record<string, unknown> };

// A copy lives in this device's storage, or, when that is full, in this tab's (CHECK-2's C2-5): kept by a refresh and
// Back, not by closing the tab. One store at a time per slot (DR2-5).
const local = () => globalThis.localStorage;
const tab = () => globalThis.sessionStorage;
const parse = (raw: string | null) => {
  try {
    const data = JSON.parse(raw ?? "null");
    return data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};
const quietly = (act: () => void) => { try { act(); } catch { /* blocked */ } };
const namesIn = (store: () => Storage) => {
  const names: string[] = [];
  try {
    for (let i = 0; i < store().length; i++) {
      const name = store().key(i);
      if (name && (name === USER_KEYS.draft || name.startsWith(COPY_PREFIX))) names.push(name);
    }
  } catch { /* blocked: none */ }
  return names;
};
const newer = (a: Record<string, unknown>, b: Record<string, unknown>) => String(a.savedAt ?? "") >= String(b.savedAt ?? "");

/** Every copy on this device and in this tab, the old slot's too; unreadable ones are left out. */
export function readCopies(): StoredCopy[] {
  const found: StoredCopy[] = [];
  for (const name of new Set([...namesIn(local), ...namesIn(tab)])) {
    let fromDevice: Record<string, unknown> | null = null;
    let fromTab: Record<string, unknown> | null = null;
    try { fromDevice = parse(local().getItem(name)); } catch { /* blocked */ }
    try { fromTab = parse(tab().getItem(name)); } catch { /* blocked */ }
    // In both only if a write was cut between them: the newer stands, and the other goes.
    let data = fromDevice ?? fromTab;
    if (fromDevice && fromTab) {
      data = newer(fromTab, fromDevice) ? fromTab : fromDevice;
      quietly(() => (data === fromTab ? local() : tab()).removeItem(name));
    }
    if (data) found.push({ copyId: name === USER_KEYS.draft ? OLD_SLOT : name.slice(COPY_PREFIX.length), data });
  }
  return found;
}

/** One copy, or null: this tab's first, where a full device put it. */
export function readCopy(copyId: string): Record<string, unknown> | null {
  const name = slotOf(copyId);
  let data: Record<string, unknown> | null = null;
  try { data = parse(tab().getItem(name)); } catch { /* blocked */ }
  if (data) return data;
  try { return parse(local().getItem(name)); } catch { return null; }
}

/**
 * Writes a copy into its slot: on the device, or, when the device refuses it (full), in this tab. Its slot's other
 * store is emptied, so a slot is in one store (DR2-5). Says where it landed, or null when nowhere would take it. The
 * copy carries its owner (`owner`), so no check of who is signed in: a form's own slot is its alone (§3.3).
 */
export function writeCopy(copyId: string, value: string): "device" | "tab" | null {
  const name = slotOf(copyId);
  const onDevice = () => {
    local().setItem(name, value);
    quietly(() => tab().removeItem(name));
    return "device" as const;
  };
  try { return onDevice(); } catch { /* full: below */ }
  // Its older version on the device makes room, and the device is tried once more. Put back if nowhere takes the new
  // one: the older copy is kept rather than none (the code review's CF-8).
  let older: string | null = null;
  try { older = local().getItem(name); } catch { /* blocked */ }
  try {
    local().removeItem(name);
    return onDevice();
  } catch { /* still full */ }
  try {
    tab().setItem(name, value);
    return "tab";
  } catch {
    if (older !== null) quietly(() => local().setItem(name, older!));
    return null;
  }
}

export function removeCopy(copyId: string) {
  const name = slotOf(copyId);
  quietly(() => local().removeItem(name));
  quietly(() => tab().removeItem(name));
  clearAlive(copyId);
}

// Without Web Locks, a live form says so by a mark it renews (CHECK-2's C2-3; DESIGN.md §4): a copy whose mark is
// fresh is named, not offered. A hidden or frozen tab's mark goes stale; its copy is then offered, and two forms on one
// key meet by the one rule (§1).
const ALIVE = "gst-bill-alive:";
export const ALIVE_FOR_MS = 15_000;
export const markAlive = (copyId: string) => quietly(() => local().setItem(ALIVE + copyId, String(Date.now())));
export const clearAlive = (copyId: string) => quietly(() => local().removeItem(ALIVE + copyId));
/** How long ago the copy's form last said it was alive, or null when it never did, or ended cleanly. */
export function aliveAgo(copyId: string): number | null {
  try {
    const at = Number(local().getItem(ALIVE + copyId));
    return at > 0 ? Date.now() - at : null;
  } catch {
    return null;
  }
}

// Without Web Locks, × on a copy whose tab may still be open hides it in this tab only (DR2-1).
const DISMISSED = "gst_dismissed_copies";
export function dismissedHere(): Set<string> {
  try {
    const list = JSON.parse(tab().getItem(DISMISSED) ?? "[]");
    return new Set(Array.isArray(list) ? list.map(String) : []);
  } catch {
    return new Set();
  }
}
export const dismissHere = (copyId: string) => quietly(() => tab().setItem(DISMISSED, JSON.stringify([...dismissedHere(), copyId])));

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

/**
 * Ends once no live form holds the copy (DR2-8): the busy line waits for it, and then the copy is looked at as on
 * opening. Without locks, never. Aborted with the form.
 */
export function copyFreed(copyId: string, signal: AbortSignal): Promise<void> {
  const locks = lockManager();
  if (!locks) return new Promise(() => {});
  return locks.request(LOCK_PREFIX + copyId, { signal }, () => undefined).then(() => undefined);
}

/** A new copy's id. */
export const newCopyId = () => newIntentKey();
