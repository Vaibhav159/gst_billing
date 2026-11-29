/**
 * The Invoices page's Credit notes tab: goods that came back after a sale, each against its bill. A note is made from
 * the bill's page, so the tab has no New button.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { Loader2, Search, Undo2 } from "lucide-react";
import DataError from "@/components/DataError";
import { useBusinesses } from "@/hooks/useDataStore";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { usePermission } from "@/hooks/usePermission";
import { creditNotesApi } from "@/hooks/useDocuments";
import { formatApiError } from "@/utils/apiError";
import { formatMoney } from "@/utils/money";
import { formatDate } from "@/utils/mockData";
import { cn } from "@/utils/utils";
import type { DjangoCreditNote } from "@/types/api";
import { shortDay } from "./documentWords";
import { usePagedList } from "./usePagedList";

const taxOf = (n: DjangoCreditNote) => (Number(n.cgst) || 0) + (Number(n.sgst) || 0) + (Number(n.igst) || 0);

export default function CreditNotesTab({ phone }: { phone: boolean }) {
  const { items: businesses } = useBusinesses();
  const { canCreate } = usePermission();
  const [search, setSearch] = useState("");
  const term = useDebouncedValue(search.trim(), 400);
  const [firm, setFirm] = useState("all");
  const list = usePagedList(
    (page) => creditNotesApi.list({ business: firm === "all" ? undefined : firm, search: term || undefined, page: page > 1 ? page : undefined }),
    [firm, term],
  );

  const filters = (
    <div className={cn("flex gap-2.5", phone ? "flex-col" : "flex-wrap items-center")}>
      <div className={cn("relative", phone ? "w-full" : "flex-1 min-w-[220px] max-w-[360px]")}>
        <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search credit notes"
          placeholder="Search party, note or bill no." className={cn("premium-input pl-10", phone && "h-11")} />
      </div>
      <select value={firm} onChange={(e) => setFirm(e.target.value)} aria-label="Firm" className={cn("premium-select", phone && "h-11")}>
        <option value="all">All firms</option>
        {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
    </div>
  );
  const status = list.rows.length === 0 && (list.loading ? (
    <div className="flex items-center justify-center gap-2 py-14 text-muted-foreground text-[13px]">
      <Loader2 className="w-5 h-5 animate-spin text-primary" /> Loading credit notes…
    </div>
  ) : (
    <div className="flex flex-col items-center gap-3 py-14 text-muted-foreground text-center">
      <Undo2 className="w-9 h-9 opacity-30" />
      {list.error ? <DataError message={formatApiError(list.error, "Could not load the credit notes.")} onRetry={list.reload} />
        // The way to make one for those who can (PR 3's D-14; review of the move, RV-2).
        : <p className="text-[13px] font-medium">No credit notes.{canCreate && " Make one from a sale's page when goods come back."}</p>}
    </div>
  ));
  const more = list.more && (
    <button type="button" onClick={list.loadMore} disabled={list.loading}
      className="w-full py-3 rounded-xl border border-border/50 text-[13px] font-semibold text-muted-foreground hover:text-foreground hover:bg-secondary/30">
      {list.loading ? "Loading…" : `Load more (${list.rows.length} of ${list.count})`}
    </button>
  );

  if (phone) {
    return (
      <div className="space-y-3">
        {filters}
        <div className="space-y-2.5">
          {list.rows.map((n) => (
            <Link key={n.id} to={`/billing/credit-note/${n.id}`} className="block elevated-card rounded-xl p-4 space-y-1.5 hover:border-primary/30">
              <span className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-primary font-mono">{n.note_number}</span>
                <span className="text-[11px] text-muted-foreground">{shortDay(n.note_date)}</span>
              </span>
              <span className="block text-[14px] font-medium text-foreground">{n.party_name}</span>
              <span className="flex items-center justify-between gap-2 text-[12px] text-muted-foreground">
                <span>Against bill {n.invoice_number} · tax {formatMoney(taxOf(n))}</span>
                <span className="text-foreground font-semibold tabular-nums">{formatMoney(Number(n.total_amount))}</span>
              </span>
            </Link>
          ))}
          {status}
        </div>
        {more}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="elevated-card rounded-2xl p-4">{filters}</div>
      <div className="elevated-card rounded-2xl overflow-x-auto">
        <table className="table-premium">
          <thead><tr>
            <th>Credit note no.</th><th>Date</th><th>Party</th><th>Against bill</th>
            <th className="text-right">Taxable</th><th className="text-right">Tax</th><th className="text-right">Total</th>
          </tr></thead>
          <tbody>
            {list.rows.map((n) => (
              <tr key={n.id}>
                <td><Link to={`/billing/credit-note/${n.id}`} className="font-mono text-[13px] text-primary font-semibold hover:underline">{n.note_number}</Link></td>
                <td className="text-muted-foreground whitespace-nowrap">{formatDate(n.note_date)}</td>
                <td className="text-foreground font-medium">{n.party_name}</td>
                <td>
                  <Link to={`/billing/invoice/${n.invoice}`} className="text-primary hover:underline">{n.invoice_number}</Link>
                  <span className="block text-[11px] text-muted-foreground">{formatDate(n.invoice_date)}</span>
                </td>
                <td className="text-right tabular-nums whitespace-nowrap">{formatMoney(Number(n.taxable))}</td>
                <td className="text-right tabular-nums whitespace-nowrap text-muted-foreground">{formatMoney(taxOf(n))}</td>
                <td className="text-right tabular-nums whitespace-nowrap font-bold text-foreground">{formatMoney(Number(n.total_amount))}</td>
              </tr>
            ))}
            {status && <tr><td colSpan={7}>{status}</td></tr>}
          </tbody>
        </table>
      </div>
      {more}
    </div>
  );
}
