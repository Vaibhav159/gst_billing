import { motion } from "framer-motion";
import { CheckCircle2, FileText, X, RotateCcw } from "lucide-react";
import { Link } from "react-router-dom";

interface DraftRestoreBannerProps {
  onRestore: () => void;
  onDiscard: () => void;
  /** What the copy is: a bill whose Save was sent isn't "an unsaved draft" (walkthrough W-1). */
  message?: string;
  /**
   * The bill the copy is likely of (CHECK-4's C4-1: a copy holding only what it sent, for that bill's party and date): it is
   * the way, opened in a tab of its own, and Restore a lesser link under the words.
   */
  openBill?: { to: string; number: string; what: "sale" | "purchase" };
  /** A phone: the lesser link a full tap's height (the scoped review's C4R-5), as the form's notice gives its own. */
  tall?: boolean;
}

const BANNER = "flex items-center gap-3 px-5 py-3.5 rounded-xl border border-chart-3/30 bg-chart-3/8 text-chart-3 text-[13px]";
const BUTTON = "flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-chart-3/15 text-chart-3 text-[12px] font-semibold hover:bg-chart-3/25 transition-colors";

export default function DraftRestoreBanner({ onRestore, onDiscard, message = "You have an unsaved draft. Would you like to restore it?", openBill, tall }: DraftRestoreBannerProps) {
  return (
    <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} className={BANNER}>
      <FileText className="w-4 h-4 shrink-0" />
      {openBill ? (
        <>
          {/* The ways under the words, so a phone's narrow row leaves the words their width (C4R-5). */}
          <span className="flex-1">
            <span>{message}</span>
            <span className="mt-2 flex flex-wrap items-center gap-3">
              <Link to={openBill.to} target="_blank" rel="noopener" className={BUTTON}>Open bill {openBill.number}</Link>
              <button type="button" onClick={onRestore} className={`text-left underline opacity-80 hover:opacity-100${tall ? " min-h-11" : ""}`}>
                Not bill {openBill.number}&apos;s {openBill.what}? Restore it
              </button>
            </span>
          </span>
        </>
      ) : (
        <>
          <span className="flex-1">{message}</span>
          <button onClick={onRestore} className={BUTTON}>
            <RotateCcw className="w-3 h-3" /> Restore
          </button>
        </>
      )}
      <button onClick={onDiscard} aria-label="Discard" className="p-1.5 rounded-lg hover:bg-chart-3/15 transition-colors">
        <X className="w-3.5 h-3.5" />
      </button>
    </motion.div>
  );
}

/** A bill the device's copy was of, found on file: shown as saved, with a way to open it, in the banner's place (W-1). */
export function BillOnFileNotice({ words, to, onDismiss }: { words: string; to: string; onDismiss: () => void }) {
  return (
    <motion.div role="status" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} className={BANNER}>
      <CheckCircle2 className="w-4 h-4 shrink-0" />
      <span className="flex-1">{words}</span>
      <Link to={to} className={BUTTON}>Open</Link>
      <button onClick={onDismiss} aria-label="Close" className="p-1.5 rounded-lg hover:bg-chart-3/15 transition-colors">
        <X className="w-3.5 h-3.5" />
      </button>
    </motion.div>
  );
}
