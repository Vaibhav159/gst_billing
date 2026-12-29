/**
 * Invoice PDF file names (UX2). Every PDF was saved as "<invoice number>.pdf",
 * and #1 exists in all three firms and in every year: a ZIP of #1 from three
 * firms held a single 1.pdf (JSZip overwrites a name it already has) while
 * the toast said "3 PDFs downloaded as ZIP", and single downloads of "30.pdf"
 * overwrote each other in the Downloads folder.
 *
 * Since 29 Nov 2026 the party comes first, as the owner files and sends bills by
 * customer (the user's pick: "Customer, number, firm, year"), the same for a bill
 * downloaded alone and in a ZIP: "Ramesh-Soni_30_LODHA_2026-27.pdf".
 */
import type { PrintKind } from "@/utils/printDocument";

type Named = {
  invoiceNumber?: string; invoice_date?: string; businessName?: string; customerName?: string; party?: { name?: string | null };
  type?: string;
};
type Firm = { name?: string | null; invoice_prefix?: string | null } | null | undefined;
type Party = { name?: string | null } | null | undefined;

/**
 * A piece of a file name. Letters, combining marks (a Devanagari vowel sign
 * or virama is one) and digits of any script, ".", "_" and "-" stay; any run
 * of anything else (spaces, "/", ":", brackets, control characters) becomes
 * one "-", which every file system and share sheet takes. What the PDF doesn't
 * show goes without a "-" (the scoped review's PN-1): an emoji's presentation
 * selector or keycap, which are marks, and the joiners. Cut to `max` (`cut`).
 */
