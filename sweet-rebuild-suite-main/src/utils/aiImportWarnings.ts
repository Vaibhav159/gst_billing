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
 * The bill form's tax warnings for a bill AI import has read, before it is created. The server books a sale to a
 * buyer without a GSTIN only to an existing customer of the bill's firm, matched by name, and fills that record's
 * empty address and PAN from the bill; so the warnings read the record with the bill's values in its gaps. A
 * placeholder like "URP" on the bill is no GSTIN, and the record's stands. The sums are rounded to the paisa, as the
 * bill form's are, so an exact ₹50,000 counts. AI import reads no payment mode, so the cash limit can't be checked here.
 */
export function aiImportTaxWarnings(
  type: "outward" | "inward",
  bill: {
    customer_name: string;
    customer_gst_number?: string;
    customer_address?: string;
    customer_pan_number?: string;
    line_items: Line[];
  },
  customers: Party[],
  businessId?: string,
): TaxWarning[] {
  const key = (name?: string | null) => (name || "").trim().toLowerCase();
  const record = customers.find((c) => key(c.name) === key(bill.customer_name)
    && (!businessId || !c.businesses || c.businesses.map(String).includes(String(businessId))));
  if (!record) return [];
  const total = round2(bill.line_items.reduce((s, li) => s + bookedAmount(li, type), 0));
  const tax = round2(bill.line_items.reduce((s, li) => s + bookedTax(li, type), 0));
  const filled = (own?: string | null, read?: string) => (own || "").trim() || (read || "").trim();
  return taxWarnings({
    type,
    subtotal: round2(total - tax),
    total,
    paymentMode: "",
    customer: {
      name: record.name,
      gst_number: hasGstin(bill.customer_gst_number) ? bill.customer_gst_number : record.gst_number,
      address: filled(record.address, bill.customer_address),
      pan_number: filled(record.pan_number, bill.customer_pan_number),
      state_name: record.state_name,
    },
  });
}
