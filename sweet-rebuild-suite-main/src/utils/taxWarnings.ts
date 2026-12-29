import { hasGstin } from "./gstin";
import { hsnProblem } from "./taxRules";

/**
 * The tax warnings the invoice form shows for a sales bill. Each one only warns: Save always stays available, because
 * the bill may already be written in the paper book and is only being entered.
 *
 * - GST, CGST Rule 46(f): an invoice to a buyer without a GSTIN with a taxable value of ₹50,000 or more must carry the
 *   buyer's name and address, with the State. A missing State warns too: the printed bill then has no buyer State.
 * - Income Tax's cash limit (Sec 269ST of the 1961 Act): ₹2,00,000 or more in cash may not be received for one bill,
 *   or from one person in a day. The penalty equals the cash received.
 * - Income Tax's PAN rule (Rule 114B of the 1962 Rules): a sale above ₹2,00,000 needs the buyer's PAN, or a signed Form
 *   60 from a buyer who has none. A GSTIN carries the PAN inside it.
 *
 * - GSTR-1's HSN summary (Table 12) takes codes of 4, 6 or 8 digits (C-19). A line keeps the code it was saved with,
 *   so a code corrected in Products reaches the bill when the product is picked again.
 *
 * The Income-tax Act, 2025 replaced the 1961 Act from 1 April 2026 and renumbered its sections, so the words the
 * owner reads name each rule without the old numbers.
 */
export const BUYER_ADDRESS_LIMIT = 50_000;
export const CASH_LIMIT = 200_000;
export const PAN_LIMIT = 200_000;

export type TaxWarningKey = "buyer_address" | "cash_2_lakh" | "pan" | "hsn";

export interface TaxWarning {
  key: TaxWarningKey;
  title: string;
  text: string;
}

export interface TaxWarningInput {
  /** "OUTWARD" (a sale) or "INWARD" (a purchase): only sales are checked. */
  type: string;
  /** The bill's taxable value, in rupees. */
  subtotal: number;
  /** The bill's total, in rupees. */
  total: number;
  /** "", "bank", "cash", "credit" or "mixed". */
  paymentMode: string;
  /** An undefined address, PAN or State: the form holds only a stub of this customer, so it's unknown, not blank. */
  customer?: {
    name?: string | null; gst_number?: string | null; address?: string | null; pan_number?: string | null; state_name?: string | null;
  } | null;
  /** The bill's items: a line with no name has no item picked yet. */
  lines?: { name: string; hsn: string }[];
  /** What to do about an HSN GSTR-1 won't take, where it isn't the bill form's: AI import's card (HSN review, HSN-2). */
  hsnFix?: (one: boolean) => string;
}

// The names a shop gives one general customer for counter sales. Such a record holds no buyer's own name, address
// or PAN, so the rules treat it as having none.
const COUNTER_NAME = new RegExp(
  "^(cash( (sales?|customers?|a/c|account|party|buyer))?|walk-?in( (customers?|buyer|party))?|counter( (sales?|customers?))?"
  + "|customers?|retail( (sales?|customers?))?|general( (sales?|customers?))?)$",
  "i",
);

// What people type for "no address": NA, N/A, N.A., nil, none, or only dashes and dots.
const PLACEHOLDER = /^(n\.?\s*\/?\s*a\.?|nil|none|[-.\s]+)$/i;

export function isCounterCustomer(name?: string | null): boolean {
  return COUNTER_NAME.test((name || "").trim().replace(/\s+/g, " ").replace(/^walk in\b/i, "walk-in"));
}

function missing(value: string | null | undefined): boolean {
  if (value === undefined) return false;
  const v = (value || "").trim();
  return !v || PLACEHOLDER.test(v);
}

