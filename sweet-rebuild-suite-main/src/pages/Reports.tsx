import { logger } from "@/utils/logger";
import { useState, useMemo, useEffect } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { formatCurrency, formatCompactCurrency, formatChartK } from "@/utils/mockData";
import { useBusinesses, useCustomers, useDashboardStats, mapDjangoInvoice, fetchAllPages } from "@/hooks/useDataStore";
import { everyCustomer } from "@/utils/everyCustomer";
import type { InvoiceFilters } from "@/hooks/useDataStore";
import Breadcrumbs from "@/components/Breadcrumbs";
import { FileSpreadsheet, ExternalLink, TrendingUp, Receipt, ArrowRight, ArrowUpRight, ArrowDownLeft, BarChart3, PieChart, FileText, Database, FileDown, Loader2, Package, Clock, Users } from "lucide-react";
import { downloadReportExcel } from "@/utils/generateReportExcel";
import { creditNotesForExport } from "@/utils/creditNotesForExport";
import ReportPreviewModal from "@/components/ReportPreviewModal";
import type { Invoice } from "@/hooks/useDataStore";
import DateRangePicker from "@/components/DateRangePicker";
import { format } from "date-fns";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, PieChart as RPieChart, Pie, Cell } from "recharts";
import { cn } from "@/utils/utils";
import { formatMoney } from "@/utils/money";
import { useIsMobile } from "@/hooks/use-mobile";
import { motion } from "framer-motion";
import { stagger, fadeUp } from "@/utils/animations";
import api from "@/utils/api";
import { toCSV, downloadCSV } from "@/utils/csv";
import { exportFileName, exportKind } from "@/utils/pdfFileName";
import { narrowPeriod } from "@/utils/periodName";
import { useToast } from "@/hooks/use-toast";

interface OutletCtx { selectedFY: string }
const MONTHS = ["Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec","Jan","Feb","Mar"];

