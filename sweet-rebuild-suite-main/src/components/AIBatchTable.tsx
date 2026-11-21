import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { cn, pluralize } from "@/utils/utils";
import { billFirm, type FileEntry } from "@/utils/aiImportEntry";
import {
  applyRate, asPrinted, counts, ddmmyyyy, inFilter, linesToRate, rowState, setForAll, whatToCheck, workedOut,
  type Filter, type Patch, type Tint,
} from "@/utils/aiBatch";
import { aiImportTaxWarnings } from "@/utils/aiImportWarnings";
import { GST_SLABS } from "@/utils/gstRate";
import { formatMoney } from "@/utils/money";
import type { Customer } from "@/hooks/useDataStore";

/** A firm's or party's name on one line, a long one cut short, all of it in its title. */
const Name = ({ text }: { text: string }) => <span title={text} className="block max-w-[14rem] truncate">{text}</span>;

/** Board 3's footer: the reads kept on this device (A-19), or, where some can't be, what closing the tab does. */
const KEPT = "Reads are kept on this device until you create or remove them: leaving the page loses none.";
export const NOT_KEPT = "Some reads aren't kept on this device: closing this tab loses them.";

const FILTERS: Array<[Filter, string]> = [["check", "Needs a look"], ["all", "All"], ["ready", "Ready"], ["onFile", "On file"]];
const TINT: Record<Tint, string> = {
  red: "bg-destructive/[0.12] text-destructive",
  amber: "bg-warning/[0.12] text-warning",
  teal: "bg-chart-3/[0.12] text-chart-3",
  green: "bg-success/[0.12] text-success",
  none: "text-muted-foreground",
};
/** The bar's boxes and buttons, 34 px as board 3 has them (the premium classes set their own size). */
const SELECT = "premium-select !h-[34px] !rounded-[9px] !px-2 !text-[13px]";
const BUTTON = "h-[34px] px-3 rounded-[9px] border border-border bg-secondary/60 text-[13px] text-foreground hover:bg-secondary disabled:opacity-50 disabled:cursor-not-allowed";
/** A row's Review, Retry or View: 32 px, bordered. */
const ACTION = "inline-flex items-center h-8 px-3 rounded-[8px] border border-border bg-background text-[12px] text-foreground hover:bg-secondary/40";
const LABEL = "flex items-center gap-1.5 text-[12px] text-muted-foreground";

type Props = {
  entries: FileEntry[];
  businesses: Array<{ id: number | string; name: string }>;
  /** For a ready bill's first tax warning, its note (aiImportWarnings). */
  customers: Customer[];
  /** The ready bills are being created: Set for all, Apply and the footer wait, as every card's Create does (A-14). */
  creating: boolean;
  /** How many ready bills the run under way began with, for the footer's words while it runs. */
  startedWith: number;
  /** Every bill on the page is kept on this device. */
  allKept: boolean;
  /** A bill's card (board 1), opened under its row by Review. */
  card: (entry: FileEntry) => ReactNode;
  onEdit: (patches: Patch[]) => void;
  onOpen: (entry: FileEntry) => void;
  onRetry: (entry: FileEntry) => void;
  /** Creates the bills ready to create; resolves to how many the server refused. */
  onCreateReady: () => Promise<number>;
};

/**
 * Many bills at once (board 3, A-32): each a row saying what it needs, a filter, "Set for all" and "Apply" on the bills
 * shown, and the ready ones created together. 24 bills read in 32 s ran to about 21 screens of cards, and Create All
 * said "Created 7, 17 failed — Review the failed entries above", each reason inside its card.
 */
