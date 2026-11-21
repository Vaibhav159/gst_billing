import { Link } from "react-router-dom";
import { FileText, Plus, Users, Package, ArrowRight, IndianRupee, Receipt, Upload, BarChart3, FileBarChart2, Loader2, Camera } from "lucide-react";
import { motion } from "framer-motion";
import { formatCurrency, formatDate } from "@/utils/mockData";
import { useDashboardStats, mapDjangoInvoice } from "@/hooks/useDataStore";
import { cn } from "@/utils/utils";
import { fyMonthBounds } from "@/utils/localDate";
import { useMemo } from "react";
import { usePermission } from "@/hooks/usePermission";

interface Props {
  selectedFY: string;
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
  "November", "December"];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export default function EasyDashboard({ selectedFY }: Props) {
  // A viewer makes and imports nothing: none of those for one, the rest as before (D-14, A-41).
  const { canCreate, canImport } = usePermission();
  const { data: statsData, isLoading } = useDashboardStats({ fyFilter: selectedFY });
  const totals = statsData?.totals || { outward: 0, inward: 0, count: 0, tax: 0, outward_count: 0 };
  // The month whose return is being filed (B-33, C-40): last month until the 20th, when its GSTR-3B is due, then this
  // one. The tile named this calendar month, counted purchases with the sales' tax, and opened the whole year.
  const now = new Date();
  const filing = new Date(now.getFullYear(), now.getMonth() - (now.getDate() <= 20 ? 1 : 0), 1);
  const filingMonth = filing.getMonth() + 1;
  const filingFYStart = filingMonth >= 4 ? filing.getFullYear() : filing.getFullYear() - 1;
  const due = new Date(filing.getFullYear(), filing.getMonth() + 1, 20);
  // Short names, so the badge keeps to one line beside the title as board 8 draws it (review 2, M-1): "September · due
  // 20 Oct" broke the title and the badge onto two lines each on a 360 px phone.
  const periodLabel = `${MONTH_SHORT[filing.getMonth()]} · due 20 ${MONTH_SHORT[due.getMonth()]}`;
  // From the year picked when it holds the month; else asked for by its dates (1-20 April: March is last year's).
  const inYear = `${filingFYStart}-${String(filingFYStart + 1).slice(2)}` === selectedFY;
  const { start, end } = fyMonthBounds(filingFYStart, filingMonth);
  const { data: filingStats } = useDashboardStats({ startDate: start, endDate: end }, !inYear);
  const filingRow = inYear
    ? (statsData?.monthly || []).find((m: any) => m.month === filingMonth && m.year === filing.getFullYear())
    : undefined;
  const tileTax = inYear ? Number(filingRow?.outward_tax) || 0 : Number(filingStats?.totals.tax) || 0;
  const tileCount = inYear ? Number(filingRow?.outward_count) || 0 : Number(filingStats?.totals.outward_count) || 0;
  // The GST page shows the year picked at the top: the month only when that year holds it.
  const gstLink = inYear ? `/billing/gst-summary?month=${MONTH_NAMES[filing.getMonth()]}` : "/billing/gst-summary";

  const recentInvoices = useMemo(
    () => (statsData?.recent_invoices || []).map(mapDjangoInvoice),
    [statsData?.recent_invoices]
  );

  return (
    <div className="p-4 space-y-5 pb-24">
      {/* Greeting */}
      <div>
        <h1 className="text-2xl font-display font-bold text-foreground tracking-tight">Welcome back</h1>
        <p className="text-xs text-muted-foreground mt-0.5">FY {selectedFY} · Easy Mode</p>
      </div>

      {/* Hero: Create Invoice */}
      {canCreate && <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }}>
        <Link
          to="/billing/invoice/add"
          className="block w-full rounded-2xl bg-gradient-to-br from-primary to-primary/80 p-6 glow-primary transition-all active:scale-[0.98]"
        >
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-primary-foreground/20 flex items-center justify-center">
              <Plus className="w-7 h-7 text-primary-foreground" />
            </div>
            <div>
              <p className="text-lg font-display font-bold text-primary-foreground">Create Invoice</p>
              <p className="text-sm text-primary-foreground/70">Tap to generate a new bill</p>
            </div>
          </div>
        </Link>
      </motion.div>}

      {/* GST tile — Easy Mode users still need a one-tap path to the filing
          numbers (sales, purchases, net tax). Putting it just under the
          create-invoice hero keeps it discoverable without crowding the grid. */}
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.05 }}>
        <Link
          to={gstLink}
          className="block w-full rounded-2xl elevated-card border-primary/20 p-4 transition-all active:scale-[0.98]"
        >
          <div className="flex items-center gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-primary/10 border border-primary/15 flex items-center justify-center shrink-0">
              <FileBarChart2 className="w-5 h-5 text-primary" />
            </div>
            <div className="flex-1 min-w-0">
              {/* Even short, the badge overflows the row by a few px at 360 and less: it drops whole under the title. */}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <p className="text-[14px] font-display font-semibold text-foreground">GST Summary</p>
                <span className="premium-badge text-[9px] whitespace-nowrap bg-primary/12 text-primary">{periodLabel}</span>
              </div>
              <p className="text-[11px] text-muted-foreground mt-0.5 tabular-nums">
                GST on sales {formatCurrency(tileTax)} · {tileCount} sale{tileCount === 1 ? "" : "s"}
              </p>
            </div>
            <ArrowRight className="w-4 h-4 text-muted-foreground" />
          </div>
        </Link>
      </motion.div>

      {/* Quick Stats */}
      <div className="grid grid-cols-2 gap-3">
        <div className="stat-card rounded-2xl p-4">
          <div className="flex items-center justify-between mb-1">
            <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Total Sales</p>
            <IndianRupee className="w-3.5 h-3.5 text-chart-1" />
          </div>
          <p className="text-xl font-display font-bold text-chart-1 tracking-tight">{formatCurrency(totals.outward)}</p>
          <p className="text-[10px] text-muted-foreground/70">FY {selectedFY}</p>
        </div>
        <div className="stat-card rounded-2xl p-4">
          <div className="flex items-center justify-between mb-1">
            {/* Sales only, beside Total Sales (D-36): the count added purchases. */}
            <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Sales bills</p>
            <Receipt className="w-3.5 h-3.5 text-chart-4" />
          </div>
          <p className="text-xl font-display font-bold text-chart-4 tracking-tight">{totals.outward_count ?? 0}</p>
          <p className="text-[10px] text-muted-foreground/70">FY {selectedFY}</p>
        </div>
      </div>

      {/* Quick Actions. Reading bill photos first, beside Import Excel: the Easy home had no way into AI import (A-07). */}
      <div className="grid grid-cols-2 gap-3">
        {canImport && (
          <>
            <Link to="/billing/invoice/ai-import" className="flex items-center gap-3 p-3.5 rounded-xl border border-primary/45 bg-secondary/10 hover:bg-primary/8 transition-all">
              <div className="w-9 h-9 rounded-xl bg-primary/10 border border-primary/15 flex items-center justify-center"><Camera className="w-4 h-4 text-primary" /></div>
              <div><p className="text-[12px] font-semibold text-foreground">Read Bill Photos</p></div>
            </Link>
            <Link to="/billing/invoice/import" className="flex items-center gap-3 p-3.5 rounded-xl border border-border/40 bg-secondary/10 hover:bg-primary/8 transition-all">
              <div className="w-9 h-9 rounded-xl bg-chart-2/10 border border-chart-2/15 flex items-center justify-center"><Upload className="w-4 h-4 text-chart-2" /></div>
              <div><p className="text-[12px] font-semibold text-foreground">Import Excel</p></div>
            </Link>
          </>
        )}
        {canCreate && (
          <>
            <Link to="/billing/customer/new" className="flex items-center gap-3 p-3.5 rounded-xl border border-border/40 bg-secondary/10 hover:bg-primary/8 transition-all">
              <div className="w-9 h-9 rounded-xl bg-primary/10 border border-primary/15 flex items-center justify-center"><Users className="w-4 h-4 text-primary" /></div>
              <div><p className="text-[12px] font-semibold text-foreground">Add Customer</p></div>
            </Link>
            <Link to="/billing/product/new" className="flex items-center gap-3 p-3.5 rounded-xl border border-border/40 bg-secondary/10 hover:bg-primary/8 transition-all">
              <div className="w-9 h-9 rounded-xl bg-primary/10 border border-primary/15 flex items-center justify-center"><Package className="w-4 h-4 text-primary" /></div>
              <div><p className="text-[12px] font-semibold text-foreground">Add Product</p></div>
            </Link>
          </>
        )}
        <Link to="/billing/reports" className="flex items-center gap-3 p-3.5 rounded-xl border border-border/40 bg-secondary/10 hover:bg-primary/8 transition-all">
          <div className="w-9 h-9 rounded-xl bg-chart-3/10 border border-chart-3/15 flex items-center justify-center"><BarChart3 className="w-4 h-4 text-chart-3" /></div>
          <div><p className="text-[12px] font-semibold text-foreground">Reports</p></div>
        </Link>
      </div>

      {/* Recent Invoices */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-display font-semibold text-foreground">Recent Invoices</h2>
          <Link to="/billing/invoice/list" className="text-[11px] text-primary font-semibold flex items-center gap-1">
            All <ArrowRight className="w-3 h-3" />
          </Link>
        </div>
        <div className="space-y-2.5">
          {recentInvoices.length === 0 && (
            <div className="flex flex-col items-center gap-3 py-12 text-muted-foreground">
              {isLoading
                ? <Loader2 className="w-6 h-6 animate-spin text-primary/70" />
                : <FileText className="w-10 h-10 opacity-30" />}
              <p className="text-sm font-medium">{isLoading ? "Loading invoices…" : "No invoices yet"}</p>
              {/* Not to a viewer, whose Create Invoice card is hidden (D-14; review R-2). */}
              {!isLoading && canCreate && <p className="text-xs">Create your first invoice above</p>}
            </div>
          )}
          {recentInvoices.map((inv) => (
            <Link key={inv.id} to={`/billing/invoice/${inv.id}`} className="elevated-card rounded-xl p-4 transition-all block">
              <div className="flex items-start justify-between mb-2">
                <div>
                  <p className="text-[13px] font-semibold text-primary">{inv.invoiceNumber}</p>
                  <p className="text-[11px] text-muted-foreground">{formatDate(inv.invoice_date || "")} · {inv.customerName}</p>
                </div>
              </div>
              <div className="flex items-center justify-between">
                {/* A purchase in amber, as the Expert list shows it: red read as an error (B-33). */}
                <span className={cn(
                  "premium-badge text-[9px]",
                  inv.type === "OUTWARD" ? "bg-primary/12 text-primary" : "bg-warning/12 text-warning"
                )}>{inv.type}</span>
                <p className="text-[15px] font-display font-bold text-foreground tabular-nums">{formatCurrency(inv.total)}</p>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}
