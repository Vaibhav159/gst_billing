import { describe, expect, it } from "vitest";
import { csvImportSummary } from "./csvImportSummary";

// Review of M27: the CSV import screen ignored the server's answer and said
// "Import Successful" whatever it was, so "removed and reported" never
// reached anyone.
describe("the CSV import's toast says what the server did", () => {
  it("counts what was created", () => {
    expect(csvImportSummary({ customers_created: 2, errors: [] }, "customers.csv")).toEqual({
      ok: true, title: "Import Complete!", description: "customers.csv: 2 customers imported.",
    });
  });

  it("says what was saved with a caveat, and is still a success (review of P2-G3a, S1)", () => {
    const s = csvImportSummary({ customers_created: 2, errors: [], notes: [
      "ANIL GUPTA is on file already; linked to AARAV JEWELLERS.", "Not read: the columns Opening Balance."] }, "c.csv");
    expect(s).toEqual({ ok: true, title: "Import Complete!", description: "c.csv: 2 customers imported. "
      + "ANIL GUPTA is on file already; linked to AARAV JEWELLERS. Not read: the columns Opening Balance." });
  });

  it("shows the refusals before the notes", () => {
    const s = csvImportSummary({ products_created: 1, errors: ["Row 4: no name"], notes: ["a", "b", "c"] }, "p.csv");
    expect(s.description).toBe("p.csv: 1 products imported. Row 4: no name a b …and 1 more.");
  });

  it("says what was refused, and is not a success when nothing came in", () => {
    const s = csvImportSummary({ customers_created: 0, errors: ["Customer 'A': 08ABC isn't a GSTIN.", "x", "y", "z"] }, "c.csv");
    expect(s.ok).toBe(false);
    expect(s.title).toBe("Nothing imported");
    expect(s.description).toContain("08ABC isn't a GSTIN");
    expect(s.description).toContain("and 1 more");
  });

  it("says nothing was imported when every row was on file, in the drop zone's words (re-check RC2-S1)", () => {
    expect(csvImportSummary({ customers_created: 0, errors: [], notes: ["ANIL: on file."] }, "c.csv"))
      .toMatchObject({ ok: true, title: "Nothing imported" });
  });

  it("is a partial import when some rows came in and some didn't", () => {
    const s = csvImportSummary({ products_created: 3, errors: ["Row 4: no name"] }, "p.csv");
    expect(s).toMatchObject({ ok: false, title: "Import finished with errors" });
    expect(s.description).toContain("3 products");
  });
});