export default function AIBatchTable({ entries, businesses, customers, creating, startedWith, allKept, card, onEdit, onOpen, onRetry, onCreateReady }: Props) {
  const [picked, setPicked] = useState<Filter | null>(null);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [firmPicked, setFirmPicked] = useState("");
  // On Pick, not board 3's Purchase: the type is set only once picked (R4's S-3, the user's choice), and goes back on
  // Pick after each press, so a pick for one pile is never one for bills read later (review S3-3).
  const [type, setType] = useState<"inward" | "outward" | "">("");
  const [slab, setSlab] = useState("3");
  // The sideways scroll's width: a card opened under its row is held to it, so it never scrolls out of sight with the
  // table (at 900 px its Firm, Bill number and Seller were cut at the left; review R4-8).
  const scroller = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  useEffect(() => {
    const box = scroller.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => setRoom(box.clientWidth));
    watch.observe(box);
    return () => watch.disconnect();
  }, []);

  const rows = useMemo(() => entries.map((e) => {
    const state = rowState(e);
    const warnings = state === "ready" ? aiImportTaxWarnings(e.type, e.extracted!, customers, billFirm(e) || undefined) : [];
    return { e, state, check: whatToCheck(e, warnings) };
  }), [entries, customers]);
  const n = useMemo(() => counts(entries), [entries]);
  const tally: Record<Filter, number> = { check: n.check + n.notRead, all: entries.length, ready: n.ready, onFile: n.onFile };

  // "Needs a look" once the bills are read, if any does, else "All"; a filter that empties falls back to "All".
  let filter: Filter = picked ?? "all";
  if (picked === null && !n.reading) {
    filter = tally.check ? "check" : "all";
    setPicked(filter);
  } else if (picked !== null && picked !== "all" && !tally[picked]) {
    filter = "all";
    setPicked(filter);
  }

  // A bill opened by Review stays in view whatever the filter until its own Collapse closes it: picking its firm must
  // not make it vanish from "Needs a look" while it's being fixed. Created, it's its row again.
  const isOpen = (e: FileEntry) => opened.has(e.id) && e.expanded && e.status === "ready";
  const shown = rows.filter((r) => inFilter(filter, r.state) || isOpen(r.e));
  const shownIds = new Set(shown.map((r) => r.e.id));
  // The firm when there's only one.
  const firm = firmPicked || (businesses.length === 1 ? String(businesses[0].id) : "");
  const fills = setForAll(entries, shownIds, firm, type);
  const toRate = linesToRate(entries, shownIds);

  // The card's firm: un-picked there, the row named the firm found (review R4-3).
  const firmName = (e: FileEntry) => !billFirm(e) ? "Pick a firm"
    : businesses.find((b) => String(b.id) === billFirm(e))?.name || e.matchedBusiness?.name || "—";
  const review = (e: FileEntry) => {
    setOpened((was) => new Set(was).add(e.id));
    onOpen(e);
  };
  const createReady = async () => {
    // Refused by the server: those rows say why (A-17), so they're what's shown.
    if (await onCreateReady()) setPicked("check");
  };

  return (
    <div className="elevated-card rounded-[18px] overflow-hidden overflow-clip flex flex-col">
      {/* The filter, and the changes for the bills shown; it wraps on a narrow window, as board 3's. */}
      <div className="flex flex-wrap items-center gap-2.5 px-4 py-3 border-b border-border/60">
        <div role="group" aria-label="Show" className="flex gap-1 p-[3px] rounded-[10px] bg-background/60 border border-border/60">
          {FILTERS.map(([f, label]) => (
            <button key={f} type="button" aria-pressed={filter === f} disabled={!tally[f]} onClick={() => setPicked(f)}
              className={cn("h-8 px-3 rounded-[8px] text-[13px] transition-colors disabled:opacity-40 disabled:cursor-not-allowed",
                filter === f ? "bg-primary/[0.16] text-primary font-semibold" : "text-muted-foreground hover:text-foreground")}>
              {label} · {tally[f]}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <span className="text-[12px] text-muted-foreground">For the {shown.length} shown:</span>
        <label className={LABEL}>
          Firm
          <select value={firm} onChange={(ev) => setFirmPicked(ev.target.value)} className={SELECT}>
            <option value="">Pick a firm</option>
            {businesses.map((b) => <option key={b.id} value={String(b.id)}>{b.name}</option>)}
          </select>
        </label>
        <label className={LABEL}>
          Type
          <select value={type} onChange={(ev) => setType(ev.target.value as "inward" | "outward" | "")} className={SELECT}>
            <option value="">Pick</option>
            <option value="inward">Purchase</option>
            <option value="outward">Sale</option>
          </select>
        </label>
        {/* The firm and type only where the bill gave none and no one picked one (ruling 4). */}
        {/* On whenever a press changes something: a firm, a type, or both (review S3-1). */}
        <button type="button" onClick={() => { onEdit(fills); setType(""); }} disabled={!fills.length || creating} className={BUTTON}>
          Set for all
        </button>
        {toRate > 0 && (
          <>
            <span aria-hidden="true" className="w-px h-6 bg-border" />
            <label className={LABEL}>
              {pluralize(toRate, "line")} with no rate
              <select value={slab} onChange={(ev) => setSlab(ev.target.value)} className={SELECT}>
                {GST_SLABS.map((s) => <option key={s} value={String(s)}>{s}%</option>)}
              </select>
            </label>
            <button type="button" onClick={() => onEdit(applyRate(entries, shownIds, Number(slab)))} disabled={creating} className={BUTTON}>
              Apply
            </button>
          </>
        )}
      </div>

      {/* Sideways inside its card where the window is narrower than the table. Under 1280 px, board 3's widths held (a
          fixed layout), the firm and party a share of what's left and "What to check" the rest, a long number or name
          cut short with its title: at 1024 px a 19-character number and a 72-character party made it 1165 px in a
          958 px box, "What to check" cut mid-word and Review off to the right (review R4-8). From 1280 px, as before. */}
      <div ref={scroller} className="overflow-auto">
        <table className="w-full min-w-[950px] table-fixed xl:table-auto border-collapse text-[13px]">
          <thead>
            <tr className="text-left text-muted-foreground text-[11px] tracking-[0.06em] uppercase">
              <th className="px-4 py-2.5 font-semibold w-[92px]">Bill</th>
              <th className="px-2 py-2.5 font-semibold w-[96px]">Date</th>
              <th className="px-2 py-2.5 font-semibold w-[10%] xl:w-auto">Firm</th>
              <th className="px-2 py-2.5 font-semibold w-[86px]">Type</th>
              <th className="px-2 py-2.5 font-semibold w-[13%] xl:w-auto">Party</th>
              <th className="px-2 py-2.5 font-semibold text-right w-[116px]">Worked out</th>
              <th className="px-2 py-2.5 font-semibold text-right w-[104px]">Bill shows</th>
              <th className="px-2 py-2.5 font-semibold">What to check</th>
              <th className="px-2 py-2.5 w-[84px]" />
            </tr>
          </thead>
          <tbody>
            {shown.map(({ e, state, check }) => {
              const ex = state === "reading" || state === "notRead" ? null : e.extracted;
              const total = Number(ex?.total_amount) || 0;
              return (
                <Fragment key={e.id}>
                <tr className="border-t border-border/50">
                  <td className="px-4 py-3 font-semibold text-primary whitespace-nowrap"><Name text={ex?.invoice_number || "—"} /></td>
                  <td className="px-2 py-3 text-secondary-foreground tabular-nums whitespace-nowrap">
                    {ex ? (ex.invoice_date ? ddmmyyyy(ex.invoice_date) : "Type it") : "—"}
                  </td>
                  {/* On one line, as board 3's: a long refusal under "What to check" squeezed KIRAN GOLD HOUSE to three
                      lines and 11-09-2026 to two. */}
                  <td className="px-2 py-3 text-secondary-foreground whitespace-nowrap">{ex ? <Name text={firmName(e)} /> : "—"}</td>
                  {/* No type until one is picked (R9): board 3 drew the card's default, "Purchase", for its no-firm row. */}
                  <td className="px-2 py-3 text-secondary-foreground">
                    {!ex ? "—" : e.interFirm ? "Inter-firm" : !e.typeConfirmed ? "—" : e.type === "outward" ? "Sale" : "Purchase"}
                  </td>
                  <td className="px-2 py-3 whitespace-nowrap"><Name text={ex ? ex.customer_name || "—" : e.file.name} /></td>
                  <td className="px-2 py-3 text-right tabular-nums">{ex ? formatMoney(workedOut(e)) : "—"}</td>
                  <td className="px-2 py-3 text-right tabular-nums text-secondary-foreground">{total > 0 ? asPrinted(total) : "—"}</td>
                  {/* Two lines of it at most, all of it in its title. */}
                  <td className="px-2 py-3">
                    <div className="min-w-0 xl:min-w-[10rem]">
                      {check.words && (
                        <span title={check.words} className={cn("inline-flex max-w-full text-[12px] px-2.5 py-1 rounded-[8px]", TINT[check.tint])}>
                          <span className="line-clamp-2">{check.words}</span>
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-2 py-3 text-right">
                    {/* A bill read as one on file is still to review: its card says so, with View to the bill on file,
                        and its own Create decides (review of P2-G5a, I-1). */}
                    {(state === "check" || state === "ready" || (state === "onFile" && e.status === "ready")) && (
                      <button type="button" aria-expanded={isOpen(e)} onClick={() => review(e)} className={ACTION}>Review</button>
                    )}
                    {state === "notRead" && <button type="button" onClick={() => onRetry(e)} className={ACTION}>Retry</button>}
                    {((state === "onFile" && e.status !== "ready") || state === "created") && e.createdInvoiceId && (
                      <Link to={`/billing/invoice/${e.createdInvoiceId}`} className={ACTION}>View</Link>
                    )}
                  </td>
                </tr>
                {isOpen(e) && (
                  <tr>
                    <td colSpan={9} className="px-3 pb-3">
                      <div className="sticky left-3" style={room ? { width: room - 24 } : undefined}>{card(e)}</div>
                    </td>
                  </tr>
                )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 border-t border-border/60 bg-background">
        <p className="flex-1 min-w-0 text-[12px] text-muted-foreground">{allKept ? KEPT : NOT_KEPT}</p>
        <button type="button" onClick={() => void createReady()} disabled={creating || !n.ready}
          className="premium-btn-primary !h-11 !px-[22px] !rounded-xl !text-[14px] !font-bold disabled:opacity-50">
          {creating && <Loader2 className="w-4 h-4 animate-spin" />}
          Create the {pluralize(creating ? startedWith : n.ready, "ready bill")}
        </button>
      </div>
    </div>
  );
}
