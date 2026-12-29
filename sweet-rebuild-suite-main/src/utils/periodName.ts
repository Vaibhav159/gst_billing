import { fyBounds, fyMonthBounds } from "./localDate";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A month's last day: day 0 of the next month. */
const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** A real calendar date: a hand-edited address can hold a month 13 or a 31 September. NaN fails every test. */
const isDate = (y: number, m: number, d: number) => y > 0 && m >= 1 && m <= 12 && d >= 1 && d <= lastDay(y, m);

/**
 * The period an invoice list shows when it is narrower than a financial year: the GST page's drill-down dates, or a
 * month picked within the FY ("Sep 2026"). Null for a whole FY or every year, which callers name as they always have.
 * Dates are read off the "YYYY-MM-DD" strings, never through a timezone.
 */
export function narrowPeriod(f: { fyFilter?: string; monthFilter?: string; startDate?: string; endDate?: string }): string | null {
  if (f.startDate && f.endDate) {
    const [sy, sm, sd] = f.startDate.split("-").map(Number);
    const [ey, em, ed] = f.endDate.split("-").map(Number);
    if (!isDate(sy, sm, sd) || !isDate(ey, em, ed)) return null;
    if (sy === ey && sm === em && sd === 1 && ed === lastDay(ey, em)) return `${MONTHS[sm - 1]} ${sy}`;
    if (sm === 4 && sd === 1 && em === 3 && ed === 31 && ey === sy + 1) return `FY ${sy}-${String(ey).slice(2)}`;
    return `${sd} ${MONTHS[sm - 1]} ${sy} to ${ed} ${MONTHS[em - 1]} ${ey}`;
  }
  if (f.fyFilter && f.fyFilter !== "all" && f.monthFilter && f.monthFilter !== "all") {
    const start = Number(f.fyFilter.slice(0, 4));
    const month = Number(f.monthFilter);
    if (!start || !(month >= 1 && month <= 12)) return null;
    return `${MONTHS[month - 1]} ${month >= 4 ? start : start + 1}`;
  }
  return null;
}

/**
 * The days an invoice list's filters cover, for its downloads' names (P1-b): a drill-down's dates, a month picked within
 * the FY, or the FY, as the list asks the server for them (buildInvoiceParams); null for every year.
 */
export function periodDates(f: { fyFilter?: string; monthFilter?: string; startDate?: string; endDate?: string }): { start: string; end: string } | null {
  if (f.startDate && f.endDate) return { start: f.startDate, end: f.endDate };
  const startYear = Number((f.fyFilter || "").slice(0, 4));
  if (!startYear) return null;
  return f.monthFilter && f.monthFilter !== "all" ? fyMonthBounds(startYear, Number(f.monthFilter)) : fyBounds(startYear);
}

/** A "YYYY-MM-DD" day as "30 Nov", or "30 Nov 2026" with its year, read off the string, never through a timezone. */
export function dayMonth(iso: string, withYear = false): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]}${withYear ? ` ${y}` : ""}`;
}
