import { AlertTriangle } from "lucide-react";
import type { TaxWarning } from "@/utils/taxWarnings";

/** The tax warnings, in the theme's warning colours (as the filed-month note). They never block a save. */
export default function TaxWarningList({ warnings }: { warnings: TaxWarning[] }) {
  if (warnings.length === 0) return null;
  return (
    <div role="note" aria-label="Tax warnings" className="rounded-2xl border border-warning/40 bg-warning/10 p-4 space-y-3 text-[12px] text-warning">
      {warnings.map((w) => (
        <div key={w.key} className="flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-0.5">
            <p className="font-bold">{w.title}</p>
            <p>{w.text}</p>
          </div>
        </div>
      ))}
    </div>
  );
}
