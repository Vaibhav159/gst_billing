/**
 * One intent, one bill (walkthrough W-1, W-7, W-8; the contract is notes/pr2/walk-fixes/CONTRACT.md). A save whose
 * answer the page never heard left the bill's device copy behind; restored, it took a fresh number, and Save booked
 * the sale again. Each bill being typed now carries one key, sent as `intent_key` with every create of it: the server
 * books a key once, and answers a second send with the bill on file (`already_booked`).
 */
import api from "@/utils/api";
import { formatMoney } from "@/utils/money";
import { rateToPercent } from "@/utils/gstRate";
import { newIntentKey } from "@/utils/intentKey";

/** A new bill's key: one function for the bill form and Add Inward Bill (PR 2's src/utils/intentKey.ts). */
export { newIntentKey } from "@/utils/intentKey";

/** The server's shape for a key (contract §1.2): 8 to 64 letters, digits and dashes. */
export const isIntentKey = (key: unknown): key is string => typeof key === "string" && /^[A-Za-z0-9-]{8,64}$/.test(key);

/** How long a bill's create waits for its answer (W-7): a phone that lost its line showed "Saving…" for good. */
export const SAVE_TIME_LIMIT_MS = 45_000;
const LOOKUP_TIME_LIMIT_MS = 20_000;

/** A bill's line as compared: its quantity, its rate and its GST rate (percent), as typed or as stored. */
export type BillLine = { qty: number; rate: number; gstRate: number };

/**
 * A bill on file, as the shop names it, with what it holds to set against the form (review R1-1; CHECK-2's DR2-2): its
 * total as the server stores it, its customer's and firm's ids, its kind, payment, place of supply and tax heads, and
 * its lines when the answer carries them. A field the answer doesn't carry is undefined.
 */
export type BillOnFile = {
  id: string; number: string; date: string; party: string; total?: string; customer?: string;
  business?: string; type?: string; paymentMode?: string; placeOfSupply?: string; igst?: boolean; lines?: BillLine[];
};

type Ref = string | number | { id: string | number; name?: string } | null | undefined;
type BillRow = {
  id: string | number; invoice_number?: string; invoice_date?: string; party_name?: string | null; customer_name?: string | null;
  total_amount?: string | number | null; customer?: Ref; business?: Ref; type_of_invoice?: string | null;
  payment_mode?: string | null; place_of_supply?: string | null; is_igst_applicable?: boolean | null;
  line_items?: { quantity?: string | number | null; rate?: string | number | null; gst_tax_rate?: unknown }[] | null;
};

// The list sends an id; a bill's own page may nest it.
const idOf = (ref: Ref) => (ref == null ? undefined : String(typeof ref === "object" ? ref.id : ref));

export const billOnFile = (row: BillRow): BillOnFile => ({
  id: String(row.id), number: row.invoice_number ?? "", date: row.invoice_date ?? "", party: row.party_name || row.customer_name || "",
  total: row.total_amount == null ? undefined : String(row.total_amount), customer: idOf(row.customer), business: idOf(row.business),
  type: row.type_of_invoice ? row.type_of_invoice.toLowerCase() : undefined,
  paymentMode: row.payment_mode == null ? undefined : row.payment_mode,
  placeOfSupply: row.place_of_supply === undefined ? undefined : row.place_of_supply ?? "",
  igst: typeof row.is_igst_applicable === "boolean" ? row.is_igst_applicable : undefined,
  lines: Array.isArray(row.line_items)
    ? row.line_items.map((l) => ({ qty: Number(l.quantity), rate: Number(l.rate), gstRate: rateToPercent(l.gst_tax_rate) }))
    : undefined,
});

/** A date as the server words it: 14-09-2026. */
export const dayWords = (date: string) => {
  const [y, m, d] = date.split("-");
  return d && m && y ? `${d}-${m}-${y}` : date;
};

/** "bill 81 of 14-09-2026 for Patel Diamonds, ₹61,800.00": a bill on file named, with its total when it carries one. */
export const billWords = (bill: BillOnFile) =>
  `bill ${bill.number} of ${dayWords(bill.date)} for ${bill.party}${bill.total !== undefined ? `, ${formatMoney(Number(bill.total))}` : ""}`;

/** "Already saved: bill 81 of 14-09-2026 for Patel Diamonds." (contract §6), the date as the server words it. */
export function onFileWords(bill: BillOnFile): string {
  return `Already saved: bill ${bill.number} of ${dayWords(bill.date)} for ${bill.party}.`;
}

/**
 * What the form, or a bill's device copy, holds of the bill, worked out alike for both (DR2-2): the place of supply as
 * the save sends it ("" for a purchase), and each line's figures.
 */
export type BillHeld = {
  number: string; date: string; customerId: string; total?: number; party?: string;
  business?: string; type?: string; paymentMode?: string; placeOfSupply?: string; igst?: boolean; lines?: BillLine[];
};

