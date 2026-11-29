/**
 * The rules of the bills' table (board 3; A-32, A-17): where each bill stands, what it needs in the board's words,
 * which are ready to create in one go, the chips, and "Set for all" and "Apply" on the bills shown. Create All said
 * "Created 7, 17 failed — Review the failed entries above", its reasons inside 24 cards about 21 screens long.
 */
import { billFirm, type FileEntry, type LineItem } from "./aiImportEntry";
import { bookedAmount, bookedTax, gstinMisread, halfRateWords, linesWithoutRate, pickProductWords, taxDiffers, totalDiffers } from "./aiImportLine";
import { percentToRate } from "./gstRate";
import { formatMoney, round2 } from "./money";
import { pluralize } from "./utils";

export type RowState = "reading" | "creating" | "created" | "onFile" | "notRead" | "check" | "ready";
/** A "What to check" chip's colour: red a failure, amber something to look at, teal on file, green created. */
export type Tint = "red" | "amber" | "teal" | "green" | "none";
export type Check = { words: string; tint: Tint };
export type Patch = { id: string; patch: Partial<FileEntry> };
/** Board 3's filters: "Needs a look", "All", "Ready", "On file". */
export type Filter = "check" | "all" | "ready" | "onFile";

/**
 * Where a bill stands: being read, being created, created, on file, not read, needing a look, or ready to create. On
 * file is Create's answer ("duplicate"), or a bill read as one on file, still to review: its number may be misread
 * (bill 58 read as 53), and its own Create says whether it is that bill (review of P2-G5a, I-1).
 */
export function rowState(entry: FileEntry): RowState {
  if (entry.status === "pending" || entry.status === "processing") return "reading";
  if (entry.status === "created") return "created";
  if (entry.status === "duplicate") return "onFile";
  if (entry.status === "error") return "notRead";
  if (entry.creating) return "creating";
  if (entry.onFile) return "onFile";
  return isReady(entry) ? "ready" : "check";
}

/**
 * Whether a bill can be created with the rest in one go: all that its own Create refuses without is there (a firm,
 * Sale or Purchase, its date, a rate on every line: createOne's checks), no create of it was refused, and nothing a
 * person must see differs from the bill: its tax (A-01), its total (A-06), the other party's GSTIN (A-11). Nor a rate at
 * half a slab with no tax or total read to check it (rerun NEW 2). Tax warnings never stop it. Create All sent the bills it now leaves, and failed them on their cards. Nor a bill read as one on
 * file: only its own Create can tell whether it is that bill, so no count of ready bills takes it either (review of
 * P2-G5a, I-1).
 */
export function isReady(entry: FileEntry): boolean {
  const ex = entry.extracted;
  return entry.status === "ready" && !entry.creating && !entry.onFile && !!ex && !!billFirm(entry) && entry.typeConfirmed
    && !!ex.invoice_date && !linesWithoutRate(ex.line_items) && !pickProductWords(ex.line_items) && !entry.errorMsg
    && !taxDiffers(ex, entry.type) && !totalDiffers(ex, entry.type) && !halfRateWords(ex) && !gstinMisread(ex);
}

/** The lines' total as the server stores them, to the paisa: board 3's "Worked out". */
export function workedOut(entry: FileEntry): number {
  return round2((entry.extracted?.line_items || []).reduce((s, li) => s + bookedAmount(li, entry.type), 0));
}

/** A reason in the middle of a sentence: its first letter lower-cased, unless its first word is in capitals ("PDF"). */
function midSentence(text: string): string {
  const first = /^[A-Za-z]+/.exec(text)?.[0] || "";
  return first.length > 1 && first === first.toUpperCase() ? text : text.charAt(0).toLowerCase() + text.slice(1);
}

/**
 * How far the tax booked is from the bill's: the whole tax, or, where the two add up but the bill's CGST and SGST
 * aren't alike (half of it unread, review of P2-G1, M2c), how far each booked half is from the bill's.
 */
function taxGap(ex: { line_items: LineItem[]; cgst_total?: number | null; sgst_total?: number | null; igst_total?: number | null },
  type: "inward" | "outward"): number {
  const cgst = ex.cgst_total || 0, sgst = ex.sgst_total || 0, igst = ex.igst_total || 0;
  const booked = ex.line_items.reduce((s, li) => s + bookedTax(li, type), 0);
  const gap = Math.abs(cgst + sgst + igst - booked);
  return round2(gap > 1 ? gap : Math.abs(cgst - sgst) / 2);
}

/**
 * What a bill needs, in board 3's words, the first that applies: a failed read or create (the server's own words,
 * A-17), then what its Create needs, then what differs from the bill. A bill ready to create shows its first tax
 * warning as a note, or nothing.
 */
