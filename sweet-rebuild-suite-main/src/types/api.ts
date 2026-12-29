/**
 * API response types for Django REST Framework backend.
 * Replaces `any` types throughout the codebase.
 */

// ── Paginated Response ──
export interface PaginatedResponse<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

// ── Django API Models ──
export interface DjangoInvoice {
  id: number;
  invoice_number: string;
  invoice_date: string;
  // The list endpoint sends FK ids; detail and export payloads can nest the party.
  customer: number | { id: number; name: string };
  customer_name?: string;
  business: number | { id: number; name: string };
  business_name?: string;
  type_of_invoice: string;
  total_amount: string;
  // Added to the lines' amounts to make the total (B-42).
  round_off?: string;
  is_igst_applicable?: boolean;
  payment_mode?: string | null;
  place_of_supply?: string;
  // The party as on the bill (B-27).
  party_name?: string;
  party_address?: string;
  party_gstin?: string;
  party_state?: string;
  // Signed /api/media/ links to the AI-import scan; the raw fields are write-only.
  source_file_url?: string | null;
  source_preview_url?: string | null;
  line_items?: DjangoLineItem[];
  line_item_count?: number;
  /** On the bill's own GET only: what is filed against it. Either list non-empty locks it (C1, I1). */
  documents?: BillDocuments;
  total_tax?: string;
  total_cgst_tax?: string;
  total_sgst_tax?: string;
  total_igst_tax?: string;
  eway_bill_number?: string;
  transporter_name?: string;
  transporter_gstin?: string;
  vehicle_number?: string;
  transport_mode?: string;
  distance_km?: number | null;
  created_at?: string;
  updated_at?: string;
}

/** The credit notes against a bill and the challans whose pieces it billed. */
export interface BillDocuments {
  credit_notes: { id: number; note_number: string }[];
  challans: { id: number; challan_number: string }[];
}

export interface DjangoLineItem {
  id: number;
  invoice: number;
  product?: number;
  product_name: string;
  item_name?: string;
  hsn_code: string;
  gst_tax_rate: string;
  quantity: string;
  rate: string;
  amount: string;
  cgst: string;
  sgst: string;
  igst: string;
  unit?: string;
}

export interface DjangoBusiness {
  id: number;
  name: string;
  gst_number: string;
  pan_number?: string;
  mobile_number: string;
  email?: string;
  address?: string;
  state_name?: string;
  bank_name?: string;
  bank_account_number?: string;
  bank_ifsc_code?: string;
  bank_branch_name?: string;
  invoice_prefix?: string;
  // Upload-only: the API never returns signature_image. Read the signed
  // signature_image_url, or signature_image_base64 for PDFs.
  signature_image_url?: string | null;
  signature_image_base64?: string | null;
  primary_color_theme?: string;
  total_revenue?: string;
  total_purchases?: string;
  customer_count?: number;
  invoice_count?: number;
}

export interface DjangoCustomer {
  id: number;
  name: string;
  gst_number?: string;
  pan_number?: string;
  mobile_number?: string;
  email?: string;
  address?: string;
  state_name?: string;
  businesses?: number[];
  total_revenue?: string;
  invoice_count?: number;
}

export interface DjangoProduct {
  default_unit?: string;
  id: number;
  name: string;
  hsn_code: string;
  gst_tax_rate: string;
  description?: string;
  created_at?: string;
  // annotations from the product list endpoint
  total_revenue?: number | string;
  qty_sold?: number | string;
  usage_count?: number | string;
}

/** One bill naming the product, with the product's quantity and amount on it. */
export interface ProductSalesBill {
  id: number; invoice_number: string; invoice_date: string; customer_id: number; customer_name: string;
  type_of_invoice: string; qty: number; amount: number;
}

/** GET products/:id/sales/ (D-11): a product's figures, sales by month, top buyers, latest bills and latest sales, in
 * the dates asked for. The figures as the product list counts them: sales' revenue and quantity, and every line naming
 * it. */
export interface ProductSalesResponse {
  total_revenue: number;
  qty_sold: number;
  usage_count: number;
  tax: number;
  monthly: { year: number; month: number; qty: number; amount: number; tax: number }[];
  top_customers: { id: number; name: string; qty: number; revenue: number }[];
  /** The eight latest bills, purchases too. */
  recent_invoices: ProductSalesBill[];
  /** The eight latest sales, which a phone lists (round-2 review M-2). */
  recent_sales: ProductSalesBill[];
}

