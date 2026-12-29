import { useState } from "react";
import DataError from "@/components/DataError";
import { Link, useOutletContext } from "react-router-dom";
import {
  Search, Plus, Download, Eye, Pencil, Trash2,
  Building2, TrendingUp, TrendingDown, MapPin, Phone, Mail,
  LayoutGrid, List, Copy, CheckCircle2, Loader2,
} from "lucide-react";
import { motion } from "framer-motion";
import { formatCurrency, formatCompactCurrency } from "@/utils/mockData";
import { useBusinesses, type Business } from "@/hooks/useDataStore";
import Breadcrumbs from "@/components/Breadcrumbs";
import { cn, pluralize } from "@/utils/utils";
import { toCSV, downloadCSV } from "@/utils/csv";
import { exportFileName } from "@/utils/pdfFileName";
import { fyBounds } from "@/utils/localDate";
import { formatApiError, errorTag } from "@/utils/apiError";
import { useToast } from "@/hooks/use-toast";
import { usePermission } from "@/hooks/usePermission";
import { deleteWithFeedback } from "@/utils/deleteFeedback";
import DeleteConfirmDialog from "@/components/DeleteConfirmDialog";
import { useIsMobile } from "@/hooks/use-mobile";

const stagger = { hidden: {}, visible: { transition: { staggerChildren: 0.04 } } };
const fadeUp = {
  hidden: { opacity: 0, y: 16 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.4, ease: "easeOut" as const } },
};

