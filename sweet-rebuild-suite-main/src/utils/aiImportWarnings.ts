import { bookedAmount, bookedTax } from "./aiImportLine";
import { hasGstin } from "./gstin";
import { round2 } from "./money";
import { taxWarnings, type TaxWarning } from "./taxWarnings";

type Line = Parameters<typeof bookedAmount>[0];
type Party = {
  name: string;
  gst_number?: string | null;
  address?: string | null;
  pan_number?: string | null;
  state_name?: string | null;
  businesses?: Array<string | number>;
};

/**
 * The bill form's tax warnings for a bill AI import has read, before it is created, on the buyer Create will book:
 * the bill's firm's customer of that name, else for a bill with no GSTIN another firm's of that name, which Create
 * takes (A-05), its empty address, PAN and State filled from the bill, as Create fills them; and a buyer on no file as
 * Create makes him, the bill's own name, address, PAN and State (A-05, A-22). The warnings skipped him, the paper
 * book's usual walk-in, and a cash sale of ₹2,40,000 to him warned of nothing (review of P2-G5a, M-10). A placeholder
 * like "URP" on the bill is no GSTIN, and the record's stands. The sums are rounded to the paisa, as the bill form's
 * are, so an exact ₹50,000 counts. The payment mode is the bill's as read or picked on the card: the cash limit
 * couldn't be checked before the reader read it (A-30).
 */
export function aiImportTaxWarnings(
  type: "outward" | "inward",
  bill: {
    customer_name: string;
    customer_gst_number?: string;
    customer_address?: string;
    customer_pan_number?: string;
    customer_state_name?: string;
    payment_mode?: string;
    line_items: Array<Line & { product_name?: string; hsn_code?: string }>;
  },
  customers: Party[],
  businessId?: string,
): TaxWarning[] {
  const key = (name?: string | null) => (name || "").trim().toLowerCase();
  const named = (c: Party) => key(c.name) === key(bill.customer_name);
  const record = customers.find((c) => named(c)
    && (!businessId || !c.businesses || c.businesses.map(String).includes(String(businessId))))
    ?? (hasGstin(bill.customer_gst_number) ? undefined : customers.find(named));
  const party: Party = record ?? { name: bill.customer_name };
  const total = round2(bill.line_items.reduce((s, li) => s + bookedAmount(li, type), 0));
  const tax = round2(bill.line_items.reduce((s, li) => s + bookedTax(li, type), 0));
  const filled = (own?: string | null, read?: string) => (own || "").trim() || (read || "").trim();
  return taxWarnings({
    type,
    subtotal: round2(total - tax),
    total,
    paymentMode: bill.payment_mode || "",
    customer: {
      name: party.name,
      gst_number: hasGstin(bill.customer_gst_number) ? bill.customer_gst_number : party.gst_number,
      address: filled(party.address, bill.customer_address),
      pan_number: filled(party.pan_number, bill.customer_pan_number),
      // An empty State takes the bill's too, as Create now fills it (review of P2-G5a, M-11).
      state_name: filled(party.state_name, bill.customer_state_name),
    },
    // Each line's HSN as the card holds it, the one Create sends and the server stores: passed none, a sale read as
    // 71131 was created unwarned (PR 1's hand-on to PR 2; HSN review, HSN-2). The card's HSN box corrects it, and a
    // code from the product list is that product's in Products too. A warning only: no Ready or Create waits on it.
    lines: bill.line_items.map((li) => ({ name: li.product_name || "", hsn: li.hsn_code || "" })),
    hsnFix: (one) => `Correct ${one ? "it" : "them"} on this card, and in Products if your product list has ${one ? "it" : "them"}.`,
  });
}
