import type { ReactElement } from "react";

/**
 * On a phone a table's total, the cell whose key is the `total` given, comes straight after the row's name: the GST
 * page's tables are wider than a phone, and the total was at or near their end, past the edge (C-27). Tablets and
 * desktops keep the order. A key that names no cell is a slip that would leave that row in the desktop order under the
 * phone's heads, so in tests it throws (review, S4).
 */
export function totalSecond(phone: boolean, total: string, cells: ReactElement[]): ReactElement[] {
  const at = cells.findIndex((c) => c.key === total);
  if (at < 0 && import.meta.env.MODE === "test") throw new Error(`totalSecond: no cell keyed "${total}"`);
  return phone && at > 1 ? [cells[0], cells[at], ...cells.slice(1, at), ...cells.slice(at + 1)] : cells;
}
