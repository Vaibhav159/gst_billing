import * as XLSX from "xlsx-js-style";
import { paymentModeLabel, type Invoice, type Business } from "./mockData";
import type { Customer } from "@/hooks/useDataStore";
import { billedTo } from "./billedTo";
import { gstr1Of, STATE_CODES, stateInfo } from "./taxRules";
import { format } from "date-fns";
import { isRounding, OTHER_CHARGES_NOTE } from "./money";
import { rateToPercent } from "./gstRate";
import type { DjangoCreditNote } from "@/types/api";

interface ReportOptions {
  invoices: Invoice[];
  businesses: Business[];
  customers: Customer[];
  /** What the file holds, for the Summary's title (C-39): the firm picked (none for every firm) and the period, in the
   *  words the page names it by ("Sep 2026", "FY 2026-27"). */
  firm?: string | null;
  period?: string;
  /** The period's credit notes, for the same firm and dates (C-30): their own sheet, and taken off the sales in the
   *  summaries. Delivery challans and drafts are never in the file. */
  creditNotes?: DjangoCreditNote[];
}

const DARK_BLUE = "1F3864";
const LIGHT_BLUE = "DCE6F1";
const WHITE = "FFFFFF";
const GREY_TEXT = "444444";
const AMBER = "FFC000";

const MN = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
function mk(d: string) { return d.slice(0, 7); }
function ml(k: string) { const [y, m] = k.split("-"); return `${MN[parseInt(m, 10) - 1]} ${y}`; }
/**
 * A sheet name Excel takes, once (C-10): none of \\ / ? * [ ] :, no quote at either end, 31 characters at most, and
 * no two alike in any case ("Summary" is taken). "M/S …" stopped the whole workbook with no message.
 */
function sheetName(name: string, used: Set<string>): string {
  // Cut first, then trim the ends: a name cut at "SON'" ended with a quote (review of G6).
  const base = name.replace(/[\\/?*[\]:]/g, "-").trim().slice(0, 31).replace(/^['\s]+|['\s]+$/g, "") || "Firm";
  let candidate = base;
  for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${base.slice(0, 31 - ` (${n})`.length)} (${n})`;
  used.add(candidate.toLowerCase());
  return candidate;
}
function r2(n: number) { return Math.round(n * 100) / 100; }
/** Payment mode label for a detail row, as the bill form and the PDF name it (B-29); "" when never recorded. */
function pm(inv: Invoice) { return paymentModeLabel(inv.paymentMode); }
// Per-invoice round-off (rounded total - raw total, from the adapter).
// Written next to Total Invoice Value so every row cross-foots exactly:
// Taxable + CGST + SGST + IGST + Round Off = Total Invoice Value.
function ro(i: Invoice) { return i.roundedOff || 0; }
// Past a rupee it's a purchase's TCS or cess, not a rounding (B-42): the CA is told so in the cell's note (P1-e).
function roNote(i: Invoice) { return isRounding(ro(i)) ? undefined : OTHER_CHARGES_NOTE; }
function fd(d: string) { try { return format(new Date(d), "dd-MM-yyyy"); } catch { return d; } }
/**
 * A quantity's number format, its line's unit after it (B-26): 1.641 carats shows "1.641 ct" and stays a number, which
 * the importer reads back as one. A quote or backslash in a unit would end the format's text early, so it goes.
 */
function qtyFormat(unit?: string) {
  const u = (unit || "").replace(/["\\]/g, "").trim();
  return u ? `#,##0.000 "${u}"` : "#,##0.000";
}

function bdr() {
  const s = { style: "thin", color: { rgb: "B4C6E7" } };
  return { top: s, bottom: s, left: s, right: s };
}

const titleS = (sz = 14) => ({ font: { bold: true, sz, name: "Arial", color: { rgb: DARK_BLUE } }, fill: { fgColor: { rgb: LIGHT_BLUE } }, alignment: { horizontal: "center" as const, vertical: "center" as const } });
const hdrS = () => ({ font: { bold: true, sz: 10, name: "Arial", color: { rgb: WHITE } }, fill: { fgColor: { rgb: DARK_BLUE } }, alignment: { horizontal: "center" as const, vertical: "center" as const, wrapText: true }, border: bdr() });
const totS = () => ({ font: { bold: true, sz: 10, name: "Arial" }, fill: { fgColor: { rgb: AMBER } }, border: bdr() });
const dS = (ev: boolean, a: "left"|"center"|"right" = "left") => ({ font: { sz: 9, name: "Arial" }, fill: ev ? { fgColor: { rgb: LIGHT_BLUE } } : undefined, border: bdr(), alignment: { horizontal: a, vertical: "center" as const } });

const NF = "#,##0.00";
// Payment column + split blocks are opt-in: the plain report keeps the
// CA-familiar 16-column layout unless the caller asks for the split. Where each
// bill was supplied and the GSTR-1 table it files in come after them (C-16).
let PAY = false;
const posCol = () => (PAY ? 17 : 16);
const tc = () => posCol() + 2;

function sc(ws: any, r: number, c: number, v: string|number, s: any, z?: string, note?: string) {
  const addr = XLSX.utils.encode_cell({ r, c });
  const cell: any = { v, s };
  if (typeof v === "number") { cell.t = "n"; if (z) cell.z = z; } else { cell.t = "s"; }
  // Hidden, so it shows on hover as Excel's notes do: without it this writer shows the note open on the sheet.
  if (note) cell.c = Object.assign([{ a: "GST Billing", t: note }], { hidden: true });
  ws[addr] = cell;
}

function fillR(ws: any, r: number, n: number, s: any) {
  for (let c = 0; c < n; c++) { const a = XLSX.utils.encode_cell({ r, c }); if (!ws[a]) ws[a] = { v: "", t: "s", s }; }
}

