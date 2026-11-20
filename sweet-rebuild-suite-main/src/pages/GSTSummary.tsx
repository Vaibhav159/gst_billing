import { logger } from "@/utils/logger";
import { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { useOutletContext, useSearchParams } from "react-router-dom";
import { format } from "date-fns";
import { formatCompactCurrency, formatChartK, formatDate, paymentModeLabel } from "@/utils/mockData";
import { fetchAllPages, useBusinesses } from "@/hooks/useDataStore";
import { exportFileName } from "@/utils/pdfFileName";
import { loadPart } from "@/utils/loadPart";
import { fyMonthBounds } from "@/utils/localDate";
import { STATE_CODES } from "@/utils/taxRules";
import { useToast } from "@/hooks/use-toast";
import { usePermission } from "@/hooks/usePermission";
import { formatApiError } from "@/utils/apiError";
import { formatMoney, round2 } from "@/utils/money";
import { totalSecond } from "@/utils/tableOrder";
import api from "@/utils/api";
import Breadcrumbs from "@/components/Breadcrumbs";
import { Download, FileJson, BarChart3, Loader2, AlertTriangle, AlertCircle, Save, Clock, CheckCircle2, XCircle, Pencil, Lock } from "lucide-react";
import { Link as RouterLink } from "react-router-dom";
import DateRangePicker from "@/components/DateRangePicker";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell } from "recharts";
import { cn, pluralize } from "@/utils/utils";
import { dayMonth } from "@/utils/periodName";
import { useIsMobile } from "@/hooks/use-mobile";
import { motion } from "framer-motion";
import { stagger, fadeUp } from "@/utils/animations";
import { downloadCSV, toCSV } from "@/utils/csv";
import type { CreditNoteHeads, Gstr1CreditNoteRow, PortalDocIssue, PortalInvoiceCounts, PortalTaxableByTable } from "@/types/api";

interface OutletCtx { selectedFY: string }
const MONTHS = ["April","May","June","July","August","September","October","November","December","January","February","March"];
const SHORT = ["Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec","Jan","Feb","Mar"];
// A month pill's 44 px to tap, drawn as before (D-25): an invisible ::after 6 px above and below (the pills touch side
// by side). On a tablet the strip doesn't clip, so its first pill rounds its own left corners: its 12 px less its 1 px
// border, as the clip drew them. The strip spans the page, past March, so March stays square (review, m3).
const PILL_TAP_AREA = "relative after:absolute after:inset-x-0 after:-inset-y-[6px]";
const PILL_TAP = `${PILL_TAP_AREA} first:rounded-l-[11px]`;
// A phone's strip scrolls sideways, and a scroller clips what reaches outside it (audit rerun, D-25; board 2, approved
// 21 Nov). So the scroller reaches 6 px past the strip above and below, taking no room (-6 px margins; the wrapper's
// flow-root keeps them off its neighbours), its pills where they were (7 px: the 6 and the strip's 1 px border), its
// sides where the border's inner edges were. PHONE_STRIP_FRAME draws the strip's border on top, where it was, and
// masks its rounded corners with the page's colour, as the strip's clip did (4 px covers the corners' reach).
const PHONE_STRIP = "overflow-hidden overflow-x-auto -ml-[3px] w-[calc(100%-2px)] px-1 -my-[6px] py-[7px]";
const PHONE_STRIP_FRAME = "pointer-events-none absolute inset-y-0 -left-1 right-1 rounded-xl border border-border shadow-[0_0_0_4px_hsl(var(--background))]";
// The GSTR-3B tab's tables on a phone (audit rerun, NEW 8; board 3, approved 21 Nov): each row a grid, its name on a
// line of its own (the first cell spans the three columns), its CGST, SGST and IGST under it, under one head (the
// name's head hidden), so IGST is on screen with no slide. A column grows for a figure wider than its third
// (min-content) rather than run into the next. The cells lose the table's padding: the summary's rows are 12 px apart
// top and bottom, the name 6 px over its figures; Table 4's are boxed, 12 px a side and 10 apart, a sub-row's name 12 px
// further in, and its 4(A), 4(B) and 4(D) bands reach the box's sides. Below 360 px (a 320 px phone) three bold
// five-figure sums need 238 px where Table 4 left 204: there the tab is padded 16 px a side (20), Table 4's rows 8 (12)
// and its columns 4 px apart (8). Tablets and desktops keep the tables.
const STACK_3B = "block [&_thead]:block [&_tbody]:block [&_tr]:grid [&_tr]:grid-cols-[repeat(3,minmax(min-content,1fr))] [&_tr]:gap-x-2 [&_tr>:first-child]:col-span-3 [&_th:first-child]:hidden [&_th]:px-0 [&_th]:py-2.5 [&_td]:px-0 [&_td+td]:pt-0";
const STACK_3B_SUMMARY = `${STACK_3B} [&_td:first-child]:pt-3 [&_td:first-child]:pb-1.5 [&_td+td]:pb-3`;
const STACK_3B_TABLE4 = `${STACK_3B} [&_tr]:px-3 [&_td.pl-6]:pl-3 [&_td:first-child]:pt-2.5 [&_td:first-child]:pb-1 [&_td+td]:pb-2.5 [&_tr>td[colspan]]:-mx-3 [&_tr>td[colspan]]:px-3 [&_tr>td[colspan]]:py-[7px] max-[359px]:[&_tr]:!px-2 max-[359px]:[&_tr]:!gap-x-1 max-[359px]:[&_tr>td[colspan]]:!-mx-2`;
const STACK_3B_TAB = "max-[359px]:!px-4";


type TabKey = "summary" | "gstr1" | "gstr3b" | "gstr2b" | "recon" | "itc-ledger" | "aging";

interface ITCLedger {
  id?: number;
  business: number;
  opening_cgst: string;
  opening_sgst: string;
  opening_igst: string;
  opening_as_of: string | null;
}

/** Fetch + update the ECRRS opening balance ledger for a single business. */
function useITCLedger(businessId: string) {
  const [data, setData] = useState<ITCLedger | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const valid = businessId && businessId !== "all";

  const fetchLedger = useCallback(async () => {
    if (!valid || !localStorage.getItem("gst_access_token")) return;
    setLoading(true);
    try {
      const res = await api.get<ITCLedger>(`itc-ledger/${businessId}/`);
      setData(res.data);
    } catch (e) {
      logger.error("Failed to fetch ITC ledger", e);
    } finally {
      setLoading(false);
    }
  }, [businessId, valid]);

  useEffect(() => { fetchLedger(); }, [fetchLedger]);

  const save = useCallback(async (patch: Partial<ITCLedger>) => {
    if (!valid) return null;
    setSaving(true);
    try {
      const res = await api.patch<ITCLedger>(`itc-ledger/${businessId}/`, patch);
      setData(res.data);
      return res.data;
    } catch (e) {
      logger.error("Failed to update ITC ledger", e);
      return null;
    } finally {
      setSaving(false);
    }
  }, [businessId, valid]);

  return { data, loading, saving, save, refetch: fetchLedger };
}

/** Fetch server-side GST summary (rate slabs, HSN breakdown, GSTR-3B totals); `version` asks again. */
function useGSTSummary(bizFilter: string, startDate: string, endDate: string, version = 0) {
  const [data, setData] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  // Only the latest ask's answer counts: September's, landing after October's,
  // set October's figures and verdict (re-review of C-03).
  const turn = useRef(0);

  const fetchSummary = useCallback(async () => {
    if (!localStorage.getItem("gst_access_token")) return;
    const mine = ++turn.current;
    setIsLoading(true);
    setFailed(false);
    try {
      const params = new URLSearchParams();
      params.set("start_date", startDate);
      params.set("end_date", endDate);
      if (bizFilter !== "all") params.set("business_id", bizFilter);
      const res = await api.get<any>(`invoices/gst_summary/?${params.toString()}`);
      if (turn.current === mine) setData(res.data);
    } catch (e) {
      logger.error("Failed to fetch GST summary", e);
      // No figures rather than the last period's, under this one's name, and
      // said, not shown as nothing payable (re-review of C-01).
      if (turn.current === mine) {
        setData(null);
        setFailed(true);
      }
    } finally {
      if (turn.current === mine) setIsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bizFilter, startDate, endDate, version]);

  useEffect(() => { fetchSummary(); }, [fetchSummary]);
  return { data, isLoading, failed };
}

/** One thing the portal file leaves out ("skipped") or wants checked ("check"), and where to fix it (C-04). */
type PortalIssue = {
  level: "skipped" | "check"; title: string; detail: string; date: string | null;
  invoice_id: number | null; customer_id: number | null; link: "bill" | "customer" | "bills";
  // A bill with no number, told apart by its amount.
  amount?: string | null;
};

/** The parts of the export's invoices the GSTR-1 tab reads (C-03). */
type PortalInvoice = { id?: number; inum: string; idt: string; val: number; itms: { itm_det: { txval: number; rt: number; iamt: number } }[] };

type PortalMeta = {
  issues?: PortalIssue[]; taxable_by_table?: PortalTaxableByTable; taxable_total?: number; rows?: number;
  invoice_counts?: PortalInvoiceCounts;
};
/** The part of the portal file the tab reads: Table 13 (C-30). */
type PortalFile = { doc_issue?: PortalDocIssue };
/**
 * What the portal file holds for one firm and month: its issues (C-04), its own taxable value by table (C-03), the
 * credit notes' tables as minus figures, and its Table 13 (C-30).
 */
type PortalCheck = {
  issues: PortalIssue[]; byTable: Required<PortalTaxableByTable>; total: number; rows: number; docIssue: PortalDocIssue | null;
};

const portalCheckOf = (meta: PortalMeta | undefined, file?: PortalFile): PortalCheck => ({
  issues: meta?.issues ?? [],
  byTable: { b2b: 0, b2cl: 0, b2cs: 0, cdnr: 0, cdnur: 0, ...meta?.taxable_by_table },
  total: meta?.taxable_total ?? 0,
  rows: meta?.rows ?? 0,
  docIssue: file?.doc_issue ?? null,
});
// Table 13's kinds of document, by the portal's doc_num. Challans are left out of the returns (the user's choice).
const DOC_KINDS: Record<number, string> = { 1: "Invoices for outward supply", 5: "Credit notes" };
/** Where a credit note is filed, as the GSTR-1 tab says it. */
const filedAs = (note: Gstr1CreditNoteRow) =>
  `${note.table === "cdnr" ? "CDNR" : note.table === "cdnur" ? "CDNUR" : "B2CS, netted"} · ${note.pos}`;
/** A credit note's figure, as the minus it is in the return; none as a dash. */
const minus = (value: number) => (value ? formatMoney(-value) : "—");

/**
 * The portal file's check for one firm and month, asked when the GSTR-1 tab shows. `failed` is the server's reason
 * when it can't build the file. Each ask, the tab's or a download's, takes a turn and only the latest one's answer
 * shows: a download that lands after the period changed listed September's bills under October (review of C-04).
 */
function usePortalCheck(enabled: boolean, bizFilter: string, year: number, month: number) {
  const [check, setCheck] = useState<PortalCheck | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const turn = useRef(0);
  useEffect(() => {
    const mine = ++turn.current;
    setCheck(null);
    setFailed(null);
    if (!enabled || !localStorage.getItem("gst_access_token")) return;
    api.get<{ meta?: PortalMeta; file?: PortalFile }>(`invoices/gstr1-portal-json/?business_id=${bizFilter}&month=${month}&year=${year}`)
      .then((r) => { if (turn.current === mine) setCheck(portalCheckOf(r.data?.meta, r.data?.file)); })
      .catch((e) => { if (turn.current === mine) setFailed(e?.response?.data?.error || "the server didn't answer"); });
  }, [enabled, bizFilter, year, month]);
  /**
   * A turn for a download. `show` hands it the file's meta and the file, `fail` the reason it failed; each lands unless the tab
   * has moved on (then show says false). A failure said nothing, and the tab's own check, dropped for it, left the
   * tab blank (re-review of C-04).
   */
  const take = () => {
    const mine = ++turn.current;
    return {
      show: (meta: PortalMeta | undefined, file?: PortalFile) => {
        if (turn.current !== mine) return false;
        setCheck(portalCheckOf(meta, file));
        setFailed(null);
        return true;
      },
      // The latest attempt wins: the earlier check's "Nothing left out" beside a failure contradicted it.
      fail: (reason: string) => {
        if (turn.current !== mine) return;
        setCheck(null);
        setFailed(reason);
      },
    };
  };
  return { check, failed, take };
}

/**
 * Fetch dashboard stats for the monthly tax-trend chart. Only the latest ask's answer counts, as useGSTSummary's: all
 * firms' trend, landing after a firm's, showed under that firm (the scoped review's R2, NEW 3's shape).
 */
function useGSTStats(selectedFY: string, bizFilter: string) {
  const [data, setData] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const turn = useRef(0);

  const fetchStats = useCallback(async () => {
    if (!localStorage.getItem("gst_access_token")) return;
    const mine = ++turn.current;
    setIsLoading(true);
    try {
      const [startYearStr] = selectedFY.split("-");
      const startYear = parseInt(startYearStr);
      const params = new URLSearchParams();
      params.set("start_date", `${startYear}-04-01`);
      params.set("end_date", `${startYear + 1}-03-31`);
      if (bizFilter !== "all") params.set("business_id", bizFilter);
      const res = await api.get<any>(`invoices/stats/?${params.toString()}`);
      if (turn.current === mine) setData(res.data);
    } catch (e) {
      if (turn.current === mine) logger.error("Failed to fetch stats", e);
    } finally {
      if (turn.current === mine) setIsLoading(false);
    }
  }, [selectedFY, bizFilter]);

  useEffect(() => { fetchStats(); }, [fetchStats]);
  return { data, isLoading };
}

/**
 * Lazy-fetch the gstr_export endpoint. Only triggers when `enabled` flips to
 * true — saves a ~1.6s round-trip on initial load when the user is just
 * looking at the Summary tab. Cached per (bizFilter, startDate, endDate).
 * Only the latest ask's answer counts, and the cache holds the key of the one
 * shown: a firm then a month picked quickly left the year's 3B figures under
 * October's pill, for good (the scoped review's R2, NEW 3's shape).
 */
function useGSTRExport(enabled: boolean, bizFilter: string, startDate: string, endDate: string, version = 0) {
  const [data, setData] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(false);
  // `version` asks again: the starting credit changes 6.1's tax (review of C-06).
  const cacheKey = `${bizFilter}|${startDate}|${endDate}|${version}`;
  const lastKey = useRef<string>("");
  const turn = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    if (lastKey.current === cacheKey && data) {
      // Back on the figures shown: an ask for another period still out is no longer the latest.
      turn.current += 1;
      setIsLoading(false);
      return;
    }
    if (!localStorage.getItem("gst_access_token")) return;
    const mine = ++turn.current;
    setIsLoading(true);
    const params = new URLSearchParams();
    params.set("start_date", startDate);
    params.set("end_date", endDate);
    if (bizFilter !== "all") params.set("business_id", bizFilter);
    api.get<any>(`invoices/gstr_export/?${params.toString()}`)
      .then((res) => { if (turn.current === mine) { setData(res.data); lastKey.current = cacheKey; } })
      .catch((e) => { if (turn.current === mine) logger.error("Failed to fetch GSTR export", e); })
      .finally(() => { if (turn.current === mine) setIsLoading(false); });
  }, [enabled, cacheKey]);

  return { data, isLoading };
}

