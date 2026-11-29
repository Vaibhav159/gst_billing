import { useRef } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle } from "lucide-react";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { useDialogFocus } from "@/hooks/useDialogFocus";

/** What the server asks about: how many bills, and each detail {customer field: [old, new]} (review of B-27). */
export interface ReachAsk {
  bills: number;
  changes: Record<string, [string, string]>;
  // Filled in or put right: these reach the bills whatever the answer.
  fills: Record<string, [string, string]>;
}

const LABELS: Record<string, string> = { name: "Name", address: "Address", gst_number: "GSTIN", state_name: "State" };
const named = (field: string) => (field === "name" || field === "address" ? field : LABELS[field] || field);
// "a", "a and b", "a, b and c".
const listed = (parts: string[]) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`);

/**
 * Whether a customer's edit reaches the bills not yet filed that carry the old details (review of B-27). A mistake put
 * right reaches them; a move or a new registration is a change from now on, and they keep what they were made with.
 * The server asks, naming each detail with what it was and is to be; what was filled in or put right goes either way.
 * Cancel, Escape and a click outside keep the form as it is. At <body>, as the Unsaved Changes dialog is, and opening
 * on Cancel.
 */
export default function ReachBillsDialog({ ask, name, onAnswer, onCancel }: {
  ask: ReachAsk | null;
  name: string;
  onAnswer: (reach: boolean) => void;
  onCancel: () => void;
}) {
  const open = ask !== null;
  const bills = ask?.bills ?? 0;
  const rows = [
    ...Object.entries(ask?.changes ?? {}).map(([field, [from, to]]) => ({ field, from, to, either: false })),
    ...Object.entries(ask?.fills ?? {}).map(([field, [from, to]]) => ({ field, from, to, either: true })),
  ];
  const asked = Object.keys(ask?.changes ?? {});
  const card = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEscapeKey(open, onCancel);
  useDialogFocus(open, card, cancel);

  const choice = "w-full text-left px-4 py-3 rounded-xl border border-border hover:border-primary/40 hover:bg-primary/5 transition-colors";
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          role="dialog" aria-modal="true" aria-label="Were the old details a mistake?"
          onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
        >
          <motion.div
            ref={card}
            initial={{ opacity: 0, scale: 0.95, y: 16 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95, y: 16 }}
            transition={{ duration: 0.2 }}
            className="glass-panel rounded-2xl w-full max-w-md p-6 space-y-5"
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 shrink-0 rounded-xl bg-warning/10 flex items-center justify-center"><AlertTriangle className="w-5 h-5 text-warning" /></div>
              <div>
                <h2 className="text-base font-display font-bold text-foreground">Were the old details a mistake?</h2>
                <p className="text-[12px] text-muted-foreground mt-0.5">
                  {bills} {bills === 1 ? "bill not yet filed carries" : "bills not yet filed carry"} {name}'s old {listed(asked.map(named)) || "details"}.
                </p>
              </div>
            </div>
            <table className="w-full border-collapse text-[12px]">
              <tbody>
                {rows.map(({ field, from, to, either }) => (
                  <tr key={`${field}${either}`} className="align-top">
                    <th scope="row" className="w-px whitespace-nowrap pr-3 py-0.5 text-left font-normal text-muted-foreground">{LABELS[field] || field}</th>
                    <td className="py-0.5 text-foreground break-words">
                      {from || "none"} → {to || "none"}
                      {either && <span className="text-muted-foreground"> (either way)</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {asked.length > 1 && (
              <p className="text-[11px] text-muted-foreground">If only some of these were mistakes, Cancel and save them one at a time.</p>
            )}
            <div className="space-y-2">
              <button type="button" onClick={() => onAnswer(true)} className={choice}>
                <span className="block text-[13px] font-semibold text-foreground">Yes: it was a mistake</span>
                <span className="block text-[12px] text-muted-foreground">{bills === 1 ? "That bill takes" : "Those bills take"} the new details.</span>
              </button>
              <button type="button" onClick={() => onAnswer(false)} className={choice}>
                <span className="block text-[13px] font-semibold text-foreground">No: a change from now on</span>
                <span className="block text-[12px] text-muted-foreground">{bills === 1 ? "That bill keeps" : "Those bills keep"} the old details; new bills take the new ones.</span>
              </button>
            </div>
            <button ref={cancel} type="button" onClick={onCancel} className="premium-btn-ghost w-full h-10 text-[13px]">Cancel</button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
