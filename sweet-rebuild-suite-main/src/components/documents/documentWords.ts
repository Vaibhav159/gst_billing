/** Small words and figures the challan, credit-note and draft pages share. Dates are IST calendar dates. */
import { formatMoney } from "@/utils/money";
import { toLocalDateString } from "@/utils/localDate";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
  "November", "December"];

/** Signed in on this device: as the data hooks do (useDataStore), nothing is asked without a token. */
export function signedIn(): boolean {
  try {
    return !!localStorage.getItem("gst_access_token");
  } catch {
    return false;
  }
}

/** "18 Nov" for 2026-11-18. */
export function shortDay(iso: string | null | undefined): string {
  const [, m, d] = (iso || "").split("-").map(Number);
  return m && d ? `${d} ${MONTHS[m - 1]}` : "";
}

/** "November 2026" for any day of it. */
export function monthName(iso: string): string {
  const [y, m] = iso.split("-").map(Number);
  return y && m ? `${LONG_MONTHS[m - 1]} ${y}` : "";
}

/** "3:40 pm 18 Nov": when a draft was saved, in the shop's time. */
export function savedWhen(timestamp: string): string {
  const at = new Date(timestamp);
  if (Number.isNaN(at.getTime())) return "";
  const hour = at.getHours() % 12 || 12;
  const minute = String(at.getMinutes()).padStart(2, "0");
  return `${hour}:${minute} ${at.getHours() < 12 ? "am" : "pm"} ${at.getDate()} ${MONTHS[at.getMonth()]}`;
}

/** The day `days` after (or before) a YYYY-MM-DD, as YYYY-MM-DD. */
export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return toLocalDateString(new Date(y, m - 1, d + days));
}

/** The first and last day of a month picked as YYYY-MM. */
export function monthDates(month: string): { date_from: string; date_to: string } | null {
  const [y, m] = month.split("-").map(Number);
  if (!y || !m) return null;
  return { date_from: `${month}-01`, date_to: toLocalDateString(new Date(y, m, 0)) };
}

/** A challan number outside the app's DC/ series was typed from a paper challan book. */
export function isPaperChallan(number: string): boolean {
  return !/^DC\//i.test((number || "").trim());
}

/** Whole rupees, for a list's figures: "₹3,42,600". */
export function rupees(value: string | number): string {
  return formatMoney(Number(value) || 0, { paise: false });
}

/** A weight or count as typed: more than 0, at most `max`, at most 3 decimals. Returns the problem, or "". */
export function quantityProblem(text: string, max: number, unit: string): string {
  const value = text.trim();
  if (!/^\d*(\.\d{0,3})?$/.test(value) || value === "" || value === ".") return "Give a number, to 3 decimals at most.";
  const n = Number(value);
  if (n <= 0) return "More than 0.";
  if (Math.round(n * 1000) > Math.round(max * 1000)) return `At most ${max.toFixed(3)} ${unit}.`;
  return "";
}
