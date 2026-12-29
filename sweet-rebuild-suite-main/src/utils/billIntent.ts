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

/**
 * The key typing takes on a choice made from another key (CHECK-2's fixes, 10.3): Save as a new bill, challan or note
 * ("n"), Save as a new draft of a deleted draft ("d"). Derived, not random: two places making the same choice from one
 * key (a draft open in three places) meet on one key, and the second is told of the first's record, never booking one
 * sale twice unnamed. Past the server's 64 characters (14 steps from a 36-character key, never met), a new key.
 */
export const derivedKey = (key: string, choice: "n" | "d"): string => {
  const next = `${key}-${choice}`;
  return isIntentKey(next) ? next : newIntentKey();
};

/** How long a bill's create waits for its answer (W-7): a phone that lost its line showed "Saving…" for good. */
export const SAVE_TIME_LIMIT_MS = 45_000;
const LOOKUP_TIME_LIMIT_MS = 20_000;

/**
 * A bill's line as a create sends it and as the server keeps it: the bill form's `line_items` and Add Inward Bill's
 * `lines` name its fields alike (CHECK-3's C3-1). Read loosely: a line written before a field was kept lacks it.
 */
export type BillLine = Record<string, unknown>;

// A line's worked-out money: the same words for each of its four fields.
const WORKED_OUT = "worked out from the line's quantity, rate and GST rate and the bill's tax heads, each compared; the server "
  + "works the money out again, and the bill's total is compared to the paisa";

/**
 * Each field a sent line carries: compared with the line on file (true), or left out on purpose, with why (CHECK-3's
 * C3-1: the product, HSN and unit were left out unsaid, and a correction to them was dropped as "Already saved"). A
 * field a line gains that is neither is named as differing, never taken as held; billIntent.test.ts fails on it too.
 */
export const LINE_FIELDS: Record<string, true | string> = {
  product_name: true, hsn_code: true, unit: true, quantity: true, rate: true, gst_tax_rate: true,
  cgst: WORKED_OUT, sgst: WORKED_OUT, igst: WORKED_OUT, amount: WORKED_OUT,
};

// Each compared field as the server keeps it (services/line_items.py build_line_items), so a line saved as typed holds:
// a name cut at 255 characters, a blank one "Item"; a blank HSN ""; a unit as the server spells it (UNIT_ALIASES), its
// case and a trailing dot not counted;
// a quantity and a rate to the 3 places the server keeps, a GST rate as the 4-place fraction it stores.
// A figure to `places`, rounded on its decimal text half away from zero, as Postgres's numeric column keeps it: through
// floats, 2.0035 × 1000 rounds to 2003 where the column keeps 2.004 (the helper's places3 on Add Inward Bill).
export const figure = (places: number) => (v: unknown): string | null => {
  if (v === null || v === undefined || (typeof v === "string" && v.trim() === "")) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const parts = /^(-?)(\d*)(?:\.(\d*))?$/.exec(String(v).trim());
  if (!parts) return String(Math.round(n * 10 ** places)); // 1e-7 and the like: no decimal text to round
  const [, sign, whole, frac = ""] = parts;
  const units = Number(`${whole || "0"}${frac.padEnd(places, "0").slice(0, places)}`) + (Number(frac[places] ?? 0) >= 5 ? 1 : 0);
  return `${sign && units ? "-" : ""}${units}`;
};
// The server's unit spellings (billing/constants.py UNIT_ALIASES, a mirror: billIntent.test.ts reads that file and fails
// when the two part). A duplicated old bill's line can carry "Cts" or "Gram", which the server keeps as "ct" and "gms"
// (the scoped review's C3R-7).
export const UNIT_ALIASES: Record<string, string> = {
  ...Object.fromEntries(["gms", "g", "kg", "pcs", "unit", "nos", "mtr", "ltr", "ml", "box", "pair", "ct", "oz", "tola", "set", "dozen"].map((u) => [u, u])),
  gm: "gms", gram: "gms", grams: "gms", grm: "gms", grms: "gms",
  carat: "ct", carats: "ct", cts: "ct", crt: "ct",
  no: "nos", number: "nos", numbers: "nos",
  pc: "pcs", piece: "pcs", pieces: "pcs",
  kgs: "kg", kilogram: "kg", kilograms: "kg",
  tolas: "tola", pairs: "pair", prs: "pair", sets: "set", doz: "dozen", dzn: "dozen",
  gr: "gms", units: "unit", u: "unit", ounce: "oz", ounces: "oz", ozs: "oz",
  meter: "mtr", meters: "mtr", metre: "mtr", metres: "mtr",
  litre: "ltr", litres: "ltr", liter: "ltr", liters: "ltr",
};
const SHAPED: Record<string, (v: unknown) => string | null> = {
  product_name: (v) => Array.from(String(v ?? "")).slice(0, 255).join("") || "Item",
  hsn_code: (v) => String(v ?? ""),
  // As known_unit spells it, else as given (cut at 20), its case and a trailing dot not counted.
  unit: (v) => {
    const given = String(v ?? "").trim().toLowerCase().replace(/\.+$/, "");
    return UNIT_ALIASES[given] ?? given.slice(0, 20);
  },
  quantity: figure(3), rate: figure(3), gst_tax_rate: figure(4),
};
const LINE_WORDS: Record<string, string> = {
  product_name: "product", hsn_code: "HSN", unit: "unit", quantity: "quantity", rate: "rate", gst_tax_rate: "GST rate",
};
const COMPARED_LINE = Object.keys(SHAPED);
const shapedLine = (l: BillLine) => COMPARED_LINE.map((f) => SHAPED[f](l?.[f]));
const lineKeyOf = (l: BillLine) => {
  const parts = shapedLine(l);
  return parts.includes(null) ? null : JSON.stringify(parts);
};
// A value as said in the words: as each side has it (a blank name as none, not the server's "Item"), a rate as money
// to the third place where it has one, a GST rate as a percent.
const lineValueWords = (f: string, v: unknown) => {
  if (SHAPED[f](v) === null) return "not known";
  if (f === "gst_tax_rate") return `${rateToPercent(v)}%`;
  if (f === "quantity") return String(Number(v));
  if (f === "rate") {
    const n = Number(v);
    return Math.round(n * 1000) % 10 === 0 ? formatMoney(n) : `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 3, maximumFractionDigits: 3 })}`;
  }
  return String(v ?? "").trim() || "none";
};

