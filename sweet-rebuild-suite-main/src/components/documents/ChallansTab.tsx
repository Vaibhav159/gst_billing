/**
 * The Invoices page's Challans tab (boards 1 and 2): goods sent on approval, open ones first. Rows on a desktop, cards
 * on a phone. A challan is not a sale: the footer says so, and "Numbers for the CA" gives the series GSTR-1's Table 13
 * would list, which the app's own GSTR-1 file leaves out (the user's choice, 20 Nov 2026).
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, Loader2, Plus, Search, Truck } from "lucide-react";
import DataError from "@/components/DataError";
import { useBusinesses } from "@/hooks/useDataStore";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { challansApi, useLoaded } from "@/hooks/useDocuments";
import { usePermission } from "@/hooks/usePermission";
import { formatApiError } from "@/utils/apiError";
import { todayLocal } from "@/utils/localDate";
import { formatDate } from "@/utils/mockData";
import { cn, pluralize } from "@/utils/utils";
import type { DjangoChallan } from "@/types/api";
import ChallanAge from "./ChallanAge";
import { isPaperChallan, monthDates, rupees, shortDay } from "./documentWords";
import { usePagedList } from "./usePagedList";

type Status = "open" | "closed" | "all";
const STATUS_NAMES: Record<Status, string> = { open: "Open", closed: "Closed", all: "All" };
export const NOT_A_SALE = "Not a sale: nothing here is in the GST returns or the sales figures until it is billed.";

export default function ChallansTab({ phone }: { phone: boolean }) {
  const { canCreate } = usePermission();
  const { items: businesses } = useBusinesses();
  const [search, setSearch] = useState("");
  const term = useDebouncedValue(search.trim(), 400);
  const [firm, setFirm] = useState("all");
  const [status, setStatus] = useState<Status>("open");
  const list = usePagedList(
    (page) => challansApi.list({
      status: status === "all" ? undefined : status, business: firm === "all" ? undefined : firm,
      search: term || undefined, page: page > 1 ? page : undefined,
    }),
    [status, firm, term],
  );
  const today = todayLocal();
  const pieces = list.rows.reduce((n, c) => n + c.with_buyer, 0);
  const value = list.rows.reduce((n, c) => n + (Number(c.value_with_buyer) || 0), 0);
  const what = status === "all" ? "challan" : `${status} challan`;
  const shown = list.rows.length < list.count ? `${list.rows.length} of ${list.count} shown · ` : "";
  const totals = `${shown}${pluralize(list.count, what)} · ${pluralize(pieces, "piece")} with buyers · ${rupees(value)} at the challans' value`;

  const filters = (
    <div className={cn("flex gap-2.5", phone ? "flex-col" : "flex-wrap items-center")}>
      <div className={cn("relative", phone ? "w-full" : "flex-1 min-w-[220px] max-w-[360px]")}>
        <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search challans"
          placeholder="Search party or challan no." className={cn("premium-input pl-10", phone && "h-11")} />
      </div>
      <div className="flex gap-2.5">
        <select value={firm} onChange={(e) => setFirm(e.target.value)} aria-label="Firm" className={cn("premium-select", phone && "flex-1 h-11 min-w-0")}>
          <option value="all">All firms</option>
          {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <div role="group" aria-label="Challans to show" className="flex border border-border rounded-xl overflow-hidden text-[13px] shrink-0">
          {(Object.keys(STATUS_NAMES) as Status[]).map((s) => (
            <button key={s} type="button" aria-pressed={status === s} onClick={() => setStatus(s)}
              className={cn("px-3.5 font-medium", phone ? "h-11" : "h-10",
                status === s ? "bg-primary/12 text-primary font-semibold" : "bg-input/50 text-muted-foreground hover:text-foreground")}>
              {STATUS_NAMES[s]}{status === s && !list.loading ? ` ${list.count}` : ""}
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  const empty = !list.loading && list.rows.length === 0 && (
    <div className="flex flex-col items-center gap-3 py-14 text-muted-foreground text-center">
      <Truck className="w-9 h-9 opacity-30" />
      {list.error ? <DataError message={formatApiError(list.error, "Could not load the challans.")} onRetry={list.reload} />
        : <p className="text-[13px] font-medium">{status === "open" && !term && firm === "all" ? "No challan is open: nothing is with a buyer." : "No challans found"}</p>}
    </div>
  );
  const loading = list.loading && list.rows.length === 0 && (
    <div className="flex items-center justify-center gap-2 py-14 text-muted-foreground text-[13px]">
      <Loader2 className="w-5 h-5 animate-spin text-primary" /> Loading challans…
    </div>
  );
  const more = list.more && (
    <button type="button" onClick={list.loadMore} disabled={list.loading}
      className="w-full py-3 rounded-xl border border-border/50 text-[13px] font-semibold text-muted-foreground hover:text-foreground hover:bg-secondary/30 flex items-center justify-center gap-2">
      {list.loading ? <><Loader2 className="w-4 h-4 animate-spin" /> Loading…</> : `Load more (${list.rows.length} of ${list.count})`}
    </button>
  );

  if (phone) {
    return (
      <div className="space-y-3">
        {filters}
        <div className="space-y-2.5">
          {list.rows.map((c) => (
            <Link key={c.id} to={`/billing/challan/${c.id}`} className="block elevated-card rounded-xl p-4 space-y-1.5 hover:border-primary/30">
              <span className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-primary font-mono">{c.challan_number}{isPaperChallan(c.challan_number) ? " · paper" : ""}</span>
                <span className="text-[11px] text-muted-foreground">{shortDay(c.challan_date)}</span>
              </span>
              <span className="block text-[14px] font-medium text-foreground">{c.party_name}</span>
              <span className="flex items-center justify-between gap-2 text-[12px] text-muted-foreground">
                <span>{c.with_buyer} of {pluralize(c.pieces, "piece")} with buyer</span>
                <span className="text-foreground font-semibold tabular-nums">{rupees(c.value_with_buyer)}</span>
              </span>
              <span className="block"><ChallanAge challan={c} today={today} /></span>
            </Link>
          ))}
          {loading}{empty}
        </div>
        {more}
        {list.rows.length > 0 && <p className="text-[11px] text-muted-foreground">{totals}</p>}
        <p className="text-[11px] text-muted-foreground">{NOT_A_SALE}</p>
        <CaNumbers businesses={businesses} firm={firm} />
        {canCreate && (
          <Link to="/billing/challan/new" className="fixed right-4 bottom-24 z-40 premium-btn-primary h-12 rounded-2xl shadow-lg text-[14px]">
            <Plus className="w-[18px] h-[18px]" /> New challan
          </Link>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="elevated-card rounded-2xl p-4">{filters}</div>
      <div className="elevated-card rounded-2xl overflow-x-auto">
        <table className="table-premium">
          <thead><tr>
            <th>Challan no.</th><th>Date</th><th>Party</th><th>Pieces</th><th className="text-right">With buyer</th><th>State</th><th><span className="sr-only">Open</span></th>
          </tr></thead>
          <tbody>
            {list.rows.map((c) => <ChallanRow key={c.id} challan={c} today={today} />)}
            {(loading || empty) && <tr><td colSpan={7}>{loading}{empty}</td></tr>}
          </tbody>
        </table>
        <div className="px-4 py-3 border-t border-border/40 flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-muted-foreground">
          {list.rows.length > 0 && <span>{totals}</span>}
          <span className="ml-auto">{NOT_A_SALE}</span>
        </div>
      </div>
      {more}
      <CaNumbers businesses={businesses} firm={firm} />
    </div>
  );
}

function ChallanRow({ challan: c, today }: { challan: DjangoChallan; today: string }) {
  return (
    <tr>
      <td>
        <span className="font-mono text-[13px] text-foreground">{c.challan_number}</span>
        {isPaperChallan(c.challan_number) && <span className="block text-[11px] text-muted-foreground">paper book</span>}
      </td>
      <td className="text-muted-foreground whitespace-nowrap">{formatDate(c.challan_date)}</td>
      <td>
        <span className="block text-foreground font-medium">{c.party_name}</span>
        {c.note && <span className="block text-[12px] text-muted-foreground">{c.note}</span>}
      </td>
      <td className="text-muted-foreground whitespace-nowrap">{c.pieces} sent · <b className="text-foreground font-semibold">{c.with_buyer} with buyer</b></td>
      <td className="text-right tabular-nums whitespace-nowrap text-foreground">{rupees(c.value_with_buyer)}</td>
      <td><ChallanAge challan={c} today={today} /></td>
      <td><Link to={`/billing/challan/${c.id}`} aria-label={`Open challan ${c.challan_number}`} className="text-[13px] text-primary font-semibold hover:underline">Open</Link></td>
    </tr>
  );
}

/**
 * The CA's figures for Table 13's "Delivery challan for supply on approval" row: a firm's challans in a month or
 * between two dates, each series' first and last number, with the cancelled. Asked when a firm and a period are
 * picked, while open.
 */
