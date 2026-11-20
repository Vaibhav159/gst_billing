/** "3:40 pm, 18 Nov": when a saved draft was saved, in India's time. */
export function savedAtText(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" })
    .format(at).replace(/\s?([ap])\.?m\.?$/i, (_m, h: string) => ` ${h.toLowerCase()}m`);
  const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" }).format(at);
  return `${time}, ${day}`;
}