/**
 * What differs between the lines on file and the lines sent, as a set (the server's lines come in no set order), each
 * said: a line's product, HSN, unit, quantity, rate or GST rate, with both sides when each bill has one line. Lines
 * either side lacks, a figure either side lacks, or a field neither compared nor left out (LINE_FIELDS) differ.
 */
export function linesDiffer(onFile: BillLine[] | undefined, sent: BillLine[] | undefined): string[] {
  if (!onFile || !sent) return ["the lines (not known)"];
  if (onFile.length !== sent.length) return [`the lines (${onFile.length} on file, ${sent.length} here)`];
  const unknown = [...new Set(sent.flatMap((l) => Object.keys(l ?? {}).filter((k) => !(k in LINE_FIELDS))))];
  const out = unknown.map((k) => `a line's ${k} (not compared)`);
  const theirs = onFile.map(lineKeyOf);
  const ours = sent.map(lineKeyOf);
  if (theirs.includes(null) || ours.includes(null)) return [...out, "a line's figures (not known)"];
  if ([...theirs].sort().join("\n") === [...ours].sort().join("\n")) return out;
  // Which fields: those whose values, as a set, differ; a swap between lines is the lines' figures.
  const each = (ls: BillLine[], i: number) => ls.map((l) => shapedLine(l)[i]).sort().join("\n");
  const fields = COMPARED_LINE.filter((_, i) => each(onFile, i) !== each(sent, i));
  if (!fields.length) return [...out, "the lines' figures (the same figures, on other lines)"];
  if (onFile.length === 1) {
    return [...out, ...fields.map((f) => `the line's ${LINE_WORDS[f]} (${lineValueWords(f, onFile[0][f])} on file, ${lineValueWords(f, sent[0][f])} here)`)];
  }
  const named = fields.map((f) => LINE_WORDS[f]);
  return [...out, `a line's ${named.length > 1 ? `${named.slice(0, -1).join(", ")} or ${named[named.length - 1]}` : named[0]}`];
}

