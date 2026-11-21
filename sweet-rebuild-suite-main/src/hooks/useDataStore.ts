import { useState, useEffect, useCallback, useRef } from "react";
import type { DjangoInvoice, DjangoProduct, ProductSalesResponse } from "@/types/api";
import api from "@/utils/api";
import { logger } from "@/utils/logger";
import { formatApiError } from "@/utils/apiError";

import { Invoice, Product } from "@/utils/mockData";
import { rateToPercent, lineItemToStoredRate, percentToRate } from "@/utils/gstRate";
import { fyBounds, fyMonthBounds } from "@/utils/localDate";
import { halveTax, lineTaxable, round2 } from "@/utils/money";
import { SAVE_TIME_LIMIT_MS } from "@/utils/billIntent";
// Re-exported: several pages import { Invoice } from this module because it
// is where the invoice hooks live.
export type { Invoice, Product };

/**
 * Extracts relative URL from a DRF absolute `next` URL.
 * DRF returns e.g. "http://localhost:8000/api/invoices/?page=2"
 * We need just "invoices/?page=2" for our axios baseURL.
 */
function parseNextUrl(absoluteUrl: string | null): string | null {
  if (!absoluteUrl) return null;
  try {
    const u = new URL(absoluteUrl);
    return u.pathname.replace(/^\/api\//, '') + u.search;
  } catch {
    return null;
  }
}

/**
 * Fetches all pages from a DRF paginated endpoint (opt-in only).
 * Use sparingly — only for pages that truly need aggregated data (e.g. Dashboard).
 */
export async function fetchAllPages<T = any>(endpoint: string): Promise<T[]> {
  return (await fetchAllPagesCounted<T>(endpoint)).rows;
}

/** fetchAllPages, plus the `count` the server reported on its last page (null if it sent none). */
export async function fetchAllPagesCounted<T = any>(endpoint: string): Promise<{ rows: T[]; count: number | null }> {
  let count: number | null = null;
  const allResults: T[] = [];
  // A row saved while we walk moves every row below it one place down the
  // list, so the last row of one page can come back first on the next: keep
  // each id once, or a backup holds it twice and a statement sums it twice.
  const seen = new Set<string>();
  const add = (rows: T[]) => {
    for (const row of rows) {
      const id = (row as { id?: unknown } | null)?.id;
      if (id != null) {
        if (seen.has(String(id))) continue;
        seen.add(String(id));
      }
      allResults.push(row);
    }
  };
  let url: string | null = endpoint;
  while (url) {
    const res = await api.get(url);
    const data = res.data;
    if (data && Array.isArray(data.results)) {
      add(data.results);
      if (typeof data.count === "number") count = data.count;
      url = parseNextUrl(data.next);
    } else if (Array.isArray(data)) {
      add(data);
      url = null;
    } else {
      url = null;
    }
  }
  return { rows: allResults, count };
}

export interface Business {
  id: string; // DRF returns int id normally, but we can treat as string or number
  name: string;
  address: string;
  gst_number: string;
  mobile_number: string;
  pan_number?: string | null;
  bank_name?: string | null;
  bank_account_number?: string | null;
  bank_ifsc_code?: string | null;
  bank_branch_name?: string | null;
  state_name?: string | null;
  invoice_prefix?: string;
  primary_color_theme?: string;
  // Never returned by the API (upload-only). withSignatureForPdf sets it to
  // the signature_image_base64 data URI for the PDF renderer.
  signature_image?: string | null;
  signature_image_url?: string | null;
  signature_image_base64?: string | null;
  email?: string | null;
  // The credit on the portal's credit ledger when the firm started with the app, at the start of its month (C-06).
  opening_credit_cgst?: string;
  opening_credit_sgst?: string;
  opening_credit_igst?: string;
  opening_credit_month?: string | null;
  created_at?: string;
  updated_at?: string;
  total_revenue?: number;
  total_purchases?: number;
  customer_count?: number;
  invoice_count?: number;
}

export interface Customer {
  id: string; // From DRF
  name: string;
  address?: string | null;
  gst_number?: string | null;
  pan_number?: string | null;
  mobile_number?: string | null;
  email?: string | null;
  state_name?: string | null;
  created_at?: string;
  updated_at?: string;
  businesses?: string[]; // array of business IDs string or int
  tags?: string[];
  total_revenue?: number;
  invoice_count?: number;
}

export interface DashboardStats {
  totals: {
    inward: number;
    outward: number;
    net: number;
    count: number;
    tax: number;
    inward_tax: number;
    outward_count?: number;
    inward_count?: number;
  };
  monthly: any[];
  tax_distribution?: {
    cgst: number;
    sgst: number;
    igst: number;
  };
  top_customers: {
    id: string;
    name: string;
    total: number;
  }[];
  top_products: {
    // The product on file by that name, null when there's none (B-32).
    id?: number | null;
    name: string;
    total: number;
    qty: number;
    hsn?: string;
    unit?: string;
    // How many units its lines carry: more than one, and the quantity adds them up (review of C-36, M-2).
    unit_variants?: number;
  }[];
  recent_invoices: any[];
}






// ── Typed hooks ──

function getFinancialYear(date: string) {
  if (!date) return "";
  const d = new Date(date);
  const m = d.getMonth();
  const y = d.getFullYear();
  if (m < 3) return `${y - 1}-${y.toString().slice(-2)}`;
  return `${y}-${(y + 1).toString().slice(-2)}`;
}

export function mapDjangoInvoice(inv: DjangoInvoice): Invoice {
  const hasItems = Array.isArray(inv.line_items) && inv.line_items.length > 0;
  
  const items = (inv.line_items || []).map((item: any) => ({
    productId: String(item.product || item.id || ""),
    productName: item.product_name || item.item_name || "",
    hsn: item.hsn_code || "",
    gstRate: rateToPercent(item.gst_tax_rate),
    qty: parseFloat(item.quantity) || 0,
    rate: parseFloat(item.rate) || 0,
    unit: item.unit || "gms",
    amount: parseFloat(item.amount) || 0,
    cgst: parseFloat(item.cgst) || 0,
    sgst: parseFloat(item.sgst) || 0,
    igst: parseFloat(item.igst) || 0,
  }));

  // Each line's taxable as stored, not weight × rate again, and every sum to the paisa (B-28): bills missed their
  // total by a paisa, and a CSV carried 31499.809999999998.
  let subtotal = hasItems ? round2(items.reduce((sum: number, it) => sum + lineTaxable(it), 0)) : 0;
  let totalCGST = round2(items.reduce((sum: number, it) => sum + it.cgst, 0));
  let totalSGST = round2(items.reduce((sum: number, it) => sum + it.sgst, 0));
  let totalIGST = round2(items.reduce((sum: number, it) => sum + it.igst, 0));
  
  // Use annotated total_tax if line_items is empty/missing
  const itemBasedTax = round2(totalCGST + totalSGST + totalIGST);
  const totalTax = itemBasedTax > 0 ? itemBasedTax : (parseFloat(inv.total_tax || "0") || 0);
  
  // If line items didn't have cgst/sgst/igst breakdown, infer from totalTax + isIGST flag
  if (itemBasedTax === 0 && totalTax > 0) {
    const isIGST = inv.is_igst_applicable || false;
    if (isIGST) {
      totalIGST = totalTax;
    } else {
      ({ cgst: totalCGST, sgst: totalSGST } = halveTax(totalTax));
    }
  }

  // Prefer the API-provided total_amount (always accurate), fall back to calculated
  const apiTotal = parseFloat(inv.total_amount) || 0;
  // The bill's round-off as the server stores it (B-42): a sale's rounding to the rupee, a purchase's as billed. This
  // used to round every total here and invent a round-off the server never stored: printed bills showed Rs 566 where
  // the books held 566.05, and re-importing an export adopted the rounded figure as truth.
  const roundedOff = round2(parseFloat(inv.round_off ?? "0") || 0);
  const calculatedTotal = subtotal + totalTax + roundedOff;
  // The server's figure, to the paisa.
  const rawTotal = Math.round((apiTotal > 0 ? apiTotal : calculatedTotal) * 100) / 100;

  // Also fix subtotal: if line items are missing, derive from total - tax - round-off
  if (subtotal === 0 && apiTotal > 0) {
    subtotal = round2(apiTotal - totalTax - roundedOff);
  }

  return {
    id: String(inv.id),
    invoiceNumber: inv.invoice_number || "",
    invoice_date: inv.invoice_date || "",
    customerId: String(typeof inv.customer === 'object' ? inv.customer.id : (inv.customer || "")),
    customerName: inv.customer_name || (typeof inv.customer === 'object' ? inv.customer.name : ""),
    businessId: String(typeof inv.business === 'object' ? inv.business.id : (inv.business || "")),
    businessName: inv.business_name || (typeof inv.business === 'object' ? inv.business.name : ""),
    type: (inv.type_of_invoice || "OUTWARD").toUpperCase() as Invoice["type"],
    isIGST: inv.is_igst_applicable || false,
    items,
    subtotal,
    totalCGST,
    totalSGST,
    totalIGST,
    totalTax,
    total: rawTotal,
    roundedOff,
    paymentMode: inv.payment_mode || "",
    placeOfSupply: inv.place_of_supply || "",
    // Once saved, the bill page stops asking for one (B-31). List rows don't carry it.
    eway_bill_number: inv.eway_bill_number || "",
    // Saved "pending", before the number: a viewer's bill page opens the e-way form read-only on these too (review
    // R-3). Not the vehicle type or mode, which every bill holds by default.
    transporter_name: inv.transporter_name || "",
    transporter_gstin: inv.transporter_gstin || "",
    vehicle_number: inv.vehicle_number || "",
    distance_km: inv.distance_km ?? undefined,
    party: inv.party_name === undefined ? undefined : {
      name: inv.party_name || "", address: inv.party_address || "", gst_number: inv.party_gstin || "", state_name: inv.party_state || "",
    },
    financialYear: getFinancialYear(inv.invoice_date),
    createdAt: inv.created_at || "",
    updatedAt: inv.updated_at || "",
    lineItemCount: hasItems ? items.length : (inv.line_item_count || 0),
    // Audit-trail source image (populated by AI Import): signed, expiring
    // /api/media/ links. The plain /media/ path is a 404 behind nginx.
    sourceFile: inv.source_file_url || null,
    sourcePreview: inv.source_preview_url || null,
  };
}

export function mapDjangoProduct(prod: DjangoProduct): Product {
  return {
    id: String(prod.id),
    name: prod.name || "",
    hsn: prod.hsn_code || "",
    gstRate: rateToPercent(prod.gst_tax_rate),
    description: prod.description || "",
    createdAt: prod.created_at || "",
    defaultUnit: (prod.default_unit || "gms") as Product["defaultUnit"],
    total_revenue: Number(prod.total_revenue) || 0,
    qty_sold: Number(prod.qty_sold) || 0,
    usage_count: Number(prod.usage_count) || 0,
  };
}

export interface InvoiceFilters {
  search?: string;
  businessId?: string;
  customerId?: string;
  typeFilter?: string;  // "all" | "OUTWARD" | "INWARD"
  paymentFilter?: string; // "all" | "bank" | "cash" | "credit" | "mixed" | "none"
  gstRate?: string;     // reconciliation drill-down: invoices with lines at this % slab
  segment?: string;     // "b2b" | "b2c" — registered vs unregistered customers
  fyFilter?: string;    // "all" | "2024-25" etc.
  monthFilter?: string; // "all" | "1"-"12"
  startDate?: string;   // "YYYY-MM-DD" explicit date range override
  endDate?: string;     // "YYYY-MM-DD" explicit date range override
  // Data-quality drill-downs from DataQualityBanner:
  dups?: boolean;       // only invoices with collision in (biz, no, FY, type)
  empty?: boolean;      // only invoices with zero line items
  noHsn?: boolean;      // only invoices with at least one HSN-less line item
  badHsn?: boolean;     // only sales with an HSN that isn't 4, 6 or 8 digits (C-19)
  // The list's sort, as the server's `ordering` ("-total_amount"): the server sorts every bill, not the page loaded
  // (B-14). None is the server's own order, newest first. The stat cards' request leaves it out.
  ordering?: string;
}

/**
 * Compute start_date and end_date from FY + optional month filter.
 * FY "2024-25" → April 2024 to March 2025.
 */
function buildDateRange(fyFilter?: string, monthFilter?: string): { start_date?: string; end_date?: string } {
  if (!fyFilter || fyFilter === "all") return {};

  const [startYearStr] = fyFilter.split("-");
  const startYear = parseInt(startYearStr);
  if (isNaN(startYear)) return {};

  // Built as strings. Constructing a local-midnight Date and serializing it
  // with toISOString() subtracts the UTC offset, so under IST every period
  // asked for the previous period's closing day and dropped its own —
  // 2026-03-31..2027-03-30 for FY 2026-27, losing 31 March entirely.
  if (monthFilter && monthFilter !== "all") {
    const { start, end } = fyMonthBounds(startYear, parseInt(monthFilter));
    return { start_date: start, end_date: end };
  }

  const { start, end } = fyBounds(startYear);
  return { start_date: start, end_date: end };
}

export function buildInvoiceParams(f: InvoiceFilters = {}): URLSearchParams {
  const params = new URLSearchParams();

  if (f.search) params.set("search", f.search);
  if (f.businessId && f.businessId !== "all") params.set("business_id", f.businessId);
  if (f.customerId && f.customerId !== "all") params.set("customer_id", f.customerId);
  if (f.typeFilter && f.typeFilter !== "all") {
    params.set("type_of_invoice", f.typeFilter.toLowerCase());
  }
  if (f.paymentFilter && f.paymentFilter !== "all") {
    params.set("payment_mode", f.paymentFilter);
  }
  if (f.gstRate) {
    params.set("gst_rate", f.gstRate);
  }
  if (f.segment) {
    params.set("segment", f.segment);
  }

  // An explicit range (the GST page's drill-down) wins over FY and month, as in the summary cards' request.
  const dateRange = f.startDate && f.endDate
    ? { start_date: f.startDate, end_date: f.endDate }
    : buildDateRange(f.fyFilter, f.monthFilter);
  if (dateRange.start_date) params.set("start_date", dateRange.start_date);
  if (dateRange.end_date) params.set("end_date", dateRange.end_date);

  // Data-hygiene drill-downs (DataQualityBanner)
  if (f.dups) params.set("dups", "1");
  if (f.empty) params.set("empty", "1");
  if (f.noHsn) params.set("no_hsn", "1");
  if (f.badHsn) params.set("bad_hsn", "1");
  if (f.ordering) params.set("ordering", f.ordering);
  return params;
}

/**
 * Every invoice matching the filters, all pages, mapped. Exports, statements,
 * backups and duplicate checks used the first page (50) while their headers
 * claimed the full count; a fetchAllPages helper existed and nothing used it.
 */
export async function fetchAllInvoices(filters?: InvoiceFilters, opts: { withItems?: boolean } = {}): Promise<Invoice[]> {
  const params = buildInvoiceParams(filters || {});
  params.set("page_size", "200");
  if (opts.withItems) params.set("include_items", "true");
  const rows = await fetchAllPages<any>(`invoices/?${params.toString()}`);
  return rows.map(mapDjangoInvoice);
}

// pageSize: how many the first page holds. A page showing five asks for few (B-24): the bill page read 50 to show 5.
export function useInvoices(filters?: InvoiceFilters, enabled = true, pageSize = 50) {
  const [items, setItems] = useState<Invoice[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [nextUrl, setNextUrl] = useState<string | null>(null);
  const [totalCount, setTotalCount] = useState(0);

  // Serialize filters to a stable string for useCallback dep
  const filterKey = JSON.stringify(filters || {});
  // The list's own query, and whether a delete has moved the bills under the next page (review of B-37, I1).
  const queryRef = useRef(new URLSearchParams());
  const pagesMovedRef = useRef(false);
  // Whether the last page-1 reload failed, which stops the list asking for it again by itself (review of B-37, F1).
  const reloadFailedRef = useRef(false);
  // Each new list is numbered and an answer for an earlier one dropped, as useLatest does (review of B-14, M2): a
  // slower answer to the sort before replaced the rows of the sort picked last, and a Load More page asked for before
  // a sort was added to the new rows.
  const listRef = useRef(0);
  // The order the rows on hand came in, which a page's day headers follow until the next order's rows come (review
  // of B-14, S2). undefined is the server's own, newest first.
  const [rowsOrdering, setRowsOrdering] = useState<string | undefined>(undefined);
  // The bills deleted in this list, kept out of every later answer: one asked for before a delete brought its bill back
  // (review of B-37, S1). `fresh` gives an answer's rows without them, and how many it dropped.
  const deletedRef = useRef(new Set<string>());
  const fresh = (rows: Invoice[]) => {
    const kept = rows.filter((inv) => !deletedRef.current.has(String(inv.id)));
    return { kept, dropped: rows.length - kept.length };
  };

  const fetchInvoices = useCallback(async () => {
    if (!enabled || !localStorage.getItem("gst_access_token")) return;
    const list = ++listRef.current;
    setIsLoading(true);
    setError(null);
    try {
      const params = buildInvoiceParams(filters || {});
      params.set("page_size", String(pageSize));
      queryRef.current = params;
      pagesMovedRef.current = false;
      reloadFailedRef.current = false;

      const qs = params.toString();
      const url = `invoices/${qs ? `?${qs}` : ""}`;
      const res = await api.get(url);
      if (list !== listRef.current) return;
      const data = res.data;
      const results = Array.isArray(data) ? data : (data.results || []);
      const { kept, dropped } = fresh(results.map(mapDjangoInvoice));
      setItems(kept);
      setRowsOrdering(filters?.ordering);
      setNextUrl(parseNextUrl(data.next || null));
      setTotalCount((data.count ?? results.length) - dropped);
    } catch (e) {
      if (list !== listRef.current) return;
      logger.error("Failed to fetch invoices", e);
      setError(formatApiError(e, "Could not load invoices."));
    } finally {
      if (list === listRef.current) setIsLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, enabled, pageSize]);

  const loadMore = useCallback(async () => {
    // Not while a new list loads: its next page isn't known yet, and the old list's was added under the new rows
    // (review of B-14, m1).
    if (!nextUrl || isLoadingMore || isLoading) return;
    const list = listRef.current;
    const reload = pagesMovedRef.current;
    setIsLoadingMore(true);
    try {
      if (reload) {
        // After a delete every later bill has moved up: the next page skipped as many bills as were deleted, and at a
        // page's end it no longer existed (a 404 at each press). Page 1 again, for every row shown and 50 more, in
        // their place (review of B-37, I1). As whole pages of 50, and the next link a page of 50 after them: every
        // later press asked as many as the reload had, 199 or up to 1,000 a press (review of B-37, S6).
        const size = Math.min(Math.ceil((items.length + 50) / 50) * 50, 1000);
        const params = new URLSearchParams(queryRef.current);
        params.set("page_size", String(size));
        // Cleared as it is asked for: a delete while it is on its way moves the pages again.
        pagesMovedRef.current = false;
        const res = await api.get(`invoices/?${params.toString()}`);
        if (list !== listRef.current) return;
        const data = res.data;
        const { kept, dropped } = fresh((data.results || []).map(mapDjangoInvoice));
        setItems(kept);
        params.set("page", String(size / 50 + 1));
        params.set("page_size", "50");
        setNextUrl(data.next ? `invoices/?${params.toString()}` : null);
        setTotalCount((data.count ?? kept.length + dropped) - dropped);
        // A press that works ends an earlier press's error, here and below: it stayed, and the list, once emptied, said
        // "Couldn't load this data" (review of B-37, F1).
        reloadFailedRef.current = false;
        setError(null);
        return;
      }
      const res = await api.get(nextUrl);
      if (list !== listRef.current) return;
      const data = res.data;
      const { kept } = fresh((data.results || []).map(mapDjangoInvoice));
      setItems((prev) => [...prev, ...kept]);
      setNextUrl(parseNextUrl(data.next || null));
      setError(null);
    } catch (e) {
      if (list !== listRef.current) return;
      // A page-1 reload that failed leaves the pages moved, so the next press asks for page 1 again: the next link from
      // before the delete skips bills, or is past the end (a 404).
      if (reload) { pagesMovedRef.current = true; reloadFailedRef.current = true; }
      logger.error("Failed to load more invoices", e);
      setError(formatApiError(e, "Could not load more invoices."));
    } finally {
      setIsLoadingMore(false);
    }
  }, [nextUrl, isLoadingMore, isLoading, items.length]);

  // A delete that empties the rows on screen while more remain brings the next ones at once: the list said "No
  // invoices found" above "Load More (0 of 30)" (review of B-37, S2). Not again after that reload failed, which shows
  // its error and Retry: it would be asked for again at once, and again, while the server failed. Only after its own
  // failure: any Load More's error stopped it (review of B-37, F1).
  useEffect(() => {
    if (items.length === 0 && nextUrl && pagesMovedRef.current && !reloadFailedRef.current) void loadMore();
  }, [items.length, nextUrl, loadMore]);

  useEffect(() => {
    fetchInvoices();
  }, [fetchInvoices]);

  const getById = useCallback((id: string | number) => {
    return items.find((it) => String(it.id) === String(id)) || null;
  }, [items]);

  /**
   * `intentKey` is the bill's key (walkthrough W-1; CONTRACT.md §1): every create of one bill sends the same, and the
   * server books it once. `overrideWarnings` records a purchase the server called a duplicate (W-2).
   */
  const create = async (data: Partial<Invoice> & { intentKey?: string; overrideWarnings?: boolean }) => {
    // Single-round-trip create: invoice fields + line items in one POST.
    // Backend (InvoiceViewSet.create) bulk-creates the items + sets the
    // total in the same transaction.
    const apiPayload: Record<string, any> = {};
    if (data.intentKey) apiPayload.intent_key = data.intentKey;
    if (data.overrideWarnings) apiPayload.override_warnings = true;

    if (data.customerId) apiPayload.customer = data.customerId;
    if (data.businessId) apiPayload.business = data.businessId;
    if (data.invoiceNumber) apiPayload.invoice_number = data.invoiceNumber;
    if (data.invoice_date) apiPayload.invoice_date = data.invoice_date;
    if (data.type) apiPayload.type_of_invoice = data.type.toLowerCase();
    if (data.paymentMode !== undefined) apiPayload.payment_mode = data.paymentMode;
    if (data.placeOfSupply !== undefined) apiPayload.place_of_supply = data.placeOfSupply;
    if (data.total !== undefined) apiPayload.total_amount = data.total;

    if (data.items && data.items.length > 0) {
      apiPayload.line_items = data.items.map((it: any) => {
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

    // Its own time limit (W-7), not every request's: a save never answered showed "Saving…" for good.
    const res = await api.post<any>("invoices/", apiPayload, { timeout: SAVE_TIME_LIMIT_MS });
    const createdInvoice = res.data;

    setItems((prev) => [...prev, mapDjangoInvoice(createdInvoice)]);
    return createdInvoice;
  };

  // `version`: the bill's updated_at as the form loaded it. The server refuses a bill changed since with a 409, where
  // the second of two tabs' saves took it whole and the first change was lost (W-5).
  const update = async (id: string | number, updates: Partial<Invoice>, version?: string) => {
    // Map frontend field names to Django API field names
    const invoiceFields: Record<string, any> = {};
    if (updates.customerId) invoiceFields.customer = updates.customerId;
    if (updates.businessId) invoiceFields.business = updates.businessId;
    if (updates.invoiceNumber) invoiceFields.invoice_number = updates.invoiceNumber;
    if (updates.invoice_date) invoiceFields.invoice_date = updates.invoice_date;
    if (updates.type) invoiceFields.type_of_invoice = updates.type.toLowerCase();
    if (updates.paymentMode !== undefined) invoiceFields.payment_mode = updates.paymentMode;
    if (updates.placeOfSupply !== undefined) invoiceFields.place_of_supply = updates.placeOfSupply;

    // Single round-trip: invoice fields + line items in one call.
    // The combined endpoint replaces the old PATCH + update_line_items pair
    // (was 3+s on Neon Singapore, now ~500ms).
    if (updates.items && updates.items.length > 0) {
      const res = await api.post<any>(`invoices/${id}/update_line_items/`, {
        ...(version ? { version } : {}),
        invoice: invoiceFields,
        line_items: updates.items.map((it: any) => {
          const gstDecimal = lineItemToStoredRate(it);
          return {
            product_name: it.productName || it.product_name || "",
            hsn_code: it.hsn || it.hsn_code || "",
            gst_tax_rate: gstDecimal,
            quantity: it.qty ?? it.quantity ?? 1,
            rate: it.rate || 0,
            unit: it.unit || "pcs",
            cgst: it.cgst || 0,
            sgst: it.sgst || 0,
            igst: it.igst || 0,
            amount: it.amount || 0,
            // A stored line the edit left as it was: the server keeps its money (review of B-12).
            ...(it.storedLineId ? { stored_line_id: it.storedLineId } : {}),
          };
        }),
        // The create's time limit (review R1-4, W-7): an edit never answered showed "Saving…" for good.
      }, { timeout: SAVE_TIME_LIMIT_MS });
      setItems((prev) => prev.map((it) => (String(it.id) === String(id) ? mapDjangoInvoice(res.data) : it)));
      return;
    }

    // No line items being updated — fall back to plain PATCH on the invoice.
    const res = await api.patch<any>(`invoices/${id}/`, invoiceFields);
    setItems((prev) => prev.map((it) => (String(it.id) === String(id) ? mapDjangoInvoice(res.data) : it)));
  };

  const remove = async (id: string | number) => {
    await api.delete(`invoices/${id}/`);
    setItems((prev) => prev.filter((it) => String(it.id) !== String(id)));
    // The count goes with the row: the list's heading kept saying 7 after 2 of 7 were deleted (B-37).
    setTotalCount((n) => Math.max(0, n - 1));
    pagesMovedRef.current = true;
    deletedRef.current.add(String(id));
  };

  return { items, create, update, remove, getById, isLoading, isLoadingMore, hasMore: !!nextUrl, totalCount, loadMore, refetch: fetchInvoices, error, rowsOrdering };
}

export function useCustomers(fy?: string, businessId?: string, enabled = true) {
  const [items, setItems] = useState<Customer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [nextUrl, setNextUrl] = useState<string | null>(null);
  const [totalCount, setTotalCount] = useState(0);

  const firstPage = (() => {
    const params = new URLSearchParams();
    if (fy && fy !== "all") {
      const { start_date, end_date } = buildDateRange(fy);
      if (start_date) params.set("start_date", start_date);
      if (end_date) params.set("end_date", end_date);
    }
    if (businessId && businessId !== "all") {
      params.set("business_id", businessId);
    }
    const qs = params.toString();
    return `customers/${qs ? `?${qs}&` : "?"}page_size=1000`;
  })();

  const fetchCustomers = useCallback(async () => {
    if (!enabled || !localStorage.getItem("gst_access_token")) return;
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.get(firstPage);
      const data = res.data;
      const results = Array.isArray(data) ? data : (data.results || []);
      setItems(results);
      setNextUrl(parseNextUrl(data.next || null));
      setTotalCount(data.count ?? results.length);
    } catch (e) {
      logger.error("Failed to fetch", e);
      setError(formatApiError(e, "Could not load."));
    } finally {
      setIsLoading(false);
    }
  }, [enabled, firstPage]);

  // Every customer of this list, all pages, for an export (D-10): the list holds the first 1,000.
  const fetchAll = useCallback(() => fetchAllPages<Customer>(firstPage), [firstPage]);

  const loadMore = useCallback(async () => {
    if (!nextUrl || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const res = await api.get(nextUrl);
      const data = res.data;
      setItems((prev) => [...prev, ...(data.results || [])]);
      setNextUrl(parseNextUrl(data.next || null));
      // A press that works ends an earlier press's error, as the invoices' does (review W8): a search matching nothing
      // loaded said "Couldn't load this data" instead of "No customers found".
      setError(null);
    } catch (e) {
      logger.error("Failed to load more customers", e);
      setError(formatApiError(e, "Could not load more customers."));
    } finally {
      setIsLoadingMore(false);
    }
  }, [nextUrl, isLoadingMore]);

  useEffect(() => {
    fetchCustomers();
  }, [fetchCustomers]);

  const getById = useCallback((id: string | number) => {
    return items.find((it) => String(it.id) === String(id)) || null;
  }, [items]);

  const create = async (data: Partial<Customer>) => {
    const res = await api.post<Customer>("customers/", data);
    setItems((prev) => [...prev, res.data]);
    return res.data;
  };

  // reach_bills: whether an edit to details unfiled bills carry reaches them, when the server asks (review of B-27).
  const update = async (id: string | number, updates: Partial<Customer> & { reach_bills?: boolean }) => {
    const res = await api.patch<Customer>(`customers/${id}/`, updates);
    setItems((prev) => prev.map((it) => (String(it.id) === String(id) ? res.data : it)));
  };

  const remove = async (id: string | number) => {
    await api.delete(`customers/${id}/`);
    setItems((prev) => prev.filter((it) => String(it.id) !== String(id)));
  };

  return { items, create, update, remove, getById, isLoading, isLoadingMore, hasMore: !!nextUrl, totalCount, loadMore, fetchAll, refetch: fetchCustomers, error };
}

export function useProducts(fy?: string, businessId?: string, enabled = true) {
  const [items, setItems] = useState<Product[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [nextUrl, setNextUrl] = useState<string | null>(null);
  const [totalCount, setTotalCount] = useState(0);

  const fetchProducts = useCallback(async () => {
    if (!enabled || !localStorage.getItem("gst_access_token")) return;
    setIsLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (fy && fy !== "all") {
        const { start_date, end_date } = buildDateRange(fy);
        if (start_date) params.set("start_date", start_date);
        if (end_date) params.set("end_date", end_date);
      }
      if (businessId && businessId !== "all") {
        params.set("business_id", businessId);
      }
      const qs = params.toString();
      const res = await api.get(`products/${qs ? `?${qs}&` : "?"}page_size=1000`);
      const data = res.data;
      const results = Array.isArray(data) ? data : (data.results || []);
      setItems(results.map(mapDjangoProduct));
      setNextUrl(parseNextUrl(data.next || null));
      setTotalCount(data.count ?? results.length);
    } catch (e) {
      logger.error("Failed to fetch products", e);
      setError(formatApiError(e, "Could not load products."));
    } finally {
      setIsLoading(false);
    }
  }, [enabled, fy, businessId]);

  const loadMore = useCallback(async () => {
    if (!nextUrl || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const res = await api.get(nextUrl);
      const data = res.data;
      const results = (data.results || []).map(mapDjangoProduct);
      setItems((prev) => [...prev, ...results]);
      setNextUrl(parseNextUrl(data.next || null));
      // A press that works ends an earlier press's error, as the invoices' does (review W8).
      setError(null);
    } catch (e) {
      logger.error("Failed to load more products", e);
      setError(formatApiError(e, "Could not load more products."));
    } finally {
      setIsLoadingMore(false);
    }
  }, [nextUrl, isLoadingMore]);

  useEffect(() => {
    fetchProducts();
  }, [fetchProducts]);

  const getById = useCallback((id: string | number) => {
    return items.find((it) => String(it.id) === String(id)) || null;
  }, [items]);

  const create = async (data: Partial<Product>) => {
    // Through the slab list: a backup's "0.0300", mapped onto the import's percent column, went in at 0.03% (A-28).
    const payload: Record<string, unknown> = { ...data, hsn_code: data.hsn, gst_tax_rate: percentToRate(data.gstRate || 0) };
    if (payload.defaultUnit !== undefined) { payload.default_unit = payload.defaultUnit; delete payload.defaultUnit; }
    const res = await api.post<any>("products/", payload);
    setItems((prev) => [...prev, mapDjangoProduct(res.data)]);
    return res.data;
  };

  const update = async (id: string | number, updates: Partial<Product>) => {
    const payload = { ...updates };
    if (payload.hsn !== undefined) { (payload as any).hsn_code = payload.hsn; delete payload.hsn; }
    if (payload.gstRate !== undefined) { (payload as Record<string, unknown>).gst_tax_rate = percentToRate(payload.gstRate); delete payload.gstRate; }
    if (payload.defaultUnit !== undefined) { (payload as any).default_unit = payload.defaultUnit; delete payload.defaultUnit; }
    
    const res = await api.patch<any>(`products/${id}/`, payload);
    setItems((prev) => prev.map((it) => (String(it.id) === String(id) ? mapDjangoProduct(res.data) : it)));
  };

  const remove = async (id: string | number) => {
    await api.delete(`products/${id}/`);
    setItems((prev) => prev.filter((it) => String(it.id) !== String(id)));
  };

  return { items, create, update, remove, getById, isLoading, isLoadingMore, hasMore: !!nextUrl, totalCount, loadMore, refetch: fetchProducts, error };
}

/** A product's figures, sales by month, top buyers and latest bills in a year (D-11). */
export async function fetchProductSales(id: string, fy?: string): Promise<ProductSalesResponse> {
  const { start_date, end_date } = buildDateRange(fy);
  const qs = start_date && end_date ? `?${new URLSearchParams({ start_date, end_date })}` : "";
  return (await api.get<ProductSalesResponse>(`products/${id}/sales/${qs}`)).data;
}

export function useProduct(id: string | undefined) {
  const [item, setItem] = useState<Product | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const fetchProduct = useCallback(async () => {
    if (!id || !localStorage.getItem("gst_access_token")) return;
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.get(`products/${id}/`);
      setItem(mapDjangoProduct(res.data));
    } catch (e) {
      logger.error("Failed to fetch product", e);
      setError(formatApiError(e, "Could not load product."));
    } finally {
      setIsLoading(false);
    }
  }, [id]);

  useEffect(() => {
    fetchProduct();
  }, [fetchProduct]);

  return { item, isLoading, refetch: fetchProduct, error };
}

export function useCustomer(id: string | undefined) {
  const [item, setItem] = useState<Customer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const fetchCustomer = useCallback(async () => {
    if (!id || !localStorage.getItem("gst_access_token")) return;
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.get(`customers/${id}/`);
      setItem(res.data);
    } catch (e) {
      logger.error("Failed to fetch customer", e);
      setError(formatApiError(e, "Could not load customer."));
    } finally {
      setIsLoading(false);
    }
  }, [id]);

  useEffect(() => {
    fetchCustomer();
  }, [fetchCustomer]);

  return { item, isLoading, refetch: fetchCustomer, error };
}

export interface InvoiceCandidate {
  id: string;
  invoice_number: string;
  invoice_date: string;
  business_id: string;
  business_name: string;
  customer_name: string;
  total: number;
  type_of_invoice: string;
}

/**
 * Build a stable URL-safe slug from a business name. Lower-cases, replaces
 * runs of non-alphanumeric with single dashes, trims edge dashes. Stable
 * round-trip with `matchesBizSlug` below.
 */
export function businessSlug(name: string): string {
  return (name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Match a slug like "pyarchand-ratanlal" against a candidate row's business name OR id. */
function matchesBizSlug(slug: string, row: { business_id: string; business_name: string }): boolean {
  if (!slug) return true;
  return slug === String(row.business_id) || slug === businessSlug(row.business_name);
}

/** FY string ("2024-25") from an ISO invoice_date — Apr-Mar boundary. */
function fyFromDate(isoDate: string): string {
  if (!isoDate) return "";
  const d = new Date(isoDate);
  const y = d.getFullYear();
  const m = d.getMonth() + 1; // 1-12
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String(start + 1).slice(2)}`;
}

/**
 * Fetch a single invoice by either internal id OR invoice_number, with
 * progressive disambiguation:
 *
 *  /billing/invoice/{id}                                   — exact, always works
 *  /billing/invoice/{number}                               — may collide
 *  /billing/invoice/{number}?b={businessId}                — biz hint
 *  /billing/invoice/{biz-slug}/{fy}/{number}               — fully unique
 *
 * `slug` is the trailing identifier (id or invoice_number). `bizSlug` and
 * `fy` are the optional preceding URL segments. Returns `candidates` —
 * when length > 1 after all filters, render a picker rather than guess.
 */
export function useInvoice(slug: string | undefined, bizSlug?: string, fy?: string) {
  const [item, setItem] = useState<Invoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<InvoiceCandidate[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Read ?b={businessId} from the current URL — small enough that a
  // single-use parse beats threading a hook prop down from the page.
  const bizHint = (() => {
    if (typeof window === "undefined") return "";
    return new URLSearchParams(window.location.search).get("b") || "";
  })();

  const fetchInvoice = useCallback(async () => {
    if (!slug || !localStorage.getItem("gst_access_token")) return;
    setIsLoading(true);
    setError(null);
    setCandidates([]);
    try {
      if (/^\d+$/.test(slug) && !bizSlug && !fy) {
        // All-digit slug AND no preceding path segments → internal pk
        // path. Keeps the legacy /billing/invoice/{id} URLs intact.
        const res = await api.get(`invoices/${slug}/`);
        const loaded = mapDjangoInvoice(res.data);
        setItem(loaded);

        if (loaded.invoiceNumber) {
          try {
            // Every invoice with this exact number (the filter is exact since
            // UX8), all pages: the page's address and picker rely on knowing
            // whether the number is unique.
            const sibs = await fetchAllPages<any>(`invoices/?invoice_number=${encodeURIComponent(loaded.invoiceNumber)}&page_size=200`);
            const all = sibs.filter((r: any) => r.invoice_number === loaded.invoiceNumber);
            setCandidates(all.map((r: any) => ({
              id: String(r.id),
              invoice_number: r.invoice_number,
              invoice_date: r.invoice_date,
              business_id: String(r.business),
              business_name: r.business_name || "—",
              customer_name: r.customer_name || "—",
              total: Number(r.total_amount) || 0,
              type_of_invoice: r.type_of_invoice,
            })));
          } catch { /* sibling lookup is best-effort */ }
        }
      } else {
        // Number-based slug (UX8): that number exactly, within the address's
        // FY, every page. It asked for numbers containing it, 30 newest first,
        // with no year, so "#1" of an older month was "not found".
        const target = decodeURIComponent(slug);
        const params = new URLSearchParams();
        params.set("invoice_number", target);
        if (bizHint && /^\d+$/.test(bizHint)) params.set("business_id", bizHint);
        // If bizSlug is purely numeric we can also tell the backend.
        if (bizSlug && /^\d+$/.test(bizSlug)) params.set("business_id", bizSlug);
        const fyStart = fy && /^\d{4}-\d{2}$/.test(fy) ? parseInt(fy, 10) : NaN;
        if (!Number.isNaN(fyStart)) {
          const { start, end } = fyBounds(fyStart);
          params.set("start_date", start);
          params.set("end_date", end);
        }
        params.set("page_size", "200");
        // The firm slug is matched below over the complete, exact list.
        let results: any[] = (await fetchAllPages<any>(`invoices/?${params.toString()}`))
          .filter((r: any) => r.invoice_number === target);
        // Narrow by bizSlug (name OR id).
        if (bizSlug) {
          results = results.filter((r) => matchesBizSlug(bizSlug, {
            business_id: String(r.business),
            business_name: r.business_name || "",
          }));
        }
        // Narrow by FY (Apr-Mar window on invoice_date).
        if (fy) {
          results = results.filter((r) => fyFromDate(r.invoice_date) === fy);
        }
        const mapped: InvoiceCandidate[] = results.map((r: any) => ({
          id: String(r.id),
          invoice_number: r.invoice_number,
          invoice_date: r.invoice_date,
          business_id: String(r.business),
          business_name: r.business_name || "—",
          customer_name: r.customer_name || "—",
          total: Number(r.total_amount) || 0,
          type_of_invoice: r.type_of_invoice,
        }));
        setCandidates(mapped);

        if (mapped.length === 0) {
          setItem(null);
        } else if (mapped.length === 1) {
          // Hydrate the full record — list responses elide line items.
          const full = await api.get(`invoices/${mapped[0].id}/`);
          setItem(mapDjangoInvoice(full.data));
        } else {
          // Multiple matches — defer to the page to render a picker.
          setItem(null);
        }
      }
    } catch (e) {
      logger.error("Failed to fetch invoice", e);
      setError(formatApiError(e, "Could not load invoice."));
    } finally {
      setIsLoading(false);
    }
  }, [slug, bizSlug, fy, bizHint]);

  useEffect(() => {
    fetchInvoice();
  }, [fetchInvoice]);

  return { item, isLoading, candidates, refetch: fetchInvoice, error };
}

export function useDashboardStats(filters?: InvoiceFilters, enabled = true) {
  const [data, setData] = useState<DashboardStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // Each question is numbered and an answer to an earlier one dropped, as useInvoices does (NEW 3 of the audit rerun):
  // a firm and then "Last Month" picked at once on Reports showed whichever answer came last, the year's figures
  // under October's dates. A refetch is a question of its own, so its answer still shows.
  const askedRef = useRef(0);

  const fetchStats = useCallback(async () => {
    if (!enabled || !localStorage.getItem("gst_access_token")) return;
    const asked = ++askedRef.current;
    setIsLoading(true);
    setError(null);
    try {
      // The list's own query builder: the server's stats read the same queryset as the list, so the cards cover
      // exactly the invoices the list shows (month chip, GST-page drill-down, payment and slab filters included).
      // The cards used to send a "month" the server never reads and no slab, segment or payment filter.
      const params = buildInvoiceParams(filters || {});

      const qs = params.toString();
      const res = await api.get<DashboardStats>(`invoices/stats/${qs ? `?${qs}` : ""}`);
      if (asked !== askedRef.current) return;
      setData(res.data);
    } catch (e) {
      if (asked !== askedRef.current) return;
      logger.error("Failed to fetch dashboard stats", e);
      setError(formatApiError(e, "Could not load dashboard stats."));
    } finally {
      if (asked === askedRef.current) setIsLoading(false);
    }
  }, [enabled, JSON.stringify(filters)]);

  useEffect(() => {
    fetchStats();
  }, [fetchStats]);

  return { data, isLoading, refetch: fetchStats, error };
}

export function useBusiness(id: string | undefined) {
  const [item, setItem] = useState<Business | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const fetchBusiness = useCallback(async () => {
    if (!id || !localStorage.getItem("gst_access_token")) return;
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.get(`businesses/${id}/`);
      setItem(res.data);
    } catch (e) {
      logger.error("Failed to fetch business", e);
      setError(formatApiError(e, "Could not load business."));
    } finally {
      setIsLoading(false);
    }
  }, [id]);

  useEffect(() => {
    fetchBusiness();
  }, [fetchBusiness]);

  return { item, isLoading, refetch: fetchBusiness, error };
}

/** The address with one query parameter set to a value, or taken out (null). */
function withParam(url: string, name: string, value: string | null): string {
  const [path, query = ""] = url.split("?");
  const params = new URLSearchParams(query);
  if (value === null) params.delete(name);
  else params.set(name, value);
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

/**
 * The firms. `uniqueCustomers`: also ask for their customers counted once (D-27), which the firms page alone shows:
 * the server counted them, one query more, for each of the ~25 screens that list the firms (round-2 review S-7).
 */
export function useBusinesses(fy?: string, enabled = true, { uniqueCustomers: askUnique = false }: { uniqueCustomers?: boolean } = {}) {
  const [items, setItems] = useState<Business[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [nextUrl, setNextUrl] = useState<string | null>(null);
  const [totalCount, setTotalCount] = useState(0);
  // The listed firms' customers, each once however many of the firms they buy from, as the server counts them (D-27).
  const [uniqueCustomers, setUniqueCustomers] = useState<number | null>(null);

  const firstPage = (() => {
    const params = new URLSearchParams();
    if (fy && fy !== "all") {
      const { start_date, end_date } = buildDateRange(fy);
      if (start_date) params.set("start_date", start_date);
      if (end_date) params.set("end_date", end_date);
    }
    const qs = params.toString();
    return `businesses/${qs ? `?${qs}` : ""}`;
  })();

  const fetchBusinesses = useCallback(async () => {
    if (!enabled || !localStorage.getItem("gst_access_token")) return;
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.get(askUnique ? withParam(firstPage, "unique_customers", "1") : firstPage);
      const data = res.data;
      const results = Array.isArray(data) ? data : (data.results || []);
      setItems(results);
      // The next page is more firms, not counted again.
      const next = parseNextUrl(data.next || null);
      setNextUrl(next && withParam(next, "unique_customers", null));
      setTotalCount(data.count ?? results.length);
      setUniqueCustomers(typeof data.unique_customers === "number" ? data.unique_customers : null);
    } catch (e) {
      logger.error("Failed to fetch", e);
      setError(formatApiError(e, "Could not load."));
    } finally {
      setIsLoading(false);
    }
  }, [enabled, firstPage, askUnique]);

  // Every firm of this list, all pages, for an export (D-10): the list holds the first page.
  const fetchAll = useCallback(() => fetchAllPages<Business>(firstPage), [firstPage]);

  const loadMore = useCallback(async () => {
    if (!nextUrl || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const res = await api.get(nextUrl);
      const data = res.data;
      setItems((prev) => [...prev, ...(data.results || [])]);
      setNextUrl(parseNextUrl(data.next || null));
      // A press that works ends an earlier press's error, as the invoices' does (review W8).
      setError(null);
    } catch (e) {
      logger.error("Failed to load more businesses", e);
      setError(formatApiError(e, "Could not load more businesses."));
    } finally {
      setIsLoadingMore(false);
    }
  }, [nextUrl, isLoadingMore]);

  useEffect(() => {
    fetchBusinesses();
  }, [fetchBusinesses]);

  const getById = useCallback((id: string | number) => {
    return items.find((it) => String(it.id) === String(id)) || null;
  }, [items]);

  const create = async (data: Partial<Business> | FormData) => {
    const res = await api.post<Business>("businesses/", data);
    setItems((prev) => [...prev, res.data]);
    return res.data;
  };

  const update = async (id: string | number, updates: Partial<Business> | FormData) => {
    const res = await api.patch<Business>(`businesses/${id}/`, updates);
    setItems((prev) => prev.map((it) => (String(it.id) === String(id) ? res.data : it)));
  };

  const remove = async (id: string | number) => {
    await api.delete(`businesses/${id}/`);
    setItems((prev) => prev.filter((it) => String(it.id) !== String(id)));
  };

  return { items, create, update, remove, getById, isLoading, isLoadingMore, hasMore: !!nextUrl, totalCount, uniqueCustomers, loadMore, fetchAll, refetch: fetchBusinesses, error };
}

export function generateId(prefix: string = "") {
  return prefix + crypto.randomUUID().slice(0, 8);
}
