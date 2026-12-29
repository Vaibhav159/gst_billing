/**
 * A delivery challan (board 3; on a phone, board 2's right): its lines, each with the buyer, billed or back.
 *
 * About 95% of approval pieces come back unbilled (the user, 20 Nov 2026), so "All came back" is one tap, with a date,
 * and the most prominent action. A tick is for a piece kept (R2-F12): "Make bill for kept pieces" opens the bill form
 * with the ticked pieces at their kept weights (the rare path), which marks them billed when the bill is made, and
 * "Came back…" marks the unticked pieces still with the buyer. It used the same ticks as Make bill, and marked a
 * part-kept piece back whole.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Check, ChevronLeft, Loader2, Lock, Pencil, Printer, Trash2, Undo2 } from "lucide-react";
import Breadcrumbs from "@/components/Breadcrumbs";
import ChallanAge from "@/components/documents/ChallanAge";
import ConfirmDialog from "@/components/documents/ConfirmDialog";
import { quantityProblem, rupees, shortDay } from "@/components/documents/documentWords";
import { challansApi, useLoaded } from "@/hooks/useDocuments";
import { useIsMobile } from "@/hooks/use-mobile";
import { usePermission } from "@/hooks/usePermission";
import { useToast } from "@/hooks/use-toast";
import { formatApiError, refusalWords } from "@/utils/apiError";
import { maybeBooked } from "@/utils/billIntent";
import { lineShare } from "@/utils/lineShare";
import { todayLocal } from "@/utils/localDate";
import { formatDate } from "@/utils/mockData";
import { formatRate } from "@/utils/money";
import { placeLabel } from "@/utils/taxRules";
import { cn, pluralize } from "@/utils/utils";
import type { DjangoChallan, DjangoChallanLine } from "@/types/api";

const LOCKED = "A challan can be changed until a piece is billed or comes back";
const PIECES_UNHEARD = "The answer didn't come back, so the pieces may be marked. The challan is read again to show what is on file.";
const weight = (line: Pick<DjangoChallanLine, "quantity" | "unit">) => `${Number(line.quantity).toFixed(3)} ${line.unit}`;

export default function ChallanDetail() {
  const { id = "" } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const { canCreate, canDelete } = usePermission();
  const { toast } = useToast();
  const loaded = useLoaded(() => challansApi.get(id), [id]);
  // The challan as the last action left it; a new address starts from what it loads.
  const [fresh, setFresh] = useState<DjangoChallan | null>(null);
  useEffect(() => setFresh(null), [id]);
  const challan = fresh ?? loaded.data;
  // The ticked pieces, each with its kept weight as typed (the whole piece to start).
  const [kept, setKept] = useState<Record<number, string>>({});
  const [asking, setAsking] = useState<null | "all" | "rest">(null);
  const [returnedOn, setReturnedOn] = useState(todayLocal());
  const [busy, setBusy] = useState(false);
  // `busy` is state: a second press before the page drew it got past, and sent the pieces back twice (W-16).
  const sending = useRef(false);
  // Each press's turn: a challan read again after a lost answer is shown only while no press has gone out since.
  const turns = useRef(0);
  const [deleting, setDeleting] = useState(false);
  const today = todayLocal();

  const lines = useMemo(() => challan?.lines ?? [], [challan]);
  const withBuyer = lines.filter((l) => l.state === "with_buyer");
  const settled = lines.some((l) => l.state !== "with_buyer");
  const tickedLines = withBuyer.filter((l) => kept[l.id] !== undefined);
  // What "Came back…" marks: the pieces still with the buyer that weren't ticked as kept.
  const untickedLines = withBuyer.filter((l) => kept[l.id] === undefined);
  const problems = Object.fromEntries(tickedLines.map((l) => [l.id, quantityProblem(kept[l.id], Number(l.quantity), l.unit)]));
  const keptOk = tickedLines.length > 0 && tickedLines.every((l) => !problems[l.id]);
  const keptValue = tickedLines.reduce((sum, l) => sum + (problems[l.id] ? 0 : lineShare(l, kept[l.id]).taxable), 0);

  if (!challan) {
    return (
      <div className={cn("animate-fade-in", isMobile ? "p-4" : "p-6 lg:p-8")}>
        {loaded.loading ? (
          <div className="flex items-center gap-3 text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin text-primary" /><span className="text-[13px]">Loading challan…</span></div>
        ) : (
          <div className="elevated-card rounded-2xl p-8 text-center space-y-3">
            <p className="text-[15px] font-semibold text-foreground">Challan not found</p>
            <p className="text-[12px] text-muted-foreground">{formatApiError(loaded.error, "It may have been deleted.")}</p>
            <Link to="/billing/invoice/list?tab=challans" className="premium-btn-outline text-[13px] inline-flex">All challans</Link>
          </div>
        )}
      </div>
    );
  }

  const tick = (line: DjangoChallanLine, on: boolean) =>
    setKept((k) => {
      const next = { ...k };
      if (on) next[line.id] = Number(line.quantity).toFixed(3);
      else delete next[line.id];
      return next;
    });

  const show = (after: DjangoChallan) => {
    setFresh(after);
    // A piece no longer with the buyer can't stay ticked.
    setKept((k) => Object.fromEntries(Object.entries(k).filter(([lineId]) =>
      after.lines.some((l) => String(l.id) === lineId && l.state === "with_buyer"))));
  };
  const markBack = async (body: { all?: boolean; line_ids?: number[]; returned_on: string | null }, done: string) => {
    if (sending.current) return;
    sending.current = true;
    const turn = ++turns.current;
    setBusy(true);
    try {
      show(await challansApi.returnLines(challan.id, body));
      toast({ title: done, description: `Challan ${challan.challan_number}` });
    } catch (e) {
      if (maybeBooked(e)) {
        // No answer in the time limit, or the server's own failure (review RW-5): the pieces may be marked. The challan
        // is read again to show what is on file, unless another press has gone out since; marking them again is safe.
        toast({ title: "The pieces may be marked", description: PIECES_UNHEARD, duration: 12000 });
        challansApi.get(challan.id).then((now) => { if (turns.current === turn) show(now); }).catch(() => {});
      } else toast({ title: "Couldn't mark the pieces", description: refusalWords(e, "Try again."), variant: "destructive" });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const confirmBack = () => {
    // The dialog's button stays live while the dialog fades out: a second press then ran as "Came back…" (W-16).
    if (!asking) return;
    const ids = untickedLines.map((l) => l.id);
    const day = formatDate(returnedOn);
    void (asking === "all"
      ? markBack({ all: true, returned_on: returnedOn }, `All pieces back on ${day}`)
      : markBack({ line_ids: ids, returned_on: returnedOn }, `${pluralize(ids.length, "piece")} back on ${day}`));
    setAsking(null);
  };
  const ask = (what: "all" | "rest") => { setReturnedOn(todayLocal()); setAsking(what); };
  // "Came back…" once a kept piece is ticked and another is still with the buyer.
  const restBack = busy || tickedLines.length === 0 || untickedLines.length === 0;
  const undo = (line: DjangoChallanLine) => void markBack({ line_ids: [line.id], returned_on: null }, `"${line.product_name}" is with the buyer again`);

  const makeBill = () => navigate("/billing/invoice/add", {
    state: {
      fromChallan: {
        challanId: challan.id, challanNumber: challan.challan_number,
        lines: tickedLines.map((l) => ({ id: l.id, quantity: Number(kept[l.id]).toFixed(3) })),
      },
    },
  });
  const remove = async () => {
    setDeleting(false);
    try {
      await challansApi.remove(challan.id);
      toast({ title: "Challan deleted", description: `${challan.challan_number} · ${challan.party_name}` });
      navigate("/billing/invoice/list?tab=challans");
    } catch (e) {
      toast({ title: "Couldn't delete the challan", description: formatApiError(e, "Try again."), variant: "destructive" });
    }
  };

  const open = challan.status === "open";
  const badge = (
    <span className={cn("premium-badge text-[11px]", open ? "bg-primary/12 text-primary" : "bg-secondary/50 text-muted-foreground")}>
      {open ? `Open · ${challan.with_buyer} of ${pluralize(challan.pieces, "piece")} with the buyer` : "Closed"}
    </span>
  );
  const allBack = canCreate && withBuyer.length > 0 && (
    <button type="button" onClick={() => ask("all")} disabled={busy}
      className={cn("premium-btn-primary text-[13px] disabled:opacity-50", isMobile && "w-full h-12 text-[14px]")}>
      <Undo2 className="w-4 h-4" /> All came back
    </button>
  );
  const editLink = canCreate && (settled ? (
    <span title={LOCKED} aria-disabled="true" className="premium-btn-ghost text-[13px] opacity-60 cursor-not-allowed"><Lock className="w-4 h-4" /> Edit (locked)</span>
  ) : (
    <Link to={`/billing/challan/edit/${challan.id}`} className="premium-btn-outline text-[13px] border-primary/30 text-primary"><Pencil className="w-4 h-4" /> Edit</Link>
  ));
  const deleteButton = canDelete && !settled && (
    <button type="button" onClick={() => setDeleting(true)} className="premium-btn-ghost text-[13px] text-destructive"><Trash2 className="w-4 h-4" /> Delete</button>
  );
  const placeText = challan.place_of_supply ? placeLabel(challan.place_of_supply) : `${challan.party_state || "The buyer's State"} (the buyer's)`;
  const details: Array<[string, string, string?]> = [
    ["Firm", challan.business_name],
    ["Sent to", challan.party_name, challan.party_gstin],
    ["Sent on", formatDate(challan.challan_date), challan.note],
    ["Place of supply", placeText],
    ["Bill due by", formatDate(challan.due_date), "for pieces not back (6 months)"],
  ];

  const stateCell = (line: DjangoChallanLine) => {
    if (line.state === "billed") {
      return <span className="text-success text-[13px]">Billed: <Link to={`/billing/invoice/${line.invoice}`} className="text-primary hover:underline font-semibold">bill {line.invoice_number}</Link>{line.invoice_date ? `, ${shortDay(line.invoice_date)}` : ""}</span>;
    }
    if (line.state === "returned") {
      return (
        <span className="flex items-center gap-2 text-[13px] text-muted-foreground">
          Came back {shortDay(line.returned_on)}
          {canCreate && <button type="button" onClick={() => undo(line)} disabled={busy} aria-label={`Undo: ${line.product_name} came back`} className="text-primary font-semibold hover:underline disabled:opacity-50">Undo</button>}
        </span>
      );
    }
    return <span className="text-[13px] text-foreground">With the buyer</span>;
  };
  const keptInput = (line: DjangoChallanLine, className?: string) => (
    <span className="block">
      <input type="text" inputMode="decimal" value={kept[line.id]} aria-label={`Kept weight, ${line.product_name}`}
        aria-invalid={!!problems[line.id]} onChange={(e) => setKept((k) => ({ ...k, [line.id]: e.target.value }))}
        className={cn("premium-input h-9 text-right tabular-nums", problems[line.id] && "border-destructive", className)} />
      {problems[line.id] && <span role="alert" className="block text-[11px] text-destructive mt-0.5">{problems[line.id]}</span>}
    </span>
  );
  const partNote = (line: DjangoChallanLine) => {
    const text = kept[line.id];
    if (text === undefined || problems[line.id] || Number(text) >= Number(line.quantity)) return null;
    const rest = (Math.round(Number(line.quantity) * 1000) - Math.round(Number(text) * 1000)) / 1000;
    return <span className="block text-[11px] text-warning">Part kept: the other {rest.toFixed(3)} {line.unit} stays with the buyer</span>;
  };
  const tickBox = (line: DjangoChallanLine) => canCreate && line.state === "with_buyer" && (
    <input type="checkbox" checked={kept[line.id] !== undefined} onChange={(e) => tick(line, e.target.checked)}
      aria-label={`Kept: ${line.product_name}`} className="w-4 h-4 accent-[hsl(var(--primary))]" />
  );
  // A day to come can't be a day the pieces came back (R2-F10).
  const futureBack = returnedOn > today;
  const dialog = (
    <ConfirmDialog open={!!asking} onOpenChange={(o) => !o && setAsking(null)} disabled={!returnedOn || futureBack}
      title={asking === "all" ? "All came back" : "Came back"} confirm={asking === "all" ? "Mark all back" : "Mark back"} onConfirm={confirmBack}>
      <p>
        {asking === "all"
          ? `Every piece still with ${challan.party_name} (${pluralize(withBuyer.length, "piece")}) came back.`
          : `Mark the ${pluralize(untickedLines.length, "unticked piece")} as came back from ${challan.party_name}. The ${pluralize(tickedLines.length, "ticked piece")}, kept, ${tickedLines.length === 1 ? "stays" : "stay"} with the buyer until billed.`}
        {" "}Pieces back close the challan once nothing is left with the buyer.
      </p>
      <label className="flex items-center gap-3 text-foreground">
        Came back on
        <input type="date" value={returnedOn} min={challan.challan_date} max={today} onChange={(e) => setReturnedOn(e.target.value)}
          aria-label="Came back on" aria-invalid={futureBack} className="premium-input h-10 w-auto" />
      </label>
      {futureBack && <p role="alert" className="text-destructive text-[12px]">Pieces can't come back after today.</p>}
    </ConfirmDialog>
  );
  const deleteDialog = (
    <ConfirmDialog open={deleting} onOpenChange={setDeleting} title="Delete challan?" confirm="Delete" danger onConfirm={() => void remove()}>
      <p>Delete challan <span className="font-semibold text-foreground">{challan.challan_number}</span> to {challan.party_name}? It can't be restored afterwards.</p>
    </ConfirmDialog>
  );

  // ─── Phone (board 2, right) ───
  if (isMobile) {
    return (
      <div className="pb-44 animate-fade-in">
        <div className="flex items-center gap-2 px-4 py-3 border-b border-border/40">
          <button type="button" onClick={() => navigate(-1)} aria-label="Back" className="p-2 -ml-2 rounded-lg text-muted-foreground hover:text-foreground"><ChevronLeft className="w-5 h-5" /></button>
          <h1 className="flex-1 text-[15px] font-display font-bold text-foreground font-mono truncate">{challan.challan_number}</h1>
          <Link to={`/billing/challan/${challan.id}/print`} className="text-[13px] font-semibold text-primary px-2 py-2">Print</Link>
        </div>
        <div className="p-4 space-y-3">
          <div className="elevated-card rounded-xl p-4 space-y-1.5">
            <p className="text-[15px] font-semibold text-foreground">{challan.party_name}</p>
            <p className="text-[12px] text-muted-foreground">{[challan.party_state, `sent ${shortDay(challan.challan_date)}`, challan.note].filter(Boolean).join(" · ")}</p>
            <div className="flex flex-wrap items-center gap-2 pt-1">{badge}{open && <ChallanAge challan={challan} today={today} />}</div>
            {(editLink || deleteButton) && <div className="flex gap-1 pt-1">{editLink}{deleteButton}</div>}
          </div>
          {allBack}
          <div className="space-y-2">
            {lines.map((line) => (
              <div key={line.id} className={cn("elevated-card rounded-xl p-3.5 flex items-start gap-3", kept[line.id] !== undefined && "border-primary/40")}>
                <span className="pt-0.5 w-4 shrink-0">
                  {tickBox(line) || (line.state === "billed" ? <Check className="w-4 h-4 text-success" /> : line.state === "returned" ? <Undo2 className="w-4 h-4 text-muted-foreground" /> : null)}
                </span>
                <span className="flex-1 min-w-0 space-y-1">
                  <span className="block text-[13px] font-medium text-foreground">{line.product_name}</span>
                  <span className="block text-[11px] text-muted-foreground">{weight(line)} · {rupees(line.taxable)}</span>
                  {line.state !== "with_buyer" && <span className="block">{stateCell(line)}</span>}
                  {kept[line.id] !== undefined && <span className="flex items-center gap-2 text-[12px] text-muted-foreground">kept {keptInput(line, "w-28")} {line.unit}</span>}
                  {partNote(line)}
                </span>
              </div>
            ))}
          </div>
        </div>
        {/* Just above the tab bar, as PR 3's save bars: at bottom-16 the buttons' lower edge sat under it. */}
        {canCreate && withBuyer.length > 0 && createPortal(
          <div className="fixed above-tab-bar left-0 right-0 z-40 bg-card/95 backdrop-blur-md border-t border-border/50 px-4 py-3 flex gap-2">
            <button type="button" onClick={() => ask("rest")} disabled={restBack} className="premium-btn-outline flex-1 h-11 text-[13px] disabled:opacity-50">Came back…</button>
            <button type="button" onClick={makeBill} disabled={!keptOk} className="premium-btn-outline flex-1 h-11 text-[13px] !border-primary/50 !text-primary !font-semibold disabled:opacity-50">Make bill ({tickedLines.length})</button>
          </div>,
          document.body,
        )}
        {dialog}{deleteDialog}
      </div>
    );
  }

  // ─── Desktop (board 3) ───
  return (
    <div className="p-6 lg:p-8 space-y-6 animate-fade-in">
      <Breadcrumbs items={[{ label: "Invoices", href: "/billing/invoice/list" }, { label: "Challans", href: "/billing/invoice/list?tab=challans" }, { label: challan.challan_number }]} />
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="space-y-2">
          <h1 className="text-3xl font-display font-bold text-foreground tracking-tight">Delivery challan <span className="font-mono text-primary">{challan.challan_number}</span></h1>
          <div className="flex flex-wrap items-center gap-2">
            {badge}
            <span className="text-[12px] text-muted-foreground">Goods on approval · not a sale</span>
            {open && <ChallanAge challan={challan} today={today} />}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button type="button" onClick={() => navigate(-1)} className="premium-btn-ghost text-[13px]"><ArrowLeft className="w-4 h-4" /> Back</button>
          {editLink}
          {deleteButton}
          <Link to={`/billing/challan/${challan.id}/print`} className="premium-btn-outline text-[13px]"><Printer className="w-4 h-4" /> Print challan</Link>
          {allBack}
        </div>
      </div>

      <div className="elevated-card rounded-2xl p-5 grid grid-cols-2 lg:grid-cols-5 gap-5">
        {details.map(([label, value, sub]) => (
          <div key={label} className="space-y-1 min-w-0">
            <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">{label}</p>
            <p className="text-[14px] font-medium text-foreground">{value}</p>
            {sub && <p className={cn("text-[12px] text-muted-foreground", label === "Sent to" && "font-mono")}>{sub}</p>}
          </div>
        ))}
      </div>

      <div className="elevated-card rounded-2xl overflow-x-auto">
        <table className="table-premium">
          <thead><tr>
            <th className="w-12">Kept</th><th>Piece</th><th>HSN</th><th className="text-right">Sent</th><th className="text-right w-36">Kept weight</th>
            <th className="text-right">Rate</th><th className="text-right">Value kept</th><th>State</th>
          </tr></thead>
          <tbody>
            {lines.map((line) => {
              const on = kept[line.id] !== undefined;
              return (
                <tr key={line.id} className={on ? "!bg-primary/5" : ""}>
                  <td>{tickBox(line) || (line.state === "billed" ? <Check className="w-4 h-4 text-success" /> : line.state === "returned" ? <Undo2 className="w-4 h-4 text-muted-foreground" /> : null)}</td>
                  <td><span className="text-foreground font-medium">{line.product_name}</span>{partNote(line)}</td>
                  <td className="font-mono text-[12px] text-muted-foreground">{line.hsn_code}</td>
                  <td className="text-right tabular-nums whitespace-nowrap">{weight(line)}</td>
                  {/* A billed piece shows what was kept and billed; it showed blanks (R2-F17). */}
                  <td className="text-right">{on ? keptInput(line) : line.state === "billed"
                    ? <span className="tabular-nums whitespace-nowrap text-foreground">{weight(line)}</span> : <span className="text-muted-foreground">—</span>}</td>
                  <td className="text-right tabular-nums whitespace-nowrap text-muted-foreground">{formatRate(Number(line.rate))}</td>
                  <td className="text-right tabular-nums whitespace-nowrap text-foreground">{on && !problems[line.id] ? rupees(lineShare(line, kept[line.id]).taxable)
                    : line.state === "billed" ? rupees(line.taxable) : "—"}</td>
                  <td>{stateCell(line)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {canCreate && withBuyer.length > 0 && (
          <div className="px-5 py-3.5 border-t border-border/40 flex flex-wrap items-center gap-3">
            <span className="flex-1 text-[13px] text-muted-foreground">
              {tickedLines.length
                ? <>{pluralize(tickedLines.length, "piece")} ticked · <b className="text-foreground">{rupees(keptValue)}</b> before tax{untickedLines.length > 0 && ` · Came back… marks the other ${untickedLines.length}`}</>
                : "Tick the pieces kept. Came back… then marks the others back."}
            </span>
            <button type="button" onClick={() => ask("rest")} disabled={restBack} className="premium-btn-outline text-[13px] disabled:opacity-50">Came back…</button>
            <button type="button" onClick={makeBill} disabled={!keptOk} className="premium-btn-outline text-[13px] !border-primary/50 !text-primary !font-semibold disabled:opacity-50">Make bill for kept pieces →</button>
          </div>
        )}
      </div>
      {dialog}{deleteDialog}
    </div>
  );
}
