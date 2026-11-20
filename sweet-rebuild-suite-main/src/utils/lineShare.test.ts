/**
 * The credit-note form's money mirrors the server's (billing/services/credit_notes.line_share), checked on the
 * server's own cases in billing/tests/test_credit_note_money.py.
 */
import { describe, expect, it } from "vitest";
import { lineShare } from "./lineShare";
import { roundedBill } from "./money";

// The server test's `line()`: amount is quantity × rate plus the heads unless given.
function line(quantity: string, rate: string, cgst = "0", sgst = "0", igst = "0", amount?: string) {
  const taxable = Number(quantity) * Number(rate);
  return { quantity, rate, unit: "gms", cgst, sgst, igst, amount: amount ?? String(taxable + Number(cgst) + Number(sgst) + Number(igst)) };
}

describe("lineShare, the server's line_share", () => {
  it("credits all of a line as stored", () => {
    expect(lineShare(line("18.400", "7400", "0", "0", "4084.80"), "18.400"))
      .toEqual({ taxable: 136160, cgst: 0, sgst: 0, igst: 4084.8, amount: 140244.8 });
  });

  it("credits part of a line, each figure in its share", () => {
    const got = lineShare(line("20.800", "7400", "2308.80", "2308.80"), "10.400");
    expect(got.taxable).toBe(76960);
    expect([got.cgst, got.sgst, got.igst]).toEqual([1154.4, 1154.4, 0]);
    expect(got.amount).toBe(79268.8);
  });

  it("rounds each head of a share to the paisa", () => {
    const got = lineShare(line("3.000", "1000.33", "45.01", "45.01"), "1.000");
    expect(got.taxable).toBe(1000.33);
    expect([got.cgst, got.sgst]).toEqual([15, 15]);
  });

  it("credits a line kept at its own taxable from it, not quantity × rate", () => {
    const got = lineShare(line("2.000", "1000", "30.15", "30.15", "0", "2070.30"), "2.000");
    expect(got.taxable).toBe(2010);
    expect(got.amount).toBe(2070.3);
  });

  it("rounds a half paisa up, as ROUND_HALF_UP", () => {
    // A quarter of ₹0.02 of tax is half a paisa: half up makes it a paisa (half to even would make it none).
    const got = lineShare({ quantity: "4.000", rate: "0.01", unit: "gms", amount: "0.060", cgst: "0.020", sgst: "0", igst: "0" }, "1.000");
    expect(got.cgst).toBe(0.01);
    expect(got.taxable).toBe(0.01);
  });

  it("totals a note to the rupee as the server's note_total", () => {
    expect(roundedBill([140244.8])).toEqual({ roundOff: 0.2, total: 140245 });
    expect(roundedBill([100.49, 0])).toEqual({ roundOff: -0.49, total: 100 });
  });
});