export default function BusinessList() {
  const { toast } = useToast();
  // Admins only: the API refuses DELETE for editors and viewers.
  // A new firm brings a GSTIN and a bank account to every bill: the admin's (D-16).
  // An editor edits a firm, its admin fields locked (D-16); a viewer edits nothing (D-14).
  const { canDelete, isAdmin, canEdit } = usePermission();
  const isMobile = useIsMobile();
  const { selectedFY } = useOutletContext<{ selectedFY: string }>();
  const { items: businesses, remove: removeBusiness, totalCount: bizTotalCount, uniqueCustomers, hasMore, loadMore, fetchAll, isLoadingMore, error: loadError, refetch: retryLoad } = useBusinesses(selectedFY, true, { uniqueCustomers: true });
  const [search, setSearch] = useState("");
  const [stateFilter, setStateFilter] = useState("all");
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [viewMode, setViewMode] = useState<"table" | "cards">("table");
  const [copiedGST, setCopiedGST] = useState<string | null>(null);

  const effectiveViewMode = isMobile ? "cards" : viewMode;
  const allStates = [...new Set(businesses.map((b) => b.state_name))].sort();

  // The rows the list shows, of the rows given: search and State applied.
  const shown = (rows: Business[]) => rows.filter((b) => {
    const q = search.toLowerCase();
    const matchSearch = !q || b.name.toLowerCase().includes(q) || (b.gst_number && b.gst_number.toLowerCase().includes(q)) || (b.mobile_number && b.mobile_number.includes(q));
    const matchState = stateFilter === "all" || b.state_name === stateFilter;
    return matchSearch && matchState;
  });
  const filtered = shown(businesses);

  const totalRevenue = businesses.reduce((sum, b) => sum + (Number(b.total_revenue) || 0), 0);
  const totalPurchases = businesses.reduce((sum, b) => sum + (Number(b.total_purchases) || 0), 0);
  // Each customer once, as the server counts them (D-27): adding up each firm's own count counted a customer who buys
  // from two firms twice.
  const totalCustomers = uniqueCustomers ?? 0;

  const getBizRevenue = (b: any) => Number(b.total_revenue) || 0;
  const getBizPurchases = (b: any) => Number(b.total_purchases) || 0;
  const getBizInvoiceCount = (b: any) => b.invoice_count || 0;
  const getBizCustomerCount = (b: any) => b.customer_count || 0;

  // Export downloads the firms shown, with the year's figures (D-10): it only said "CSV Exported". Past the first page
  // the list holds, the rest of the same list is fetched first.
  const handleExport = async () => {
    try {
      const rows = hasMore ? shown(await fetchAll()) : filtered;
      const { start, end } = fyBounds(parseInt(selectedFY, 10));
      downloadCSV(toCSV([
        ["Name", "GSTIN", "PAN", "Mobile", "Email", "State", "Address", "Revenue", "Purchases", "Invoices", "Customers"],
        ...rows.map((b) => [
          b.name, b.gst_number || "", b.pan_number || "", b.mobile_number || "", b.email || "", b.state_name || "", b.address || "",
          getBizRevenue(b), getBizPurchases(b), getBizInvoiceCount(b), getBizCustomerCount(b),
        ]),
      ]), exportFileName(null, start, end, "businesses", "csv"));
      toast({ title: "CSV Exported", description: `${pluralize(rows.length, "business", "businesses")} exported.` });
    } catch (err) {
      toast({ title: `Export Failed ${errorTag(err)}`, description: formatApiError(err, "Could not load every business."), variant: "destructive" });
    }
  };

  const copyGST = (gst: string) => {
    navigator.clipboard.writeText(gst);
    setCopiedGST(gst);
    setTimeout(() => setCopiedGST(null), 1500);
  };

  return (
    <div className={cn("space-y-5 max-w-[1440px] mx-auto", isMobile ? "p-4 pb-40" : "p-6 lg:p-10 space-y-6")}>
      <Breadcrumbs items={[{ label: "Businesses" }]} />

      {/* Header */}
      <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}
        className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className={cn("rounded-2xl bg-gradient-to-br from-chart-4/20 to-chart-4/5 border border-chart-4/20 flex items-center justify-center", isMobile ? "w-10 h-10" : "w-12 h-12")}>
              <Building2 className="w-5 h-5 text-chart-4" />
            </div>
            <div>
              <h1 className={cn("font-display font-bold text-foreground tracking-tight", isMobile ? "text-xl" : "text-3xl")}>Businesses</h1>
              <p className="text-xs text-muted-foreground">{bizTotalCount} registered</p>
            </div>
          </div>
          {!isMobile && (
            <div className="flex items-center gap-2.5">
              <button onClick={handleExport}
                className="premium-btn-ghost text-[13px] gap-1.5"><Download className="w-4 h-4" /> Export</button>
              {isAdmin && <Link to="/billing/business/new" className="premium-btn-primary text-[13px]"><Plus className="w-4 h-4" /> Add Business</Link>}
            </div>
          )}
        </div>
      </motion.div>

      {/* Stats — matches the 5-tile pattern from InvoiceList / Reports.
          Added a Net tile (revenue − purchases) since the gross numbers
          alone don't tell you which business is actually profitable. */}
      <div className={cn("grid gap-3", isMobile ? "grid-cols-2" : "grid-cols-2 md:grid-cols-3 lg:grid-cols-5")}>
        {[
          { label: "Businesses", value: businesses.length.toLocaleString("en-IN"), full: `${businesses.length} registered`, icon: Building2, color: "text-chart-4" },
          { label: "Revenue", value: formatCompactCurrency(totalRevenue), full: formatCurrency(totalRevenue), icon: TrendingUp, color: "text-success" },
          { label: "Purchases", value: formatCompactCurrency(totalPurchases), full: formatCurrency(totalPurchases), icon: TrendingDown, color: "text-destructive" },
          { label: "Net", value: formatCompactCurrency(totalRevenue - totalPurchases), full: formatCurrency(totalRevenue - totalPurchases) + " (Revenue − Purchases)", icon: TrendingUp, color: (totalRevenue - totalPurchases) >= 0 ? "text-success" : "text-destructive" },
          { label: "Customers", value: totalCustomers.toLocaleString("en-IN"), full: `${totalCustomers} unique customers`, icon: MapPin, color: "text-chart-3" },
        ].map((stat) => {
          const Icon = stat.icon;
          return (
            <div key={stat.label} className="stat-card rounded-2xl p-4" title={stat.full}>
              <div className="flex items-center justify-between mb-1.5">
                <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{stat.label}</p>
                <Icon className={cn("w-3.5 h-3.5", stat.color)} />
              </div>
              <p className={cn("font-display font-bold tabular-nums", stat.color, isMobile ? "text-lg" : "text-xl")}>{stat.value}</p>
            </div>
          );
        })}
      </div>

      {/* Search */}
      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input type="text" value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder="Search..." className="premium-input pl-10 w-full" />
        </div>
        <select value={stateFilter} onChange={(e) => setStateFilter(e.target.value)} className="premium-select text-[13px]">
          <option value="all">All States</option>
          {allStates.map((s) => s ? <option key={s} value={s}>{s}</option> : null)}
        </select>
        {!isMobile && (
          <div className="flex rounded-xl overflow-hidden border border-border/60 text-[13px]">
            {([{ mode: "table" as const, icon: List }, { mode: "cards" as const, icon: LayoutGrid }]).map(({ mode, icon: Icon }) => (
              <button key={mode} onClick={() => setViewMode(mode)}
                className={cn("px-3 py-1.5 transition-all flex items-center gap-1.5 capitalize font-medium",
                  viewMode === mode ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground hover:bg-secondary/30"
                )}>
                <Icon className="w-3.5 h-3.5" />{mode}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Table View - desktop only */}
      {effectiveViewMode === "table" && !isMobile && (
        <motion.div variants={stagger} initial="hidden" animate="visible" className="elevated-card rounded-2xl overflow-x-auto">
          <table className="table-premium">
            <thead>
              <tr>
                {["#", "Business", "GST Number", "Contact", "Revenue", "Customers", "Invoices", ""].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((b, i) => {
                const revenue = getBizRevenue(b);
                const purchases = getBizPurchases(b);
                const invCount = getBizInvoiceCount(b);
                const custCount = getBizCustomerCount(b);
                return (
                  <motion.tr key={b.id} variants={fadeUp}>
                    <td className="text-muted-foreground text-[13px] w-12">{i + 1}</td>
                    <td className="min-w-[220px]">
                      <Link to={`/billing/business/${b.id}`} className="group">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-chart-4/15 to-chart-4/5 border border-chart-4/15 flex items-center justify-center text-chart-4 font-bold text-[14px] shrink-0">
                            {b.name.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <p className="text-[13px] font-semibold text-foreground group-hover:text-primary transition-colors">{b.name}</p>
                            <p className="text-[11px] text-muted-foreground flex items-center gap-1 mt-0.5"><MapPin className="w-2.5 h-2.5" />{b.state_name}</p>
                          </div>
                        </div>
                      </Link>
                    </td>
                    <td>
                      <button onClick={() => copyGST(b.gst_number)}
                        className="group/gst flex items-center gap-1.5 text-[11px] font-mono text-muted-foreground bg-secondary/30 px-2.5 py-1 rounded-md hover:bg-secondary/50 transition-colors">
                        {b.gst_number}
                        {copiedGST === b.gst_number ? <CheckCircle2 className="w-3 h-3 text-success" /> : <Copy className="w-3 h-3 opacity-0 group-hover/gst:opacity-60 transition-opacity" />}
                      </button>
                    </td>
                    <td>
                      <div className="space-y-0.5">
                        <p className="text-[13px] text-foreground font-medium tabular-nums flex items-center gap-1.5"><Phone className="w-3 h-3 text-muted-foreground" />{b.mobile_number}</p>
                        <p className="text-[11px] text-muted-foreground flex items-center gap-1.5"><Mail className="w-3 h-3" />{(b as any).email}</p>
                      </div>
                    </td>
                    <td>
                      <div>
                        <p className="text-[13px] font-bold text-success tabular-nums">{formatCurrency(revenue)}</p>
                        <p className="text-[10px] text-destructive tabular-nums">-{formatCurrency(purchases)}</p>
                      </div>
                    </td>
                    <td><span className="text-[13px] font-semibold text-foreground">{custCount}</span></td>
                    <td><span className="text-[13px] font-semibold text-foreground tabular-nums">{invCount}</span></td>
                    <td>
                      <div className="flex items-center gap-0.5">
                        <Link to={`/billing/business/${b.id}`} className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-secondary/50 text-muted-foreground hover:text-foreground transition-colors"><Eye className="w-4 h-4" /></Link>
                        {canEdit && <Link to={`/billing/business/edit/${b.id}`} className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-secondary/50 text-muted-foreground hover:text-primary transition-colors"><Pencil className="w-4 h-4" /></Link>}
                        {canDelete && (<button onClick={() => setDeleteTarget({ id: b.id, name: b.name })} className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors"><Trash2 className="w-4 h-4" /></button>)}
                      </div>
                    </td>
                  </motion.tr>
                );
              })}
              {filtered.length === 0 && (
                <tr><td colSpan={8} className="text-center py-16">
                  <Building2 className="w-10 h-10 opacity-30 mx-auto mb-2" />
                  {loadError ? <DataError message={loadError} onRetry={retryLoad} /> : <p className="text-sm font-medium text-foreground/70">No businesses found</p>}
                  {(search || stateFilter !== "all") ? (
                    <button onClick={() => { setSearch(""); setStateFilter("all"); }} className="text-[12px] text-primary hover:underline font-medium mt-2 inline-block">Clear filters</button>
                  ) : isAdmin && (
                    <Link to="/billing/business/new" className="inline-flex items-center gap-1.5 text-[12px] text-primary hover:underline font-medium mt-2">
                      <Plus className="w-3 h-3" /> Add your first business
                    </Link>
                  )}
                </td></tr>
              )}
            </tbody>
          </table>
        </motion.div>
      )}

      {/* Cards View */}
      {effectiveViewMode === "cards" && (
        <motion.div variants={stagger} initial="hidden" animate="visible" className={cn("grid gap-3", isMobile ? "grid-cols-1" : "grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4")}>
          {filtered.map((b) => {
            const revenue = getBizRevenue(b);
            const invCount = getBizInvoiceCount(b);
            const custCount = getBizCustomerCount(b);
            return (
              <motion.div key={b.id} variants={fadeUp}>
                <Link to={`/billing/business/${b.id}`}
                  className="block elevated-card rounded-2xl p-4 hover:border-chart-4/30 transition-all group">
                  <div className="flex items-start gap-3 mb-3">
                    <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-chart-4/20 to-chart-4/5 border border-chart-4/15 flex items-center justify-center text-chart-4 font-bold text-sm shrink-0">
                      {b.name.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase()}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-[13px] font-semibold text-foreground group-hover:text-chart-4 transition-colors truncate">{b.name}</p>
                      <p className="text-[11px] text-muted-foreground font-mono">{b.gst_number}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 text-[11px] text-muted-foreground mb-3">
                    <span className="flex items-center gap-1"><Phone className="w-3 h-3" />{b.mobile_number}</span>
                    <span className="flex items-center gap-1"><MapPin className="w-3 h-3" />{b.state_name}</span>
                  </div>
                  <div className="flex items-center justify-between pt-3 border-t border-border/30 text-[12px]">
                    <div><p className="text-[10px] text-muted-foreground uppercase">Revenue</p><p className="font-bold text-success">{formatCurrency(revenue)}</p></div>
                    <div className="text-center"><p className="text-[10px] text-muted-foreground uppercase">Invoices</p><p className="font-bold text-foreground">{invCount}</p></div>
                    <div className="text-right"><p className="text-[10px] text-muted-foreground uppercase">Customers</p><p className="font-bold text-foreground">{custCount}</p></div>
                  </div>
                </Link>
              </motion.div>
            );
          })}
          {filtered.length === 0 && (
            <div className="col-span-full flex flex-col items-center gap-2 py-16 text-muted-foreground">
              <Building2 className="w-10 h-10 opacity-30" />
              {loadError ? <DataError message={loadError} onRetry={retryLoad} /> : <p className="text-sm font-medium text-foreground/70">No businesses found</p>}
              {(search || stateFilter !== "all") ? (
                <button onClick={() => { setSearch(""); setStateFilter("all"); }} className="text-[12px] text-primary hover:underline font-medium">Clear filters</button>
              ) : isAdmin && (
                <Link to="/billing/business/new" className="inline-flex items-center gap-1.5 text-[12px] text-primary hover:underline font-medium">
                  <Plus className="w-3 h-3" /> Add your first business
                </Link>
              )}
            </div>
          )}
        </motion.div>
      )}

      {/* Mobile FAB */}
      {isMobile && isAdmin && (
        <Link to="/billing/business/new" className="mobile-fab"><Plus className="w-5 h-5" /></Link>
      )}

      {/* Load More */}
      {hasMore && (
        <div className="flex justify-center">
          <button onClick={loadMore} disabled={isLoadingMore}
            className="px-8 py-3 rounded-xl border border-border/50 text-[13px] font-semibold text-muted-foreground hover:text-foreground hover:bg-secondary/30 transition-all flex items-center gap-2">
            {isLoadingMore ? <><Loader2 className="w-4 h-4 animate-spin" /> Loading...</> : <>Load More ({businesses.length} of {bizTotalCount})</>}
          </button>
        </div>
      )}

      <DeleteConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        itemName={deleteTarget?.name || ""}
        itemType="Business"
        onConfirm={() => { const t = deleteTarget!; setDeleteTarget(null); void deleteWithFeedback(() => removeBusiness(t.id), toast, { label: "Business", name: t.name }); }}
      />
    </div>
  );
}