function CaNumbers({ businesses, firm }: { businesses: Array<{ id: string; name: string }>; firm: string }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState("");
  const business = picked || (firm !== "all" ? firm : businesses[0]?.id || "");
  const [byMonth, setByMonth] = useState(true);
  const [month, setMonth] = useState(todayLocal().slice(0, 7));
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const period = byMonth ? monthDates(month) : from && to ? { date_from: from, date_to: to } : null;
  const ready = open && !!business && !!period;
  const summary = useLoaded(
    () => challansApi.summary({ business, ...period! }),
    [business, period?.date_from, period?.date_to],
    ready,
  );
  return (
    <div className="elevated-card rounded-2xl">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between gap-3 px-4 py-3 text-[13px] font-semibold text-foreground">
        Numbers for the CA
        <ChevronDown className={cn("w-4 h-4 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="px-4 pb-4 space-y-3 text-[13px]">
          <div className="flex flex-wrap items-center gap-2.5">
            <select value={business} onChange={(e) => setPicked(e.target.value)} aria-label="Firm for the CA" className="premium-select">
              {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
            <div role="group" aria-label="Period" className="flex border border-border rounded-xl overflow-hidden">
              {[true, false].map((m) => (
                <button key={String(m)} type="button" aria-pressed={byMonth === m} onClick={() => setByMonth(m)}
                  className={cn("h-10 px-3.5", byMonth === m ? "bg-primary/12 text-primary font-semibold" : "bg-input/50 text-muted-foreground")}>
                  {m ? "A month" : "Dates"}
                </button>
              ))}
            </div>
            {byMonth ? (
              <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month" className="premium-input w-auto" />
            ) : (
              <>
                <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" className="premium-input w-auto" />
                <input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" className="premium-input w-auto" />
              </>
            )}
          </div>
          {ready && summary.loading && <p className="text-muted-foreground flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Counting…</p>}
          {ready && !summary.loading && !!summary.error && <p className="text-destructive">{formatApiError(summary.error, "Could not count the challans.")}</p>}
          {ready && !summary.loading && summary.data && (
            <div className="space-y-1.5">
              <p className="font-semibold text-foreground">{pluralize(summary.data.count, "challan")}</p>
              {summary.data.series.map((row) => (
                <p key={row.num} className="text-muted-foreground tabular-nums">
                  <span className="font-mono text-foreground">{row.from}</span>
                  {row.to !== row.from && <> to <span className="font-mono text-foreground">{row.to}</span></>}
                  {" · "}{pluralize(row.totnum, "number")} · {row.cancel} cancelled
                </p>
              ))}
            </div>
          )}
          <p className="text-[12px] text-muted-foreground">
            The app's GSTR-1 file leaves challans out. Your CA can add Table 13's 'Delivery challan for supply on approval'
            row from these.
          </p>
        </div>
      )}
    </div>
  );
}