// ── Dashboard Stats ──
export interface DashboardStatsResponse {
  totals: {
    outward: number;
    inward: number;
    net: number;
    tax: number;
    inward_tax: number;
    count: number;
    outward_count?: number;
    inward_count?: number;
  };
  monthly: Array<{
    month: number;
    year: number;
    outward_total: number;
    inward_total: number;
    outward_count: number;
    inward_count: number;
  }>;
  top_customers: Array<{
    customer_id: number;
    customer__name: string;
    total: number;
  }>;
  top_products: Array<{
    product_name: string;
    total: number;
    count: number;
  }>;
  recent_invoices: DjangoInvoice[];
  tax_distribution?: {
    cgst: number;
    sgst: number;
    igst: number;
  };
}

// ── GST Summary ──
export interface GSTSummaryResponse {
  rate_slabs: {
    outward: RateSlabRow[];
    inward: RateSlabRow[];
  };
  /** The period's bills' totals, round-off and all (B-42): a slab's total is its lines'. */
  invoice_totals?: { outward: number; inward: number };
  hsn_summary: HSNRow[];
  gstr3b: GSTR3BData;
  /** From 1 Oct to 30 Nov: last year's purchases carrying GST in months not marked filed, before their credit closes
   *  (Sec 16(4)). Null the rest of the year. */
  last_year_credit?: { fy: string; closes: string; purchases: number } | null;
}

export interface RateSlabRow {
  rate: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  invoice_count: number;
}

export interface HSNRow {
  hsn_code: string;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  qty: number;
  count: number;
}

export interface GSTR3BData {
  output_tax: { cgst: number; sgst: number; igst: number; total: number };
  input_tax_credit: { cgst: number; sgst: number; igst: number; total: number };
  /** Cash due after Rule 88A credit use; null across firms (one GSTIN only). */
  net_payable: { cgst: number; sgst: number; igst: number; total: number } | null;
  itc_carry_forward?: { cgst: number; sgst: number; igst: number; total: number } | null;
}

// ── Audit Log ──
export interface DjangoAuditLog {
  id: number;
  action: string;
  entity: string;
  entity_id: number;
  entity_name: string;
  user: number | null;
  user_name: string;
  details: string;
  changes: Record<string, { old: string | null; new: string | null }> | null;
  timestamp: string;
  can_undo: boolean;
}

// ── Next Invoice Number ──
export interface NextInvoiceNumberResponse {
  next_invoice_number: string;
}

// ── Duplicate Check ──
export interface DuplicateCheckResponse {
  exists: boolean;
  message: string;
}

// ── Profile ──
export interface ProfileResponse {
  id: number;
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  full_name: string;
  date_joined?: string;
}

// ── Documents beside the bills: drafts, delivery challans, credit notes ──
// billing/api/documents.py. Money arrives as decimal strings, as a bill's does.
export interface DocumentLine {
  id: number;
  product_name: string;
  hsn_code: string;
  unit: string;
  gst_tax_rate: string;
  quantity: string;
  rate: string;
  cgst: string;
  sgst: string;
  igst: string;
  amount: string;
  taxable: string;
  position: number;
}

export interface DocumentParty {
  party_name: string;
  party_address: string;
  party_gstin: string;
  party_state: string;
  place_of_supply: string;
}

export type ChallanLineState = "with_buyer" | "billed" | "returned";

export interface DjangoChallanLine extends DocumentLine {
  state: ChallanLineState;
  invoice: number | null;
  invoice_number: string;
  invoice_date: string | null;
  returned_on: string | null;
}

export interface DjangoChallan extends DocumentParty {
  id: number;
  business: number;
  business_name: string;
  customer: number;
  challan_number: string;
  challan_date: string;
  note: string;
  lines: DjangoChallanLine[];
  pieces: number;
  with_buyer: number;
  value: string;
  value_with_buyer: string;
  status: "open" | "closed";
  /** Six months from the challan's date: a bill is due then for pieces not back (s.31(7)). */
  due_date: string;
  created_by_name: string;
  created_at: string;
  updated_at: string;
}

export interface DjangoCreditNoteLine extends DocumentLine {
  source_line_id: number | null;
}

