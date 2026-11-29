import { logger } from "@/utils/logger";
import { useParams, Link, useNavigate } from "react-router-dom";
import {
  ArrowLeft, Pencil, FileText, Trash2, Plus, Phone, Mail, MapPin,
  Tag, TrendingUp, TrendingDown, Activity,
  Eye, Copy, CheckCircle2, Download, Loader2,
  Users,
} from "lucide-react";
import { motion } from "framer-motion";
import { ResponsiveContainer, AreaChart, Area } from "recharts";
import { formatCurrency, formatCompactCurrency, formatDate } from "@/utils/mockData";
import { useCustomer, useBusinesses, useInvoices } from "@/hooks/useDataStore";
import { useLatest } from "@/hooks/useLatest";
import Breadcrumbs from "@/components/Breadcrumbs";
import { cn } from "@/utils/utils";
import { useToast } from "@/hooks/use-toast";
import { usePermission } from "@/hooks/usePermission";
import { deleteWithFeedback } from "@/utils/deleteFeedback";
import DeleteConfirmDialog from "@/components/DeleteConfirmDialog";
import { useState } from "react";
import api from "@/utils/api";
import { customerInvoicesForPdf } from "@/utils/pdfInvoices";
import { exportFileName, zipResultToast } from "@/utils/pdfFileName";
import { loadPart, PartLoadError } from "@/utils/loadPart";
import { useIsMobile } from "@/hooks/use-mobile";


