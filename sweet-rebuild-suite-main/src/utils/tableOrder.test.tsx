/**
 * The phone's column order for the GST page's tables (C-27). A key that names no cell left that row in the desktop
 * order under the phone's heads, silently (review, S4): in tests it now throws; a build (production or development)
 * still leaves the row as it was (review 2, S-2).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { totalSecond } from "./tableOrder";

const row = (keys: string[]) => keys.map((k) => <td key={k}>{k}</td>);
const keys = (cells: { key: string | null }[]) => cells.map((c) => c.key);

describe("totalSecond (C-27)", () => {
  it("moves the total to just after the row's name on a phone, and leaves a desktop row alone", () => {
    expect(keys(totalSecond(true, "total", row(["label", "cgst", "sgst", "igst", "total"])))).toEqual(["label", "total", "cgst", "sgst", "igst"]);
    expect(keys(totalSecond(false, "total", row(["label", "cgst", "sgst", "igst", "total"])))).toEqual(["label", "cgst", "sgst", "igst", "total"]);
    expect(keys(totalSecond(true, "Total Tax", row(["Rate", "Taxable", "Total Tax", "Invoices"])))).toEqual(["Rate", "Total Tax", "Taxable", "Invoices"]);
  });

  it("throws in tests when no cell has the total's key (review, S4)", () => {
    expect(() => totalSecond(true, "total", row(["label", "cgst", "sgst", "igst", "totl"]))).toThrow(/no cell keyed "total"/);
    expect(() => totalSecond(false, "total", row(["label", "cgst", "sgst", "igst", "totl"]))).toThrow(/no cell keyed "total"/);
  });

  afterEach(() => { vi.unstubAllEnvs(); });
  it("in a build leaves such a row as it was, rather than break the page (review 2, S-2)", () => {
    for (const mode of ["production", "development"]) {
      vi.stubEnv("MODE", mode);
      const cells = row(["label", "cgst", "sgst", "igst", "totl"]);
      expect(totalSecond(true, "total", cells)).toBe(cells);
      expect(totalSecond(false, "total", cells)).toBe(cells);
    }
  });
});
