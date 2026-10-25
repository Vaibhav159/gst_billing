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
  if (line.unit === "lot" && line.qty === 1) return round2(line.rate || 0);
  if (!line.amount) {
    // Thousandths times thousandths are millionths; BigInt keeps the product whole at any size.
    const millionths = BigInt(thousandths(line.qty)) * BigInt(thousandths(line.rate));
    const paise = ((millionths < 0n ? -millionths : millionths) + 5000n) / 10000n;
    return Number(millionths < 0n ? -paise : paise) / 100;
  }
  return round2((thousandths(line.amount) - thousandths(line.cgst) - thousandths(line.sgst) - thousandths(line.igst)) / 1000);
}

/** A stored figure in whole thousandths: 29.005 is 29005, though 29.005 × 1000 is 29004.99… as floats. */
function thousandths(n?: number): number {
  return Math.round((n || 0) * 1000);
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