const COL_HDRS = [
  "S.No.", "Bill No.", "Invoice Date", "Party Name", "GST Number",
  // Carats, pieces and numbers too, not only grams (B-26): each quantity shows its own unit.
  "Commodity", "HSN Code", "GST Rate", "Qty", "Rate (\u20b9/unit)",
  "Taxable Value (\u20b9)", "CGST (\u20b9)", "SGST (\u20b9)", "IGST (\u20b9)", "Round Off (\u20b9)", "Total Invoice Value (\u20b9)",
];
const PAY_HDR = "Payment";
const POS_HDRS = ["Place of Supply", "GSTR-1 Table"];
const hdrs = () => [...COL_HDRS, ...(PAY ? [PAY_HDR] : []), ...POS_HDRS];

const COL_W = [
  { wch: 6 }, { wch: 12 }, { wch: 13 }, { wch: 30 }, { wch: 20 },
  { wch: 26 }, { wch: 10 }, { wch: 10 }, { wch: 16 }, { wch: 14 },
  { wch: 18 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 11 }, { wch: 22 },
];
const widths = () => [...COL_W, ...(PAY ? [{ wch: 10 }] : []), { wch: 18 }, { wch: 12 }];

// Section header styles
const hdrBizS = () => ({
  font: { bold: true, sz: 13, name: "Arial", color: { rgb: WHITE } },
  fill: { fgColor: { rgb: DARK_BLUE } },
  alignment: { horizontal: "center" as const, vertical: "center" as const },
  border: bdr(),
});
const hdrSupplyS = () => ({
  font: { bold: true, sz: 11, name: "Arial", color: { rgb: DARK_BLUE } },
  fill: { fgColor: { rgb: LIGHT_BLUE } },
  alignment: { horizontal: "center" as const, vertical: "center" as const },
  border: bdr(),
});
const hdrMonthS = () => ({
  font: { bold: false, sz: 10, name: "Arial", color: { rgb: GREY_TEXT } },
  fill: { fgColor: { rgb: LIGHT_BLUE } },
  alignment: { horizontal: "center" as const, vertical: "center" as const },
  border: bdr(),
});
const hdrGstinS = () => ({
  font: { bold: true, sz: 10, name: "Arial", color: { rgb: DARK_BLUE } },
  fill: { fgColor: { rgb: AMBER } },
  alignment: { horizontal: "center" as const, vertical: "center" as const },
  border: bdr(),
});

/** Write a section header block (4 rows), `width` columns wide, and return new row offset */
function writeHeader(ws: XLSX.WorkSheet, merges: XLSX.Range[], r: number, bizName: string, supplyType: string, monthLabel: string, gstin: string, width = tc()): number {
  // Business name - dark blue bg, white bold text, centered
  sc(ws, r, 0, bizName.toUpperCase(), hdrBizS());
  fillR(ws, r, width, hdrBizS());
  merges.push({ s: { r, c: 0 }, e: { r, c: width - 1 } });
  r++;
  // Supply type - light blue bg, dark blue bold text, centered
  sc(ws, r, 0, supplyType, hdrSupplyS());
  fillR(ws, r, width, hdrSupplyS());
  merges.push({ s: { r, c: 0 }, e: { r, c: width - 1 } });
  r++;
  // Month - light blue bg, grey text, centered
  sc(ws, r, 0, `Month: ${monthLabel}`, hdrMonthS());
  fillR(ws, r, width, hdrMonthS());
  merges.push({ s: { r, c: 0 }, e: { r, c: width - 1 } });
  r++;
  // GSTIN - amber bg, dark blue bold text, centered
  sc(ws, r, 0, `GSTIN: ${gstin}`, hdrGstinS());
  fillR(ws, r, width, hdrGstinS());
  merges.push({ s: { r, c: 0 }, e: { r, c: width - 1 } });
  r++;
  return r;
}

/** Write column header row */
function writeColHeaders(ws: any, r: number): number {
  hdrs().forEach((h, c) => sc(ws, r, c, h, hdrS()));
  return r + 1;
}

/**
 * "Gujarat (24)": where a sale was supplied, as GSTR-1 files it. A purchase: the place it stores, else the one its heads
 * say. IGST, or no tax, is delivered to the shop, in the firm's own State: it gave the supplier's, and an IGST purchase
 * from Maharashtra read "Maharashtra (27)", which a CA can read as credit not available (rerun NEW 9). CGST + SGST was
 * supplied at the supplier's counter, in its State (its GSTIN's, else its State on file, else the firm's): given the
 * firm's, a Maharashtra supplier's CGST + SGST read as a local purchase, where another State's SGST is no credit (the
 * scoped re-check's RR-3). The supplier's GSTIN stays in the GST Number column.
 */
function placeOf(inv: Invoice, party: { gst_number?: string | null; state_name?: string | null } | undefined, firm: Business | undefined) {
  const own = stateInfo(firm?.gst_number, firm?.state_name).code;
  const local = !(inv.totalIGST > 0) && (inv.totalCGST > 0 || inv.totalSGST > 0);
  const code = inv.type === "OUTWARD" ? gstr1Of(inv, party, firm).place
    : inv.placeOfSupply || (local && stateInfo(party?.gst_number, party?.state_name).code) || own;
  return code ? `${STATE_CODES[code] || code} (${code})` : "-";
}