export interface DjangoCreditNote extends DocumentParty {
  id: number;
  business: number;
  business_name: string;
  customer: number;
  invoice: number;
  invoice_number: string;
  invoice_date: string;
  note_number: string;
  note_date: string;
  reason: "returned";
  round_off: string;
  total_amount: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  lines: DjangoCreditNoteLine[];
  created_by_name: string;
  created_at: string;
}

export interface DjangoBillDraft {
  id: number;
  business: number | null;
  business_name: string;
  customer: number | null;
  label: string;
  invoice_number: string;
  invoice_date: string | null;
  /** The bill form as it was saved: its header and lines. On the draft's own GET only (R2-F19). */
  data?: Record<string, unknown>;
  /** Its lines, on the list (which leaves `data` out). */
  item_count?: number;
  total: string;
  /** Sent back with a save; a save over someone else's is a 409. */
  version: number;
  /** Its key (one intent, one record): sent with its create, or made by the server; a save never changes it. The bill made from it carries it. */
  intent_key: string | null;
  created_by_name: string;
  updated_by_name: string;
  created_at: string;
  updated_at: string;
}

/**
 * A create's answer (draft, challan or credit note) when its `intent_key` is already on file: a 200 with the record on
 * file and the server's words, nothing made twice (notes/pr2/walk-fixes/CONTRACT.md §1.3, §4).
 */
export type AlreadyBooked<T> = T & { already_booked?: boolean; detail?: string };

/**
 * A draft saved since the form that sends it opened it (409 `draft_changed`, the root fix's S5): on Create (named, or
 * not named, at version 2 or more under its key: DR-5) and on Save draft. Who saved it and what it holds now, so the
 * page shows it beside what the form holds; `version` is the one a "Create mine" or "Save mine over it" sends.
 */
export interface DraftChanged {
  error: "draft_changed";
  detail: string;
  version: number;
  draft: { id: number; version: number; label: string; customer: number | null; invoice_date: string | null; total: string; updated_by_name: string; updated_at: string };
}

/** The bill a draft's create names when a bill is on file under its key (409 `already_billed`, review RW-7): nothing was kept. */
export interface BillUnderKey {
  id: number;
  invoice_number: string;
  invoice_date: string;
  party: string;
  /** Its customer's id and its total ("61800.00"), so the page can ask whether it is what the form holds (the scoped review's FV-2). Missing from an older server. */
  customer?: number;
  total_amount?: string;
}

/** The note a 409 `duplicate_credit_note` names: on file, crediting the same pieces of the bill. */
export interface CreditNoteOnFile {
  id: number;
  note_number: string;
  note_date: string;
}

/** One number series of a period, as GSTR-1's Table 13 lists it. */
export interface DocumentSeriesRow {
  num: number;
  from: string;
  to: string;
  totnum: number;
  cancel: number;
  net_issue: number;
}

export interface ChallanSummary {
  count: number;
  series: DocumentSeriesRow[];
}

// ── Credit notes in the returns (billing/services/gstr1.py, C-30) ──
// Challans and drafts reach none of these (the user's choice, 20 Nov 2026).

/** gst_summary's gstr3b.credit_notes: the period's notes, which gstr3b.output_tax is already net of. */
export interface CreditNoteHeads {
  count: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
}

/** One credit note as gstr_export's gstr1.credit_notes lists it: the table it files under, its figures positive. */
export interface Gstr1CreditNoteRow {
  id: number;
  nt_num: string;
  /** YYYY-MM-DD. */
  nt_dt: string;
  party_name: string;
  invoice_id: number;
  inum: string;
  /** CDNR (registered buyer), CDNUR (a B2CL bill), or taken off the B2CS row for its State and rate. */
  table: "cdnr" | "cdnur" | "b2cs";
  pos: string;
  val: number;
  txval: number;
  camt: number;
  samt: number;
  iamt: number;
}

/** The portal file's Table 13: doc_num 1 is invoices for outward supply, 5 credit notes. */
export interface PortalDocIssue {
  doc_det: { doc_num: number; docs: DocumentSeriesRow[] }[];
}

/** The portal file's own taxable value by table; the notes' tables as minus figures. */
export interface PortalTaxableByTable {
  b2b: number;
  b2cl: number;
  b2cs: number;
  cdnr?: number;
  cdnur?: number;
}

/** What the portal file counted: bills by table, and the month's notes by where they were filed. */
export interface PortalInvoiceCounts {
  b2b: number;
  b2cl: number;
  b2cs: number;
  cdnr?: number;
  cdnur?: number;
  b2cs_notes?: number;
}
