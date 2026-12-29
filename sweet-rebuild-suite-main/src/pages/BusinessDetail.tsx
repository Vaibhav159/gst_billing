import { useParams, Link, useNavigate, useOutletContext } from "react-router-dom";
import { formatCurrency, formatCompactCurrency, formatDate } from "@/utils/mockData";
import { useBusiness, useInvoices, buildInvoiceParams } from "@/hooks/useDataStore";
import { useLatest } from "@/hooks/useLatest";
import api from "@/utils/api";
import Breadcrumbs from "@/components/Breadcrumbs";
import {
  ArrowLeft, Pencil, Trash2, Building2,
  MapPin,
  Copy, CheckCircle2, Eye, Loader2,
} from "lucide-react";
import { motion } from "framer-motion";
import { cn } from "@/utils/utils";
import { useToast } from "@/hooks/use-toast";
import { usePermission } from "@/hooks/usePermission";
import { deleteWithFeedback } from "@/utils/deleteFeedback";
import { useState } from "react";
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import DeleteConfirmDialog from "@/components/DeleteConfirmDialog";
import { useIsMobile } from "@/hooks/use-mobile";


export default function BusinessDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { toast } = useToast();
  // Admins only: the API refuses DELETE for editors and viewers. A viewer edits nothing (D-14); an editor edits a firm, its admin fields locked (D-16).
  const { canDelete, canEdit } = usePermission();
  const isMobile = useIsMobile();
  const { selectedFY } = useOutletContext<{ selectedFY: string }>();
  // Its own record counts its customers, and Delete asks the server itself: every firm, and up to 1,000 customers with
  // their figures, were loaded for those two alone (review of D-11, S4).
  const { item: biz, isLoading } = useBusiness(id);
  // The year picked at the top, by the server's totals for it and its bill count (D-11): the tiles added up the latest
  // 50 bills of every year. The chart takes the same year's months.
  const year = { businessId: id, fyFilter: selectedFY };
  const { items: invoices, totalCount, isLoading: billsLoading, error: billsError } = useInvoices(year);
  const yearQuery = buildInvoiceParams(year).toString();
  const { data: totals } = useLatest(
    () => api.get(`invoices/totals/?${yearQuery}`).then((res) => ({
      outward: Number(res.data.outward_total) || 0, inward: Number(res.data.inward_total) || 0 })),
    [yearQuery],
  );
  const { data: months } = useLatest(
    () => api.get<{ year: number; month: number; outward_total: string | null; inward_total: string | null }[]>(`invoices/monthly_totals/?${yearQuery}`)
      .then((res) => res.data),
    [yearQuery],
  );
  // The year's six best buyers from this firm, by its sales to them, as the server ranks them (D-11): the card added
  // up the loaded bills (the latest 50) and listed only the customers linked to the firm.
  const yearBounds = buildInvoiceParams(year);
  const topQuery = new URLSearchParams({ business: id || "", start_date: yearBounds.get("start_date") || "",
    end_date: yearBounds.get("end_date") || "", limit: "6" }).toString();
  const { data: buyers, loading: buyersLoading, failed: buyersFailed } = useLatest(
    () => api.get<{ id: number; name: string; total_amount: number | string; invoice_count: number }[]>(`customers/top/?${topQuery}`)
      .then((res) => (Array.isArray(res.data) ? res.data : [])),
    [topQuery],
  );
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  // Consistent loading + not-found treatment — mirrors InvoiceDetail.
  if (isLoading) return (
    <div className="p-10 flex items-center gap-3 text-muted-foreground">
      <Loader2 className="w-5 h-5 animate-spin" />
      <span className="text-sm">Loading business…</span>
    </div>
  );
  if (!biz) return (
    <div className="p-10 max-w-md mx-auto">
      <div className="elevated-card rounded-2xl p-8 flex flex-col items-center gap-4 text-center">
        <div className="w-14 h-14 rounded-2xl bg-warning/10 border border-warning/20 flex items-center justify-center">
          <Building2 className="w-7 h-7 text-warning" />
        </div>
        <div>
          <h2 className="text-[16px] font-display font-semibold text-foreground">Business not found</h2>
          <p className="text-xs text-muted-foreground mt-1">This business may have been deleted or the link is stale.</p>
        </div>
        <Link to="/billing/business/list" className="premium-btn-ghost text-sm"><ArrowLeft className="w-4 h-4" /> Back to businesses</Link>
      </div>
    </div>
  );

  const bizInvoices = invoices.filter((inv) => String(inv.businessId) === String(id));
  // "—" until the figures come (or if they don't).
  const shows = (v: number | undefined, f: (n: number) => string) => (v === undefined ? "—" : f(v));
  const period = `FY ${selectedFY}`;
  const totalOutward = totals?.outward;
  const totalInward = totals?.inward;
  const netAmount = totals ? totals.outward - totals.inward : undefined;
  // Not 0 while the bills load or when they don't: as if the firm had none that year (review S4).
  const invoiceCount = billsLoading || billsError ? undefined : totalCount;
  const initials = biz.name.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text); setCopiedField(label); setTimeout(() => setCopiedField(null), 1500);
  };

  // Build monthly data for the FY picked at the top (Apr-Mar). It read a financialYear the firm doesn't have, and
  // charted the calendar year's FY: from January to March, the next one.
  const today = new Date();
  const fyStartYear = parseInt(selectedFY, 10) || (today.getMonth() + 1 >= 4 ? today.getFullYear() : today.getFullYear() - 1);
  const monthlyData = Array.from({ length: 12 }, (_, i) => {
    const calMonth = i < 9 ? i + 3 : i - 9; // Apr=3, May=4, ..., Mar=2
    const calYear = i < 9 ? fyStartYear : fyStartYear + 1;
    const month = new Date(calYear, calMonth, 1);
    const monthStr = month.toLocaleDateString("en-IN", { month: "short" });
    const totalsOf = (months || []).find((m) => m.year === calYear && m.month === calMonth + 1);
    return { month: monthStr, outward: Number(totalsOf?.outward_total) || 0, inward: Number(totalsOf?.inward_total) || 0 };
  });

  const topCustomers = (buyers || []).map((c) => ({
    id: String(c.id), name: c.name || "—", revenue: Number(c.total_amount) || 0, invCount: Number(c.invoice_count) || 0,
  }));

  return (
    <div className={cn("space-y-6 max-w-[1440px] mx-auto", isMobile ? "p-4 pb-24" : "p-6 lg:p-10 space-y-7")}>
      <Breadcrumbs items={[{ label: "Businesses", href: "/billing/business/list" }, { label: biz.name }]} />

      {/* Hero */}
      <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }} className="flex flex-col gap-4">
        <div className="flex items-center gap-4">
          <div className={cn("rounded-2xl bg-gradient-to-br from-chart-4/25 to-chart-4/5 border border-chart-4/20 flex items-center justify-center text-chart-4 font-display font-bold shadow-lg", isMobile ? "w-12 h-12 text-base" : "w-16 h-16 text-xl")}>
            {initials}
          </div>
          <div className="min-w-0">
            <h1 className={cn("font-display font-bold text-foreground tracking-tight", isMobile ? "text-lg" : "text-3xl")}>{biz.name}</h1>
            <div className="flex items-center gap-2 mt-1 text-[12px] text-muted-foreground flex-wrap">
              <span className="flex items-center gap-1"><MapPin className="w-3 h-3" />{biz.state_name}</span>
              <span className="font-mono">{biz.gst_number}</span>
            </div>
          </div>
        </div>
        {!isMobile && (
          <div className="flex items-center gap-2.5">
            <button onClick={() => navigate(-1)} className="premium-btn-ghost text-[13px] h-9"><ArrowLeft className="w-4 h-4" /> Back</button>
            {canEdit && <Link to={`/billing/business/edit/${id}`} className="premium-btn-outline text-[13px] h-9 border-primary/30 text-primary"><Pencil className="w-4 h-4" /> Edit</Link>}
            {canDelete && <button onClick={() => setDeleteOpen(true)} className="premium-btn-outline text-[13px] h-9 border-destructive/30 text-destructive"><Trash2 className="w-4 h-4" /> Delete</button>}
          </div>
        )}
      </motion.div>

      {/* Stats */}
      <div className={cn("grid gap-3", isMobile ? "grid-cols-2" : "grid-cols-2 lg:grid-cols-5")}>
        {[
          { label: "Outward", value: shows(totalOutward, formatCompactCurrency), full: `${shows(totalOutward, formatCurrency)} in ${period}`, period, color: "text-success" },
          { label: "Inward", value: shows(totalInward, formatCompactCurrency), full: `${shows(totalInward, formatCurrency)} in ${period}`, period, color: "text-warning" },
          { label: "Net", value: shows(netAmount, formatCompactCurrency), full: `${shows(netAmount, formatCurrency)} in ${period}`, period, color: (netAmount ?? 0) >= 0 ? "text-success" : "text-destructive" },
          { label: "Invoices", value: shows(invoiceCount, (n) => n.toLocaleString("en-IN")), full: `${shows(invoiceCount, String)} invoices in ${period}`, period, color: "text-chart-1" },
          { label: "Customers", value: shows(biz.customer_count, (n) => n.toLocaleString("en-IN")), full: `${shows(biz.customer_count, String)} unique customers`, color: "text-chart-4" },
        ].map((s) => (
          <div key={s.label} className="elevated-card rounded-2xl p-4" title={s.full}>
            <p className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider">{s.label}</p>
            <p className={cn("font-display font-bold tabular-nums mt-1", s.color, isMobile ? "text-base" : "text-xl")}>{s.value}</p>
            {s.period && <p className="text-[10px] text-muted-foreground mt-0.5">{s.period}</p>}
          </div>
        ))}
      </div>

      <div className={cn("grid gap-5", isMobile ? "grid-cols-1" : "grid-cols-1 lg:grid-cols-12")}>
        <div className={cn(isMobile ? "" : "lg:col-span-4", "space-y-5")}>
          {/* Business Info */}
          <div className="elevated-card rounded-2xl p-5 space-y-3">
            <h2 className="text-xs font-display font-semibold text-muted-foreground uppercase tracking-wider">Business Info</h2>
            {[
              { label: "GST", value: biz.gst_number, copyable: true },
              { label: "PAN", value: biz.pan_number, copyable: true },
              { label: "State", value: biz.state_name },
              { label: "Address", value: biz.address },
            ].map((f) => (
              <div key={f.label} className="flex items-start justify-between">
                <div><p className="text-[10px] text-muted-foreground uppercase">{f.label}</p><p className="text-[13px] text-foreground">{f.value || "—"}</p></div>
                {f.copyable && f.value && <button onClick={() => copyToClipboard(f.value ?? "", f.label)} className="mt-2 text-muted-foreground hover:text-foreground">{copiedField === f.label ? <CheckCircle2 className="w-3.5 h-3.5 text-success" /> : <Copy className="w-3.5 h-3.5" />}</button>}
              </div>
            ))}
          </div>
          {/* Contact */}
          <div className="elevated-card rounded-2xl p-5 space-y-3">
            <h2 className="text-xs font-display font-semibold text-muted-foreground uppercase tracking-wider">Contact</h2>
            <div><p className="text-[10px] text-muted-foreground uppercase">Phone</p><p className="text-[13px] text-foreground tabular-nums">{biz.mobile_number || "—"}</p></div>
            <div><p className="text-[10px] text-muted-foreground uppercase">Email</p><p className="text-[13px] text-foreground">{biz.email || "—"}</p></div>
          </div>
          {/* Bank */}
          <div className="elevated-card rounded-2xl p-5 space-y-3">
            <h2 className="text-xs font-display font-semibold text-muted-foreground uppercase tracking-wider">Bank Details</h2>
            {[{ label: "Bank", value: biz.bank_name }, { label: "Account", value: biz.bank_account_number }, { label: "IFSC", value: biz.bank_ifsc_code }, { label: "Branch", value: biz.bank_branch_name }].map((f) => (
              <div key={f.label}><p className="text-[10px] text-muted-foreground uppercase">{f.label}</p><p className="text-[13px] text-foreground">{f.value || "—"}</p></div>
            ))}
          </div>
        </div>

        <div className={cn(isMobile ? "" : "lg:col-span-8", "space-y-5")}>
          {/* Chart */}
          <div className="elevated-card rounded-2xl p-5">
            <h2 className="text-xs font-display font-semibold text-muted-foreground uppercase tracking-wider mb-3">Revenue Trend</h2>
            <ResponsiveContainer width="100%" height={180}>
              <AreaChart data={monthlyData}>
                <defs>
                  <linearGradient id="bizOutGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="hsl(var(--success))" stopOpacity={0.2} /><stop offset="95%" stopColor="hsl(var(--success))" stopOpacity={0} /></linearGradient>
                </defs>
                <XAxis dataKey="month" axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                {/* Y-axis values are full rupees here (not pre-divided by
                    1000), so use formatCompactCurrency directly to get
                    "₹5.11L" instead of the previous "511k" bug. */}
                <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} width={48} tickFormatter={(v) => formatCompactCurrency(v)} />
                <Tooltip contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: "12px", fontSize: "12px" }} formatter={(value: number) => [formatCompactCurrency(value)]} />
                <Area type="monotone" dataKey="outward" stroke="hsl(var(--success))" strokeWidth={2} fill="url(#bizOutGrad)" />
                <Area type="monotone" dataKey="inward" stroke="hsl(var(--warning))" strokeWidth={1.5} fill="transparent" />
              </AreaChart>
            </ResponsiveContainer>
          </div>

          {/* Top Customers */}
          <div className="elevated-card rounded-2xl p-5 space-y-3">
            {/* No count: it was the customers linked to the firm, and the buyers listed needn't be (review M5). */}
            <h2 className="text-xs font-display font-semibold text-muted-foreground uppercase tracking-wider">Top Customers</h2>
            {/* Not the heading over nothing while they load, nor in a year without sales (round-2 review S-5). */}
            {topCustomers.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                {buyersLoading
                  ? <><Loader2 className="w-4 h-4 animate-spin inline mr-2" />Loading…</>
                  : buyersFailed ? "Couldn't load the top customers." : `No sales in ${period}`}
              </p>
            ) : (
              <div className={cn("grid gap-3", isMobile ? "grid-cols-1" : "grid-cols-1 md:grid-cols-2")}>
                {topCustomers.map((c) => (
                  <Link key={c.id} to={`/billing/customer/${c.id}`} className="flex items-center gap-3 p-3 rounded-xl border border-border/40 hover:bg-secondary/20 group">
                    <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center text-primary text-[11px] font-bold shrink-0">{c.name.split(" ").map((w) => w[0]).join("").slice(0, 2)}</div>
                    <div className="flex-1 min-w-0"><p className="text-[12px] font-semibold text-foreground truncate" title={c.name}>{c.name}</p><p className="text-[10px] text-muted-foreground">{c.invCount} inv</p></div>
                    <p className="text-[11px] font-bold text-success tabular-nums">{formatCurrency(c.revenue)}</p>
                  </Link>
                ))}
              </div>
            )}
          </div>

          {/* Recent Invoices */}
          <div className="elevated-card rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-border/30">
              <h2 className="text-xs font-display font-semibold text-muted-foreground uppercase tracking-wider">Recent Invoices ({shows(invoiceCount, String)})</h2>
            </div>
            {isMobile ? (
              <div className="divide-y divide-border/30">
                {bizInvoices.slice(0, 8).map((inv) => (
                  <Link key={inv.id} to={`/billing/invoice/${inv.id}`} className="flex items-center gap-3 p-4 hover:bg-secondary/20">
                    <div className="flex-1 min-w-0">
                      <p className="text-[13px] font-semibold text-primary">{inv.invoiceNumber}</p>
                      <p className="text-[11px] text-muted-foreground">{formatDate(inv.invoice_date || "")} · {inv.customerName}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-[13px] font-bold text-foreground tabular-nums">{formatCurrency(inv.total)}</p>
                      <span className={cn("text-[10px] font-bold uppercase", inv.type === "OUTWARD" ? "text-success" : "text-warning")}>{inv.type}</span>
                    </div>
                  </Link>
                ))}
              </div>
            ) : (
              <table className="table-premium w-full">
                <thead><tr>{["Invoice #", "Date", "Customer", "Total", "Type", ""].map((h) => <th key={h} className="text-[11px]">{h}</th>)}</tr></thead>
                <tbody>
                  {bizInvoices.slice(0, 8).map((inv) => (
                    <tr key={inv.id}>
                      <td><Link to={`/billing/invoice/${inv.id}`} className="text-primary hover:underline font-semibold text-[13px]">{inv.invoiceNumber}</Link></td>
                      <td className="text-muted-foreground text-[13px]">{formatDate(inv.invoice_date || "")}</td>
                      <td className="text-foreground text-[13px]">{inv.customerName}</td>
                      <td className="font-bold text-foreground tabular-nums text-[13px]">{formatCurrency(inv.total)}</td>
                      <td><span className={cn("premium-badge text-[10px]", inv.type === "OUTWARD" ? "bg-success/12 text-success" : "bg-warning/12 text-warning")}>{inv.type}</span></td>
                      <td><Link to={`/billing/invoice/${inv.id}`} className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-secondary/40 text-muted-foreground"><Eye className="w-3.5 h-3.5" /></Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>

      {/* Edit and Delete, neither of them a viewer's: no empty bar for one (D-14). */}
      {isMobile && (canEdit || canDelete) && (
        <div className="fixed bottom-16 left-0 right-0 z-40 bg-card/95 backdrop-blur-md border-t border-border/50 px-4 py-3 safe-area-bottom">
          <div className="flex items-center gap-2">
            {canEdit && <Link to={`/billing/business/edit/${id}`} className="premium-btn-outline flex-1 text-[12px] h-10 border-primary/30 text-primary"><Pencil className="w-3.5 h-3.5" /> Edit</Link>}
            {canDelete && <button onClick={() => setDeleteOpen(true)} className="premium-btn-outline flex-1 text-[12px] h-10 border-destructive/30 text-destructive"><Trash2 className="w-3.5 h-3.5" /> Delete</button>}
          </div>
        </div>
      )}

      <DeleteConfirmDialog open={deleteOpen} onOpenChange={setDeleteOpen} itemName={biz.name} itemType="Business"
        onConfirm={async () => { if (await deleteWithFeedback(() => api.delete(`businesses/${id}/`), toast, { label: "Business", name: biz.name })) navigate("/billing/business/list"); }} />
    </div>
  );
}
