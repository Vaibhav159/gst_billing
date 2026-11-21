import { useEffect, useMemo, useState } from "react";
import { useNavigate, useOutletContext } from "react-router-dom";
import { ChevronLeft, ChevronRight, Plus, Search, FileText, Paperclip, Loader2, ReceiptText, Camera, Trash2, Pencil } from "lucide-react";
import Breadcrumbs from "@/components/Breadcrumbs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { useBusinesses } from "@/hooks/useDataStore";
import { listCaptures, deleteCapture, type InwardCaptureRow, useInwardBills } from "@/hooks/useInwardBills";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/utils/utils";
import { formatCurrency, formatDate } from "@/utils/mockData";
import { formatMoney } from "@/utils/money";
import { useToast } from "@/hooks/use-toast";
import { usePermission } from "@/hooks/usePermission";
import { deleteWithFeedback } from "@/utils/deleteFeedback";

export default function InwardBills() {
  const navigate = useNavigate();
  const { toast } = useToast();
  // Admins only: the API refuses DELETE for editors and viewers. A viewer records no purchase and captures none: no
  // Capture, Add or Fill in for one (C-32, A-41).
  const { canDelete, canCreate } = usePermission();
  const [captures, setCaptures] = useState<InwardCaptureRow[]>([]);
  useEffect(() => {
    let alive = true;
    listCaptures().then((r) => { if (alive) setCaptures(r.results); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const isMobile = useIsMobile();
  const { items: businesses } = useBusinesses();
  // The global FY selector (top bar) scopes every register; this page used to
  // ignore it — "FY 2025-26" up top while July 2026 bills filled the list.
  const { selectedFY } = useOutletContext<{ selectedFY: string }>();
  const [business, setBusiness] = useState("all");
  const [search, setSearch] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [page, setPage] = useState(1);
  const debouncedSearch = useDebouncedValue(search, 400);

  // FY "2025-26" → Apr 1 2025 … Mar 31 2026. The manual date inputs override
  // their respective FY bound when set (narrowing inside or outside the FY).
  const fyRange = useMemo(() => {
    const m = /^(\d{4})-\d{2}$/.exec(selectedFY || "");
    if (!m) return null;
    const start = parseInt(m[1], 10);
    return { from: `${start}-04-01`, to: `${start + 1}-03-31` };
  }, [selectedFY]);
  const effectiveFrom = dateFrom || fyRange?.from || "";
  const effectiveTo = dateTo || fyRange?.to || "";

  // Any filter change restarts from page 1 — page 7 of a different query is
  // meaningless and DRF would 404 past the last page.
  useEffect(() => {
    setPage(1);
  }, [business, debouncedSearch, effectiveFrom, effectiveTo]);

  const { items, count, totals, hasNext, hasPrevious, loading, error } = useInwardBills({
    business,
    q: debouncedSearch,
    date_from: effectiveFrom,
    date_to: effectiveTo,
    page,
  });
  const totalPages = Math.max(1, Math.ceil(count / 15));
  // An empty answer to a search or a filter says so (NEW 7 of the audit rerun): it said "No inward bills yet. Click Add
  // Inward Bill to record one." The register with none in the year keeps those words. The search as asked, not as typed.
  const noneFound = debouncedSearch.trim() ? "No inward bills match your search."
    : business !== "all" || dateFrom || dateTo ? "No inward bills match these filters." : null;

  // The filtered bills' totals, every page of them, as the server sums them (C-38): the register showed a count only.
  // Lighter than the labels' grey, the total in full, as board 7 draws them (round-2 review S-4).
  const totalsLine = (className: string) => !loading && !error && totals && totals.count > 0 ? (
    <div aria-label="Totals of the bills shown"
      className={cn("flex flex-wrap gap-x-4 gap-y-1.5 px-3 py-2.5 text-xs text-foreground/80 tabular-nums", className)}>
      <span>{totals.count} {totals.count === 1 ? "bill" : "bills"}</span>
      <span>Taxable {formatMoney(Number(totals.taxable))}</span>
      <span>CGST {formatMoney(Number(totals.cgst))}</span>
      <span>SGST {formatMoney(Number(totals.sgst))}</span>
      <span>IGST {formatMoney(Number(totals.igst))}</span>
      <span className="font-semibold text-foreground">Total {formatMoney(Number(totals.total))}</span>
    </div>
  ) : null;

  const pager = count > 0 && (hasNext || hasPrevious || totalPages > 1) ? (
    <div className="flex items-center justify-between gap-3 pt-1">
      <Button variant="outline" size="sm" disabled={!hasPrevious || loading}
        onClick={() => setPage((p) => Math.max(1, p - 1))}>
        <ChevronLeft className="h-4 w-4 mr-1" /> Previous
      </Button>
      <span className="text-xs text-muted-foreground tabular-nums">
        Page {page} of {totalPages} · {count} bills
      </span>
      <Button variant="outline" size="sm" disabled={!hasNext || loading}
        onClick={() => setPage((p) => p + 1)}>
        Next <ChevronRight className="h-4 w-4 ml-1" />
      </Button>
    </div>
  ) : null;

  return (
    // The page margin every other page has (UX6): without it the register
    // ran to the screen edge and clipped its totals.
    <div className={cn("space-y-5", isMobile ? "p-4 pb-24" : "p-6 lg:p-8")}>
      <Breadcrumbs items={[{ label: "Inward Bills" }]} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold flex items-center gap-2">
            <ReceiptText className="h-5 w-5 text-primary" /> Inward Bills
          </h1>
          <p className="text-sm text-muted-foreground">
            {count} purchase {count === 1 ? "bill" : "bills"}
            {fyRange && !dateFrom && !dateTo ? ` in FY ${selectedFY}` : " on record"}
          </p>
        </div>
        {/* One group at the right: as three children spread across the header, Capture floated mid-way (C-38). */}
        {canCreate && (
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => navigate("/billing/inward-bills/capture")}>
              <Camera className="h-4 w-4 mr-1.5" /> Capture
            </Button>
            <Button onClick={() => navigate("/billing/inward-bills/add")}>
              <Plus className="h-4 w-4 mr-1.5" /> Add Inward Bill
            </Button>
          </div>
        )}
      </div>

      {captures.length > 0 && (
        <div className="elevated-card rounded-2xl p-4 space-y-2.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Captures inbox · {captures.length} waiting
          </p>
          {/* grid-cols-1, not an implicit column: that one grew to the
              longest supplier line, so on a phone the whole page scrolled
              sideways with Fill in and Discard off screen. The actions wrap
              under the text when the row is narrow. */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {captures.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border/50 bg-secondary/15 p-2.5">
                <a href={c.image_url} target="_blank" rel="noreferrer" className="shrink-0" title="Open photo">
                  {/* A PDF capture as a PDF: as a picture it was a broken image (A-42). */}
                  {/\.pdf($|\?)/i.test(c.image_url) ? (
                    <span aria-label="A PDF" className="w-12 h-12 rounded-lg border border-border/50 bg-secondary/30 flex items-center justify-center">
                      <FileText className="w-5 h-5 text-muted-foreground" />
                    </span>
                  ) : (
                    <img src={c.image_url} alt="Captured bill" className="w-12 h-12 rounded-lg object-cover border border-border/50" />
                  )}
                </a>
                <div className="flex-1 min-w-[9rem] text-[12px]">
                  <p className="font-medium truncate" title={c.supplier_hint || undefined}>{c.supplier_hint || "Unknown supplier"}</p>
                  <p className="text-muted-foreground truncate" title={c.note || undefined}>
                    {c.business_name || "Firm TBD"}{c.note ? ` · ${c.note}` : ""} · {new Date(c.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}
                  </p>
                </div>
                <div className="flex items-center gap-1 ml-auto">
                  {canCreate && <button onClick={() => navigate(`/billing/inward-bills/add?capture=${c.id}`)} className="premium-btn-ghost h-8 text-[12px]" title="Fill in the bill from this photo"><Pencil className="w-3.5 h-3.5" /> Fill in</button>}
                  {canDelete && (
                    <button
                      onClick={async () => {
                        if (!window.confirm("Discard this capture? The photo is deleted.")) return;
                        if (await deleteWithFeedback(() => deleteCapture(c.id), toast, { label: "Capture" })) {
                          setCaptures((p) => p.filter((x) => x.id !== c.id));
                        }
                      }}
                      className="p-2 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                      aria-label="Discard capture"
                    ><Trash2 className="w-3.5 h-3.5" /></button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            className="pl-8"
            placeholder="Search supplier or invoice #…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Select value={business} onValueChange={setBusiness}>
          <SelectTrigger className="w-full sm:w-[190px]"><SelectValue placeholder="All firms" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All firms</SelectItem>
            {businesses.map((b) => (
              <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {/* Labelled where they're seen (C-38): the boxes said "dd-mm-yyyy" and nothing else. One width for both words,
            so on a phone, a row each, the boxes start at one x (round-2 review S-4): they were 15 px apart. */}
        <label className="flex items-center gap-1.5 w-full sm:w-auto text-xs text-muted-foreground">
          <span className="w-9 shrink-0 sm:w-auto">From</span>
          <Input type="date" className="flex-1 sm:flex-none sm:w-[150px]" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} title="From date" />
        </label>
        <label className="flex items-center gap-1.5 w-full sm:w-auto text-xs text-muted-foreground">
          <span className="w-9 shrink-0 sm:w-auto">To</span>
          <Input type="date" className="flex-1 sm:flex-none sm:w-[150px]" value={dateTo} onChange={(e) => setDateTo(e.target.value)} title="To date" />
        </label>
      </div>

      {/* Phones get cards, matching InvoiceList. The table put Taxable / Tax /
          Total — the reason you open a register — behind a horizontal scroll. */}
      {isMobile ? (
        <div className="space-y-2.5">
          {loading ? (
            <div className="rounded-lg border bg-card py-10 text-center text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin inline mr-2" /> Loading…
            </div>
          ) : error ? (
            <div className="rounded-lg border bg-card py-10 text-center text-destructive">{error}</div>
          ) : items.length === 0 ? (
            <div className="rounded-lg border bg-card py-12 text-center text-muted-foreground">
              <FileText className="h-8 w-8 mx-auto mb-2 opacity-40" />
              {noneFound ?? <>No inward bills yet.{canCreate && <> Tap <span className="font-medium">Add Inward Bill</span> to record one.</>}</>}
            </div>
          ) : (
            items.map((b) => {
              const tax = (parseFloat(b.cgst) + parseFloat(b.sgst) + parseFloat(b.igst)).toFixed(2);
              return (
                <button
                  key={b.id}
                  onClick={() => navigate(`/billing/inward-bills/${b.id}`)}
                  className="w-full text-left rounded-xl border bg-card p-4 space-y-2.5 active:bg-secondary/30 transition-colors"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium truncate" title={b.supplier?.name || undefined}>{b.supplier?.name || "—"}</p>
                      <p className="text-xs text-muted-foreground truncate">
                        #{b.invoice_number} · {formatDate(b.invoice_date)}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-semibold tabular-nums">{formatCurrency(Number(b.total_amount))}</p>
                      <p className="text-[11px] text-muted-foreground tabular-nums">
                        tax {formatCurrency(Number(tax))}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span className="truncate" title={b.business_name}>{b.business_name}</span>
                    <span className="flex items-center gap-2 shrink-0">
                      <span className="tabular-nums">taxable {formatCurrency(Number(b.taxable))}</span>
                      {b.has_file && <Paperclip className="h-3.5 w-3.5" />}
                    </span>
                  </div>
                </button>
              );
            })
          )}
          {totalsLine("rounded-lg border bg-card")}
          {pager}
        </div>
      ) : (
      <>
      <div className="rounded-lg border bg-card overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Invoice #</TableHead>
              <TableHead>Supplier</TableHead>
              <TableHead>Firm</TableHead>
              <TableHead>Date</TableHead>
              <TableHead>Payment</TableHead>
              <TableHead className="text-right">Taxable</TableHead>
              <TableHead className="text-right">Tax</TableHead>
              <TableHead className="text-right">Total</TableHead>
              <TableHead className="w-10"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {/* Across all nine columns (C-38): 8 left the last one empty. */}
            {loading ? (
              <TableRow>
                <TableCell colSpan={9} className="text-center py-10 text-muted-foreground">
                  <Loader2 className="h-5 w-5 animate-spin inline mr-2" /> Loading…
                </TableCell>
              </TableRow>
            ) : error ? (
              <TableRow>
                <TableCell colSpan={9} className="text-center py-10 text-destructive">{error}</TableCell>
              </TableRow>
            ) : items.length === 0 ? (
              <TableRow>
                <TableCell colSpan={9} className="text-center py-12 text-muted-foreground">
                  <FileText className="h-8 w-8 mx-auto mb-2 opacity-40" />
                  {noneFound ?? <>No inward bills yet.{canCreate && <> Click <span className="font-medium">Add Inward Bill</span> to record one.</>}</>}
                </TableCell>
              </TableRow>
            ) : (
              items.map((b) => {
                const tax = (
                  parseFloat(b.cgst) + parseFloat(b.sgst) + parseFloat(b.igst)
                ).toFixed(2);
                return (
                  <TableRow
                    key={b.id}
                    className="cursor-pointer"
                    onClick={() => navigate(`/billing/inward-bills/${b.id}`)}
                  >
                    <TableCell className="font-medium">{b.invoice_number}</TableCell>
                    <TableCell>
                      <div className="max-w-[220px] truncate" title={b.supplier?.name || undefined}>{b.supplier?.name || "—"}</div>
                      <div className="text-xs text-muted-foreground">{b.supplier?.gst_number || ""}</div>
                    </TableCell>
                    <TableCell className="text-sm">{b.business_name}</TableCell>
                    <TableCell className="text-sm whitespace-nowrap">{formatDate(b.invoice_date)}</TableCell>
                    <TableCell className="text-sm capitalize text-muted-foreground">{b.payment_mode || "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatCurrency(parseFloat(b.taxable))}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCurrency(parseFloat(tax))}
                      <Badge variant="outline" className="ml-1.5 text-[10px] px-1">
                        {b.is_igst_applicable ? "IGST" : "C+S"}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">
                      {formatCurrency(parseFloat(b.total_amount))}
                    </TableCell>
                    <TableCell>{b.has_file && <Paperclip className="h-4 w-4 text-muted-foreground" />}</TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
        {totalsLine("border-t")}
      </div>
      {pager}
      </>
      )}
    </div>
  );
}
