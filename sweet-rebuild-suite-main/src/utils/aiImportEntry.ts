/**
 * The AI import card's bill as the page holds it: the reader's figures, the review's picks and where the bill stands.
 * Moved out of pages/AIInvoiceImport.tsx unchanged, for the batch rules, the table and the reads kept on the device
 * (P2-G5b): a util doesn't import from a page.
 */
// Mirrors backend AIInvoiceProcessor._convert_to_dict output (floats, not
// Decimal strings — see billing/utils.py).
import type { PickFields } from "./aiImportLine";

export type LineItem = {
  product_name: string;
  quantity: number;
  rate: number;
  hsn_code: string;
  gst_tax_rate: number | null; // decimal: 0.03 for 3%; null when the model read none
  amount: number;       // the line's amount as the bill prints it: its taxable value, or with tax
  unit?: string;        // as the app spells it, the product's when the bill shows none, else "" (A-15, A-16)
  printed_name?: string; // the line's words as the bill prints them, when the reader gave them (A-16)
  hsn_as_read?: string;  // the bill's short HSN, when the list's full one was taken (A-16)
  // Which of its unit and HSN the server's match filled from the list, on a line read as one of its goods: as read only,
  // made `picked` on the card (fromAiReading), never sent back (RC2-2).
  from_list?: Array<"unit" | "hsn_code">;
  // What the line held before a product was picked, and what the pick filled: a later pick replaces only that (M-9).
  picked?: { before: PickFields; filled: PickFields };
};

export type Extracted = {
  /** Legacy field: some extractions return the buyer GSTIN under this name. */
  recipient_gst_number?: string;
  buyer_gst_number: string;
  buyer_name: string;
  seller_gst_number: string;
  seller_name: string;
  invoice_number: string;
  invoice_date: string; // YYYY-MM-DD
  invoice_date_as_read?: string; // the text, when it wasn't a date (A-18)
  place_of_supply?: string;      // the 2-digit State the bill prints as its place of supply
  customer_state_name?: string;  // the other party's State, as the GST list spells it (A-30)
  payment_mode?: string;         // cash, bank, credit, mixed, or "" when the bill doesn't mark it (A-30)
  customer_name: string;       // backend promotes the "other" party here
  customer_address: string;
  customer_gst_number: string; // backend promotes the "other" party here
  customer_pan_number: string;
  customer_mobile_number: string;
  line_items: LineItem[];
  total_amount: number;
  cgst_total: number;
  sgst_total: number;
  igst_total: number;
};

export type MatchedBusiness = { id: number; name: string; gst_number: string } | null;

// Per-file state machine.
//   "duplicate" = Create dedup'd against an existing invoice; we link
//   to the existing row instead of double-creating. Distinct from
//   "created" so the UI shows "ALREADY EXISTS" vs "CREATED". A bill
//   found on file when read stays "ready", its `onFile` said (I-1).
export type FileStatus = "pending" | "processing" | "ready" | "error" | "created" | "duplicate";
export type FileEntry = {
  id: string;                  // local-only key
  file: File;
  previewUrl: string;
  type: "outward" | "inward";  // user-toggled per file
  status: FileStatus;
  extracted: Extracted | null;
  matchedBusiness: MatchedBusiness;
  businessOverrideId: string;
  errorMsg: string;
  // The server's "Bill 53 of 11-09-2026 is already on file.", once read (A-33).
  onFile: string;
  // The server's JPEG of a HEIC the browser can't show, else "" (A-31).
  preview: string;
  // Sale or purchase as found or picked: with no firm found it was a purchase unasked (review of P2-G2, R9).
  typeConfirmed: boolean;
  // Its create under way: Create All left each card's Create live, and one purchase was booked twice (A-14).
  creating: boolean;
  createdInvoiceId: number | null;
  expanded: boolean;
  // For Gemini multi-key rotation: which key (#1/2/3…) processed this
  // file and how many are configured total. Lets the badge show
  // "Gemini #2/3" so the user can see they're burning through the pool.
  keyIndex: number | null;
  keyTotal: number | null;
  // Inter-firm: both GSTINs on the bill are our own firms. The create
  // call writes TWO entries — OUTWARD for the seller (matchedBusiness)
  // and an INWARD mirror for this buyer firm.
  interFirm: boolean;
  interFirmBuyer: { id: number; name: string; gst_number?: string } | null;
  // How each side was known as one of our firms: by its GSTIN, or by its name alone (review of P2-G2, S5).
  firmMatch: { buyer?: "gstin" | "name"; seller?: "gstin" | "name" };
  // Our firms that share our side's GSTIN, the bill naming none of them: its type kept, the firm to pick (RR-6).
  sharedFirms?: Array<{ id: number; name: string; gst_number: string }>;
};

/**
 * The firm a bill is created under: its card's Firm box, which the read fills with the firm it found. One firm: un-picked
 * on the card ("Pick a firm"), the firm found still made it ready and Create All booked it there, while the card's own
 * Create was off (review R4-3).
 */
export function billFirm(entry: FileEntry): string {
  return entry.businessOverrideId;
}
