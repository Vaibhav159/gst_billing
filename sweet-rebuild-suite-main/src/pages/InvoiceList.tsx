import React, { useState, useMemo, useEffect, useCallback } from "react";
import IconButton from "@/components/ui/IconButton";
import DataError from "@/components/DataError";
import { formatApiError } from "@/utils/apiError";
import type { Invoice } from "@/hooks/useDataStore";
import type { DjangoCreditNote } from "@/types/api";
import { fetchAllInvoices } from "@/hooks/useDataStore";
import { toCSV, downloadCSV } from "@/utils/csv";
import { gstTypeOf } from "@/utils/taxRules";
import { GST_SLABS } from "@/utils/gstRate";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { Link, useOutletContext, useNavigate, useSearchParams } from "react-router-dom";
import {
  Search, Plus, Download, Upload, Bot, Camera, Printer, ArrowUpDown, Eye, Pencil,
  Trash2, Copy, CheckSquare, Square, LayoutGrid, LayoutList, TrendingUp,
  TrendingDown, Receipt, IndianRupee, Calendar, FileText, SlidersHorizontal, Share2, Loader2, FileSpreadsheet, QrCode, MoreHorizontal, PenLine,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,

  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { motion } from "framer-motion";
import { financialYears, formatCurrency, formatCompactCurrency, formatDate, paymentModeLabel } from "@/utils/mockData";
import { useInvoices, useBusinesses, useCustomers, useDashboardStats } from "@/hooks/useDataStore";
import type { InvoiceFilters } from "@/hooks/useDataStore";
import Breadcrumbs from "@/components/Breadcrumbs";

import { cn, pluralize } from "@/utils/utils";
import { useToast } from "@/hooks/use-toast";
import DeleteConfirmDialog from "@/components/DeleteConfirmDialog";
import { usePermission } from "@/hooks/usePermission";
import { bulkDeleteToast, deleteEach, deleteWithFeedback, invoiceDeleteName } from "@/utils/deleteFeedback";
import { useIsMobile } from "@/hooks/use-mobile";
import MobileFilterSheet from "@/components/mobile/MobileFilterSheet";
import { downloadReportExcel } from "@/utils/generateReportExcel";
import { creditNotesForExport } from "@/utils/creditNotesForExport";
import { everyCustomer } from "@/utils/everyCustomer";
import { dayMonth, narrowPeriod, periodDates } from "@/utils/periodName";
import { exportFileName, exportKind } from "@/utils/pdfFileName";
import DocumentTabs, { type SalesTab } from "@/components/documents/DocumentTabs";
import DocumentTabPage from "@/components/documents/DocumentTabPage";
import { useChallansOverAWeek } from "@/components/documents/useChallanBadge";

interface OutletCtx { selectedFY: string }

// The phone sheet's Month and Sort (B-20): the FY's months from April, and the orders the desktop's headers give.
const PHONE_MONTHS = ["4", "5", "6", "7", "8", "9", "10", "11", "12", "1", "2", "3"];
const PHONE_SORTS: [string, string][] = [
  ["date:desc", "Newest first"], ["date:asc", "Oldest first"],
  ["total:desc", "Amount, high to low"], ["total:asc", "Amount, low to high"],
  ["invoiceNumber:asc", "Invoice #, A to Z"], ["invoiceNumber:desc", "Invoice #, Z to A"],
];

/**
 * The Invoices page: Bills (today's list), Challans, Credit notes and Drafts (boards 1 and 2), the tab in the address
 * as ?tab=. Only the tab open is loaded, but for one small request for the Challans tab's badge.
 */
export default function InvoiceList() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { canCreate } = usePermission();
  const isMobile = useIsMobile();
  const asked = searchParams.get("tab");
  const tab: SalesTab = asked === "challans" || asked === "credit-notes" || (asked === "drafts" && canCreate) ? asked : "bills";
  const overWeek = useChallansOverAWeek();
  const tabs = (
    <DocumentTabs tab={tab} drafts={!!canCreate} overWeek={overWeek} phone={isMobile}
      onPick={(t) => setSearchParams(t === "bills" ? {} : { tab: t })} />
  );
  return tab === "bills" ? <BillsList tabs={tabs} /> : <DocumentTabPage tab={tab} tabs={tabs} phone={isMobile} />;
}

