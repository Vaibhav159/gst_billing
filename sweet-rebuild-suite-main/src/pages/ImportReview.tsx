import { logger } from "@/utils/logger";
import { useState, useEffect, useMemo } from "react";
import { Link, useNavigate, useLocation } from "react-router-dom";
import {
  ArrowLeft, CheckCircle2, AlertTriangle, FileSpreadsheet, Plus, Pencil,
  Check, X, UserPlus, AlertCircle,
} from "lucide-react";
import { useBusinesses, useCustomers, fetchAllInvoices } from "@/hooks/useDataStore";
import type { Business, Customer, Invoice } from "@/hooks/useDataStore";
import Breadcrumbs from "@/components/Breadcrumbs";
import { motion } from "framer-motion";
import { cn, pluralize } from "@/utils/utils";
import { toast } from "@/hooks/use-toast";
import { isCalendarDate, isImportDate, matchFirm, sharedFirmProblem, type ImportReadyInvoice } from "@/utils/parseInvoiceExcel";
import { formatApiError, errorTag } from "@/utils/apiError";
import { pushNotification } from "@/hooks/useNotifications";
import { applyRowEdit, fileHeads } from "@/utils/importRowEdit";
import { defaultPlaceOfSupply, stateCode } from "@/utils/taxRules";
import { importHsnWarning } from "@/utils/taxWarnings";
import { inwardNumberKey, partyKey } from "@/utils/billedTo";
import { fyBounds } from "@/utils/localDate";
import { fyOf } from "@/utils/pdfFileName";
import { hasGstin, validateGstin } from "@/utils/gstin";
import { useIsMobile } from "@/hooks/use-mobile";

interface LocationState {
  parsedInvoices: ImportReadyInvoice[];
  fileName: string;
  bizFilter?: string;
}

interface ValidationResult {
  invoice: ImportReadyInvoice;
  businessMatch: Business | null;
  customerMatch: Customer | null;
  isDuplicate: boolean;
  status: "ready" | "missing_business" | "bad_date" | "bad_gstin" | "no_rate" | "missing_customer" | "duplicate";
  /** Why a row to fix can't be imported, in its status's title. */
  why?: string;
}

const canImport = (v: ValidationResult) => v.status === "ready" || v.status === "missing_customer";

// A GSTIN as the server compares two (clean_gstin): in capitals, and none for a placeholder.
const gstinKey = (gstin?: string | null) => (hasGstin(gstin) ? gstin!.trim().toUpperCase() : "");

/**
 * Whether a bill on file is the row's party's, as the server's _same_party reads it: one GSTIN, or one name (case and
 * runs of spaces aside) where the GSTINs don't disagree, a blank on one side being no disagreement. The bill's party is
 * its own copy (B-27). By number, firm, date and type alone, another supplier's purchase and another party's sale of
 * that number and date were "Duplicate", locked: the server books the one and refuses the other, saying so (review of
 * P2-G3b, I-1).
 */
function sameParty(onFile: Invoice, name: string, gstin: string): boolean {
  const party = onFile.party?.name ? onFile.party : { name: onFile.customerName, gst_number: "" };
  const theirs = gstinKey(party.gst_number);
  return (!!theirs && theirs === gstin) || (partyKey(party.name) === partyKey(name) && !(theirs && gstin));
}

/**
 * Who issued a purchase, as the server's supplier_key reads it: the GSTIN the bill carries, else its party's record. A
 * new party with no GSTIN has issued none on file (null).
 */
const supplierKey = (gstin: string, partyId?: string | number | null) =>
  gstin ? `gstin:${gstin}` : partyId ? `id:${partyId}` : null;

function roundAmount(val: number): number {
  return Math.round(val * 100) / 100;
}

function fmt(n: number) {
  return new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
}

function StatusChip({ label, count, className }: { label: string; count: number; className: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold",
      className, count === 0 && "opacity-40")}>
      <span className="tabular-nums text-[12px]">{count}</span> {label}
    </span>
  );
}

const LEDGER_NUM = "px-3 py-1.5 text-right tabular-nums whitespace-nowrap";

/** A bill's rates as its Rate cell shows them: one with its unit, or their range. */
function Rates({ rates, units }: { rates: number[]; units: string[] }) {
  const shown = Array.from(new Set(rates)).filter(r => r > 0);
  if (shown.length === 0) return <span className="text-muted-foreground/50">-</span>;
  const kinds = Array.from(new Set(units));
  const suffix = kinds.length === 1 ? `/${kinds[0]}` : "";
  if (shown.length === 1) return <>{"₹"}{fmt(shown[0])}<span className="text-[9px] opacity-50">{suffix}</span></>;
  const lo = Math.min(...shown), hi = Math.max(...shown);
  return <span title={shown.map(r => `₹${fmt(r)}`).join(", ")}>{"₹"}{fmt(lo)}<span className="opacity-50">–</span>{fmt(hi)}</span>;
}

function SummaryLedgerRow({ label, dotClass, count, sums }: {
  label: string; dotClass: string; count: number;
  sums: { taxable: number; cgst: number; sgst: number; igst: number; total: number };
}) {
  return (
    <tr className="border-t border-border/20 first:border-t-0">
      <td className="px-3 py-1.5 whitespace-nowrap">
        <span className="inline-flex items-center gap-2">
          <span className={cn("w-1.5 h-1.5 rounded-full", dotClass)} aria-hidden />
          {label}
        </span>
      </td>
      <td className={cn(LEDGER_NUM, "text-muted-foreground")}>{count}</td>
      <td className={LEDGER_NUM}>{fmt(sums.taxable)}</td>
      <td className={LEDGER_NUM}>{fmt(sums.cgst)}</td>
      <td className={LEDGER_NUM}>{fmt(sums.sgst)}</td>
      <td className={LEDGER_NUM}>{fmt(sums.igst)}</td>
      <td className={cn(LEDGER_NUM, "font-semibold")}>{fmt(sums.total)}</td>
    </tr>
  );
}