export default function CustomerDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { toast } = useToast();
  // Admins only: the API refuses DELETE for editors and viewers. A viewer edits nothing and makes no bill (D-14).
  const { canDelete, canEdit, canCreate } = usePermission();
  const isMobile = useIsMobile();
  const [showDelete, setShowDelete] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [dlProgress, setDlProgress] = useState({ current: 0, total: 0 });
  // Delete asks the server itself: up to 1,000 customers with their figures were loaded for it alone (review of D-11, S4).
  const { item: customer, isLoading } = useCustomer(id);
  const { items: businesses } = useBusinesses();
  const { items: invoices, totalCount } = useInvoices({ customerId: id });
  // The cards count every invoice, not the first page of the list (H18), and
  // only this customer's: a slow answer for the last one is dropped.
  const { data: totals } = useLatest(
    () => api.get(`invoices/totals/?customer_id=${id}`).then((res) => ({
      outward_total: Number(res.data.outward_total) || 0, inward_total: Number(res.data.inward_total) || 0 })),
    [id],
  );
  // What the customer bought most, every year as the page's totals are, as the server adds it up (D-11): the card
  // added up line items of list rows, which carry none, so it never showed, and its rows linked to a line's own id.
  const productsQuery = new URLSearchParams({ customer: id || "", limit: "5" }).toString();
  const { data: bought } = useLatest(
    () => api.get<{ id: number | null; name: string; total_amount: number | string }[]>(`products/top/?${productsQuery}`)
      .then((res) => (Array.isArray(res.data) ? res.data : [])),
    [productsQuery],
  );

  // Consistent loading + not-found treatment, mirrors InvoiceDetail.
  if (isLoading) return (
    <div className="p-10 flex items-center gap-3 text-muted-foreground">
      <Loader2 className="w-5 h-5 animate-spin" />
      <span className="text-sm">Loading customer…</span>
    </div>
  );
  if (!customer) return (
    <div className="p-10 max-w-md mx-auto">
      <div className="elevated-card rounded-2xl p-8 flex flex-col items-center gap-4 text-center">
        <div className="w-14 h-14 rounded-2xl bg-warning/10 border border-warning/20 flex items-center justify-center">
          <Users className="w-7 h-7 text-warning" />
        </div>
        <div>
          <h2 className="text-[16px] font-display font-semibold text-foreground">Customer not found</h2>
          <p className="text-xs text-muted-foreground mt-1">This customer may have been deleted or the link is stale.</p>
        </div>
        <Link to="/billing/customer/list" className="premium-btn-ghost text-sm"><ArrowLeft className="w-4 h-4" /> Back to customers</Link>
      </div>
    </div>
  );

  const custInvoices = invoices.filter((inv) => String(inv.customerId) === String(id));
  // "—" until the totals come (or if they don't): the first page's sums
  // looked like the customer's totals and weren't.
  const totalSales = totals ? totals.outward_total : null;
  const totalPurchases = totals ? totals.inward_total : null;
  const invoiceCount = Math.max(totalCount || 0, custInvoices.length);
  const netAmount = totals ? totals.outward_total - totals.inward_total : null;
  const money = (v: number | null, f: (n: number) => string) => (v === null ? "—" : f(v));
  const sortedInvoices = [...custInvoices].sort((a, b) => new Date(b.invoice_date || "").getTime() - new Date(a.invoice_date || "").getTime());

  const monthlyMap: Record<string, number> = {};
  custInvoices.filter((i) => i.type === "OUTWARD").forEach((inv) => {
    const month = (inv.invoice_date || "").slice(0, 7);
    monthlyMap[month] = (monthlyMap[month] || 0) + inv.total;
  });
  const trendData = Object.entries(monthlyMap).sort().map(([k, v]) => ({ month: k, value: v }));

  const handleDownloadAll = async () => {
    if (custInvoices.length === 0) return;
    setDownloading(true);
    try {
      // The PDF and ZIP part loads now, before any work; one that can't load says to reload (review I-1).
      const { generateBulkPDFZip } = await loadPart(() => import("@/utils/generateBulkPDF"));
      // Every invoice, with its lines: page 1 of the list had at most 50 and
      // no line items, so each PDF printed an empty item table (H18).
      const all = await customerInvoicesForPdf(String(id));
      setDlProgress({ current: 0, total: all.length });
      toast({ title: "Generating PDFs", description: `Creating ${all.length} invoice PDFs...` });
      const { blob: zipBlob, written, failed } = await generateBulkPDFZip(
        all,
        businesses,
        [customer],
        (current, total) => setDlProgress({ current, total })
      );
      const url = window.URL.createObjectURL(zipBlob);
      const a = document.createElement("a");
      a.href = url;
      // The customer, every year, and what it holds, as the app's other downloads (P1-b, review S-2).
      a.download = exportFileName(customer.name, undefined, undefined, "invoice-PDFs", "zip");
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
      toast(zipResultToast(written, all.length, failed));
    } catch (err) {
      logger.error("Bulk PDF failed", err);
      toast({ title: "Download Failed", description: err instanceof PartLoadError ? err.message : "Could not generate PDFs.", variant: "destructive" });
    }
    setDownloading(false);
  };

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    setCopiedField(label);
    setTimeout(() => setCopiedField(null), 2000);
    toast({ title: "Copied", description: `${label} copied` });
  };

  const topProducts = (bought || []).map((p, i) => ({
    key: `${i}-${p.name}`, id: p.id != null ? String(p.id) : null, name: p.name, amount: Number(p.total_amount) || 0,
  }));

  return (
    <div className={cn("space-y-6 max-w-[1440px] mx-auto", isMobile ? "p-4 pb-24" : "p-6 lg:p-10 space-y-7")}>
      <Breadcrumbs items={[{ label: "Customers", href: "/billing/customer/list" }, { label: customer.name }]} />

      {/* Hero */}
      <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4 }}
        className="elevated-card rounded-2xl p-5">
        <div className="flex items-start gap-4">
          <div className={cn("rounded-2xl bg-gradient-to-br from-primary/25 to-primary/5 border border-primary/20 flex items-center justify-center text-primary font-bold font-display shrink-0", isMobile ? "w-12 h-12 text-base" : "w-16 h-16 text-xl")}>
            {customer.name.split(" ").map((w) => w[0]).join("").slice(0, 2)}
          </div>
          <div className="flex-1 min-w-0">
            <h1 className={cn("font-display font-bold text-foreground tracking-tight", isMobile ? "text-lg" : "text-2xl lg:text-3xl")}>{customer.name}</h1>
            <div className="flex items-center gap-2 mt-1.5 flex-wrap">
              {(customer.tags || []).map((t) => (
                <span key={t} className={cn("inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold uppercase tracking-wider",
                  t === "VIP" ? "bg-chart-4/12 text-chart-4" : t === "Wholesale" ? "bg-chart-3/12 text-chart-3" : t === "Retail" ? "bg-success/12 text-success" : "bg-primary/10 text-primary"
                )}><Tag className="w-2.5 h-2.5" />{t}</span>
              ))}
            </div>
          </div>
        </div>
        {!isMobile && (
          <div className="flex items-center gap-2 mt-4">
            <button onClick={() => navigate(-1)} className="premium-btn-ghost text-[13px] h-9"><ArrowLeft className="w-4 h-4" /> Back</button>
            <Link to={`/billing/customer/${id}/statement`} className="premium-btn-ghost text-[13px] h-9"><FileText className="w-4 h-4" /> Statement</Link>
            <button onClick={handleDownloadAll} disabled={downloading || custInvoices.length === 0} className="premium-btn-ghost text-[13px] h-9">
              {downloading ? <><Loader2 className="w-4 h-4 animate-spin" /> {dlProgress.current}/{dlProgress.total}</> : <><Download className="w-4 h-4" /> Download All PDFs</>}
            </button>
            {canEdit && <Link to={`/billing/customer/edit/${id}`} className="premium-btn-outline text-[13px] h-9 border-primary/30 text-primary"><Pencil className="w-4 h-4" /> Edit</Link>}
            {canDelete && <button onClick={() => setShowDelete(true)} className="premium-btn-outline text-[13px] h-9 border-destructive/30 text-destructive"><Trash2 className="w-4 h-4" /> Delete</button>}
          </div>
        )}
      </motion.div>

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { label: "Sales", value: money(totalSales, formatCompactCurrency), full: money(totalSales, formatCurrency), icon: TrendingUp, color: "text-success" },
          { label: "Purchases", value: money(totalPurchases, formatCompactCurrency), full: money(totalPurchases, formatCurrency), icon: TrendingDown, color: "text-warning" },
          { label: "Net", value: money(netAmount, formatCompactCurrency), full: money(netAmount, formatCurrency), icon: Activity, color: (netAmount ?? 0) >= 0 ? "text-success" : "text-destructive" },
          { label: "Invoices", value: invoiceCount.toLocaleString("en-IN"), full: `${invoiceCount} invoices`, icon: FileText, color: "text-chart-4" },
        ].map((stat) => {
          const Icon = stat.icon;
          return (
            <div key={stat.label} className="stat-card rounded-2xl p-4" title={stat.full}>
              <div className="flex items-center justify-between mb-1.5">
                <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{stat.label}</p>
                <Icon className={cn("w-3.5 h-3.5", stat.color)} />
              </div>
              <p className={cn("font-display font-bold tabular-nums", stat.color, isMobile ? "text-base" : "text-xl")}>{stat.value}</p>
            </div>
          );
        })}
      </div>

      {/* Content */}
      <div className={cn("grid gap-5", isMobile ? "grid-cols-1" : "grid-cols-1 lg:grid-cols-12")}>
        <div className={cn(isMobile ? "" : "lg:col-span-4", "space-y-5")}>
          {/* Contact */}
          <div className="elevated-card rounded-2xl p-5 space-y-3">
            <h2 className="text-xs font-display font-semibold text-foreground uppercase tracking-wider">Contact</h2>
            {[
              { icon: Phone, label: "Mobile", value: customer.mobile_number },
              { icon: Mail, label: "Email", value: customer.email },
              { icon: MapPin, label: "State", value: customer.state_name },
            ].map((f) => (
              <div key={f.label} className="flex items-center gap-3 p-2 rounded-xl">
                <f.icon className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                <div className="min-w-0"><p className="text-[10px] text-muted-foreground uppercase">{f.label}</p><p className="text-[13px] text-foreground truncate">{f.value || "—"}</p></div>
              </div>
            ))}
          </div>

          {/* Tax Info */}
          <div className="elevated-card rounded-2xl p-5 space-y-3">
            <h2 className="text-xs font-display font-semibold text-foreground uppercase tracking-wider">Tax Info</h2>
            {[{ label: "GST", value: customer.gst_number }, { label: "PAN", value: customer.pan_number }].map((f) => (
              <div key={f.label} className="flex items-center justify-between p-2.5 rounded-xl bg-secondary/15 border border-border/30">
                <div><p className="text-[10px] text-muted-foreground uppercase">{f.label}</p><code className="text-[12px] font-mono text-foreground">{f.value || "—"}</code></div>
                {f.value && (
                  <button onClick={() => copyToClipboard(f.value ?? "", f.label)} className="w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground">
                    {copiedField === f.label ? <CheckCircle2 className="w-3.5 h-3.5 text-success" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                )}
              </div>
            ))}
          </div>

          {topProducts.length > 0 && (
            <div className="elevated-card rounded-2xl p-5 space-y-3">
              <h2 className="text-xs font-display font-semibold text-foreground uppercase tracking-wider">Top Products</h2>
              {topProducts.map((p, i) => {
                const row = (
                  <>
                    <span className="w-5 h-5 rounded bg-success/10 flex items-center justify-center text-success text-[10px] font-bold">{i + 1}</span>
                    <div className="flex-1 min-w-0"><p className="text-[12px] font-medium text-foreground truncate">{p.name}</p></div>
                    <span className="text-[12px] font-bold text-foreground tabular-nums">{formatCurrency(p.amount)}</span>
                  </>
                );
                // Its product's page when one of that name is on file; else no link.
                return p.id ? (
                  <Link key={p.key} to={`/billing/product/${p.id}`} className="flex items-center gap-3 group">{row}</Link>
                ) : (
                  <div key={p.key} className="flex items-center gap-3">{row}</div>
                );
              })}
            </div>
          )}
        </div>

        <div className={cn(isMobile ? "" : "lg:col-span-8", "space-y-5")}>
          {trendData.length > 1 && (
            <div className="elevated-card rounded-2xl p-5">
              <h2 className="text-xs font-display font-semibold text-foreground uppercase tracking-wider mb-3">Revenue Trend</h2>
              <ResponsiveContainer width="100%" height={120}>
                <AreaChart data={trendData} margin={{ top: 4, right: 4, bottom: 0, left: 4 }}>
                  <defs>
                    <linearGradient id="custTrend" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity={0.3} />
                      <stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <Area type="monotone" dataKey="value" stroke="hsl(var(--primary))" strokeWidth={2} fill="url(#custTrend)" dot={{ fill: "hsl(var(--primary))", r: 3, strokeWidth: 0 }} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}

          {/* Invoices */}
          <div className="elevated-card rounded-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border/40">
              <h2 className="text-xs font-display font-semibold text-foreground uppercase tracking-wider">Invoices ({custInvoices.length})</h2>
              {!isMobile && canCreate && <Link to="/billing/invoice/add" className="premium-btn-primary text-[12px] h-8 px-3 gap-1"><Plus className="w-3.5 h-3.5" /> New</Link>}
            </div>
            {isMobile ? (
              <div className="divide-y divide-border/30">
                {sortedInvoices.slice(0, 10).map((inv) => (
                  <Link key={inv.id} to={`/billing/invoice/${inv.id}`} className="flex items-center gap-3 p-4 hover:bg-secondary/20">
                    <div className="flex-1 min-w-0">
                      <p className="text-[13px] font-semibold text-primary">{inv.invoiceNumber}</p>
                      <p className="text-[11px] text-muted-foreground">{formatDate(inv.invoice_date || "")} · {inv.businessName}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-[13px] font-bold text-foreground tabular-nums">{formatCurrency(inv.total)}</p>
                      <span className={cn("text-[10px] font-bold uppercase", inv.type === "OUTWARD" ? "text-success" : "text-warning")}>{inv.type}</span>
                    </div>
                  </Link>
                ))}
                {custInvoices.length === 0 && <div className="p-8 text-center text-sm text-muted-foreground">No invoices yet</div>}
              </div>
            ) : (
              <table className="table-premium">
                <thead><tr>{["Invoice #", "Date", "Business", "Amount", "Tax", "Type", ""].map((h) => <th key={h}>{h}</th>)}</tr></thead>
                <tbody>
                  {sortedInvoices.map((inv) => (
                    <tr key={inv.id}>
                      <td><Link to={`/billing/invoice/${inv.id}`} className="text-primary hover:underline font-semibold text-[13px]">{inv.invoiceNumber}</Link></td>
                      <td className="text-muted-foreground text-[13px]">{formatDate(inv.invoice_date || "")}</td>
                      <td className="text-foreground text-[13px]">{inv.businessName}</td>
                      <td className="font-bold text-foreground tabular-nums text-[13px]">{formatCurrency(inv.total)}</td>
                      <td className="text-muted-foreground text-[12px] tabular-nums">{formatCurrency(inv.totalTax)}</td>
                      <td><span className={cn("premium-badge text-[10px]", inv.type === "OUTWARD" ? "bg-success/12 text-success" : "bg-warning/12 text-warning")}>{inv.type}</span></td>
                      <td><Link to={`/billing/invoice/${inv.id}`} className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-secondary/40 text-muted-foreground"><Eye className="w-3.5 h-3.5" /></Link></td>
                    </tr>
                  ))}
                  {custInvoices.length === 0 && <tr><td colSpan={7} className="text-center py-12 text-muted-foreground">No invoices</td></tr>}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>

      {/* Mobile Bottom Actions */}
      {isMobile && (
        <div className="fixed bottom-16 left-0 right-0 z-40 bg-card/95 backdrop-blur-md border-t border-border/50 px-4 py-3 safe-area-bottom">
          {/* The invoice bar's recipe (D-37; review 2, Minor 4): every button 12 px a side (!px-3: the premium
              buttons' px-4 and px-5 beat a plain px-3, so Delete was 48 px), 4 px gaps below 360 px, 6 from 360. It
              fits at 360-390 px. Below 360 the three named buttons drop their icons, so it fits at 320 too: Delete
              ran 8 px past the screen, where the page now cuts it off. */}
          <div className="flex items-center gap-1 min-[360px]:gap-1.5">
            {canEdit && <Link to={`/billing/customer/edit/${id}`} className="premium-btn-outline flex-1 !px-3 text-[12px] h-10 border-primary/30 text-primary"><Pencil className="w-3.5 h-3.5 max-[359px]:hidden" /> Edit</Link>}
            <button onClick={handleDownloadAll} disabled={downloading || custInvoices.length === 0} className="premium-btn-outline flex-1 !px-3 text-[12px] h-10 border-chart-3/30 text-chart-3">
              {downloading ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> {dlProgress.current}/{dlProgress.total}</> : <><Download className="w-3.5 h-3.5 max-[359px]:hidden" /> PDFs</>}
            </button>
            <Link to={`/billing/customer/${id}/statement`} className="premium-btn-primary flex-1 !px-3 text-[12px] h-10"><FileText className="w-3.5 h-3.5 max-[359px]:hidden" /> Statement</Link>
            {canDelete && <button onClick={() => setShowDelete(true)} className="premium-btn-outline h-10 !px-3 text-[12px] border-destructive/30 text-destructive" aria-label="Delete customer"><Trash2 className="w-3.5 h-3.5" /></button>}
          </div>
        </div>
      )}

      <DeleteConfirmDialog open={showDelete} onOpenChange={setShowDelete} itemName={customer.name} itemType="Customer"
        onConfirm={async () => { if (await deleteWithFeedback(() => api.delete(`customers/${id}/`), toast, { label: "Customer", name: customer.name })) navigate("/billing/customer/list"); }} />
    </div>
  );
}
