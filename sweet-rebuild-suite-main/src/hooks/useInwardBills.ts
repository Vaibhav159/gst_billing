import { useState, useEffect, useCallback } from "react";
import api from "@/utils/api";

export interface InwardSupplier {
  id: number;
  name: string;
  gst_number: string | null;
}

export interface InwardBillRow {
  payment_mode?: string; // "bank" | "cash" | "credit" | "mixed" | "" — not recorded
  id: number;
  invoice_number: string;
  invoice_date: string;
  total_amount: string;
  // The supplier's rounding, added to the lines (B-42).
  round_off?: string;
  business: number;
  business_name: string;
  business_gstin: string;
  customer: number | null;
  supplier: InwardSupplier | null;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  is_igst_applicable: boolean;
  has_file: boolean;
  source_preview_url: string | null;
  created_at: string;
}

export interface InwardBillLine {
  id: number;
  product_name: string;
  hsn_code: string;
  quantity: string;
  rate: string;
  cgst: string;
  sgst: string;
  igst: string;
  amount: string;
  unit: string;
  gst_tax_rate: string;
}

export interface InwardBillDetail extends InwardBillRow {
  line_items: InwardBillLine[];
  source_file_url: string | null;
}

/** A Save's answer: the purchase booked, or the one on file for its key, booked before, and its words (contract §7). */
export interface InwardBillSaved extends InwardBillDetail {
  already_booked?: boolean;
  detail?: string;
}

/** The bill on file the duplicate's refusal names (contract §2), so the page names it in full and opens it (RW-3). */
export interface InwardBillOnFile {
  id: number;
  invoice_number: string;
  invoice_date: string;
  supplier: string;
  total_amount: string;
}

export interface ExtractLine {
  product_name: string;
  quantity: number;
  rate: number;
  hsn_code: string;
  gst_tax_rate: number | null; // null when the model read none
  amount: number;
  unit?: string; // as the app spells it, or the product's, "" when the bill shows none (A-15)
}

export interface ExtractResult {
  supplier: { name: string; gstin: string; address: string; pan: string; mobile: string };
  invoice_number: string;
  invoice_date: string;
  line_items: ExtractLine[];
  total_amount?: number | null; // the bill's total as printed, to the paisa; null when not read (board 5, I5)
  tax_type: "igst" | "cgst_sgst";
  // How the bill was paid as read: bank, cash, credit, mixed, or "" when it shows none, as AI import books it (R2-I2).
  payment_mode?: string;
  warnings: { gstin_mismatch: boolean; duplicate: boolean; extraction_failed: boolean };
  reason?: string; // why a read failed, in plain words (A-29)
  retry?: boolean; // false when reading it again can't help; none said, it may (review of P2-G4, S-5)
}

export interface InwardFilters {
  business?: string;
  date_from?: string;
  date_to?: string;
  q?: string;
  page?: number;
}

/** The filtered bills' totals over every page, as the server sums them (C-38). Money as strings, to the paisa. */
export interface InwardTotals {
  count: number;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  total: string;
}

export function useInwardBills(filters: InwardFilters = {}) {
  const [items, setItems] = useState<InwardBillRow[]>([]);
  const [count, setCount] = useState(0);
  const [totals, setTotals] = useState<InwardTotals | null>(null);
  const [hasNext, setHasNext] = useState(false);
  const [hasPrevious, setHasPrevious] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify(filters);

  const refetch = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params: Record<string, string | number> = {};
      if (filters.business && filters.business !== "all") params.business = filters.business;
      if (filters.date_from) params.date_from = filters.date_from;
      if (filters.date_to) params.date_to = filters.date_to;
      if (filters.q) params.q = filters.q;
      if (filters.page) params.page = filters.page;
      const res = await api.get("inward-bills/", { params });
      setItems(res.data.results ?? []);
      setCount(res.data.count ?? 0);
      setTotals(res.data.totals ?? null);
      // DRF's envelope knows the truth about page bounds — no client-side
      // page-size math that can drift from the server's setting.
      setHasNext(Boolean(res.data.next));
      setHasPrevious(Boolean(res.data.previous));
    } catch (e: any) {
      setError(e?.response?.data?.error || "Failed to load inward bills.");
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    refetch();
  }, [refetch]);

  return { items, count, totals, hasNext, hasPrevious, loading, error, refetch };
}

export function useInwardBill(id?: string) {
  const [bill, setBill] = useState<InwardBillDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    setLoading(true);
    setError(null);
    api
      .get(`inward-bills/${id}/`)
      .then((r) => alive && setBill(r.data))
      .catch((e) => alive && setError(e?.response?.data?.error || "Inward bill not found."))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [id]);

  return { bill, loading, error };
}

export async function extractInwardBill(file: File, businessId: string): Promise<ExtractResult> {
  const fd = new FormData();
  fd.append("file", file, file.name);
  if (businessId) fd.append("business_id", businessId);
  const res = await api.post("inward-bills/extract/", fd);
  return res.data as ExtractResult;
}

export async function createInwardBill(payload: FormData): Promise<InwardBillSaved> {
  const res = await api.post("inward-bills/", payload);
  return res.data as InwardBillSaved;
}


export interface InwardCaptureRow {
  id: number;
  status: string;
  business: number | null;
  business_name: string;
  supplier_hint: string;
  note: string;
  image_url: string;
  invoice: number | null;
  created_at: string;
}

export async function listCaptures(): Promise<{ results: InwardCaptureRow[]; count: number }> {
  const res = await api.get("inward-captures/");
  return res.data;
}

export async function getCapture(id: string | number): Promise<InwardCaptureRow> {
  const res = await api.get(`inward-captures/${id}/`);
  return res.data as InwardCaptureRow;
}

export async function createCapture(fd: FormData): Promise<{ id: number }> {
  const res = await api.post("inward-captures/", fd);
  return res.data;
}

export async function deleteCapture(id: number): Promise<void> {
  await api.delete(`inward-captures/${id}/`);
}

export async function extractInwardCapture(captureId: string | number, businessId: string): Promise<ExtractResult> {
  const fd = new FormData();
  fd.append("capture_id", String(captureId));
  if (businessId) fd.append("business_id", businessId);
  const res = await api.post("inward-bills/extract/", fd);
  return res.data as ExtractResult;
}
