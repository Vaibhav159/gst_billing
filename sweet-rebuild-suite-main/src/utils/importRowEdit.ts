/**
 * Recomputing an invoice after the import-review pencil edit (audit A7).
 *
 * Pulled out of the component because it is money math, and money math that
 * cannot be tested is money math that drifts. The version this replaces had
 * three compounding faults, and together they meant that opening the editor on
 * an interstate row and saving it *unchanged* turned Rs 10,300 into Rs 10,600:
 *
 *   1. it wrote qty x rate (net) into `amount`, a field every other stage of
 *      this pipeline treats as tax-inclusive;
 *   2. it recomputed CGST/SGST unconditionally and never cleared `igst`, so an
 *      interstate row ended up carrying all three heads;
 *   3. it then summed `amount` across items into `subtotal` — mixing the edited
 *      net row with unedited gross rows — and added the full tax on top again.
 */

import { halveTax, lineTaxable, round2 } from "./money";

export { lineTaxable };

export interface EditableLine {
  qty: number;
  rate: number;
  /** Percent; null when neither the sheet nor the product list gives one, which an edit keeps (full review of PR 2, R3-C1). */
  gstRate: number | null;
  amount: number; // tax-inclusive
  cgst: number;
  sgst: number;
  igst: number;
  /** The taxable value the parser sends (H9); the server checks qty x rate against it. */
  taxable?: number;
}

export interface EditableInvoice {
  items: EditableLine[];
  subtotal: number; // taxable value, NOT the gross
  totalCGST: number;
  totalSGST: number;
  totalIGST: number;
  total: number;
  /** Whether `total` is the sheet's own; an edit works it out (parseInvoiceExcel's ImportReadyInvoice). */
  totalFromSheet?: boolean;
}

/**
 * Re-file one line's tax under the direction the invoice is already on, and
 * rebuild it as a tax-inclusive amount.
 */
export function recomputeLine(line: EditableLine, interstate: boolean): EditableLine {
  const existingTaxable = round2(lineTaxable(line));
  const existingTax = round2((line.cgst || 0) + (line.sgst || 0) + (line.igst || 0));

  // Amount-only rows (the importer accepts qty/rate of 0 when the file gives a
  // taxable or total) keep the taxable value they arrived with.
  const fromQty = round2(line.qty * line.rate);
  const taxable = fromQty > 0 ? fromQty : existingTaxable;

  // A rate the sheet could not resolve is still implied by its own heads.
  // Defaulting it to 0 (or to 3, as before) rewrote money on an unchanged save. With none, it stays none: made 0, an
  // edited line the server refused for want of a rate was booked at 0% GST (full review of PR 2, R3-C1).
  let gstRate = line.gstRate;
  if (!gstRate && existingTaxable > 0 && existingTax > 0) {
    gstRate = round2((existingTax / existingTaxable) * 100);
  }
  const tax = round2((taxable * (gstRate || 0)) / 100);

  const { cgst, sgst } = interstate ? { cgst: 0, sgst: 0 } : halveTax(tax);
  const igst = interstate ? tax : 0;

  // The taxable value goes with the edit: kept from the sheet, the server
  // refused a corrected Qty because qty x rate no longer matched it.
  return { ...line, gstRate, cgst, sgst, igst, taxable, amount: round2(taxable + cgst + sgst + igst) };
}

/**
 * A bill whose heads were worked out here (the sheet gave none), each line's tax filed under the side its party's GSTIN
 * gives, its money kept. The parser had the row's GSTIN alone: a party on file under another State's GSTIN, or a GSTIN
 * typed in with the pencil, left a sale to Maharashtra as CGST + SGST, which the server books at the firm's State
 * (full review of PR 2, R3-I1). The same bill back when every head is on that side already.
 */
export function fileHeads<T extends EditableInvoice>(invoice: T, interstate: boolean): T {
  const wrongSide = (line: EditableLine) => (interstate ? (line.cgst || 0) + (line.sgst || 0) : line.igst || 0) > 0;
  if (!invoice.items.some(wrongSide)) return invoice;
  const items = invoice.items.map((line) => {
    if (!wrongSide(line)) return line;
    const tax = round2((line.cgst || 0) + (line.sgst || 0) + (line.igst || 0));
    return { ...line, ...(interstate ? { cgst: 0, sgst: 0, igst: tax } : { ...halveTax(tax), igst: 0 }) };
  });
  return {
    ...invoice,
    items,
    totalCGST: round2(items.reduce((s, i) => s + (i.cgst || 0), 0)),
    totalSGST: round2(items.reduce((s, i) => s + (i.sgst || 0), 0)),
    totalIGST: round2(items.reduce((s, i) => s + (i.igst || 0), 0)),
  };
}

/** True when this invoice is already filed as an interstate supply. */
export function isInterstate(invoice: EditableInvoice): boolean {
  return (
    (invoice.totalIGST || 0) > 0 || invoice.items.some((i) => (i.igst || 0) > 0)
  );
}

/**
 * Apply the pencil's edit, each line's quantity and rate in order, and rebuild every total from scratch. A line whose
 * quantity or rate changed is worked out again; the others stay as the sheet has them: the pencil edited the first line
 * of a bill only (A-38). Every line is measured the same way, edited or not.
 */
export function applyRowEdit(
  invoice: EditableInvoice,
  edits: { qty: number; rate: number }[],
): EditableInvoice {
  const interstate = isInterstate(invoice);
  const changed = (line: EditableLine, idx: number) =>
    !!edits[idx] && (edits[idx].qty !== line.qty || edits[idx].rate !== line.rate);
  const items = invoice.items.map((line, idx) =>
    changed(line, idx) ? recomputeLine({ ...line, qty: edits[idx].qty, rate: edits[idx].rate }, interstate) : line,
  );

  const unchanged = !invoice.items.some(changed);
  const subtotal = round2(items.reduce((s, i) => s + lineTaxable(i), 0));
  const totalCGST = round2(items.reduce((s, i) => s + (i.cgst || 0), 0));
  const totalSGST = round2(items.reduce((s, i) => s + (i.sgst || 0), 0));
  const totalIGST = round2(items.reduce((s, i) => s + (i.igst || 0), 0));

  return {
    ...invoice,
    items,
    subtotal,
    totalCGST,
    totalSGST,
    totalIGST,
    // An edit that leaves every quantity and rate leaves the sheet's total: rebuilt from the lines, a purchase lost its
    // supplier's rounding when only its party or date changed (review of P2-G1, S-g). Changed, the total is the lines'
    // sum, and says so for the server to round a sale to the rupee (N1).
    ...(unchanged
      ? { total: invoice.total, totalFromSheet: invoice.totalFromSheet }
      : { total: round2(subtotal + totalCGST + totalSGST + totalIGST), totalFromSheet: false }),
  };
}
