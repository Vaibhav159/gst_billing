/**
 * What part of a bill's line is worth: a mirror of billing/services/credit_notes.line_share, for the credit-note form
 * and a challan's kept pieces to show what the server will store.
 *
 * All of a line credits it as stored: its taxable value (lineTaxable, as the server's line_taxable) and its heads.
 * Part of it, each figure in the same share, rounded to the paisa half up. The columns hold three decimals, so the
 * arithmetic is in whole thousandths and BigInt, as the server's Decimals are exact: floats made 7400 × 10.4 / 20.8 a
 * paisa off now and then.
 */
import { lineTaxable } from "@/utils/money";

/** A line as the API sends it (decimal strings) or as a page holds it (numbers). */
export interface ShareLine {
  quantity: string | number;
  rate: string | number;
  unit?: string;
  amount: string | number;
  cgst: string | number;
  sgst: string | number;
  igst: string | number;
}

export interface Share {
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  amount: number;
}

const thousandths = (value: string | number | undefined | null) => BigInt(Math.round((Number(value) || 0) * 1000));

/** n ÷ d to the nearest whole, half up, as ROUND_HALF_UP (away from zero). */
function roundedDiv(n: bigint, d: bigint): bigint {
  const whole = ((n < 0n ? -n : n) * 2n + d) / (2n * d);
  return n < 0n ? -whole : whole;
}

export function lineShare(line: ShareLine, quantityBack: string | number): Share {
  const back = thousandths(quantityBack);
  const quantity = thousandths(line.quantity);
  const heads = [line.cgst, line.sgst, line.igst].map(thousandths);
  const taxableRupees = lineTaxable({
    qty: Number(line.quantity) || 0, rate: Number(line.rate) || 0, unit: line.unit,
    amount: Number(line.amount) || 0, cgst: Number(line.cgst) || 0, sgst: Number(line.sgst) || 0, igst: Number(line.igst) || 0,
  });
  let taxable = BigInt(Math.round(taxableRupees * 100)) * 10n; // in thousandths
  let [cgst, sgst, igst] = heads;
  if (back !== quantity && quantity !== 0n) {
    // A figure in thousandths × back ÷ quantity is its share in thousandths; ÷ 10 more is paise.
    const paise = (figure: bigint) => roundedDiv(figure * back, quantity * 10n) * 10n;
    taxable = paise(taxable);
    [cgst, sgst, igst] = heads.map(paise);
  }
  const rupees = (n: bigint) => Number(n) / 1000;
  return {
    taxable: rupees(taxable), cgst: rupees(cgst), sgst: rupees(sgst), igst: rupees(igst),
    amount: rupees(taxable + cgst + sgst + igst),
  };
}