export function whatToCheck(entry: FileEntry, warnings: Array<{ title: string }> = []): Check {
  const state = rowState(entry);
  if (state === "reading") return { words: "Reading…", tint: "none" };
  if (state === "creating") return { words: "Creating…", tint: "none" };
  if (state === "created") return { words: "Created", tint: "green" };
  // The server's "Bill J-28 of 14-09-2026 is already on file." when it said so at the read (the bill still to review,
  // I-1), and after; none when it was at Create.
  if (state === "onFile") return { words: entry.onFile || "On file already", tint: "teal" };
  if (state === "notRead") return { words: entry.errorMsg ? `Not read: ${midSentence(entry.errorMsg)}` : "Not read", tint: "red" };
  if (entry.errorMsg) return { words: `Not created: ${entry.errorMsg}`, tint: "red" };
  const ex = entry.extracted!;
  const look = (words: string): Check => ({ words, tint: "amber" });
  // Found on the bill and un-picked on its card, it isn't that neither GSTIN is ours (review R4-3); nor when two or more
  // of our firms share it, the bill naming none of them (RR-6).
  const shared = entry.sharedFirms?.length || 0;
  if (!billFirm(entry)) {
    return look(entry.matchedBusiness ? "No firm: pick one"
      : shared ? `No firm: ${shared === 2 ? "two" : shared} of your firms have its GSTIN` : "No firm: neither GSTIN is one of ours");
  }
  if (!entry.typeConfirmed) return look("Pick Sale or Purchase");
  if (!ex.invoice_date) return look(ex.invoice_date_as_read ? `No date: read as "${ex.invoice_date_as_read}"` : "No date read");
  const unrated = linesWithoutRate(ex.line_items);
  if (unrated) return look(`${pluralize(unrated, "line")} ${unrated === 1 ? "has" : "have"} no GST rate`);
  if (pickProductWords(ex.line_items)) return look(pickProductWords(ex.line_items));
  if (totalDiffers(ex, entry.type)) {
    return look(`Total differs from the bill by ${asPrinted(Math.abs(workedOut(entry) - (Number(ex.total_amount) || 0)))}`);
  }
  if (taxDiffers(ex, entry.type)) return look(`Tax differs from the bill by ${asPrinted(taxGap(ex, entry.type))}`);
  if (halfRateWords(ex)) return look(halfRateWords(ex));
  if (gstinMisread(ex)) return look(`${entry.type === "outward" ? "Buyer" : "Supplier"} GSTIN fails its check digit`);
  return warnings.length ? look(warnings[0].title) : { words: "", tint: "none" };
}

/** The bills in each state: with those under way and those created, they add up to every bill. */
export function counts(entries: FileEntry[]): Record<RowState, number> {
  const n: Record<RowState, number> = { reading: 0, creating: 0, created: 0, onFile: 0, notRead: 0, check: 0, ready: 0 };
  for (const e of entries) n[rowState(e)] += 1;
  return n;
}

/** Whether a filter shows a bill. "Needs a look" shows the ones not read too: both need a person (board 3's Retry row). */
export function inFilter(filter: Filter, state: RowState): boolean {
  if (filter === "all") return true;
  if (filter === "check") return state === "check" || state === "notRead";
  return state === filter;
}

/** A bill "Set for all" and "Apply" can change: read, and not being created, created or on file (read as one too: I-1). */
const changeable = (e: FileEntry) => e.status === "ready" && !e.creating && !e.onFile && !!e.extracted;

/**
 * "Set for all": the firm and type for the bills shown that have none, neither found on the bill nor picked. Board 3's
 * own row 0098 (AARAV JEWELLERS, a sale) is among them: overwritten, a sale read with our firm as seller would be booked
 * as a purchase from its buyer. A bill between our firms keeps its firm, locked (A-13). The type only once one is
 * picked: a press meant for the firm made each no-firm bill a purchase (R4's S-3, the user's choice over board 3).
 */
export function setForAll(entries: FileEntry[], shown: Set<string>, firmId: string, type: "inward" | "outward" | ""): Patch[] {
  const patches: Patch[] = [];
  for (const e of entries) {
    if (!shown.has(e.id) || !changeable(e) || e.interFirm) continue;
    const patch: Partial<FileEntry> = {};
    if (!billFirm(e) && firmId) patch.businessOverrideId = firmId;
    if (!e.typeConfirmed && type) Object.assign(patch, { type, typeConfirmed: true });
    if (Object.keys(patch).length) patches.push({ id: e.id, patch });
  }
  return patches;
}

/** Lines the reader gave no rate; a picked 0% is a rate. */
const unrated = (li: LineItem) => li.gst_tax_rate === null || li.gst_tax_rate === undefined;

/** "Apply": the slab picked on each line with no rate, on the bills shown. */
export function applyRate(entries: FileEntry[], shown: Set<string>, slab: number): Patch[] {
  const rate = percentToRate(slab);
  return entries.filter((e) => shown.has(e.id) && changeable(e) && e.extracted!.line_items.some(unrated)).map((e) => ({
    id: e.id,
    patch: { extracted: { ...e.extracted!, line_items: e.extracted!.line_items.map((li) => (unrated(li) ? { ...li, gst_tax_rate: rate } : li)) } },
  }));
}

/** "N lines with no rate": on the bills shown that Apply can change. */
export function linesToRate(entries: FileEntry[], shown: Set<string>): number {
  return entries.reduce((n, e) => n + (shown.has(e.id) && changeable(e) ? linesWithoutRate(e.extracted!.line_items) : 0), 0);
}

/** A total as a bill prints it: ₹1,06,090 in whole rupees, ₹2,16,299.60 with its paise. */
export function asPrinted(n: number): string {
  return formatMoney(n, { paise: !Number.isInteger(round2(n)) });
}

/** A read date as board 3 prints it, "11-09-2026", from its text: a Date made of "2026-09-11" is UTC's, not IST's. */
export function ddmmyyyy(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  return m ? `${m[3]}-${m[2]}-${m[1]}` : iso || "";
}
