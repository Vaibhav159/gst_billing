/**
 * A credit note against a sale (board 4): goods that came back after the bill. Each of the bill's lines takes what
 * came back of it (0 to start, at most what was billed less earlier notes); its value and tax are the bill line's,
 * pro rata, to the paisa (utils/lineShare, the server's line_share), and the note's total is rounded to the rupee
 * as the bill's was. Review & save opens the bill form's review look; the server's refusals show as they come.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Loader2, Save, Undo2, X } from "lucide-react";
import Breadcrumbs from "@/components/Breadcrumbs";
import UnsavedChangesDialog from "@/components/UnsavedChangesDialog";
import { monthName } from "@/components/documents/documentWords";
import { creditNotesApi, useLoaded, type CreditNoteBody } from "@/hooks/useDocuments";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { useIsMobile } from "@/hooks/use-mobile";
import { usePermission } from "@/hooks/usePermission";
import { useToast } from "@/hooks/use-toast";
import { useUnsavedChanges } from "@/hooks/useUnsavedChanges";
import api from "@/utils/api";
import { formatApiError, refusalWords } from "@/utils/apiError";
import { dayWords, derivedKey, maybeBooked, newIntentKey } from "@/utils/billIntent";
import { rateToPercent } from "@/utils/gstRate";
import { hasGstin } from "@/utils/gstin";
import { lineShare, type Share } from "@/utils/lineShare";
import { todayLocal } from "@/utils/localDate";
import { formatDate } from "@/utils/mockData";
import { formatMoney, formatRate, formatRoundOff, roundedBill, roundOffLabel } from "@/utils/money";
import { gstr1Of } from "@/utils/taxRules";
import { cn } from "@/utils/utils";
import type { CreditNoteOnFile, DjangoBusiness, DjangoCreditNote, DjangoInvoice, DjangoLineItem } from "@/types/api";

const NUMBER_LIMIT = 16; // Rule 53(1A)
const thou = (n: string | number | undefined) => Math.round((Number(n) || 0) * 1000);

/**
 * Why the last Confirm & Save opened no note: a refusal, an answer that never came, a note on file for these pieces, or
 * this form's own first note on file under its key, which isn't what the form holds (CHECK-2's 10.4).
 */
type Trouble =
  | { kind: "refused" | "lost" | "duplicate"; words: string; existing?: CreditNoteOnFile }
  // `look`: Save this as a new note's look-up of the note (the review's FC-2), on its way or answered.
  | { kind: "onFile"; note: DjangoCreditNote; look?: "asking" | "onFile" | "unchecked" };

/**
 * Whether the note on file under this form's key isn't what the form sent again (CHECK-2's 10.4, 10.8's DR2-2): its
 * date, the typed number, the line count, each line's piece and quantity to the thousandth, and the total to the
 * paisa. A field missing on either side differs. A number the form only suggested isn't compared: the server numbers
 * a note sent without one.
 */
function noteDiffers(note: DjangoCreditNote, sent: CreditNoteBody, total: number): boolean {
  const paise = (n: unknown) => (n == null || n === "" ? NaN : Math.round(Number(n) * 100));
  const lines = Array.isArray(note.lines) ? note.lines : null;
  return !note.note_date || note.note_date !== sent.note_date
    || (sent.note_number !== undefined && note.note_number !== sent.note_number)
    || !lines || lines.length !== sent.lines.length
    || sent.lines.some((line) => {
      const on = lines.find((l) => l.source_line_id === line.source_line_id);
      return !on || on.quantity == null || on.quantity === "" || thou(on.quantity) !== thou(line.quantity);
    })
    || !(paise(note.total_amount) === paise(total));
}

/** 10.4's words: the note on file is this form's own first save, never "another note" (10.8's DR2-4). */
function onFileWords(note: DjangoCreditNote, holds: { date: string; total: number }): string {
  const of = note.note_date ? ` of ${dayWords(note.note_date)}` : "";
  const worth = note.total_amount == null || note.total_amount === "" ? "" : `, ${formatMoney(Number(note.total_amount))},`;
  return `Credit note ${note.note_number}${of}${worth} is on file from this form's first save. This form holds `
    + `${holds.date ? `${dayWords(holds.date)}, ` : ""}${formatMoney(holds.total)}, which isn't on it. A note isn't edited: to correct it, delete ${note.note_number} on its `
    + "page, then save this as a new note.";
}

