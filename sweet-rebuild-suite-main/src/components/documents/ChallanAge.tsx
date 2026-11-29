/**
 * A challan's age in words (challanAgeText), coloured by challanFlag: plain under a week, amber after it, red from
 * 150 days and once the six months of Sec 31(7) have passed.
 */
import { challanAgeText, challanFlag } from "@/utils/challanAge";
import { cn } from "@/utils/utils";
import type { DjangoChallan } from "@/types/api";

export default function ChallanAge({ challan, today, className }: {
  challan: Pick<DjangoChallan, "challan_date" | "due_date" | "status">;
  today: string;
  className?: string;
}) {
  const open = challan.status === "open";
  const flag = challanFlag(challan.challan_date, challan.due_date, today, open);
  const text = challanAgeText(challan.challan_date, challan.due_date, today, open);
  if (flag === "none") return <span className={cn("text-[13px] text-muted-foreground", className)}>{text}</span>;
  return (
    <span data-flag={flag} className={cn(
      "inline-flex text-[12px] px-2.5 py-1 rounded-full font-semibold",
      flag === "week" ? "bg-warning/15 text-warning" : "bg-destructive/15 text-destructive",
      className,
    )}>{text}</span>
  );
}