/** Write invoice data rows, return new row offset */
function writeInvoices(ws: XLSX.WorkSheet, r: number, invs: Invoice[], custMap: Record<string, Customer>, firm: Business | undefined): number {
  let sno = 1;
  const startR = r;
  invs.forEach((inv) => {
    // The party as on the bill, as the return filed it (C-23); PAN stays the record's.
    const cust = billedTo(inv, custMap[inv.customerId]);
    // Support both API field names (gst_number/pan_number) and old field names (gst/pan)
    const custGst = (cust as any)?.gst_number || (cust as any)?.gst || "";
    const custPan = (cust as any)?.pan_number || (cust as any)?.pan || "";
    const cGst = custGst ? custGst : custPan ? `${custPan} (PAN)` : "-";
    const ds = fd(inv.invoice_date);
    const ev = (r - startR) % 2 === 0;

    if (inv.items.length <= 1) {
      const item = inv.items[0];
      sc(ws, r, 0, sno, dS(ev, "center"));
      sc(ws, r, 1, inv.invoiceNumber, dS(ev, "center"));
      sc(ws, r, 2, ds, dS(ev, "center"));
      sc(ws, r, 3, inv.party?.name || inv.customerName, dS(ev, "left"));
      sc(ws, r, 4, cGst, dS(ev, "left"));
      sc(ws, r, 5, item?.productName || "", dS(ev, "left"));
      sc(ws, r, 6, item?.hsn || "", dS(ev, "center"));
      sc(ws, r, 7, item ? `${item.gstRate}%` : "", dS(ev, "center"));
      sc(ws, r, 8, item ? item.qty : 0, dS(ev, "right"), qtyFormat(item?.unit));
      sc(ws, r, 9, item ? r2(item.rate) : 0, dS(ev, "right"), NF);
      sc(ws, r, 10, r2(inv.subtotal), dS(ev, "right"), NF);
      sc(ws, r, 11, r2(inv.totalCGST), dS(ev, "right"), NF);
      sc(ws, r, 12, r2(inv.totalSGST), dS(ev, "right"), NF);
      sc(ws, r, 13, inv.totalIGST > 0 ? r2(inv.totalIGST) : 0, dS(ev, "right"), NF);
      sc(ws, r, 14, r2(ro(inv)), dS(ev, "right"), NF, roNote(inv));
      sc(ws, r, 15, r2(inv.total), dS(ev, "right"), NF);
      if (PAY) sc(ws, r, 16, pm(inv), dS(ev, "center"));
      sc(ws, r, posCol(), placeOf(inv, cust, firm), dS(ev, "left"));
      sc(ws, r, posCol() + 1, inv.type === "OUTWARD" ? gstr1Of(inv, cust, firm).table : "", dS(ev, "center"));
      r++; sno++;
    } else {
      inv.items.forEach((item, idx) => {
        const re = (r - startR) % 2 === 0;
        sc(ws, r, 0, idx === 0 ? sno : "", dS(re, "center"));
        sc(ws, r, 1, idx === 0 ? inv.invoiceNumber : "", dS(re, "center"));
        sc(ws, r, 2, idx === 0 ? ds : "", dS(re, "center"));
        sc(ws, r, 3, idx === 0 ? inv.party?.name || inv.customerName : "", dS(re, "left"));
        sc(ws, r, 4, idx === 0 ? cGst : "", dS(re, "left"));
        sc(ws, r, 5, item.productName, dS(re, "left"));
        sc(ws, r, 6, item.hsn, dS(re, "center"));
        sc(ws, r, 7, `${item.gstRate}%`, dS(re, "center"));
        sc(ws, r, 8, item.qty, dS(re, "right"), qtyFormat(item.unit));
        sc(ws, r, 9, r2(item.rate), dS(re, "right"), NF);
        // Taxable value, not the gross. item.amount is tax-inclusive by design,
        // so writing it here put GROSS in the "Taxable Value" column: the column
        // stopped footing against the TOTAL row (which sums net subtotals) and
        // Taxable + CGST + SGST double-counted the tax on every row. Only the
        // multi-line branch had it — the single-line branch above writes net —
        // so it survived earlier checks on a book that was almost all one-liners.
        sc(ws, r, 10, r2(item.amount - item.cgst - item.sgst - item.igst), dS(re, "right"), NF);
        sc(ws, r, 11, r2(item.cgst), dS(re, "right"), NF);
        sc(ws, r, 12, r2(item.sgst), dS(re, "right"), NF);
        sc(ws, r, 13, item.igst > 0 ? r2(item.igst) : 0, dS(re, "right"), NF);
        // Round Off + Total Invoice Value only on first item row
        sc(ws, r, 14, idx === 0 ? r2(ro(inv)) : "", dS(re, "right"), idx === 0 ? NF : undefined, idx === 0 ? roNote(inv) : undefined);
        sc(ws, r, 15, idx === 0 ? r2(inv.total) : "", dS(re, "right"), idx === 0 ? NF : undefined);
        if (PAY) sc(ws, r, 16, idx === 0 ? pm(inv) : "", dS(re, "center"));
        sc(ws, r, posCol(), idx === 0 ? placeOf(inv, cust, firm) : "", dS(re, "left"));
        sc(ws, r, posCol() + 1, idx === 0 && inv.type === "OUTWARD" ? gstr1Of(inv, cust, firm).table : "", dS(re, "center"));
        r++;
      });
      sno++;
    }
  });
  return r;
}

/** Write TOTAL row, return new row offset */
function writeGrandTotal(ws: any, merges: any[], r: number, invs: Invoice[]): number {
  const ts = totS();
  const tsr = { ...ts, alignment: { horizontal: "right" as const } };
  sc(ws, r, 0, "TOTAL", ts);
  for (let c = 1; c <= 9; c++) sc(ws, r, c, "", ts);
  merges.push({ s: { r, c: 0 }, e: { r, c: 9 } });
  sc(ws, r, 10, r2(invs.reduce((s, i) => s + i.subtotal, 0)), tsr, NF);
  sc(ws, r, 11, r2(invs.reduce((s, i) => s + i.totalCGST, 0)), tsr, NF);
  sc(ws, r, 12, r2(invs.reduce((s, i) => s + i.totalSGST, 0)), tsr, NF);
  sc(ws, r, 13, invs.some(i => i.totalIGST > 0) ? r2(invs.reduce((s, i) => s + i.totalIGST, 0)) : "-" as any, tsr, NF);
  sc(ws, r, 14, r2(invs.reduce((s, i) => s + ro(i), 0)), tsr, NF);
  sc(ws, r, 15, r2(invs.reduce((s, i) => s + i.total, 0)), tsr, NF);
  return r + 1;
}

/** Per-mode totals block (bank / cash / credit / not-set): the split the
    CA does by hand. Written only when the toggle asks for it. */
