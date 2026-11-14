/**
 * What a printed document calls itself and its parties, and how a business is
 * handed to the PDF renderer. Shared by the print page and the bulk paths so
 * they cannot drift apart (audit B5, B9).
 */

type Typed = { type?: string };

export function isInwardDocument(inv: Typed): boolean {
  return String(inv.type || "").toUpperCase() === "INWARD";
}

/**
 * A purchase bill is the supplier's invoice recorded in our books; printing it
 * under our own "TAX INVOICE" banner named us as the issuer and the supplier as
 * the buyer.
 */
export function documentTitle(inv: Typed): string {
  return isInwardDocument(inv) ? "PURCHASE RECORD" : "TAX INVOICE";
}

export type InvoiceCopy = "original" | "duplicate" | "triplicate";

/** CGST Rule 48: a goods invoice is made out in triplicate, each copy marked for whom it is. */
export const COPY_MARK: Record<InvoiceCopy, string> = {
  original: "ORIGINAL FOR RECIPIENT",
  duplicate: "DUPLICATE FOR TRANSPORTER",
  triplicate: "TRIPLICATE FOR SUPPLIER",
};

export const ALL_COPIES: InvoiceCopy[] = ["original", "duplicate", "triplicate"];

export function partyLabels(inv: Typed): { billTo: string; shipTo: string } {
  return isInwardDocument(inv)
    ? { billTo: "Supplier (Bill from)", shipTo: "Recipient (Ship to)" }
    : { billTo: "Buyer (Bill to)", shipTo: "Consignee (Ship to)" };
}

export function declarationText(inv: Typed, custom?: string | null): string {
  if (custom) return custom;
  return isInwardDocument(inv)
    ? "Record of a purchase from the supplier named above, entered from their invoice. This document is not a tax invoice issued by us."
    : "We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.";
}

type BankFields = {
  bank_name?: string | null;
  bank_account_number?: string | null;
  bank_ifsc_code?: string | null;
  bank_branch_name?: string | null;
};

/** The firm's bank, as Tally prints it on a sales bill: only the lines the firm has filled in. */
export function bankDetailRows(b: BankFields): Array<[string, string]> {
  const v = (x?: string | null) => (x || "").trim();
  const rows: Array<[string, string]> = [
    ["Bank Name", v(b.bank_name)],
    ["A/c No.", v(b.bank_account_number)],
    ["Branch & IFS Code", [v(b.bank_branch_name), v(b.bank_ifsc_code)].filter(Boolean).join(" & ")],
  ];
  return rows.filter(([, value]) => value);
}

/**
 * What a bill's QR code holds on every print, for QR Verify to find that one bill (B-40): its number, the firm's GSTIN,
 * its date and its total. Bulk PDF's held JSON with the firm's name and no date; QR Verify still reads those.
 */
export function invoiceQrText(
  inv: { invoiceNumber: string; invoice_date: string; total: number },
  biz?: { gst_number?: string | null } | null,
): string {
  return `${inv.invoiceNumber}|${biz?.gst_number || ""}|${inv.invoice_date}|${inv.total}`;
}

/**
 * The renderer can only embed a signature it does not have to fetch: nginx
 * serves /media/ through signed URLs only, so a raw URL fails inside
 * react-pdf and the whole batch wedges at "Preparing n/N". The API ships the
 * image as base64 for exactly this reason; single print used it, batch and
 * bulk passed the raw URL.
 */
export function withSignatureForPdf<T extends { signature_image?: string | null; signature_image_base64?: string | null }>(biz: T | undefined | null): T {
  const b = (biz || {}) as T;
  const data = b.signature_image_base64 || null;
  return { ...b, signature_image: data && data.startsWith("data:") ? data : null };
}
