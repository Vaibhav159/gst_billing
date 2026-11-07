/**
 * Rupee arithmetic that stays at two decimals.
 *
 * JavaScript numbers cannot hold most money values exactly, so every sum has
 * to be quantized somewhere. Doing it once, at the boundary, is the difference
 * between 30.30 and 30.299999999999997 — the latter is what a raw `+=` chain
 * produces for 10.10 + 20.20, and what a strict DecimalField rejects.
 */

/**
 * Round to paise, half-up on the decimal digits, as the server's
 * ROUND_HALF_UP does. `Math.round(x * 100)` rounds the binary value instead:
 * 8.245 is 8.24499… as a float, so it gave 8.24 where the server gives 8.25.
 * Shifting through the decimal string ("8.245e2" is exactly 824.5) avoids that.
 */
export function round2(value: number): number {
  const v = Number(value) || 0;
  const abs = Math.abs(v);
  const text = String(abs);
  const cents = text.includes("e") ? Math.round(abs * 100) : Math.round(Number(`${text}e2`));
  return (Math.sign(v) || 1) * (cents / 100);
}

/**
 * A line's taxable value as stored: its amount less its tax, to the paisa (B-28). Weight × rate worked out again
 * misses it: a document's line keeps the document's taxable (B-12), and 62,304.1875 isn't the stored 62,304.19. Two
 * lines hold it elsewhere: a GSTR-2A purchase, one lot whose amount carries the supplier's rounding, is its rate; a
 * line kept with no amount, from before amounts were, is weight × rate. Mirrors billing/tax_rules.line_taxable.
 *
 * The arithmetic is in whole thousandths, the columns' three places, as the server's Decimals are exact: in floats
 * 29.005 less 0.84 is 28.16499…, which rounds to 28.16 where the return files 28.17.
 */
export function lineTaxable(line: { amount?: number; cgst?: number; sgst?: number; igst?: number; qty?: number; rate?: number; unit?: string }): number {
  // A lot priced at nothing isn't a GSTR-2A lot: its taxable is in its amount (tax_rules.is_one_lot).
  if (line.unit === "lot" && line.qty === 1 && (line.rate || 0) > 0) return round2(line.rate || 0);
  if (!line.amount) {
    // Thousandths times thousandths are millionths; BigInt keeps the product whole at any size.
    const millionths = BigInt(thousandths(line.qty)) * BigInt(thousandths(line.rate));
    const paise = ((millionths < 0n ? -millionths : millionths) + 5000n) / 10000n;
    return Number(millionths < 0n ? -paise : paise) / 100;
  }
  return round2((thousandths(line.amount) - thousandths(line.cgst) - thousandths(line.sgst) - thousandths(line.igst)) / 1000);
}

/**
 * A sale's total: its lines' amounts to the rupee, 50 paise or more going up, away from zero for a credit (B-42), and
 * the round-off added to them. Summed in whole thousandths, as the server's Decimals: rounded to paise first, 999.495
 * came out 999.50, then ₹1,000 where the server stores ₹999. Mirrors billing/tax_rules.rounded_bill.
 */
export function roundedBill(amounts: number[]): { roundOff: number; total: number } {
  const lines = amounts.reduce((sum, amount) => sum + thousandths(amount), 0);
  const rupees = lines < 0 ? -Math.floor((-lines + 500) / 1000) : Math.floor((lines + 500) / 1000);
  return { roundOff: (rupees * 1000 - lines) / 1000 || 0, total: rupees || 0 };
}

/**
 * The bill's total as the server will store it (B-42): a sale rounds to the rupee when it's made, and again when an
 * edit changes its lines' money. `before` is their sum as stored: the same sum keeps the round-off stored, so a bill
 * from before round-off, edited for its payment mode, keeps the total it was filed with. A purchase keeps its own.
 * Mirrors billing/tax_rules.bill_total.
 */
export function billTotal(
  amounts: number[], bill: { sale: boolean; before?: number; roundOff?: number },
): { roundOff: number; total: number } {
  const lines = amounts.reduce((sum, amount) => sum + thousandths(amount), 0);
  if (bill.sale && (bill.before === undefined || thousandths(bill.before) !== lines)) return roundedBill(amounts);
  const roundOff = bill.roundOff || 0;
  return { roundOff, total: (lines + thousandths(roundOff)) / 1000 };
}

/**
 * Whether a bill's round-off is rounding: past a rupee it isn't. A GSTR-2A purchase keeps the rest of the portal's
 * value there, unchecked: its supplier's TCS or cess (B-42; review of G8, S2).
 */
export function isRounding(n: number): boolean {
  return Math.abs(n) <= 1;
}

/** What a bill's round-off is called on its page. */
export function roundOffLabel(n: number): string {
  return isRounding(n) ? "Round off" : "Other charges";
}

/** What a round-off past a rupee is, in the CA Excel's note and the report preview's hover text (P1-e). */
export const OTHER_CHARGES_NOTE = "Other charges on the supplier's bill (TCS, cess or another rate), not a rounding.";

/** A round-off for people to read, signed as the PDF's (+) and (−) are: "−₹0.32", "+₹0.50". */
export function formatRoundOff(n: number): string {
  return `${n > 0 ? "+" : n < 0 ? "−" : ""}${formatMoney(Math.abs(n))}`;
}

/** A stored figure in whole thousandths: 29.005 is 29005, though 29.005 × 1000 is 29004.99… as floats. */
function thousandths(n?: number): number {
  return Math.round((n || 0) * 1000);
}

/** n ÷ d to the nearest whole, a half away from zero, as the server's ROUND_HALF_UP. */
function roundedDiv(n: bigint, d: bigint): bigint {
  const whole = ((n < 0n ? -n : n) * 2n + d) / (2n * d);
  return n < 0n ? -whole : whole;
}

