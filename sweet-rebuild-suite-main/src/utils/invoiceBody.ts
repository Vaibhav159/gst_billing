import type { Invoice } from "@/utils/mockData";
import { lineItemToStoredRate } from "@/utils/gstRate";

/**
 * What a bill's create is given: the invoice, with its key and whether a duplicate warning was overridden (W-1, W-2);
 * `draftId`, the saved draft the bill is made from, removed with it; `challanLines`, the challan pieces it bills, marked
 * billed with it (billing/api/documents.py consume_for_bill), in the same transaction; `draftOwn`, without `draftId`,
 * whether a draft under the key may be the form's own lost Save draft (CHECK-2's fixes, 10.3): false, the server names
 * such a draft (409 draft_changed) instead of taking it with the bill.
 */
export type InvoiceToSend = Partial<Invoice> & {
  intentKey?: string; overrideWarnings?: boolean; draftId?: number; draftVersion?: number; draftOwn?: boolean; challanLines?: { id: number; quantity: string }[];
};

/**
 * The body of a bill's create, as POST invoices/ is sent it: one function, so the bill form sets what is on file
 * against exactly what it sends (CHECK-3's C3-1; billIntent.ts BODY_FIELDS and LINE_FIELDS name each field).
 */
// A line as the create is given it: the bill form's (productName, hsn, qty) or a stored one's (product_name, …).
type SentItem = {
  productName?: string; product_name?: string; hsn?: string; hsn_code?: string; gstRate?: unknown; gst_tax_rate?: unknown;
  qty?: unknown; quantity?: unknown; rate?: unknown; unit?: string; cgst?: number; sgst?: number; igst?: number; amount?: number;
};

export function invoiceCreateBody(data: InvoiceToSend): Record<string, unknown> {
  const apiPayload: Record<string, unknown> = {};
  if (data.intentKey) apiPayload.intent_key = data.intentKey;
  if (data.overrideWarnings) apiPayload.override_warnings = true;
  if (data.draftId) apiPayload.draft_id = data.draftId;
  // The draft's version the form holds: one saved since is a 409 draft_changed (the root fix's S3).
  if (data.draftId && data.draftVersion !== undefined) apiPayload.draft_version = data.draftVersion;
  // Without the draft it is made from: whether a draft under its key may be the form's own lost Save draft (10.3, S1).
  if (!data.draftId && data.draftOwn !== undefined) apiPayload.draft_own = data.draftOwn;
  if (data.challanLines?.length) apiPayload.challan_lines = data.challanLines;

  if (data.customerId) apiPayload.customer = data.customerId;
  if (data.businessId) apiPayload.business = data.businessId;
  if (data.invoiceNumber) apiPayload.invoice_number = data.invoiceNumber;
  if (data.invoice_date) apiPayload.invoice_date = data.invoice_date;
  if (data.type) apiPayload.type_of_invoice = data.type.toLowerCase();
  if (data.paymentMode !== undefined) apiPayload.payment_mode = data.paymentMode;
  if (data.placeOfSupply !== undefined) apiPayload.place_of_supply = data.placeOfSupply;
  if (data.total !== undefined) apiPayload.total_amount = data.total;

  if (data.items && data.items.length > 0) {
    apiPayload.line_items = (data.items as unknown as SentItem[]).map((it) => {
      // gstRate is percent (3), gst_tax_rate is the stored fraction (0.03).
      // Resolve by which key is present, not by magnitude — the magnitude
      // test stored 0.25% as 25% and 1% as 100%.
      const gstDecimal = lineItemToStoredRate(it);
      return {
        product_name: it.productName || it.product_name || "",
        hsn_code: it.hsn || it.hsn_code || "",
        gst_tax_rate: gstDecimal,
        // As typed (W-13): a 0 went as 1, and the server refused the line in words about figures nobody typed.
        quantity: it.qty ?? it.quantity ?? 1,
        rate: it.rate || 0,
        unit: it.unit || "pcs",
        cgst: it.cgst || 0,
        sgst: it.sgst || 0,
        igst: it.igst || 0,
        amount: it.amount || 0,
      };
    });
  }
  return apiPayload;
}