function safe(part: string, max: number): string {
  const trim = (s: string) => s.replace(/^[-.]+|[-.]+$/g, "");
  return trim(cut(trim(part.replace(/\u200C|\u200D|\u20E3|[\uFE00-\uFE0F]/g, "").replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-")), max));
}

// Intl.Segmenter, which this project's ES2020 lib doesn't type: every browser of the last few years has it.
type Graphemes = new (locale?: string, options?: { granularity: "grapheme" }) => { segment(text: string): Iterable<{ segment: string }> };
const Segmenter = (Intl as unknown as { Segmenter?: Graphemes }).Segmenter;

/**
 * At most `max` UTF-16 units, as before, but never inside a character or a word (PN-2): cut by units, it split a
 * conjunct ("श्री" to "श्") and could halve a surrogate pair, which a ZIP writes as broken UTF-8. The cut goes back to
 * the last "-" when it falls inside a word; a word longer than `max` is cut between characters (by code point where
 * the browser has no Segmenter).
 */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const pieces = Segmenter ? Array.from(new Segmenter(undefined, { granularity: "grapheme" }).segment(text), (p) => p.segment) : Array.from(text);
  let kept = "";
  for (const piece of pieces) {
    if (kept.length + piece.length > max) break;
    kept += piece;
  }
  const wordStart = kept.lastIndexOf("-");
  return text[kept.length] !== "-" && wordStart > 0 ? kept.slice(0, wordStart) : kept;
}

/** "2026-27" for "2026-05-01": April to March, read off the string (no Date, no timezone). */
export function fyOf(isoDate?: string): string {
  const [y, m] = (isoDate || "").split("-").map(Number);
  if (!y || !m) return "";
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String(start + 1).slice(2)}`;
}

/**
 * "Ramesh-Soni_30_LODHA_2026-27.pdf": the party, the number, the firm (its
 * invoice prefix when it has one) and the financial year.
 * - The party is the one the PDF is made out to: `party`, the caller's (billedTo: the bill's copy over the record),
 *   else the bill's own copy (B-27), else its customer's name. A purchase's is its supplier. Cut at 40; with no name
 *   on the bill, the part is left out.
 * - A number of ours that already carries the prefix and the year ("SGJ/2026-27/108") stands with the party alone:
 *   "Ramesh-Soni_SGJ-2026-27-108.pdf". A purchase's number is its supplier's, so it never does.
 * - A challan's or credit note's number carries its DC/ or CN/. A practice bill is no firm's, year's or party's:
 *   "PRACTICE-3.pdf".
 */
export function invoicePdfName(inv: Named, firm?: Firm, { kind, party }: { kind?: PrintKind; party?: Party } = {}): string {
  const number = safe(inv.invoiceNumber || "", 60) || "invoice";
  if (kind === "practice") return `${number}.pdf`;
  // "_" parts the name's pieces, so a party's own is a space (PN-3).
  const who = safe((party?.name || inv.party?.name || inv.customerName || "").replace(/_/g, " "), 40);
  const firmPart = safe(firm?.invoice_prefix || firm?.name || inv.businessName || "", 40);
  const fy = fyOf(inv.invoice_date);
  // Only our own numbers: a purchase's is the supplier's, which may start with our prefix by chance (PN-5).
  const saysItAll = inv.type !== "INWARD" && !!firmPart && !!fy && number.toUpperCase().startsWith(firmPart.toUpperCase()) && number.includes(fy);
  return `${[who, number, ...(saysItAll ? [] : [firmPart, fy])].filter(Boolean).join("_")}.pdf`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * "FY2026-27" for 1 April to 31 March; "Sep-2026" for a whole month; "14-Sep-2026" for one day (review S-2); else
 * "01-Sep-2026_to_15-Sep-2026". No dates is a list of every year: "All-years" (P1-b).
 */
function periodPart(start: string | undefined, end: string | undefined): string {
  if (!start || !end) return "All-years";
  const [sy, sm, sd] = start.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  if (sm === 4 && sd === 1 && em === 3 && ed === 31 && ey === sy + 1) return `FY${fyOf(start)}`;
  // The last day of the month: day 0 of the next.
  if (sy === ey && sm === em && sd === 1 && ed === new Date(ey, em, 0).getDate()) return `${MONTHS[sm - 1]}-${sy}`;
  const day = (y: number, m: number, d: number) => `${String(d).padStart(2, "0")}-${MONTHS[m - 1]}-${y}`;
  if (start === end) return day(sy, sm, sd);
  return `${day(sy, sm, sd)}_to_${day(ey, em, ed)}`;
}

/**
 * "KIRAN-GOLD-HOUSE_Sep-2026_GST-report.xlsx": the firm, or ALL-FIRMS, the period and what the file is (C-17). The
 * downloads said a year at most, often the year picked rather than the one held: "GST Report 2026-27.xlsx",
 * "GSTR1_September.json", "Reconciliation_2026-27.xlsx".
 */
export function exportFileName(firm: string | null | undefined, start: string | undefined, end: string | undefined, kind: string, ext: string): string {
  return `${[safe(firm || "ALL-FIRMS", 40) || "ALL-FIRMS", periodPart(start, end), safe(kind, 40)].join("_")}.${ext}`;
}

/** What a download holds, a sales-only or purchases-only one said: "GST-report-sales" (review of G6). */
export function exportKind(kind: string, type?: string): string {
  return type === "OUTWARD" ? `${kind}-sales` : type === "INWARD" ? `${kind}-purchases` : kind;
}

/** A namer that never hands out a name twice, comparing as Windows and macOS do (ignoring case). */
export function uniqueNames(): (name: string) => string {
  const taken = new Set<string>();
  return (name) => {
    const dot = name.lastIndexOf(".");
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    let candidate = name;
    for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${stem}-${n}${ext}`;
    taken.add(candidate.toLowerCase());
    return candidate;
  };
}

/** The toast after a ZIP: what it holds, and an error when that is fewer than were picked. */
export function zipResultToast(written: number, picked: number, missing: string[] = []) {
  if (written >= picked) return { title: "Download Complete", description: `${written} PDF${written === 1 ? "" : "s"} downloaded as ZIP.` };
  return {
    title: "Some PDFs are missing",
    description: `The ZIP holds ${written} of ${picked} PDFs${missing.length ? `; couldn't make #${missing.join(", #")}` : ""}.`,
    variant: "destructive" as const,
  };
}