function writePaymentSplit(ws: any, merges: any[], r: number, invs: Invoice[]): number {
  const buckets = new Map<string, { gross: number; taxable: number; tax: number; roundOff: number; n: number }>();
  invs.forEach((inv) => {
    const mode = inv.paymentMode || "";
    const b = buckets.get(mode) || { gross: 0, taxable: 0, tax: 0, roundOff: 0, n: 0 };
    b.gross += inv.total; b.taxable += inv.subtotal; b.tax += inv.totalTax; b.roundOff += ro(inv); b.n += 1;
    buckets.set(mode, b);
  });
  r += 1;
  sc(ws, r, 0, "PAYMENT SPLIT (cash / bank)", hdrSupplyS());
  fillR(ws, r, 7, hdrSupplyS());
  merges.push({ s: { r, c: 0 }, e: { r, c: 6 } });
  r += 1;
  // Gross is the taxable, the GST and the round-off (B-42): without it, nothing cross-footed (review of G8, M3).
  ["MODE", "INVOICES", "GROSS (\u20b9)", "TAXABLE (\u20b9)", "GST (\u20b9)", "ROUND OFF (\u20b9)", "SHARE %"].forEach((h, c) => sc(ws, r, c, h, hdrS()));
  r += 1;
  const all = [...buckets.entries()].sort((a, b) => b[1].gross - a[1].gross);
  const totalGross = all.reduce((s2, [, b]) => s2 + b.gross, 0) || 1;
  let accPct = 0;
  all.forEach(([mode, b], i) => {
    const last = i === all.length - 1;
    const pct = last ? Math.round((100 - accPct) * 10000) / 10000 : Math.round((b.gross / totalGross) * 1000000) / 10000;
    if (!last) accPct += pct;
    sc(ws, r, 0, paymentModeLabel(mode) || "(not set)", dS(false, "left"));
    sc(ws, r, 1, b.n, dS(false, "right"));
    sc(ws, r, 2, r2(b.gross), dS(false, "right"), NF);
    sc(ws, r, 3, r2(b.taxable), dS(false, "right"), NF);
    sc(ws, r, 4, r2(b.tax), dS(false, "right"), NF);
    sc(ws, r, 5, r2(b.roundOff), dS(false, "right"), NF);
    sc(ws, r, 6, pct, dS(false, "right"), "0.0000");
    r += 1;
  });
  return r + 1;
}

// ── Credit notes (C-30) ──
// The notes' own sheet, one row a note line, laid out as a firm's sheet is: per firm and month, a header block, the
// lines, a TOTAL. "Against Bill" names the bill credited. No header here reads as a bill table to the importer
// (parseInvoiceExcel wants "S.No." with "Bill No." or "Invoice"), so a re-imported workbook never books a note as a sale.
const NOTE_HDRS = [
  "S.No.", "Note No.", "Note Date", "Party Name", "GST Number", "Against Bill", "Bill Date",
  "Commodity", "HSN Code", "GST Rate", "Quantity", "Rate (₹/unit)",
  "Taxable Value (₹)", "CGST (₹)", "SGST (₹)", "IGST (₹)", "Total (₹)",
];
const NOTE_W = [
  { wch: 6 }, { wch: 16 }, { wch: 13 }, { wch: 30 }, { wch: 20 }, { wch: 14 }, { wch: 13 },
  { wch: 26 }, { wch: 10 }, { wch: 10 }, { wch: 16 }, { wch: 14 },
  { wch: 18 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 18 },
];

/** A period's notes as the summaries take them off the sales: their lines' taxable and heads, their round-off and value. */
function noteTotals(notes: DjangoCreditNote[]) {
  const sum = (pick: (n: DjangoCreditNote) => number) => r2(notes.reduce((s, n) => s + pick(n), 0));
  const lines = (n: DjangoCreditNote, field: "taxable" | "cgst" | "sgst" | "igst") =>
    n.lines.reduce((s, line) => s + (Number(line[field]) || 0), 0);
  return {
    count: notes.length,
    taxable: sum((n) => lines(n, "taxable")),
    cgst: sum((n) => lines(n, "cgst")),
    sgst: sum((n) => lines(n, "sgst")),
    igst: sum((n) => lines(n, "igst")),
    roundOff: sum((n) => Number(n.round_off) || 0),
    total: sum((n) => Number(n.total_amount) || 0),
  };
}

function writeNoteLines(ws: XLSX.WorkSheet, r: number, notes: DjangoCreditNote[], custMap: Record<string, Customer>): number {
  const startR = r;
  notes.forEach((note, n) => {
    const pan = (custMap[String(note.customer)] as { pan_number?: string } | undefined)?.pan_number;
    const gst = note.party_gstin || (pan ? `${pan} (PAN)` : "-");
    const lines = [...note.lines].sort((a, b) => a.position - b.position);
    lines.forEach((line, idx) => {
      const ev = (r - startR) % 2 === 0;
      const first = idx === 0;
      sc(ws, r, 0, first ? n + 1 : "", dS(ev, "center"));
      sc(ws, r, 1, first ? note.note_number : "", dS(ev, "center"));
      sc(ws, r, 2, first ? fd(note.note_date) : "", dS(ev, "center"));
      sc(ws, r, 3, first ? note.party_name : "", dS(ev, "left"));
      sc(ws, r, 4, first ? gst : "", dS(ev, "left"));
      sc(ws, r, 5, first ? note.invoice_number : "", dS(ev, "center"));
      sc(ws, r, 6, first ? fd(note.invoice_date) : "", dS(ev, "center"));
      sc(ws, r, 7, line.product_name, dS(ev, "left"));
      sc(ws, r, 8, line.hsn_code || "", dS(ev, "center"));
      sc(ws, r, 9, `${rateToPercent(line.gst_tax_rate)}%`, dS(ev, "center"));
      sc(ws, r, 10, Number(line.quantity) || 0, dS(ev, "right"), qtyFormat(line.unit));
      sc(ws, r, 11, r2(Number(line.rate) || 0), dS(ev, "right"), NF);
      sc(ws, r, 12, r2(Number(line.taxable) || 0), dS(ev, "right"), NF);
      sc(ws, r, 13, r2(Number(line.cgst) || 0), dS(ev, "right"), NF);
      sc(ws, r, 14, r2(Number(line.sgst) || 0), dS(ev, "right"), NF);
      sc(ws, r, 15, r2(Number(line.igst) || 0), dS(ev, "right"), NF);
      // The note's value, as credited (rounded as its bill was), on its first line: as a bill's sheet puts its value.
      sc(ws, r, 16, first ? r2(Number(note.total_amount) || 0) : "", dS(ev, "right"), first ? NF : undefined);
      r++;
    });
  });
  const t = noteTotals(notes);
  const ts = totS(); const tsr = { ...ts, alignment: { horizontal: "right" as const } };
  sc(ws, r, 0, "TOTAL", ts);
  for (let c = 1; c <= 11; c++) sc(ws, r, c, "", ts);
  [t.taxable, t.cgst, t.sgst, t.igst, t.total].forEach((v, i) => sc(ws, r, 12 + i, v, tsr, NF));
  return r + 1;
}

