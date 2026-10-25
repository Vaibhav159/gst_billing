/**
 * A line's taxable value as stored, as billing/tax_rules.line_taxable reads it (B-28, review of G6): the bill's pages
 * and the returns agree to the paisa. billing/tests/test_line_taxable_parity.py reads the same fixture.
 */
import { describe, expect, it } from "vitest";
import cases from "@/test/fixtures/line-taxable.json";
import { lineTaxable, round2 } from "./money";

const line = (c: (typeof cases.lines)[number]) => ({
  qty: Number(c.quantity), rate: Number(c.rate), amount: Number(c.amount), cgst: Number(c.cgst), sgst: Number(c.sgst), igst: Number(c.igst),
  unit: c.unit,
});

describe("line taxable parity with billing/tax_rules.py (B-28)", () => {
  it.each(cases.lines)("$case", (c) => {
    expect(lineTaxable(line(c))).toBe(Number(c.taxable));
  });

  it.each(cases.bills)("$case", (bill) => {
    expect(round2(bill.lines.reduce((s, i) => s + lineTaxable(line(cases.lines[i])), 0))).toBe(Number(bill.taxable));
  });
});
