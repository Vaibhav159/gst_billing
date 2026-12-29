/**
 * How long an open challan's pieces have been with the buyer, and what to say
 * about it. Buyers decide within a week (the user, 20 Nov 2026), so a week
 * passed is worth a look; s.31(7) makes a bill due six months from removal for
 * pieces not back, so from 150 days the date is said, and after it, that a bill
 * is due now. Worked out when a page opens, from IST calendar dates: no timer.
 */
export type ChallanFlag = "none" | "week" | "due-soon" | "due";

const DAY = 86_400_000;

function utcDay(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

/** Whole days from the challan's date to `today` (both YYYY-MM-DD). */
export function daysWithBuyer(challanDate: string, today: string): number {
  return Math.max(0, Math.round((utcDay(today) - utcDay(challanDate)) / DAY));
}

export function challanFlag(challanDate: string, dueDate: string, today: string, open: boolean): ChallanFlag {
  if (!open) return "none";
  if (utcDay(today) >= utcDay(dueDate)) return "due";
  const days = daysWithBuyer(challanDate, today);
  if (days >= 150) return "due-soon";
  if (days > 7) return "week";
  return "none";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dayText(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** The words the Challans tab and a challan's page show for its age. */
export function challanAgeText(challanDate: string, dueDate: string, today: string, open: boolean): string {
  if (!open) return "Closed";
  const flag = challanFlag(challanDate, dueDate, today, open);
  if (flag === "due") return "6 months passed: a bill is due now (Sec 31(7))";
  if (flag === "due-soon") return `Bill or bring back by ${dayText(dueDate)}`;
  const days = daysWithBuyer(challanDate, today);
  return days === 0 ? "With the buyer since today" : `With the buyer ${days} day${days === 1 ? "" : "s"}`;
}
