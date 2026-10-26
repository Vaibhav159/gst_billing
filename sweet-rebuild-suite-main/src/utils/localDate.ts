/**
 * Calendar dates in the user's own timezone.
 *
 * `new Date().toISOString().split("T")[0]` is the UTC date, not the local one.
 * In IST (+5:30) those differ every day between midnight and 05:30, and any
 * Date built from local parts is shifted a full day back:
 *
 *   new Date(2026, 3, 1).toISOString()  ->  "2026-03-31T18:30:00.000Z"
 *
 * That is how an FY filter came to ask the API for 2026-03-31 .. 2027-03-30 —
 * every period carrying the previous period's closing day and dropping its
 * own, losing 31 March, the heaviest invoicing day of the Indian year.
 *
 * Only use these for *calendar dates*. A timestamp is an instant and
 * `toISOString()` is exactly right for it — don't "fix" those.
 */

/** A Date's calendar date where the user is, as YYYY-MM-DD. */
export function toLocalDateString(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Today where the user is, as YYYY-MM-DD. */
export function todayLocal(): string {
  return toLocalDateString(new Date());
}

/** Indian FY bounds: FY 2026-27 is 2026-04-01 .. 2027-03-31. */
export function fyBounds(startYear: number): { start: string; end: string } {
  return { start: `${startYear}-04-01`, end: `${startYear + 1}-03-31` };
}

/**
 * Bounds of one month within an FY. `month` is 1-12 calendar, so Jan-Mar
 * belong to the FY's second calendar year.
 */
export function fyMonthBounds(
  startYear: number,
  month: number,
): { start: string; end: string } {
  const year = month >= 4 ? startYear : startYear + 1;
  const mm = String(month).padStart(2, "0");
  // Day 0 of the next month is the last day of this one, read in local parts.
  const lastDay = new Date(year, month, 0).getDate();
  return { start: `${year}-${mm}-01`, end: `${year}-${mm}-${String(lastDay).padStart(2, "0")}` };
}

/**
 * The last day a purchase's input credit can be claimed, as YYYY-MM-DD, or "" with no date (C-35): 30 November after
 * the bill's FY ends (Sec 16(4)), the day the ITC Aging tab counts down to. Read off the string, like fyOf.
 */
export function itcCutoff(date: string): string {
  const [y, m] = date.split("-").map(Number);
  if (!y || !m) return "";
  return `${(m >= 4 ? y : y - 1) + 1}-11-30`;
}

/**
 * The invoice form's warning for a date, or "" (M20). Compares calendar dates
 * as strings: the form parsed "2027-03-31" as UTC midnight (05:30 in IST) and
 * compared it with an FY end at local midnight, so 31 March, the busiest day
 * of the year, came out "outside the FY", and today before 05:30 "in the
 * future". `fy` is "2026-27"; `today` is todayLocal().
 */
export function invoiceDateWarning(date: string, fy: string, today: string = todayLocal()): string {
  const startYear = parseInt(fy.split("-")[0], 10);
  if (startYear) {
    const { start, end } = fyBounds(startYear);
    if (date < start || date > end) return `Date is outside FY ${fy}`;
  }
  return date > today ? "Date is in the future" : "";
}