function BillsList({ tabs }: { tabs: React.ReactNode }) {
  const { selectedFY } = useOutletContext<OutletCtx>();
  const { toast } = useToast();
  // Admins only: the API refuses DELETE for editors and viewers. A viewer's writes are refused too: no New, Import,
  // Edit or Duplicate for one (D-14, B-34, A-41). Bulk PDF, QR Verify, Print, Share and the exports only read.
  const { canDelete, canCreate, canEdit, canImport } = usePermission();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const { items: businesses } = useBusinesses();
  const { items: customers, hasMore: moreCustomers } = useCustomers();
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 400);
  const [bizFilter, setBizFilter] = useState("all");
  const [custFilter, setCustFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [paymentFilter, setPaymentFilter] = useState("all");
  // Cash/bank split in the Excel export — sticky preference, off by default.
  const [includeSplit, setIncludeSplit] = useState<boolean>(() => {
    try { return localStorage.getItem("gst_export_split_pref") === "1"; } catch { return false; }
  });
  const toggleSplit = (v: boolean) => {
    setIncludeSplit(v);
    try { localStorage.setItem("gst_export_split_pref", v ? "1" : "0"); } catch { /* private mode */ }
  };
  const [fyFilter, setFyFilter] = useState(selectedFY);
  useEffect(() => { setFyFilter(selectedFY); }, [selectedFY]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [sortBy, setSortBy] = useState<"date" | "total" | "invoiceNumber">("date");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [view, setView] = useState<"table" | "grid">("table");
  const [monthFilter, setMonthFilter] = useState("all");
  const [filterOpen, setFilterOpen] = useState(false);
  // A month is a month of the year picked. Under All FY the pills did nothing (B-15): they are greyed, and picking All
  // FY drops a month picked before.
  const noYear = fyFilter === "all";
  const pickFy = (fy: string) => { setFyFilter(fy); if (fy === "all") setMonthFilter("all"); };

  // Drill-down URL params from DataQualityBanner.
  // `?dups=1` → only colliding invoice numbers, `?empty=1` → no-item invoices,
  // `?no_hsn=1` → invoices with line items missing HSN, `?bad_hsn=1` → sales
  // with an HSN that isn't 4, 6 or 8 digits (C-19). The user lands here
  // already filtered; clearing happens via the existing Clear button below.
  const [searchParams, setSearchParams] = useSearchParams();
  const dupsFilter = searchParams.get("dups") === "1";
  const emptyFilter = searchParams.get("empty") === "1";
  const noHsnFilter = searchParams.get("no_hsn") === "1";
  const badHsnFilter = searchParams.get("bad_hsn") === "1";
  const hasHygieneFilter = dupsFilter || emptyFilter || noHsnFilter || badHsnFilter;
  // Reconciliation drill-down from the GST page: ?gst_rate=3&start_date=…&
  // end_date=…&business_id=…&type=outward lands here pre-filtered to the
  // exact invoices behind a rate-slab figure.
  const gstRateParam = searchParams.get("gst_rate") || "";
  const drillStart = searchParams.get("start_date") || "";
  const drillEnd = searchParams.get("end_date") || "";
  const drillBiz = searchParams.get("business_id") || "";
  const drillType = (searchParams.get("type") || "").toUpperCase();
  const segParam = searchParams.get("segment") || "";
  const hasSlabDrill = !!gstRateParam || !!segParam || !!(drillStart && drillEnd);

  // Build filters object for the API-driven hook.
  //
  // When a hygiene URL drill-down is active (dups / empty / no_hsn), the
  // data_quality scan that produced the count was global across all
  // financial years — but the user might be sitting on FY 2025-26 with
  // the duplicates living in FY 2023-24 / 2024-25. Without this override
  // the list would show 0 rows after clicking the DataQualityBanner chip
  // even though the count said 5. We force fyFilter + monthFilter to
  // "all" for hygiene drill-downs so the listed invoices match the
  // count the user came here from.
  const apiFilters: InvoiceFilters = useMemo(() => ({
    search: debouncedSearch || undefined,
    businessId: hasSlabDrill && drillBiz ? drillBiz : bizFilter,
    customerId: custFilter,
    typeFilter: hasSlabDrill && drillType ? drillType : typeFilter,
    paymentFilter,
    gstRate: gstRateParam || undefined,
    segment: segParam || undefined,
    startDate: hasSlabDrill && drillStart ? drillStart : undefined,
    endDate: hasSlabDrill && drillEnd ? drillEnd : undefined,
    fyFilter: hasHygieneFilter || hasSlabDrill ? "all" : fyFilter,
    monthFilter: hasHygieneFilter || hasSlabDrill ? "all" : monthFilter,
    dups: dupsFilter || undefined,
    empty: emptyFilter || undefined,
    noHsn: noHsnFilter || undefined,
    badHsn: badHsnFilter || undefined,
  }), [debouncedSearch, bizFilter, custFilter, typeFilter, paymentFilter, fyFilter, monthFilter, dupsFilter, emptyFilter, noHsnFilter, badHsnFilter, hasHygieneFilter, hasSlabDrill, gstRateParam, segParam, drillStart, drillEnd, drillBiz, drillType]);

  // The period the list shows, for its heading and its Excel's name: a drill-down's month, a picked month, or the FY.
  const period = narrowPeriod(apiFilters) ?? `FY ${apiFilters.fyFilter === "all" ? "All" : apiFilters.fyFilter}`;
  // The sort is the server's, over every bill (B-14): sorting the 50 loaded put the wrong bills on top. Newest first
  // is its own order. Asked of the list only: the cards' figures don't change with it.
  const ordering = sortBy === "date"
    ? (sortDir === "asc" ? "invoice_date,created_at" : undefined)
    : `${sortDir === "desc" ? "-" : ""}${sortBy === "total" ? "total_amount" : "invoice_number"}`;
  const { items: invoices, remove: removeInvoice, isLoading, isLoadingMore, hasMore, loadMore, totalCount, error: loadError, refetch: retryLoad, rowsOrdering } = useInvoices({ ...apiFilters, ordering });
  // Rows on their way: a new list, or the next bills, asked for at once when a delete empties the screen. The empty
  // list said "No invoices found" meanwhile (review of B-37, S2).
  const rowsComing = isLoading || (isLoadingMore && invoices.length === 0);
  // Day headers and the date column follow the order the rows on screen came in, not the header just clicked: from
  // Amount to Date, a day header went between nearly every old row until the new page came (review of B-14, S2).
  const rowsByDate = !rowsOrdering || rowsOrdering.startsWith("invoice_date");
  const { data: statsData, refetch: refetchStats } = useDashboardStats(apiFilters);
  // The month pills' dots show which months of the period have bills. The cards ask for exactly what the list
  // shows, so with a month picked their figures cover that month alone: ask once more for the whole period, only
  // while a month is picked, and read the dots from that.
  const monthPicked = !!apiFilters.monthFilter && apiFilters.monthFilter !== "all";
  const { data: periodStats, refetch: refetchPeriodStats } = useDashboardStats({ ...apiFilters, monthFilter: "all" }, monthPicked);
  // After a delete the heading's count drops with the row (useInvoices), and the cards and the month dots are asked for
  // again: they kept the figures from before it (B-37).
  const refreshCounts = () => { void refetchStats(); void refetchPeriodStats(); };
  const periodMonthly = (monthPicked ? periodStats : statsData)?.monthly || [];

  // In the server's order, as loaded: filtering and sorting are both the server's (B-14).
  const filtered = invoices;
  // A selection holds bills on screen. A sort reloads the rows now, and a bill that left them stayed selected: Export
  // and Delete acted on it unseen (review of B-14, M1).
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const onScreen = new Set(invoices.map((inv) => inv.id));
      const kept = new Set([...prev].filter((id) => onScreen.has(id)));
      return kept.size === prev.size ? prev : kept;
    });
  }, [invoices]);

  // Per-day rollups so we can inject "Mon, 12 May 2026 · 4 invoices · ₹X"
  // separator rows when the table is sorted by date. Lets the eye spot
  // busy / quiet days at a glance without leaving the list view.
  const dayHeaderInfo = useMemo(() => {
    const info = new Map<string, { dateLabel: string; count: number; total: number }>();
    for (const inv of filtered) {
      const key = inv.invoice_date;
      if (!key) continue;
      const cur = info.get(key);
      if (cur) {
        cur.count += 1;
        cur.total += Number(inv.total) || 0;
      } else {
        const d = new Date(key);
        const weekday = d.toLocaleDateString("en-IN", { weekday: "short" });
        const day = d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
        info.set(key, { dateLabel: `${weekday}, ${day}`, count: 1, total: Number(inv.total) || 0 });
      }
    }
    return info;
  }, [filtered]);

  const statsInfo = statsData?.totals || { outward: 0, inward: 0, net: 0, tax: 0, count: 0, outward_count: 0, inward_count: 0 };
  const totalOutward = statsInfo.outward;
  const totalInward = statsInfo.inward;
  const totalTaxCollected = statsInfo.tax;

  const toggleAll = useCallback(() => selected.size === filtered.length ? setSelected(new Set()) : setSelected(new Set(filtered.map((i) => i.id))), [selected.size, filtered]);
  const toggle = useCallback((id: string) => { setSelected(prev => { const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next; }); }, []);

  // Its downloads name the firm, the period and what they hold, as Reports' do (C-17), "All-years" when the list shows
  // every year (P1-b); they were "invoices-export.csv" and "selected-invoices.csv". The Excel's Summary names them too.
  const exportFirm = businesses.find((b) => String(b.id) === apiFilters.businessId)?.name;
  const exportName = (kind: string, ext: string) => {
    const dates = periodDates(apiFilters);
    return exportFileName(exportFirm, dates?.start, dates?.end, exportKind(kind, apiFilters.typeFilter), ext);
  };

  const handleExportCSV = async () => {
    // Every page that matches the filters, not the 50 currently loaded (A16).
    let all: Invoice[];
    // With its lines: the GST type is the tax they store, not the party's prediction (B-39).
    try { all = await fetchAllInvoices(apiFilters, { withItems: true }); } catch (e) {
      toast({ title: "Export failed", description: formatApiError(e, "Could not load invoices."), variant: "destructive" });
      return;
    }
    // A total is its subtotal, tax and round-off (B-42): without the round-off no row added up (review of G8, M3).
    const headers = ["Invoice #", "Date", "Customer", "Business", "Type", "Payment", "Subtotal", "Tax", "Round off", "Total", "GST Type"];
    // The payment named as the Excel and the PDF name it (B-29, review S-1); an import reads either.
    const rows = all.map((inv) => [inv.invoiceNumber, inv.invoice_date, inv.customerName, inv.businessName, inv.type, paymentModeLabel(inv.paymentMode), inv.subtotal, inv.totalTax, inv.roundedOff || 0, inv.total, gstTypeOf(inv)]);
    downloadCSV(toCSV([headers, ...rows]), exportName("invoices", "csv"));
    toast({ title: "Exported", description: `${pluralize(all.length, "invoice")} exported to CSV` });
  };

  // The desktop's Export menu and the phone's ⋯ both (B-20).
  const handleExportExcel = async () => {
    let all: Invoice[];
    let creditNotes: DjangoCreditNote[] = [];
    // The period's credit notes, for the same firm, party and dates (C-30). A list narrowed to some bills
    // (a search, a slab, a payment mode, a check) has no notes of its own to set against them.
    const narrowed = !!(apiFilters.search || apiFilters.gstRate || apiFilters.segment || apiFilters.dups
      || apiFilters.empty || apiFilters.noHsn || apiFilters.badHsn
      || (apiFilters.paymentFilter && apiFilters.paymentFilter !== "all"));
    try {
      all = await fetchAllInvoices(apiFilters, { withItems: true });
      if (!narrowed) {
        const dates = periodDates(apiFilters);
        creditNotes = await creditNotesForExport({ businessId: apiFilters.businessId, customerId: apiFilters.customerId,
          startDate: dates?.start, endDate: dates?.end, typeFilter: apiFilters.typeFilter });
      }
    } catch (e) {
      toast({ title: "Export failed", description: formatApiError(e, "Could not load invoices."), variant: "destructive" });
      return;
    }
    try {
      // Every buyer named, past the first 1,000 too (review of G6).
      const everyone = await everyCustomer(customers, !!moreCustomers);
      // Its Summary names the firm and the period the list shows (C-39).
      const period = narrowPeriod(apiFilters) ?? (apiFilters.fyFilter === "all" ? "All years" : `FY ${apiFilters.fyFilter}`);
      downloadReportExcel({ invoices: all, businesses, customers: everyone, firm: exportFirm, period, creditNotes }, exportName("GST-invoices", "xlsx"), { includePayment: includeSplit });
    } catch (e) {
      // It made no file, said nothing, and toasted "Excel Exported" (C-10).
      toast({ title: "Couldn't make the Excel", description: e instanceof Error ? e.message : "Try again.", variant: "destructive" });
      return;
    }
    toast({ title: "Excel Exported", description: `${pluralize(all.length, "invoice")}${includeSplit ? " · with cash/bank split" : ""}` });
  };

  // Stat cards — match the GST/Reports visual idiom: compact currency on
  // the value (₹61.07L beats ₹61,07,168 for fit + scannability), full value
  // in the title attr for screen readers / hover, and a sub-line that
  // pulls double duty as context AND as an extra figure (count or average).
  // 5 cards: Sales · Purchases · Net Revenue · Tax · Avg Invoice. Avg gives
  // a quick read on whether the period skews toward small or large invoices.
  // Counts come from the same server aggregate as the money — the loaded
  // page is only a slice, and "47 outward inv." under a full-year ₹2.23Cr
  // was exactly the kind of lie that erodes trust in every other number.
  const outwardInvCount = statsInfo.outward_count ?? 0;
  const inwardInvCount = statsInfo.inward_count ?? 0;
  // The average sale: purchases were added in, and the sum divided by every bill (B-37).
  const avgInvoice = outwardInvCount > 0 ? totalOutward / outwardInvCount : 0;
  const stats = [
    { label: "Sales", value: formatCompactCurrency(totalOutward), full: formatCurrency(totalOutward), sub: outwardInvCount > 0 ? `${outwardInvCount} outward inv.` : "—", icon: TrendingUp, color: "text-success" },
    { label: "Purchases", value: formatCompactCurrency(totalInward), full: formatCurrency(totalInward), sub: inwardInvCount > 0 ? `${inwardInvCount} inward inv.` : "—", icon: TrendingDown, color: "text-warning" },
    { label: "Net (Sales − Purchases)", value: formatCompactCurrency(totalOutward - totalInward), full: formatCurrency(totalOutward - totalInward), sub: "Money flow, not profit", icon: IndianRupee, color: "text-success" },
    { label: "Tax", value: formatCompactCurrency(totalTaxCollected), full: formatCurrency(totalTaxCollected), sub: "GST collected", icon: Receipt, color: "text-chart-3" },
    { label: "Avg Invoice", value: formatCompactCurrency(avgInvoice), full: formatCurrency(avgInvoice), sub: outwardInvCount > 0 ? `Across ${pluralize(outwardInvCount, "sale")}` : "No sales", icon: Calendar, color: "text-chart-2" },
  ];

  const clearFilters = () => {
    setBizFilter("all"); setCustFilter("all"); setTypeFilter("all"); setPaymentFilter("all"); setFyFilter(selectedFY); setMonthFilter("all"); setSearch("");
    // Also drop hygiene URL params so "Clear" really does clear everything.
    if (hasHygieneFilter) {
      searchParams.delete("dups"); searchParams.delete("empty"); searchParams.delete("no_hsn"); searchParams.delete("bad_hsn");
      setSearchParams(searchParams, { replace: true });
    }
    if (hasSlabDrill) {
      ["gst_rate", "segment", "start_date", "end_date", "business_id", "type"].forEach((k) => searchParams.delete(k));
      setSearchParams(searchParams, { replace: true });
    }
  };

  // Human-readable label for the hygiene filter, used by the chip-style banner
  const hygieneFilterLabel = dupsFilter
    ? "Duplicate invoice numbers"
    : emptyFilter
      ? "Invoices with zero line items"
      : noHsnFilter
        ? "Invoices with HSN-less line items"
        : badHsnFilter
          ? "Invoices with an HSN that isn't 4, 6 or 8 digits"
          : null;

  // The GST page's drill-down, named, with a way out: on the desktop and, under its header, the phone (P1-g). A period
  // alone, as Reports' tiles open it, says what it holds, not the GST page's figure (review of C-36, M-1).
  const gstDrill = !!gstRateParam || !!segParam;
  const drillChip = hasSlabDrill && (
    <span className="inline-flex items-center gap-2 rounded-full bg-primary/10 text-primary border border-primary/25 px-3 py-1.5 font-semibold">
      {gstDrill
        ? <>Drill-down: {gstRateParam ? `${gstRateParam}% slab` : segParam.toUpperCase()}{drillStart && ` · ${drillStart} → ${drillEnd}`}</>
        : `${drillType === "OUTWARD" ? "Sales" : drillType === "INWARD" ? "Purchases" : "Bills"}, ${dayMonth(drillStart, true)} to ${dayMonth(drillEnd, true)}`}
      <button
        onClick={() => { ["gst_rate", "segment", "start_date", "end_date", "business_id", "type"].forEach((k) => searchParams.delete(k)); setSearchParams(searchParams, { replace: true }); }}
        aria-label="Clear drill-down"
        // A 44 px tap area round the 9 px ✕, drawn as before (D-25's pattern; review of P1-g, m4).
        className="relative hover:text-foreground after:absolute after:-inset-x-[18px] after:-inset-y-[13px] after:content-['']"
      >✕</button>
    </span>
  );

  // ─── MOBILE VIEW ───
  if (isMobile) {
    return (
      <div className="p-4 pb-40 space-y-4">
        {/* The desktop's QR Verify, Bulk PDF and exports under a ⋯ at the title's right (B-20; board "InvoiceList").
            They read, so they are every role's (D-14). */}
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0">
            <h1 className="text-2xl font-display font-bold text-foreground tracking-tight">Invoices</h1>
            <p className="text-xs text-muted-foreground mt-0.5">{pluralize(totalCount, "invoice")} · {period}</p>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button aria-label="More actions" title="More actions"
                className="w-11 h-11 shrink-0 rounded-xl border border-border bg-input/50 text-muted-foreground flex items-center justify-center">
                <MoreHorizontal className="w-4 h-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem asChild className="py-3"><Link to="/billing/qr-scanner"><QrCode className="w-4 h-4 mr-2" /> QR Verify</Link></DropdownMenuItem>
              <DropdownMenuItem asChild className="py-3"><Link to="/billing/bulk-pdf"><FileText className="w-4 h-4 mr-2" /> Bulk PDF</Link></DropdownMenuItem>
              <DropdownMenuItem onClick={handleExportCSV} className="py-3"><Download className="w-4 h-4 mr-2" /> Export to CSV</DropdownMenuItem>
              <DropdownMenuItem onClick={handleExportExcel} className="py-3"><FileSpreadsheet className="w-4 h-4 mr-2" /> Export to Excel</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {tabs}

        {/* The two imports the desktop list has: a phone had no way into AI import (A-07). */}
        {canImport && (
          <div className="grid grid-cols-2 gap-2.5">
            <Link to="/billing/invoice/ai-import" className="h-12 rounded-[14px] border border-primary/45 bg-primary/10 text-primary text-sm font-semibold flex items-center justify-center gap-2">
              <Camera className="w-[18px] h-[18px]" /> Read bill photos
            </Link>
            <Link to="/billing/invoice/import" className="h-12 rounded-[14px] border border-border bg-card text-foreground text-sm font-semibold flex items-center justify-center gap-2">
              <Upload className="w-[18px] h-[18px]" /> Import Excel
            </Link>
          </div>
        )}

        {/* Why a list opened from a link is short, as on the desktop (P1-g): it said nothing on a phone. */}
        {hygieneFilterLabel && (
          <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-warning/10 border border-warning/30 text-[12px]">
            <span className="flex-1 min-w-0 text-foreground">Filtered: {hygieneFilterLabel}</span>
            <button onClick={clearFilters} className="relative font-semibold text-primary shrink-0 -my-2.5 py-2.5 after:absolute after:inset-x-0 after:-inset-y-[4px] after:content-['']">Clear filter</button>
          </div>
        )}
        {drillChip && <div className="text-[12px]">{drillChip}</div>}

        {/* Stats scroll */}
        <div className="flex gap-3 overflow-x-auto pb-1 -mx-4 px-4 snap-x scrollbar-hide">
          {stats.map((s) => (
            <div key={s.label} className="min-w-[130px] snap-center stat-card rounded-xl p-3 shrink-0">
              <p className="text-[9px] font-medium uppercase tracking-wider text-muted-foreground">{s.label}</p>
              <p className={cn("text-lg font-display font-bold mt-1", s.color)}>{s.value}</p>
              <p className="text-[9px] text-muted-foreground">{s.sub}</p>
            </div>
          ))}
        </div>

        {/* Search + Filter */}
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input type="text" value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Search invoices..." className="premium-input pl-10 h-11" />
          </div>
          <button onClick={() => setFilterOpen(true)} aria-label="Filter invoices"
            className={cn("w-11 h-11 rounded-xl border flex items-center justify-center transition-all",
              (bizFilter !== "all" || custFilter !== "all" || typeFilter !== "all" || paymentFilter !== "all" || monthFilter !== "all" || hasHygieneFilter || hasSlabDrill)
                ? "border-primary/40 bg-primary/10 text-primary" : "border-border bg-input/50 text-muted-foreground"
            )}>
            <SlidersHorizontal className="w-4 h-4" />
          </button>
        </div>

        {/* Invoice Cards */}
        <div className="space-y-2.5">
          {filtered.map((inv) => (
            <Link key={inv.id} to={`/billing/invoice/${inv.id}`}
              className="block elevated-card rounded-xl p-4 hover:border-primary/30 transition-all">
              <div className="flex items-start justify-between mb-2">
                <div>
                  <p className="text-[13px] font-semibold text-primary">{inv.invoiceNumber}</p>
                  <p className="text-[11px] text-muted-foreground flex items-center gap-1 mt-0.5">
                    <Calendar className="w-3 h-3" />{formatDate(inv.invoice_date)}
                  </p>
                </div>
                <span className={cn(
                  "premium-badge text-[9px]",
                  inv.type === "OUTWARD" ? "bg-success/12 text-success" : "bg-warning/12 text-warning"
                )}>{inv.type}</span>
              </div>
              <div className="space-y-1.5 text-[12px]">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Customer</span>
                  <span className="text-foreground font-medium">{inv.customerName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Business</span>
                  <span className="text-foreground text-[11px]">{inv.businessName}</span>
                </div>
              </div>
              <div className="flex items-center justify-between pt-2.5 mt-2.5 border-t border-border/30">
                <span className="text-[11px] text-muted-foreground">{pluralize(inv.lineItemCount ?? 0, "item")} · Tax {formatCurrency(inv.totalTax)}</span>
                <div className="flex items-center gap-2">
                  <IconButton label="Share invoice" onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate(`/billing/invoice/${inv.id}/print?share=1`); }} className="-my-2 hover:text-primary hover:bg-primary/10">
                    <Share2 className="w-4 h-4" />
                  </IconButton>
                  <span className="text-[15px] font-display font-bold text-foreground tabular-nums">{formatCurrency(inv.total)}</span>
                </div>
              </div>
            </Link>
          ))}
          {filtered.length === 0 && !rowsComing && (
            <div className="flex flex-col items-center gap-3 py-16 text-muted-foreground">
              <Receipt className="w-10 h-10 opacity-30" />
              {loadError ? <DataError message={loadError} onRetry={retryLoad} /> : <p className="text-sm font-medium">No invoices found</p>}
            </div>
          )}
          {rowsComing && (
            <div className="flex flex-col items-center gap-3 py-16 text-muted-foreground">
              <Loader2 className="w-8 h-8 animate-spin text-primary" />
              <p className="text-sm font-medium">Loading invoices...</p>
            </div>
          )}
        </div>

        {/* Load More - Mobile */}
        {hasMore && (
          <button onClick={loadMore} disabled={isLoadingMore || isLoading}
            className="w-full py-3 rounded-xl border border-border/50 text-[13px] font-semibold text-muted-foreground hover:text-foreground hover:bg-secondary/30 transition-all flex items-center justify-center gap-2">
            {isLoadingMore ? <><Loader2 className="w-4 h-4 animate-spin" /> Loading...</> : <>Load More ({filtered.length} of {totalCount})</>}
          </button>
        )}

        {/* FAB */}
        {canCreate && (
          <Link to="/billing/invoice/add" className="mobile-fab">
            <Plus className="w-6 h-6" />
          </Link>
        )}

        <MobileFilterSheet
          open={filterOpen}
          onOpenChange={setFilterOpen}
          onClear={clearFilters}
          filters={[
            {
              label: "Financial Year", value: fyFilter,
              options: [{ label: "All FY", value: "all" }, ...financialYears.map((f) => ({ label: `FY ${f}`, value: f }))],
              onChange: pickFy,
            },
            {
              label: "Type", value: typeFilter,
              options: [{ label: "All Types", value: "all" }, { label: "Outward (Sales)", value: "OUTWARD" }, { label: "Inward (Purchases)", value: "INWARD" }],
              onChange: setTypeFilter,
            },
            {
              label: "Payment", value: paymentFilter,
              options: [{ label: "All Payments", value: "all" }, { label: "Bank", value: "bank" }, { label: "Cash", value: "cash" }, { label: "Credit (udhaar)", value: "credit" }, { label: "Mixed", value: "mixed" }, { label: "Not recorded", value: "none" }],
              onChange: setPaymentFilter,
            },
            {
              label: "Business", value: bizFilter,
              options: [{ label: "All Businesses", value: "all" }, ...businesses.map((b) => ({ label: b.name, value: b.id }))],
              onChange: setBizFilter,
            },
            {
              label: "Customer", value: custFilter,
              options: [{ label: "All Customers", value: "all" }, ...customers.map((c) => ({ label: c.name, value: c.id }))],
              onChange: setCustFilter,
            },
            // The desktop's month pills and sorting headers, their state and all (B-20). A month is a month of the year
            // picked, named as the heading names it ("Sep 2026"): under All FY it waits for one, as the greyed pills do
            // (B-15).
            {
              label: "Month", value: monthFilter,
              options: noYear ? [{ label: "Pick a year first", value: "all" }]
                : [{ label: "All months", value: "all" }, ...PHONE_MONTHS.map((m) => ({ label: narrowPeriod({ fyFilter, monthFilter: m }) ?? m, value: m }))],
              onChange: setMonthFilter,
            },
            {
              label: "Sort", value: `${sortBy}:${sortDir}`,
              options: PHONE_SORTS.map(([value, label]) => ({ label, value })),
              onChange: (v) => { const [by, dir] = v.split(":"); setSortBy(by as typeof sortBy); setSortDir(dir as typeof sortDir); },
            },
          ]}
        />

        <DeleteConfirmDialog
          open={!!deleteTarget}
          onOpenChange={(open) => !open && setDeleteTarget(null)}
          itemName={deleteTarget?.name || ""}
          itemType="Invoice"
          onConfirm={() => { const t = deleteTarget!; setDeleteTarget(null); void deleteWithFeedback(() => removeInvoice(t.id), toast, { label: "Invoice", name: t.name }).then((ok) => ok && refreshCounts()); }}
        />
      </div>
    );
  }

  // ─── DESKTOP VIEW (unchanged) ───
  return (
    <div className="p-6 lg:p-8 space-y-6 animate-fade-in">
      <Breadcrumbs items={[{ label: "Invoices" }]} />

      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-primary/20 to-primary/5 border border-primary/20 flex items-center justify-center">
            <Receipt className="w-5 h-5 text-primary" />
          </div>
          <div>
            <h1 className="text-3xl font-display font-bold text-foreground tracking-tight">Invoices</h1>
            <p className="text-sm text-muted-foreground mt-0.5">{pluralize(totalCount, "invoice")} · {period}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {selected.size > 0 && (
            <>
              <span className="text-[12px] text-muted-foreground font-medium">{selected.size} selected</span>
              <button onClick={() => { sessionStorage.setItem('batch_print_ids', JSON.stringify(Array.from(selected))); navigate('/billing/batch-print'); }} className="premium-btn-ghost text-[13px]">
                <Printer className="w-4 h-4" /> Print
              </button>
              <button onClick={() => {
                const selectedInvs = filtered.filter(i => selected.has(i.id));
                const headers = ["Invoice #", "Date", "Customer", "Business", "Type", "Total"];
                const rows = selectedInvs.map(inv => [inv.invoiceNumber, inv.invoice_date, inv.customerName, inv.businessName, inv.type, inv.total]);
                downloadCSV(toCSV([headers, ...rows]), exportName("selected-invoices", "csv"));
                toast({ title: "Exported", description: `${pluralize(selectedInvs.length, "invoice")} exported` });
              }} className="premium-btn-ghost text-[13px]">
                <Download className="w-4 h-4" /> Export
              </button>
              {canDelete && (
                <button disabled={bulkDeleting} onClick={async () => {
                  // As a single delete says (B-37): each delete is kept in the Audit log, and an admin, the one who
                  // deletes, can restore it from there.
                  if (confirm(`Delete ${pluralize(selected.size, "selected invoice")}? You can restore ${selected.size === 1 ? "it" : "them"} from the Audit log.`)) {
                    // One batch at a time: a second click used to send every
                    // DELETE again and report the 404s as refusals.
                    setBulkDeleting(true);
                    try {
                      const result = await deleteEach(Array.from(selected), removeInvoice);
                      toast(bulkDeleteToast(result, "invoice"));
                      if (result.deleted.length) refreshCounts();
                      // What the server refused stays on screen, still selected.
                      setSelected(new Set(result.refused.map((r) => r.id)));
                    } finally {
                      setBulkDeleting(false);
                    }
                  }
                }} className="premium-btn-ghost text-[13px] text-destructive disabled:opacity-50">
                  <Trash2 className="w-4 h-4" /> Delete
                </button>
              )}
            </>
          )}
          {/* AI Import + the three workflow buttons (Import, Bulk PDF, QR
              Verify) stay inline because the user reaches for them often.
              Only the two Export options collapse under "More ▾" — they're
              the rarely-used "send a snapshot to the CA" actions. New
              Invoice keeps the primary spot. */}
          {canImport && (
            <>
              <Link to="/billing/invoice/ai-import" className="premium-btn-outline text-[13px] border-primary/30 text-primary"><Bot className="w-4 h-4" /> AI Import</Link>
              <Link to="/billing/invoice/import" className="premium-btn-ghost text-[13px]"><Upload className="w-4 h-4" /> Import</Link>
            </>
          )}
          <Link to="/billing/bulk-pdf" className="premium-btn-ghost text-[13px]"><FileText className="w-4 h-4" /> Bulk PDF</Link>
          <Link to="/billing/qr-scanner" className="premium-btn-ghost text-[13px]"><QrCode className="w-4 h-4" /> QR Verify</Link>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="premium-btn-ghost text-[13px]" title="Export the filtered list">
                <MoreHorizontal className="w-4 h-4" /> Export
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel className="text-[11px] uppercase tracking-wider text-muted-foreground">Export ({pluralize(totalCount, "invoice")})</DropdownMenuLabel>
              <label
                className="flex items-center gap-2 px-2 py-1.5 text-[12px] text-muted-foreground cursor-pointer select-none hover:bg-secondary/40 rounded-sm"
                onClick={(e) => e.stopPropagation()}
              >
                <input type="checkbox" checked={includeSplit} onChange={(e) => toggleSplit(e.target.checked)} className="rounded" />
                Cash/bank split in Excel
              </label>
              <DropdownMenuItem onClick={handleExportCSV}>
                <Download className="w-4 h-4 mr-2" /> Export to CSV
              </DropdownMenuItem>
              <DropdownMenuItem onClick={handleExportExcel}>
                <FileSpreadsheet className="w-4 h-4 mr-2" /> Export to Excel
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {/* Practice (board 1): a bill made on this device only, never in the books. */}
          <Link to="/billing/practice" className="premium-btn-outline text-[13px] !font-semibold border-warning/50 text-warning hover:bg-warning/10"><PenLine className="w-4 h-4" /> Practice</Link>
          {canCreate && <Link to="/billing/invoice/add" className="premium-btn-primary text-[13px]"><Plus className="w-4 h-4" /> New Invoice</Link>}
        </div>
      </div>
      {tabs}

      {/* Hygiene-filter banner — when the user arrives via a DataQualityBanner
          drill-down, make it explicit *why* the list looks short, and give a
          one-click escape hatch back to the unfiltered view. */}
      {hygieneFilterLabel && (
        <div className="rounded-2xl p-3.5 bg-warning/5 border border-warning/20 flex items-center gap-3">
          <SlidersHorizontal className="w-4 h-4 text-warning shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-[13px] font-semibold text-foreground">Filtered: {hygieneFilterLabel}</p>
            <p className="text-[11px] text-muted-foreground">Showing flagged invoices across all financial years (data-quality scan is global).</p>
          </div>
          <button onClick={clearFilters} className="text-[12px] font-semibold text-primary hover:underline shrink-0">
            Clear filter
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
        {stats.map((s, i) => (
          <motion.div
            key={s.label}
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.05, duration: 0.4 }}
            className="stat-card rounded-2xl p-4"
            title={s.full}
          >
            <div className="flex items-center justify-between mb-2">
              <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">{s.label}</p>
              <s.icon className={cn("w-3.5 h-3.5", s.color)} />
            </div>
            <p className={cn("text-lg lg:text-xl font-display font-bold tabular-nums", s.color)}>{s.value}</p>
            <p className="text-[10px] text-muted-foreground mt-0.5 truncate">{s.sub}</p>
          </motion.div>
        ))}
      </div>

      {/* Month Pill Filters. Under All FY, why they're greyed, after the scroller: inside it, a tablet in portrait
          showed none of it (review of B-15, m5). The strip shrinks and scrolls; the words stay whole beside it. */}
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-hide min-w-0">
          <button onClick={() => setMonthFilter("all")}
            className={cn("px-3.5 py-1.5 rounded-full text-[12px] font-semibold transition-all whitespace-nowrap border",
              monthFilter === "all" ? "bg-primary text-primary-foreground border-primary shadow-sm" : "bg-secondary/30 text-muted-foreground border-border/40 hover:bg-secondary/50 hover:text-foreground"
            )}>All Months</button>
          {["Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec","Jan","Feb","Mar"].map((m, i) => {
            const monthNum = String(i < 9 ? i + 4 : i - 8);
            // Server monthly aggregate, not the loaded page — the first 50 rows
            // are usually one month, which lit exactly one pill and no others.
            const hasInvoices = periodMonthly.some((r: { month: number | string; outward_total?: number | string; inward_total?: number | string }) =>
              Number(r.month) === Number(monthNum) &&
              ((Number(r.outward_total) || 0) > 0 || (Number(r.inward_total) || 0) > 0));
            return (
              <button key={m} disabled={noYear} onClick={() => setMonthFilter(monthFilter === monthNum ? "all" : monthNum)}
                className={cn("px-3.5 py-1.5 rounded-full text-[12px] font-semibold transition-all whitespace-nowrap border relative",
                  monthFilter === monthNum ? "bg-primary text-primary-foreground border-primary shadow-sm" : "bg-secondary/30 text-muted-foreground border-border/40 hover:bg-secondary/50 hover:text-foreground",
                  // Board 4's shade: at 40% the labels were about 1.5:1, dimmer than it draws (review of B-15, S5).
                  "disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:bg-secondary/30 disabled:hover:text-muted-foreground"
                )}>
                {m}
                {hasInvoices && !noYear && monthFilter !== monthNum && <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-primary" />}
              </button>
            );
          })}
        </div>
        {noYear && <span className="text-[12px] text-muted-foreground whitespace-nowrap shrink-0 pb-1">Pick a year first</span>}
      </div>

      {hasSlabDrill && (
        <div className="flex items-center gap-2 text-[12px]">
          {drillChip}
          {gstDrill && <span className="text-muted-foreground">Every invoice behind that GST-page figure — nothing more, nothing less.</span>}
        </div>
      )}

      <div className="elevated-card rounded-2xl p-4 space-y-2.5">
        {/* Wraps from about 1,280 px down: in one row Type, Clear and the switch were past the edge of a tablet, and
            the page scrolled sideways (B-25, D-22). The switch keeps to the right of its line. */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[160px]">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input type="text" value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Search invoices..." className="premium-input pl-10 w-full" />
          </div>
          <select value={fyFilter} onChange={(e) => pickFy(e.target.value)} className="premium-select">
            <option value="all">All FY</option>
            {financialYears.map((f) => <option key={f} value={f}>FY {f}</option>)}
          </select>
          <select value={bizFilter} onChange={(e) => setBizFilter(e.target.value)} className="premium-select">
            <option value="all">All Businesses</option>
            {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <select value={custFilter} onChange={(e) => setCustFilter(e.target.value)} className="premium-select">
            <option value="all">All Customers</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="premium-select">
            <option value="all">All Types</option>
            <option value="OUTWARD">Outward (Sales)</option>
            <option value="INWARD">Inward (Purchases)</option>
          </select>
          {/* As the phone's filter sheet has it, the same choices and state (B-37). */}
          <select value={paymentFilter} onChange={(e) => setPaymentFilter(e.target.value)} aria-label="Payment" className="premium-select">
            <option value="all">Any payment</option>
            <option value="cash">Cash</option>
            <option value="bank">Bank</option>
            <option value="credit">Credit</option>
            <option value="mixed">Mixed</option>
            <option value="none">Not recorded</option>
          </select>
          <button onClick={clearFilters} className="text-[12px] text-destructive hover:underline font-medium shrink-0">Clear</button>
          <div className="flex items-center gap-1.5 bg-secondary/30 rounded-xl p-1 shrink-0 ml-auto">
            <button onClick={() => setView("table")} className={cn("p-2 rounded-lg transition-all", view === "table" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}><LayoutList className="w-4 h-4" /></button>
            <button onClick={() => setView("grid")} className={cn("p-2 rounded-lg transition-all", view === "grid" ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}><LayoutGrid className="w-4 h-4" /></button>
          </div>
        </div>
      </div>

      {view === "table" && (
        <div className="elevated-card rounded-2xl overflow-x-auto">
          <table className="table-premium">
            <thead><tr>
              <th className="w-10"><button onClick={toggleAll} role="checkbox" aria-checked={selected.size === filtered.length && filtered.length > 0 ? true : selected.size > 0 ? "mixed" : false} aria-label="Select every invoice shown" className="relative after:absolute after:-inset-[14px] text-muted-foreground hover:text-foreground">{selected.size === filtered.length && filtered.length > 0 ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}</button></th>
              <th><button onClick={() => { setSortBy("invoiceNumber"); setSortDir(d => sortBy === "invoiceNumber" ? (d === "asc" ? "desc" : "asc") : "asc"); }} className="flex items-center gap-1 hover:text-foreground uppercase tracking-wider">Invoice # {sortBy === "invoiceNumber" && <ArrowUpDown className="w-3 h-3 text-primary" />}</button></th>
              <th><button onClick={() => { setSortBy("date"); setSortDir(d => sortBy === "date" ? (d === "asc" ? "desc" : "asc") : "desc"); }} className="flex items-center gap-1 hover:text-foreground uppercase tracking-wider">Date {sortBy === "date" && <ArrowUpDown className="w-3 h-3 text-primary" />}</button></th>
              <th>Customer</th><th>Business</th>
              <th className="text-right"><button onClick={() => { setSortBy("total"); setSortDir(d => sortBy === "total" ? (d === "asc" ? "desc" : "asc") : "desc"); }} className="flex items-center gap-1 hover:text-foreground uppercase tracking-wider ml-auto">Amount {sortBy === "total" && <ArrowUpDown className="w-3 h-3 text-primary" />}</button></th>
              <th className="text-right">Tax</th><th className="text-right" title="Effective tax rate: tax ÷ subtotal. A figure between GST slabs usually means more than one rate on the bill; open it to check.">Rate</th><th>Type</th><th>Actions</th>
            </tr></thead>
            <tbody>
              {filtered.map((inv, i) => {
                // When the rows on screen are in date order, prepend a slim
                // header row whenever the date changes. Skip otherwise — the
                // headers don't make sense if rows aren't date-ordered.
                const prev = i > 0 ? filtered[i - 1] : null;
                const showDayHeader = rowsByDate && (!prev || prev.invoice_date !== inv.invoice_date);
                const dayInfo = showDayHeader ? dayHeaderInfo.get(inv.invoice_date) : null;
                return (
                  <React.Fragment key={inv.id}>
                    {showDayHeader && dayInfo && (
                      <tr className="bg-secondary/20 border-t border-border/40">
                        <td colSpan={10} className="!py-2 !px-4">
                          <div className="flex items-center justify-between text-[11px]">
                            <div className="flex items-center gap-2 text-muted-foreground">
                              <Calendar className="w-3.5 h-3.5 opacity-70" />
                              <span className="font-semibold text-foreground/80">{dayInfo.dateLabel}</span>
                              <span className="text-muted-foreground/70">·</span>
                              <span>{pluralize(dayInfo.count, "invoice")}</span>
                            </div>
                            <span className="font-semibold tabular-nums text-foreground/80">{formatCompactCurrency(dayInfo.total)}</span>
                          </div>
                        </td>
                      </tr>
                    )}
                    {(() => {
                      // Effective tax rate: tax ÷ subtotal × 100, snapped to the
                      // nearest of the app's GST slabs when within 0.3%, so 2.997
                      // shows as "3%". A list of its own lacked 40% ("40.0%") and
                      // took the first slab within 0.3%, so 0.25% read "0%" (review
                      // of B-37, m6). A figure between slabs is usually a bill of
                      // more than one rate, 3% gold with 5% making ("3.4%"), but
                      // the list has no lines to tell it from a wrong rate: plain
                      // grey, and a tooltip that says no more than that (B-37).
                      const sub = Number(inv.subtotal) || 0;
                      const tax = Number(inv.totalTax) || 0;
                      const ratePct = sub > 0 ? (tax / sub) * 100 : 0;
                      const nearest = [...GST_SLABS].sort((a, b) => Math.abs(ratePct - a) - Math.abs(ratePct - b))[0];
                      const nearestSlab = Math.abs(ratePct - nearest) < 0.3 ? nearest : undefined;
                      const rateLabel = nearestSlab !== undefined ? `${nearestSlab}%` : `${ratePct.toFixed(1)}%`;
                      const mixedRates = nearestSlab === undefined && ratePct > 0;
                      return (
                        <motion.tr initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i * 0.025, 0.5), duration: 0.2 }} className={selected.has(inv.id) ? "!bg-primary/5" : ""}>
                          <td><button onClick={() => toggle(inv.id)} role="checkbox" aria-checked={selected.has(inv.id)} aria-label={`Select invoice ${inv.invoiceNumber}, ${inv.businessName}`} className="relative after:absolute after:-inset-[14px] text-muted-foreground hover:text-primary">{selected.has(inv.id) ? <CheckSquare className="w-4 h-4 text-primary" /> : <Square className="w-4 h-4" />}</button></td>
                          <td><Link to={`/billing/invoice/${inv.id}`} className="text-primary hover:underline font-semibold">{inv.invoiceNumber}</Link></td>
                          <td className="text-muted-foreground whitespace-nowrap">{rowsByDate ? <span className="text-muted-foreground/40" title={formatDate(inv.invoice_date)}>·</span> : formatDate(inv.invoice_date)}</td>
                          <td className="text-foreground font-medium">{inv.customerName}</td>
                          <td className="text-muted-foreground text-[12px]">{inv.businessName}</td>
                          <td className="font-bold text-foreground tabular-nums text-right whitespace-nowrap">{formatCurrency(inv.total)}</td>
                          <td className="text-muted-foreground text-[12px] tabular-nums text-right whitespace-nowrap">{formatCurrency(inv.totalTax)}</td>
                          <td className="text-[12px] tabular-nums text-right text-muted-foreground" title={mixedRates ? "Between GST slabs: usually more than one rate on this bill; open it to check" : "Tax ÷ subtotal"}>
                            {ratePct > 0 ? rateLabel : "—"}
                          </td>
                          <td><span className={cn("premium-badge", inv.type === "OUTWARD" ? "bg-success/12 text-success" : "bg-warning/12 text-warning")}>{inv.type}</span>{inv.paymentMode && <div className="text-[10px] text-muted-foreground capitalize mt-0.5">{inv.paymentMode}</div>}</td>
                      <td>
                        <div className="flex items-center gap-0.5">
                          <Link to={`/billing/invoice/${inv.id}`} aria-label="View invoice" className="p-2 rounded-lg hover:bg-secondary/50 text-muted-foreground hover:text-foreground transition-colors"><Eye className="w-4 h-4" /></Link>
                          {canEdit && <Link to={`/billing/invoice/edit/${inv.id}`} aria-label="Edit invoice" className="p-2 rounded-lg hover:bg-secondary/50 text-muted-foreground hover:text-primary transition-colors"><Pencil className="w-4 h-4" /></Link>}
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <button aria-label="More actions" className="p-2 rounded-lg hover:bg-secondary/50 text-muted-foreground hover:text-foreground transition-colors"><MoreHorizontal className="w-4 h-4" /></button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-44">
                              <DropdownMenuItem onClick={() => navigate(`/billing/invoice/${inv.id}/print`)}><Printer className="w-4 h-4 mr-2" /> Print</DropdownMenuItem>
                              <DropdownMenuItem onClick={() => navigate(`/billing/invoice/${inv.id}/print?share=1`)}><Share2 className="w-4 h-4 mr-2" /> Share PDF</DropdownMenuItem>
                              {canCreate && <DropdownMenuItem onClick={() => navigate("/billing/invoice/add", { state: { duplicateFrom: inv } })}><Copy className="w-4 h-4 mr-2" /> Duplicate</DropdownMenuItem>}
                              {canDelete && <DropdownMenuItem onClick={() => setDeleteTarget({ id: inv.id, name: invoiceDeleteName(inv) })} className="text-destructive focus:text-destructive"><Trash2 className="w-4 h-4 mr-2" /> Delete</DropdownMenuItem>}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </td>
                    </motion.tr>
                      );
                    })()}
                  </React.Fragment>
                );
              })}
              {filtered.length === 0 && !rowsComing && (
                <tr><td colSpan={10} className="text-center text-muted-foreground py-16">
                  <Receipt className="w-8 h-8 mx-auto mb-2 opacity-30" />
                  {loadError ? <DataError message={loadError} onRetry={retryLoad} /> : <p className="text-[13px] font-medium text-foreground/70">No invoices found</p>}
                  {(search || bizFilter !== "all" || custFilter !== "all" || typeFilter !== "all" || paymentFilter !== "all" || monthFilter !== "all" || hasHygieneFilter) ? (
                    <button onClick={clearFilters} className="text-[12px] text-primary hover:underline mt-2 font-medium">Clear filters</button>
                  ) : canCreate && (
                    <Link to="/billing/invoice/add" className="inline-flex items-center gap-1.5 text-[12px] text-primary hover:underline mt-2 font-medium">
                      <Plus className="w-3 h-3" /> Create your first invoice
                    </Link>
                  )}
                </td></tr>
              )}
              {rowsComing && <tr><td colSpan={10} className="text-center text-muted-foreground py-16"><Loader2 className="w-8 h-8 mx-auto mb-2 animate-spin text-primary" />Loading invoices...</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {view === "grid" && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          <>
            {filtered.map((inv, i) => (
              <motion.div key={inv.id} initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: i * 0.03 }}
                className={cn("elevated-card rounded-2xl p-5 hover:border-primary/30 transition-all group cursor-pointer", selected.has(inv.id) && "border-primary/40 bg-primary/3")}>
                <div className="flex items-start justify-between mb-3">
                  <div>
                    <Link to={`/billing/invoice/${inv.id}`} className="text-[14px] font-display font-bold text-primary hover:underline">{inv.invoiceNumber}</Link>
                    <p className="text-[11px] text-muted-foreground mt-0.5">{formatDate(inv.invoice_date)}</p>
                  </div>
                  <div className="flex items-center gap-1">
                    <span className={cn("premium-badge text-[10px]", inv.type === "OUTWARD" ? "bg-success/12 text-success" : "bg-warning/12 text-warning")}>{inv.type}</span>
                    {/* 44×44 to tap, drawn 22 px as before: 3 px toward the badge (4 px away), 19 into the card's 20 px
                        padding (review 2, Minor 3; D-25). */}
                    <button onClick={() => toggle(inv.id)} role="checkbox" aria-checked={selected.has(inv.id)} aria-label={`Select invoice ${inv.invoiceNumber}, ${inv.businessName}`}
                      className="relative after:absolute after:-inset-y-[11px] after:-left-[3px] after:-right-[19px] p-1 text-muted-foreground hover:text-primary">
                      {selected.has(inv.id) ? <CheckSquare className="w-3.5 h-3.5 text-primary" /> : <Square className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
                <div className="space-y-2 text-[13px]">
                  <div className="flex justify-between"><span className="text-muted-foreground">Customer</span><span className="text-foreground font-medium">{inv.customerName}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">Business</span><span className="text-foreground text-[12px]">{inv.businessName}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">Items</span><span className="text-foreground">{inv.lineItemCount}</span></div>
                  <div className="border-t border-border/30 pt-2 flex justify-between">
                    <span className="text-muted-foreground">Total</span>
                    <span className="text-primary font-display font-bold text-[15px]">{formatCurrency(inv.total)}</span>
                  </div>
                </div>
                {/* Always visible: the opacity-0/group-hover reveal made these
                    unreachable on a phone, 26px targets sat well under the 44px
                    minimum, and Delete had no accessible name (E5). */}
                <div className="flex items-center mt-2 pt-1 border-t border-border/20">
                  <IconButton to={`/billing/invoice/${inv.id}`} label="View invoice"><Eye className="w-4 h-4" /></IconButton>
                  {canEdit && <IconButton to={`/billing/invoice/edit/${inv.id}`} label="Edit invoice" className="hover:text-primary"><Pencil className="w-4 h-4" /></IconButton>}
                  <IconButton to={`/billing/invoice/${inv.id}/print`} label="Print invoice" className="hover:text-success"><Printer className="w-4 h-4" /></IconButton>
                  {canCreate && <IconButton onClick={() => navigate("/billing/invoice/add", { state: { duplicateFrom: inv } })} label="Duplicate invoice"><Copy className="w-4 h-4" /></IconButton>}
                  {canDelete && <IconButton onClick={() => setDeleteTarget({ id: inv.id, name: invoiceDeleteName(inv) })} label="Delete invoice" className="hover:bg-destructive/10 hover:text-destructive ml-auto"><Trash2 className="w-4 h-4" /></IconButton>}
                </div>
              </motion.div>
            ))}
          </>
          {filtered.length === 0 && !rowsComing && (
            <div className="col-span-full elevated-card rounded-2xl p-16 text-center text-muted-foreground">
              {/* A list that didn't load says so, with Try again, as the table does: the grid said "No invoices found"
                  (review of B-37, F1). */}
              <Receipt className="w-8 h-8 mx-auto mb-2 opacity-30" />
              {loadError ? <DataError message={loadError} onRetry={retryLoad} /> : "No invoices found"}
            </div>
          )}
          {rowsComing && (
            <div className="col-span-full elevated-card rounded-2xl p-16 text-center text-muted-foreground">
              <Loader2 className="w-8 h-8 mx-auto mb-2 animate-spin text-primary" />Loading invoices...
            </div>
          )}
        </div>
      )}

      {/* Load More - Desktop */}
      {hasMore && (
        <div className="flex justify-center">
          <button onClick={loadMore} disabled={isLoadingMore || isLoading}
            className="px-8 py-3 rounded-xl border border-border/50 text-[13px] font-semibold text-muted-foreground hover:text-foreground hover:bg-secondary/30 transition-all flex items-center gap-2">
            {isLoadingMore ? <><Loader2 className="w-4 h-4 animate-spin" /> Loading...</> : <>Load More ({filtered.length} of {totalCount})</>}
          </button>
        </div>
      )}

      <DeleteConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        itemName={deleteTarget?.name || ""}
        itemType="Invoice"
        onConfirm={() => { const t = deleteTarget!; setDeleteTarget(null); void deleteWithFeedback(() => removeInvoice(t.id), toast, { label: "Invoice", name: t.name }).then((ok) => ok && refreshCounts()); }}
      />
    </div>
  );
}