/**
 * A bill on file, as the shop names it, with what it holds to set against the form (review R1-1; CHECK-2's DR2-2): its
 * total as the server stores it, its customer's and firm's ids, its kind, payment, place of supply and tax heads, and
 * its lines when the answer carries them. A field the answer doesn't carry is undefined.
 */
export type BillOnFile = {
  id: string; number: string; date: string; party: string; total?: string; customer?: string;
  business?: string; type?: string; paymentMode?: string; placeOfSupply?: string; igst?: boolean; lines?: BillLine[];
  // The firm's name, for the words (CHECK-3's "the firm" naming neither).
  firm?: string;
  // When it was last changed, if a minute or more after it was saved (an edit, CHECK-4's C4-1): from the server's own two
  // times, so no device's clock is set against the server's. Only said, never decided by.
  changedAt?: string;
};

type Ref = string | number | { id: string | number; name?: string } | null | undefined;
type BillRow = {
  id: string | number; invoice_number?: string; invoice_date?: string; party_name?: string | null; customer_name?: string | null;
  total_amount?: string | number | null; customer?: Ref; business?: Ref; business_name?: string | null; type_of_invoice?: string | null;
  payment_mode?: string | null; place_of_supply?: string | null; is_igst_applicable?: boolean | null;
  line_items?: BillLine[] | null; created_at?: string | null; updated_at?: string | null;
};

// A bill's last change, when a minute or more after its saving: the save itself moves updated_at a moment after.
const CHANGED_AFTER_MS = 60_000;
const changedAt = (row: BillRow) => {
  const made = Date.parse(String(row.created_at ?? ""));
  const changed = Date.parse(String(row.updated_at ?? ""));
  return changed - made >= CHANGED_AFTER_MS ? String(row.updated_at) : undefined;
};

// The list sends an id; a bill's own page may nest it.
const idOf = (ref: Ref) => (ref == null ? undefined : String(typeof ref === "object" ? ref.id : ref));

