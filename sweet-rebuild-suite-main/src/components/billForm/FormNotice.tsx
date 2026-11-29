import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/utils/utils";

/**
 * A line above the bill form saying where it came from or what stands in its way: the draft it was opened from, the
 * challan it bills, a draft someone else changed meanwhile. The look of the Drafts board's note.
 */
export default function FormNotice({ icon: Icon, tone = "plain", children, actions }: {
  icon: LucideIcon;
  tone?: "plain" | "warning";
  children: ReactNode;
  actions?: ReactNode;
}) {
  const warning = tone === "warning";
  return (
    <div
      role={warning ? "alert" : "status"}
      className={cn(
        "flex flex-wrap items-center gap-x-2.5 gap-y-2 rounded-xl border px-3.5 py-2.5 text-[13px] leading-snug",
        warning ? "border-warning/45 bg-warning/10 text-foreground" : "border-border bg-card text-muted-foreground",
      )}
    >
      <Icon aria-hidden="true" className={cn("w-4 h-4 shrink-0", warning ? "text-warning" : "text-primary")} />
      <div className="flex-1 min-w-[12rem]">{children}</div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

