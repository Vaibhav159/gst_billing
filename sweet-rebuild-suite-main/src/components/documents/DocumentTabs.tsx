/**
 * The Invoices page's four tabs (boards 1 and 2): Bills, Challans, Credit notes and Drafts. Underlined on a desktop,
 * pills that scroll sideways on a phone. The tab is in the address (?tab=), so a link or Back lands on it.
 */
import { cn } from "@/utils/utils";

export type SalesTab = "bills" | "challans" | "credit-notes" | "drafts";

const TAB_NAMES: Record<SalesTab, string> = {
  bills: "Bills",
  challans: "Challans",
  "credit-notes": "Credit notes",
  drafts: "Drafts",
};

export default function DocumentTabs({ tab, onPick, drafts, overWeek, phone }: {
  tab: SalesTab;
  onPick: (tab: SalesTab) => void;
  /** Editors and admins see Drafts; viewers don't. */
  drafts: boolean;
  /** Open challans more than a week with the buyer. */
  overWeek: number;
  phone: boolean;
}) {
  const tabs = (["bills", "challans", "credit-notes", ...(drafts ? ["drafts" as const] : [])] as SalesTab[]);
  const badge = overWeek > 0 && (
    <span className={cn("rounded-full bg-warning/15 text-warning font-semibold", phone ? "text-[10px] px-1.5 py-0.5" : "text-[11px] px-2 py-0.5")}>
      {overWeek} over a week
    </span>
  );
  return (
    <div role="tablist" aria-label="Sales documents"
      className={cn(phone ? "flex gap-2 overflow-x-auto scrollbar-hide -mx-4 px-4 pb-0.5" : "flex gap-1.5 border-b border-border/60")}>
      {tabs.map((t) => {
        const on = t === tab;
        return (
          <button key={t} type="button" role="tab" aria-selected={on} onClick={() => !on && onPick(t)}
            className={cn(
              "flex items-center gap-2 font-semibold whitespace-nowrap transition-colors",
              phone
                ? cn("h-9 px-3.5 rounded-full text-[13px] border shrink-0",
                  on ? "bg-primary/12 text-primary border-primary/40" : "bg-secondary/30 text-muted-foreground border-border/40")
                : cn("h-11 px-4 -mb-px text-[14px] border-b-2",
                  on ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"),
            )}>
            {TAB_NAMES[t]}
            {t === "challans" && badge}
          </button>
        );
      })}
    </div>
  );
}