export default function GSTSummary() {
  const { selectedFY } = useOutletContext<OutletCtx>();
  const isMobile = useIsMobile();
  const { toast } = useToast();
  // Unlocking is a DELETE on the filed period, which the API allows admins only. Marking a month filed is a POST, an
  // editor's and an admin's: a viewer's was refused (C-32).
  const { canDelete, canCreate } = usePermission();
  const { items: businesses, update: updateBusiness } = useBusinesses();
  const [searchParams, setSearchParams] = useSearchParams();

  const [useCustomRange, setUseCustomRange] = useState(false);
  const [customStart, setCustomStart] = useState(new Date(parseInt(selectedFY.split("-")[0]), 3, 1));
  const [customEnd, setCustomEnd] = useState(new Date(parseInt(selectedFY.split("-")[0]) + 1, 2, 31));
  // The custom range starts again on the year picked at the top (C-07).
  useEffect(() => {
    const fy = parseInt(selectedFY.split("-")[0]);
    setCustomStart(new Date(fy, 3, 1));
    setCustomEnd(new Date(fy + 1, 2, 31));
  }, [selectedFY]);
  // A month named in the address ("?month=October"), as the Easy home's GST tile opens the month being filed (B-33):
  // the page always started on the whole year.
  const [selectedMonth, setSelectedMonth] = useState(() => {
    const named = searchParams.get("month") || "";
    return MONTHS.includes(named) ? named : "All";
  });
  const [bizFilter, setBizFilter] = useState("all");

  // Tab is URL-driven so /billing/gstr-export?tab=gstr1 (etc.) deep-links work.
  const initialTab = (searchParams.get("tab") as TabKey) || "summary";
  const [activeTab, setActiveTab] = useState<TabKey>(
    (["summary", "gstr1", "gstr3b", "gstr2b", "recon", "itc-ledger", "aging"] as const).includes(initialTab as any) ? initialTab : "summary"
  );
  const setTab = (t: TabKey) => {
    setActiveTab(t);
    if (t === "summary") searchParams.delete("tab"); else searchParams.set("tab", t);
    setSearchParams(searchParams, { replace: true });
  };

  const fyStart = parseInt(selectedFY.split("-")[0]);
  const monthIdx = MONTHS.indexOf(selectedMonth);

  const firmName = bizFilter === "all" ? null : businesses.find((b) => String(b.id) === bizFilter)?.name;
  // One name for the portal file, from its button or the CA bundle, the GSTIN kept: a CA tells clients apart by it
  // (review of G6).
  const portalFileName = (from: string, to: string, gstin?: string) =>
    exportFileName(firmName, from, to, gstin ? `GSTR1-portal-${gstin}` : "GSTR1-portal", "json");
  const { startDate, endDate } = useMemo(() => {
    if (useCustomRange) {
      return { startDate: format(customStart, "yyyy-MM-dd"), endDate: format(customEnd, "yyyy-MM-dd") };
    }
    if (selectedMonth === "All") {
      return { startDate: `${fyStart}-04-01`, endDate: `${fyStart + 1}-03-31` };
    }
    const y = monthIdx < 9 ? fyStart : fyStart + 1;
    const m = monthIdx < 9 ? monthIdx + 4 : monthIdx - 8;
    const lastDay = new Date(y, m, 0).getDate();
    return { startDate: `${y}-${String(m).padStart(2, "0")}-01`, endDate: `${y}-${String(m).padStart(2, "0")}-${lastDay}` };
  }, [selectedMonth, useCustomRange, customStart, customEnd, fyStart, monthIdx]);

  // Bumped when the firm's starting credit is saved, so the summary is worked out again.
  const [summaryVersion, setSummaryVersion] = useState(0);
  const { data: gstData, isLoading: gstLoading, failed: gstFailed } = useGSTSummary(bizFilter, startDate, endDate, summaryVersion);
  const { data: statsData, isLoading: statsLoading } = useGSTStats(selectedFY, bizFilter);
  const isFilingTab = activeTab !== "summary";
  const { data: exportData, isLoading: exportLoading } = useGSTRExport(isFilingTab, bizFilter, startDate, endDate, summaryVersion);

  const summaryLoading = gstLoading || statsLoading;

  // Server-side data for Summary tab
  // Sort rate slabs ascending (3% before 5% before 12% before 18% before 28%)
  // so the rate-wise table reads "low to high" — the natural mental model.
  // We also derive `tax_total` per row: the backend's `total` field is
  // taxable + tax (i.e. the gross invoice value), which is NOT what users
  // expect when they read a column labeled "Total Tax". Compute the actual
  // tax sum here so the rate-wise table can show both: per-slab tax sum AND
  // gross invoice total.
  // Net of the period's credit notes (C-30): a slab the notes took below nothing is shown, a minus, so the table still
  // adds up to 3B and the portal file.
  const gstr1Rows = (gstData?.rate_slabs?.outward || [])
    .filter((r: { taxable?: number | string }) => Number(r.taxable) !== 0)
    .slice()
    .map((r: any) => ({
      ...r,
      tax_total: Number(r.cgst || 0) + Number(r.sgst || 0) + Number(r.igst || 0),
      gross_total: Number(r.total || 0),  // taxable + tax (per backend)
    }))
    .sort((a: any, b: any) => Number(a.rate) - Number(b.rate));
  const hsnRows = gstData?.hsn_summary || [];
  // With no figures, no net payable: a zero read as "nothing to pay", in green.
  const gstr3b = gstData?.gstr3b || { output_tax: { cgst: 0, sgst: 0, igst: 0, total: 0 }, input_tax_credit: { cgst: 0, sgst: 0, igst: 0, total: 0 }, net_payable: null };
  // Outward Supply must honour the month/range filter like every other card
  // on this row. statsData is FY-scoped (it fed this card ₹24.3L on an empty
  // February); the gst_summary payload is period-scoped. Its bills' totals,
  // round-off and all, as the year's are: the slabs' totals are their lines',
  // and the months stopped adding up to the year (B-42; review of G8, M4).
  const periodScoped = useCustomRange || selectedMonth !== "All";
  const totalOutward = periodScoped
    ? gstData?.invoice_totals?.outward
      ?? (gstData?.rate_slabs?.outward || []).reduce((s: number, r: { total?: number | string }) => s + Number(r.total || 0), 0)
    : statsData?.totals?.outward || 0;
  // The period's credit notes (C-30): output_tax is already net of them; the bills' tax is the net and the notes.
  const notes3b: CreditNoteHeads | null = gstr3b.credit_notes?.count ? gstr3b.credit_notes : null;
  // The notes' value (rounded as credited), taken off the Outward Supply card: the GST page carries the net.
  const notesValue = Number(gstData?.invoice_totals?.credit_notes || 0);
  // What 3B reports never goes below nothing (R1-F10): a month whose notes are more than its sales owes nothing, and
  // the rest, the server's negative_carried, comes off the next month's tax as the portal carries it.
  const carried: { cgst: number; sgst: number; igst: number; total: number } = { cgst: 0, sgst: 0, igst: 0, total: 0, ...gstr3b.negative_carried };
  const toReport = (() => {
    const [cgst, sgst, igst] = (["cgst", "sgst", "igst"] as const).map((h) => Math.max(0, Number(gstr3b.output_tax[h]) || 0));
    return { cgst, sgst, igst, total: round2(cgst + sgst + igst) };
  })();
  const totalOutwardTax = toReport.total;
  const totalITC = gstr3b.input_tax_credit.total;
  // The credit the period begins with: what earlier months left, worked out
  // by the server for one firm (C-01); null across firms, where it is per
  // GSTIN. It used to be the ECRRS balance, credit reversed and not yet
  // reclaimed, which pays no tax (C-06).
  const brought = (gstData?.credit_brought_forward ?? null) as { cgst: number; sgst: number; igst: number; total: number } | null;
  const broughtHeads = brought || { cgst: 0, sgst: 0, igst: 0, total: 0 };
  const effective = gstData?.effective || { brought_forward: 0, current_itc: totalITC, effective_itc: totalITC, effective_net_tax: gstr3b.net_payable?.total ?? null, effective_cash: gstr3b.net_payable, effective_carry_forward: null };
  // The portal balance when it falls inside the period, and the heads it replaced (review of C-06).
  type Heads = { cgst: number; sgst: number; igst: number; total: number };
  const applied = (gstData?.opening_applied ?? null) as { month: string; portal: Heads; replaced: Heads } | null;
  const portalChange = (h: keyof Heads) => (applied ? applied.portal[h] - applied.replaced[h] : 0);
  // Why there is no net tax, as the server says it: per GSTIN, or per return
  // month (review of C-01). Nothing while the figures are coming.
  const reason = gstLoading ? null : gstData?.net_payable_reason;
  const noNetTax = gstFailed ? "Couldn't load: try again"
    : reason === "per_gstin" ? "Pick one firm: it's per GSTIN"
    : reason === "per_month" ? "Worked out per return month: pick whole months" : "";
  // Cash due after using this period's ITC and the carry-forward in the legal
  // order (Rule 88A, worked out by the server). Null with "All firms": it is
  // per GSTIN, and subtracting head by head netted one firm against another
  // and showed CGST/SGST payable beside unused IGST credit (M29).
  const netTax: number | null = effective.effective_net_tax;
  const cash = effective.effective_cash as { cgst: number; sgst: number; igst: number; total: number } | null;
  const carriedOn = Number(effective.effective_carry_forward?.total || 0);
  // The month the credit left over goes on to: the one after the period, with its year unless one month is shown.
  const carriedTo = (() => {
    const [y, m] = endDate.split("-").map(Number);
    return new Date(y, m, 1).toLocaleString("en-IN", { month: "long", ...(selectedMonth === "All" || useCustomRange ? { year: "numeric" } : {}) });
  })();
  // True while gstData is still in flight — used to gate stat cards and the
  // readiness card so they don't flash "₹0" / "No data" before the API
  // resolves.
  const isHydrating = gstLoading || statsLoading;

  // Filing-export data
  const exGstr1 = exportData?.gstr1;
  // The period's credit notes as GSTR-1 files them (C-30), and those taken off the B2CS rows.
  const exNotes: Gstr1CreditNoteRow[] = exGstr1?.credit_notes ?? [];
  const nettedInB2cs = exNotes.filter((n) => n.table === "b2cs").reduce((t, n) => t + Number(n.txval || 0), 0);
  const exGstr3b = exportData?.gstr3b;
  const exGstr2b = exportData?.gstr2b;

  // Monthly tax trend (always visible above tabs): each month's output tax
  // and input credit. It plotted the invoice totals (C-13).
  const monthlyTax = SHORT.map((m, idx) => {
    const monthly = statsData?.monthly || [];
    const y = idx < 9 ? fyStart : fyStart + 1;
    const mn = idx < 9 ? idx + 4 : idx - 8;
    const found = monthly.find((r: any) => r.month === mn && r.year === y);
    return { month: m, output: (found?.outward_tax || 0) / 1000, itc: (found?.inward_tax || 0) / 1000, isCurrent: m === SHORT[monthIdx] };
  });

  const handleDownloadCSV = async () => {
    // Header layout matches what a CA expects when reconciling against the
    // GST portal: taxable + tax components + the actual tax sum + the gross
    // invoice total. Previously this exported `r.total` under "Total Tax"
    // which was misleading — `r.total` is taxable+tax, not just tax.
    const rows = [["Rate", "Taxable", "CGST", "SGST", "IGST", "Total Tax", "Inv. Total", "Invoices"]];
    gstr1Rows.forEach((r: any) => rows.push([
      `${r.rate}%`,
      r.taxable.toFixed(2),
      Number(r.cgst).toFixed(2),
      Number(r.sgst).toFixed(2),
      Number(r.igst).toFixed(2),
      r.tax_total.toFixed(2),
      r.gross_total.toFixed(2),
      r.invoice_count.toString(),
    ]));
    rows.push([]);
    rows.push(["HSN Code", "Qty", "Taxable", "CGST", "SGST", "IGST", "Total Tax", "Inv. Total"]);
    hsnRows.forEach((h: any) => {
      const taxSum = Number(h.cgst || 0) + Number(h.sgst || 0) + Number(h.igst || 0);
      rows.push([
        h.hsn_code,
        Number(h.qty).toFixed(3),
        Number(h.taxable).toFixed(2),
        Number(h.cgst).toFixed(2),
        Number(h.sgst).toFixed(2),
        Number(h.igst).toFixed(2),
        taxSum.toFixed(2),
        Number(h.total).toFixed(2),
      ]);
    });
    if (includeSplit) {
      // The split rides the reconciliation endpoint, for the period this CSV
      // is of: the recon tab's is the whole year's, which a monthly file
      // carried, without its IGST (C-22).
      try {
        const params = new URLSearchParams({ fy: selectedFY, start_date: startDate, end_date: endDate });
        if (bizFilter !== "all") params.set("business_id", bizFilter);
        type ModeRow = { mode: string; invoice_count: number; gross: string; taxable: string; cgst: string; sgst: string; igst: string; round_off: string; share_pct: string };
        const rd = (await api.get<{ payment_split: ModeRow[] }>(`reconciliation/?${params.toString()}`)).data;
        rows.push([]);
        rows.push(["PAYMENT SPLIT (cash / bank)"]);
        // Gross is the taxable, the tax and the round-off (B-42): without it, nothing cross-footed (review of G8, M3).
        rows.push(["Mode", "Invoices", "Gross", "Taxable", "CGST", "SGST", "IGST", "Round off", "Share %"]);
        rd.payment_split.forEach((m) => {
          // The mode as the CA Excel, the PDF and the bill list name it (B-29, review S-1); "(not set)" as sent.
          rows.push([paymentModeLabel(m.mode) || m.mode, String(m.invoice_count), m.gross, m.taxable, m.cgst, m.sgst, m.igst, m.round_off ?? "0.00", m.share_pct]);
        });
      } catch { /* split unavailable — export the plain report */ }
    }
    // The firm, the period and what it holds (C-17): it said only the year picked. The guarded writer, marked UTF-8 and
    // quoted (B-43, review of G7): its cells were joined with bare commas.
    downloadCSV(toCSV(rows), exportFileName(firmName, startDate, endDate, "GST-summary", "csv"));
  };

  const handleDownloadJSON = (section: "gstr1" | "gstr3b" | "gstr2b") => {
    if (!exportData) return;
    const payload = section === "gstr1" ? exportData.gstr1 : section === "gstr3b" ? exportData.gstr3b : exportData.gstr2b;
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    // The purchases tab's is the purchase register, not a GSTR-2B file (C-37).
    const [part, words] = section === "gstr2b" ? ["purchase-register", "Purchase register"] : [section.toUpperCase(), section.toUpperCase()];
    a.href = url; a.download = exportFileName(firmName, startDate, endDate, `${part}-raw-data`, "json"); a.click();
    URL.revokeObjectURL(url);
    toast({ title: "Downloaded", description: `${words} JSON exported` });
  };

  // Portal JSON files one (business, month) — exactly what the GSTN offline
  // tool imports. Anything looser (All months, custom range, All businesses)
  // can't produce a valid return period, so the button gates on both.
  const portalReady = bizFilter !== "all" && selectedMonth !== "All" && !useCustomRange;
  const [portalBusy, setPortalBusy] = useState(false);
  const portalYear = monthIdx < 9 ? fyStart : fyStart + 1;
  const portalMonth = monthIdx < 9 ? monthIdx + 4 : monthIdx - 8;
  const { check: portalCheck, failed: portalFailed, take: takePortalCheck } = usePortalCheck(
    activeTab === "gstr1" && portalReady, bizFilter, portalYear, portalMonth);
  const handleDownloadPortalJSON = async () => {
    if (!portalReady || portalBusy) return;
    const y = monthIdx < 9 ? fyStart : fyStart + 1;
    const m = monthIdx < 9 ? monthIdx + 4 : monthIdx - 8;
    setPortalBusy(true);
    const turn = takePortalCheck();
    try {
      const res = await api.get<any>(`invoices/gstr1-portal-json/?business_id=${bizFilter}&month=${m}&year=${y}`);
      const { file, meta } = res.data;
      const blob = new Blob([JSON.stringify(file)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const { start, end } = fyMonthBounds(fyStart, m);
      a.href = url; a.download = portalFileName(start, end, meta.gstin); a.click();
      URL.revokeObjectURL(url);
      const c = meta.invoice_counts;
      const issues = (meta.skipped?.length || 0) + (meta.warnings?.length || 0);
      // Named on the GSTR-1 tab, each with where to fix it (C-04), unless the tab has moved to another period.
      const listed = turn.show(meta, file);
      const notes = (c.cdnr || 0) + (c.cdnur || 0) + (c.b2cs_notes || 0);
      toast({
        title: "Portal JSON ready",
        description: `${c.b2b} B2B, ${c.b2cl} B2CL, ${c.b2cs} B2C invoices${notes ? `, ${pluralize(notes, "credit note")}` : ""} — upload on the portal via Returns → GSTR-1 → Prepare Offline${issues ? `. ${pluralize(issues, "item")} to look at${listed ? ": listed on the GSTR-1 tab" : ""}.` : ""}`,
      });
    } catch (e: any) {
      toast({ title: "Export failed", description: e?.response?.data?.error || "Could not build the portal file", variant: "destructive" });
      turn.fail(e?.response?.data?.error || "the server didn't answer");
    } finally {
      setPortalBusy(false);
    }
  };

  // ── Filed-period lock: the month the CA filed is the month nobody edits.
  const periodSelected = portalReady; // one business + one specific month
  const lockY = monthIdx < 9 ? fyStart : fyStart + 1;
  const lockM = monthIdx < 9 ? monthIdx + 4 : monthIdx - 8;
  const [filedPeriods, setFiledPeriods] = useState<any[]>([]);
  const [lockBusy, setLockBusy] = useState(false);
  const refreshFiled = useCallback(() => {
    if (bizFilter === "all") { setFiledPeriods([]); return; }
    // Every page: newest first, 15 a page, an older filed month was missed (review of C-06).
    fetchAllPages(`filed-periods/?business_id=${bizFilter}`)
      .then(setFiledPeriods)
      .catch(() => setFiledPeriods([]));
  }, [bizFilter]);
  useEffect(() => { refreshFiled(); }, [refreshFiled]);
  const lockedPeriod = periodSelected
    ? filedPeriods.find((p) => Number(p.year) === lockY && Number(p.month) === lockM)
    : undefined;

  const handleLockMonth = async () => {
    if (!periodSelected || lockBusy) return;
    setLockBusy(true);
    try {
      await api.post("filed-periods/", { business: Number(bizFilter), year: lockY, month: lockM });
      toast({ title: "Month locked", description: `${selectedMonth} ${lockY} is now filed & locked — edits in it will be refused.` });
      refreshFiled();
      // Asked again: last year's credit counts months not marked filed, and the old count stayed (review of G9, I2).
      setSummaryVersion((v) => v + 1);
    } catch (e: any) {
      toast({ title: "Lock failed", description: e?.response?.data?.detail || "Could not lock the month", variant: "destructive" });
    } finally { setLockBusy(false); }
  };
  const handleUnlockMonth = async () => {
    if (!lockedPeriod || lockBusy) return;
    if (!window.confirm(`Unlock ${selectedMonth} ${lockY}? The filed return will no longer be protected from edits. This is audit-logged.`)) return;
    setLockBusy(true);
    try {
      await api.delete(`filed-periods/${lockedPeriod.id}/`);
      toast({ title: "Month unlocked", description: "Re-lock after making the correction." });
      refreshFiled();
      setSummaryVersion((v) => v + 1);
    } catch (e) {
      toast({ title: "Unlock failed", description: formatApiError(e, "Could not unlock the month."), variant: "destructive" });
    } finally { setLockBusy(false); }
  };

  // ── CA bundle: the three files the CA actually wants, one click. ──
  const [bundleBusy, setBundleBusy] = useState(false);
  const handleCABundle = async () => {
    if (!periodSelected || bundleBusy) return;
    setBundleBusy(true);
    try {
      const dl = (obj: any, name: string) => {
        const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a"); a.href = url; a.download = name; a.click();
        URL.revokeObjectURL(url);
      };
      const portal = await api.get<any>(`invoices/gstr1-portal-json/?business_id=${bizFilter}&month=${lockM}&year=${lockY}`);
      // Named alike, as the summary CSV (C-17).
      dl(portal.data.file, portalFileName(startDate, endDate, portal.data.meta?.gstin));
      const params = new URLSearchParams({ start_date: startDate, end_date: endDate, business_id: String(bizFilter) });
      const ex = await api.get<any>(`invoices/gstr_export/?${params.toString()}`);
      dl(ex.data.gstr3b, exportFileName(firmName, startDate, endDate, "GSTR3B", "json"));
      handleDownloadCSV();
      toast({ title: "CA bundle downloaded", description: "GSTR-1 portal JSON, GSTR-3B JSON and the summary CSV — same period, same names." });
    } catch (e: any) {
      toast({ title: "Bundle failed", description: e?.response?.data?.error || "Could not build the bundle", variant: "destructive" });
    } finally { setBundleBusy(false); }
  };

  // ── Sales Reconciliation (CA's year-end working) ──
  const [reconData, setReconData] = useState<any>(null);
  const [reconLoading, setReconLoading] = useState(false);
  const reconKey = useRef("");
  useEffect(() => {
    if (activeTab !== "recon") return;
    const key = `${selectedFY}|${bizFilter}`;
    if (reconKey.current === key && reconData) return;
    setReconLoading(true);
    const params = new URLSearchParams({ fy: selectedFY });
    if (bizFilter !== "all") params.set("business_id", bizFilter);
    api.get<any>(`reconciliation/?${params.toString()}`)
      .then((r) => { setReconData(r.data); reconKey.current = key; })
      .catch(() => setReconData(null))
      .finally(() => setReconLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, selectedFY, bizFilter]);

  // Cash/bank split toggle, shared by every export on this page; the last
  // choice sticks so month-end muscle memory holds.
  const [includeSplit, setIncludeSplit] = useState<boolean>(() => {
    try { return localStorage.getItem("gst_export_split_pref") === "1"; } catch { return false; }
  });
  const toggleSplit = (v: boolean) => {
    setIncludeSplit(v);
    try { localStorage.setItem("gst_export_split_pref", v ? "1" : "0"); } catch { /* private mode */ }
  };

  const TABS: { key: TabKey; label: string }[] = [
    { key: "summary", label: "Summary" },
    { key: "gstr1", label: "GSTR-1 (Outward)" },
    { key: "gstr3b", label: "GSTR-3B (Tax)" },
    // The purchase register: the app reads no 2B file to match it against (C-37). The key stays, for ?tab=gstr2b links.
    { key: "gstr2b", label: "Purchases (Inward)" },
    { key: "recon", label: "Reconciliation" },
    { key: "itc-ledger", label: "ITC Ledger" },
    { key: "aging", label: "ITC Aging" },
  ];

  // The credit the portal's credit ledger showed when the firm started with
  // the app, as at the start of a month (C-06): counted once, there.
  const firm = businesses.find((b) => String(b.id) === bizFilter);
  const [openingDraft, setOpeningDraft] = useState({ month: "", cgst: "0.00", sgst: "0.00", igst: "0.00" });
  const [savingOpening, setSavingOpening] = useState(false);
  useEffect(() => {
    setOpeningDraft({
      month: (firm?.opening_credit_month || "").slice(0, 7),
      cgst: firm?.opening_credit_cgst ?? "0.00",
      sgst: firm?.opening_credit_sgst ?? "0.00",
      igst: firm?.opening_credit_igst ?? "0.00",
    });
  }, [firm?.id, firm?.opening_credit_month, firm?.opening_credit_cgst, firm?.opening_credit_sgst, firm?.opening_credit_igst]);
  // The four years of months to choose from, newest first, and the one saved if it is older.
  const creditMonths = (() => {
    const now = new Date();
    const months = Array.from({ length: 48 }, (_, i) => new Date(now.getFullYear(), now.getMonth() - i, 1))
      .map((d) => [format(d, "yyyy-MM"), format(d, "MMMM yyyy")] as const);
    const saved = (firm?.opening_credit_month || "").slice(0, 7);
    return saved && !months.some(([value]) => value === saved)
      ? [...months, [saved, format(new Date(`${saved}-01T00:00:00`), "MMMM yyyy")] as const]
      : months;
  })();
  // Filed months at or after the chosen one, when the balance would change: their figures here change with it (review
  // of C-06).
  const savedOpening = {
    month: (firm?.opening_credit_month || "").slice(0, 7),
    cgst: firm?.opening_credit_cgst ?? "0.00", sgst: firm?.opening_credit_sgst ?? "0.00", igst: firm?.opening_credit_igst ?? "0.00",
  };
  const openingChanged = openingDraft.month !== savedOpening.month
    || (["cgst", "sgst", "igst"] as const).some((h) => Number(openingDraft[h]) !== Number(savedOpening[h]));
  const filedAfter = openingDraft.month && openingChanged
    ? filedPeriods
      .map((p) => `${p.year}-${String(p.month).padStart(2, "0")}`)
      .filter((month) => month >= openingDraft.month)
      .sort()
      .map((month) => format(new Date(`${month}-01T00:00:00`), "MMMM yyyy"))
    : [];
  const saveOpeningCredit = async () => {
    const amounts = [openingDraft.cgst, openingDraft.sgst, openingDraft.igst];
    if (!openingDraft.month && amounts.some((a) => Number(a) > 0)) {
      toast({ title: "Choose the month", description: "Pick the month whose start the balance is for.", variant: "destructive" });
      return;
    }
    setSavingOpening(true);
    try {
      await updateBusiness(bizFilter, {
        opening_credit_month: openingDraft.month ? `${openingDraft.month}-01` : null,
        opening_credit_cgst: openingDraft.cgst,
        opening_credit_sgst: openingDraft.sgst,
        opening_credit_igst: openingDraft.igst,
      });
      setSummaryVersion((v) => v + 1);
      toast({ title: "Saved", description: "The credit counts from the start of that month." });
    } catch (e) {
      toast({ title: "Save failed", description: formatApiError(e, "Could not save the credit balance."), variant: "destructive" });
    } finally {
      setSavingOpening(false);
    }
  };

  // ITC reclaim ledger (per-business) — only meaningful when one business is
  // selected. The All-Businesses view shows a hint instead of a form.
  const itcLedger = useITCLedger(bizFilter);
  const [ledgerDraft, setLedgerDraft] = useState<{ cgst: string; sgst: string; igst: string }>({ cgst: "0", sgst: "0", igst: "0" });
  const [ledgerSaved, setLedgerSaved] = useState(false);
  useEffect(() => {
    if (itcLedger.data) {
      setLedgerDraft({
        cgst: String(itcLedger.data.opening_cgst ?? "0"),
        sgst: String(itcLedger.data.opening_sgst ?? "0"),
        igst: String(itcLedger.data.opening_igst ?? "0"),
      });
    }
  }, [itcLedger.data]);

  const saveLedger = async () => {
    const updated = await itcLedger.save({
      opening_cgst: ledgerDraft.cgst,
      opening_sgst: ledgerDraft.sgst,
      opening_igst: ledgerDraft.igst,
    } as any);
    if (updated) {
      setLedgerSaved(true);
      setTimeout(() => setLedgerSaved(false), 2000);
      toast({ title: "Saved", description: "Opening ITC balance updated" });
    } else {
      toast({ title: "Save failed", description: "Could not update ledger", variant: "destructive" });
    }
  };

  // GSTR-3B Table 4 + reconciliation + aging from gstData (server-side)
  const table4 = gstData?.gstr3b_table4;
  const aging = gstData?.itc_aging;
  // Last year's purchases carrying GST in months not marked filed, from 1 Oct to 30 Nov while their credit is open
  // (asked for on 26 Oct 2026). The other checks see the period on screen only.
  const lastYear = gstData?.last_year_credit ?? null;

  // Filing-readiness scoreboard. Four signals derived from data already on
  // the page — no extra round-trip. Each check is either pass / warn / fail,
  // and the headline number is a rolled-up 0–4 score so users can answer
  // "am I safe to file this period?" at a glance without reading every
  // table. Deliberately conservative: ANY warn drops the score; expiring ITC
  // counts as a hard fail because it costs real money.
  //
  // While `isHydrating` is true we render a neutral "Checking…" state on each
  // check instead of false-negatives ("No data in period" when the request
  // is just slow). The card stays the same shape so layout doesn't jump.
  const readiness = useMemo(() => {
    const hasData = gstr1Rows.length > 0 || (gstr3b.output_tax.total || 0) > 0 || (gstr3b.input_tax_credit.total || 0) > 0;
    // Within 60 days of the cutoff counts too: the check skipped that bucket and
    // called the 60-180-day one "due within 90 days" (C-20). Aging assumes no
    // credit has been claimed yet, so each count says "unless claimed".
    const expiredCount = aging?.buckets?.expired?.count || 0;
    const freshCount = aging?.buckets?.fresh?.count || 0;
    const warningCount = aging?.buckets?.warning?.count || 0;
    const itcSafe = expiredCount === 0 && freshCount === 0 && warningCount === 0;
    const itcWarn = expiredCount === 0 && !itcSafe;

    if (isHydrating) {
      const placeholder = (key: string, label: string) => ({
        key, ok: false, pending: true, label, detail: "Checking…",
      });
      // From 1 Oct to 30 Nov last year's credit comes as a fourth check: its place is kept while the page loads, so on a
      // phone the panel doesn't grow a row once it comes (review of G9, M1).
      const creditSeason = [9, 10].includes(new Date().getMonth());
      const checks = [
        placeholder("data", "Filing data"),
        placeholder("itc", "ITC cutoff"),
        placeholder("balance", "Tax ledger"),
        ...(creditSeason ? [placeholder("last-year", "Last year's credit")] : []),
      ];
      return { checks, passed: 0, total: checks.length, ready: false, hydrating: true };
    }

    const checks = [
      {
        key: "data",
        ok: hasData,
        label: hasData ? "Has filing data" : "No data in period",
        detail: hasData ? `${gstr1Rows.length} rate slab${gstr1Rows.length === 1 ? "" : "s"}` : "Select a period with activity",
      },
      {
        key: "itc",
        ok: itcSafe,
        warn: itcWarn,
        label: expiredCount > 0 ? "ITC past cutoff" : freshCount > 0 ? "ITC cutoff close" : warningCount > 0 ? "ITC nearing cutoff" : "ITC inside cutoff",
        detail: expiredCount > 0
          ? `${pluralize(expiredCount, "purchase")} past the cutoff: forfeit, unless claimed already`
          : freshCount > 0
            ? `${pluralize(freshCount, "purchase")} within 60 days of the cutoff, unless claimed already`
            : warningCount > 0
              ? `${pluralize(warningCount, "purchase")} within 180 days of the cutoff, unless claimed already`
              // It sees this period's purchases only (review of C-20).
              : "This period's purchases are inside the cutoff",
        href: itcSafe ? undefined : "?tab=aging",
      },
      {
        key: "balance",
        ok: gstr3b.input_tax_credit.total > 0 || gstr3b.output_tax.total > 0,
        label: "Tax ledger populated",
        detail: gstr3b.input_tax_credit.total === 0 && gstr3b.output_tax.total === 0 ? "Awaiting invoices" : "Output + ITC computed",
      },
      ...(lastYear ? [{
        key: "last-year",
        ok: lastYear.purchases === 0,
        warn: lastYear.purchases > 0,
        // Always true, as the user asked (review of G9): a month with no purchase carrying GST may not be marked filed,
        // and one holding old gold bought without GST counts none of it.
        label: lastYear.purchases ? `FY ${lastYear.fy} credit closes ${dayMonth(lastYear.closes)}` : `No FY ${lastYear.fy} purchases with GST in months not marked filed`,
        detail: lastYear.purchases
          ? `${pluralize(lastYear.purchases, "purchase")} with GST in months not marked filed`
          : `Their credit closes ${dayMonth(lastYear.closes, true)}`,
      }] : []),
    ];
    const passed = checks.filter((c) => c.ok).length;
    const total = checks.length;
    return { checks, passed, total, ready: passed === total, hydrating: false };
  }, [gstr1Rows.length, gstr3b.output_tax.total, gstr3b.input_tax_credit.total, aging, lastYear, isHydrating]);

  return (
    <div className={cn("space-y-4", isMobile ? "p-4 pb-24" : "p-6 lg:p-8 space-y-5")}>
      <Breadcrumbs items={[{ label: "Reports", href: "/billing/reports" }, { label: "GST" }]} />

      {/* Header */}
      <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4 }}
        className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <div className={cn("rounded-2xl bg-gradient-to-br from-chart-2/20 to-chart-2/5 border border-chart-2/20 flex items-center justify-center", isMobile ? "w-10 h-10" : "w-12 h-12")}>
            <BarChart3 className="w-5 h-5 text-chart-2" />
          </div>
          <div>
            <h1 className={cn("font-display font-bold text-foreground tracking-tight", isMobile ? "text-lg" : "text-2xl")}>GST</h1>
            <p className="text-xs text-muted-foreground">{selectedMonth === "All" ? "Full Year" : selectedMonth} · FY {selectedFY}</p>
          </div>
        </div>
        {activeTab === "summary" && (
          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground cursor-pointer select-none">
              <input type="checkbox" checked={includeSplit} onChange={(e) => toggleSplit(e.target.checked)} className="rounded" /> Cash/bank split
            </label>
            <button onClick={handleDownloadCSV} className={cn("premium-btn-primary text-[12px]", isMobile ? "h-9" : "")}><Download className="w-4 h-4" /> Download CSV</button>
          </div>
        )}
      </motion.div>

      {/* Period + business filters (drive ALL tabs) */}
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.15 }}
        className="space-y-3">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <button onClick={() => setUseCustomRange(false)} className={cn("px-3 py-1.5 rounded-lg text-[11px] font-medium border transition-all", !useCustomRange ? "bg-primary/15 border-primary/30 text-primary" : "bg-muted/50 border-border/40 text-muted-foreground hover:text-foreground")}>By Month</button>
            <button onClick={() => setUseCustomRange(true)} className={cn("px-3 py-1.5 rounded-lg text-[11px] font-medium border transition-all", useCustomRange ? "bg-primary/15 border-primary/30 text-primary" : "bg-muted/50 border-border/40 text-muted-foreground hover:text-foreground")}>Custom Range</button>
          </div>
          {/* Business filter — visible on mobile too. Hiding it before meant
              mobile users couldn't scope GST math to a specific business and
              might mistake combined figures for single-business totals. */}
          <select value={bizFilter} onChange={(e) => setBizFilter(e.target.value)} className={cn("premium-select w-auto text-[13px]", isMobile && "flex-1 min-w-0 text-[12px]")}><option value="all">All Businesses</option>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
        </div>
        {useCustomRange ? (
          <DateRangePicker startDate={customStart} endDate={customEnd} onStartChange={setCustomStart} onEndChange={setCustomEnd} fyStart={fyStart} />
        ) : (
          /* relative wrapper + right-edge fade: at 375px most month pills sit
             off-screen in this scroll strip with nothing signalling "more
             this way". Fade only on mobile, where the strip actually scrolls. */
          <div className={cn("relative", isMobile && "flow-root")}>
            <div className={cn("flex", isMobile ? PHONE_STRIP : "rounded-xl border border-border flex-shrink-0")}>
              <button onClick={() => setSelectedMonth("All")} className={cn("px-3 py-2 text-[11px] font-medium transition-all whitespace-nowrap", isMobile ? PILL_TAP_AREA : PILL_TAP, selectedMonth === "All" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-secondary/40")}>All</button>
              {MONTHS.map((m) => (
                <button key={m} onClick={() => setSelectedMonth(m)} className={cn("px-2 py-2 text-[11px] font-medium transition-all whitespace-nowrap", isMobile ? PILL_TAP_AREA : PILL_TAP, selectedMonth === m ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-secondary/40")}>{m.slice(0, 3)}</button>
              ))}
            </div>
            {isMobile && <div aria-hidden className={PHONE_STRIP_FRAME} />}
            {isMobile && <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-background to-transparent" />}
          </div>
        )}
      </motion.div>

      {/* Filed-period lock + CA bundle: exists only at the granularity a
          return is filed at — one business, one month. */}
      {periodSelected && (
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          {lockedPeriod ? (
            <>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-success/10 text-success border border-success/25 px-3 py-1.5 font-semibold">
                <Lock className="w-3.5 h-3.5" /> {selectedMonth} {lockY} — filed &amp; locked
              </span>
              {canDelete && <button onClick={handleUnlockMonth} disabled={lockBusy} className="premium-btn-ghost h-8 text-[12px] disabled:opacity-50">Unlock…</button>}
            </>
          ) : canCreate && (
            <button onClick={handleLockMonth} disabled={lockBusy} className="premium-btn-ghost h-8 text-[12px] disabled:opacity-50" title="After the CA files this month, lock it so no edit can silently diverge from the filed return">
              <Lock className="w-3.5 h-3.5" /> Mark {selectedMonth} {lockY} as filed &amp; lock
            </button>
          )}
          <button onClick={handleCABundle} disabled={bundleBusy} className="premium-btn-ghost h-8 text-[12px] disabled:opacity-50" title="GSTR-1 portal JSON + GSTR-3B JSON + summary CSV for this month, consistently named">
            {bundleBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileJson className="w-3.5 h-3.5" />} CA bundle
          </button>
        </div>
      )}

      {/* Stats — compact, dense, and importantly: don't render "₹0" while
          the API is in flight. Show a skeleton dash instead so users don't
          think the period has zero data when it just hasn't loaded yet.
          Uses compact-currency (₹2.86L) so a 4-column grid doesn't have to
          cram ₹1,39,363.59 into a stat card on a 1280px screen. The full
          amount is in the title attribute for accessibility.

          5-card layout: Outward · Output Tax · Period ITC · Credit brought
          forward · Net Tax. The credit tile clicks through to the ITC
          Ledger tab, where the firm's starting credit is entered (C-06). */}
      <motion.div variants={stagger} initial="hidden" animate="visible" className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {[
          { key: "outward", label: "Outward Supply", raw: totalOutward - notesValue, color: "text-chart-1",
            sub: notesValue ? `Sales + tax + round-off, less credit notes ${formatMoney(notesValue)}` : "Sales + tax + round-off" },
          { key: "output", label: "Output Tax", raw: totalOutwardTax, color: "text-chart-3",
            sub: carried.total > 0 ? `${formatMoney(carried.total)} carried to next month's tax` : "CGST + SGST + IGST" },
          { key: "itc", label: "Period ITC", raw: totalITC, color: "text-success", sub: "Current period only" },
          {
            key: "carry",
            label: "Credit brought forward",
            raw: brought ? brought.total : null,
            color: brought && brought.total > 0 ? "text-success" : "text-muted-foreground",
            sub: brought ? "Unused credit from earlier months" : noNetTax,
            interactive: true,
          },
          netTax === null
            ? { key: "net", label: "Net Tax", raw: null, color: "text-muted-foreground", sub: noNetTax }
            : { key: "net", label: "Net Tax", raw: netTax, color: netTax > 0 ? "text-destructive" : "text-success",
                sub: carriedOn > 0 ? `Payable · ${formatMoney(carriedOn)} carried on to ${carriedTo}` : "Payable after ITC (Rule 88A)" },
        ].map((s) => {
          const Cmp: any = s.interactive ? "button" : "div";
          return (
            <motion.div key={s.key} variants={fadeUp}>
              <Cmp
                {...(s.interactive ? { onClick: () => setTab("itc-ledger"), type: "button" } : {})}
                className={cn(
                  "stat-card rounded-2xl p-4 w-full h-full text-left transition-all",
                  s.interactive && "hover:bg-secondary/30 hover:border-primary/30 cursor-pointer"
                )}
                title={isHydrating ? "Loading" : s.raw === null ? s.sub : formatMoney(s.raw)}
              >
                <p className="text-[10px] sm:text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">{s.label}</p>
                {isHydrating ? (
                  <div className="mt-1.5 h-6 w-16 rounded bg-muted/40 animate-pulse" />
                ) : (
                  <p className={cn("font-display font-bold mt-1 tabular-nums", s.color, isMobile ? "text-base" : "text-xl")}>
                    {s.raw === null ? "—" : formatCompactCurrency(s.raw)}
                  </p>
                )}
                <p className="text-[10px] text-muted-foreground/80 mt-0.5 line-clamp-2">{s.sub}</p>
              </Cmp>
            </motion.div>
          );
        })}
      </motion.div>

      {/* Filing-readiness scoreboard — at-a-glance "am I safe to file?".
          While loading, every check shows a neutral "Checking…" rather than
          falsely claiming "no data" before the API resolves. */}
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }}
        className={cn("rounded-2xl p-4 border",
          readiness.hydrating ? "bg-muted/20 border-border/40" :
          readiness.ready ? "bg-success/5 border-success/20" :
          readiness.passed >= readiness.total - 1 ? "bg-warning/5 border-warning/20" : "bg-destructive/5 border-destructive/20"
        )}>
        <div className="flex items-start gap-3 flex-wrap">
          <div className={cn("w-10 h-10 rounded-xl flex items-center justify-center shrink-0",
            readiness.hydrating ? "bg-muted/30 text-muted-foreground" :
            readiness.ready ? "bg-success/10 text-success" : "bg-warning/10 text-warning"
          )}>
            {readiness.hydrating ? <Loader2 className="w-5 h-5 animate-spin" /> :
              readiness.ready ? <CheckCircle2 className="w-5 h-5" /> : <AlertTriangle className="w-5 h-5" />}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-baseline gap-2 flex-wrap">
              <p className="text-[13px] font-semibold text-foreground">Filing readiness</p>
              <span className="text-[11px] text-muted-foreground">
                {readiness.hydrating ? (
                  <span>Checking the four signals…</span>
                ) : (
                  <>
                    <span className={cn("font-bold tabular-nums", readiness.ready ? "text-success" : readiness.passed >= readiness.total - 1 ? "text-warning" : "text-destructive")}>{readiness.passed}</span>
                    <span className="text-muted-foreground">/{readiness.total} checks passing</span>
                  </>
                )}
              </span>
            </div>
            <div className="mt-2 grid gap-2 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
              {readiness.checks.map((c) => {
                const pending = (c as any).pending;
                const cls = pending ? "text-muted-foreground" : c.ok ? "text-success" : (c as any).warn ? "text-warning" : "text-destructive";
                const Icon = pending ? Loader2 : c.ok ? CheckCircle2 : (c as any).warn ? AlertTriangle : XCircle;
                const inner = (
                  <div className="flex items-start gap-2 p-2 rounded-lg bg-secondary/20 border border-border/30 hover:bg-secondary/30 transition-colors">
                    <Icon className={cn("w-3.5 h-3.5 shrink-0 mt-0.5", cls, pending && "animate-spin")} />
                    <div className="min-w-0">
                      <p className={cn("text-[11px] font-semibold", cls)}>{c.label}</p>
                      <p className="text-[10px] text-muted-foreground truncate">{c.detail}</p>
                    </div>
                  </div>
                );
                return (c as any).href && !pending ? (
                  <button key={c.key} onClick={() => setTab("aging")} className="text-left">{inner}</button>
                ) : (
                  <div key={c.key}>{inner}</div>
                );
              })}
            </div>
          </div>
        </div>
      </motion.div>


      {/* Monthly tax trend — compact header with YTD totals so a flat chart
          (e.g. early in the FY when only Apr has data) still conveys useful
          info at a glance. Shrunk vertical footprint by ~30% so it doesn't
          dominate the page. */}
      <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.25, duration: 0.5 }}
        className="elevated-card rounded-2xl p-4">
        <div className="flex items-baseline justify-between gap-3 flex-wrap mb-2">
          <h2 className="text-[12px] font-display font-semibold text-foreground uppercase tracking-wider">Monthly tax trend</h2>
          <div className="flex items-center gap-4 text-[11px]">
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-2.5 h-2.5 rounded-sm bg-[hsl(var(--chart-1))]" />
              {/* From the bills' stats, which hold no credit notes (R1-F11): said, beside the cards that are net of them. */}
              <span className="text-muted-foreground">Output on bills, before credit notes</span>
              <span className="font-semibold text-foreground tabular-nums">{formatCompactCurrency(monthlyTax.reduce((s, m) => s + (m.output * 1000), 0))}</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-2.5 h-2.5 rounded-sm bg-[hsl(var(--chart-2))]" />
              <span className="text-muted-foreground">ITC</span>
              <span className="font-semibold text-foreground tabular-nums">{formatCompactCurrency(monthlyTax.reduce((s, m) => s + (m.itc * 1000), 0))}</span>
            </span>
          </div>
        </div>
        <div className={cn(isMobile ? "h-[140px]" : "h-[160px]")}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={monthlyTax} barGap={2} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
              <XAxis dataKey="month" tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 10 }} axisLine={false} tickLine={false} interval={0} tickFormatter={isMobile ? (v: string) => v.slice(0, 1) : undefined} />
              {/* Tick + tooltip both go through formatChartK so we don't
                  render "8.0Lk" / "₹6107.2k" — the chart datum is already in
                  thousands, so values ≥ 100 are lakhs (1L = 100k). */}
              <YAxis tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 10 }} axisLine={false} tickLine={false} width={36} tickFormatter={(v) => formatChartK(v, false)} />
              <Tooltip contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 12, fontSize: 12, color: "hsl(var(--foreground))" }} itemStyle={{ color: "hsl(var(--foreground))" }} formatter={(value: number) => [formatChartK(value), undefined]} />
              <Bar dataKey="output" name="Output, bills before credit notes" fill="hsl(var(--chart-1))" radius={[4, 4, 0, 0]}>
                {monthlyTax.map((entry, i) => <Cell key={i} fill={entry.isCurrent ? "hsl(var(--primary))" : "hsl(var(--chart-1))"} opacity={entry.isCurrent ? 1 : 0.6} />)}
              </Bar>
              <Bar dataKey="itc" name="ITC" fill="hsl(var(--chart-2))" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </motion.div>

      {/* Tabs */}
      <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.35, duration: 0.5 }}
        className="elevated-card rounded-2xl overflow-hidden">
        {/* 4 of the 5 GSTR tabs sit off-screen at 375px — fade signals the
            scroll. from-card because this strip lives inside the elevated card. */}
        <div className="relative">
          <div className="flex border-b border-border/50 overflow-x-auto">
            {TABS.map((t) => (
              <button key={t.key} onClick={() => setTab(t.key)} className={cn("px-5 py-3 text-[12px] font-semibold border-b-2 -mb-px transition-all whitespace-nowrap", activeTab === t.key ? "border-primary text-primary" : "border-transparent text-muted-foreground")}>
                {t.label}
              </button>
            ))}
          </div>
          <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-card to-transparent md:hidden" />
        </div>

        {/* Summary tab — rate slab + GSTR-3B + HSN */}
        {activeTab === "summary" && (
          <div className="p-5 space-y-5">
            {/* Rate slab breakdown — split "Total Tax" (CGST+SGST+IGST) from
                "Inv. Total" (taxable + tax). Previously a single "Total Tax"
                column showed the gross invoice total, which made a 3% slab
                look like it taxed at 100% (₹37L taxable → ₹38L "Total Tax").
                Now the math is unambiguous and matches GSTR-1 conventions. */}
            <div className="space-y-2">
              <h3 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">Rate-wise Breakdown (Outward)</h3>
              <div className="overflow-x-auto rounded-lg border border-border/40">
                <table className="table-premium text-[12px]">
                  <thead><tr>{totalSecond(isMobile, "Total Tax", ["Rate", "Taxable", "CGST", "SGST", "IGST", "Total Tax", "Inv. Total", "Invoices"].map((h) => <th key={h}>{h}</th>))}</tr></thead>
                  <tbody>
                    {gstr1Rows.map((r: any, i: number) => (
                      <motion.tr key={r.rate} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.4 + i * 0.05 }}>
                        {totalSecond(isMobile, "Total Tax", [
                          <td key="Rate"><span className="premium-badge bg-primary/12 text-primary">{r.rate}%</span></td>,
                          <td key="Taxable" className="font-medium text-foreground tabular-nums">{formatMoney(r.taxable)}</td>,
                          <td key="CGST" className="tabular-nums">{formatMoney(r.cgst)}</td>,
                          <td key="SGST" className="tabular-nums">{formatMoney(r.sgst)}</td>,
                          <td key="IGST" className="tabular-nums">{formatMoney(r.igst)}</td>,
                          <td key="Total Tax" className="font-semibold text-foreground tabular-nums">{formatMoney(r.tax_total)}</td>,
                          <td key="Inv. Total" className="tabular-nums text-muted-foreground">{formatMoney(r.gross_total)}</td>,
                          <td key="Invoices">
                            <RouterLink
                              to={`/billing/invoice/list?gst_rate=${r.rate}&start_date=${startDate}&end_date=${endDate}${bizFilter !== "all" ? `&business_id=${bizFilter}` : ""}&type=outward`}
                              className="text-primary hover:underline tabular-nums"
                              title="See every invoice behind this slab"
                            >
                              {r.invoice_count} ↗
                            </RouterLink>
                          </td>,
                        ])}
                      </motion.tr>
                    ))}
                    {gstr1Rows.length === 0 && <tr><td colSpan={8} className="text-center py-12 text-muted-foreground">{summaryLoading ? <span className="flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</span> : "No data for selected period"}</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>

            {/* GSTR-3B summary table — five rows:
                  Output Tax · Period ITC · Credit brought forward ·
                  Effective ITC · Net Tax Payable.
                The Net Tax row is the cash due once each month's tax is paid
                from the credit on hand then, earlier months' included (C-01). */}
            <div className="space-y-2">
              <h3 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">GSTR-3B Summary</h3>
              <div className="overflow-x-auto rounded-lg border border-border/40">
                <table className="table-premium text-[12px]">
                  <thead><tr>{totalSecond(isMobile, "total", [<th key="label"></th>, <th key="cgst" className="text-right">CGST</th>, <th key="sgst" className="text-right">SGST</th>, <th key="igst" className="text-right">IGST</th>, <th key="total" className="text-right">Total</th>])}</tr></thead>
                  <tbody>
                    {/* With credit notes, the bills' tax, the notes' and what is reported, net (C-30). */}
                    {notes3b && (<>
                      <tr>
                        {totalSecond(isMobile, "total", [
                          <td key="label" className="font-medium">Output Tax (Sales) · Bills</td>,
                          ...(["cgst", "sgst", "igst", "total"] as const).map((h) => (
                            <td key={h} className={cn("text-right tabular-nums", h === "total" && "font-semibold")}>{formatMoney(gstr3b.output_tax[h] + notes3b[h])}</td>
                          )),
                        ])}
                      </tr>
                      <tr>
                        {totalSecond(isMobile, "total", [
                          <td key="label" className="font-medium text-primary">Less credit notes</td>,
                          ...(["cgst", "sgst", "igst", "total"] as const).map((h) => (
                            <td key={h} className={cn("text-right tabular-nums", h === "total" && "font-semibold")}>{formatMoney(-notes3b[h] || 0)}</td>
                          )),
                        ])}
                      </tr>
                    </>)}
                    {carried.total > 0 && (
                      <tr>
                        {totalSecond(isMobile, "total", [
                          <td key="label" className="font-medium text-primary">+ Carried to next month's tax</td>,
                          ...(["cgst", "sgst", "igst", "total"] as const).map((h) => (
                            <td key={h} className={cn("text-right tabular-nums", h === "total" && "font-semibold")}>{formatMoney(carried[h])}</td>
                          )),
                        ])}
                      </tr>
                    )}
                    <tr>
                      {totalSecond(isMobile, "total", [
                        <td key="label" className="font-medium">{notes3b ? "Output Tax · To report" : "Output Tax (Sales)"}</td>,
                        <td key="cgst" className="text-right tabular-nums">{formatMoney(toReport.cgst)}</td>,
                        <td key="sgst" className="text-right tabular-nums">{formatMoney(toReport.sgst)}</td>,
                        <td key="igst" className="text-right tabular-nums">{formatMoney(toReport.igst)}</td>,
                        <td key="total" className="text-right font-semibold tabular-nums">{formatMoney(toReport.total)}</td>,
                      ])}
                    </tr>
                    <tr>
                      {totalSecond(isMobile, "total", [
                        <td key="label" className="font-medium text-success">Period ITC</td>,
                        <td key="cgst" className="text-right text-success tabular-nums">{formatMoney(gstr3b.input_tax_credit.cgst)}</td>,
                        <td key="sgst" className="text-right text-success tabular-nums">{formatMoney(gstr3b.input_tax_credit.sgst)}</td>,
                        <td key="igst" className="text-right text-success tabular-nums">{formatMoney(gstr3b.input_tax_credit.igst)}</td>,
                        <td key="total" className="text-right font-semibold text-success tabular-nums">{formatMoney(gstr3b.input_tax_credit.total)}</td>,
                      ])}
                    </tr>
                    <tr>
                      {totalSecond(isMobile, "total", [
                        <td key="label" className="font-medium text-success">+ Credit brought forward</td>,
                        <td key="cgst" className="text-right text-success tabular-nums">{formatMoney(broughtHeads.cgst)}</td>,
                        <td key="sgst" className="text-right text-success tabular-nums">{formatMoney(broughtHeads.sgst)}</td>,
                        <td key="igst" className="text-right text-success tabular-nums">{formatMoney(broughtHeads.igst)}</td>,
                        <td key="total" className="text-right font-semibold text-success tabular-nums">{formatMoney(broughtHeads.total)}</td>,
                      ])}
                    </tr>
                    {applied && (
                      <tr>
                        {totalSecond(isMobile, "total", [
                          <td key="label" className="font-medium text-success">
                            <span className="block">± Portal balance, start of {format(new Date(`${applied.month}T00:00:00`), "MMMM yyyy")}</span>
                            <span className="block text-[10px] font-normal text-muted-foreground">in place of {formatMoney(applied.replaced.total)}</span>
                          </td>,
                          // Less credit than the app counted is a loss: not shown in green.
                          ...(["cgst", "sgst", "igst", "total"] as const).map((h) => (
                            <td key={h} className={cn("text-right tabular-nums", h === "total" && "font-semibold",
                              portalChange(h) < 0 ? "text-destructive" : "text-success")}>{formatMoney(portalChange(h))}</td>
                          )),
                        ])}
                      </tr>
                    )}
                    <tr className="border-t border-border/40 bg-foreground/[0.02]">
                      {totalSecond(isMobile, "total", [
                        <td key="label" className="font-medium text-success">= Effective ITC</td>,
                        <td key="cgst" className="text-right text-success tabular-nums">{formatMoney(gstr3b.input_tax_credit.cgst + broughtHeads.cgst + portalChange("cgst"))}</td>,
                        <td key="sgst" className="text-right text-success tabular-nums">{formatMoney(gstr3b.input_tax_credit.sgst + broughtHeads.sgst + portalChange("sgst"))}</td>,
                        <td key="igst" className="text-right text-success tabular-nums">{formatMoney(gstr3b.input_tax_credit.igst + broughtHeads.igst + portalChange("igst"))}</td>,
                        <td key="total" className="text-right font-semibold text-success tabular-nums">{formatMoney(effective.effective_itc)}</td>,
                      ])}
                    </tr>
                    <tr className="border-t-2 border-border">
                      {totalSecond(isMobile, "total", [
                        <td key="label" className="font-bold">Net Tax Payable</td>,
                        ...(["cgst", "sgst", "igst"] as const).map((h) => (
                          <td key={h} className={cn("text-right font-bold tabular-nums", cash && cash[h] > 0 ? "text-destructive" : "text-success")}>
                            {cash ? formatMoney(cash[h]) : "—"}
                          </td>
                        )),
                        <td key="total" className={cn("text-right font-bold text-lg tabular-nums", netTax !== null && netTax > 0 ? "text-destructive" : "text-success")}>
                          {netTax === null ? "—" : formatMoney(netTax)}
                        </td>,
                      ])}
                    </tr>
                    {carriedOn > 0 && effective.effective_carry_forward && (
                      <tr>
                        {totalSecond(isMobile, "total", [
                          <td key="label" className="font-medium text-success">ITC carried on</td>,
                          ...(["cgst", "sgst", "igst"] as const).map((h) => (
                            <td key={h} className="text-right text-success tabular-nums">{formatMoney(effective.effective_carry_forward[h])}</td>
                          )),
                          <td key="total" className="text-right font-semibold text-success tabular-nums">{formatMoney(carriedOn)}</td>,
                        ])}
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {carried.total > 0 && (
                <p className="text-[12px] text-foreground px-1">
                  {formatMoney(carried.total)} carried to next month's tax: the credit notes are more than the sales, so
                  nothing is reported below 0 and the rest lowers the next month's output tax (the portal's negative liability).
                </p>
              )}
              {/* How the payable was reached, so it can be checked against the books. */}
              <p className="text-[11px] text-muted-foreground px-1">
                {netTax === null
                  ? (gstData?.net_payable_note || "Pick one firm to see its net payable.")
                  : "Payable is the cash due after ITC is used in the legal order (Rule 88A): IGST credit first, against IGST, then CGST and SGST; CGST and SGST credit after that, never against each other."}
              </p>
            </div>

            {/* HSN summary — "Total Value" (gross = taxable + tax) is the
                column the GST portal asks for in GSTR-1's HSN section. The
                old single-word "Total" header was ambiguous (Total of what?
                Tax? Items?) — clarified here. */}
            <div className="space-y-2">
              <h3 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">HSN Summary</h3>
              <div className="overflow-x-auto rounded-lg border border-border/40">
                <table className="table-premium text-[12px]">
                  <thead><tr>{totalSecond(isMobile, "Total Value", [<th key="HSN Code">HSN Code</th>, ...["Qty", "Taxable", "CGST", "SGST", "IGST", "Total Value", "Items"].map((t) => <th key={t} className="text-right">{t}</th>)])}</tr></thead>
                  <tbody>
                    {hsnRows.map((h: any, i: number) => (
                      <motion.tr key={h.hsn_code} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.03 }}>
                        {totalSecond(isMobile, "Total Value", [
                          <td key="HSN Code"><span className="premium-badge bg-chart-2/12 text-chart-2 font-mono">{h.hsn_code || "N/A"}</span></td>,
                          <td key="Qty" className="text-right tabular-nums">{Number(h.qty || 0).toFixed(3)}</td>,
                          <td key="Taxable" className="text-right font-medium tabular-nums">{formatMoney(h.taxable)}</td>,
                          <td key="CGST" className="text-right tabular-nums">{formatMoney(h.cgst)}</td>,
                          <td key="SGST" className="text-right tabular-nums">{formatMoney(h.sgst)}</td>,
                          <td key="IGST" className="text-right tabular-nums">{formatMoney(h.igst)}</td>,
                          <td key="Total Value" className="text-right font-semibold tabular-nums">{formatMoney(h.total)}</td>,
                          <td key="Items" className="text-right text-muted-foreground">{h.count}</td>,
                        ])}
                      </motion.tr>
                    ))}
                    {hsnRows.length === 0 && <tr><td colSpan={8} className="text-center py-12 text-muted-foreground">{summaryLoading ? <span className="flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</span> : "No data"}</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* GSTR-1 filing tab */}
        {activeTab === "gstr1" && (
          <div className="p-5">
            {exportLoading || !exGstr1 ? (
              <div className="p-8 text-center text-muted-foreground text-sm flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading GSTR-1…</div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <h3 className="text-[14px] font-semibold">GSTR-1 — Outward Supplies</h3>
                  <div className="flex items-center gap-2 flex-wrap">
                    {/* The portal file is the one to upload: it leads (C-18). */}
                    <button
                      onClick={handleDownloadPortalJSON}
                      disabled={!portalReady || portalBusy}
                      title={portalReady ? "GSTN offline-tool import file for the selected business and month" : "Select one business and one month (not All / custom range) to build a portal file"}
                      className="premium-btn-primary text-[12px] h-9 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {portalBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileJson className="w-3.5 h-3.5" />} Portal JSON
                    </button>
                    <button onClick={() => handleDownloadJSON("gstr1")} className="premium-btn-ghost text-[12px] h-9"><FileJson className="w-3.5 h-3.5" /> Raw data (not for upload)</button>
                  </div>
                </div>
                {/* The reason was only in the button's tooltip, which phones don't show. */}
                {!portalReady && <p className="text-[12px] text-muted-foreground">Pick one firm and one month for the portal file.</p>}
                {/* What the portal file leaves out, and what to check before uploading it, with where to fix each (C-04). */}
                {(["skipped", "check"] as const).map((level) => {
                  const list = (portalCheck?.issues || []).filter((i) => i.level === level);
                  if (!list.length) return null;
                  const tone = level === "skipped" ? "border-destructive/45 bg-destructive/[0.08] text-destructive" : "border-warning/45 bg-warning/[0.08] text-warning";
                  return (
                    <section key={level} className={cn("rounded-xl border px-4 py-3.5 space-y-2.5", tone)}>
                      <h4 className="flex items-center gap-2 text-[14px] font-semibold">
                        {level === "skipped" ? <AlertCircle className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
                        {level === "skipped" ? `Left out of the portal file (${list.length})` : `In the file, but check before uploading (${list.length})`}
                      </h4>
                      {list.map((i, n) => (
                        <div key={n} className="flex justify-between gap-4 text-[13px] leading-relaxed text-foreground">
                          <span><b>{i.title}</b>{i.date ? ` · ${formatDate(i.date)}` : ""}{i.amount ? ` · ${formatMoney(Number(i.amount))}` : ""} — {i.detail}</span>
                          <RouterLink
                            to={i.link === "customer" ? `/billing/customer/${i.customer_id}`
                              : i.link === "bills" ? `/billing/invoice/list?business_id=${bizFilter}&start_date=${startDate}&end_date=${endDate}&type=outward`
                              : `/billing/invoice/${i.invoice_id}`}
                            // Named after its bill: a list of "Open bill" links read the same (review of C-04).
                            aria-label={i.link === "customer" ? `Open the customer on bill ${i.title}`
                              : i.link === "bills" ? "See the month's bills" : `Open bill ${i.title}`}
                            className="text-primary hover:underline whitespace-nowrap shrink-0"
                          >
                            {i.link === "customer" ? "Open customer" : i.link === "bills" ? "See bills" : "Open bill"}
                          </RouterLink>
                        </div>
                      ))}
                    </section>
                  );
                })}
                {/* A check that failed looked like a clean month (review of C-04). */}
                {portalReady && portalFailed && (
                  <p className="flex items-center gap-2 text-[13px] text-warning"><AlertTriangle className="w-4 h-4 shrink-0" />{`Couldn't check the portal file: ${portalFailed}`}</p>
                )}
                {portalReady && portalCheck && portalCheck.issues.length === 0 && (
                  <p className="flex items-center gap-2 text-[13px] text-success"><CheckCircle2 className="w-4 h-4 shrink-0" />Nothing left out of the portal file, and nothing to check.</p>
                )}
                <div className="space-y-2">
                  <h4 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">B2B — Registered Dealers ({pluralize(exGstr1.b2b?.length || 0, "party", "parties")})</h4>
                  {(exGstr1.b2b || []).length > 0 ? (
                    // No minimum width on a phone: spread over 480 px, the right-aligned total sat past the edge; and on a
                    // phone 12 px a side in its cells and the GSTIN at 12 px, or at 320 px it still did (review, m5).
                    <div className="overflow-x-auto"><table className="table-premium text-[12px] sm:min-w-[480px] max-sm:[&_th]:!px-3 max-sm:[&_td]:!px-3">
                      <thead><tr>{totalSecond(isMobile, "Total Value", [<th key="GSTIN">GSTIN</th>, <th key="Invoices" className="text-right">Invoices</th>, <th key="Total Value" className="text-right">Total Value</th>])}</tr></thead>
                      <tbody>
                        {exGstr1.b2b.map((party: any) => (
                          <tr key={party.ctin}>
                            {totalSecond(isMobile, "Total Value", [
                              <td key="GSTIN" className="font-mono max-sm:text-[12px]">{party.ctin}</td>,
                              <td key="Invoices" className="text-right">{party.inv.length}</td>,
                              <td key="Total Value" className="text-right font-semibold">{formatMoney(party.inv.reduce((s: number, i: { val: number }) => s + i.val, 0))}</td>,
                            ])}
                          </tr>
                        ))}
                      </tbody>
                    </table></div>
                  ) : <p className="text-[12px] text-muted-foreground">No B2B invoices</p>}
                </div>
                {/* B2CL: every invoice was in the export but none on the tab, so the sections didn't add up (C-03). */}
                {(exGstr1.b2cl || []).length > 0 && (
                  <section className="rounded-xl border border-primary/45 p-3.5 space-y-2">
                    <div className="flex items-center gap-2.5">
                      <h4 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">B2CL — unregistered, other State, over ₹1 lakh ({pluralize(exGstr1.b2cl.length, "invoice")})</h4>
                    </div>
                    {/* On a phone B2B's cells, and the bill number free to wrap (after "/" and "-"): a prefixed number
                        (KGH/2026-27/32) and 20 px a side put the value up to 54 px past a 320 px phone's edge (review 2,
                        Minor 1). No minimum width: the columns are wider than 640 px anyway. */}
                    <div className="overflow-x-auto"><table className="table-premium text-[12px] whitespace-nowrap max-sm:[&_th]:!px-3 max-sm:[&_td]:!px-3">
                      <thead><tr>{totalSecond(isMobile, "Invoice value", [<th key="Invoice">Invoice</th>, <th key="Date">Date</th>, <th key="Place of supply">Place of supply</th>, ...["Rate", "Taxable", "IGST", "Invoice value"].map((t) => <th key={t} className="text-right">{t}</th>)])}</tr></thead>
                      <tbody>
                        {exGstr1.b2cl.flatMap((entry: { pos: string; inv: PortalInvoice[] }) => entry.inv.map((inv) => {
                          const [dd, mm, yyyy] = String(inv.idt).split("-");
                          const day = `${yyyy}-${mm}-${dd}`;
                          const items = inv.itms;
                          return (
                            <tr key={`${entry.pos}-${inv.inum}`}>
                              {totalSecond(isMobile, "Invoice value", [
                                // By id: by number, a purchase numbered the same opened a picker (review of C-03).
                                <td key="Invoice" className="max-sm:whitespace-normal">{inv.id
                                  ? <RouterLink to={`/billing/invoice/${inv.id}`} className="text-primary hover:underline">{inv.inum}</RouterLink>
                                  : inv.inum}</td>,
                                <td key="Date">{formatDate(day)}</td>,
                                <td key="Place of supply">{entry.pos} · {STATE_CODES[entry.pos] || ""}</td>,
                                <td key="Rate" className="text-right">{[...new Set(items.map((i) => i.itm_det.rt))].map((rt) => `${rt}%`).join(", ")}</td>,
                                <td key="Taxable" className="text-right">{formatMoney(items.reduce((t, i) => t + i.itm_det.txval, 0))}</td>,
                                <td key="IGST" className="text-right">{formatMoney(items.reduce((t, i) => t + i.itm_det.iamt, 0))}</td>,
                                <td key="Invoice value" className="text-right">{formatMoney(inv.val)}</td>,
                              ])}
                            </tr>
                          );
                        }))}
                      </tbody>
                    </table></div>
                  </section>
                )}
                <div className="space-y-2">
                  <h4 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">B2CS — Unregistered, consolidated ({pluralize(exGstr1.b2cs?.length || 0, "entry", "entries")})</h4>
                  {(exGstr1.b2cs || []).length > 0 ? (
                    <div className="overflow-x-auto"><table className="table-premium text-[12px] min-w-[480px]">
                      <thead><tr><th>Supply</th><th>POS</th><th>Rate</th><th className="text-right">Taxable</th><th className="text-right">CGST</th><th className="text-right">SGST</th><th className="text-right">IGST</th></tr></thead>
                      <tbody>
                        {exGstr1.b2cs.map((row: any, i: number) => (
                          <tr key={i}><td>{row.sply_ty || "INTRA"}</td><td>{row.pos}</td><td>{row.rt}%</td><td className="text-right">{formatMoney(row.txval)}</td><td className="text-right">{formatMoney(row.camt)}</td><td className="text-right">{formatMoney(row.samt)}</td><td className="text-right">{formatMoney(row.iamt || 0)}</td></tr>
                        ))}
                      </tbody>
                    </table></div>
                  ) : <p className="text-[12px] text-muted-foreground">No B2CS invoices</p>}
                  {nettedInB2cs > 0 && <p className="text-[12px] text-muted-foreground">{`Less credit notes ${formatMoney(nettedInB2cs)} (taken off these rows)`}</p>}
                </div>
                <div className="space-y-2">
                  {/* Table 12 files B2B and B2C supplies separately (H11). */}
                  {(() => {
                    const hsnTabs: [string, any[]][] = [["B2B", exGstr1.hsn?.hsn_b2b || []], ["B2C", exGstr1.hsn?.hsn_b2c || []]];
                    const rows = hsnTabs.flatMap(([tab, list]) => list.map((h) => ({ tab, ...h })));
                    return (<>
                      <h4 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">HSN Summary ({pluralize(rows.length, "row")})</h4>
                      {rows.length > 0 ? (
                        <div className="overflow-x-auto"><table className="table-premium text-[12px] min-w-[480px]">
                          <thead><tr><th>Tab</th><th>HSN</th><th className="text-right">Qty</th><th className="text-right">Taxable</th><th className="text-right">CGST</th><th className="text-right">SGST</th><th className="text-right">IGST</th></tr></thead>
                          <tbody>
                            {rows.map((h) => (
                              <tr key={`${h.tab}-${h.hsn_sc}`}><td>{h.tab}</td><td className="font-mono">{h.hsn_sc}</td><td className="text-right">{h.qty.toFixed(3)}</td><td className="text-right">{formatMoney(h.txval)}</td><td className="text-right">{formatMoney(h.camt)}</td><td className="text-right">{formatMoney(h.samt)}</td><td className="text-right">{formatMoney(h.iamt)}</td></tr>
                            ))}
                          </tbody>
                        </table></div>
                      ) : <p className="text-[12px] text-muted-foreground">No HSN data</p>}
                    </>);
                  })()}
                </div>
                {/* The period's credit notes, each where GSTR-1 files it, as the minus figures they are (C-30). */}
                {exNotes.length > 0 && (
                  <section className="rounded-xl border border-primary/45 p-3.5 space-y-2">
                    <h4 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">Credit notes ({exNotes.length})</h4>
                    <div className="overflow-x-auto"><table className="table-premium text-[12px] whitespace-nowrap max-sm:[&_th]:!px-3 max-sm:[&_td]:!px-3">
                      <thead><tr>
                        {["Note", "Date", "Party · against bill", "Filed as"].map((t) => <th key={t}>{t}</th>)}
                        {["Taxable", "IGST", "CGST", "SGST"].map((t) => <th key={t} className="text-right">{t}</th>)}
                      </tr></thead>
                      <tbody>
                        {exNotes.map((n) => (
                          <tr key={n.id}>
                            <td><RouterLink to={`/billing/credit-note/${n.id}`} className="text-primary hover:underline font-mono">{n.nt_num}</RouterLink></td>
                            <td>{formatDate(n.nt_dt)}</td>
                            <td className="max-sm:whitespace-normal">{`${n.party_name} · bill ${n.inum}`}</td>
                            <td className="text-muted-foreground">{filedAs(n)}</td>
                            {[n.txval, n.iamt, n.camt, n.samt].map((v, i) => (
                              <td key={i} className={cn("text-right tabular-nums", !v && "text-muted-foreground")}>{minus(v)}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table></div>
                    <p className="text-[12px] text-muted-foreground">A note to a registered buyer is filed as CDNR; against a B2CL bill, as CDNUR; any other is taken off the B2CS row for its State and rate. HSN rows are net of the notes, in the bill's B2B or B2C tab.</p>
                  </section>
                )}
                {/* For one firm and month, the portal file's own taxable value against the month's: a bill the file
                    leaves out shows as a gap. Elsewhere the tab's tables, with no verdict: both sides would be the same
                    lines (review of C-03). */}
                {(() => {
                  const fromFile = portalReady;
                  if (fromFile && !portalCheck) return null; // until the file's figures come; a failed check says why above
                  const taxable = (invoices: PortalInvoice[]) => invoices.reduce((t, inv) => t + inv.itms.reduce((u, i) => u + i.itm_det.txval, 0), 0);
                  // A credit note's items, as minus figures (C-30).
                  type NoteItems = { itms: { itm_det: { txval: number } }[] };
                  const credited = (notes: NoteItems[]) => -notes.reduce((t, n) => t + n.itms.reduce((u, i) => u + Number(i.itm_det.txval || 0), 0), 0);
                  const tables = fromFile && portalCheck ? portalCheck.byTable : {
                    b2b: ((exGstr1.b2b || []) as { inv: PortalInvoice[] }[]).reduce((t, party) => t + taxable(party.inv), 0),
                    b2cl: ((exGstr1.b2cl || []) as { inv: PortalInvoice[] }[]).reduce((t, entry) => t + taxable(entry.inv), 0),
                    b2cs: ((exGstr1.b2cs || []) as { txval?: number | string }[]).reduce((t, row) => t + Number(row.txval || 0), 0),
                    cdnr: credited(((exGstr1.cdnr || []) as { nt: NoteItems[] }[]).flatMap((party) => party.nt)),
                    cdnur: credited((exGstr1.cdnur || []) as NoteItems[]),
                  };
                  const total = fromFile && portalCheck ? portalCheck.total : tables.b2b + tables.b2cl + tables.b2cs + tables.cdnr + tables.cdnur;
                  const outward = (gstr1Rows as { taxable?: number | string }[]).reduce((t, r) => t + Number(r.taxable || 0), 0);
                  const gap = Math.round((outward - total) * 100) / 100;
                  // The file rounds each row to the paisa; the month's figures must be in, and its own.
                  const matches = Math.abs(gap) <= Math.max(1, portalCheck?.rows ?? 0) * 0.01 + 1e-9;
                  const verdict = fromFile && !gstLoading && !gstFailed;
                  const period = selectedMonth;
                  return (
                    <section className="rounded-xl border border-primary/45 p-3.5 space-y-2.5">
                      <h4 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">{fromFile ? "Taxable value in the portal file" : "Taxable value by table"}</h4>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-[13px] tabular-nums">
                        {/* The notes' tables lower the month's taxable value, as minus figures (C-30). */}
                        {([["B2B", tables.b2b], ["B2CL", tables.b2cl], [nettedInB2cs > 0 ? "B2CS (net)" : "B2CS", tables.b2cs],
                          ["CDNR", tables.cdnr], ["CDNUR", tables.cdnur], ["Total", total]] as const).map(([label, value]) => (
                          <div key={label} className="flex flex-col gap-1">
                            <span className={cn("text-[12px]", label === "CDNR" || label === "CDNUR" ? "text-primary" : "text-muted-foreground")}>{label}</span>
                            <span className={cn(label === "Total" && "font-bold")}>{formatMoney(value || 0)}</span>
                          </div>
                        ))}
                      </div>
                      {verdict && (matches ? (
                        <p className="flex items-center gap-2 text-[13px] text-success"><CheckCircle2 className="w-4 h-4 shrink-0" />{`Matches ${period}'s outward taxable value, ${formatMoney(outward)}`}</p>
                      ) : (
                        <p className="flex items-center gap-2 text-[13px] text-warning"><AlertTriangle className="w-4 h-4 shrink-0" />{gap > 0
                          ? `${formatMoney(gap)} short of ${period}'s outward taxable value, ${formatMoney(outward)}: see what the portal file leaves out, above.`
                          : `${formatMoney(-gap)} over ${period}'s outward taxable value, ${formatMoney(outward)}.`}</p>
                      ))}
                    </section>
                  );
                })()}
                {/* Table 13 as the portal file files it: bills and credit notes; challans are left out (C-30). */}
                {(!portalReady || portalCheck) && (
                  <section className="rounded-xl border border-primary/45 p-3.5 space-y-2.5">
                    <h4 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">Documents issued (Table 13)</h4>
                    {!portalReady || !portalCheck ? (
                      <p className="text-[12px] text-muted-foreground">Make the portal file for a firm and a month to see Table 13.</p>
                    ) : portalCheck.docIssue?.doc_det?.length ? (
                      <div className="overflow-x-auto"><table className="table-premium text-[12px] whitespace-nowrap max-sm:[&_th]:!px-3 max-sm:[&_td]:!px-3">
                        <thead><tr>
                          {["Kind", "From", "To"].map((t) => <th key={t}>{t}</th>)}
                          {["Total", "Cancelled", "Issued"].map((t) => <th key={t} className="text-right">{t}</th>)}
                        </tr></thead>
                        <tbody>
                          {portalCheck.docIssue.doc_det.flatMap((kind) => kind.docs.map((row) => (
                            <tr key={`${kind.doc_num}-${row.num}`}>
                              <td>{DOC_KINDS[kind.doc_num] ?? `Document type ${kind.doc_num}`}</td>
                              <td className="font-mono">{row.from}</td>
                              <td className="font-mono">{row.to}</td>
                              <td className="text-right tabular-nums">{row.totnum}</td>
                              <td className="text-right tabular-nums">{row.cancel}</td>
                              <td className="text-right tabular-nums">{row.net_issue}</td>
                            </tr>
                          )))}
                        </tbody>
                      </table></div>
                    ) : (
                      <p className="text-[12px] text-muted-foreground">No bills or credit notes this month.</p>
                    )}
                  </section>
                )}
              </div>
            )}
          </div>
        )}

        {/* GSTR-3B filing tab */}
        {activeTab === "gstr3b" && (
          <div className={cn("p-5", isMobile && STACK_3B_TAB)}>
            {exportLoading || !exGstr3b ? (
              <div className="p-8 text-center text-muted-foreground text-sm flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading GSTR-3B…</div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-[14px] font-semibold">GSTR-3B — Tax Summary</h3>
                  <button onClick={() => handleDownloadJSON("gstr3b")} className="premium-btn-ghost text-[12px] h-9"><FileJson className="w-3.5 h-3.5" /> Raw data (not for upload)</button>
                </div>
                <div className="overflow-x-auto"><table className={cn("table-premium text-[13px]", isMobile ? STACK_3B_SUMMARY : "min-w-[420px]")}>
                  <thead><tr><th></th><th className="text-right">CGST</th><th className="text-right">SGST</th><th className="text-right">IGST</th></tr></thead>
                  <tbody>
                    {/* 3.1(a) is net of the period's credit notes: the bills, the notes, and what is reported (C-30). */}
                    {(() => {
                      const heads = ["camt", "samt", "iamt"] as const;
                      const head = { camt: "cgst", samt: "sgst", iamt: "igst" } as const;
                      // Never below 0 (R1-F10); what the notes took past the sales is carried to next month's tax.
                      const reported = (h: (typeof heads)[number]) => Math.max(0, Number(exGstr3b.sup_details?.osup_det?.[h] || 0));
                      const noted = (h: (typeof heads)[number]) => exNotes.reduce((t, n) => t + Number(n[h] || 0), 0);
                      // The bills' tax: what is reported, as the notes and the carry left it.
                      const billed = (h: (typeof heads)[number]) => reported(h) + noted(h) - carried[head[h]];
                      return (<>
                        {exNotes.length > 0 && (<>
                          <tr>
                            <td className="font-medium">3.1 — Outward Supplies · Bills</td>
                            {heads.map((h) => <td key={h} className="text-right">{formatMoney(billed(h))}</td>)}
                          </tr>
                          <tr>
                            <td className="font-medium text-primary">Less credit notes</td>
                            {heads.map((h) => <td key={h} className="text-right">{formatMoney(-noted(h) || 0)}</td>)}
                          </tr>
                          {carried.total > 0 && (
                            <tr>
                              <td className="font-medium text-primary">+ Carried to next month's tax</td>
                              {heads.map((h) => <td key={h} className="text-right">{formatMoney(carried[head[h]])}</td>)}
                            </tr>
                          )}
                        </>)}
                        <tr>
                          <td className="font-medium">{exNotes.length ? "3.1 — To report" : "3.1 — Outward Supplies"}</td>
                          {heads.map((h) => <td key={h} className="text-right">{formatMoney(reported(h))}</td>)}
                        </tr>
                      </>);
                    })()}
                    <tr>
                      <td className="font-medium text-success">4 — Eligible ITC</td>
                      <td className="text-right text-success">{formatMoney(exGstr3b.itc_elg?.itc_avl?.[0]?.camt || 0)}</td>
                      <td className="text-right text-success">{formatMoney(exGstr3b.itc_elg?.itc_avl?.[0]?.samt || 0)}</td>
                      <td className="text-right text-success">{formatMoney(exGstr3b.itc_elg?.itc_avl?.[0]?.iamt || 0)}</td>
                    </tr>
                    <tr className="border-t-2 border-border font-bold">
                      <td>6.1 — Net Tax Payable</td>
                      {/* Cash after Rule 88A credit use, per GSTIN; null for all firms (M29). */}
                      {(["cgst", "sgst", "igst"] as const).map((h) => (
                        <td key={h} className={cn("text-right", (exGstr3b.tax_pmt?.[h] || 0) > 0 ? "text-destructive" : "text-success")}>
                          {exGstr3b.tax_pmt ? formatMoney(exGstr3b.tax_pmt[h]) : noNetTax || "—"}
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table></div>

                {/* GSTR-3B Table 4 — full ITC sub-row breakdown (current portal structure, May 2026) */}
                {table4 && (
                  <div className="space-y-2">
                    <h4 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">Table 4 — ITC Details</h4>
                    <div className="overflow-x-auto rounded-lg border border-border/40">
                      <table className={cn("table-premium text-[12px]", isMobile ? STACK_3B_TABLE4 : "min-w-[520px]")}>
                        <thead><tr><th>Row</th><th className="text-right">CGST</th><th className="text-right">SGST</th><th className="text-right">IGST</th></tr></thead>
                        <tbody>
                          <tr><td colSpan={4} className="bg-secondary/20 font-semibold text-[11px] uppercase tracking-wider">4(A) ITC Available</td></tr>
                          <tr className="bg-foreground/[0.02]"><td className="pl-6">4(A)(1) Import of goods</td><td className="text-right">{formatMoney(table4.a_1_imports_goods.cgst)}</td><td className="text-right">{formatMoney(table4.a_1_imports_goods.sgst)}</td><td className="text-right">{formatMoney(table4.a_1_imports_goods.igst)}</td></tr>
                          <tr><td className="pl-6">4(A)(2) Import of services</td><td className="text-right">{formatMoney(table4.a_2_imports_services.cgst)}</td><td className="text-right">{formatMoney(table4.a_2_imports_services.sgst)}</td><td className="text-right">{formatMoney(table4.a_2_imports_services.igst)}</td></tr>
                          <tr className="bg-foreground/[0.02]"><td className="pl-6">4(A)(3) Inward supplies (RCM)</td><td className="text-right">{formatMoney(table4.a_3_rcm.cgst)}</td><td className="text-right">{formatMoney(table4.a_3_rcm.sgst)}</td><td className="text-right">{formatMoney(table4.a_3_rcm.igst)}</td></tr>
                          <tr><td className="pl-6">4(A)(4) Inward from ISD</td><td className="text-right">{formatMoney(table4.a_4_isd.cgst)}</td><td className="text-right">{formatMoney(table4.a_4_isd.sgst)}</td><td className="text-right">{formatMoney(table4.a_4_isd.igst)}</td></tr>
                          <tr className="bg-foreground/[0.02]"><td className="pl-6">4(A)(5) All other ITC</td><td className="text-right">{formatMoney(table4.a_5_all_other_itc.cgst)}</td><td className="text-right">{formatMoney(table4.a_5_all_other_itc.sgst)}</td><td className="text-right">{formatMoney(table4.a_5_all_other_itc.igst)}</td></tr>
                          <tr className="font-semibold bg-secondary/10"><td className="pl-6">Total 4(A)</td><td className="text-right">{formatMoney(table4.a_total.cgst)}</td><td className="text-right">{formatMoney(table4.a_total.sgst)}</td><td className="text-right">{formatMoney(table4.a_total.igst)}</td></tr>

                          <tr><td colSpan={4} className="bg-secondary/20 font-semibold text-[11px] uppercase tracking-wider">4(B) ITC Reversed</td></tr>
                          <tr className="bg-foreground/[0.02]"><td className="pl-6">4(B)(1) Non-reclaimable (Rules 38, 42, 43, 17(5))</td><td className="text-right">{formatMoney(table4.b_1_non_reclaimable.cgst)}</td><td className="text-right">{formatMoney(table4.b_1_non_reclaimable.sgst)}</td><td className="text-right">{formatMoney(table4.b_1_non_reclaimable.igst)}</td></tr>
                          <tr><td className="pl-6">4(B)(2) Reclaimable (Rule 37, Sec 16(2))</td><td className="text-right">{formatMoney(table4.b_2_reclaimable.cgst)}</td><td className="text-right">{formatMoney(table4.b_2_reclaimable.sgst)}</td><td className="text-right">{formatMoney(table4.b_2_reclaimable.igst)}</td></tr>

                          <tr className="font-bold border-t-2 border-border"><td>4(C) Net ITC available</td><td className="text-right text-success">{formatMoney(table4.c_net_itc.cgst)}</td><td className="text-right text-success">{formatMoney(table4.c_net_itc.sgst)}</td><td className="text-right text-success">{formatMoney(table4.c_net_itc.igst)}</td></tr>

                          <tr><td colSpan={4} className="bg-secondary/20 font-semibold text-[11px] uppercase tracking-wider">4(D) Other Details</td></tr>
                          <tr className="bg-foreground/[0.02]"><td className="pl-6">4(D)(1) ITC reclaimed</td><td className="text-right">{formatMoney(table4.d_1_reclaimed.cgst)}</td><td className="text-right">{formatMoney(table4.d_1_reclaimed.sgst)}</td><td className="text-right">{formatMoney(table4.d_1_reclaimed.igst)}</td></tr>
                          <tr><td className="pl-6">4(D)(2) Ineligible ITC</td><td className="text-right">{formatMoney(table4.d_2_ineligible.cgst)}</td><td className="text-right">{formatMoney(table4.d_2_ineligible.sgst)}</td><td className="text-right">{formatMoney(table4.d_2_ineligible.igst)}</td></tr>
                        </tbody>
                      </table>
                    </div>
                    {table4.ecrrs_opening_balance ? (
                      <p className="text-[11px] text-muted-foreground flex items-start gap-1.5"><Clock className="w-3 h-3 mt-0.5 shrink-0" />ECRRS opening balance — CGST {formatMoney(table4.ecrrs_opening_balance.cgst)}, SGST {formatMoney(table4.ecrrs_opening_balance.sgst)}, IGST {formatMoney(table4.ecrrs_opening_balance.igst)}{table4.ecrrs_opening_balance.as_of ? ` (as of ${table4.ecrrs_opening_balance.as_of})` : ""}. {canDelete ? "Edit on" : "See"} the <button onClick={() => setTab("itc-ledger")} className="text-primary underline underline-offset-2">ITC Ledger</button> tab.</p>
                    ) : (
                      <p className="text-[11px] text-muted-foreground">Select a single business above to see{canDelete ? " + edit" : ""} the ECRRS opening balance for Table 4(B)(2)/(D)(1) reclaim tracking.</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* The purchase register (the gstr2b tab) */}
        {activeTab === "gstr2b" && (
          <div className="p-5">
            {exportLoading || !exGstr2b ? (
              <div className="p-8 text-center text-muted-foreground text-sm flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading purchases…</div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-[14px] font-semibold">Purchase register</h3>
                  <button onClick={() => handleDownloadJSON("gstr2b")} className="premium-btn-ghost text-[12px] h-9"><FileJson className="w-3.5 h-3.5" /> Raw data (not for upload)</button>
                </div>
                <p className="text-[12px] text-muted-foreground">Check these against GSTR-2B on the portal: the app doesn't read a 2B file.</p>
                {(exGstr2b.inward_invoices || []).length > 0 ? (
                  // On a phone the Total comes second (C-27, review m9), and B2B's cells: with a 22-character bill number
                  // 20 px a side put it 3-12 px past a 320 px phone's edge (review 2, Minor 1). The number wraps already.
                  <div className="overflow-x-auto"><table className="table-premium text-[12px] max-sm:[&_th]:!px-3 max-sm:[&_td]:!px-3">
                    <thead><tr>{totalSecond(isMobile, "Total", [<th key="Invoice #">Invoice #</th>, <th key="Date">Date</th>, <th key="Supplier">Supplier</th>, <th key="GSTIN">GSTIN</th>,
                      ...["Taxable", "Tax", "Total"].map((t) => <th key={t} className="text-right">{t}</th>)])}</tr></thead>
                    <tbody>
                      {exGstr2b.inward_invoices.map((inv: any, i: number) => (
                        <tr key={i}>
                          {totalSecond(isMobile, "Total", [
                            <td key="Invoice #" className="font-medium">{inv.invoice_number}</td>,
                            <td key="Date">{inv.invoice_date}</td>,
                            <td key="Supplier">{inv.supplier_name}</td>,
                            <td key="GSTIN" className="font-mono text-[10px]">{inv.supplier_gstin || "-"}</td>,
                            <td key="Taxable" className="text-right">{formatMoney(inv.taxable_value)}</td>,
                            <td key="Tax" className="text-right">{formatMoney(inv.tax_amount)}</td>,
                            <td key="Total" className="text-right font-semibold">{formatMoney(inv.total)}</td>,
                          ])}
                        </tr>
                      ))}
                    </tbody>
                  </table></div>
                ) : <p className="text-[12px] text-muted-foreground">No inward invoices</p>}
              </div>
            )}
          </div>
        )}

        {/* ITC Ledger tab — ECRRS opening balance editor (per business) */}
        {/* Sales Reconciliation — the CA's year-end working, live */}
        {activeTab === "recon" && (
          <div className="p-5 space-y-4">
            {reconLoading || !reconData ? (
              <div className="p-10 text-center text-muted-foreground text-sm flex items-center justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin" /> {reconLoading ? "Reconciling…" : "No data for this year."}
              </div>
            ) : (() => {
              const checks = reconData.checks as any[];
              const fails = checks.filter((c) => c.status === "fail");
              const roundings = checks.filter((c) => c.status === "rounding");
              const qDates = (idx: number) => {
                const y = parseInt(selectedFY.split("-")[0]);
                const startM = 4 + idx * 3;
                const sy = startM > 12 ? y + 1 : y;
                const sm = ((startM - 1) % 12) + 1;
                const em = sm + 2;
                const ey = em > 12 ? y + 1 : sy;
                const emm = ((em - 1) % 12) + 1;
                const last = new Date(ey, emm, 0).getDate();
                return { start: `${sy}-${String(sm).padStart(2, "0")}-01`, end: `${ey}-${String(emm).padStart(2, "0")}-${last}` };
              };
              const drill = (idx: number | null, segment?: string) => {
                const p = new URLSearchParams({ type: "outward" });
                if (idx !== null) { const d = qDates(idx); p.set("start_date", d.start); p.set("end_date", d.end); }
                else { const y = parseInt(selectedFY.split("-")[0]); p.set("start_date", `${y}-04-01`); p.set("end_date", `${y + 1}-03-31`); }
                if (segment) p.set("segment", segment);
                if (bizFilter !== "all") p.set("business_id", bizFilter);
                return `/billing/invoice/list?${p.toString()}`;
              };
              // To the paisa, so a rounding of under a rupee shows (C-21).
              const num = (v: string) => formatMoney(Number(v));
              const Cell = ({ v, bold = false }: { v: string; bold?: boolean }) => (
                <td className={cn("text-right tabular-nums whitespace-nowrap px-3 py-2", bold && "font-semibold")}>{num(v)}</td>
              );
              // GSTR-3B is net of the year's credit notes (I5): their block shows, when there are any, so the columns add up.
              const hasNotes = (reconData.quarters as { credit_notes?: Record<string, string> }[]).some((q) =>
                ["taxable", "igst", "cgst", "sgst"].some((col) => !!Number(q.credit_notes?.[col])));
              const sections: ("gstr3b" | "b2b" | "b2c" | "credit_notes")[] = ["gstr3b", "b2b", "b2c", ...(hasNotes ? ["credit_notes" as const] : [])];
              return (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-semibold",
                      fails.length ? "bg-destructive/10 text-destructive" : "bg-success/10 text-success")}>
                      {fails.length ? <XCircle className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                      {fails.length ? `${fails.length} check${fails.length === 1 ? "" : "s"} failing` : "All checks tie out"}
                    </span>
                    {roundings.length > 0 && (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 px-3 py-1.5 text-[12px] font-semibold">
                        {roundings.length} rounding (≤ ₹1, exact paise shown below)
                      </span>
                    )}
                    <label className="ml-auto inline-flex items-center gap-2 text-[12px] text-muted-foreground cursor-pointer select-none">
                      <input type="checkbox" checked={includeSplit} onChange={(e) => toggleSplit(e.target.checked)} className="rounded" />
                      Cash/bank split in export
                    </label>
                    <button
                      onClick={async () => {
                        // Its generator loads now; one that can't load says to reload, and any failure says so (review I-1, S-6).
                        try {
                          const { downloadReconExcel } = await loadPart(() => import("@/utils/generateReconExcel"));
                          downloadReconExcel(reconData, includeSplit, exportFileName(firmName, `${fyStart}-04-01`, `${fyStart + 1}-03-31`,
                            includeSplit ? "reconciliation-with-split" : "reconciliation", "xlsx"));
                        } catch (e) {
                          logger.error("Reconciliation export failed", e);
                          toast({ title: "Couldn't make the Excel", description: e instanceof Error ? e.message : "Try again.", variant: "destructive" });
                          return;
                        }
                        toast({ title: "Reconciliation exported", description: includeSplit ? "With the payment split." : "Plain, as the CA's sheet." });
                      }}
                      className="premium-btn-primary h-9 text-[12px]"
                    ><FileJson className="w-3.5 h-3.5" /> Export Excel</button>
                  </div>

                  {(fails.length > 0 || roundings.length > 0) && (
                    <div className="rounded-xl border border-border/60 bg-card overflow-x-auto">
                      <table className="w-full min-w-[42rem] text-[12px]">
                        <thead><tr className="text-[10px] uppercase tracking-wider text-muted-foreground border-b border-border/40">
                          <th className="px-3 py-2 text-left font-semibold">Check</th><th className="px-3 py-2 text-left font-semibold">Period</th>
                          <th className="px-3 py-2 text-right font-semibold">Expected</th><th className="px-3 py-2 text-right font-semibold">Actual</th>
                          <th className="px-3 py-2 text-right font-semibold">Difference</th>
                        </tr></thead>
                        <tbody>
                          {[...fails, ...roundings].map((c, i) => (
                            <tr key={i} className={cn("border-t border-border/20", c.status === "fail" && "bg-destructive/5")}>
                              <td className="px-3 py-2">{c.label}</td>
                              <td className="px-3 py-2 whitespace-nowrap">{c.period}</td>
                              <Cell v={c.expected} /><Cell v={c.actual} />
                              <td className={cn("text-right tabular-nums px-3 py-2 font-semibold", c.status === "fail" ? "text-destructive" : "text-amber-600 dark:text-amber-400")}>{Number(c.difference) > 0 ? "+" : ""}{num(c.difference)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <div className="rounded-xl border border-border/60 bg-card overflow-x-auto">
                    <table className={cn("w-full text-[12px]", hasNotes ? "min-w-[80rem]" : "min-w-[62rem]")}>
                      <thead>
                        <tr className="text-[11px] font-semibold text-muted-foreground border-b border-border/60">
                          <th className="px-3 py-2 text-left" rowSpan={2}>PERIOD</th>
                          <th className="px-3 py-1.5 text-center border-l border-border/40" colSpan={4}>GSTR-3B</th>
                          <th className="px-3 py-1.5 text-center border-l border-border/40" colSpan={4}><RouterLink className="text-primary hover:underline" to={drill(null, "b2b")}>GSTR-1 B2B ↗</RouterLink></th>
                          <th className="px-3 py-1.5 text-center border-l border-border/40" colSpan={4}><RouterLink className="text-primary hover:underline" to={drill(null, "b2c")}>GSTR-1 B2C ↗</RouterLink></th>
                          {hasNotes && <th className="px-3 py-1.5 text-center border-l border-border/40" colSpan={4}>Less: credit notes</th>}
                        </tr>
                        <tr className="text-[10px] uppercase tracking-wider text-muted-foreground border-b border-border/40">
                          {sections.map((b) => (["Taxable", "IGST", "CGST", "SGST"].map((h, k) => (
                            <th key={`${b}-${k}`} className={cn("px-3 py-1.5 text-right font-semibold", k === 0 && "border-l border-border/40")}>{h}</th>
                          ))))}
                        </tr>
                      </thead>
                      <tbody>
                        {reconData.quarters.map((q: any, idx: number) => (
                          <tr key={q.label} className="border-t border-border/20">
                            <td className="px-3 py-2 whitespace-nowrap">
                              <RouterLink className="text-primary hover:underline" to={drill(idx)} title="Invoices in this quarter">{q.label}</RouterLink>
                              <span className="text-muted-foreground text-[10px] ml-1.5">({q.invoice_count})</span>
                            </td>
                            {sections.map((sec) => (
                              ["taxable", "igst", "cgst", "sgst"].map((col, k) => (
                                <td key={`${sec}-${col}`} className={cn("text-right tabular-nums whitespace-nowrap px-3 py-2", k === 0 && "border-l border-border/40")}>{num(q[sec][col])}</td>
                              ))
                            ))}
                          </tr>
                        ))}
                        <tr className="border-t-2 border-primary/40 font-semibold bg-primary/5">
                          <td className="px-3 py-2">TOTAL <span className="text-muted-foreground text-[10px] font-normal">({reconData.total.invoice_count})</span></td>
                          {sections.map((sec) => (
                            ["taxable", "igst", "cgst", "sgst"].map((col, k) => (
                              <td key={`t-${sec}-${col}`} className={cn("text-right tabular-nums whitespace-nowrap px-3 py-2", k === 0 && "border-l border-border/40")}>{num(reconData.total[sec][col])}</td>
                            ))
                          ))}
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  <div className="rounded-xl border border-border/60 bg-card overflow-x-auto">
                    <table className="w-full min-w-[44rem] text-[12px]">
                      <thead><tr className="text-[10px] uppercase tracking-wider text-muted-foreground border-b border-border/40">
                        <th className="px-3 py-2 text-left font-semibold">Payment mode</th>
                        <th className="px-3 py-2 text-right font-semibold">Invoices</th>
                        <th className="px-3 py-2 text-right font-semibold">Gross</th>
                        <th className="px-3 py-2 text-right font-semibold">Taxable</th>
                        <th className="px-3 py-2 text-right font-semibold">CGST</th>
                        <th className="px-3 py-2 text-right font-semibold">SGST</th>
                        <th className="px-3 py-2 text-right font-semibold">IGST</th>
                        <th className="px-3 py-2 text-right font-semibold">Round off</th>
                        <th className="px-3 py-2 text-right font-semibold">Share</th>
                      </tr></thead>
                      <tbody>
                        {reconData.payment_split.map((m: any) => (
                          <tr key={m.mode} className="border-t border-border/20">
                            <td className="px-3 py-2 capitalize">{m.mode}</td>
                            <td className="text-right tabular-nums px-3 py-2 text-muted-foreground">{m.invoice_count}</td>
                            <Cell v={m.gross} /><Cell v={m.taxable} /><Cell v={m.cgst} /><Cell v={m.sgst} /><Cell v={m.igst} /><Cell v={m.round_off ?? "0"} />
                            <td className="text-right tabular-nums px-3 py-2">{Number(m.share_pct).toFixed(4)}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {reconData.payment_split.some((m: any) => m.mode === "(not set)") && (
                      <p className="px-3 py-2 text-[11px] text-muted-foreground border-t border-border/20">
                        "(not set)" are invoices recorded before payment modes existed — new invoices carry their mode automatically.
                      </p>
                    )}
                  </div>
                </>
              );
            })()}
          </div>
        )}

        {activeTab === "itc-ledger" && (
          <div className="p-5 space-y-5">
            {bizFilter === "all" ? (
              <div className="rounded-2xl p-6 bg-warning/5 border border-warning/20">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-5 h-5 text-warning shrink-0 mt-0.5" />
                  <div>
                    <p className="text-[13px] font-semibold text-foreground">Select a single business</p>
                    <p className="text-[12px] text-muted-foreground mt-0.5">Credit balances are per GSTIN. Pick one business in the filter above to view or edit them.</p>
                  </div>
                </div>
              </div>
            ) : (
              <>
                {/* The firm's starting credit (C-06): counted once, at the start of its month. */}
                <section aria-labelledby="opening-credit-title" className="elevated-card rounded-2xl p-5 space-y-3 !border-primary/45">
                  <div className="flex items-center gap-2.5">
                    <h3 id="opening-credit-title" className="text-[15px] font-semibold">Credit on the GST portal when you started</h3>
                    <span className="premium-badge text-[10px] font-bold bg-primary/15 text-primary">New</span>
                  </div>
                  <p className="text-[12px] text-muted-foreground leading-relaxed">
                    The Electronic Credit Ledger balance, from the portal. Counted once, in the month you choose; after that the app carries unused credit forward by itself.
                  </p>
                  <p className="text-[12px] text-muted-foreground leading-relaxed">
                    Take it from the portal after the last return you filed: filed September? Choose October.
                  </p>
                  <div className="flex items-center gap-2.5 flex-wrap text-[13px]">
                    <label htmlFor="opening-credit-month">As at the start of</label>
                    <select id="opening-credit-month" value={openingDraft.month} onChange={(e) => setOpeningDraft((d) => ({ ...d, month: e.target.value }))}
                      className="premium-select w-auto h-10 text-[13px]">
                      <option value="">Not set</option>
                      {creditMonths.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </div>
                  {filedAfter.length > 0 && (
                    <p className="text-[12px] text-warning">
                      {filedAfter.length === 1
                        ? `${filedAfter[0]} is filed. Its figures here will change; the return you filed won't.`
                        : `${filedAfter[0]} and ${filedAfter.length - 1} later month${filedAfter.length > 2 ? "s" : ""} are filed. Their figures here will change; the returns you filed won't.`}
                    </p>
                  )}
                  {/* One under another on a phone: three in a row left 49 px for 1234567.89 (D-08). */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {(["cgst", "sgst", "igst"] as const).map((k) => (
                      <div key={k} className="space-y-1.5">
                        <label htmlFor={`opening-credit-${k}`} className="text-[11px] text-muted-foreground">{k.toUpperCase()}</label>
                        <input id={`opening-credit-${k}`} type="number" step="0.01" min="0" className="premium-input tabular-nums"
                          value={openingDraft[k]} onChange={(e) => setOpeningDraft((d) => ({ ...d, [k]: e.target.value }))} />
                      </div>
                    ))}
                  </div>
                  <div className="flex items-center gap-3 flex-wrap">
                    {/* It changes every month's tax: an admin's to change, as the firm's GSTIN is (D-16). */}
                    <button type="button" onClick={saveOpeningCredit} disabled={savingOpening || !canDelete}
                      className="premium-btn-primary h-11 px-[18px] text-[13px] disabled:opacity-50">
                      {savingOpening ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Save credit balance
                    </button>
                    {!canDelete && <span className="text-[12px] text-muted-foreground">Only an admin can change this.</span>}
                  </div>
                </section>

                <div>
                  <h3 className="text-[14px] font-semibold mb-1">ITC reversed, not yet reclaimed (ECRRS)</h3>
                  <p className="text-[12px] text-muted-foreground">
                    The Electronic Credit Reversal &amp; Reclaimed Statement (ECRRS) tracks ITC reversed under <span className="font-mono">4(B)(2)</span> in earlier periods that has not yet been reclaimed via <span className="font-mono">4(D)(1)</span>. Set its opening balance once; the closing balance is worked out from the period's reversals and reclaims. Never counted as credit you can use.
                  </p>
                </div>
              </>
            )}

            {bizFilter === "all" ? null : itcLedger.loading ? (
              <div className="p-8 text-center text-muted-foreground text-sm flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading ledger…</div>
            ) : (
              <div className="grid gap-4 lg:grid-cols-2">
                {/* Opening balance editor */}
                <section aria-label="ECRRS opening balance" className="elevated-card rounded-2xl p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h4 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">Opening Balance</h4>
                    {itcLedger.data?.opening_as_of && (
                      <span className="text-[10px] text-muted-foreground">As of {itcLedger.data.opening_as_of}</span>
                    )}
                  </div>
                  {/* As the starting credit's boxes: one under another on a phone (D-08). */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {(["cgst", "sgst", "igst"] as const).map((k) => (
                      <div key={k}>
                        <label htmlFor={`ecrrs-${k}`} className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">{k.toUpperCase()}</label>
                        {/* Told why an editor can't save: the disabled Save takes no focus (review of G9). */}
                        <input
                          id={`ecrrs-${k}`} type="number" step="0.01" min="0"
                          className="premium-input mt-1 tabular-nums"
                          value={ledgerDraft[k]}
                          aria-describedby={canDelete ? undefined : "ecrrs-locked"}
                          onChange={(e) => setLedgerDraft((d) => ({ ...d, [k]: e.target.value }))}
                        />
                      </div>
                    ))}
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    {/* An admin's to change, as the starting credit is (D-16, decided 26 Oct). */}
                    <button onClick={saveLedger} disabled={itcLedger.saving || !canDelete} className="premium-btn-primary text-[12px] h-9 disabled:opacity-50">
                      {itcLedger.saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Save Opening Balance
                    </button>
                    {ledgerSaved && <span className="text-[11px] text-success flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> Saved</span>}
                    {!canDelete && <span id="ecrrs-locked" className="text-[11px] text-muted-foreground">Only an admin can change this.</span>}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    GSTN portal hard-validates this — Table 4(D)(1) reclaim cannot exceed the closing ledger balance + current-period 4(B)(2). Set this once after migrating.
                  </p>
                </section>

                {/* Closing balance display */}
                <div className="elevated-card rounded-2xl p-5 space-y-4">
                  <h4 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">Closing Balance (period)</h4>
                  <div className="space-y-2 text-[13px]">
                    {(["cgst", "sgst", "igst"] as const).map((k) => {
                      const opening = parseFloat(itcLedger.data?.[`opening_${k}` as const] || "0") || 0;
                      const reversed = (table4?.b_2_reclaimable?.[k] || 0);
                      const reclaimed = (table4?.d_1_reclaimed?.[k] || 0);
                      const closing = opening + reversed - reclaimed;
                      return (
                        <div key={k} className="flex flex-col sm:flex-row sm:items-center sm:justify-between border-b border-border/30 pb-2 last:border-0 gap-1">
                          <span className="font-mono text-[11px] uppercase text-muted-foreground">{k}</span>
                          {/* Stack vertically below sm so the +/-/= chain doesn't wrap awkwardly on
                              narrow viewports. On sm+ keep the single-line equation. */}
                          <div className="text-right tabular-nums text-[12px] flex flex-wrap items-baseline justify-end gap-x-1">
                            <span className="text-muted-foreground">{formatMoney(opening)}</span>
                            <span className="text-muted-foreground">+</span>
                            <span className="text-warning">{formatMoney(reversed)}</span>
                            <span className="text-muted-foreground">−</span>
                            <span className="text-success">{formatMoney(reclaimed)}</span>
                            <span className="text-muted-foreground">=</span>
                            <span className="font-bold text-foreground">{formatMoney(closing)}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Formula: <span className="font-mono">opening + 4(B)(2) reversal − 4(D)(1) reclaim</span>. Reversal/reclaim figures come from the period selected in the filter row above.
                  </p>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ITC Aging tab — Sec 16(4) cutoff countdown */}
        {activeTab === "aging" && (
          <div className="p-5 space-y-5">
            <div>
              <h3 className="text-[14px] font-semibold mb-1">ITC Aging — Sec 16(4) Cutoff</h3>
              <p className="text-[12px] text-muted-foreground">
                Under Sec 16(4) of CGST Act, ITC on an invoice can only be claimed up to <span className="font-semibold text-foreground">Nov 30 of the financial year following the invoice date</span>. After that the credit is forfeit. Buckets below count <em>inward</em> invoices in the selected period; click "Past cutoff" rows to find anything already lost. The app can't tell which credit you've already claimed on the portal, so a purchase counted here may be claimed already.
              </p>
            </div>

            {summaryLoading ? (
              <div className="p-8 text-center text-muted-foreground text-sm flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading aging…</div>
            ) : aging ? (
              <>
                <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
                  {(["fresh", "warning", "stale", "expired"] as const).map((k) => {
                    const b = aging.buckets[k];
                    const tone = k === "expired" ? "text-destructive" : k === "fresh" ? "text-warning" : k === "warning" ? "text-chart-3" : "text-success";
                    return (
                      <div key={k} className="stat-card rounded-2xl p-4">
                        <p className="text-[10px] text-muted-foreground font-medium">{b.label}</p>
                        <p className={cn("font-display font-bold mt-1 text-xl", tone)}>{b.count}</p>
                        <p className="text-[11px] text-muted-foreground mt-0.5">tax {formatMoney(b.tax)}</p>
                      </div>
                    );
                  })}
                </div>

                {aging.urgent_invoices.length > 0 ? (
                  <div className="space-y-2">
                    <h4 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">Action needed ({aging.urgent_invoices.length})</h4>
                    <div className="overflow-x-auto rounded-lg border border-border/40">
                      <table className="table-premium text-[12px] min-w-[720px]">
                        <thead><tr><th>Invoice #</th><th>Date</th><th>Tax</th><th>Cutoff</th><th>Days left</th><th>Status</th><th className="text-right">Fix</th></tr></thead>
                        <tbody>
                          {aging.urgent_invoices.map((inv: any) => (
                            <tr key={inv.id}>
                              <td className="font-medium">{inv.invoice_number}</td>
                              <td>{inv.invoice_date}</td>
                              <td>{formatMoney(inv.tax)}</td>
                              <td className="text-muted-foreground">{inv.cutoff}</td>
                              <td className={cn("font-semibold tabular-nums", inv.days_left < 0 ? "text-destructive" : inv.days_left <= 30 ? "text-destructive" : "text-warning")}>{inv.days_left < 0 ? `${Math.abs(inv.days_left)} days past` : `${inv.days_left}`}</td>
                              <td>
                                {inv.bucket === "expired"
                                  ? <span className="premium-badge bg-destructive/15 text-destructive">Forfeit</span>
                                  : <span className="premium-badge bg-warning/15 text-warning">Claim soon</span>}
                              </td>
                              <td className="text-right">
                                {/* One-tap path to the editable invoice. Expired
                                    rows still get a "View" link because you
                                    might need to look at the document for
                                    audit purposes, even if you can't reclaim
                                    the ITC. */}
                                {/* A purchase, on its own page: Fix opened the sales form (C-20). */}
                                <RouterLink
                                  to={`/billing/inward-bills/${inv.id}`}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
                                  title={inv.bucket === "expired" ? "Open the purchase (its credit is forfeit)" : "Open the purchase to claim its credit"}
                                >
                                  <Pencil className="w-3 h-3" />
                                  {inv.bucket === "expired" ? "View" : "Fix"}
                                </RouterLink>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : (
                  <p className="text-[12px] text-muted-foreground">No urgent invoices in the selected period.</p>
                )}
              </>
            ) : (
              <p className="text-[12px] text-muted-foreground">No data</p>
            )}
          </div>
        )}
      </motion.div>
    </div>
  );
}
