import { PenLine } from "lucide-react";

/** The amber band across a practice bill (board 6): what it is, and that it goes nowhere. */
export default function PracticeBand({ onPhone }: { onPhone: boolean }) {
  return (
    <div role="note" className="flex items-center gap-3 rounded-2xl border border-warning/60 bg-warning/15 px-4 py-3.5">
      <PenLine aria-hidden="true" className="w-5 h-5 shrink-0 text-warning" />
      <p className="text-[15px] leading-snug text-foreground">
        <b className="font-bold text-warning">Practice.</b> This bill stays on this {onPhone ? "phone" : "computer"}. It never
        reaches the books, the returns or the CA's Excel.
      </p>
    </div>
  );
}