/** What came back of a line, read: its share, or the problem with what was typed. */
function readBack(text: string, left: number, unit: string): { share?: number; problem: string } {
  const value = text.trim();
  if (value === "" || /^0*\.?0*$/.test(value)) return { problem: "" };
  if (!/^\d*(\.\d{0,3})?$/.test(value)) return { problem: "A number, to 3 decimals at most." };
  if (thou(value) > left) return { problem: `At most ${(left / 1000).toFixed(3)} ${unit} can come back.` };
  return { share: thou(value), problem: "" };
}

export default function CreditNoteForm() {
  const { id = "" } = useParams<{ id: string }>();
  const isMobile = useIsMobile();
  const { canCreate } = usePermission();
  const { toast } = useToast();
  const bill = useLoaded(async () => (await api.get<DjangoInvoice>(`invoices/${id}/`)).data, [id]);
  const earlier = useLoaded(() => creditNotesApi.list({ invoice: id, page_size: 500 }), [id]);
  const inv = bill.data;

  const [date, setDate] = useState(todayLocal());
  const [number, setNumber] = useState("");
  const typed = useRef(false);
  // The next number asked again for the review (the re-walk's RW-6), and which ask is the latest.
  const [asking, setAsking] = useState(false);
  const askTurn = useRef(0);
  // A save of this note went unanswered (the scoped review's FV-5): it may be on file under the number asked before, so
  // the review, reopened, names that one and doesn't ask again. A refusal of a resend clears it: the server answers a
  // key on file with its note, so a refusal saved nothing; a throttle's 429, before the create, doesn't tell.
  const mayBeOnFile = useRef(false);
  const [back, setBack] = useState<Record<number, string>>({});
  const [reviewing, setReviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  // One key for this opening of the form, sent with every save of its note (W-3: a lost answer, then Confirm & Save
  // again, made the note twice). The server books a key once and answers a second send with the note on file. It never
  // leaves the form, so a note on file under it is this form's own first save: the form leaves for it when it holds
  // what the form sent, and stays, Save off, when it doesn't (CHECK-2's 10.4). Save this as a new note derives the next.
  const intentKey = useRef("");
  if (!intentKey.current) intentKey.current = newIntentKey();
  // Which press of Save this as a new note is the latest: an older look-up's answer is let go.
  const lookTurn = useRef(0);
  const reviewRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useDialogFocus(reviewing, reviewRef, confirmRef);
  useEscapeKey(reviewing && !saving, () => setReviewing(false));
  // Typed "came back" weights ask before any way off the page, as the bill form's lines do (R2-F15).
  const { blocker, leave } = useUnsavedChanges(Object.values(back).some((v) => Number(v) > 0) && !saving);
  // Back with the review open closes it, as on the bill form.
  useEffect(() => {
    if (blocker.state === "blocked" && reviewing && !saving) {
      blocker.reset();
      setReviewing(false);
    }
  }, [blocker, reviewing, saving]);

  // The firm's next number for the note's date, asked again when the date moves; a typed one stands.
  const business = inv ? String(typeof inv.business === "object" ? inv.business.id : inv.business) : "";
  // The firm's State, for the table the note files in (R1-F18): a B2CL bill's note is CDNUR.
  const firm = useLoaded(async () => (await api.get<DjangoBusiness>(`businesses/${business}/`)).data, [business], !!business);
  useEffect(() => {
    if (!business || !date || typed.current) return;
    let live = true;
    // A turn of its own, so the latest ask wins: an older answer after the review's ask named another number (FV-5).
    const turn = ++askTurn.current;
    creditNotesApi.nextNumber(business, date)
      .then((n) => { if (live && turn === askTurn.current && !typed.current) setNumber(n); })
      .catch(() => {})
      .finally(() => { if (live && turn === askTurn.current) setAsking(false); });
    return () => { live = false; };
  }, [business, date]);

  // What earlier notes took of each line, in thousandths.
  const taken = useMemo(() => {
    const map = new Map<number, number>();
    for (const note of earlier.data?.results ?? []) {
      for (const line of note.lines ?? []) {
        if (line.source_line_id != null) map.set(line.source_line_id, (map.get(line.source_line_id) ?? 0) + thou(line.quantity));
      }
    }
    return map;
  }, [earlier.data]);

  const lines = inv?.line_items ?? [];
  const rows = lines.map((line) => {
    const before = taken.get(line.id) ?? 0;
    const left = Math.max(0, thou(line.quantity) - before);
    const read = readBack(back[line.id] ?? "0", left, line.unit || "");
    const share: Share | null = read.share ? lineShare({ ...line, unit: line.unit || "" }, read.share / 1000) : null;
    return { line, before, left, problem: read.problem, share, quantity: read.share ? (read.share / 1000).toFixed(3) : "" };
  });
  const chosen = rows.filter((r) => r.share);
  const sum = (pick: (s: Share) => number) => chosen.reduce((n, r) => n + thou(pick(r.share!)), 0) / 1000;
  const taxable = sum((s) => s.taxable), cgst = sum((s) => s.cgst), sgst = sum((s) => s.sgst), igst = sum((s) => s.igst);
  const { roundOff, total } = roundedBill(chosen.map((r) => r.share!.amount));
  const igstBill = lines.some((l) => Number(l.igst) > 0);
  const tax = (thou(cgst) + thou(sgst) + thou(igst)) / 1000;
  const problems = rows.some((r) => r.problem);
  const numberProblem = number.trim().length > NUMBER_LIMIT ? `At most ${NUMBER_LIMIT} characters (Rule 53(1A)).` : "";
  // A year typo filed the note in a month to come (R2-F10); the server refuses it too.
  const today = todayLocal();
  const dateProblem = date > today ? "A credit note can't be dated after today." : "";
  const ready = chosen.length > 0 && !problems && !numberProblem && !!date && !dateProblem;

  if (!inv) {
    return (
      <div className={cn("animate-fade-in", isMobile ? "p-4" : "p-6 lg:p-8")}>
        {bill.loading ? (
          <div className="flex items-center gap-3 text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin text-primary" /><span className="text-[13px]">Loading the bill…</span></div>
        ) : (
          <div className="elevated-card rounded-2xl p-8 text-center space-y-3">
            <p className="text-[15px] font-semibold text-foreground">Bill not found</p>
            <p className="text-[12px] text-muted-foreground">{formatApiError(bill.error, "It may have been deleted.")}</p>
            <Link to="/billing/invoice/list" className="premium-btn-outline text-[13px] inline-flex">All invoices</Link>
          </div>
        )}
      </div>
    );
  }
  const sale = (inv.type_of_invoice || "").toLowerCase() === "outward";
  const party = inv.party_name || inv.customer_name || "";
  const gstin = inv.party_gstin || "";
  const billUrl = `/billing/invoice/${inv.id}`;
  if (!sale || !canCreate) {
    return (
      <div className={cn("animate-fade-in", isMobile ? "p-4" : "p-6 lg:p-8")}>
        <div className="elevated-card rounded-2xl p-8 text-center space-y-3">
          <p className="text-[15px] font-semibold text-foreground">{sale ? "Only editors and admins make credit notes" : "A credit note is made against a sale"}</p>
          <Link to={billUrl} className="premium-btn-outline text-[13px] inline-flex"><ArrowLeft className="w-4 h-4" /> Back to bill {inv.invoice_number}</Link>
        </div>
      </div>
    );
  }

  // The number the note will get, asked again as the review opens, and after a refusal it stays open on (the re-walk's
  // RW-6): another tab may have taken the one read when the form opened, and the review named that tab's note. "The
  // next number" until the answer comes; a typed one stands.
  const askNumber = () => {
    if (typed.current || !business || !date || mayBeOnFile.current) return;
    const turn = ++askTurn.current;
    setAsking(true);
    creditNotesApi.nextNumber(business, date)
      .then((n) => { if (turn === askTurn.current && !typed.current) setNumber(n); })
      .catch(() => {})
      .finally(() => { if (turn === askTurn.current) setAsking(false); });
  };

  // What the form would send now, for Confirm & Save and for the note on file's test (the review's FC-14).
  const sentNow = (override = false): CreditNoteBody => ({
    invoice: inv.id, note_date: date, ...(typed.current && number.trim() ? { note_number: number.trim() } : {}),
    lines: chosen.map((r) => ({ source_line_id: r.line.id, quantity: r.quantity })),
    intent_key: intentKey.current, ...(override ? { override_warnings: true } : {}),
  });
  // The note on file named, and Save off, only while the form doesn't hold it (FC-14): weights put back to CN's, the
  // next Confirm & Save is answered with CN, "already saved".
  const onFile = trouble?.kind === "onFile" && noteDiffers(trouble.note, sentNow(), total) ? trouble : null;

  // 10.4's other way, a link (10.8's DR2-4): CN deleted on its page, this typing is saved as a new note under a key
  // derived from this one. The review closes, so booking it takes the review again and Confirm & Save. A typed number
  // that was CN's is asked for afresh, as is one only suggested.
  // CN is looked up first (the review's FC-2): under K-n a changed weight is a new return to the server, not CN's
  // pieces again, so with CN still on file the return was credited twice. Gone (a 404): K-n. On file, or not checked:
  // said, and the key and the form stay. Only the latest press's answer counts, so two presses move the key once.
  const saveAsNewIfGone = (note: DjangoCreditNote) => {
    const turn = ++lookTurn.current;
    const mark = (look: "asking" | "onFile" | "unchecked") =>
      setTrouble((t) => (t?.kind === "onFile" && t.note.id === note.id ? { ...t, look } : t));
    mark("asking");
    creditNotesApi.get(note.id).then(
      () => { if (turn === lookTurn.current) mark("onFile"); },
      (e) => {
        if (turn !== lookTurn.current) return;
        if ((e as { response?: { status?: number } } | null)?.response?.status !== 404) mark("unchecked");
        else saveAsNew(note);
      },
    );
  };
  const saveAsNew = (note: DjangoCreditNote) => {
    intentKey.current = derivedKey(intentKey.current, "n");
    mayBeOnFile.current = false;
    if (typed.current && number.trim() === note.note_number) {
      typed.current = false;
      setNumber("");
    }
    setTrouble(null);
    setReviewing(false);
    askNumber();
  };

  const save = async () => {
    // Off for this key while its note on file isn't what the form holds (10.4): only Save this as a new note moves on.
    if (saving || onFile) return;
    // "Record it anyway": the person's own press, on the server naming a note that credits these pieces (W-3, two tabs).
    const override = trouble?.kind === "duplicate";
    setSaving(true);
    setTrouble(null);
    const body = sentNow(override);
    try {
      const note = await creditNotesApi.create(body);
      // A second send of this note, the first one's answer lost: nothing was made. The note on file is this form's own
      // first save (CHECK-2's 10.4). Not what the form sent: nothing is dropped, the form stays as typed, and Save is
      // off for this key; the note is named beside what the form holds.
      if (note.already_booked && noteDiffers(note, body, total)) {
        mayBeOnFile.current = true;
        setTrouble({ kind: "onFile", note });
        toast({ title: `Credit note not saved: ${note.note_number} is on file`, description: onFileWords(note, { date, total }), variant: "destructive" });
        setSaving(false);
        return;
      }
      // What the form sent: the note on file opens, as before.
      toast(note.already_booked
        ? { title: "Credit note already saved", description: `${note.detail || `${note.note_number} against bill ${inv.invoice_number}`}`, duration: 12000 }
        : { title: "Credit note saved", description: `${note.note_number} against bill ${inv.invoice_number}` });
      leave(`/billing/credit-note/${note.id}`);
    } catch (e) {
      const answer = (e as { response?: { status?: number; data?: { error?: unknown; existing?: CreditNoteOnFile } } } | null)?.response;
      // No answer, or the server's or its proxy's own failure, may have saved it: the same key makes Confirm & Save
      // again safe. A refusal (4xx) saved nothing.
      const lost = maybeBooked(e);
      if (lost) mayBeOnFile.current = true;
      else if (answer?.status !== 429) mayBeOnFile.current = false;
      const duplicate = answer?.status === 409 && answer.data?.error === "duplicate_credit_note";
      const words = lost
        ? "The answer didn't come back, so the note may be saved. Confirm & Save again: it won't be saved twice."
        : refusalWords(e, "Could not save the credit note.");
      setTrouble({ kind: lost ? "lost" : duplicate ? "duplicate" : "refused", words, existing: duplicate ? answer.data?.existing : undefined });
      toast(lost
        ? { title: "Credit note may be saved", description: words }
        : { title: "Credit note not saved", description: words, variant: "destructive" });
      // Refused, nothing was saved: the next save is numbered afresh. Lost, the number asked may be this note's own.
      if (!lost) askNumber();
      setSaving(false);
    }
  };

  const month = monthName(date);
  // The table the server files it in (gstr1.note_table): by the bill's own, its party as on the bill. Until the firm
  // loads, or if it can't, the bill's IGST stands for another State.
  const table = firm.data
    ? gstr1Of({ placeOfSupply: inv.place_of_supply, total: Number(inv.total_amount) || 0 }, { gst_number: gstin, state_name: inv.party_state }, firm.data).table
    : hasGstin(gstin) ? "B2B" : igstBill && Number(inv.total_amount) > 100000 ? "B2CL" : "B2CS";
  const returns = {
    B2B: `GSTR-1 for ${month}, as a credit note to a registered buyer (CDNR).`,
    B2CL: `GSTR-1 for ${month}, as a credit note to an unregistered buyer, against a B2CL bill (CDNUR).`,
    B2CS: `GSTR-1 for ${month}, against the sales to unregistered buyers (B2CS).`,
  }[table];
  // From 1 Oct 2025 a registered buyer's note lowers the tax only once they accept it (s.34(2) proviso; R1-F16).
  const ims = table === "B2B" ? " The buyer must accept this note on the GST portal (IMS), or the tax comes back." : "";
  const heads = (s: Pick<Share, "cgst" | "sgst" | "igst">) => (igstBill ? formatMoney(s.igst) : `${formatMoney(s.cgst)} + ${formatMoney(s.sgst)}`);
  const lineName = (line: DjangoLineItem) => line.product_name || line.item_name || "Item";
  const backInput = (r: (typeof rows)[number], className?: string) => (
    <span className="block">
      <input type="text" inputMode="decimal" value={back[r.line.id] ?? "0"} aria-label={`Came back, ${lineName(r.line)}`}
        aria-invalid={!!r.problem} onFocus={(e) => e.target.select()}
        onChange={(e) => setBack((b) => ({ ...b, [r.line.id]: e.target.value }))}
        className={cn("premium-input h-9 text-right tabular-nums", r.problem && "border-destructive", className)} />
      {r.problem && <span role="alert" className="block text-[11px] text-destructive mt-0.5 text-right">{r.problem}</span>}
    </span>
  );
  const billed = (r: (typeof rows)[number]) => (
    <>
      {(thou(r.line.quantity) / 1000).toFixed(3)} {r.line.unit}
      {r.before > 0 && <span className="block text-[11px] text-muted-foreground">{(r.before / 1000).toFixed(3)} on earlier notes</span>}
    </>
  );

  const fields = (
    <div className={cn("grid gap-4", isMobile ? "grid-cols-1" : "grid-cols-2")}>
      <label className="space-y-1.5 text-[12px] font-semibold text-muted-foreground">
        Credit note no.
        <input type="text" value={number} maxLength={NUMBER_LIMIT} aria-invalid={!!numberProblem}
          onChange={(e) => { typed.current = true; setNumber(e.target.value); }}
          className="premium-input font-mono text-foreground" placeholder="The next number" />
        {numberProblem && <span role="alert" className="block text-[11px] text-destructive font-normal">{numberProblem}</span>}
      </label>
      <div className="space-y-1.5">
        <label className="block space-y-1.5 text-[12px] font-semibold text-muted-foreground">
          Date
          <input type="date" value={date} min={inv.invoice_date} max={today} aria-invalid={!!dateProblem}
            onChange={(e) => setDate(e.target.value)} className={cn("premium-input text-foreground", dateProblem && "border-destructive")} />
        </label>
        {dateProblem && <span role="alert" className="block text-[11px] text-destructive">{dateProblem}</span>}
      </div>
      <div className="space-y-1.5 text-[12px] font-semibold text-muted-foreground">
        Party
        <p className="h-10 flex items-center px-4 rounded-xl bg-secondary/30 text-[13px] font-medium text-foreground truncate">{[party, gstin].filter(Boolean).join(" · ")}</p>
      </div>
      <div className="space-y-1.5 text-[12px] font-semibold text-muted-foreground">
        Reason
        <p className="h-10 flex items-center px-4 rounded-xl bg-secondary/30 text-[13px] font-medium text-foreground">Goods returned</p>
      </div>
    </div>
  );

  const lineList = isMobile ? (
    <div className="divide-y divide-border/30">
      {rows.map((r) => (
        <div key={r.line.id} className="py-3 space-y-2">
          <div>
            <p className="text-[13px] font-semibold text-foreground">{lineName(r.line)}</p>
            <p className="text-[11px] text-muted-foreground">HSN {r.line.hsn_code} · {formatRate(Number(r.line.rate))} / {r.line.unit} · billed {billed(r)}</p>
          </div>
          <div className="flex items-center gap-3 text-[12px] text-muted-foreground">
            <span className="shrink-0">Came back</span>{backInput(r, "w-28")}
            <span className="ml-auto text-foreground font-semibold tabular-nums">{r.share ? formatMoney(r.share.amount) : "—"}</span>
          </div>
        </div>
      ))}
    </div>
  ) : (
    <table className="table-premium">
      <thead><tr>
        {/* Room for the piece's HSN, rate and GST on one line at 1280 (R2-F17): it wrapped over three. */}
        <th className="min-w-[16rem]">Piece on the bill</th><th className="text-right">Billed</th><th className="text-right w-36">Came back</th>
        <th className="text-right">Taxable</th><th className="text-right">{igstBill ? "IGST" : "CGST + SGST"}</th><th className="text-right">Amount</th>
      </tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.line.id}>
            <td>
              <span className="block text-foreground font-medium">{lineName(r.line)}</span>
              <span className="block text-[11px] text-muted-foreground whitespace-nowrap">HSN {r.line.hsn_code} · {formatRate(Number(r.line.rate))} / {r.line.unit} · {rateToPercent(r.line.gst_tax_rate)}%</span>
            </td>
            <td className="text-right tabular-nums whitespace-nowrap">{billed(r)}</td>
            <td className="text-right">{backInput(r)}</td>
            <td className="text-right tabular-nums whitespace-nowrap">{r.share ? formatMoney(r.share.taxable) : "—"}</td>
            <td className="text-right tabular-nums whitespace-nowrap text-muted-foreground">{r.share ? heads(r.share) : "—"}</td>
            <td className="text-right tabular-nums whitespace-nowrap font-semibold text-foreground">{r.share ? formatMoney(r.share.amount) : "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  const totals = (
    <div className="space-y-2 text-[13px] tabular-nums">
      <div className="flex justify-between"><span className="text-muted-foreground">Taxable value</span><span>{formatMoney(taxable)}</span></div>
      {igstBill ? (
        <div className="flex justify-between"><span className="text-muted-foreground">IGST</span><span>{formatMoney(igst)}</span></div>
      ) : (
        <>
          <div className="flex justify-between"><span className="text-muted-foreground">CGST</span><span>{formatMoney(cgst)}</span></div>
          <div className="flex justify-between"><span className="text-muted-foreground">SGST</span><span>{formatMoney(sgst)}</span></div>
        </>
      )}
      {roundOff !== 0 && <div className="flex justify-between"><span className="text-muted-foreground">{roundOffLabel(roundOff)}</span><span>{formatRoundOff(roundOff)}</span></div>}
      <div className="flex justify-between items-baseline pt-2 border-t border-border/40">
        <span className="font-semibold">Credited</span>
        <span className="text-xl font-display font-bold text-primary">{formatMoney(total)}</span>
      </div>
    </div>
  );

  const summary = (
    <div className="space-y-4">
      <div className="elevated-card rounded-2xl p-5 space-y-3">
        <h2 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">Credit</h2>
        {totals}
      </div>
      <div className="elevated-card rounded-2xl p-5 space-y-2">
        <h2 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">In the returns</h2>
        <p className="text-[13px] text-foreground leading-relaxed">
          {returns} {month.split(" ")[0]}'s output tax goes down by {formatMoney(tax)}; the CA's Excel lists it on a Credit Notes sheet.{ims}
        </p>
      </div>
      <div className="flex gap-2">
        <Link to={billUrl} className="premium-btn-ghost flex-1 text-[13px]">Cancel</Link>
        {/* A note on file stays named, Save off, while the form doesn't hold it, or until Save this as a new note (10.4). */}
        <button type="button" onClick={() => { setTrouble((t) => (t?.kind === "onFile" ? t : null)); setReviewing(true); askNumber(); }} disabled={!ready}
          className="premium-btn-primary flex-1 text-[13px] disabled:opacity-50 disabled:cursor-not-allowed">Review &amp; save</button>
      </div>
    </div>
  );

  return (
    <div className={cn("space-y-6 animate-fade-in", isMobile ? "p-4 pb-28" : "p-6 lg:p-8")}>
      {!isMobile && <Breadcrumbs items={[{ label: "Invoices", href: "/billing/invoice/list" }, { label: inv.invoice_number, href: billUrl }, { label: "Credit note" }]} />}
      <div className="flex items-center gap-3">
        <div className={cn("rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0", isMobile ? "w-11 h-11" : "w-14 h-14")}>
          <Undo2 className={cn("text-primary", isMobile ? "w-5 h-5" : "w-6 h-6")} />
        </div>
        <div>
          <h1 className={cn("font-display font-bold text-foreground tracking-tight", isMobile ? "text-xl" : "text-3xl")}>Credit note against bill {inv.invoice_number}</h1>
          <p className="text-[13px] text-muted-foreground mt-0.5">For goods that came back. Value and tax follow the bill's lines: same rate, same tax heads.</p>
        </div>
      </div>
      <div className={cn("grid gap-6", isMobile ? "grid-cols-1" : "grid-cols-1 lg:grid-cols-3")}>
        <div className={cn("space-y-5", !isMobile && "lg:col-span-2")}>
          <div className="elevated-card rounded-2xl p-5">{fields}</div>
          <div className={cn("elevated-card rounded-2xl overflow-x-auto", isMobile && "px-4")}>{lineList}</div>
        </div>
        {summary}
      </div>
      {!reviewing && <UnsavedChangesDialog blocker={blocker} />}

      {reviewing && createPortal(
        <div role="dialog" aria-modal="true" aria-label="Review credit note before saving"
          className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-4"
          // Not the second click of a double-click on Review & save, which lands here, as on the bill form (W-20).
          onClick={(e) => !saving && e.detail < 2 && setReviewing(false)}>
          <div ref={reviewRef} onClick={(e) => e.stopPropagation()}
            className="bg-card border border-border/60 w-full sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl shadow-xl">
            <div className="px-5 py-4 border-b border-border/40 flex items-center justify-between">
              <div>
                <h2 className="text-[15px] font-display font-bold">Review &amp; confirm</h2>
                <p className="text-[11px] text-muted-foreground">Credit note · {(!asking && number) || "the next number"} · {party} · against bill {inv.invoice_number}</p>
              </div>
              <button onClick={() => setReviewing(false)} disabled={saving} aria-label="Go back" className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary/50"><X className="w-4 h-4" /></button>
            </div>
            <div className="px-5 py-3 space-y-2">
              {chosen.map((r) => (
                <div key={r.line.id} className="py-2 border-b border-border/20 last:border-b-0">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[13px] font-medium truncate">{lineName(r.line)}</span>
                    <span className="text-[13px] font-semibold tabular-nums whitespace-nowrap">{formatMoney(r.share!.amount)}</span>
                  </div>
                  <p className="text-[11px] text-muted-foreground tabular-nums">
                    {r.quantity} {r.line.unit} back × {formatRate(Number(r.line.rate))} = {formatMoney(r.share!.taxable)} · tax {heads(r.share!)}
                  </p>
                </div>
              ))}
            </div>
            <div className="px-5 py-3 bg-secondary/20 space-y-1.5 text-[13px]">
              <div className="flex justify-between"><span className="text-muted-foreground">Date</span><span>{formatDate(date)}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Reason</span><span>Goods returned</span></div>
              {totals}
            </div>
            {onFile ? (
              <div role="alert" className="mx-5 mt-4 px-3 py-2 rounded-lg text-[12px] space-y-2 bg-destructive/10 text-destructive">
                <p>{onFileWords(onFile.note, { date, total })}</p>
                {/* Its only button, in a tab of its own: the weights typed here stay as they are. */}
                <Link to={`/billing/credit-note/${onFile.note.id}`} target="_blank" rel="noopener"
                  className={cn("premium-btn-outline !px-3 text-[12px] w-fit", isMobile ? "!h-11" : "!h-9")}>
                  Open credit note {onFile.note.note_number}
                </Link>
                <p className="text-muted-foreground">
                  Deleted {onFile.note.note_number} on its page?{" "}
                  <button type="button" onClick={() => saveAsNewIfGone(onFile.note)} className="font-semibold text-primary hover:underline">Save this as a new note</button>
                </p>
                {onFile.look === "asking" && <p className="text-muted-foreground">Checking whether {onFile.note.note_number} is still on file…</p>}
                {onFile.look === "onFile" && <p className="font-semibold">Credit note {onFile.note.note_number} is still on file: delete it on its page first.</p>}
                {onFile.look === "unchecked" && <p className="font-semibold">It couldn't be checked just now: try again.</p>}
              </div>
            ) : trouble && trouble.kind !== "onFile" && (
              <div role="alert" className={cn("mx-5 mt-4 px-3 py-2 rounded-lg text-[12px] space-y-1",
                trouble.kind === "lost" ? "bg-warning/10 text-warning" : "bg-destructive/10 text-destructive")}>
                <p>{trouble.words}</p>
                {/* In a tab of its own: the weights typed here stay as they are. */}
                {trouble.existing && (
                  <Link to={`/billing/credit-note/${trouble.existing.id}`} target="_blank" rel="noopener" className="inline-block font-semibold text-primary hover:underline">
                    Open {trouble.existing.note_number}
                  </Link>
                )}
              </div>
            )}
            <div className="px-5 py-4 flex items-center gap-2">
              <button onClick={() => setReviewing(false)} disabled={saving} className="premium-btn-ghost flex-1 h-11 text-[13px] disabled:opacity-50">Go back</button>
              <button ref={confirmRef} onClick={() => void save()} disabled={saving || !!onFile}
                onKeyDown={(e) => { if (e.key === "Enter" && e.repeat) e.preventDefault(); }}
                className="premium-btn-primary flex-1 h-11 text-[13px] disabled:opacity-50 disabled:cursor-not-allowed">
                <Save className="w-4 h-4" /> {saving ? "Saving…" : trouble?.kind === "duplicate" ? "Record it anyway" : "Confirm & Save"}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
