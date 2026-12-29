import { useState } from "react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { formatDate } from "@/utils/mockData";
import { formatMoney } from "@/utils/money";
import { practiceNumber, type PracticeBill } from "@/utils/practiceStore";

const LINK = "py-1.5 text-primary hover:underline";

/** The practice bills kept on this device (board 6), newest first: each opens, prints or goes; Delete all asks first. */
export default function PracticeList({ bills, onOpen, onPrint, onDelete, onDeleteAll }: {
  bills: PracticeBill[];
  onOpen: (n: number) => void;
  onPrint: (n: number) => void;
  onDelete: (n: number) => void;
  onDeleteAll: () => void;
}) {
  const [askAll, setAskAll] = useState(false);
  if (bills.length === 0) return null;
  return (
    <section aria-labelledby="practice-bills" className="elevated-card rounded-2xl px-4 py-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-3">
        <h2 id="practice-bills" className="text-[14px] font-semibold text-foreground">Practice bills on this device ({bills.length})</h2>
        <button type="button" onClick={() => setAskAll(true)} className="py-1.5 text-[13px] text-destructive hover:underline">Delete all</button>
      </div>
      <ul className="space-y-1">
        {bills.map((b) => {
          const name = practiceNumber(b.number);
          return (
            <li key={b.number} className="flex flex-wrap items-center gap-x-3.5 text-[13px]">
              <span className="font-mono text-warning">{name}</span>
              <span className="flex-1 min-w-[10rem] truncate text-muted-foreground">
                {b.customer?.name || "No party"} · {b.form?.date ? formatDate(b.form.date) : ""} · {formatMoney(b.invoice?.total ?? 0, { paise: false })}
              </span>
              <button type="button" onClick={() => onOpen(b.number)} aria-label={`Open ${name}`} className={LINK}>Open</button>
              <button type="button" onClick={() => onPrint(b.number)} aria-label={`Print ${name}`} className={LINK}>Print</button>
              <button type="button" onClick={() => onDelete(b.number)} aria-label={`Delete ${name}`} className="py-1.5 text-muted-foreground hover:text-destructive hover:underline">Delete</button>
            </li>
          );
        })}
      </ul>
      <p className="text-[12px] text-muted-foreground">Kept for whoever is signed in on this device; cleared at log out, like the form's unsaved work.</p>

      <AlertDialog open={askAll} onOpenChange={setAskAll}>
        <AlertDialogContent className="glass-surface border-border/60 backdrop-blur-2xl rounded-2xl max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-foreground font-display text-lg">Delete all practice bills?</AlertDialogTitle>
            <AlertDialogDescription className="text-muted-foreground text-[13px] leading-relaxed">
              The {bills.length} practice bill{bills.length === 1 ? "" : "s"} on this device go. Nothing else changes: they were never in the books.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2.5 mt-2">
            <AlertDialogCancel className="premium-btn-ghost border-0 text-[13px]">Keep them</AlertDialogCancel>
            <AlertDialogAction onClick={onDeleteAll} className="bg-destructive text-destructive-foreground hover:bg-destructive/90 rounded-xl text-[13px] px-5">
              Delete all
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
