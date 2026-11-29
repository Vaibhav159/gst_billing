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

/**
 * A text file's text, as Excel saves one: UTF-16 by its byte-order mark (its "Unicode Text"), else UTF-8, else
 * Windows-1252, Excel's plain "CSV" on Windows; a byte-order mark is dropped. The invoice import and the Backup page's
 * wizard both read a file through this: the wizard read UTF-8 only, and "Shop 4 – Market Road" was saved as
 * "Shop 4 � Market Road" (review of P2-G3b, M-3); a UTF-16 file, read as Windows-1252, was nothing (S-4).
 */
export function fileText(data: ArrayBuffer): string {
  const [first, second] = new Uint8Array(data.slice(0, 2));
  if (first === 0xff && second === 0xfe) return new TextDecoder("utf-16le").decode(data);
  if (first === 0xfe && second === 0xff) return new TextDecoder("utf-16be").decode(data);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(data); }
  catch { return new TextDecoder("windows-1252").decode(data); }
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