// "a", "a and b", "a, b and c".
function listed(parts: string[]): string {
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/**
 * The lines whose HSN GSTR-1 won't take, or that have none, named, and what to do: on a bill, correct the product and
 * pick it again; elsewhere, what `fix` says.
 */
export function hsnWarning(
  lines: TaxWarningInput["lines"] = [],
  fix = (one: boolean) => `Correct ${one ? "it" : "them"} in Products, then pick the ${one ? "product" : "products"} again on this bill.`,
): TaxWarning | null {
  // A draft from before lines held their own name and HSN may have neither.
  const named = lines.map((line) => ({ name: (line.name || "").trim(), hsn: (line.hsn || "").trim() })).filter((line) => line.name);
  const wrong = named.filter((line) => !line.hsn || hsnProblem(line.hsn));
  const said = [...new Set(wrong.map((line) => `${line.name} has ${line.hsn || "none"}`))];
  if (said.length === 0) return null;
  return {
    key: "hsn",
    title: "The items' HSN codes",
    text: `GSTR-1 takes HSN codes of 4, 6 or 8 digits: ${listed(said)}. ${fix(said.length === 1)}`,
  };
}

/**
 * The bill form's HSN warning for a sale in an import's review, or "" (PR 1's hand-on to PR 2). A line's HSN is the one
 * bulk import books: the sheet's, or for a blank one its product's, which the parser fills from the product list as the
 * server does. So it is corrected in the sheet, or in Products for a line the sheet gives none, and the file uploaded
 * again: corrected in Products after the import, a bill imported kept the code it was booked with (HSN review, HSN-1).
 * Only a sale: GSTR-1's HSN summary is of sales, and a purchase's supplier code blocks no filing. A warning, not a hold:
 * the row stays ticked.
 */
export function importHsnWarning(bill: { type: string; items: { productName: string; hsn: string }[] }): string {
  if ((bill.type || "").toUpperCase() !== "OUTWARD") return "";
  return hsnWarning(bill.items.map((item) => ({ name: item.productName, hsn: item.hsn })),
    (one) => `Correct ${one ? "it" : "them"} in the sheet, or in Products if the sheet gives none, `
      + "then upload the file again.")?.text ?? "";
}

export function taxWarnings(input: TaxWarningInput): TaxWarning[] {
  if ((input.type || "").toUpperCase() !== "OUTWARD") return [];
  const hsn = hsnWarning(input.lines, input.hsnFix);
  return [...buyerWarnings(input), ...(hsn ? [hsn] : [])];
}

function buyerWarnings(input: TaxWarningInput): TaxWarning[] {
  const c = input.customer;
  if (!c) return [];
  const registered = hasGstin(c.gst_number);
  const counter = isCounterCustomer(c.name);
  const name = (c.name || "").trim() || "this customer";
  const warnings: TaxWarning[] = [];

  if (!registered && input.subtotal >= BUYER_ADDRESS_LIMIT && (counter || missing(c.address) || missing(c.state_name))) {
    // Only what is missing (W-22): a buyer with a State and no address was asked for "the address and State".
    const add = [missing(c.address) && "address", missing(c.state_name) && "State"].filter(Boolean).join(" and ");
    warnings.push({
      key: "buyer_address",
      title: "The buyer's name and address",
      text: counter
        ? "A bill to a buyer without a GSTIN, with a taxable value of ₹50,000 or more, must show the buyer's own name, "
          + "address and State (GST Rule 46(f)). Pick or add the buyer's own customer record."
        : "A bill to a buyer without a GSTIN, with a taxable value of ₹50,000 or more, must show the buyer's name, "
          + `address and State (GST Rule 46(f)). Save the bill, then add the ${add} for ${name} in Customers.`,
    });
  }
  if (input.paymentMode === "cash" && input.total >= CASH_LIMIT) {
    warnings.push({
      key: "cash_2_lakh",
      title: "Cash of ₹2,00,000 or more",
      text: "Income Tax doesn't allow receiving ₹2,00,000 or more in cash for one bill, or from one buyer in a day, and "
        + "the penalty equals the cash received. Keep the cash part below ₹2,00,000 and take the rest by bank or UPI. "
        + "Set Payment to Mixed only if the buyer paid that way.",
    });
  }
  if (input.total > PAN_LIMIT && !registered && (counter || missing(c.pan_number))) {
    warnings.push({
      key: "pan",
      title: "The buyer's PAN",
      text: "A sale above ₹2,00,000 needs the buyer's PAN for Income Tax, or a signed Form 60 if they have none. "
        + (counter
          ? "Pick or add the buyer's own customer record, with their PAN or Form 60."
          : `Save the bill, then add the PAN for ${name} in Customers.`),
    });
  }
  return warnings;
}
