import { useState } from "react";
import DataError from "@/components/DataError";
import { Link, useNavigate, useOutletContext } from "react-router-dom";
import {
  Search, Plus, Download, Upload, Eye, Pencil, Trash2,
  Building2, Users, TrendingUp, Phone, MapPin,
  GitMerge, CheckCircle2, ArrowRight, SlidersHorizontal, Loader2, ArrowUpDown,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { formatCurrency, formatCompactCurrency } from "@/utils/mockData";
import { useCustomers, useBusinesses, type Customer } from "@/hooks/useDataStore";
import Breadcrumbs from "@/components/Breadcrumbs";
import { cn, pluralize } from "@/utils/utils";
import { toCSV, downloadCSV } from "@/utils/csv";
import { exportFileName } from "@/utils/pdfFileName";
import { fyBounds } from "@/utils/localDate";
import { useToast } from "@/hooks/use-toast";
import { usePermission } from "@/hooks/usePermission";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { deleteWithFeedback } from "@/utils/deleteFeedback";
import DeleteConfirmDialog from "@/components/DeleteConfirmDialog";
import { useIsMobile } from "@/hooks/use-mobile";
import MobileFilterSheet from "@/components/mobile/MobileFilterSheet";
import { stagger, fadeUp } from "@/utils/animations";
import { formatApiError, errorTag } from "@/utils/apiError";
import MergeReview from "@/components/MergeReview";
import { mergeAsks } from "@/utils/mergeParties";

export default function CustomerList() {
  const { toast } = useToast();
  // Admins only: the API refuses DELETE for editors and viewers, and a merge for anyone else too (D-26). A viewer's
  // writes are refused: no Add, Import or Edit for one (D-14).
  const { canDelete, isAdmin, canCreate, canEdit, canImport } = usePermission();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const { selectedFY } = useOutletContext<{ selectedFY: string }>();
  const { items: customers, remove: removeCustomer, totalCount, hasMore, loadMore, fetchAll, isLoadingMore, error: loadError, refetch: retryLoad } = useCustomers(selectedFY);
  const { items: businesses } = useBusinesses(selectedFY);
  const [search, setSearch] = useState("");
  const [bizFilter, setBizFilter] = useState("all");
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [viewMode, setViewMode] = useState<"table" | "cards">("table");
  const [showMergeModal, setShowMergeModal] = useState(false);
  const [mergeSearch, setMergeSearch] = useState("");
  const [mergeSource, setMergeSource] = useState<string | null>(null);
  const [mergeTarget, setMergeTarget] = useState<string | null>(null);
  // The server found the two differ, which the list didn't know (D-04).
  const [mergeAsked, setMergeAsked] = useState(false);
  useEscapeKey(showMergeModal, () => setShowMergeModal(false));
  const [filterOpen, setFilterOpen] = useState(false);
  const [sortBy, setSortBy] = useState<"name" | "revenue" | "invoices">("name");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [currentPage, setCurrentPage] = useState(1);
  const ITEMS_PER_PAGE = 25;

  // Get customer revenue from backend-provided metrics
  const getCustomerRevenue = (c: any) => Number(c.total_revenue) || 0;
  const getCustomerInvoiceCount = (c: any) => c.invoice_count || 0;

  // The rows the list shows, of the rows given: search and filters applied, in the order picked.
  const shown = (rows: Customer[]) => rows.filter((c) => {
    const q = search.toLowerCase();
    const cAny = c as any;
    const matchSearch = !q || c.name.toLowerCase().includes(q) || (c.gst_number && c.gst_number.toLowerCase().includes(q)) || (c.mobile_number && c.mobile_number.includes(q)) || (cAny.email && cAny.email.toLowerCase().includes(q));
    const matchBiz = bizFilter === "all" || (c.businesses && Array.isArray(c.businesses) ? c.businesses.some((bid: any) => String(bid) === String(bizFilter)) : false);
    return matchSearch && matchBiz;
  }).sort((a, b) => {
    const dir = sortDir === "asc" ? 1 : -1;
    if (sortBy === "name") return dir * a.name.localeCompare(b.name);
    if (sortBy === "revenue") return dir * (getCustomerRevenue(a) - getCustomerRevenue(b));
    if (sortBy === "invoices") return dir * (getCustomerInvoiceCount(a) - getCustomerInvoiceCount(b));
    return 0;
  });
  const filtered = shown(customers);

  // Export downloads the customers shown, with their firms and the year's figures (D-10): it only said "CSV
  // Exported". Past the first 1,000 the list holds, the rest of the same list is fetched first.
  const handleExport = async () => {
    try {
      const rows = hasMore ? shown(await fetchAll()) : filtered;
      const firmName = (bid: string | number) => businesses.find((b) => String(b.id) === String(bid))?.name;
      const { start, end } = fyBounds(parseInt(selectedFY, 10));
      downloadCSV(toCSV([
        // Each customer's figures across every firm, whatever firm the file is named for (review of D-10, M1).
        ["Name", "Mobile", "GSTIN", "PAN", "Email", "State", "Address", "Firms", `Sales FY${selectedFY}, all firms (₹)`,
          "Bills (sales + purchases), all firms"],
        ...rows.map((c) => [
          c.name, c.mobile_number || "", c.gst_number || "", c.pan_number || "", c.email || "", c.state_name || "", c.address || "",
          (c.businesses || []).map(firmName).filter(Boolean).join("; "), getCustomerRevenue(c), getCustomerInvoiceCount(c),
        ]),
      ]), exportFileName(bizFilter === "all" ? null : firmName(bizFilter), start, end, "customers", "csv"));
      toast({ title: "CSV Exported", description: `${pluralize(rows.length, "customer")} exported.` });
    } catch (err) {
      toast({ title: `Export Failed ${errorTag(err)}`, description: formatApiError(err, "Could not load every customer."), variant: "destructive" });
    }
  };

  const totalFilteredPages = Math.max(1, Math.ceil(filtered.length / ITEMS_PER_PAGE));
  const paginatedCustomers = filtered.slice((currentPage - 1) * ITEMS_PER_PAGE, currentPage * ITEMS_PER_PAGE);

  // Reset page when filters change
  const resetPage = () => setCurrentPage(1);

  // Stats
  const totalCustomers = totalCount;
  const totalRevenue = customers.reduce((sum, c) => sum + (Number(c.total_revenue) || 0), 0);
  const statesCount = new Set(customers.map((c) => c.state_name)).size;

  // ─── MOBILE VIEW ───
  if (isMobile) {
    return (
      <div className="p-4 pb-40 space-y-4">
        <div>
          <h1 className="text-2xl font-display font-bold text-foreground tracking-tight">Customers</h1>
          <p className="text-xs text-muted-foreground mt-0.5">{totalCustomers}</p>
        </div>

        {/* Stats scroll */}
        <div className="flex gap-3 overflow-x-auto pb-1 -mx-4 px-4 snap-x scrollbar-hide">
          {[
            { label: "Total", value: totalCustomers.toString(), color: "text-chart-1" },
            { label: "Revenue", value: formatCompactCurrency(totalRevenue), color: "text-success" },
            { label: "States", value: statesCount.toString(), color: "text-chart-3" },
          ].map((s) => (
            <div key={s.label} className="min-w-[110px] snap-center stat-card rounded-xl p-3 shrink-0">
              <p className="text-[9px] font-medium uppercase tracking-wider text-muted-foreground">{s.label}</p>
              <p className={cn("text-lg font-display font-bold mt-1", s.color)}>{s.value}</p>
            </div>
          ))}
        </div>

        {/* Search + Filter */}
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input type="text" value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Search..." className="premium-input pl-10 h-11" />
          </div>
          <button onClick={() => setFilterOpen(true)}
            className={cn("w-11 h-11 rounded-xl border flex items-center justify-center transition-all",
              bizFilter !== "all" ? "border-primary/40 bg-primary/10 text-primary" : "border-border bg-input/50 text-muted-foreground"
            )}>
            <SlidersHorizontal className="w-4 h-4" />
          </button>
        </div>

        {/* Customer Cards */}
        <div className="space-y-2.5">
          {paginatedCustomers.map((c) => {
            const revenue = getCustomerRevenue(c);
            const invCount = getCustomerInvoiceCount(c);
            return (
              <Link key={c.id} to={`/billing/customer/${c.id}`}
                className="block elevated-card rounded-xl p-4 hover:border-primary/30 transition-all">
                <div className="flex items-start gap-3 mb-3">
                  <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-primary/20 to-primary/5 border border-primary/15 flex items-center justify-center text-primary font-bold text-[11px] shrink-0">
                    {c.name.split(" ").map((w) => w[0]).join("").slice(0, 2)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-[13px] font-semibold text-foreground truncate">{c.name}</p>
                    <div className="flex items-center gap-1 mt-1">
                      {((c as any).tags || []).map((t: string) => (
                        <span key={t} className={cn(
                          "px-1.5 py-0.5 rounded text-[8px] font-bold uppercase tracking-wider",
                          t === "VIP" ? "bg-chart-4/12 text-chart-4" :
                          t === "Wholesale" ? "bg-chart-3/12 text-chart-3" :
                          t === "Retail" ? "bg-success/12 text-success" :
                          "bg-primary/10 text-primary"
                        )}>{t}</span>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="space-y-1.5 text-[11px] text-muted-foreground mb-3">
                  <p className="flex items-center gap-1.5"><Phone className="w-3 h-3" />{c.mobile_number}</p>
                  <p className="flex items-center gap-1.5"><MapPin className="w-3 h-3" />{c.state_name}</p>
                </div>
                <div className="flex items-center justify-between pt-2.5 border-t border-border/30">
                  <div>
                    <p className="text-[9px] text-muted-foreground uppercase">Revenue</p>
                    <p className="text-[13px] font-bold text-foreground tabular-nums">{formatCurrency(revenue)}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-[9px] text-muted-foreground uppercase">Invoices</p>
                    <p className="text-[13px] font-bold text-foreground">{invCount}</p>
                  </div>
                </div>
              </Link>
            );
          })}
          {filtered.length === 0 && (
            <div className="flex flex-col items-center gap-2 py-16 text-muted-foreground">
              <Users className="w-10 h-10 opacity-30" />
              {loadError ? <DataError message={loadError} onRetry={retryLoad} /> : <p className="text-sm font-medium text-foreground/70">No customers found</p>}
              {(search || bizFilter !== "all") ? (
                <button onClick={() => { setSearch(""); setBizFilter("all"); resetPage(); }} className="text-[12px] text-primary hover:underline font-medium">Clear filters</button>
              ) : canCreate && (
                <Link to="/billing/customer/new" className="inline-flex items-center gap-1.5 text-[12px] text-primary hover:underline font-medium">
                  <Plus className="w-3 h-3" /> Add your first customer
                </Link>
              )}
            </div>
          )}
        </div>

        {/* Mobile Pagination */}
        {totalFilteredPages > 1 && (
          <div className="flex items-center justify-center gap-2 py-2">
            <button onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1}
              className="px-3 py-1.5 rounded-lg text-[12px] font-medium border border-border/50 text-muted-foreground hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed transition-all">
              Prev
            </button>
            <span className="text-[12px] text-muted-foreground">
              {currentPage} / {totalFilteredPages}
            </span>
            <button onClick={() => setCurrentPage(p => Math.min(totalFilteredPages, p + 1))} disabled={currentPage === totalFilteredPages}
              className="px-3 py-1.5 rounded-lg text-[12px] font-medium border border-border/50 text-muted-foreground hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed transition-all">
              Next
            </button>
          </div>
        )}

        {/* FAB */}
        {canCreate && (
          <Link to="/billing/customer/new" className="mobile-fab">
            <Plus className="w-6 h-6" />
          </Link>
        )}

        <MobileFilterSheet
          open={filterOpen}
          onOpenChange={setFilterOpen}
          onClear={() => setBizFilter("all")}
          filters={[
            {
              label: "Business", value: bizFilter,
              options: [{ label: "All Businesses", value: "all" }, ...businesses.map((b) => ({ label: b.name, value: b.id }))],
              onChange: setBizFilter,
            },
          ]}
        />

        <DeleteConfirmDialog
          open={!!deleteTarget}
          onOpenChange={(open) => !open && setDeleteTarget(null)}
          itemName={deleteTarget?.name || ""}
          itemType="Customer"
          onConfirm={() => { const t = deleteTarget!; setDeleteTarget(null); void deleteWithFeedback(() => removeCustomer(t.id), toast, { label: "Customer", name: t.name }); }}
        />
      </div>
    );
  }

  // ─── DESKTOP VIEW (unchanged) ───
  return (
    <div className="p-6 lg:p-10 space-y-6 max-w-[1440px] mx-auto">
      <Breadcrumbs items={[{ label: "Customers" }]} />

      {/* Header */}
      <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}
        className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-primary/20 to-primary/5 border border-primary/20 flex items-center justify-center">
            <Users className="w-5 h-5 text-primary" />
          </div>
          <div>
            <h1 className="text-3xl font-display font-bold text-foreground tracking-tight">Customers</h1>
            <p className="text-sm text-muted-foreground mt-0.5">{totalCustomers} registered</p>
          </div>
        </div>
        <div className="flex items-center gap-2.5">
          {isAdmin && <button onClick={() => { setShowMergeModal(true); setMergeSource(null); setMergeTarget(null); setMergeSearch(""); }}
            className="premium-btn-outline text-[13px] gap-1.5 border-chart-4/30 text-chart-4"><GitMerge className="w-4 h-4" /> Merge</button>}
          {canImport && <Link to="/billing/customer/import" className="premium-btn-ghost text-[13px] gap-1.5"><Upload className="w-4 h-4" /> Import</Link>}
          <button onClick={handleExport} className="premium-btn-ghost text-[13px] gap-1.5"><Download className="w-4 h-4" /> Export</button>
          {canCreate && <Link to="/billing/customer/new" className="premium-btn-primary text-[13px]"><Plus className="w-4 h-4" /> Add Customer</Link>}
        </div>
      </motion.div>

      {/* Stats Row — four tiles since the VIP one went (always 0: the server sends no tags, D-27), compact
          currency as InvoiceList / ProductList. Added "Avg Revenue/Customer" tile since the bare
          customer count + total don't tell you whether you're high-volume-
          low-ticket or vice versa. Title attr holds the full ₹ value for
          screen readers / hover. */}
      <motion.div variants={stagger} initial="hidden" animate="visible" className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          { label: "Total Customers", value: totalCustomers.toLocaleString("en-IN"), full: `${totalCustomers} customers`, icon: Users, color: "text-chart-1" },
          { label: "Total Revenue", value: formatCompactCurrency(totalRevenue), full: formatCurrency(totalRevenue), icon: TrendingUp, color: "text-success" },
          { label: "Avg Revenue", value: formatCompactCurrency(totalCustomers > 0 ? totalRevenue / totalCustomers : 0), full: formatCurrency(totalCustomers > 0 ? totalRevenue / totalCustomers : 0) + " per customer", icon: TrendingUp, color: "text-chart-2" },
          { label: "States Covered", value: statesCount.toLocaleString("en-IN"), full: `${statesCount} unique states`, icon: MapPin, color: "text-chart-3" },
        ].map((stat) => {
          const Icon = stat.icon;
          return (
            <motion.div key={stat.label} variants={fadeUp} className="stat-card rounded-2xl p-4" title={stat.full}>
              <div className="flex items-center justify-between mb-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{stat.label}</p>
                <Icon className={cn("w-3.5 h-3.5", stat.color)} />
              </div>
              <p className={cn("text-lg lg:text-xl font-display font-bold tabular-nums", stat.color)}>{stat.value}</p>
            </motion.div>
          );
        })}
      </motion.div>

      {/* Search & Filters */}
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.2 }}
        className="flex flex-col lg:flex-row items-start lg:items-center gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input type="text" value={search} onChange={(e) => { setSearch(e.target.value); resetPage(); }}
            placeholder="Search name, GST, phone, email..." className="premium-input pl-11" />
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          <div className="relative">
            <Building2 className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
            <select value={bizFilter} onChange={(e) => { setBizFilter(e.target.value); resetPage(); }} className="premium-select pl-9 pr-8 text-[13px]">
              <option value="all">All Businesses</option>
              {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
          {/* Tag filter removed — the previous version hardcoded ["VIP",
              "Wholesale", "Retail"] while customer.tags actually comes from
              c.tags, which has been removed from the DRF response. The
              filter could never match anything. If/when tags come back to
              the API, derive the option list from `customers.flatMap(c => c.tags || [])`
              instead of hardcoding. */}
          {/* View toggle */}
          <div className="flex rounded-xl overflow-hidden border border-border/60 text-[13px] ml-auto lg:ml-0">
            {(["table", "cards"] as const).map((m) => (
              <button key={m} onClick={() => setViewMode(m)}
                className={cn("px-3.5 py-1.5 transition-all capitalize font-medium",
                  viewMode === m ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground hover:bg-secondary/30"
                )}>{m}</button>
            ))}
          </div>
        </div>
      </motion.div>

      {/* Results count */}
      {(search || bizFilter !== "all" || totalFilteredPages > 1) && (
        <p className="text-xs text-muted-foreground">
          {filtered.length > 0 ? (
            <>Showing <span className="font-semibold text-foreground">{(currentPage - 1) * ITEMS_PER_PAGE + 1}–{Math.min(currentPage * ITEMS_PER_PAGE, filtered.length)}</span> of {filtered.length}{filtered.length < totalCustomers ? ` (${totalCustomers} total)` : ""}</>
          ) : (
            <>No results found{totalCustomers > 0 ? ` (${totalCustomers} total)` : ""}</>
          )}
          {search && <> matching "<span className="text-primary">{search}</span>"</>}
        </p>
      )}

      {/* Table View */}
      {viewMode === "table" && (
        <motion.div variants={stagger} initial="hidden" animate="visible" className="elevated-card rounded-2xl overflow-x-auto">
          <table className="table-premium">
            <thead>
              <tr>
                <th>#</th>
                <th><button onClick={() => { setSortBy("name"); setSortDir(d => sortBy === "name" ? (d === "asc" ? "desc" : "asc") : "asc"); }} className="flex items-center gap-1 hover:text-foreground uppercase tracking-wider">Customer {sortBy === "name" && <ArrowUpDown className="w-3 h-3 text-primary" />}</button></th>
                <th>GST Number</th>
                <th>PAN</th>
                <th>Contact</th>
                <th><button onClick={() => { setSortBy("revenue"); setSortDir(d => sortBy === "revenue" ? (d === "asc" ? "desc" : "asc") : "desc"); }} className="flex items-center gap-1 hover:text-foreground uppercase tracking-wider">Revenue {sortBy === "revenue" && <ArrowUpDown className="w-3 h-3 text-primary" />}</button></th>
                <th>Business</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {paginatedCustomers.map((c, i) => {
                const revenue = getCustomerRevenue(c);
                const invCount = getCustomerInvoiceCount(c);
                return (
                  <motion.tr key={c.id} variants={fadeUp}>
                    <td className="text-muted-foreground text-[13px] w-12">{(currentPage - 1) * ITEMS_PER_PAGE + i + 1}</td>
                    <td className="min-w-[200px]">
                      <Link to={`/billing/customer/${c.id}`} className="group">
                        <div className="flex items-center gap-3">
                          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-primary/15 to-primary/5 border border-primary/15 flex items-center justify-center text-primary font-bold text-[13px] shrink-0">
                            {c.name.split(" ").map((w) => w[0]).join("").slice(0, 2)}
                          </div>
                          <div>
                            <p className="text-[13px] font-semibold text-foreground group-hover:text-primary transition-colors">{c.name}</p>
                            <div className="flex items-center gap-1 mt-0.5">
                              {((c as any).tags || []).map((t: string) => (
                                <span key={t} className={cn(
                                  "inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider",
                                  t === "VIP" ? "bg-chart-4/12 text-chart-4" :
                                  t === "Wholesale" ? "bg-chart-3/12 text-chart-3" :
                                  t === "Retail" ? "bg-success/12 text-success" :
                                  "bg-primary/10 text-primary"
                                )}>{t}</span>
                              ))}
                            </div>
                          </div>
                        </div>
                      </Link>
                    </td>
                    <td><code className="text-[11px] text-muted-foreground bg-secondary/30 px-2 py-0.5 rounded-md">{c.gst_number}</code></td>
                    <td><code className="text-[11px] text-muted-foreground bg-secondary/30 px-2 py-0.5 rounded-md">{c.pan_number}</code></td>
                    <td>
                      <div className="space-y-0.5">
                        <p className="text-[13px] text-foreground font-medium tabular-nums">{c.mobile_number}</p>
                        <p className="text-[11px] text-muted-foreground flex items-center gap-1"><MapPin className="w-2.5 h-2.5" />{c.state_name}</p>
                      </div>
                    </td>
                    <td>
                      <div>
                        {revenue > 0 ? (
                          <>
                            <p className="text-[13px] font-bold text-foreground tabular-nums">{formatCurrency(revenue)}</p>
                            <p className="text-[10px] text-muted-foreground">{invCount} invoices</p>
                          </>
                        ) : (
                          <>
                            <p className="text-[13px] text-muted-foreground/60">—</p>
                            <p className="text-[10px] text-muted-foreground/50 italic">No invoices yet</p>
                          </>
                        )}
                      </div>
                    </td>
                    <td>
                      <div className="flex gap-1 flex-wrap">
                        {(c.businesses || []).map((bid: string | number) => {
                          const biz = businesses.find((b) => String(b.id) === String(bid));
                          return biz ? (
                            <Link key={bid} to={`/billing/business/${bid}`}
                              className="premium-badge bg-secondary/50 text-muted-foreground text-[10px] gap-1 hover:bg-secondary/80 hover:text-foreground transition-colors">
                              <Building2 className="w-2.5 h-2.5" />{biz.name.split(" ")[0]}
                            </Link>
                          ) : null;
                        })}
                      </div>
                    </td>
                    <td>
                      <div className="flex items-center gap-0.5">
                        <Link to={`/billing/customer/${c.id}`} className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-secondary/50 text-muted-foreground hover:text-foreground transition-colors" title="View"><Eye className="w-4 h-4" /></Link>
                        {canEdit && <Link to={`/billing/customer/edit/${c.id}`} className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-secondary/50 text-muted-foreground hover:text-primary transition-colors" title="Edit"><Pencil className="w-4 h-4" /></Link>}
                        {canDelete && (<button onClick={() => setDeleteTarget({ id: c.id, name: c.name })} className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors" title="Delete"><Trash2 className="w-4 h-4" /></button>)}
                      </div>
                    </td>
                  </motion.tr>
                );
              })}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={8} className="text-center py-16">
                    <div className="flex flex-col items-center gap-2 text-muted-foreground">
                      <Users className="w-10 h-10 opacity-30" />
                      {loadError ? <DataError message={loadError} onRetry={retryLoad} /> : <p className="text-sm font-medium text-foreground/70">No customers found</p>}
                      {(search || bizFilter !== "all") ? (
                        <button onClick={() => { setSearch(""); setBizFilter("all"); resetPage(); }} className="text-[12px] text-primary hover:underline font-medium">Clear filters</button>
                      ) : canCreate && (
                        <Link to="/billing/customer/new" className="inline-flex items-center gap-1.5 text-[12px] text-primary hover:underline font-medium">
                          <Plus className="w-3 h-3" /> Add your first customer
                        </Link>
                      )}
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </motion.div>
      )}

      {/* Cards View */}
      {viewMode === "cards" && (
        <motion.div variants={stagger} initial="hidden" animate="visible" className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {paginatedCustomers.map((c) => {
            const revenue = getCustomerRevenue(c);
            const invCount = getCustomerInvoiceCount(c);
            return (
              <motion.div key={c.id} variants={fadeUp}>
                <Link to={`/billing/customer/${c.id}`}
                  className="block elevated-card rounded-2xl p-5 hover:border-primary/30 transition-all duration-300 group">
                  <div className="flex items-start gap-3.5 mb-4">
                    <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-primary/20 to-primary/5 border border-primary/15 flex items-center justify-center text-primary font-bold text-sm shrink-0">
                      {c.name.split(" ").map((w) => w[0]).join("").slice(0, 2)}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-[14px] font-semibold text-foreground group-hover:text-primary transition-colors truncate">{c.name}</p>
                      <div className="flex items-center gap-1.5 mt-1">
                        {((c as any).tags || []).map((t: string) => (
                          <span key={t} className={cn(
                            "inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider",
                            t === "VIP" ? "bg-chart-4/12 text-chart-4" :
                            t === "Wholesale" ? "bg-chart-3/12 text-chart-3" :
                            t === "Retail" ? "bg-success/12 text-success" :
                            "bg-primary/10 text-primary"
                          )}>{t}</span>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div className="space-y-2 text-[12px] mb-4">
                    <div className="flex items-center gap-2 text-muted-foreground"><Phone className="w-3 h-3" /><span>{c.mobile_number}</span></div>
                    <div className="flex items-center gap-2 text-muted-foreground"><MapPin className="w-3 h-3" /><span>{c.state_name}</span></div>
                  </div>
                  <div className="flex items-center justify-between pt-3 border-t border-border/30">
                    <div>
                      <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Revenue</p>
                      {revenue > 0 ? (
                        <p className="text-[14px] font-bold text-foreground tabular-nums">{formatCurrency(revenue)}</p>
                      ) : (
                        <p className="text-[13px] text-muted-foreground/50 italic">—</p>
                      )}
                    </div>
                    <div className="text-right">
                      <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Invoices</p>
                      <p className="text-[14px] font-bold text-foreground">{invCount || "—"}</p>
                    </div>
                    <div className="flex gap-1">
                      {(c.businesses || []).map((bid: string | number) => {
                        const biz = businesses.find((b) => String(b.id) === String(bid));
                        return biz ? (
                          <span key={bid} className="w-6 h-6 rounded-md bg-secondary/50 flex items-center justify-center text-[9px] font-bold text-muted-foreground" title={biz.name}>
                            {biz.name[0]}
                          </span>
                        ) : null;
                      })}
                    </div>
                  </div>
                </Link>
              </motion.div>
            );
          })}
          {filtered.length === 0 && (
            <div className="col-span-full flex flex-col items-center gap-2 py-16 text-muted-foreground">
              <Users className="w-10 h-10 opacity-30" />
              {loadError ? <DataError message={loadError} onRetry={retryLoad} /> : <p className="text-sm font-medium text-foreground/70">No customers found</p>}
              {(search || bizFilter !== "all") ? (
                <button onClick={() => { setSearch(""); setBizFilter("all"); resetPage(); }} className="text-[12px] text-primary hover:underline font-medium">Clear filters</button>
              ) : canCreate && (
                <Link to="/billing/customer/new" className="inline-flex items-center gap-1.5 text-[12px] text-primary hover:underline font-medium">
                  <Plus className="w-3 h-3" /> Add your first customer
                </Link>
              )}
            </div>
          )}
        </motion.div>
      )}

      {/* Pagination */}
      {totalFilteredPages > 1 && (
        <div className="flex items-center justify-center gap-2">
          <button onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1}
            className="px-3 py-1.5 rounded-lg text-[12px] font-medium border border-border/50 text-muted-foreground hover:text-foreground hover:bg-secondary/30 disabled:opacity-40 disabled:cursor-not-allowed transition-all">
            Previous
          </button>
          {Array.from({ length: totalFilteredPages }, (_, i) => i + 1)
            .filter(page => page === 1 || page === totalFilteredPages || Math.abs(page - currentPage) <= 2)
            .map((page, idx, arr) => {
              const showEllipsis = idx > 0 && page - arr[idx - 1] > 1;
              return (
                <span key={page} className="flex items-center gap-1">
                  {showEllipsis && <span className="text-muted-foreground text-[12px] px-1">…</span>}
                  <button onClick={() => setCurrentPage(page)}
                    className={cn("w-8 h-8 rounded-lg text-[12px] font-semibold transition-all",
                      page === currentPage ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground hover:bg-secondary/30"
                    )}>{page}</button>
                </span>
              );
            })}
          <button onClick={() => setCurrentPage(p => Math.min(totalFilteredPages, p + 1))} disabled={currentPage === totalFilteredPages}
            className="px-3 py-1.5 rounded-lg text-[12px] font-medium border border-border/50 text-muted-foreground hover:text-foreground hover:bg-secondary/30 disabled:opacity-40 disabled:cursor-not-allowed transition-all">
            Next
          </button>
        </div>
      )}

      {/* Load More */}
      {hasMore && (
        <div className="flex justify-center">
          <button onClick={loadMore} disabled={isLoadingMore}
            className="px-8 py-3 rounded-xl border border-border/50 text-[13px] font-semibold text-muted-foreground hover:text-foreground hover:bg-secondary/30 transition-all flex items-center gap-2">
            {isLoadingMore ? <><Loader2 className="w-4 h-4 animate-spin" /> Loading...</> : <>Load More ({customers.length} of {totalCount})</>}
          </button>
        </div>
      )}

      <DeleteConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        itemName={deleteTarget?.name || ""}
        itemType="Customer"
        onConfirm={() => { const t = deleteTarget!; setDeleteTarget(null); void deleteWithFeedback(() => removeCustomer(t.id), toast, { label: "Customer", name: t.name }); }}
      />

      {/* ── Merge Customers Modal ── */}
      <AnimatePresence>
        {showMergeModal && (() => {
          const mergeFiltered = customers.filter((c) => {
            const q = mergeSearch.toLowerCase();
            return !q || c.name.toLowerCase().includes(q) || (c.gst_number && c.gst_number.toLowerCase().includes(q)) || (c.mobile_number && c.mobile_number.includes(q));
          });
          const sourceCustomer = mergeSource ? customers.find((c) => c.id === mergeSource) : null;
          const targetCustomer = mergeTarget ? customers.find((c) => c.id === mergeTarget) : null;

          const handleMergeSelect = (id: string) => {
            setMergeAsked(false);
            if (!mergeSource) { setMergeSource(id); }
            else if (mergeSource === id) { setMergeSource(null); }
            else if (!mergeTarget) { setMergeTarget(id); }
            else if (mergeTarget === id) { setMergeTarget(null); }
            else { setMergeTarget(id); }
          };

          // Two that differ in GSTIN or State are merged only when asked to anyway (D-04).
          const asking = !!sourceCustomer && !!targetCustomer && (mergeAsks(sourceCustomer, targetCustomer) || mergeAsked);
          const handleMerge = async () => {
            if (!sourceCustomer || !targetCustomer) return;
            try {
              const { default: api } = await import("@/utils/api");
              const res = await api.post("customers/merge/", {
                source_id: mergeSource,
                target_id: mergeTarget,
                ...(asking ? { confirm: true } : {}),
              });
              toast({
                title: "Customers Merged",
                description: res.data?.message || `${sourceCustomer.name} merged into ${targetCustomer.name}. All invoices transferred.`,
              });
              setShowMergeModal(false);
              navigate(`/billing/customer/${mergeTarget}`);
            } catch (err: any) {
              if (err?.response?.data?.needs_confirm) {
                setMergeAsked(true);
                toast({ title: "Check before merging", description: err.response.data.error });
                return;
              }
              toast({
                title: `Merge Failed ${errorTag(err)}`,
                description: formatApiError(err, "Could not merge customers."),
                variant: "destructive",
                duration: 12000,
              });
            }
          };

          return (
            <motion.div role="dialog" aria-modal="true" aria-label="Merge customers" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
              onClick={() => setShowMergeModal(false)}>
              <motion.div
                initial={{ opacity: 0, scale: 0.95, y: 16 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 16 }}
                transition={{ duration: 0.25 }}
                onClick={(e) => e.stopPropagation()}
                className="glass-panel rounded-2xl w-full max-w-lg max-h-[80vh] flex flex-col overflow-hidden"
              >
                {/* Header */}
                <div className="p-6 border-b border-border/30">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-chart-4/10 flex items-center justify-center">
                      <GitMerge className="w-5 h-5 text-chart-4" />
                    </div>
                    <div>
                      <h2 className="text-lg font-display font-bold text-foreground">Merge Customers</h2>
                      <p className="text-[12px] text-muted-foreground mt-0.5">
                        {!mergeSource ? "Select the source customer (will be removed)" :
                         !mergeTarget ? "Now select the target customer (will be kept)" :
                         "Review and confirm merge"}
                      </p>
                    </div>
                  </div>
                  <div className="relative mt-4">
                    <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                    <input type="text" value={mergeSearch} onChange={(e) => setMergeSearch(e.target.value)}
                      placeholder="Search by name, GST, or phone..."
                      className="premium-input pl-10" autoFocus />
                  </div>
                  <div className="flex items-center gap-2 mt-3 text-[11px]">
                    <span className={cn("px-2 py-1 rounded-lg border", mergeSource ? "bg-destructive/10 border-destructive/20 text-destructive" : "bg-secondary/30 border-border/40 text-muted-foreground")}>
                      ① Source: {sourceCustomer?.name || "Select..."}
                    </span>
                    <ArrowRight className="w-3 h-3 text-muted-foreground" />
                    <span className={cn("px-2 py-1 rounded-lg border", mergeTarget ? "bg-success/10 border-success/20 text-success" : "bg-secondary/30 border-border/40 text-muted-foreground")}>
                      ② Target: {targetCustomer?.name || "Select..."}
                    </span>
                  </div>
                </div>

                {/* Customer List */}
                <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
                  {mergeFiltered.map((c) => {
                    const isSource = mergeSource === c.id;
                    const isTarget = mergeTarget === c.id;
                    const invCount = getCustomerInvoiceCount(c);
                    const revenue = getCustomerRevenue(c);
                    return (
                      <button key={c.id} type="button"
                        onClick={() => handleMergeSelect(c.id)}
                        className={cn(
                          "w-full flex items-center gap-3.5 p-3.5 rounded-xl transition-all text-left",
                          isSource ? "border-2 border-destructive/40 bg-destructive/5" :
                          isTarget ? "border-2 border-success/40 bg-success/5" :
                          "border border-border/30 hover:bg-secondary/20 hover:border-border/60"
                        )}>
                        <div className={cn(
                          "w-10 h-10 rounded-xl flex items-center justify-center text-[12px] font-bold shrink-0",
                          isSource ? "bg-destructive/15 text-destructive border border-destructive/30" :
                          isTarget ? "bg-success/15 text-success border border-success/30" :
                          "bg-primary/10 text-primary border border-primary/15"
                        )}>
                          {c.name.split(" ").map((w) => w[0]).join("").slice(0, 2)}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-[13px] font-semibold text-foreground truncate">{c.name}</p>
                          <div className="flex items-center gap-3 text-[11px] text-muted-foreground mt-0.5">
                            <span>{c.mobile_number}</span><span>·</span><span className="font-mono">{c.gst_number || "No GSTIN"}</span><span>·</span><span>{c.state_name}</span><span>·</span><span>{invCount} inv</span>
                          </div>
                          <div className="flex items-center gap-2 mt-1">
                            {((c as any).tags || []).map((t: string) => (
                              <span key={t} className={cn(
                                "px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider",
                                t === "VIP" ? "bg-chart-4/12 text-chart-4" :
                                t === "Wholesale" ? "bg-chart-3/12 text-chart-3" :
                                "bg-primary/10 text-primary"
                              )}>{t}</span>
                            ))}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-[12px] font-bold text-foreground tabular-nums">{formatCurrency(revenue)}</p>
                          {(isSource || isTarget) && (
                            <motion.div initial={{ scale: 0 }} animate={{ scale: 1 }} className="mt-1">
                              <CheckCircle2 className={cn("w-5 h-5 ml-auto", isSource ? "text-destructive" : "text-success")} />
                            </motion.div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                  {mergeFiltered.length === 0 && (
                    <div className="flex flex-col items-center gap-2 py-10 text-muted-foreground">
                      <Users className="w-8 h-8 opacity-30" />
                      <p className="text-sm">No customers found</p>
                    </div>
                  )}
                </div>

                {/* Merge Preview & Action */}
                <div className="p-5 border-t border-border/30 space-y-3">
                  {sourceCustomer && targetCustomer && (
                    // Clipped while it grows, or it spilled over the buttons.
                    <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} className="overflow-hidden">
                      <MergeReview source={sourceCustomer} target={targetCustomer} serverAsked={mergeAsked} />
                    </motion.div>
                  )}
                  <div className="flex gap-3">
                    <button type="button" onClick={() => setShowMergeModal(false)}
                      className="premium-btn-ghost flex-1 h-10 text-[13px]">Cancel</button>
                    <button type="button" onClick={handleMerge} disabled={!mergeSource || !mergeTarget}
                      className={cn(
                        "flex-1 h-10 rounded-xl text-[13px] font-semibold flex items-center justify-center gap-2 transition-all",
                        mergeSource && mergeTarget
                          ? "bg-chart-4 text-primary-foreground hover:brightness-110"
                          : "bg-secondary/40 text-muted-foreground cursor-not-allowed"
                      )}>
                      <GitMerge className="w-4 h-4" /> {asking ? "Merge anyway" : "Merge Customers"}
                    </button>
                  </div>
                </div>
              </motion.div>
            </motion.div>
          );
        })()}
      </AnimatePresence>
    </div>
  );
}