// ─── Fuzzy customer-name matching (suggest-only) ───────────────────────
// Indian jewellery customer names have lots of transliteration variants
// and typos: CHARBHUJA JEWLLERS↔JEWELLERS, KISHANLAL CHHOGALAL↔CHOGALAL,
// SATYANARYAN↔SATYANARAYAN, plus "JI" honorifics. Exact match misses all
// of these and flags them as new customers — creating duplicate ledgers.
//
// But naive fuzzy matching is DANGEROUS here: "DARSHAN JEWELLERS" and
// "KRISHNA JEWELLERS" share the " JEWELLERS" suffix and score ~0.7
// overall despite being different shops; "RAMLAL DANGI" and "GAHRILAL
// DANGI" are different people sharing the "DANGI" surname. Auto-merging
// those corrupts GST records by attributing sales to the wrong party.
//
// Defense: require the FIRST token (the distinctive part — given name or
// shop name) to be similar, not just the whole string. The shared suffix
// can't carry a false match on its own. And we only ever SUGGEST — the
// user clicks to adopt, never silent.

function levenshtein(a: string, b: string): number {
  const m = a.length, n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  let cur = new Array(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

function ratio(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  return 1 - levenshtein(a, b) / Math.max(a.length, b.length);
}

// Strip the common honorifics/suffixes that inflate or deflate the
// comparison without changing identity. "JI", "SHRI", "SMT" etc.
function normalizeName(s: string): string {
  return s
    .toLowerCase()
    .replace(/\b(ji|shri|sri|smt|shree|m\/s|messrs)\b/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Two tokens "match" when one is a clear truncation of the other —
// e.g. "jew" → "jewellers", "ent" → "enterprises". The 3-char floor
// stops trivially-short prefixes ("a"→"anything") from matching.
function isPrefixAbbrev(x: string, y: string): boolean {
  const [shortT, longT] = x.length <= y.length ? [x, y] : [y, x];
  return shortT.length >= 3 && longT.startsWith(shortT) && shortT !== longT;
}

// Token-aligned score: the precise matcher for this domain. Requires the
// SAME token count (after honorific stripping) and that every aligned
// token pair is identical, a fuzzy near-match (≥0.7), or a prefix
// abbreviation. ANY failing token kills the match outright.
//
// This is what catches the abbreviation case "DARSHAN JEW." ↔ "DARSHAN
// JEWELLERS" (Levenshtein ratio alone scored it 0.75, just under the
// bar, because it penalises the dropped "ELLERS"). It's also stricter
// than the blended score on false positives: different token COUNT or
// any sub-0.7 token returns 0, so "DARSHAN JEWELLERS"↔"KRISHNA
// JEWELLERS" (darshan/krishna ≈0.29) and "RAMLAL DANGI"↔"RAMLAL JI"
// (1 token vs 2 after stripping "ji") both fail cleanly.
function tokenAlignScore(imp: string, cust: string): number {
  const a = normalizeName(imp).split(" ").filter(Boolean);
  const b = normalizeName(cust).split(" ").filter(Boolean);
  if (a.length === 0 || b.length === 0) return 0;
  if (a.length !== b.length) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) { sum += 1; continue; }
    if (isPrefixAbbrev(a[i], b[i])) { sum += 0.9; continue; }
    const r = ratio(a[i], b[i]);
    if (r < 0.7) return 0; // one mismatched token ⇒ different entity
    sum += r;
  }
  return sum / a.length;
}

// Blended Levenshtein score — handles same-length typos/transliteration
// where token-align might be slightly off. First-token gate guards
// against shared-suffix false positives.
function blendedScore(imp: string, cust: string): number {
  const a = normalizeName(imp), b = normalizeName(cust);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const aFirst = a.split(" ")[0] || "";
  const bFirst = b.split(" ")[0] || "";
  const firstTok = ratio(aFirst, bFirst);
  if (firstTok < 0.6) return 0;
  return ratio(a, b) * 0.7 + firstTok * 0.3;
}

// Returns a 0..1 confidence that `imp` and `cust` are the same entity.
// Max of the two scorers — both independently reject the false
// positives, so taking the max only ever helps recall.
function nameMatchScore(imp: string, cust: string): number {
  const a = normalizeName(imp), b = normalizeName(cust);
  if (!a || !b) return 0;
  if (a === b) return 1;
  return Math.max(tokenAlignScore(imp, cust), blendedScore(imp, cust));
}

const SUGGEST_THRESHOLD = 0.78;

export default function ImportReview() {
  const location = useLocation();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const state = location.state as LocationState | null;

  const { items: businesses } = useBusinesses();
  const { items: customers, refetch: refetchCustomers } = useCustomers();

  const [excelPreview] = useState<ImportReadyInvoice[]>(state?.parsedInvoices || []);
  // The rows unticked, by their place in the sheet: ticked by firm and number, two bills of one number went together
  // (A-03). Every row that can be imported is ticked but these, so a check coming in later keeps them.
  const [unticked, setUnticked] = useState<Set<number>>(new Set());
  const [importing, setImporting] = useState(false);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  // Every line's quantity and rate: the pencil edited a bill's first line only (A-38).
  const [editForm, setEditForm] = useState<{ date: string; party: string; gst: string; lines: { qty: string; rate: string }[] }>(
    { date: "", party: "", gst: "", lines: [] });
  const [newlyCreatedCustomers] = useState<string[]>([]);
  const [bizFilter] = useState(state?.bizFilter || "all");
  // Bumped when a fuzzy suggestion is adopted or a row edited (both mutate
  // excelPreview in place) — forces the validation memo to recompute.
  const [adoptTick, setAdoptTick] = useState(0);

  // Duplicates are looked for among every bill in the sheet's dates: the newest 50 alone let an old one through as
  // "Ready" (A-23). The import waits for them.
  const sheetDates = excelPreview.map(inv => inv.invoice_date).filter(isImportDate).sort();
  const startDate = sheetDates[0], endDate = sheetDates[sheetDates.length - 1];
  // And a purchase among the purchases of its financial year: the server's one inward rule finds it by its supplier,
  // number and FY (M28), and a bill on file under the day it was first typed was "Ready", then skipped (full review of
  // PR 2, R3-M3).
  const purchaseYears = excelPreview.filter(inv => inv.type === "INWARD" && isImportDate(inv.invoice_date))
    .map(inv => Number(fyOf(inv.invoice_date).slice(0, 4))).sort();
  const fyFrom = purchaseYears.length ? fyBounds(purchaseYears[0]).start : undefined;
  const fyTo = purchaseYears.length ? fyBounds(purchaseYears[purchaseYears.length - 1]).end : undefined;
  const [existingInvoices, setExistingInvoices] = useState<Invoice[]>([]);
  const [checkingDuplicates, setCheckingDuplicates] = useState(true);
  useEffect(() => {
    if (!startDate) { setCheckingDuplicates(false); return; }
    let live = true;
    setCheckingDuplicates(true);
    Promise.all([fetchAllInvoices({ startDate, endDate }),
                 fyFrom ? fetchAllInvoices({ typeFilter: "INWARD", startDate: fyFrom, endDate: fyTo }) : []])
      .then(([rows, purchases]) => { if (live) setExistingInvoices([...rows, ...purchases]); })
      .catch(e => {
        logger.error("Could not load the invoices on file for the duplicate check", e);
        if (live) toast({ title: "Couldn't check for duplicates", variant: "destructive",
          description: "A bill already on file is still skipped when you import, and named." });
      })
      .finally(() => { if (live) setCheckingDuplicates(false); });
    return () => { live = false; };
  }, [startDate, endDate, fyFrom, fyTo]);

  // Build customer name map for matching
  const customerNameMap = useMemo(() => {
    const map = new Map<string, Customer>();
    customers.forEach(c => {
      map.set(c.name.toLowerCase().trim(), c);
      if ((c as any).gst_number) map.set((c as any).gst_number.toLowerCase().trim(), c);
    });
    newlyCreatedCustomers.forEach(name => {
      const found = customers.find(c => c.name.toLowerCase() === name.toLowerCase());
      if (found) map.set(name.toLowerCase().trim(), found);
    });
    return map;
  }, [customers, newlyCreatedCustomers]);

  // Validation
  const validationResults: ValidationResult[] = useMemo(() => {
    if (!excelPreview || excelPreview.length === 0) return [];
    return excelPreview.map((inv) => {
      // Business match, as the import page matched the sheet (review of P2-G3b's fix round, I-a)
      const businessMatch = matchFirm(businesses, inv.firmName, inv.firmGSTIN, bizFilter);

      // Customer match
      let customerMatch = customerNameMap.get(inv.customerName.toLowerCase().trim()) || null;
      if (!customerMatch && inv.customerGST) {
        customerMatch = customerNameMap.get(inv.customerGST.toLowerCase().trim()) || null;
      }

      // Duplicate check — must match on business + bill# + date AND TYPE.
      // Sales invoice #1 (outward) and purchase bill #1 (inward) are
      // different documents, even when number/date/firm coincide. And the party: the row's GSTIN is the one its bill
      // will carry, its own or its customer's on file (_bill_gstin).
      const rowGstin = gstinKey(inv.customerGST) || gstinKey(customerMatch?.gst_number);

      // Heads the parser worked out (the sheet gave none) were by the row's GSTIN alone: filed again by the GSTIN the
      // bill will carry, a party's on file in another State made IGST, as the server would place it. Left, a B2B sale
      // to Maharashtra went in as CGST + SGST and was booked at the firm's State (full review of PR 2, R3-I1). A
      // sheet's own heads stay: the bill as issued (B-05).
      const firmCode = stateCode(businessMatch?.gst_number || inv.firmGSTIN);
      const interstate = !!firmCode && defaultPlaceOfSupply(rowGstin, stateCode(rowGstin), firmCode) !== firmCode;
      const invoice = inv.headsFromSheet === false ? fileHeads(inv, interstate) : inv;
      const sameDay = existingInvoices.some(
        ei => ei.invoiceNumber === inv.invoiceNumber &&
          String(ei.businessId) === String(businessMatch?.id) &&
          ei.invoice_date === inv.invoice_date &&
          (ei.type || "OUTWARD").toUpperCase() === inv.type &&
          sameParty(ei, inv.customerName, rowGstin)
      );
      // A purchase is also its supplier's bill by the one inward rule, as the server's _inward_identity: one firm, one
      // supplier, its number spelt one way, one FY (M28; R3-M3).
      const supplier = supplierKey(rowGstin, customerMatch?.id);
      const number = inwardNumberKey(inv.invoiceNumber);
      const inwardOnFile = inv.type === "INWARD" && !!supplier && !!number && isImportDate(inv.invoice_date) &&
        existingInvoices.find(ei => (ei.type || "").toUpperCase() === "INWARD" &&
          String(ei.businessId) === String(businessMatch?.id) &&
          inwardNumberKey(ei.invoiceNumber) === number && fyOf(ei.invoice_date) === fyOf(inv.invoice_date) &&
          supplierKey(gstinKey(ei.party?.gst_number), ei.customerId) === supplier);
      const isDuplicate = sameDay || !!inwardOnFile;

      // A line no one gave a rate (no GST Rate in the sheet, and a commodity not in the product list) the server refuses:
      // ticked, an edit of its weight made it 0%, and it was booked at 0% GST (full review of PR 2, R3-C1).
      const noRate = inv.items.filter(i => i.gstRate === null || i.gstRate === undefined).map(i => i.productName);

      // A GSTIN whose check digit fails, typed from the bill book: Ready and ticked, a purchase's credit was booked under a
      // GSTIN no supplier's return will match. Left to fix, in AI import's words, as its Create All leaves such a bill
      // (A-11; full review of PR 2, R3-I4). A placeholder ("URP") is no GSTIN, not a misread one.
      const gstinCheck = hasGstin(inv.customerGST) ? validateGstin(inv.customerGST) : { ok: true, reason: "" };

      let status: ValidationResult["status"] = "ready";
      let why: string | undefined;
      if (!businessMatch) {
        status = "missing_business";
        // Two firms of the GSTIN, neither named so, are no firm's, as the server refuses the row (O-1).
        why = sharedFirmProblem(businesses, inv.firmName, inv.firmGSTIN) || undefined;
        if (!why && hasGstin(inv.firmGSTIN)) why = `No firm on file has GSTIN ${inv.firmGSTIN}.`;
      }
      // A date it couldn't read went through ticked, and the import was a 500 (A-02).
      else if (!isImportDate(inv.invoice_date)) {
        status = "bad_date";
        if (isCalendarDate(inv.invoice_date)) why = "A bill's date is from 1 July 2017, when GST began, to today.";
      }
      else if (isDuplicate) {
        status = "duplicate";
        if (inwardOnFile && !sameDay) why = `On file as ${inwardOnFile.invoiceNumber} of ${inwardOnFile.invoice_date}.`;
      }
      else if (!gstinCheck.ok) {
        status = "bad_gstin";
        why = `This GSTIN looks misread: ${gstinCheck.reason} Check it against the bill, and correct it with the pencil.`;
      }
      else if (noRate.length) {
        status = "no_rate";
        why = `${noRate.join(", ")} ${noRate.length === 1 ? "has" : "have"} no GST rate: not in your Product list, and the `
          + "sheet gives none. Add the product, or a GST Rate column, then upload the file again.";
      }
      else if (!customerMatch) status = "missing_customer";

      return { invoice, businessMatch, customerMatch, isDuplicate, status, why };
    });
    // adoptTick: excelPreview rows are mutated in place when a suggestion
    // is adopted, so the reference doesn't change — the tick forces recompute.
  }, [excelPreview, businesses, customers, existingInvoices, bizFilter, customerNameMap, newlyCreatedCustomers, adoptTick]);

  const readyCount = validationResults.filter(v => v.status === "ready").length;
  const missingCustCount = validationResults.filter(v => v.status === "missing_customer").length;
  const duplicateCount = validationResults.filter(v => v.status === "duplicate").length;
  const missingBizCount = validationResults.filter(v => v.status === "missing_business").length;
  const badDateCount = validationResults.filter(v => v.status === "bad_date").length;
  const noRateCount = validationResults.filter(v => v.status === "no_rate").length;
  const badGstinCount = validationResults.filter(v => v.status === "bad_gstin").length;

  // Fuzzy suggestions for "New Customer" rows — best existing customer
  // above the confidence threshold. Suggest-only: the user clicks to
  // adopt (adoptSuggestion below). Keyed by the row's excelPreview index.
  const suggestionByIdx = useMemo(() => {
    const out = new Map<number, { customer: Customer; score: number }>();
    if (customers.length === 0) return out;
    validationResults.forEach((v, idx) => {
      if (v.status !== "missing_customer") return;
      const imp = v.invoice.customerName || "";
      if (!imp.trim()) return;
      let best: { customer: Customer; score: number } | null = null;
      for (const c of customers) {
        const s = nameMatchScore(imp, c.name);
        if (s >= SUGGEST_THRESHOLD && (!best || s > best.score)) {
          best = { customer: c, score: s };
        }
      }
      if (best) out.set(idx, best);
    });
    return out;
  }, [validationResults, customers]);

  const suggestionCount = suggestionByIdx.size;

  // Adopt a suggested customer: rewrite the row's party name (and GST if
  // we have one and the row lacks it) to the canonical DB customer, so
  // the backend's exact-name match links it instead of creating a new
  // one. Mutates excelPreview in place (same pattern as saveEditing) and
  // bumps a counter to force the validation memo to recompute.
  const adoptSuggestion = (idx: number, customer: Customer) => {
    const inv = excelPreview[idx];
    if (!inv) return;
    inv.customerName = customer.name;
    const gst = (customer as any).gst_number;
    if (gst && (!inv.customerGST || inv.customerGST === "-")) inv.customerGST = gst;
    setAdoptTick(t => t + 1);
    toast({ title: "Customer matched", description: `Linked to ${customer.name}` });
  };

  const importable = validationResults.flatMap((v, idx) => canImport(v) ? [idx] : []);
  const selectedInvoices = new Set(importable.filter(idx => !unticked.has(idx)));

  const toggleInvoice = (key: number) => {
    setUnticked(prev => { const n = new Set(prev); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  };
  const toggleAll = () => setUnticked(selectedInvoices.size === importable.length ? new Set(importable) : new Set());

  // Inline editing
  const startEditing = (idx: number) => {
    const inv = excelPreview[idx];
    if (!inv) return;
    setEditingIdx(idx);
    setEditForm({
      date: inv.invoice_date, party: inv.customerName, gst: inv.customerGST,
      lines: inv.items.map(i => ({ qty: String(i.qty || 0), rate: String(i.rate || 0) })),
    });
  };
  const setEditLine = (li: number, patch: { qty?: string; rate?: string }) =>
    setEditForm(p => ({ ...p, lines: p.lines.map((l, i) => (i === li ? { ...l, ...patch } : l)) }));
  const cancelEditing = () => setEditingIdx(null);
  const saveEditing = () => {
    if (editingIdx === null) return;
    const inv = excelPreview[editingIdx];
    inv.invoice_date = editForm.date;
    inv.customerName = editForm.party;
    inv.customerGST = editForm.gst;
    // Money math lives in utils/importRowEdit.ts, under test. Rebuilding it
    // here by hand is what produced A7: an unchanged save moved the total.
    // Every field it gives back: copied one by one, a new one was missed (review of P2-G1, N1).
    // As it is, no cast: cast, a line's rate of none (null) was typed a number, and an edit made it 0 (R3-C1).
    Object.assign(inv, applyRowEdit(inv,
      editForm.lines.map(l => ({ qty: parseFloat(l.qty) || 0, rate: parseFloat(l.rate) || 0 }))));
    setAdoptTick(t => t + 1);  // a date fixed here is checked again (A-02)
    setEditingIdx(null);
  };

  const statusIcon = (s: string) => {
    if (s === "ready") return <CheckCircle2 className="w-3.5 h-3.5 text-success" />;
    if (s === "duplicate") return <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />;
    if (s === "missing_customer") return <UserPlus className="w-3.5 h-3.5 text-blue-500" />;
    return <AlertCircle className="w-3.5 h-3.5 text-destructive" />;
  };
  const statusLabel = (s: string) => {
    if (s === "ready") return "Ready";
    if (s === "duplicate") return "Duplicate";
    if (s === "missing_customer") return "New Customer";
    if (s === "bad_date") return "Fix date";
    if (s === "no_rate") return "No GST rate";
    if (s === "bad_gstin") return "Check GSTIN";
    return "No Business";
  };

  // Import handler
  const handleImport = async () => {
    setImporting(true);
    try {
      const toImport = validationResults
        .filter((_, idx) => selectedInvoices.has(idx))
        .map(v => {
          const inv = { ...v.invoice };
          inv.subtotal = roundAmount(inv.subtotal);
          inv.totalCGST = roundAmount(inv.totalCGST);
          inv.totalSGST = roundAmount(inv.totalSGST);
          inv.totalIGST = roundAmount(inv.totalIGST);
          inv.total = roundAmount(inv.total);
          inv.items = inv.items.map(item => ({ ...item, amount: roundAmount(item.amount), cgst: roundAmount(item.cgst), sgst: roundAmount(item.sgst), igst: roundAmount(item.igst) }));
          return inv;
        });

      if (toImport.length === 0) {
        toast({ title: "Nothing to Import", description: "No valid invoices selected.", variant: "destructive" });
        setImporting(false);
        return;
      }

      const { default: api } = await import("@/utils/api");
      const res = await api.post<{ created: number; skipped: number; errors?: string[]; error_count?: number;
        already_on_file_count?: number; message?: string }>("invoices/bulk-import/", {
        invoices: toImport,
        business_id: bizFilter !== "all" ? bizFilter : undefined,
      });
      const result = res.data;
      // Refusals, every one (the server sends 20 messages), apart from bills already on file (review of P2-G3a, I1).
      const errCount = result.error_count ?? result.errors?.length ?? 0;
      const onFile = result.already_on_file_count || 0;
      // Bills, not the server's messages, one a refused line: one bill of two lines read "2 failed", in red, as if every
      // bill sent had failed. The bills skipped and not on file (full review of PR 2, R3-M7).
      const failed = Math.max((result.skipped ?? 0) - onFile, 0) || errCount;
      const allFailed = result.created === 0;
      // Show actual outcomes — successes AND failures, with details
      if (errCount > 0 || failed > 0) {
        const sample = (result.errors ?? []).slice(0, 3).join("\n• ");
        toast({
          title: `Imported ${result.created}, ${failed} failed`,
          description: `• ${sample}${errCount > 3 ? `\n... and ${errCount - 3} more (see Audit Log)` : ""}`,
          variant: allFailed ? "destructive" : "default",
          duration: 12000,
        });
        // Persist a partial-failure breadcrumb so the user can revisit the
        // problem from the bell after dismissing the toast.
        pushNotification({
          type: allFailed ? "error" : "warning",
          title: `Import: ${result.created} ok · ${failed} failed`,
          message: `Open Audit Log for the full error list. Already on file: ${onFile}.`,
        });
      } else if (allFailed) {
        // Every bill on file already: the page says "Nothing imported", and the toast and the bell said "Import Complete
        // — 0 imported, 1 already on file" (rerun NEW 5).
        toast({ title: "Nothing imported", description: onFile ? `${onFile} already on file.` : undefined });
        pushNotification({
          type: "info",
          title: "Nothing imported",
          message: onFile ? `${pluralize(onFile, "invoice")} already on file.` : "",
        });
      } else {
        toast({ title: "Import Complete", description: `${result.created} imported${onFile ? `, ${onFile} already on file` : ""}.` });
        pushNotification({
          type: "success",
          title: "Import complete",
          message: `${result.created} invoice${result.created === 1 ? "" : "s"} imported${onFile ? `, ${onFile} already on file` : ""}.`,
        });
      }
      refetchCustomers();
      navigate("/billing/import/preview", {
        state: { invoices: toImport, result, businessName: businesses.find(b => String(b.id) === bizFilter)?.name || "All Businesses" },
      });
    } catch (err: any) {
      toast({
        title: `Import Failed ${errorTag(err)}`,
        description: formatApiError(err, "Import failed."),
        variant: "destructive",
        duration: 15000,
      });
    }
    setImporting(false);
  };

  // Compute Outward/Inward totals for selected
  const selectedResults = validationResults.filter((_, idx) => selectedInvoices.has(idx));
  const outward = selectedResults.filter(v => v.invoice.type === "OUTWARD");
  const inward = selectedResults.filter(v => v.invoice.type === "INWARD");
  const sumInvs = (arr: ValidationResult[]) => ({
    count: arr.length,
    taxable: arr.reduce((s, v) => s + v.invoice.subtotal, 0),
    cgst: arr.reduce((s, v) => s + v.invoice.totalCGST, 0),
    sgst: arr.reduce((s, v) => s + v.invoice.totalSGST, 0),
    igst: arr.reduce((s, v) => s + v.invoice.totalIGST, 0),
    total: arr.reduce((s, v) => s + v.invoice.total, 0),
  });

  // Redirect if no data. After every hook: returned above some, the page broke when its state changed under it.
  if (!state?.parsedInvoices || state.parsedInvoices.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-[60vh] gap-4">
        <p className="text-muted-foreground">No import data. Please upload a file first.</p>
        <Link to="/billing/invoice/import" className="premium-btn-primary">Go to Import</Link>
      </div>
    );
  }

  return (
    // Rows are edited here without a <form>, so the letter shortcuts are off (re-review of D-20).
    <div data-shortcuts="off" className="space-y-5 max-w-[1400px] mx-auto animate-fade-in p-6 lg:p-8">
      <Breadcrumbs items={[{ label: "Invoices", href: "/billing/invoice/list" }, { label: "Import", href: "/billing/invoice/import" }, { label: "Review" }]} />

      {/* Header */}
      <div className="flex items-center gap-4">
        <div className="w-12 h-12 rounded-2xl bg-chart-3/10 border border-chart-3/20 flex items-center justify-center">
          <FileSpreadsheet className="w-5 h-5 text-chart-3" />
        </div>
        <div className="flex-1">
          <h1 className="text-2xl font-display font-bold text-foreground tracking-tight">Review Import</h1>
          <p className="text-sm text-muted-foreground">{state.fileName} — {excelPreview.length} invoices parsed</p>
        </div>
        <Link to="/billing/invoice/import" className="premium-btn-ghost text-[13px]">
          <ArrowLeft className="w-4 h-4" /> Back
        </Link>
      </div>

      {/* Parse outcome at a glance: compact chips (zero counts recede),
          then one aligned ledger — five money figures per row only stay
          readable as real table columns, never as per-card mini-grids. */}
      <div className="flex flex-wrap items-center gap-2">
        <StatusChip label="Ready" count={readyCount} className="bg-success/10 text-success" />
        <StatusChip label="New customers" count={missingCustCount} className="bg-blue-500/10 text-blue-600 dark:text-blue-400" />
        <StatusChip label="Duplicates" count={duplicateCount} className="bg-amber-500/10 text-amber-600 dark:text-amber-400" />
        <StatusChip label="No business" count={missingBizCount} className="bg-destructive/10 text-destructive" />
        {badDateCount > 0 && <StatusChip label="Dates to fix" count={badDateCount} className="bg-destructive/10 text-destructive" />}
        {noRateCount > 0 && <StatusChip label="No GST rate" count={noRateCount} className="bg-destructive/10 text-destructive" />}
        {badGstinCount > 0 && <StatusChip label="GSTINs to check" count={badGstinCount} className="bg-destructive/10 text-destructive" />}
      </div>

      <div className="rounded-xl border border-border/60 bg-card overflow-x-auto">
        <table className="w-full min-w-[40rem] text-[12px]">
          <thead>
            <tr className="text-[10px] uppercase tracking-wider text-muted-foreground border-b border-border/40">
              <th className="px-3 py-2 text-left font-semibold">Section</th>
              <th className="px-3 py-2 text-right font-semibold">Invoices</th>
              <th className="px-3 py-2 text-right font-semibold">Taxable</th>
              <th className="px-3 py-2 text-right font-semibold">CGST</th>
              <th className="px-3 py-2 text-right font-semibold">SGST</th>
              <th className="px-3 py-2 text-right font-semibold">IGST</th>
              <th className="px-3 py-2 text-right font-semibold">Total</th>
            </tr>
          </thead>
          <tbody>
            <SummaryLedgerRow label="Outward" dotClass="bg-success" count={outward.length} sums={sumInvs(outward)} />
            <SummaryLedgerRow label="Inward" dotClass="bg-blue-500" count={inward.length} sums={sumInvs(inward)} />
          </tbody>
        </table>
      </div>

      {/* Full Invoice Table */}
      <div className="elevated-card rounded-2xl overflow-hidden">
        <div className="px-5 py-3 border-b border-border/30 flex items-center justify-between">
          <h2 className="text-[13px] font-display font-semibold text-foreground">
            Invoices ({validationResults.length})
          </h2>
          <div className="flex items-center gap-3">
            {suggestionCount > 0 && (
              <button
                onClick={() => {
                  // Snapshot first — adopting mutates excelPreview, which
                  // would shrink suggestionByIdx mid-iteration.
                  const toAdopt = Array.from(suggestionByIdx.entries());
                  toAdopt.forEach(([idx, sug]) => {
                    const inv = excelPreview[idx];
                    if (!inv) return;
                    inv.customerName = sug.customer.name;
                    const gst = (sug.customer as any).gst_number;
                    if (gst && (!inv.customerGST || inv.customerGST === "-")) inv.customerGST = gst;
                  });
                  setAdoptTick(t => t + 1);
                  toast({ title: "Suggestions applied", description: `${toAdopt.length} customer${toAdopt.length === 1 ? "" : "s"} linked to existing records.` });
                }}
                className="inline-flex items-center gap-1 rounded-md bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/30 px-2 py-1 text-[11px] text-blue-400 font-medium transition-colors"
                title="Link all near-match names to their suggested existing customers"
              >
                <Check className="w-3 h-3" /> Match all {suggestionCount} suggestion{suggestionCount === 1 ? "" : "s"}
              </button>
            )}
            <span className="text-[11px] text-muted-foreground">{selectedInvoices.size} selected</span>
            <button onClick={toggleAll} className="text-[11px] text-primary hover:underline font-medium">
              {selectedInvoices.size === (readyCount + missingCustCount) ? "Deselect All" : "Select All"}
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-[11px]">
            <thead className="bg-card border-b border-border/60 sticky top-0 z-10">
              <tr>
                <th className="px-3 py-2.5 text-left w-8">
                  <input type="checkbox" checked={selectedInvoices.size === (readyCount + missingCustCount) && (readyCount + missingCustCount) > 0} onChange={toggleAll} className="rounded" />
                </th>
                <th className="px-3 py-2.5 text-left font-semibold text-muted-foreground">Status</th>
                <th className="px-3 py-2.5 text-left font-semibold text-muted-foreground">Bill No.</th>
                <th className="px-3 py-2.5 text-left font-semibold text-muted-foreground">Date</th>
                <th className="px-3 py-2.5 text-left font-semibold text-muted-foreground">Party Name</th>
                <th className="px-3 py-2.5 text-left font-semibold text-muted-foreground">GST</th>
                <th className="px-3 py-2.5 text-left font-semibold text-muted-foreground">Firm</th>
                <th className="px-3 py-2.5 text-center font-semibold text-muted-foreground">Items</th>
                <th className="px-3 py-2.5 text-right font-semibold text-muted-foreground whitespace-nowrap">Rate</th>
                <th className="px-3 py-2.5 text-center font-semibold text-muted-foreground whitespace-nowrap">GST&nbsp;%</th>
                <th className="px-3 py-2.5 text-right font-semibold text-muted-foreground">Taxable</th>
                <th className="px-3 py-2.5 text-right font-semibold text-muted-foreground">CGST</th>
                <th className="px-3 py-2.5 text-right font-semibold text-muted-foreground">SGST</th>
                <th className="px-3 py-2.5 text-right font-semibold text-muted-foreground">IGST</th>
                <th className="px-3 py-2.5 text-right font-semibold text-muted-foreground">Total</th>
                <th className="px-3 py-2.5 w-10"></th>
              </tr>
            </thead>
            <tbody>
              {validationResults.map((v, idx) => {
                const inv = v.invoice;
                const isSelected = selectedInvoices.has(idx);
                const canSelect = v.status === "ready" || v.status === "missing_customer";
                // None on a duplicate's row, struck through and not imported (HSN review, HSN-5).
                const hsn = v.status === "duplicate" ? "" : importHsnWarning(inv);

                return (
                  <tr key={idx} className={cn(
                    "transition-colors border-t border-border/15",
                    v.status === "duplicate" && "bg-amber-500/5 text-muted-foreground line-through",
                    (v.status === "missing_business" || v.status === "bad_date" || v.status === "no_rate" || v.status === "bad_gstin")
                      && "bg-destructive/5",
                    v.status === "missing_customer" && "bg-blue-500/5",
                    v.status === "ready" && (idx % 2 === 0 ? "bg-background" : "bg-secondary/5"),
                  )}>
                    <td className="px-3 py-2">
                      <input type="checkbox" checked={isSelected} onChange={() => canSelect && toggleInvoice(idx)} disabled={!canSelect} className="rounded" />
                    </td>
                    <td className="px-3 py-2">
                      <span className="inline-flex items-center gap-1" title={v.why}>{statusIcon(v.status)}<span className="text-[10px]">{statusLabel(v.status)}</span></span>
                      {/* A sale's HSN GSTR-1 won't take: a warning, the row still ticked (PR 1's hand-on, C-19). */}
                      {hsn && <span className="flex items-center gap-1 mt-0.5 whitespace-nowrap text-amber-600 dark:text-amber-400" title={hsn}><AlertTriangle className="w-3 h-3 shrink-0" /><span className="text-[10px]">Check HSN</span></span>}
                    </td>
                    <td className="px-3 py-2 font-medium text-primary">{inv.invoiceNumber}</td>
                    <td className={cn("px-3 py-2 tabular-nums whitespace-nowrap", v.status === "bad_date" && "text-destructive font-medium")}
                      title={v.status === "bad_date" ? v.why : undefined}>
                      {editingIdx === idx
                        ? <input type="date" value={editForm.date} onChange={e => setEditForm(p => ({ ...p, date: e.target.value }))} className="w-[120px] px-1.5 py-1 rounded bg-input border border-border text-[11px]" />
                        : inv.invoice_date
                      }
                    </td>
                    <td className="px-3 py-2 max-w-[200px]" title={inv.customerName}>
                      {editingIdx === idx ? (
                        <input type="text" value={editForm.party} onChange={e => setEditForm(p => ({ ...p, party: e.target.value }))} className="w-full min-w-[10rem] px-1.5 py-1 rounded bg-input border border-border text-[11px]" />
                      ) : (
                        <div className="flex flex-col gap-0.5">
                          <span className="inline-flex items-center gap-1 min-w-0"><span className="truncate">{inv.customerName}</span>{v.customerMatch && <Check className="w-3 h-3 text-success shrink-0" aria-label="Matched to an existing customer" />}</span>
                          {/* Fuzzy suggestion chip — only on unmatched rows.
                              One click rewrites the name to the canonical DB
                              customer so the backend links instead of dupes. */}
                          {(() => {
                            const sug = suggestionByIdx.get(idx);
                            if (!sug || v.status !== "missing_customer") return null;
                            const pct = Math.round(sug.score * 100);
                            return (
                              <button
                                onClick={() => adoptSuggestion(idx, sug.customer)}
                                className="inline-flex items-center gap-1 self-start rounded-md bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/30 px-1.5 py-0.5 text-[9px] text-blue-400 transition-colors"
                                title={`Use existing customer "${sug.customer.name}" (${pct}% match)`}
                              >
                                <Check className="w-2.5 h-2.5" />
                                <span className="truncate max-w-[130px]">≈ {sug.customer.name}</span>
                                <span className="opacity-60">{pct}%</span>
                              </button>
                            );
                          })()}
                        </div>
                      )}
                    </td>
                    <td className={cn("px-3 py-2 font-mono text-[10px] whitespace-nowrap", v.status === "bad_gstin" && "text-destructive font-medium")}>
                      {editingIdx === idx
                        ? <input type="text" value={editForm.gst} onChange={e => setEditForm(p => ({ ...p, gst: e.target.value }))} className="w-full min-w-[8rem] px-1.5 py-1 rounded bg-input border border-border text-[10px] font-mono" />
                        // The GSTIN the bill will carry: the row's, else its party's on file, muted, as the server copies it
                        // onto the bill (B-27; full review of PR 2, R3-I1).
                        : hasGstin(inv.customerGST) || !hasGstin(v.customerMatch?.gst_number) ? inv.customerGST || "-"
                          : <span className="text-muted-foreground" title={`On file for ${v.customerMatch!.name}`}>{v.customerMatch!.gst_number}</span>
                      }
                    </td>
                    <td className="px-3 py-2 max-w-[120px] truncate" title={v.status === "missing_business" && v.why ? v.why : inv.firmName}>
                      <span className="inline-flex items-center gap-1 min-w-0"><span className="truncate">{inv.firmName}</span>{v.businessMatch && <Check className="w-3 h-3 text-success shrink-0" aria-label="Firm matched" />}</span>
                    </td>
                    <td className="px-3 py-2 text-center">
                      {editingIdx === idx ? (
                        // Every line, one under another, each "qty @ rate" (A-38).
                        <div className="flex flex-col gap-1">
                          {editForm.lines.map((l, li) => (
                            <div key={li} className="flex items-center gap-1" title={inv.items[li]?.productName}>
                              <input type="number" aria-label={`Line ${li + 1} quantity`} value={l.qty} onChange={e => setEditLine(li, { qty: e.target.value })} className="w-[80px] px-1 py-0.5 rounded bg-input border border-border text-[11px]" step="0.01" />
                              <span className="text-[9px] text-muted-foreground">@</span>
                              <input type="number" aria-label={`Line ${li + 1} rate`} value={l.rate} onChange={e => setEditLine(li, { rate: e.target.value })} className="w-[92px] px-1 py-0.5 rounded bg-input border border-border text-[11px]" step="0.01" />
                            </div>
                          ))}
                        </div>
                      ) : (
                        // One line as it is; more, their count, each line's weight and rate in the title: a gold and a silver
                        // line's grams were added together (A-38).
                        <span className="whitespace-nowrap" title={inv.items.map(i => `${i.qty} ${i.unit || "gms"} @ ₹${fmt(i.rate)}`).join("\n")}>
                          {inv.items.length === 1
                            ? <>1 · <span className="text-muted-foreground">{fmt(inv.items[0].qty || 0)} {inv.items[0].unit || "gms"}</span></>
                            : <>{inv.items.length} <span className="text-muted-foreground">lines</span></>}
                        </span>
                      )}
                    </td>
                    {/* Rate (₹ per unit). In edit mode the rates are edited
                        in the Items cell (qty @ rate); here the rates being
                        typed are shown, muted, as the cell shows them. */}
                    <td className="px-3 py-2 text-right tabular-nums text-[11px] text-muted-foreground whitespace-nowrap">
                      {editingIdx === idx ? (
                        <span className="opacity-70"><Rates rates={editForm.lines.map(l => parseFloat(l.rate) || 0)} units={inv.items.map(i => i.unit || "gms")} /></span>
                      ) : (
                        <Rates rates={inv.items.map(i => i.rate)} units={inv.items.map(i => i.unit || "gms")} />
                      )}
                    </td>
                    <td className="px-3 py-2 text-center text-muted-foreground text-[11px] whitespace-nowrap">
                      {(() => {
                        const rates = Array.from(new Set(inv.items.map(i => i.gstRate))).filter((r): r is number => r !== null && r > 0);
                        if (rates.length === 0) return <span className="text-destructive/70">?</span>;
                        return rates.length === 1 ? `${rates[0]}%` : rates.map(r => `${r}%`).join("/");
                      })()}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{"\u20b9"}{fmt(inv.subtotal)}</td>
                    <td className={cn("px-3 py-2 text-right tabular-nums", inv.totalCGST === 0 && "text-muted-foreground/50")}>{"\u20b9"}{fmt(inv.totalCGST)}</td>
                    <td className={cn("px-3 py-2 text-right tabular-nums", inv.totalSGST === 0 && "text-muted-foreground/50")}>{"\u20b9"}{fmt(inv.totalSGST)}</td>
                    <td className={cn("px-3 py-2 text-right tabular-nums", inv.totalIGST === 0 && "text-muted-foreground/50")}>{"\u20b9"}{fmt(inv.totalIGST)}</td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums">{"\u20b9"}{fmt(inv.total)}</td>
                    <td className="px-3 py-2 text-center">
                      {editingIdx === idx ? (
                        <div className="flex items-center gap-0.5">
                          <button onClick={saveEditing} className="w-6 h-6 rounded flex items-center justify-center hover:bg-success/20 text-success"><Check className="w-3.5 h-3.5" /></button>
                          <button onClick={cancelEditing} className="w-6 h-6 rounded flex items-center justify-center hover:bg-destructive/20 text-destructive"><X className="w-3.5 h-3.5" /></button>
                        </div>
                      ) : (
                        <button onClick={() => startEditing(idx)} className="w-6 h-6 rounded flex items-center justify-center hover:bg-primary/20 text-muted-foreground hover:text-primary transition-colors"><Pencil className="w-3 h-3" /></button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot className="bg-secondary/40 border-t-2 border-border/40">
              <tr className="font-semibold text-[11px]">
                <td colSpan={10} className="px-3 py-2.5 text-right text-muted-foreground uppercase">
                  Selected Total ({selectedInvoices.size} invoices)
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">{"\u20b9"}{fmt(selectedResults.reduce((s, v) => s + v.invoice.subtotal, 0))}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{"\u20b9"}{fmt(selectedResults.reduce((s, v) => s + v.invoice.totalCGST, 0))}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{"\u20b9"}{fmt(selectedResults.reduce((s, v) => s + v.invoice.totalSGST, 0))}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{"\u20b9"}{fmt(selectedResults.reduce((s, v) => s + v.invoice.totalIGST, 0))}</td>
                <td className="px-3 py-2.5 text-right tabular-nums font-bold">{"\u20b9"}{fmt(selectedResults.reduce((s, v) => s + v.invoice.total, 0))}</td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      {/* Sticky Import Bar: above the tab bar on a phone, where the count takes the first line and the two buttons
          the second (in one line the import button ran 10-50 px past a 320-360 px screen) */}
      <div className={cn("sticky z-20 elevated-card rounded-2xl p-4 flex items-center gap-4 border-t border-border/30", isMobile ? "above-tab-bar flex-wrap gap-x-3 gap-y-2" : "bottom-0")}>
        <Link to="/billing/invoice/import" className="premium-btn-ghost text-[13px] h-10">
          <ArrowLeft className="w-4 h-4" /> Cancel
        </Link>
        <div className={cn("flex-1 text-center", isMobile && "basis-full order-first")}>
          <span className="text-[12px] text-muted-foreground">
            <span className="font-semibold text-foreground">{selectedInvoices.size}</span> of {validationResults.length} invoices selected
            {" "}({"\u20b9"}{fmt(selectedResults.reduce((s, v) => s + v.invoice.total, 0))})
          </span>
        </div>
        <button
          onClick={handleImport}
          disabled={importing || checkingDuplicates || selectedInvoices.size === 0}
          className={cn(
            "h-10 px-6 rounded-xl text-[13px] font-semibold flex items-center gap-2 transition-all",
            isMobile && "flex-1 justify-center px-3",
            selectedInvoices.size > 0 && !importing && !checkingDuplicates
              ? "bg-primary text-primary-foreground hover:brightness-110 glow-sm"
              : "bg-secondary/40 text-muted-foreground cursor-not-allowed"
          )}
        >
          {importing ? (
            <motion.div animate={{ rotate: 360 }} transition={{ duration: 1, repeat: Infinity, ease: "linear" }} className="w-4 h-4 border-2 border-current border-t-transparent rounded-full" />
          ) : (
            <Plus className="w-4 h-4" />
          )}
          {importing ? "Importing..." : checkingDuplicates ? "Checking for duplicates…" : `Import ${pluralize(selectedInvoices.size, "Invoice")}`}
        </button>
      </div>
    </div>
  );
}
