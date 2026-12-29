/**
 * A credit note's page: its number and date, the bill it is against, the party, the lines and the totals, with Print
 * and, for an admin, Delete (the server refuses one in a filed month). A note isn't edited: it is deleted and made
 * again.
 */
import { useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Loader2, Printer, Trash2, Undo2 } from "lucide-react";
import Breadcrumbs from "@/components/Breadcrumbs";
import ConfirmDialog from "@/components/documents/ConfirmDialog";
import { creditNotesApi, useLoaded } from "@/hooks/useDocuments";
import { useIsMobile } from "@/hooks/use-mobile";
import { usePermission } from "@/hooks/usePermission";
import { useToast } from "@/hooks/use-toast";
import { formatApiError } from "@/utils/apiError";
import { rateToPercent } from "@/utils/gstRate";
import { formatDate } from "@/utils/mockData";
import { formatMoney, formatRate, formatRoundOff, roundOffLabel } from "@/utils/money";
import { placeLabel } from "@/utils/taxRules";
import { cn } from "@/utils/utils";

export default function CreditNoteDetail() {
  const { id = "" } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const { canDelete } = usePermission();
  const { toast } = useToast();
  const loaded = useLoaded(() => creditNotesApi.get(id), [id]);
  const [deleting, setDeleting] = useState(false);
  const note = loaded.data;

  if (!note) {
    return (
      <div className={cn("animate-fade-in", isMobile ? "p-4" : "p-6 lg:p-8")}>
        {loaded.loading ? (
          <div className="flex items-center gap-3 text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin text-primary" /><span className="text-[13px]">Loading credit note…</span></div>
        ) : (
          <div className="elevated-card rounded-2xl p-8 text-center space-y-3">
            <p className="text-[15px] font-semibold text-foreground">Credit note not found</p>
            <p className="text-[12px] text-muted-foreground">{formatApiError(loaded.error, "It may have been deleted.")}</p>
            <Link to="/billing/invoice/list?tab=credit-notes" className="premium-btn-outline text-[13px] inline-flex">All credit notes</Link>
          </div>
        )}
      </div>
    );
  }

  const igst = note.lines.some((l) => Number(l.igst) > 0);
  const roundOff = Number(note.round_off) || 0;
  const billUrl = `/billing/invoice/${note.invoice}`;
  const printUrl = `/billing/credit-note/${note.id}/print`;
  const remove = async () => {
    setDeleting(false);
    try {
      await creditNotesApi.remove(note.id);
      toast({ title: "Credit note deleted", description: `${note.note_number} · ${note.party_name}` });
      navigate(billUrl);
    } catch (e) {
      toast({ title: "Couldn't delete the credit note", description: formatApiError(e, "Try again."), variant: "destructive" });
    }
  };
  const heads = (l: { cgst: string; sgst: string; igst: string }) =>
    igst ? formatMoney(Number(l.igst)) : `${formatMoney(Number(l.cgst))} + ${formatMoney(Number(l.sgst))}`;
  const details: Array<[string, ReactNode]> = [
    ["Date", formatDate(note.note_date)],
    ["Against bill", <Link key="bill" to={billUrl} className="text-primary hover:underline">{note.invoice_number}, {formatDate(note.invoice_date)}</Link>],
    ["Party", <>{note.party_name}{note.party_gstin && <span className="block text-[12px] font-mono text-muted-foreground">{note.party_gstin}</span>}</>],
    ["Firm", note.business_name],
    ["Reason", "Goods returned"],
    ...(note.place_of_supply ? [["Place of supply", placeLabel(note.place_of_supply)] as [string, string]] : []),
  ];

  return (
    <div className={cn("space-y-6 animate-fade-in", isMobile ? "p-4 pb-28" : "p-6 lg:p-8")}>
      {!isMobile && <Breadcrumbs items={[{ label: "Invoices", href: "/billing/invoice/list" }, { label: "Credit notes", href: "/billing/invoice/list?tab=credit-notes" }, { label: note.note_number }]} />}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className={cn("rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0", isMobile ? "w-11 h-11" : "w-14 h-14")}>
            <Undo2 className={cn("text-primary", isMobile ? "w-5 h-5" : "w-6 h-6")} />
          </div>
          <div>
            <h1 className={cn("font-display font-bold text-foreground tracking-tight", isMobile ? "text-xl" : "text-3xl")}>Credit note <span className="font-mono text-primary">{note.note_number}</span></h1>
            <p className="text-[13px] text-muted-foreground mt-0.5">Goods returned · against bill {note.invoice_number}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {!isMobile && <button type="button" onClick={() => navigate(-1)} className="premium-btn-ghost text-[13px]"><ArrowLeft className="w-4 h-4" /> Back</button>}
          {canDelete && <button type="button" onClick={() => setDeleting(true)} className="premium-btn-ghost text-[13px] text-destructive"><Trash2 className="w-4 h-4" /> Delete</button>}
          <Link to={printUrl} className="premium-btn-primary text-[13px]"><Printer className="w-4 h-4" /> Print</Link>
        </div>
      </div>

      <div className={cn("elevated-card rounded-2xl p-5 grid gap-5", isMobile ? "grid-cols-2" : "grid-cols-3 lg:grid-cols-6")}>
        {details.map(([label, value]) => (
          <div key={label} className="space-y-1 min-w-0">
            <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">{label}</p>
            <div className="text-[14px] font-medium text-foreground">{value}</div>
          </div>
        ))}
      </div>

      <div className={cn("grid gap-6", isMobile ? "grid-cols-1" : "grid-cols-1 lg:grid-cols-3")}>
        <div className={cn("elevated-card rounded-2xl overflow-x-auto", !isMobile && "lg:col-span-2")}>
          <table className="table-premium">
            <thead><tr>
              <th>Piece</th><th className="text-right">Came back</th><th className="text-right">Rate</th><th className="text-right">Taxable</th>
              <th className="text-right">{igst ? "IGST" : "CGST + SGST"}</th><th className="text-right">Amount</th>
            </tr></thead>
            <tbody>
              {note.lines.map((l) => (
                <tr key={l.id}>
                  <td><span className="block text-foreground font-medium">{l.product_name}</span><span className="block text-[11px] text-muted-foreground">HSN {l.hsn_code} · {rateToPercent(l.gst_tax_rate)}%</span></td>
                  <td className="text-right tabular-nums whitespace-nowrap">{Number(l.quantity).toFixed(3)} {l.unit}</td>
                  <td className="text-right tabular-nums whitespace-nowrap text-muted-foreground">{formatRate(Number(l.rate))}</td>
                  <td className="text-right tabular-nums whitespace-nowrap">{formatMoney(Number(l.taxable))}</td>
                  <td className="text-right tabular-nums whitespace-nowrap text-muted-foreground">{heads(l)}</td>
                  <td className="text-right tabular-nums whitespace-nowrap font-semibold text-foreground">{formatMoney(Number(l.amount))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="elevated-card rounded-2xl p-5 space-y-2 text-[13px] tabular-nums">
          <h2 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Credit</h2>
          <div className="flex justify-between"><span className="text-muted-foreground">Taxable value</span><span>{formatMoney(Number(note.taxable))}</span></div>
          {igst ? (
            <div className="flex justify-between"><span className="text-muted-foreground">IGST</span><span>{formatMoney(Number(note.igst))}</span></div>
          ) : (
            <>
              <div className="flex justify-between"><span className="text-muted-foreground">CGST</span><span>{formatMoney(Number(note.cgst))}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">SGST</span><span>{formatMoney(Number(note.sgst))}</span></div>
            </>
          )}
          {roundOff !== 0 && <div className="flex justify-between"><span className="text-muted-foreground">{roundOffLabel(roundOff)}</span><span>{formatRoundOff(roundOff)}</span></div>}
          <div className="flex justify-between items-baseline pt-2 border-t border-border/40">
            <span className="font-semibold">Credited</span>
            <span className="text-xl font-display font-bold text-primary">{formatMoney(Number(note.total_amount))}</span>
          </div>
        </div>
      </div>

      <ConfirmDialog open={deleting} onOpenChange={setDeleting} title="Delete credit note?" confirm="Delete" danger onConfirm={() => void remove()}>
        <p>Delete credit note <span className="font-semibold text-foreground">{note.note_number}</span> against bill {note.invoice_number}? Its month's returns go back to the bill's full value. It can't be restored afterwards.</p>
      </ConfirmDialog>
    </div>
  );
}
