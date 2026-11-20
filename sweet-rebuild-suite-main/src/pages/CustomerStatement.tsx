import { useState, useEffect, useRef } from "react";
import { useParams, Link, useOutletContext } from "react-router-dom";
import { formatCompactCurrency, formatDate, currentFY } from "@/utils/mockData";
import { formatMoney } from "@/utils/money";
import Breadcrumbs from "@/components/Breadcrumbs";
import { ArrowLeft, Printer, Receipt, Download, Users, Loader2 } from "lucide-react";
import { downloadStatementPDF } from "@/utils/generateStatementPDF";
import { exportFileName } from "@/utils/pdfFileName";
import { dayMonth } from "@/utils/periodName";

import { cn, pluralize } from "@/utils/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import { useCustomer, useBusinesses, fetchAllInvoices } from "@/hooks/useDataStore";
import type { Invoice } from "@/hooks/useDataStore";
import type { DjangoCreditNote } from "@/types/api";
import { allCreditNotes } from "@/utils/creditNotesForExport";
import { useToast } from "@/hooks/use-toast";
import { formatApiError } from "@/utils/apiError";


// Sales add, purchases take away: a running total of what was billed, not a balance owed (C-08). A credit note (goods
// that came back after a sale) takes its value away too, the opposite way a sale moves it (C-30).
// Sale or Purchase, as the PDF says (review of G6).
const kindOf = (type: string) => (type === "OUTWARD" ? "Sale" : "Purchase");
/** One row of the statement: a bill, or a credit note against one. */
interface Entry {
  key: string;
  href: string;
  label: string;
  date: string;
  businessId: string;
  businessName: string;
  kind: "Sale" | "Purchase" | "Credit note";
  amount: number;
  /** +1 a sale, -1 a purchase or a credit note. */
  sign: 1 | -1;
  /** For the PDF: the bill's number, or the note's. */
  number: string;
  type: string;
}
const kindTone = { Sale: "text-success", Purchase: "text-warning", "Credit note": "text-primary" } as const;
const kindBadge = { Sale: "bg-success/10 text-success", Purchase: "bg-warning/10 text-warning", "Credit note": "bg-primary/10 text-primary" } as const;
// To the paisa, as the PDF and the books hold it: whole rupees disagreed with both (B-28).
const signedCurrency = (n: number) => `${n < 0 ? "−" : ""}${formatMoney(Math.abs(n))}`;
/**
 * The one firm whose bills these are, or "all" (C-29). A customer of one firm opens on it, so the statement, printed or
 * as a PDF, says whose it is. Read off the bills: a bill made in the form doesn't add its firm to the customer's own.
 */
const onlyFirmOf = (bills: Invoice[]) => {
  const firms = new Set(bills.map((inv) => String(inv.businessId)));
  return firms.size === 1 ? [...firms][0] : "all";
};
/** The bills dated from `start` to `end`, as "YYYY-MM-DD", read off the strings. */
const datedWithin = (bills: Invoice[], start: string, end: string) =>
  bills.filter((inv) => (inv.invoice_date || "") >= start && (inv.invoice_date || "") <= end);

