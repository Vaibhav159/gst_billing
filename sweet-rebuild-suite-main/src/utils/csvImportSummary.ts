/**
 * The toast for a CSV import, from what the server says it did.
 *
 * The import screen ignored the answer and said "Import Successful" whatever
 * it was, so rows the server refused (a mistyped GSTIN, an invoice whose every
 * line failed and was removed) were never shown to anyone (review of M27).
 * Its notes, what was saved with a caveat (a State left blank, a customer on
 * file linked, columns not read), come after the refusals and fail nothing
 * (review of P2-G3a, S1). Invoice CSVs go through the review page now. Its
 * title is the drop zone's beside it, the Backup wizard's (A-27): "Import done"
 * stood over "Nothing imported" (re-check RC2-S1).
 */
type CsvImportResult = {
  customers_created?: number;
  products_created?: number;
  errors?: string[];
  notes?: string[];
};

const COUNTS: [keyof CsvImportResult, string][] = [
  ["customers_created", "customers"],
  ["products_created", "products"],
];

export function csvImportSummary(result: CsvImportResult, fileName: string) {
  const made = COUNTS.filter(([key]) => typeof result[key] === "number" && (result[key] as number) > 0)
    .map(([key, label]) => `${result[key]} ${label}`);
  const errors = result.errors ?? [];
  const said = [...errors, ...(result.notes ?? [])];
  const shown = said.slice(0, 3).join(" ");
  const more = said.length > 3 ? ` …and ${said.length - 3} more.` : "";
  const imported = made.length ? `${made.join(", ")} imported.` : "Nothing was imported.";
  const description = `${fileName}: ${imported}${shown ? ` ${shown}` : ""}${more}`;
  const title = !made.length ? "Nothing imported" : errors.length ? "Import finished with errors" : "Import Complete!";
  return { ok: !errors.length, title, description };
}
