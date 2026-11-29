import { useParams, Link, useNavigate, useOutletContext } from "react-router-dom";
import { formatCurrency, formatCompactCurrency, formatDate } from "@/utils/mockData";
import { useProduct, fetchProductSales } from "@/hooks/useDataStore";
import { useLatest } from "@/hooks/useLatest";
import api from "@/utils/api";
import Breadcrumbs from "@/components/Breadcrumbs";
import {
  ArrowLeft, Pencil, Trash2, Package,
  Eye, Loader2,
} from "lucide-react";
import { motion } from "framer-motion";
import { cn } from "@/utils/utils";
import { useToast } from "@/hooks/use-toast";
import { usePermission } from "@/hooks/usePermission";
import { deleteWithFeedback } from "@/utils/deleteFeedback";
import { useEffect, useState } from "react";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import DeleteConfirmDialog from "@/components/DeleteConfirmDialog";
import { useIsMobile } from "@/hooks/use-mobile";


export default function ProductDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { toast } = useToast();
  // Admins only: the API refuses DELETE for editors and viewers. A viewer edits nothing (D-14).
  const { canDelete, canEdit } = usePermission();
  const isMobile = useIsMobile();
  const { selectedFY } = useOutletContext<{ selectedFY: string }>();
  const { item: product, isLoading: productLoading } = useProduct(id);
  // The product's own figures for the year picked at the top, in one answer (D-11, review S2): the tiles as the product
  // list counts them, the chart, buyers and bills. The page added up line items the invoice list doesn't send: ₹0.
  const { data: sales, loading: salesLoading, failed: salesFailed } =
    useLatest(() => (id ? fetchProductSales(id, selectedFY) : Promise.resolve(null)), [id, selectedFY]);
  const [deleteOpen, setDeleteOpen] = useState(false);
  type HsnVariant = { hsn_code: string; lines: number; quantity: string; amount: string; first_used: string; last_used: string; matches_catalog: boolean };
  const [hsnUsage, setHsnUsage] = useState<{ catalog_hsn: string; variants: HsnVariant[] } | null>(null);
  useEffect(() => {
    if (!id) return;
    let alive = true;
    api.get(`products/${id}/hsn_usage/`)
      .then((res) => { if (alive) setHsnUsage(res.data); })
      .catch(() => { /* the card simply doesn't render */ });
    return () => { alive = false; };
  }, [id]);
  // Only worth a card when history disagrees with itself or the catalog.
  const hsnDrift = hsnUsage && (hsnUsage.variants.length > 1 || hsnUsage.variants.some((v) => !v.matches_catalog));

  // Consistent loading + not-found treatment — mirrors InvoiceDetail.
  if (productLoading) return (
    <div className="p-10 flex items-center gap-3 text-muted-foreground">
      <Loader2 className="w-5 h-5 animate-spin" />
      <span className="text-sm">Loading product…</span>
    </div>
  );
  if (!product) return (
    <div className="p-10 max-w-md mx-auto">
      <div className="elevated-card rounded-2xl p-8 flex flex-col items-center gap-4 text-center">
        <div className="w-14 h-14 rounded-2xl bg-warning/10 border border-warning/20 flex items-center justify-center">
          <Package className="w-7 h-7 text-warning" />
        </div>
        <div>
          <h2 className="text-[16px] font-display font-semibold text-foreground">Product not found</h2>
          <p className="text-xs text-muted-foreground mt-1">This product may have been deleted or the link is stale.</p>
        </div>
        <Link to="/billing/product/list" className="premium-btn-ghost text-sm"><ArrowLeft className="w-4 h-4" /> Back to products</Link>
      </div>
    </div>
  );

  // "—" until the figures come (or if they don't).
  const shows = (v: number | undefined, f: (n: number) => string) => (v === undefined ? "—" : f(v));
  const totalRevenue = sales ? Number(sales.total_revenue) || 0 : undefined;
  const totalQty = sales ? Number(sales.qty_sold) || 0 : undefined;
  const usageCount = sales ? Number(sales.usage_count) || 0 : undefined;
  const totalTax = sales ? Number(sales.tax) || 0 : undefined;
  const avgRate = totalRevenue === undefined ? undefined : totalQty ? totalRevenue / totalQty : 0;
  const initials = product.name.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();


  // Build monthly data for the FY picked at the top (Apr-Mar).
  const today = new Date();
  const fyStartYear = parseInt(selectedFY, 10) || (today.getMonth() + 1 >= 4 ? today.getFullYear() : today.getFullYear() - 1);
  const monthlyData = Array.from({ length: 12 }, (_, i) => {
    const calMonth = i < 9 ? i + 3 : i - 9; // Apr=3, May=4, ..., Mar=2
    const calYear = i < 9 ? fyStartYear : fyStartYear + 1;
    const month = new Date(calYear, calMonth, 1);
    const monthStr = month.toLocaleDateString("en-IN", { month: "short" });
    const sold = sales?.monthly.find((m) => m.year === calYear && m.month === calMonth + 1);
    return { month: monthStr, qty: Number(sold?.qty) || 0 };
  });

  const customerUsage = (sales?.top_customers || []).map((c) => ({ id: String(c.id), name: c.name, qty: Number(c.qty) || 0, revenue: Number(c.revenue) || 0 }));

  // A phone's rows show no Type, so they list sales only: a purchase there looked like a sale (review M3). Its latest
  // sales come apart: filtered from the latest bills of both kinds, eight restocks left none (round-2 review M-2). The
  // desktop's table keeps both kinds, with its Type column.
  const recentInvoices = (isMobile ? sales?.recent_sales : sales?.recent_invoices) || [];
  // Not "(0)" and "No invoices yet" while they load, when they don't, or in a year without sales, as the firm page's
  // Top Customers (review of D-11, M1).
  const noBills = salesLoading
    ? <><Loader2 className="w-4 h-4 animate-spin inline mr-2" />Loading…</>
    : salesFailed ? "Couldn't load this product's bills." : `No sales in FY ${selectedFY}`;

  return (
    <div className={cn("space-y-6 max-w-[1440px] mx-auto", isMobile ? "p-4 pb-24" : "p-6 lg:p-10 space-y-7")}>
      <Breadcrumbs items={[{ label: "Products", href: "/billing/product/list" }, { label: product.name }]} />

      {/* Hero */}
      <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}
        className="flex flex-col gap-4">
        <div className="flex items-center gap-4">
          <div className={cn("rounded-2xl bg-gradient-to-br from-chart-3/25 to-chart-3/5 border border-chart-3/20 flex items-center justify-center text-chart-3 font-display font-bold shadow-lg", isMobile ? "w-12 h-12 text-base" : "w-16 h-16 text-xl")}>
            {initials}
          </div>
          <div className="min-w-0">
            <h1 className={cn("font-display font-bold text-foreground tracking-tight", isMobile ? "text-lg" : "text-3xl")}>{product.name}</h1>
            <div className="flex items-center gap-2 mt-1 text-[12px] text-muted-foreground flex-wrap">
              <span className="font-mono">HSN: {product.hsn}</span>
              <span className={cn("px-2 py-0.5 rounded-lg text-[11px] font-bold tabular-nums",
                product.gstRate <= 5 ? "bg-success/10 text-success" : product.gstRate <= 18 ? "bg-chart-4/10 text-chart-4" : "bg-destructive/10 text-destructive"
              )}>GST {product.gstRate}%</span>
            </div>
          </div>
        </div>
        {!isMobile && (
          <div className="flex items-center gap-2.5">
            <button onClick={() => navigate(-1)} className="premium-btn-ghost text-[13px] h-9"><ArrowLeft className="w-4 h-4" /> Back</button>
            {canEdit && <Link to={`/billing/product/edit/${id}`} className="premium-btn-outline text-[13px] h-9 border-primary/30 text-primary"><Pencil className="w-4 h-4" /> Edit</Link>}
            {canDelete && <button onClick={() => setDeleteOpen(true)} className="premium-btn-outline text-[13px] h-9 border-destructive/30 text-destructive"><Trash2 className="w-4 h-4" /> Delete</button>}
          </div>
        )}
      </motion.div>

      {/* Stats */}
      <div className={cn("grid gap-3", isMobile ? "grid-cols-2" : "grid-cols-2 md:grid-cols-3 lg:grid-cols-5")}>
        {[
          // Each tooltip names the year (review S7).
          { label: "Revenue", value: shows(totalRevenue, formatCompactCurrency), full: `${shows(totalRevenue, formatCurrency)} in FY ${selectedFY}`, color: "text-success" },
          { label: "Qty Sold", value: shows(totalQty, (n) => n.toLocaleString("en-IN")), full: `${shows(totalQty, String)} units sold in FY ${selectedFY}`, color: "text-chart-3" },
          { label: "Times Used", value: shows(usageCount, (n) => n.toLocaleString("en-IN")), full: `${shows(usageCount, String)} invoice lines name this product in FY ${selectedFY}`, color: "text-chart-1" },
          { label: "Tax Collected", value: shows(totalTax, formatCompactCurrency), full: `${shows(totalTax, formatCurrency)} in FY ${selectedFY}`, color: "text-chart-4" },
          { label: "Avg Rate", value: shows(avgRate, formatCompactCurrency), full: `${shows(avgRate, (n) => formatCurrency(n) + " per unit")} in FY ${selectedFY}`, color: "text-primary" },
        ].map((s) => (
          <div key={s.label} className="elevated-card rounded-2xl p-4" title={s.full}>
            <p className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider">{s.label}</p>
            <p className={cn("font-display font-bold tabular-nums mt-1", s.color, isMobile ? "text-base" : "text-xl")}>{s.value}</p>
          </div>
        ))}
      </div>

      <div className={cn("grid gap-5", isMobile ? "grid-cols-1" : "grid-cols-1 lg:grid-cols-12")}>
        <div className={cn(isMobile ? "" : "lg:col-span-4", "space-y-5")}>
          <div className="elevated-card rounded-2xl p-5 space-y-3">
            <h2 className="text-xs font-display font-semibold text-muted-foreground uppercase tracking-wider">Product Info</h2>
            {[
              { label: "Name", value: product.name },
              { label: "HSN Code", value: product.hsn },
              { label: "GST Rate", value: `${product.gstRate}%` },
              { label: "Description", value: product.description },
            ].map((f) => (
              <div key={f.label}>
                <p className="text-[10px] text-muted-foreground uppercase tracking-wider">{f.label}</p>
                <p className="text-[13px] text-foreground">{f.value}</p>
              </div>
            ))}
          </div>

          {hsnDrift && hsnUsage && (
            <div className="rounded-2xl p-5 space-y-3 bg-warning/5 border border-warning/20">
              <div>
                <h2 className="text-xs font-display font-semibold text-warning uppercase tracking-wider">HSN drift on invoice lines</h2>
                <p className="text-[11px] text-muted-foreground mt-1">
                  Lines keep the HSN they were saved with. New lines follow the catalog
                  ({hsnUsage.catalog_hsn || "none"}); older ones are fixed by editing their invoices.
                </p>
              </div>
              <div className="space-y-2">
                {hsnUsage.variants.map((v) => (
                  <div key={v.hsn_code || "(blank)"} className="flex items-center gap-3 p-2 rounded-xl bg-background/40">
                    <span className="font-mono text-[12px] text-foreground shrink-0">{v.hsn_code || "(blank)"}</span>
                    {v.matches_catalog ? (
                      <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-success/10 text-success shrink-0">catalog</span>
                    ) : (
                      <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-warning/10 text-warning shrink-0">drift</span>
                    )}
                    <span className="text-[11px] text-muted-foreground ml-auto text-right">
                      {v.lines} line{v.lines === 1 ? "" : "s"}
                      <span className="block text-[10px]">{formatDate(v.first_used)} – {formatDate(v.last_used)}</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {customerUsage.length > 0 && (
            <div className="elevated-card rounded-2xl p-5 space-y-3">
              <h2 className="text-xs font-display font-semibold text-muted-foreground uppercase tracking-wider">Top Buyers</h2>
              {customerUsage.map((c) => (
                <Link key={c.id} to={`/billing/customer/${c.id}`} className="flex items-center gap-3 p-2 rounded-xl hover:bg-secondary/20 group">
                  <div className="w-7 h-7 rounded-lg bg-primary/10 flex items-center justify-center text-primary text-[10px] font-bold shrink-0">
                    {c.name.split(" ").map((w) => w[0]).join("").slice(0, 2)}
                  </div>
                  <div className="flex-1 min-w-0"><p className="text-[12px] font-semibold text-foreground truncate">{c.name}</p><p className="text-[10px] text-muted-foreground">{c.qty} qty</p></div>
                  <p className="text-[11px] font-bold text-success tabular-nums">{formatCurrency(c.revenue)}</p>
                </Link>
              ))}
            </div>
          )}
        </div>

        <div className={cn(isMobile ? "" : "lg:col-span-8", "space-y-5")}>
          <div className="elevated-card rounded-2xl p-5">
            <h2 className="text-xs font-display font-semibold text-muted-foreground uppercase tracking-wider mb-3">Monthly Sales</h2>
            <ResponsiveContainer width="100%" height={180}>
              <BarChart data={monthlyData}>
                <XAxis dataKey="month" axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                <Tooltip contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: "12px", fontSize: "12px" }} />
                <Bar dataKey="qty" fill="hsl(var(--chart-3))" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>

          {/* Recent Invoices */}
          <div className="elevated-card rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-border/30">
              <h2 className="text-xs font-display font-semibold text-muted-foreground uppercase tracking-wider">Recent Invoices ({sales ? recentInvoices.length : "—"})</h2>
            </div>
            {isMobile ? (
              <div className="divide-y divide-border/30">
                {recentInvoices.map((inv) => (
                    <Link key={inv.id} to={`/billing/invoice/${inv.id}`} className="flex items-center gap-3 p-4 hover:bg-secondary/20">
                      <div className="flex-1 min-w-0">
                        <p className="text-[13px] font-semibold text-primary">{inv.invoice_number}</p>
                        <p className="text-[11px] text-muted-foreground">{formatDate(inv.invoice_date || "")} · {inv.customer_name}</p>
                      </div>
                      <p className="text-[13px] font-bold text-success tabular-nums">{formatCurrency(Number(inv.amount) || 0)}</p>
                    </Link>
                ))}
                {recentInvoices.length === 0 && <div className="p-8 text-center text-sm text-muted-foreground">{noBills}</div>}
              </div>
            ) : (
              <table className="table-premium w-full">
                <thead><tr>{["Invoice #", "Date", "Customer", "Qty", "Amount", "Type", ""].map((h) => <th key={h} className="text-[11px]">{h}</th>)}</tr></thead>
                <tbody>
                  {recentInvoices.map((inv) => {
                    const type = (inv.type_of_invoice || "").toUpperCase();
                    return (
                      <tr key={inv.id}>
                        <td><Link to={`/billing/invoice/${inv.id}`} className="text-primary hover:underline font-semibold text-[13px]">{inv.invoice_number}</Link></td>
                        <td className="text-muted-foreground text-[13px]">{formatDate(inv.invoice_date || "")}</td>
                        <td><Link to={`/billing/customer/${inv.customer_id}`} className="text-[13px] text-foreground hover:text-primary">{inv.customer_name}</Link></td>
                        <td className="text-[13px] font-semibold tabular-nums">{Number(inv.qty) || 0}</td>
                        <td className="text-[13px] font-bold text-success tabular-nums">{formatCurrency(Number(inv.amount) || 0)}</td>
                        <td><span className={cn("premium-badge text-[10px]", type === "OUTWARD" ? "bg-success/12 text-success" : "bg-warning/12 text-warning")}>{type}</span></td>
                        <td><Link to={`/billing/invoice/${inv.id}`} className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-secondary/50 text-muted-foreground"><Eye className="w-3.5 h-3.5" /></Link></td>
                      </tr>
                    );
                  })}
                  {recentInvoices.length === 0 && (
                    <tr><td colSpan={7} className="py-8 text-center text-sm text-muted-foreground">{noBills}</td></tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>

      {/* Mobile Bottom Actions */}
      {/* Edit and Delete, neither of them a viewer's: no empty bar for one (D-14). */}
      {isMobile && (canEdit || canDelete) && (
        <div className="fixed bottom-16 left-0 right-0 z-40 bg-card/95 backdrop-blur-md border-t border-border/50 px-4 py-3 safe-area-bottom">
          <div className="flex items-center gap-2">
            {canEdit && <Link to={`/billing/product/edit/${id}`} className="premium-btn-outline flex-1 text-[12px] h-10 border-primary/30 text-primary"><Pencil className="w-3.5 h-3.5" /> Edit</Link>}
            {canDelete && <button onClick={() => setDeleteOpen(true)} className="premium-btn-outline flex-1 text-[12px] h-10 border-destructive/30 text-destructive"><Trash2 className="w-3.5 h-3.5" /> Delete</button>}
          </div>
        </div>
      )}

      <DeleteConfirmDialog open={deleteOpen} onOpenChange={setDeleteOpen} itemName={product.name} itemType="Product"
        onConfirm={async () => {
          if (await deleteWithFeedback(() => api.delete(`products/${id}/`), toast, { label: "Product", name: product.name })) {
            navigate("/billing/product/list");
          }
        }} />
    </div>
  );
}