export default function CustomerStatement() {
  const { id } = useParams<{ id: string }>();
  // Every invoice for the customer, not the first page of 50: a statement
  // with a silently truncated ledger is wrong in the way that costs money (A16).
  const { toast } = useToast();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [bizFilter, setBizFilter] = useState("all");
  useEffect(() => {
    if (!id) return;
    fetchAllInvoices({ customerId: id })
      .then(setInvoices)
      .catch((e) => toast({ title: "Could not load invoices", description: formatApiError(e, "The statement may be incomplete."), variant: "destructive" }));
  }, [id, toast]);
  // The party's credit notes, every page (C-30): each lowers the running total on its own date.
  const [notes, setNotes] = useState<DjangoCreditNote[]>([]);
  useEffect(() => {
    if (!id) return;
    allCreditNotes({ customer: id })
      .then(setNotes)
      .catch((e) => toast({ title: "Could not load credit notes", description: formatApiError(e, "The statement may be incomplete."), variant: "destructive" }));
  }, [id, toast]);
  const { items: businesses } = useBusinesses();
  const isMobile = useIsMobile();
  // By id: looked up among the first 1,000 customers loaded, one past them was "not found" (C-28).
  const { item: customer, isLoading: customerLoading } = useCustomer(id);
  // The year picked at the top, and its dates again when it changes: it took today's year (C-07).
  const selectedFY = useOutletContext<{ selectedFY?: string } | undefined>()?.selectedFY || currentFY;
  const fyStartYear = parseInt(selectedFY.split("-")[0], 10);
  const [startDate, setStartDate] = useState(`${fyStartYear}-04-01`);
  const [endDate, setEndDate] = useState(`${fyStartYear + 1}-03-31`);
  useEffect(() => {
    setStartDate(`${fyStartYear}-04-01`);
    setEndDate(`${fyStartYear + 1}-03-31`);
  }, [fyStartYear]);
  // The firm the statement opens on (C-29): the one firm whose bills fill the year shown, else All. Set when the bills
  // come and again when the year at the top changes, unless a firm was picked by hand, while they came too (review
  // S-4): it read every year's bills, and a customer of AARAV's last year and KIRAN's this year opened on All.
  const openingFirm = onlyFirmOf(datedWithin(invoices, `${fyStartYear}-04-01`, `${fyStartYear + 1}-03-31`));
  const pickedByHand = useRef(false);
  useEffect(() => {
    if (!pickedByHand.current) setBizFilter(openingFirm);
  }, [openingFirm]);

  if (!customer && customerLoading) return (
    <div className="p-10 flex justify-center text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin" /></div>
  );

  // Consistent not-found treatment — mirrors other detail pages.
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

  const filtered = invoices.filter((inv) => {
    const d = new Date(inv.invoice_date || "");
    return String(inv.customerId) === String(id) && d >= new Date(startDate) && d <= new Date(endDate) && (bizFilter === "all" || String(inv.businessId) === String(bizFilter));
  });

  // By the note's own date and firm, read off the strings as the bills' dates are.
  const filteredNotes = notes.filter((n) => String(n.customer) === String(id) && n.note_date >= startDate && n.note_date <= endDate
    && (bizFilter === "all" || String(n.business) === String(bizFilter)));

  const outward = filtered.filter((i) => i.type === "OUTWARD");
  const inward = filtered.filter((i) => i.type === "INWARD");
  const totalOutward = outward.reduce((s, i) => s + i.total, 0);
  const totalInward = inward.reduce((s, i) => s + i.total, 0);
  const totalNotes = filteredNotes.reduce((s, n) => s + (Number(n.total_amount) || 0), 0);
  const netAmount = totalOutward - totalNotes - totalInward;

  let runningBalance = 0;
  // Bills and notes by date; on the same day a note comes after the bills (it is made against one).
  const entries: Entry[] = [
    ...filtered.map((inv): Entry => ({
      key: `bill-${inv.id}`, href: `/billing/invoice/${inv.id}`, label: inv.invoiceNumber, date: inv.invoice_date || "",
      businessId: String(inv.businessId), businessName: inv.businessName, kind: kindOf(inv.type), amount: inv.total,
      sign: inv.type === "OUTWARD" ? 1 : -1, number: inv.invoiceNumber, type: inv.type,
    })),
    ...filteredNotes.map((n): Entry => ({
      key: `note-${n.id}`, href: `/billing/credit-note/${n.id}`, label: `Credit note ${n.note_number} against bill ${n.invoice_number}`,
      date: n.note_date, businessId: String(n.business), businessName: n.business_name, kind: "Credit note",
      amount: Number(n.total_amount) || 0, sign: -1, number: n.note_number, type: "CREDIT_NOTE",
    })),
  ];
  const sortedFiltered = entries.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
    || Number(a.kind === "Credit note") - Number(b.kind === "Credit note"));

  // Reset filters, on the phone and the desktop alike: the year's dates, and the firm the year opens on (C-29, S-4).
  const resetFilters = () => {
    setStartDate(`${fyStartYear}-04-01`);
    setEndDate(`${fyStartYear + 1}-03-31`);
    pickedByHand.current = false;
    setBizFilter(openingFirm);
  };

  // The firm it is from, for the printout and the PDF (C-29); null on a statement of every firm's bills.
  const firm = businesses.find((b) => String(b.id) === String(bizFilter));
  const issuer = firm ? { name: firm.name, gstin: firm.gst_number || undefined } : null;

  return (
    <div className={cn("space-y-5 max-w-[1440px] mx-auto", isMobile ? "p-4 pb-24" : "p-6 lg:p-10 space-y-7")}>
      <div className="no-print"><Breadcrumbs items={[{ label: "Customers", href: "/billing/customer/list" }, { label: customer.name, href: `/billing/customer/${id}` }, { label: "Statement" }]} /></div>

      {/* The printout's own header, in print only (C-29): the heading below is app chrome, hidden in print, so the
          statement printed with no title, customer or firm. Paper-styled, as the print page's preview is. */}
      <div className="hidden print:block">
        <p className="text-[15px] font-bold text-black">Statement · {customer.name}</p>
        <p className="text-[12px] text-neutral-600">{issuer ? `From ${issuer.name}${issuer.gstin ? ` · GSTIN ${issuer.gstin}` : ""}` : "All firms"}</p>
        <p className="text-[12px] text-neutral-600">{startDate && endDate ? `${dayMonth(startDate, true)} to ${dayMonth(endDate, true)}` : ""}</p>
      </div>

      {/* Header — the buttons and breadcrumb are app chrome, not statement */}
      <div className="flex flex-col gap-3 print:hidden">
        <div className="flex items-center gap-3">
          <div className={cn("rounded-2xl bg-gradient-to-br from-primary/20 to-primary/5 border border-primary/20 flex items-center justify-center text-primary font-display font-bold", isMobile ? "w-10 h-10 text-xs" : "w-12 h-12 text-sm")}>
            {customer.name.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase()}
          </div>
          <div>
            <h1 className={cn("font-display font-bold text-foreground tracking-tight", isMobile ? "text-lg" : "text-3xl")}>Statement</h1>
            <p className="text-xs text-muted-foreground">{customer.name}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link to={`/billing/customer/${id}`} className="premium-btn-ghost text-[12px] h-8"><ArrowLeft className="w-3.5 h-3.5" /> Back</Link>
          <button onClick={() => window.print()} className="premium-btn-primary text-[12px] h-8"><Printer className="w-3.5 h-3.5" /> Print</button>
          <button onClick={() => {
            let bal = 0;
            const stmtInvoices = sortedFiltered.map(row => {
              bal += row.sign * row.amount;
              const biz = businesses.find(b => String(b.id) === String(row.businessId));
              return { invoiceNumber: row.number, date: formatDate(row.date), businessName: biz?.name || row.businessName || "", type: row.type, amount: row.amount, balance: bal };
            });
            downloadStatementPDF({
              customerName: customer.name,
              customerGST: (customer as any).gst_number || "",
              customerAddress: (customer as any).address || "",
              dateRange: { from: formatDate(startDate), to: formatDate(endDate) },
              invoices: stmtInvoices,
              // ponytail: the PDF knows sales and purchases only, so a credit note's row and value go with what takes
              // away (its row reads "Purchase" until generateStatementPDF names the kind). Its net is the screen's.
              totals: { outward: totalOutward, inward: totalInward + totalNotes, net: netAmount },
              firm: issuer,
            // The customer, the period and what it is (C-17).
            }, exportFileName(customer.name, startDate, endDate, "statement", "pdf"));
          }} className="premium-btn-outline text-[12px] h-8"><Download className="w-3.5 h-3.5" /> PDF</button>
        </div>
      </div>

      {/* Filters — business select is now visible on mobile too. The
          previous `!isMobile && …` guard meant phone users had no way to
          filter by business at all on a multi-business workspace.
          Date inputs gain min/max guards so an inverted range can't
          silently empty the table. */}
      <div className="elevated-card rounded-2xl p-4">
        <div className="grid gap-3 grid-cols-1 sm:grid-cols-3">
          <div className="space-y-1">
            <label className="text-[10px] text-muted-foreground uppercase font-semibold">From</label>
            <input type="date" value={startDate} max={endDate} onChange={(e) => setStartDate(e.target.value)} className="premium-input w-full text-[12px]" />
          </div>
          <div className="space-y-1">
            <label className="text-[10px] text-muted-foreground uppercase font-semibold">To</label>
            <input type="date" value={endDate} min={startDate} onChange={(e) => setEndDate(e.target.value)} className="premium-input w-full text-[12px]" />
          </div>
          <div className="space-y-1">
            <label className="text-[10px] text-muted-foreground uppercase font-semibold">Business</label>
            <select value={bizFilter} onChange={(e) => { pickedByHand.current = true; setBizFilter(e.target.value); }} className="premium-select w-full text-[12px]">
              <option value="all">All</option>
              {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
        </div>
      </div>

      {/* Stats — compact currency to match the rest of the app. What was
          billed, not what is owed: the app keeps no payments, and "Dr
          (receivable)" counted bills paid by bank as owed (C-08). */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { label: "Invoices", value: filtered.length.toLocaleString("en-IN"), full: `${filtered.length} invoices`, color: "text-chart-1" },
          { label: "Outward", value: formatCompactCurrency(totalOutward), full: formatMoney(totalOutward), color: "text-success" },
          { label: "Inward", value: formatCompactCurrency(totalInward), full: formatMoney(totalInward), color: "text-warning" },
          {
            label: "Net billed",
            value: `${netAmount < 0 ? "−" : ""}${formatCompactCurrency(Math.abs(netAmount))}`,
            full: `${filteredNotes.length ? "Sales less credit notes and purchases" : "Sales less purchases"}: ${netAmount < 0 ? "−" : ""}${formatMoney(Math.abs(netAmount))}`,
            color: "text-foreground",
          },
        ].map((s) => (
          <div key={s.label} className="elevated-card rounded-2xl p-4" title={s.full}>
            <p className="text-[10px] text-muted-foreground font-semibold uppercase">{s.label}</p>
            <p className={cn("font-display font-bold tabular-nums mt-1", s.color, isMobile ? "text-base" : "text-xl")}>{s.value}</p>
          </div>
        ))}
      </div>

      <p className="text-[11px] text-muted-foreground -mt-2">
        Amounts billed. The app keeps no payments, so a bill paid by bank or cash still counts here.
        {filteredNotes.length > 0 && ` ${pluralize(filteredNotes.length, "credit note")} for goods that came back take ${formatMoney(totalNotes)} off.`}
      </p>

      {/* Transactions */}
      <div className="elevated-card rounded-2xl overflow-hidden">
        <div className="px-5 py-3 border-b border-border/30">
          <h2 className="text-[12px] font-display font-semibold text-foreground uppercase tracking-wider">Transactions ({sortedFiltered.length})</h2>
        </div>
        {isMobile ? (
          <div className="divide-y divide-border/30">
            {sortedFiltered.map((row) => {
              runningBalance += row.sign * row.amount;
              return (
                <Link key={row.key} to={row.href} className="block p-4 hover:bg-secondary/20">
                  <div className="flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-[13px] font-semibold text-primary">{row.label}</p>
                      <p className="text-[11px] text-muted-foreground">{formatDate(row.date)}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-[13px] font-bold text-foreground tabular-nums">{formatMoney(row.amount)}</p>
                      <span className={cn("text-[10px] font-bold", kindTone[row.kind])}>{row.kind}</span>
                    </div>
                  </div>
                  {/* Running balance — the entire point of a statement.
                      Was hidden on mobile before. */}
                  <div className="mt-1.5 flex items-center justify-between text-[11px]">
                    <span className="text-muted-foreground">Running total</span>
                    <span className="font-semibold tabular-nums text-foreground">
                      {signedCurrency(runningBalance)}
                    </span>
                  </div>
                </Link>
              );
            })}
            {sortedFiltered.length === 0 && (
              <div className="p-8 text-center text-sm text-muted-foreground">
                <Receipt className="w-8 h-8 mx-auto mb-2 opacity-30" />
                <p className="font-medium text-foreground/70">No invoices in this period</p>
                <button onClick={resetFilters} className="mt-2 text-[12px] text-primary hover:underline font-medium">Reset filters</button>
              </div>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="table-premium w-full">
              <thead><tr>{["#", "Invoice", "Date", "Business", "Type", "Total", "Running total"].map((h) => <th key={h} className="text-[11px]">{h}</th>)}</tr></thead>
              <tbody>
                {(() => { let rb = 0; return sortedFiltered.map((row, idx) => {
                  rb += row.sign * row.amount;
                  return (
                    <tr key={row.key}>
                      <td className="text-muted-foreground text-[12px]">{idx + 1}</td>
                      <td><Link to={row.href} className="text-primary hover:underline font-semibold text-[13px]">{row.label}</Link></td>
                      <td className="text-muted-foreground text-[13px] tabular-nums">{formatDate(row.date)}</td>
                      <td className="text-[13px]">{row.businessName}</td>
                      <td><span className={cn("premium-badge text-[10px]", kindBadge[row.kind])}>{row.kind}</span></td>
                      <td className="tabular-nums text-[13px] font-semibold">{formatMoney(row.amount)}</td>
                      <td className="tabular-nums text-[13px] font-bold text-foreground">{signedCurrency(rb)}</td>
                    </tr>
                  );
                }); })()}
                {sortedFiltered.length === 0 && (
                  <tr><td colSpan={7} className="text-center py-12 text-muted-foreground">
                    <Receipt className="w-8 h-8 mx-auto mb-2 opacity-30" />
                    <p className="text-sm font-medium text-foreground/70">No invoices in this period</p>
                    <button onClick={resetFilters} className="mt-2 text-[12px] text-primary hover:underline font-medium">Reset filters</button>
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
