/**
 * The Invoices page's Drafts tab (board 5, right): bills saved part-made with Save draft, shared by the shop. Open
 * finishes one in the bill form; Delete drops it, editors too (a draft is working paper, not a record).
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { FileText, Loader2 } from "lucide-react";
import DataError from "@/components/DataError";
import { draftsApi, useLoaded } from "@/hooks/useDocuments";
import { useToast } from "@/hooks/use-toast";
import { formatApiError } from "@/utils/apiError";
import { savedAtText } from "@/components/billForm/savedAt";
import { cn, pluralize } from "@/utils/utils";
import type { DjangoBillDraft } from "@/types/api";
import ConfirmDialog from "./ConfirmDialog";
import { rupees, shortDay } from "./documentWords";

const partyOf = (d: DjangoBillDraft) => (d.customer && d.label) || "No party yet";
// The list leaves each draft's form out and counts its lines (R2-F19).
const itemsOf = (d: DjangoBillDraft) => d.item_count ?? 0;

export default function DraftsTab({ phone }: { phone: boolean }) {
  const { toast } = useToast();
  const drafts = useLoaded(() => draftsApi.list(), []);
  const [gone, setGone] = useState<Set<number>>(new Set());
  const [doomed, setDoomed] = useState<DjangoBillDraft | null>(null);
  const rows = (drafts.data ?? []).filter((d) => !gone.has(d.id));

  const remove = async (d: DjangoBillDraft) => {
    setDoomed(null);
    try {
      await draftsApi.remove(d.id);
      setGone((g) => new Set(g).add(d.id));
      toast({ title: "Draft deleted", description: partyOf(d) });
    } catch (e) {
      toast({ title: "Couldn't delete the draft", description: formatApiError(e, "Try again."), variant: "destructive" });
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-[13px] text-muted-foreground">Saved bills not yet made, shared by everyone in the shop. Not in any total or return.</p>
      <div className={cn("grid gap-3", !phone && "md:grid-cols-2 xl:grid-cols-3")}>
        {rows.map((d) => (
          <div key={d.id} className="elevated-card rounded-2xl p-4 space-y-1.5">
            <span className="flex items-baseline justify-between gap-3">
              <span className={cn("text-[14px] font-semibold", d.customer ? "text-foreground" : "text-muted-foreground italic")}>{partyOf(d)}</span>
              <span className="text-[15px] font-display font-bold text-foreground tabular-nums">{rupees(d.total)}</span>
            </span>
            <span className="block text-[12px] text-muted-foreground">
              {[d.business_name || "No firm yet", d.invoice_number ? `bill ${d.invoice_number}` : "number to come",
                shortDay(d.invoice_date), pluralize(itemsOf(d), "item")].filter(Boolean).join(" · ")}
            </span>
            <span className="flex items-center justify-between gap-3 pt-1.5 border-t border-border/30 text-[12px]">
              <span className="text-muted-foreground">{d.updated_by_name || d.created_by_name || "Someone"}, {savedAtText(d.updated_at)}</span>
              <span className="flex items-center gap-1">
                {/* The draft's key goes with it: its bill is created under it, so the draft opened in two tabs makes
                    one bill (contract §4). The form takes it from the draft it loads too. */}
                <Link to={`/billing/invoice/add?draft=${d.id}`} state={d.intent_key ? { intentKey: d.intent_key } : undefined}
                  aria-label={`Open draft: ${partyOf(d)}`}
                  className="px-3 py-2 rounded-lg text-primary font-semibold hover:bg-primary/10">Open</Link>
                <button type="button" onClick={() => setDoomed(d)} aria-label={`Delete draft: ${partyOf(d)}`}
                  className="px-3 py-2 rounded-lg text-destructive font-semibold hover:bg-destructive/10">Delete</button>
              </span>
            </span>
          </div>
        ))}
      </div>
      {rows.length === 0 && (
        <div className="flex flex-col items-center gap-3 py-14 text-muted-foreground text-center">
          {drafts.loading ? <Loader2 className="w-6 h-6 animate-spin text-primary" />
            : drafts.error ? <DataError message={formatApiError(drafts.error, "Could not load the drafts.")} onRetry={drafts.reload} />
              : <><FileText className="w-9 h-9 opacity-30" /><p className="text-[13px] font-medium">No drafts. Save draft on a new bill keeps it here.</p></>}
        </div>
      )}
      <ConfirmDialog open={!!doomed} onOpenChange={(o) => !o && setDoomed(null)} title="Delete draft?" confirm="Delete" danger
        onConfirm={() => doomed && void remove(doomed)}>
        <p>Delete the draft for <span className="font-semibold text-foreground">{doomed ? `${partyOf(doomed)}, ${rupees(doomed.total)}` : ""}</span>? It is gone for everyone in the shop.</p>
      </ConfirmDialog>
    </div>
  );
}
