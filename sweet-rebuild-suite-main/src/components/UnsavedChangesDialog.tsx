import { cn } from "@/utils/utils";
import { useRef } from "react";
import { createPortal } from "react-dom";
import type { Blocker } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle } from "lucide-react";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { useDialogFocus } from "@/hooks/useDialogFocus";

/**
 * The Unsaved Changes dialog for a navigation that useUnsavedChanges is holding. Stay keeps the form; so do Escape
 * and a click outside. Leave goes where the user was going. It opens with the focus on Stay, keeps Tab inside, and
 * gives the focus back on Stay. At <body>: under a page root's transform a fixed dialog opened at top -108 px (UX4).
 *
 * `words` say what leaving costs where the form knows better than "will be lost" (CHECK-2's fixes, DESIGN.md §7, §9b
 * DR2-13 d): a bill kept on this device, or one that may already be saved. The dialog looks the same.
 */
// `above`: asked over a dialog of the page's own (the bill form's review), so drawn above it (CHECK-3's review, C3S-2).
export default function UnsavedChangesDialog({ blocker, words = LOST, above = false }: { blocker: Blocker; words?: string; above?: boolean }) {
  const open = blocker.state === "blocked";
  const card = useRef<HTMLDivElement>(null);
  const stay = useRef<HTMLButtonElement>(null);

  useEscapeKey(open, () => blocker.reset?.());
  useDialogFocus(open, card, stay);

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          role="dialog" aria-modal="true" aria-label="Unsaved changes"
          onClick={(e) => { if (e.target === e.currentTarget) blocker.reset?.(); }}
          className={cn("fixed inset-0 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm", above ? "z-[80]" : "z-[60]")}
        >
          <motion.div
            ref={card}
            initial={{ opacity: 0, scale: 0.95, y: 16 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95, y: 16 }}
            transition={{ duration: 0.2 }}
            className="glass-panel rounded-2xl w-full max-w-sm p-6 space-y-5"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-warning/10 flex items-center justify-center"><AlertTriangle className="w-5 h-5 text-warning" /></div>
              <div>
                <h2 className="text-base font-display font-bold text-foreground">Unsaved Changes</h2>
                <p className="text-[12px] text-muted-foreground mt-0.5">{words}</p>
              </div>
            </div>
            <div className="flex gap-3">
              <button ref={stay} type="button" onClick={() => blocker.reset?.()} className="premium-btn-ghost flex-1 h-10 text-[13px]">Stay</button>
              <button type="button" onClick={() => blocker.proceed?.()}
                className="flex-1 h-10 rounded-xl text-[13px] font-semibold bg-destructive text-destructive-foreground hover:brightness-110 flex items-center justify-center gap-2 transition-all">
                Leave Page
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/** What leaving a form with changes on it costs, unless the form says otherwise. */
const LOST = "You have unsaved changes that will be lost.";