/**
 * A typed figure as a whole number and its decimals: "85.9255" is 859255 at 4. Text that isn't a plain number is read
 * as parseFloat reads it, as the form's preview always did ("1,000" is 1).
 */
function typedDecimal(value: string | number): { units: bigint; decimals: number } {
  const read = (text: string) => /^(-?)(\d*)(?:\.(\d*))?$/.exec(text.trim());
  let m = read(String(value ?? ""));
  if (!m || !(m[2] || m[3])) m = read(String(parseFloat(String(value)) || 0));
  if (!m || !(m[2] || m[3])) return { units: 0n, decimals: 0 };
  const fraction = m[3] || "";
  const units = BigInt(`${m[2] || "0"}${fraction}`);
  return { units: m[1] ? -units : units, decimals: fraction.length };
}

/**
 * A purchase line as the server books it (billing/api/inward_bills_service.compute_lines): its taxable value
 * quantity × rate as typed, to every decimal; its tax that times the rate to the paisa, half up, once, and split as
 * every door splits it (tax_rules.split_tax): CGST the half rounded up, SGST the rest, or IGST the whole; its amount the
 * taxable value to the paisa and the tax. Each head rounded apart, ₹1,000.30 at 3% was 15.00 + 15.00 of a 30.01 tax, a
 * paisa off AI import's (full review of PR 2, R1-S2). In whole numbers, as the server's Decimals: ₹15 at 3% is ₹0.225 a
 * head, which floats make 0.22 (review of G8, I5), and a 4-decimal weight was rounded first, ₹4.63 off the stored line
 * (re-review, N1). Shared fixture: src/test/fixtures/purchase-lines.json.
 */
export function purchaseLine(
  qty: string | number, rate: string | number, gstRate: number, intra: boolean,
): { taxable: number; cgst: number; sgst: number; igst: number; amount: number } {
  const q = typedDecimal(qty), r = typedDecimal(rate);
  const decimals = q.decimals + r.decimals;
  const taxable = q.units * r.units; // at `decimals` places
  // The rate in hundredths of a percent: 4 places more; the tax in paise.
  const tax = roundedDiv(taxable * BigInt(Math.round(gstRate * 10000)), 10n ** BigInt(decimals + 2));
  const cgst = intra ? roundedDiv(tax, 2n) : 0n;
  const sgst = intra ? tax - cgst : 0n;
  const igst = intra ? 0n : tax;
  const taxablePaise = decimals >= 2 ? roundedDiv(taxable, 10n ** BigInt(decimals - 2)) : taxable * 10n ** BigInt(2 - decimals);
  const rupees = (paise: bigint) => Number(paise) / 100;
  return {
    taxable: rupees(taxablePaise), cgst: rupees(cgst), sgst: rupees(sgst), igst: rupees(igst),
    amount: rupees(taxablePaise + tax),
  };
}

/**
 * A line the bill reader read as the server books it (billing/services/line_items, source "ai"): its taxable value
 * quantity × rate to the paisa, half up; its tax that taxable times the rate to the paisa, half up, split as split_tax
 * splits it, CGST the half rounded up and SGST the rest; its amount the two. In whole numbers, as the server's Decimals:
 * in floats 0.013 g at ₹6,235, ₹81.055 exactly, showed ₹81.05 where ₹81.06 is booked, 1 gold-like line in 60 a paisa
 * off (full review of PR 2, R4-4: G8's I5 for the AI card).
 */
export function aiLine(
  qty: string | number, rate: string | number, gstRate: number,
): { taxable: number; tax: number; cgst: number; sgst: number; amount: number } {
  const q = typedDecimal(qty), r = typedDecimal(rate);
  const decimals = q.decimals + r.decimals;
  const product = q.units * r.units; // at `decimals` places
  const taxable = decimals >= 2 ? roundedDiv(product, 10n ** BigInt(decimals - 2)) : product * 10n ** BigInt(2 - decimals);
  // The rate in hundredths of a percent, whole for every slab.
  const tax = roundedDiv(taxable * BigInt(Math.round(gstRate * 10000)), 10000n);
  const cgst = roundedDiv(tax, 2n);
  const rupees = (paise: bigint) => Number(paise) / 100;
  return { taxable: rupees(taxable), tax: rupees(tax), cgst: rupees(cgst), sgst: rupees(tax - cgst), amount: rupees(taxable + tax) };
}

/**
 * Split a tax into its CGST and SGST halves without losing or inventing a
 * paisa. Rounding both halves independently makes 16.49 into 8.24 + 8.24.
 * CGST takes the half rounded up, SGST the rest: tax_rules.split_tax on the
 * server does the same, so the preview is what gets stored.
 */
export function halveTax(tax: number): { cgst: number; sgst: number } {
  const cgst = round2(tax / 2);
  return { cgst, sgst: round2(tax - cgst) };
}

/**
 * Rupees for people to read. Paise are ON by default: the canonical
 * formatCurrency rounds to whole rupees, which is right for a dashboard tile
 * and wrong for a confirmation sheet, a detail page or a printed bill — the
 * "eyeball every figure" gate showed Rs 57,596 for an invoice saved as 57,595.50.
 */
export function formatMoney(n: number, opts: { paise?: boolean } = {}): string {
  const paise = opts.paise ?? true;
  return new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR",
    minimumFractionDigits: paise ? 2 : 0, maximumFractionDigits: paise ? 2 : 0,
  }).format(Number(n) || 0);
}

/** A rate per unit, which keeps 3 decimals: its paise always, a third decimal when it has one. */
export function formatRate(n: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 3,
  }).format(Number(n) || 0);
}
