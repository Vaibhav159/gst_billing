/**
 * Escape a CSV cell value — wraps in quotes if it contains commas, quotes, or newlines. Text that a spreadsheet would
 * read as a formula (= + - @, a tab or a return first) gets an apostrophe before it; a number stays a number (B-43).
 */
export function csvCell(val: any): string {
  let s = String(val ?? "");
  if (typeof val === "string" && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  // A bare carriage return ends a spreadsheet's row too: unquoted, the next row began with a live formula (review of
  // G7, round 2).
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** Convert an array of rows to a CSV string with proper escaping */
export function toCSV(rows: any[][]): string {
  return rows.map(r => r.map(csvCell).join(",")).join("\n");
}

/** Download a CSV string as a file, marked UTF-8 so Excel reads ₹ and Hindi names (B-43). */
export function downloadCSV(csv: string, filename: string) {
  const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