export default function Reports() {
  const { selectedFY } = useOutletContext<OutletCtx>();
  const { toast } = useToast();
  const isMobile = useIsMobile();
  const fyStartYear = parseInt(selectedFY.split("-")[0]);
  const [startDate, setStartDate] = useState(new Date(fyStartYear, 3, 1));
  const [endDate, setEndDate] = useState(new Date(fyStartYear + 1, 2, 31));
  // The year picked at the top: the heading followed it while the dates, the
  // figures and the Excel stayed on the year the page opened with (C-07).
  useEffect(() => {
    setStartDate(new Date(fyStartYear, 3, 1));
    setEndDate(new Date(fyStartYear + 1, 2, 31));
  }, [fyStartYear]);
  const [bizFilter, setBizFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const { items: businesses } = useBusinesses();
  const { items: customers, hasMore: moreCustomers } = useCustomers();
  // Each download names the firm, the period and what it holds (C-17), sales or purchases only included: the two
  // had one name (review of G6). The Excel's Summary names the same firm and period (C-39).
  const firmName = bizFilter === "all" ? null : businesses.find((b) => String(b.id) === bizFilter)?.name;
  const fileName = (kind: string, ext: string) => exportFileName(
    firmName, format(startDate, "yyyy-MM-dd"), format(endDate, "yyyy-MM-dd"), exportKind(kind, typeFilter), ext);

  // ─── Server-side stats for accurate totals ───
  const statsFilters: InvoiceFilters = useMemo(() => ({
    startDate: format(startDate, "yyyy-MM-dd"),
    endDate: format(endDate, "yyyy-MM-dd"),
    businessId: bizFilter,
    typeFilter,
    fyFilter: selectedFY,
  }), [startDate, endDate, bizFilter, typeFilter, selectedFY]);

  const { data: statsData, isLoading: statsLoading } = useDashboardStats(statsFilters);

  // Net tax is per GSTIN (C-05): one firm's credit can't pay another firm's
  // tax, so "All" has none. For one firm it is the GST page's own figure,
  // each month paid from the credit on hand, earlier months' included (C-01).
  // `status` says why there is no figure: All firms, still loading, or failed (review of C-05).
  // `output` is the GST page's Output Tax, net of the period's credit notes and never below 0 (R1-F11, R1-F10).
  const noCredit = { status: "all" as "all" | "loading" | "failed" | "done", brought: null as { total: number } | null, netTax: null as number | null,
    carried: 0, output: null as number | null, notes: 0 };
  const [credit, setCredit] = useState(noCredit);
  useEffect(() => {
    setCredit(noCredit);
    if (bizFilter === "all" || !localStorage.getItem("gst_access_token")) return;
    setCredit({ ...noCredit, status: "loading" });
    let alive = true;
    const params = new URLSearchParams();
    params.set("start_date", format(startDate, "yyyy-MM-dd"));
    params.set("end_date", format(endDate, "yyyy-MM-dd"));
    params.set("business_id", bizFilter);
    api.get<any>(`invoices/gst_summary/?${params.toString()}`)
      .then((r) => {
        if (!alive) return;
        setCredit({
          status: "done",
          brought: r.data?.credit_brought_forward ?? null,
          netTax: r.data?.effective?.effective_net_tax ?? null,
          carried: Number(r.data?.effective?.effective_carry_forward?.total || 0),
          output: r.data?.gstr3b?.output_tax
            ? (["cgst", "sgst", "igst"] as const).reduce((t, h) => t + Math.max(0, Number(r.data.gstr3b.output_tax[h]) || 0), 0) : null,
          notes: Number(r.data?.gstr3b?.credit_notes?.total || 0),
        });
      })
      .catch(() => { if (alive) setCredit({ ...noCredit, status: "failed" }); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startDate, endDate, bizFilter]);

  const totals = statsData?.totals || { outward: 0, inward: 0, net: 0, tax: 0, inward_tax: 0, count: 0 };
  const totalSales = totals.outward;
  const totalPurchases = totals.inward;
  // Net of credit notes where the GST page's figures are had (one firm); else the bills' tax, and said so (R1-F11):
  // beside the Net Tax, which is after notes, it read as the same thing. A purchases-only view has no output tax to net.
  const netOutput = typeFilter !== "INWARD" && credit.status === "done" && credit.output !== null;
  const totalTaxCollected = netOutput ? credit.output! : totals.tax;
  const outputSub = netOutput ? (credit.notes > 0 ? `Net of credit notes, ${formatMoney(credit.notes)}` : "CGST + SGST + IGST")
    : typeFilter === "INWARD" ? "CGST + SGST + IGST" : "Bills, before credit notes";
  const totalITC = totals.inward_tax || 0;
  const totalCount = totals.count;
  // What a credit card says when it has no figure.
  const noFigure = { all: "Pick one firm: it's per GSTIN", loading: "Loading…", failed: "Couldn't load: try again",
    done: "Worked out per return month: pick whole months" }[credit.status];

  // Monthly data from server stats
  // Round to 3 decimal places to avoid floating-point noise (e.g. 6107.1684000000005)
  // showing in chart tooltips.
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  const monthlyData = useMemo(() => {
    const fyStart = parseInt(selectedFY.split("-")[0]);
    return MONTHS.map((m, idx) => {
      const year = idx < 9 ? fyStart : fyStart + 1;
      const monthNum = idx < 9 ? idx + 4 : idx - 8;
      const match = (statsData?.monthly || []).find((d: any) => d.month === monthNum && d.year === year);
      return {
        month: m,
        sales: match ? r3((Number(match.outward_total) || 0) / 1000) : 0,
        purchases: match ? r3((Number(match.inward_total) || 0) / 1000) : 0,
      };
    });
  }, [selectedFY, statsData?.monthly]);

  // Tax distribution from server stats
  const pieData = useMemo(() => {
    if (!statsData?.tax_distribution) return [];
    const dist = statsData.tax_distribution as any;
    return [
      { name: "CGST", value: Number(dist.cgst) || 0 },
      { name: "SGST", value: Number(dist.sgst) || 0 },
      { name: "IGST", value: Number(dist.igst) || 0 },
    ].filter((d) => d.value > 0);
  }, [statsData?.tax_distribution]);
  const PIE_COLORS = ["hsl(var(--chart-1))", "hsl(var(--chart-2))", "hsl(var(--chart-3))"];

  // Top customers from server stats. Compute % of period sales so a single
  // glance answers "is one customer ~30% of revenue?" — a real risk signal
  // for the business owner.
  const topCustomers = useMemo(() => {
    const list = (statsData?.top_customers || []).slice(0, 5).map((c: any) => ({
      name: c.name,
      total: Number(c.total),
      count: (c as any).count || 0,
    }));
    const denom = totalSales || list.reduce((s, c) => s + c.total, 0) || 1;
    return list.map((c) => ({ ...c, pct: (c.total / denom) * 100 }));
  }, [statsData?.top_customers, totalSales]);

  // Top products (sales by line-item product_name). Same % treatment.
  const topProducts = useMemo(() => {
    const list = (statsData?.top_products || []).slice(0, 5).map((p: any) => ({
      name: p.name,
      total: Number(p.total),
      qty: Number(p.qty || 0),
      hsn: p.hsn || "",
      // Lines in grams and in pieces add up to no one unit: "units" (review of C-36, M-2).
      unit: Number(p.unit_variants) > 1 ? "" : p.unit || "",
    }));
    const denom = list.reduce((s, p) => s + p.total, 0) || 1;
    return list.map((p) => ({ ...p, pct: (p.total / denom) * 100 }));
  }, [statsData?.top_products]);

  // Outward/inward counts from monthly data
  const outwardCount = useMemo(() => {
    return (statsData?.monthly || []).reduce((s: number, d: any) => s + (Number(d.outward_count) || 0), 0);
  }, [statsData?.monthly]);
  const inwardCount = useMemo(() => {
    return (statsData?.monthly || []).reduce((s: number, d: any) => s + (Number(d.inward_count) || 0), 0);
  }, [statsData?.monthly]);

  const handleExportCSV = async () => {
    try {
      const params = new URLSearchParams();
      params.set("page_size", "200");
      params.set("start_date", format(startDate, "yyyy-MM-dd"));
      params.set("end_date", format(endDate, "yyyy-MM-dd"));
      if (bizFilter !== "all") params.set("business_id", bizFilter);
      if (typeFilter !== "all") params.set("type_of_invoice", typeFilter.toLowerCase());

      // Every page, not the first 1000 rows (A16).
      const results = await fetchAllPages<any>(`invoices/?${params.toString()}`);
      const invoices = results.map(mapDjangoInvoice);

      // A total is its subtotal, tax and round-off (B-42): without the round-off no row added up (review of G8, M3).
      const headers = ["Invoice #", "Date", "Customer", "Business", "Type", "Subtotal", "Tax", "Round off", "Total"];
      const rows = invoices.map((i) => [i.invoiceNumber, i.invoice_date, i.customerName, i.businessName, i.type, i.subtotal, i.totalTax, i.roundedOff || 0, i.total]);
      // A raw join(",") shifts every money column one cell right the moment a
      // party name contains a comma ("RAMLAL & SONS, JAIPUR"). InvoiceList
      // already exports through these helpers.
      const csv = toCSV([headers, ...rows]);
      downloadCSV(csv, fileName("report", "csv"));
    } catch (e) {
      logger.error("CSV export failed", e);
    }
  };

  const [exporting, setExporting] = useState(false);
  const [previewInvoices, setPreviewInvoices] = useState<Invoice[] | null>(null);
  const [showPreview, setShowPreview] = useState(false);

  const handlePreviewExcel = async () => {
    setExporting(true);
    try {
      const params = new URLSearchParams();
      params.set("include_items", "true");
      params.set("page_size", "200");
      params.set("start_date", format(startDate, "yyyy-MM-dd"));
      params.set("end_date", format(endDate, "yyyy-MM-dd"));
      if (bizFilter !== "all") params.set("business_id", bizFilter);
      if (typeFilter !== "all") params.set("type_of_invoice", typeFilter.toLowerCase());

      const results = await fetchAllPages<any>(`invoices/?${params.toString()}`);
      const fullInvoices = results.map(mapDjangoInvoice);

      setPreviewInvoices(fullInvoices);
      setShowPreview(true);
    } catch (e) {
      logger.error("Export failed", e);
    } finally {
      setExporting(false);
    }
  };

  const [includeSplit, setIncludeSplit] = useState<boolean>(() => {
    try { return localStorage.getItem("gst_export_split_pref") === "1"; } catch { return false; }
  });
  const toggleSplit = (v: boolean) => {
    setIncludeSplit(v);
    try { localStorage.setItem("gst_export_split_pref", v ? "1" : "0"); } catch { /* private mode */ }
  };

  const [preparingExcel, setPreparingExcel] = useState(false);
  const handleConfirmDownload = async () => {
    if (!previewInvoices || preparingExcel) return;
    const filename = fileName("GST-report", "xlsx");
    setPreparingExcel(true);
    try {
      const from = format(startDate, "yyyy-MM-dd");
      const to = format(endDate, "yyyy-MM-dd");
      // The period's credit notes, for the same firm and dates (C-30): their own sheet, and off the sales in the summaries.
      const [all, creditNotes] = await Promise.all([
        everyCustomer(customers, !!moreCustomers),
        creditNotesForExport({ businessId: bizFilter, startDate: from, endDate: to, typeFilter }),
      ]);
      const period = narrowPeriod({ startDate: from, endDate: to }) ?? undefined;
      downloadReportExcel({ invoices: previewInvoices, businesses, customers: all, firm: firmName, period, creditNotes }, filename, { includePayment: includeSplit });
    } catch (e) {
      // It made no file and no message (C-10).
      logger.error("Excel export failed", e);
      toast({ title: "Couldn't make the Excel", description: e instanceof Error ? e.message : "Try again.", variant: "destructive" });
      return;
    } finally {
      setPreparingExcel(false);
    }
    setShowPreview(false);
    // Log to audit: the file, which names the firm and the period, not the year picked (C-17).
    api.post("audit-logs/log/", {
      action: "exported",
      entity: "invoice",
      entity_id: 0,
      entity_name: filename,
      details: `Exported ${previewInvoices.length} invoices as ${filename}`,
    }).catch(() => {});
  };

  // The Sales and Purchase tiles open their own bills of the period, the firm's when one is picked (C-36), through the
  // bill list's drill-down address (InvoiceList reads type, start_date, end_date and business_id).
  const billsOf = (type: "outward" | "inward") => `/billing/invoice/list?${new URLSearchParams({
    type, start_date: format(startDate, "yyyy-MM-dd"), end_date: format(endDate, "yyyy-MM-dd"),
    ...(bizFilter === "all" ? {} : { business_id: bizFilter }),
  })}`;
  const quickLinks = [
    { label: "GST Summary", href: "/billing/gst-summary", desc: "GSTR-1 & 3B rate-wise breakdown", icon: PieChart, color: "text-chart-1", bg: "bg-chart-1/10" },
    { label: "Sales Invoices", href: billsOf("outward"), desc: `${outwardCount} outward invoices this period`, icon: ArrowUpRight, color: "text-success", bg: "bg-success/10" },
    { label: "Purchase Invoices", href: billsOf("inward"), desc: `${inwardCount} inward invoices this period`, icon: ArrowDownLeft, color: "text-warning", bg: "bg-warning/10" },
    { label: "Bulk PDF", href: "/billing/bulk-pdf", desc: "Download all PDFs as ZIP", icon: FileText, color: "text-chart-2", bg: "bg-chart-2/10" },
    { label: "Backup", href: "/billing/backup", desc: "Export full database", icon: Database, color: "text-chart-3", bg: "bg-chart-3/10" },
  ];

  return (
    <div className={cn("space-y-5", isMobile ? "p-4 pb-24" : "p-8 space-y-6")}>
      <Breadcrumbs items={[{ label: "Reports" }]} />

      {/* Header Card */}
      <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4 }}
        className="elevated-card rounded-2xl p-5">
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-3">
            <div className={cn("rounded-2xl bg-gradient-to-br from-chart-3/20 to-chart-3/5 border border-chart-3/20 flex items-center justify-center", isMobile ? "w-10 h-10" : "w-12 h-12")}>
              <BarChart3 className="w-5 h-5 text-chart-3" />
            </div>
            <div className="flex-1 min-w-0">
              <h1 className={cn("font-display font-bold text-foreground tracking-tight", isMobile ? "text-lg" : "text-2xl")}>Reports</h1>
              <p className="text-xs text-muted-foreground">FY {selectedFY} · {totalCount} invoices</p>
            </div>
          </div>
          {/* Export row — desktop renders inline; mobile gets a compact
              icon-label grid so users actually have access to Excel/CSV
              exports (they were previously desktop-only — real gap). */}
          {!isMobile ? (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.2 }}
              className="flex items-center gap-2.5">
              <button onClick={handlePreviewExcel} disabled={exporting} className="premium-btn-outline text-[13px] border-success/30 text-success">{exporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />} {exporting ? "Loading..." : "Excel Report"}</button>
              <button onClick={handleExportCSV} className="premium-btn-outline text-[13px]"><FileSpreadsheet className="w-4 h-4" /> CSV</button>
              {/* It opens the GSTR-1 tab, it doesn't download (C-36). */}
              <Link to="/billing/gst-summary?tab=gstr1" className="premium-btn-outline text-[13px] border-success/30 text-success"><ArrowRight className="w-4 h-4" /> Open GSTR-1</Link>
            </motion.div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <button onClick={handlePreviewExcel} disabled={exporting} className="premium-btn-outline text-[12px] border-success/30 text-success justify-center">
                {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileDown className="w-3.5 h-3.5" />}
                {exporting ? "Loading…" : "Excel"}
              </button>
              <button onClick={handleExportCSV} className="premium-btn-outline text-[12px] justify-center">
                <FileSpreadsheet className="w-3.5 h-3.5" /> CSV
              </button>
            </div>
          )}
        </div>
        <div className="border-t border-border/40 mt-4 pt-4 space-y-3">
          <DateRangePicker
            startDate={startDate}
            endDate={endDate}
            onStartChange={setStartDate}
            onEndChange={setEndDate}
            fyStart={fyStartYear}
          />
          {/* Business + Type filters — both render on mobile too. The Type
              filter was previously desktop-only, which hid the Sales /
              Purchases drill-down from phone users entirely. */}
          <div className={cn("grid gap-3", isMobile ? "grid-cols-2" : "grid-cols-1 md:grid-cols-2 xl:grid-cols-4")}>
            <div className={cn("space-y-1", isMobile ? "col-span-2" : "xl:col-span-2")}><label className="text-[10px] font-medium text-muted-foreground uppercase">Business</label><select value={bizFilter} onChange={(e) => setBizFilter(e.target.value)} className="premium-select !w-full text-[12px]"><option value="all">All</option>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
            <div className={cn("space-y-1", isMobile ? "col-span-2" : "xl:col-span-2")}><label className="text-[10px] font-medium text-muted-foreground uppercase">Type</label><select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="premium-select !w-full text-[12px]"><option value="all">All</option><option value="OUTWARD">Sales</option><option value="INWARD">Purchases</option></select></div>
          </div>
        </div>
      </motion.div>

      {/* Stats */}
      {statsLoading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="w-6 h-6 animate-spin text-primary" />
          <span className="ml-2 text-sm text-muted-foreground">Loading report data...</span>
        </div>
      ) : (
        <>
          {/* Stat row — compact currency (₹2.86L) keeps the 6-card layout
              readable on 1280px screens. Naming matches the GST page:
              "Output Tax", "Period ITC" and "Credit brought forward". Net Tax
              is the GST page's own figure for one firm, each month paid from
              the credit on hand (C-01, C-05); across firms there is none. */}
          <motion.div variants={stagger} initial="hidden" animate="visible"
            className={cn("grid gap-3", isMobile ? "grid-cols-2" : "grid-cols-2 lg:grid-cols-6")}>
            {[
              { key: "sales", label: "Sales", raw: totalSales, icon: ArrowUpRight, color: "text-chart-1", sub: outwardCount > 0 ? `${outwardCount} invoice${outwardCount === 1 ? "" : "s"}` : "—" },
              { key: "purchases", label: "Purchases", raw: totalPurchases, icon: ArrowDownLeft, color: "text-chart-2", sub: inwardCount > 0 ? `${inwardCount} invoice${inwardCount === 1 ? "" : "s"}` : "—" },
              { key: "output", label: "Output Tax", raw: totalTaxCollected, icon: Receipt, color: "text-chart-3", sub: outputSub },
              { key: "period_itc", label: "Period ITC", raw: totalITC, icon: TrendingUp, color: "text-success", sub: "Current period only" },
              {
                key: "carry",
                label: "Credit brought forward",
                raw: credit.brought ? credit.brought.total : null,
                icon: Clock,
                color: credit.brought && credit.brought.total > 0 ? "text-success" : "text-muted-foreground",
                sub: credit.brought ? "Unused credit from earlier months" : noFigure,
                href: "/billing/gst-summary?tab=itc-ledger",
              },
              {
                key: "net", label: "Net Tax", raw: credit.netTax, icon: BarChart3,
                color: credit.netTax === null ? "text-muted-foreground" : credit.netTax > 0 ? "text-destructive" : "text-success",
                sub: credit.netTax === null ? noFigure
                  : credit.carried > 0 ? `Payable · ${formatMoney(credit.carried)} carried on` : "Payable after ITC (Rule 88A)",
              },
            ].map((s) => {
              const Icon = s.icon as any;
              const inner = (
                <div className="stat-card rounded-2xl p-4 h-full" title={statsLoading ? "Loading" : s.raw === null ? s.sub : formatCurrency(s.raw)}>
                  <div className="flex items-center justify-between">
                    <p className="text-[10px] text-muted-foreground font-medium">{s.label}</p>
                    <Icon className={cn("w-3.5 h-3.5", s.color)} />
                  </div>
                  {statsLoading ? (
                    <div className="mt-1.5 h-6 w-16 rounded bg-muted/40 animate-pulse" />
                  ) : (
                    <p className={cn("font-display font-bold mt-1 tabular-nums", s.color, isMobile ? "text-sm" : "text-lg")}>{s.raw === null ? "—" : formatCompactCurrency(s.raw)}</p>
                  )}
                  <p className="text-[10px] text-muted-foreground mt-0.5 truncate">{s.sub}</p>
                </div>
              );
              return (
                <motion.div key={s.key} variants={fadeUp}>
                  {s.href ? (
                    <Link to={s.href} className="block hover:opacity-90 transition-opacity">{inner}</Link>
                  ) : inner}
                </motion.div>
              );
            })}
          </motion.div>

          {/* Charts — Monthly Trend gets a YTD legend (matches the GST
              page's pattern) so a flat chart (e.g. early FY with one tall
              bar) still conveys useful info at a glance. */}
          <motion.div variants={stagger} initial="hidden" animate="visible"
            className={cn("grid gap-5", isMobile ? "grid-cols-1" : "grid-cols-1 lg:grid-cols-3")}>
            <motion.div variants={fadeUp} className={cn(isMobile ? "" : "lg:col-span-2", "elevated-card rounded-2xl p-4")}>
              <div className="flex items-baseline justify-between gap-3 flex-wrap mb-2">
                <h2 className="text-[12px] font-display font-semibold text-foreground uppercase tracking-wider">Monthly Trend</h2>
                <div className="flex items-center gap-4 text-[11px]">
                  <span className="flex items-center gap-1.5">
                    <span className="inline-block w-2.5 h-2.5 rounded-sm bg-[hsl(var(--chart-1))]" />
                    <span className="text-muted-foreground">Sales</span>
                    <span className="font-semibold text-foreground tabular-nums">{formatCompactCurrency(totalSales)}</span>
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="inline-block w-2.5 h-2.5 rounded-sm bg-[hsl(var(--chart-2))]" />
                    <span className="text-muted-foreground">Purchases</span>
                    <span className="font-semibold text-foreground tabular-nums">{formatCompactCurrency(totalPurchases)}</span>
                  </span>
                </div>
              </div>
              <div className={cn(isMobile ? "h-[160px]" : "h-[200px]")}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={monthlyData} barGap={2} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
                    <XAxis dataKey="month" tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 10 }} axisLine={false} tickLine={false} interval={0} tickFormatter={isMobile ? (v: string) => v.slice(0, 1) : undefined} />
                    {/* See formatChartK — values are in thousands so the
                        unit switches to lakh at 100, not 1000. */}
                    <YAxis tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 10 }} axisLine={false} tickLine={false} width={40} tickFormatter={(v) => formatChartK(v, false)} />
                    <Tooltip
                      contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 12, fontSize: 12, color: "hsl(var(--foreground))" }}
                      itemStyle={{ color: "hsl(var(--foreground))" }}
                      formatter={(v: number) => formatChartK(v)}
                    />
                    <Bar dataKey="sales" name="Sales" fill="hsl(var(--chart-1))" radius={[6, 6, 0, 0]} />
                    <Bar dataKey="purchases" name="Purchases" fill="hsl(var(--chart-2))" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </motion.div>
            <motion.div variants={fadeUp} className="elevated-card rounded-2xl p-4">
              <h2 className="text-[12px] font-display font-semibold text-foreground uppercase tracking-wider mb-2">Output Tax Distribution</h2>
              {pieData.length === 0 ? <div className="h-[160px] flex items-center justify-center text-muted-foreground text-sm">No data</div> : (
                <div className="h-[160px]"><ResponsiveContainer width="100%" height="100%"><RPieChart><Pie data={pieData} cx="50%" cy="50%" innerRadius={42} outerRadius={68} paddingAngle={3} dataKey="value">{pieData.map((_, i) => <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />)}</Pie><Tooltip contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 12, fontSize: 12, color: "hsl(var(--foreground))" }} itemStyle={{ color: "hsl(var(--foreground))" }} formatter={(v: number) => formatCurrency(v)} /></RPieChart></ResponsiveContainer></div>
              )}
              <div className="flex items-center justify-center gap-3 mt-1 flex-wrap">
                {pieData.map((d, i) => (
                  <div key={d.name} className="flex items-center gap-1.5">
                    <div className="w-2 h-2 rounded-full shrink-0" style={{ background: PIE_COLORS[i] }} />
                    <span className="text-[11px] text-muted-foreground">{d.name}</span>
                    <span className="text-[11px] font-medium text-foreground tabular-nums">{formatCompactCurrency(d.value)}</span>
                  </div>
                ))}
              </div>
            </motion.div>
          </motion.div>

          {/* Top Customers + Top Products row — two side-by-side panels.
              Each row gets a thin progress bar so concentration risk pops
              out at a glance (e.g. one customer is 40% of revenue). */}
          <motion.div variants={stagger} initial="hidden" animate="visible"
            className={cn("grid gap-5", isMobile ? "grid-cols-1" : "grid-cols-1 lg:grid-cols-2")}>
            <motion.div variants={fadeUp} className="elevated-card rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-border/50 flex items-center gap-2">
                <Users className="w-3.5 h-3.5 text-chart-1" />
                <h2 className="text-[12px] font-display font-semibold text-foreground uppercase tracking-wider">Top Customers</h2>
              </div>
              {topCustomers.length === 0 ? <div className="p-8 text-center text-muted-foreground text-sm">No data</div> : (
                <div className="divide-y divide-border/30">
                  {topCustomers.map((c, i) => (
                    <motion.div key={c.name} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.3 + i * 0.05 }}
                      className="px-5 py-3">
                      <div className="flex items-center gap-3">
                        <span className="text-[11px] font-mono text-muted-foreground w-5 shrink-0">#{i + 1}</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-[13px] font-medium text-foreground truncate">{c.name}</p>
                          <p className="text-[10px] text-muted-foreground">{c.count > 0 ? `${c.count} invoice${c.count === 1 ? "" : "s"} · ` : ""}{c.pct.toFixed(1)}% of sales</p>
                        </div>
                        <span className="text-[13px] font-semibold text-foreground tabular-nums shrink-0">{formatCompactCurrency(c.total)}</span>
                      </div>
                      <div className="mt-1.5 h-1 rounded-full bg-secondary/30 overflow-hidden">
                        <div className="h-full bg-chart-1/70 rounded-full" style={{ width: `${Math.min(c.pct, 100)}%` }} />
                      </div>
                    </motion.div>
                  ))}
                </div>
              )}
            </motion.div>
            <motion.div variants={fadeUp} className="elevated-card rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-border/50 flex items-center gap-2">
                <Package className="w-3.5 h-3.5 text-chart-2" />
                <h2 className="text-[12px] font-display font-semibold text-foreground uppercase tracking-wider">Top Products</h2>
              </div>
              {topProducts.length === 0 ? <div className="p-8 text-center text-muted-foreground text-sm">No data</div> : (
                <div className="divide-y divide-border/30">
                  {topProducts.map((p, i) => (
                    <motion.div key={p.name} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.3 + i * 0.05 }}
                      className="px-5 py-3">
                      <div className="flex items-center gap-3">
                        <span className="text-[11px] font-mono text-muted-foreground w-5 shrink-0">#{i + 1}</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-[13px] font-medium text-foreground truncate">{p.name}</p>
                          <p className="text-[10px] text-muted-foreground">
                            {/* The line's own unit, grams or carats (C-36); "units" only for a line kept without one, or
                                lines in more than one. */}
                            {p.qty > 0 && <>{p.qty.toFixed(p.qty < 10 ? 2 : 0)} {p.unit || "units"} · </>}
                            {p.hsn && <>HSN {p.hsn} · </>}
                            {p.pct.toFixed(1)}% of top-5
                          </p>
                        </div>
                        <span className="text-[13px] font-semibold text-foreground tabular-nums shrink-0">{formatCompactCurrency(p.total)}</span>
                      </div>
                      <div className="mt-1.5 h-1 rounded-full bg-secondary/30 overflow-hidden">
                        <div className="h-full bg-chart-2/70 rounded-full" style={{ width: `${Math.min(p.pct, 100)}%` }} />
                      </div>
                    </motion.div>
                  ))}
                </div>
              )}
            </motion.div>
          </motion.div>

          {/* Quick-link row — horizontal pills, more compact than the
              previous vertical sidebar, and consistent across screen sizes. */}
          <motion.div variants={stagger} initial="hidden" animate="visible"
            className={cn("grid gap-3", isMobile ? "grid-cols-1" : "grid-cols-2 md:grid-cols-3 lg:grid-cols-5")}>
            {quickLinks.map((l) => (
              <motion.div key={l.label} variants={fadeUp}>
                <Link to={l.href} className="stat-card rounded-2xl p-3.5 block hover:border-primary/30 transition-all">
                  <div className="flex items-center gap-2.5">
                    <div className={cn("w-8 h-8 rounded-xl flex items-center justify-center shrink-0", l.bg)}>
                      <l.icon className={cn("w-3.5 h-3.5", l.color)} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className={cn("text-[12px] font-display font-semibold truncate", l.color)}>{l.label}</p>
                      <p className="text-[10px] text-muted-foreground truncate" title={l.desc}>{l.desc}</p>
                    </div>
                    <ExternalLink className="w-3 h-3 text-muted-foreground/60 shrink-0" />
                  </div>
                </Link>
              </motion.div>
            ))}
          </motion.div>
        </>
      )}
      <ReportPreviewModal
        isOpen={showPreview}
        invoices={previewInvoices || []}
        businesses={businesses}
        customers={customers}
        onDownload={handleConfirmDownload}
        preparing={preparingExcel}
        onClose={() => setShowPreview(false)}
        filename={fileName("GST-report", "xlsx")}
        splitChecked={includeSplit}
        onSplitChange={toggleSplit}
      />
    </div>
  );
}
