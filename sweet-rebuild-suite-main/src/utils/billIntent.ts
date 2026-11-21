/**
 * One intent, one bill (walkthrough W-1, W-7, W-8; the contract is notes/pr2/walk-fixes/CONTRACT.md). A save whose
 * answer the page never heard left the bill's device copy behind; restored, it took a fresh number, and Save booked
 * the sale again. Each bill being typed now carries one key, sent as `intent_key` with every create of it: the server
 * books a key once, and answers a second send with the bill on file (`already_booked`).
 */
import api from "@/utils/api";

/** A new bill's key: a UUID, or as random a key of the server's shape where the address isn't https. */
export function newIntentKey(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  if (typeof c?.getRandomValues === "function") {
    return Array.from(c.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  const bits = () => Math.random().toString(36).slice(2, 12);
  return `${Date.now().toString(36)}-${bits()}-${bits()}`;
}

/** The server's shape for a key (contract §1.2): 8 to 64 letters, digits and dashes. */
export const isIntentKey = (key: unknown): key is string => typeof key === "string" && /^[A-Za-z0-9-]{8,64}$/.test(key);

/** How long a bill's create waits for its answer (W-7): a phone that lost its line showed "Saving…" for good. */
export const SAVE_TIME_LIMIT_MS = 45_000;
const LOOKUP_TIME_LIMIT_MS = 20_000;

/** A bill on file, as the shop names it. */
export type BillOnFile = { id: string; number: string; date: string; party: string };

type BillRow = {
  id: string | number; invoice_number?: string; invoice_date?: string; party_name?: string | null; customer_name?: string | null;
};

export const billOnFile = (row: BillRow): BillOnFile => ({
  id: String(row.id), number: row.invoice_number ?? "", date: row.invoice_date ?? "", party: row.party_name || row.customer_name || "",
});

/** "Already saved: bill 81 of 14-09-2026 for Patel Diamonds." (contract §6), the date as the server words it. */
export function onFileWords(bill: BillOnFile): string {
  const [y, m, d] = bill.date.split("-");
  return `Already saved: bill ${bill.number} of ${d && m && y ? `${d}-${m}-${y}` : bill.date} for ${bill.party}.`;
}

/**
 * The bill made from this key, or null when none is on file (contract §6). Throws when the server couldn't be asked:
 * offline, no answer, or a server that answers the whole list because it doesn't look keys up.
 */
export async function lookUpIntent(key: string): Promise<BillOnFile | null> {
  const { data } = await api.get(`invoices/?intent_key=${encodeURIComponent(key)}`, { timeout: LOOKUP_TIME_LIMIT_MS });
  const rows: BillRow[] | undefined = Array.isArray(data) ? data : data?.results;
  if (!Array.isArray(rows) || rows.length > 1) throw new Error("The server couldn't look the bill's key up.");
  return rows.length ? billOnFile(rows[0]) : null;
}

// This tab's creates still on their way, by key (review R1-2): after Back and New Invoice, the next form looked the
// first bill up while the server was still booking it, and said "it isn't on file".
const sending = new Map<string, Promise<unknown>>();

/** The create of the bill with `key`, kept as on its way until it ends, answered or failed. */
export function whileSending<T>(key: string, request: Promise<T>): Promise<T> {
  const kept: Promise<T> = request.finally(() => { if (sending.get(key) === kept) sending.delete(key); });
  sending.set(key, kept);
  return kept;
}

/** Ends once this tab's create of the bill with `key`, if one is on its way, has ended. */
export const sendEnded = (key: string): Promise<void> => (sending.get(key) ?? Promise.resolve()).then(() => undefined, () => undefined);

/**
 * A failed create after which the bill may be on file (W-7, W-8): no answer at all (the time limit, a dropped line),
 * or the server's or its proxy's own failure (a 502 after the bill was saved). A refusal (4xx) booked nothing.
 */
export function maybeBooked(err: unknown): boolean {
  const status = (err as { response?: { status?: number } } | null)?.response?.status;
  return !status || status >= 500;
}

/** Removes the device copy at `storageKey` only while it is still the copy of the bill with `intentKey` (W-11). */
export function dropDeviceCopy(storageKey: string, intentKey: string) {
  try {
    const copy = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (copy?.intentKey === intentKey) localStorage.removeItem(storageKey);
  } catch {
    // Unreadable or blocked: nothing to remove.
  }
}