/**
 * What differs between the bill on file and what the form or its copy holds (CHECK-2's fixes, DESIGN.md §1, §9b DR2-2;
 * the code review's CF-4), each said with both sides where they can be: the firm, the kind, the date, the customer, the
 * payment, the place of supply and the tax heads, the total to the paisa, and the lines (quantity, rate, GST rate) as a
 * set; the number too unless `byNumber` is false (a number only suggested, RV-1). A field either side lacks isn't shown
 * to match, so it is named: nothing is dropped on a guess.
 */
export function whatDiffers(bill: BillOnFile, held: BillHeld, byNumber = true): string[] {
  const paise = (n: string | number) => Math.round(Number(n) * 100);
  const same = <T,>(a: T | undefined, b: T | undefined) => a !== undefined && b !== undefined && a === b;
  const mode = (m: string | undefined) => (m === undefined ? undefined : m.trim().toLowerCase());
  const said = (v: string | undefined) => (v === undefined ? "not known" : v || "not recorded");
  const heads = (igst: boolean | undefined) => (igst === undefined ? "not known" : igst ? "IGST" : "CGST + SGST");
  const key = (l: BillLine) => `${Math.round(l.qty * 1000)}|${paise(l.rate)}|${Math.round(l.gstRate * 100)}`;
  const out: string[] = [];
  if (byNumber && bill.number !== held.number.trim()) out.push(`the number (${bill.number} on file, ${held.number.trim() || "none"} here)`);
  if (bill.date !== held.date) out.push(`the date (${dayWords(bill.date)} on file, ${dayWords(held.date)} here)`);
  if (!same(bill.customer, String(held.customerId))) out.push(held.party ? `the buyer (${bill.party || "not known"} on file, ${held.party} here)` : "the buyer");
  if (!same(bill.business, held.business)) out.push("the firm");
  if (!same(bill.type, held.type?.toLowerCase())) out.push("the kind of bill");
  if (!same(mode(bill.paymentMode), mode(held.paymentMode))) out.push(`the payment (${said(mode(bill.paymentMode))} on file, ${said(mode(held.paymentMode))} here)`);
  if (!same(bill.placeOfSupply, held.placeOfSupply)) out.push("the place of supply");
  if (!same(bill.igst, held.igst)) out.push(`the tax heads (${heads(bill.igst)} on file, ${heads(held.igst)} here)`);
  if (bill.total === undefined || held.total === undefined || paise(bill.total) !== paise(held.total)) {
    out.push(`the total (${bill.total === undefined ? "not known" : formatMoney(Number(bill.total))} on file, ${held.total === undefined ? "not kept" : formatMoney(held.total)} here)`);
  }
  if (!bill.lines || !held.lines) out.push("the lines (not known)");
  else if (bill.lines.length !== held.lines.length) out.push(`the lines (${bill.lines.length} on file, ${held.lines.length} here)`);
  else {
    const theirs = bill.lines.map(key).sort();
    const ours = held.lines.map(key).sort();
    if (!theirs.every((k, i) => k === ours[i])) out.push("a line's quantity, rate or GST rate");
  }
  return out;
}

/** Whether the bill on file holds all of what the form or its copy holds: only then may the typing be dropped (§1). */
export const holdsTyping = (bill: BillOnFile, held: BillHeld, byNumber = true) => whatDiffers(bill, held, byNumber).length === 0;

/** The bill whole, with its lines, as its own page has it: the look-up's row carries none (DR2-2). Throws when it can't be had. */
export async function withLines(bill: BillOnFile): Promise<BillOnFile> {
  if (bill.lines) return bill;
  const { data } = await api.get(`invoices/${encodeURIComponent(bill.id)}/`, { timeout: LOOKUP_TIME_LIMIT_MS });
  if (!data || !Array.isArray(data.line_items)) throw new Error("The bill couldn't be read.");
  return billOnFile(data);
}

/** The key a choice of "Save as a new bill" gives (the features' 10.3): derived, so two places choosing it meet again. */
export const keyBeside = (key: string) => (isIntentKey(`${key}-n`) ? `${key}-n` : newIntentKey());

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

/** Whether this tab has a create of the bill with `key` on its way (CHECK-2's DR2-8). */
export const isSending = (key: string) => sending.has(key);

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

/** Whether the device copy at `storageKey` is still the copy of the bill with `intentKey` (W-11). */
export function isCopyOf(storageKey: string, intentKey: string): boolean {
  try {
    return JSON.parse(localStorage.getItem(storageKey) ?? "null")?.intentKey === intentKey;
  } catch {
    return false; // Unreadable or blocked.
  }
}

/** Removes the device copy at `storageKey` only while it is still the copy of the bill with `intentKey` (W-11). */
export function dropDeviceCopy(storageKey: string, intentKey: string) {
  try {
    if (isCopyOf(storageKey, intentKey)) localStorage.removeItem(storageKey);
  } catch {
    // Blocked: nothing to remove.
  }
}