/** The "Credit Notes" sheet: per firm, per month of the note's date. */
function writeCreditNotesSheet(wb: XLSX.WorkBook, notes: DjangoCreditNote[], bizMap: Record<string, Business>,
  custMap: Record<string, Customer>, used: Set<string>) {
  const ws: XLSX.WorkSheet = {};
  const merges: XLSX.Range[] = [];
  const byFirm = new Map<string, DjangoCreditNote[]>();
  [...notes]
    .sort((a, b) => a.note_date.localeCompare(b.note_date) || a.note_number.localeCompare(b.note_number, undefined, { numeric: true }))
    .forEach((note) => byFirm.set(String(note.business), [...(byFirm.get(String(note.business)) || []), note]));
  let r = 0;
  byFirm.forEach((list, bizId) => {
    const biz = bizMap[bizId];
    const name = biz?.name || list[0].business_name || bizId;
    const gstin = (biz as (Business & { gst?: string }) | undefined)?.gst_number || (biz as (Business & { gst?: string }) | undefined)?.gst || "-";
    const byMonth = new Map<string, DjangoCreditNote[]>();
    list.forEach((note) => byMonth.set(mk(note.note_date), [...(byMonth.get(mk(note.note_date)) || []), note]));
    [...byMonth.keys()].sort().forEach((month) => {
      r = writeHeader(ws, merges, r, name, "Credit Notes", ml(month), gstin, NOTE_HDRS.length);
      NOTE_HDRS.forEach((h, c) => sc(ws, r, c, h, hdrS()));
      r = writeNoteLines(ws, r + 1, byMonth.get(month)!, custMap);
    });
  });
  ws["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(r, 1), c: NOTE_HDRS.length - 1 } });
  ws["!merges"] = merges;
  ws["!cols"] = NOTE_W;
  XLSX.utils.book_append_sheet(wb, ws, sheetName("Credit Notes", used));
}

export function generateReportExcel({ invoices, businesses, customers, firm, period, creditNotes = [], includePayment = false }: ReportOptions & { includePayment?: boolean }) {
  PAY = includePayment;
  const wb = XLSX.utils.book_new();

  const bizMap: Record<string, Business> = {};
  businesses.forEach((b) => (bizMap[b.id] = b));
  const custMap: Record<string, Customer> = {};
  customers.forEach((c) => (custMap[c.id] = c));

  // Group by business
  const byBiz: Record<string, Invoice[]> = {};
  invoices.forEach((inv) => { if (!byBiz[inv.businessId]) byBiz[inv.businessId] = []; byBiz[inv.businessId].push(inv); });
  // Sort by date, then by invoice number numerically (so "9" comes before "10")
  const numericInvoiceCompare = (a: string, b: string) => {
    const na = parseInt(a, 10);
    const nb = parseInt(b, 10);
    if (!isNaN(na) && !isNaN(nb) && String(na) === a && String(nb) === b) return na - nb;
    return a.localeCompare(b, undefined, { numeric: true });
  };
  Object.values(byBiz).forEach((l) => l.sort((a, b) =>
    a.invoice_date.localeCompare(b.invoice_date) ||
    numericInvoiceCompare(a.invoiceNumber, b.invoiceNumber)
  ));
  const bizIds = Object.keys(byBiz);
  // The period's credit notes by firm (C-30): a firm with notes and no bill in the period still gets its summary row.
  const notesByBiz: Record<string, DjangoCreditNote[]> = {};
  creditNotes.forEach((n) => { (notesByBiz[String(n.business)] ||= []).push(n); });
  const summaryIds = [...bizIds, ...Object.keys(notesByBiz).filter((id) => !byBiz[id])];
  const notesTotal = (notes: DjangoCreditNote[] = []) => notes.reduce((s, n) => s + (Number(n.total_amount) || 0), 0);

  // ── Summary Sheet ──
  const ws: any = {};
  const SC = 16;
  const sMerges: any[] = [];

  // Title row: the firm, or all of them, and the period (C-39). It said "ALL FIRMS", and no period, whatever was picked.
  sc(ws, 0, 0, ["GST INVOICE SUMMARY", firm || "ALL FIRMS", period].filter(Boolean).join(" \u2013 ").toUpperCase(), titleS(14));
  for (let c = 1; c < SC; c++) sc(ws, 0, c, "", titleS(14));
  sMerges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: SC - 1 } });

  // Group header row (Outward / Inward)
  const grpS = () => ({ font: { bold: true, sz: 10, name: "Arial", color: { rgb: WHITE } }, fill: { fgColor: { rgb: DARK_BLUE } }, alignment: { horizontal: "center" as const, vertical: "center" as const }, border: bdr() });
  sc(ws, 1, 0, "", grpS());
  // Outward group header (cols 1-7)
  sc(ws, 1, 1, "OUTWARD SUPPLY", grpS());
  for (let c = 2; c <= 7; c++) sc(ws, 1, c, "", grpS());
  sMerges.push({ s: { r: 1, c: 1 }, e: { r: 1, c: 7 } });
  // Inward group header (cols 8-14)
  sc(ws, 1, 8, "INWARD SUPPLY", grpS());
  for (let c = 9; c <= 14; c++) sc(ws, 1, c, "", grpS());
  sMerges.push({ s: { r: 1, c: 8 }, e: { r: 1, c: 14 } });
  sc(ws, 1, 15, "", grpS());

  // Column headers
  // Net: sales less purchases. "Net Total" added purchases to sales (C-15).
  // With credit notes it is sales less the notes and the purchases (C-30).
  const subHdrs = ["Firm Name", "Invoices", "Taxable Value (\u20b9)", "CGST (\u20b9)", "SGST (\u20b9)", "IGST (\u20b9)", "Round Off (\u20b9)", "Total Invoice Value (\u20b9)", "Invoices", "Taxable Value (\u20b9)", "CGST (\u20b9)", "SGST (\u20b9)", "IGST (\u20b9)", "Round Off (\u20b9)", "Total Invoice Value (\u20b9)",
    creditNotes.length ? "Net: Sales less Credit Notes and Purchases (\u20b9)" : "Net: Sales less Purchases (\u20b9)"];
  subHdrs.forEach((h, c) => sc(ws, 2, c, h, hdrS()));

  let row = 3;
  summaryIds.forEach((bizId, idx) => {
    const biz = bizMap[bizId]; const list = byBiz[bizId] || [];
    const out = list.filter((i) => i.type === "OUTWARD");
    const inw = list.filter((i) => i.type === "INWARD");
    const ev = idx % 2 === 0;

    sc(ws, row, 0, biz?.name || notesByBiz[bizId]?.[0]?.business_name || bizId, dS(ev, "left"));
    // Outward columns
    sc(ws, row, 1, out.length, dS(ev, "center"));
    sc(ws, row, 2, r2(out.reduce((s, i) => s + i.subtotal, 0)), dS(ev, "right"), NF);
    sc(ws, row, 3, r2(out.reduce((s, i) => s + i.totalCGST, 0)), dS(ev, "right"), NF);
    sc(ws, row, 4, r2(out.reduce((s, i) => s + i.totalSGST, 0)), dS(ev, "right"), NF);
    sc(ws, row, 5, r2(out.reduce((s, i) => s + i.totalIGST, 0)), dS(ev, "right"), NF);
    sc(ws, row, 6, r2(out.reduce((s, i) => s + ro(i), 0)), dS(ev, "right"), NF);
    sc(ws, row, 7, r2(out.reduce((s, i) => s + i.total, 0)), dS(ev, "right"), NF);
    // Inward columns
    sc(ws, row, 8, inw.length, dS(ev, "center"));
    sc(ws, row, 9, r2(inw.reduce((s, i) => s + i.subtotal, 0)), dS(ev, "right"), NF);
    sc(ws, row, 10, r2(inw.reduce((s, i) => s + i.totalCGST, 0)), dS(ev, "right"), NF);
    sc(ws, row, 11, r2(inw.reduce((s, i) => s + i.totalSGST, 0)), dS(ev, "right"), NF);
    sc(ws, row, 12, r2(inw.reduce((s, i) => s + i.totalIGST, 0)), dS(ev, "right"), NF);
    sc(ws, row, 13, r2(inw.reduce((s, i) => s + ro(i), 0)), dS(ev, "right"), NF);
    sc(ws, row, 14, r2(inw.reduce((s, i) => s + i.total, 0)), dS(ev, "right"), NF);
    // Net: sales less the credit notes and the purchases
    sc(ws, row, 15, r2(out.reduce((s, i) => s + i.total, 0) - notesTotal(notesByBiz[bizId]) - inw.reduce((s, i) => s + i.total, 0)), dS(ev, "right"), NF);
    row++;
  });

  // Grand Total row
  const gt = totS(); const gtr = { ...gt, alignment: { horizontal: "right" as const } }; const gtc = { ...gt, alignment: { horizontal: "center" as const } };
  const outAll = invoices.filter((i) => i.type === "OUTWARD");
  const inwAll = invoices.filter((i) => i.type === "INWARD");
  sc(ws, row, 0, "GRAND TOTAL", gt);
  sc(ws, row, 1, outAll.length, gtc);
  sc(ws, row, 2, r2(outAll.reduce((s, i) => s + i.subtotal, 0)), gtr, NF);
  sc(ws, row, 3, r2(outAll.reduce((s, i) => s + i.totalCGST, 0)), gtr, NF);
  sc(ws, row, 4, r2(outAll.reduce((s, i) => s + i.totalSGST, 0)), gtr, NF);
  sc(ws, row, 5, r2(outAll.reduce((s, i) => s + i.totalIGST, 0)), gtr, NF);
  sc(ws, row, 6, r2(outAll.reduce((s, i) => s + ro(i), 0)), gtr, NF);
  sc(ws, row, 7, r2(outAll.reduce((s, i) => s + i.total, 0)), gtr, NF);
  sc(ws, row, 8, inwAll.length, gtc);
  sc(ws, row, 9, r2(inwAll.reduce((s, i) => s + i.subtotal, 0)), gtr, NF);
  sc(ws, row, 10, r2(inwAll.reduce((s, i) => s + i.totalCGST, 0)), gtr, NF);
  sc(ws, row, 11, r2(inwAll.reduce((s, i) => s + i.totalSGST, 0)), gtr, NF);
  sc(ws, row, 12, r2(inwAll.reduce((s, i) => s + i.totalIGST, 0)), gtr, NF);
  sc(ws, row, 13, r2(inwAll.reduce((s, i) => s + ro(i), 0)), gtr, NF);
  sc(ws, row, 14, r2(inwAll.reduce((s, i) => s + i.total, 0)), gtr, NF);
  sc(ws, row, 15, r2(outAll.reduce((s, i) => s + i.total, 0) - notesTotal(creditNotes) - inwAll.reduce((s, i) => s + i.total, 0)), gtr, NF);

  // Under the sales: the period's credit notes as minus figures, and the sales net of them (C-30).
  if (creditNotes.length) {
    const t = noteTotals(creditNotes);
    const sales = [outAll.reduce((s, i) => s + i.subtotal, 0), outAll.reduce((s, i) => s + i.totalCGST, 0),
      outAll.reduce((s, i) => s + i.totalSGST, 0), outAll.reduce((s, i) => s + i.totalIGST, 0),
      outAll.reduce((s, i) => s + ro(i), 0), outAll.reduce((s, i) => s + i.total, 0)];
    const less = [t.taxable, t.cgst, t.sgst, t.igst, t.roundOff, t.total];
    row++;
    sc(ws, row, 0, "Less: credit notes", dS(false, "left"));
    sc(ws, row, 1, t.count, dS(false, "center"));
    less.forEach((v, i) => sc(ws, row, 2 + i, r2(-v), dS(false, "right"), NF));
    for (let c = 8; c < SC; c++) sc(ws, row, c, "", dS(false));
    row++;
    sc(ws, row, 0, "Net sales", gt);
    sc(ws, row, 1, "", gtc);
    sales.forEach((v, i) => sc(ws, row, 2 + i, r2(v - less[i]), gtr, NF));
    for (let c = 8; c < SC; c++) sc(ws, row, c, "", gt);
  }

  ws["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: row, c: SC - 1 } });
  ws["!merges"] = sMerges;
  ws["!cols"] = [
    { wch: 28 }, // Firm Name
    { wch: 10 }, { wch: 18 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 11 }, { wch: 20 }, // Outward
    { wch: 10 }, { wch: 18 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 11 }, { wch: 20 }, // Inward
    { wch: 20 }, // Net Total
  ];
  XLSX.utils.book_append_sheet(wb, ws, "Summary");
  const sheetsUsed = new Set(["summary"]);

  // ── Per-Business Sheets ──
  bizIds.forEach((bizId) => {
    const biz = bizMap[bizId];
    const list = byBiz[bizId];
    const bizName = biz?.name || bizId;
    const gstin = (biz as any)?.gst_number || (biz as any)?.gst || "-";

    // Group by month
    const byMonth: Record<string, Invoice[]> = {};
    list.forEach((inv) => { const k = mk(inv.invoice_date); if (!byMonth[k]) byMonth[k] = []; byMonth[k].push(inv); });
    const mKeys = Object.keys(byMonth).sort();

    const bws: any = {};
    const merges: any[] = [];
    let r = 0;

    // For each month: write Outward section, then Inward section
    mKeys.forEach((mKey) => {
      const mInvs = byMonth[mKey];
      const outInvs = mInvs.filter((i) => i.type === "OUTWARD");
      const inInvs = mInvs.filter((i) => i.type === "INWARD");
      const mLbl = ml(mKey);

      // ── Outward Supply section ──
      if (outInvs.length > 0) {
        r = writeHeader(bws, merges, r, bizName, "Outward Supply", mLbl, gstin);
        r = writeColHeaders(bws, r);
        r = writeInvoices(bws, r, outInvs, custMap, biz);
        r = writeGrandTotal(bws, merges, r, outInvs);
        if (PAY) r = writePaymentSplit(bws, merges, r, outInvs);
      }

      // ── Inward Supply section ──
      if (inInvs.length > 0) {
        r = writeHeader(bws, merges, r, bizName, "Inward Supply", mLbl, gstin);
        r = writeColHeaders(bws, r);
        r = writeInvoices(bws, r, inInvs, custMap, biz);
        r = writeGrandTotal(bws, merges, r, inInvs);
        if (PAY) r = writePaymentSplit(bws, merges, r, inInvs);
      }
    });

    // ── Period Summary at the bottom ──
    if (mKeys.length > 0) {
      r += 2; // 2 blank rows

      // Summary header
      const summS = () => ({ font: { bold: true, sz: 12, name: "Arial", color: { rgb: WHITE } }, fill: { fgColor: { rgb: DARK_BLUE } }, alignment: { horizontal: "center" as const, vertical: "center" as const }, border: bdr() });
      const dateRange = `${ml(mKeys[0])} to ${ml(mKeys[mKeys.length - 1])}`;
      sc(bws, r, 0, `PERIOD SUMMARY (${dateRange})`, summS());
      fillR(bws, r, tc(), summS());
      merges.push({ s: { r, c: 0 }, e: { r, c: tc() - 1 } });
      r++;

      // Sub-header row for values
      const subHdrS = () => ({ font: { bold: true, sz: 9, name: "Arial", color: { rgb: DARK_BLUE } }, fill: { fgColor: { rgb: LIGHT_BLUE } }, alignment: { horizontal: "center" as const, vertical: "center" as const }, border: bdr() });
      sc(bws, r, 0, "Supply Type", subHdrS());
      fillR(bws, r, 10, subHdrS());
      merges.push({ s: { r, c: 0 }, e: { r, c: 9 } });
      sc(bws, r, 10, "Taxable Value", subHdrS());
      sc(bws, r, 11, "CGST", subHdrS());
      sc(bws, r, 12, "SGST", subHdrS());
      sc(bws, r, 13, "IGST", subHdrS());
      sc(bws, r, 14, "Round Off", subHdrS());
      sc(bws, r, 15, "Total Invoice Value", subHdrS());
      r++;

      const allOut = list.filter(i => i.type === "OUTWARD");
      const allIn = list.filter(i => i.type === "INWARD");

      const rowS = (ev: boolean) => ({ font: { sz: 10, name: "Arial" }, fill: ev ? { fgColor: { rgb: LIGHT_BLUE } } : undefined, border: bdr() });
      const rowSR = (ev: boolean) => ({ ...rowS(ev), alignment: { horizontal: "right" as const } });

      // Outward row
      if (allOut.length > 0) {
        sc(bws, r, 0, `Outward Supply (${allOut.length} invoices)`, rowS(true));
        fillR(bws, r, 10, rowS(true));
        merges.push({ s: { r, c: 0 }, e: { r, c: 9 } });
        sc(bws, r, 10, r2(allOut.reduce((s, i) => s + i.subtotal, 0)), rowSR(true), NF);
        sc(bws, r, 11, r2(allOut.reduce((s, i) => s + i.totalCGST, 0)), rowSR(true), NF);
        sc(bws, r, 12, r2(allOut.reduce((s, i) => s + i.totalSGST, 0)), rowSR(true), NF);
        sc(bws, r, 13, allOut.some(i => i.totalIGST > 0) ? r2(allOut.reduce((s, i) => s + i.totalIGST, 0)) : 0, rowSR(true), NF);
        sc(bws, r, 14, r2(allOut.reduce((s, i) => s + ro(i), 0)), rowSR(true), NF);
        sc(bws, r, 15, r2(allOut.reduce((s, i) => s + i.total, 0)), rowSR(true), NF);
        r++;
      }

      // The firm's credit notes of the period under its sales, as minus figures, and the sales net of them (C-30).
      const firmNotes = notesByBiz[bizId] || [];
      const noted = noteTotals(firmNotes);
      if (firmNotes.length) {
        const sales = [allOut.reduce((s, i) => s + i.subtotal, 0), allOut.reduce((s, i) => s + i.totalCGST, 0),
          allOut.reduce((s, i) => s + i.totalSGST, 0), allOut.reduce((s, i) => s + i.totalIGST, 0),
          allOut.reduce((s, i) => s + ro(i), 0), allOut.reduce((s, i) => s + i.total, 0)];
        const less = [noted.taxable, noted.cgst, noted.sgst, noted.igst, noted.roundOff, noted.total];
        sc(bws, r, 0, `Less: credit notes (${firmNotes.length})`, rowS(false));
        fillR(bws, r, 10, rowS(false));
        merges.push({ s: { r, c: 0 }, e: { r, c: 9 } });
        less.forEach((v, i) => sc(bws, r, 10 + i, r2(-v), rowSR(false), NF));
        r++;
        sc(bws, r, 0, "Net sales", rowS(true));
        fillR(bws, r, 10, rowS(true));
        merges.push({ s: { r, c: 0 }, e: { r, c: 9 } });
        sales.forEach((v, i) => sc(bws, r, 10 + i, r2(v - less[i]), rowSR(true), NF));
        r++;
      }

      // Inward row
      if (allIn.length > 0) {
        sc(bws, r, 0, `Inward Supply (${allIn.length} invoices)`, rowS(false));
        fillR(bws, r, 10, rowS(false));
        merges.push({ s: { r, c: 0 }, e: { r, c: 9 } });
        sc(bws, r, 10, r2(allIn.reduce((s, i) => s + i.subtotal, 0)), rowSR(false), NF);
        sc(bws, r, 11, r2(allIn.reduce((s, i) => s + i.totalCGST, 0)), rowSR(false), NF);
        sc(bws, r, 12, r2(allIn.reduce((s, i) => s + i.totalSGST, 0)), rowSR(false), NF);
        sc(bws, r, 13, allIn.some(i => i.totalIGST > 0) ? r2(allIn.reduce((s, i) => s + i.totalIGST, 0)) : 0, rowSR(false), NF);
        sc(bws, r, 14, r2(allIn.reduce((s, i) => s + ro(i), 0)), rowSR(false), NF);
        sc(bws, r, 15, r2(allIn.reduce((s, i) => s + i.total, 0)), rowSR(false), NF);
        r++;
      }

      // The net, sales less purchases: the tax columns give output tax less
      // credit. "GRAND TOTAL" added purchases to sales, and ITC to output tax (C-15).
      // The credit notes come off the sales first: the net tax is (sales' tax less the notes') less the purchases' (C-30).
      const ts = totS(); const tsr = { ...ts, alignment: { horizontal: "right" as const } };
      const net = (pick: (i: Invoice) => number, notes: number) =>
        r2(allOut.reduce((s, i) => s + pick(i), 0) - notes - allIn.reduce((s, i) => s + pick(i), 0));
      sc(bws, r, 0, firmNotes.length ? "NET: SALES LESS CREDIT NOTES AND PURCHASES" : "NET: SALES LESS PURCHASES", ts);
      fillR(bws, r, 10, ts);
      merges.push({ s: { r, c: 0 }, e: { r, c: 9 } });
      sc(bws, r, 10, net((i) => i.subtotal, noted.taxable), tsr, NF);
      sc(bws, r, 11, net((i) => i.totalCGST, noted.cgst), tsr, NF);
      sc(bws, r, 12, net((i) => i.totalSGST, noted.sgst), tsr, NF);
      sc(bws, r, 13, net((i) => i.totalIGST, noted.igst), tsr, NF);
      sc(bws, r, 14, net(ro, noted.roundOff), tsr, NF);
      sc(bws, r, 15, net((i) => i.total, noted.total), tsr, NF);
      r++;
    }

    bws["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r, c: tc() - 1 } });
    bws["!merges"] = merges;
    bws["!cols"] = widths();

    XLSX.utils.book_append_sheet(wb, bws, sheetName(bizName, sheetsUsed));
  });

  if (creditNotes.length) writeCreditNotesSheet(wb, creditNotes, bizMap, custMap, sheetsUsed);

  const wbOut = XLSX.write(wb, { bookType: "xlsx", type: "array" });
  return new Blob([wbOut], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

export function downloadReportExcel(options: ReportOptions, filename?: string, extra?: { includePayment?: boolean }) {
  const blob = generateReportExcel({ ...options, includePayment: extra?.includePayment ?? false });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || "GST Report.xlsx";
  a.click();
  URL.revokeObjectURL(url);
}