export const billOnFile = (row: BillRow): BillOnFile => ({
  id: String(row.id), number: row.invoice_number ?? "", date: row.invoice_date ?? "", party: row.party_name || row.customer_name || "",
  total: row.total_amount == null ? undefined : String(row.total_amount), customer: idOf(row.customer), business: idOf(row.business),
  firm: row.business_name || (typeof row.business === "object" && row.business?.name) || undefined,
  type: row.type_of_invoice ? row.type_of_invoice.toLowerCase() : undefined,
  paymentMode: row.payment_mode == null ? undefined : row.payment_mode,
  placeOfSupply: row.place_of_supply === undefined ? undefined : row.place_of_supply ?? "",
  igst: typeof row.is_igst_applicable === "boolean" ? row.is_igst_applicable : undefined,
  // Each line's compared fields as the server keeps them (C3-1).
  lines: Array.isArray(row.line_items)
    ? row.line_items.map((l) => Object.fromEntries(COMPARED_LINE.map((f) => [f, l?.[f]])))
    : undefined,
  changedAt: changedAt(row),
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
 * What the form, or a bill's device copy, holds of the bill, read from the create it sends (heldFromBody): the place of
 * supply as the save sends it ("" for a purchase), and each line as sent. `unknown`: the fields the create carries
 * that are neither compared nor left out (BODY_FIELDS), each named as differing.
 */
export type BillHeld = {
  number: string; date: string; customerId: string; total?: number; party?: string;
  business?: string; type?: string; paymentMode?: string; placeOfSupply?: string; igst?: boolean; lines?: BillLine[];
  unknown?: string[]; firm?: string;
};

/**
 * Each field the bill form's create carries (utils/invoiceBody.ts invoiceCreateBody): compared with the bill on file (true),
 * or left out on purpose, with why (CHECK-3's C3-1). A field the create gains that is neither is named as differing,
 * never taken as held; billIntent.test.ts fails on it too.
 */
export const BODY_FIELDS: Record<string, true | string> = {
  invoice_number: true, invoice_date: true, customer: true, business: true, type_of_invoice: true, payment_mode: true,
  place_of_supply: true, total_amount: true, line_items: true,
  intent_key: "the key the bill on file was found under: the same, by how it was found",
  override_warnings: "the person's choice to record a purchase over the server's duplicate warning: not on the bill",
  // The features' (CHECK-3's fixes): what the bill is made from, not what it holds.
  draft_id: "the saved draft the bill is made from, removed with it: which draft the bill takes, not what the bill holds",
  draft_version: "the version of that draft the form holds, checked by the server (S3): not on the bill",
  draft_own: "whether a draft under the key may be this form's own lost Save draft (10.3): which draft the bill takes, not what it holds",
  // Not compared: the server sends no bill's pieces back (InvoiceSerializer), so it could only differ, sending a bill
  // saved as typed toward Save as a new bill.
  challan_lines: "the challan pieces the bill takes, each the line that carries it: its product, HSN, unit, weight and rate are the line's, each compared",
};

/** What a create holds of its bill, read from its body (C3-1), with the party's name and the tax heads beside it. */
export function heldFromBody(body: Record<string, unknown>, beside: { party?: string; igst?: boolean; firm?: string } = {}): BillHeld {
  const text = (v: unknown) => (v === undefined || v === null ? undefined : String(v));
  return {
    number: String(body.invoice_number ?? ""), date: String(body.invoice_date ?? ""), customerId: String(body.customer ?? ""),
    business: text(body.business), type: text(body.type_of_invoice), paymentMode: text(body.payment_mode),
    placeOfSupply: text(body.place_of_supply), total: typeof body.total_amount === "number" ? body.total_amount : undefined,
    lines: Array.isArray(body.line_items) ? body.line_items : [],
    unknown: Object.keys(body).filter((k) => !(k in BODY_FIELDS)),
    ...beside,
  };
}

/**
 * What differs between the bill on file and what the form or its copy holds (CHECK-2's fixes, DESIGN.md §1, §9b DR2-2;
 * the code review's CF-4), each said with both sides where they can be: every field its create sends (BODY_FIELDS),
 * that is the firm, the kind, the date, the customer, the payment, the place of supply, the total to the paisa and the
 * lines as a set (linesDiffer: each line's product, HSN, unit, quantity, rate and GST rate, CHECK-3's C3-1), and the tax
 * heads; the number too unless `byNumber` is false (a number only suggested, RV-1). A field either side lacks isn't
 * shown to match, so it is named: nothing is dropped on a guess.
 */
export function whatDiffers(bill: BillOnFile, held: BillHeld, byNumber = true): string[] {
  const paise = (n: string | number) => Math.round(Number(n) * 100);
  const same = <T,>(a: T | undefined, b: T | undefined) => a !== undefined && b !== undefined && a === b;
  const mode = (m: string | undefined) => (m === undefined ? undefined : m.trim().toLowerCase());
  const said = (v: string | undefined) => (v === undefined ? "not known" : v || "not recorded");
  const heads = (igst: boolean | undefined) => (igst === undefined ? "not known" : igst ? "IGST" : "CGST + SGST");
  const out: string[] = (held.unknown ?? []).map((k) => `the ${k} (not compared)`);
  if (byNumber && bill.number !== held.number.trim()) out.push(`the number (${bill.number} on file, ${held.number.trim() || "none"} here)`);
  if (bill.date !== held.date) out.push(`the date (${dayWords(bill.date)} on file, ${dayWords(held.date)} here)`);
  if (!same(bill.customer, String(held.customerId))) out.push(held.party ? `the buyer (${bill.party || "not known"} on file, ${held.party} here)` : "the buyer");
  if (!same(bill.business, held.business)) {
    out.push(bill.firm ? `the firm (${bill.firm} on file${held.firm ? `, ${held.firm} here` : ""})` : "the firm");
  }
  if (!same(bill.type, held.type?.toLowerCase())) out.push("the kind of bill");
  if (!same(mode(bill.paymentMode), mode(held.paymentMode))) out.push(`the payment (${said(mode(bill.paymentMode))} on file, ${said(mode(held.paymentMode))} here)`);
  if (!same(bill.placeOfSupply, held.placeOfSupply)) out.push("the place of supply");
  if (!same(bill.igst, held.igst)) out.push(`the tax heads (${heads(bill.igst)} on file, ${heads(held.igst)} here)`);
  if (bill.total === undefined || held.total === undefined || paise(bill.total) !== paise(held.total)) {
    out.push(`the total (${bill.total === undefined ? "not known" : formatMoney(Number(bill.total))} on file, ${held.total === undefined ? "not kept" : formatMoney(held.total)} here)`);
  }
  out.push(...linesDiffer(bill.lines, held.lines));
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
