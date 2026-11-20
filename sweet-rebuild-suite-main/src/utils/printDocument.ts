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
 * What is printed: a sale or a purchase ("bill", told apart by isInwardDocument), or one of the three documents on
 * the mockup board Prints.dc.html.
 */
export type PrintKind = "bill" | "challan" | "credit_note" | "practice";

/** A credit note's invoice and reason; a challan's courier note. */
export type PrintMeta = { againstNumber?: string; againstDate?: string; reason?: string; note?: string };

export type InvoiceCopy = "original" | "duplicate" | "triplicate";

/** CGST Rule 48: a goods invoice is made out in triplicate, each copy marked for whom it is. */
export const COPY_MARK: Record<InvoiceCopy, string> = {
  original: "ORIGINAL FOR RECIPIENT",
  duplicate: "DUPLICATE FOR TRANSPORTER",
  triplicate: "TRIPLICATE FOR SUPPLIER",
};

export const ALL_COPIES: InvoiceCopy[] = ["original", "duplicate", "triplicate"];

type KindWords = {
  title: string;
  /** The PDF's own name, as a viewer's title bar shows it. */
  name: string;
  subtitle?: string;
  numberLabel: string;
  /** The copies it is made out in, in order, each with its mark. */
  copies: Partial<Record<InvoiceCopy, string>>;
  totalLabel: string;
  /** The amount-in-words line's label; a challan has none. */
  wordsLabel?: string;
  declaration?: string;
  /** The space for the party to sign for the goods: what they sign to, and under the line. */
  receipt?: [string, string];
  /** Big and grey across every page. */
  watermark?: string;
  footer: string;
};

/** Each kind's words on the PDF and the phone preview. A bill's title and declaration also depend on sale or purchase. */
export const PRINT_WORDS: Record<PrintKind, KindWords> = {
  bill: {
    title: "TAX INVOICE",
    name: "Invoice",
    numberLabel: "Invoice No.",
    copies: COPY_MARK,
    totalLabel: "Total",
    wordsLabel: "Amount Chargeable (in words)",
    footer: "This is a Computer Generated Invoice",
  },
  // CGST Rule 55: goods sent on approval go on a challan, made out in triplicate (55(2)).
  challan: {
    title: "DELIVERY CHALLAN",
    name: "Delivery challan",
    subtitle: "Goods sent on approval · not a tax invoice (CGST Rule 55)",
    numberLabel: "Challan No.",
    copies: { original: "ORIGINAL FOR CONSIGNEE", duplicate: "DUPLICATE FOR TRANSPORTER", triplicate: "TRIPLICATE FOR CONSIGNER" },
    // The lines' amounts, tax included (R2-F17): it read as the taxable value Rule 55 also names.
    totalLabel: "Value of goods, with tax",
    declaration: "A tax invoice will be issued for the pieces kept. Pieces not kept come back on this challan. No payment is due on this challan.",
    receipt: ["Received the goods above in good condition", "Consignee's signature"],
    footer: "This is a computer generated delivery challan",
  },
  credit_note: {
    title: "CREDIT NOTE",
    name: "Credit note",
    numberLabel: "Credit Note No.",
    copies: { original: "ORIGINAL FOR RECIPIENT", duplicate: "DUPLICATE FOR SUPPLIER" },
    totalLabel: "Amount credited",
    wordsLabel: "Amount credited (in words)",
    declaration: "This credit note reduces the value and tax of the invoice named above for the goods returned.",
    footer: "This is a computer generated credit note",
  },
  // One copy, under its own mark: it goes to no customer. Its top says it is no bill (R2-F21); the layout is a bill's.
  practice: {
    title: "PRACTICE · NOT A BILL",
    name: "Practice bill",
    numberLabel: "Bill No.",
    copies: { original: "PRACTICE · NOT FOR A CUSTOMER" },
    totalLabel: "Total (practice)",
    wordsLabel: "Amount Chargeable (in words)",
    declaration: "Practice only. No GST is charged or collected. This is not a bill.",
    watermark: "PRACTICE",
    footer: "This is a computer generated practice bill",
  },
};

/**
 * A purchase bill is the supplier's invoice recorded in our books; printing it
 * under our own "TAX INVOICE" banner named us as the issuer and the supplier as
 * the buyer.
 */
export function documentTitle(inv: Typed, kind: PrintKind = "bill"): string {
  if (kind !== "bill") return PRINT_WORDS[kind].title;
  return isInwardDocument(inv) ? "PURCHASE RECORD" : "TAX INVOICE";
}

/**
 * The mark on each page, a page per copy: the copies asked for that the kind is made out in, else its first. A
 * purchase record prints once, unmarked ("").
 */
export function copyMarks(inv: Typed, copies?: InvoiceCopy[], kind: PrintKind = "bill"): string[] {
  if (kind === "bill" && isInwardDocument(inv)) return [""];
  const marks = PRINT_WORDS[kind].copies;
  const asked = (copies || []).filter((c) => marks[c]);
  return (asked.length ? asked : ["original" as const]).map((c) => marks[c] || "");
}

export function partyLabels(inv: Typed): { billTo: string; shipTo: string } {
  return isInwardDocument(inv)
    ? { billTo: "Supplier (Bill from)", shipTo: "Recipient (Ship to)" }
    : { billTo: "Buyer (Bill to)", shipTo: "Consignee (Ship to)" };
}

/** A bill's own declaration wins; a challan's, credit note's or practice bill's words are fixed. */
export function declarationText(inv: Typed, custom?: string | null, kind: PrintKind = "bill"): string {
  const fixed = PRINT_WORDS[kind].declaration;
  if (fixed) return fixed;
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
