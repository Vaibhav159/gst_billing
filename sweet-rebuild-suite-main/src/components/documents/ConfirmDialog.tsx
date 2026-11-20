/**
 * A small confirm in DeleteConfirmDialog's look, with words of its own: a draft, a challan or a credit note can't be
 * restored from the Audit log (undo of the new records is left out), and "Came back" asks for a date.
 */
import type { ReactNode } from "react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/utils/utils";

export default function ConfirmDialog({ open, onOpenChange, title, children, confirm, danger, disabled, onConfirm }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  confirm: string;
  danger?: boolean;
  disabled?: boolean;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="glass-surface border-border/60 backdrop-blur-2xl rounded-2xl max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-foreground font-display text-lg">{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="text-muted-foreground text-[13px] leading-relaxed space-y-3">{children}</div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="gap-2.5 mt-2">
          <AlertDialogCancel className="premium-btn-ghost border-0 text-[13px]">Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm} disabled={disabled}
            className={cn("rounded-xl text-[13px] px-5 disabled:opacity-50",
              danger ? "bg-destructive text-destructive-foreground hover:bg-destructive/90" : "bg-primary text-primary-foreground hover:brightness-110")}>
            {confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
