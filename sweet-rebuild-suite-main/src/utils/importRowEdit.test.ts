import { describe, expect, it } from "vitest";
import {
  applyRowEdit,
  fileHeads,
  isInterstate,
  lineTaxable,
  recomputeLine,
  type EditableInvoice,
} from "./importRowEdit";

/** One line of `taxable` at 3%, filed intra or inter. */
function line(taxable: number, interstate = false, gstRate = 3) {
  const tax = +((taxable * gstRate) / 100).toFixed(2);
  const half = +(tax / 2).toFixed(2);
  return {
    qty: 1,
    rate: taxable,
    gstRate: gstRate as number | null,
    amount: +(taxable + tax).toFixed(2),
    cgst: interstate ? 0 : half,
    sgst: interstate ? 0 : +(tax - half).toFixed(2),
    igst: interstate ? tax : 0,
  };
}

function invoice(lines: ReturnType<typeof line>[]): EditableInvoice {
  return {
    items: lines,
    subtotal: +lines.reduce((s, l) => s + lineTaxable(l), 0).toFixed(2),
    totalCGST: +lines.reduce((s, l) => s + l.cgst, 0).toFixed(2),
    totalSGST: +lines.reduce((s, l) => s + l.sgst, 0).toFixed(2),
    totalIGST: +lines.reduce((s, l) => s + l.igst, 0).toFixed(2),
    total: +lines.reduce((s, l) => s + l.amount, 0).toFixed(2),
  };
}

describe("A7 — saving an unchanged row changes nothing", () => {
  it("an interstate invoice keeps its total", () => {
    const before = invoice([line(10000, true)]);
    expect(before.total).toBe(10300);
    const after = applyRowEdit(before, [{ qty: 1, rate: 10000 }]);
    expect(after.total).toBe(10300); // the reported bug produced 10600
  });

  it("an intra-state invoice keeps its total", () => {
    const before = invoice([line(10000)]);
    const after = applyRowEdit(before, [{ qty: 1, rate: 10000 }]);
    expect(after.total).toBe(before.total);
  });

  it("is idempotent across repeated no-op saves", () => {
    let inv = invoice([line(10000, true)]);
    for (let i = 0; i < 5; i++) inv = applyRowEdit(inv, [{ qty: 1, rate: 10000 }]);
    expect(inv.total).toBe(10300);
    expect(inv.subtotal).toBe(10000);
  });

  it("leaves a multi-line invoice's untouched rows alone", () => {
    const before = invoice([line(10000), line(5000)]);
    const after = applyRowEdit(before, [{ qty: 1, rate: 10000 }, { qty: 1, rate: 5000 }]);
    expect(after.items[1]).toEqual(before.items[1]);
    expect(after.total).toBe(before.total);
  });
});

describe("A7 — tax heads stay on one side", () => {
  it("an interstate row never grows CGST/SGST", () => {
    const after = applyRowEdit(invoice([line(10000, true)]), [{ qty: 1, rate: 10000 }]);
    expect(after.items[0].cgst).toBe(0);
    expect(after.items[0].sgst).toBe(0);
    expect(after.items[0].igst).toBe(300);
  });

  it("an intra-state row never grows IGST", () => {
    const after = applyRowEdit(invoice([line(10000)]), [{ qty: 1, rate: 10000 }]);
    expect(after.items[0].igst).toBe(0);
    expect(after.items[0].cgst + after.items[0].sgst).toBe(300);
  });

  it("recomputeLine clears the head it is not using", () => {
    const dirty = { ...line(10000), cgst: 150, sgst: 150, igst: 300 }; // all three
    expect(recomputeLine(dirty, true)).toMatchObject({ cgst: 0, sgst: 0, igst: 300 });
    expect(recomputeLine(dirty, false)).toMatchObject({ igst: 0 });
  });

  it("reads the direction off the invoice", () => {
    expect(isInterstate(invoice([line(100, true)]))).toBe(true);
    expect(isInterstate(invoice([line(100)]))).toBe(false);
  });
});

describe("A7 — `amount` stays tax-inclusive and totals stay consistent", () => {
  it("amount is taxable plus its own tax", () => {
    const after = applyRowEdit(invoice([line(10000, true)]), [{ qty: 1, rate: 10000 }]);
    const it = after.items[0];
    expect(it.amount).toBe(10300);
    expect(lineTaxable(it)).toBe(10000);
  });

  it("subtotal is taxable, not gross", () => {
    const after = applyRowEdit(invoice([line(10000), line(5000)]), [{ qty: 1, rate: 10000 }, { qty: 1, rate: 5000 }]);
    expect(after.subtotal).toBe(15000);
  });

  it("the invoice cross-foots", () => {
    const after = applyRowEdit(invoice([line(10000), line(5000)]), [{ qty: 2, rate: 10000 }, { qty: 1, rate: 5000 }]);
    expect(after.total).toBeCloseTo(
      after.subtotal + after.totalCGST + after.totalSGST + after.totalIGST, 2,
    );
  });

  it("a real edit moves the numbers the right way", () => {
    const after = applyRowEdit(invoice([line(10000, true)]), [{ qty: 2, rate: 10000 }]);
    expect(after.subtotal).toBe(20000);
    expect(after.totalIGST).toBe(600);
    expect(after.total).toBe(20600);
  });

  it("odd paise are absorbed once, not twice", () => {
    // 549.67 at 3% = 16.49; halves must sum back to 16.49, not 16.48.
    const after = applyRowEdit(invoice([line(549.67)]), [{ qty: 1, rate: 549.67 }]);
    const it = after.items[0];
    expect(+(it.cgst + it.sgst).toFixed(2)).toBe(16.49);
  });
});

describe("A7 follow-up — the row shapes the first fix missed", () => {
  it("keeps the file's tax when the sheet could not resolve a rate", () => {
    // No GST Rate column and a commodity not in the master: gstRate is none (null, as the parser sends it) but
    // the file still said CGST 150 / SGST 150. An unchanged save used to zero it.
    const before = invoice([{ ...line(10000), gstRate: null }]);
    const after = applyRowEdit(before, [{ qty: 1, rate: 10000 }]);
    expect(after.total).toBe(10300);
    expect(after.items[0]).toEqual(before.items[0]); // unchanged, the line as the sheet has it (A-38)
    const edited = applyRowEdit(before, [{ qty: 2, rate: 10000 }]);
    expect(edited.items[0].gstRate).toBe(3); // inferred from its own heads
    expect(edited.total).toBe(20600);
  });

  it("keeps an amount-only row's taxable value (qty 0, rate 0)", () => {
    const before = invoice([{ ...line(10000), qty: 0, rate: 0 }]);
    const after = applyRowEdit(before, [{ qty: 0, rate: 0 }]);
    expect(after.subtotal).toBe(10000);
    expect(after.total).toBe(10300);
  });

  it("an edit keeps a rate no one gave unknown: never 0% (full review of PR 2, R3-C1)", () => {
    // No GST Rate column, a commodity not in the product list, and no heads: the parser sends the line with no rate,
    // which the server refuses. Made 0 by an edit of its weight, it was booked at 0% GST.
    const none = { qty: 10, rate: 6000, gstRate: null, taxable: 60000, amount: 60000, cgst: 0, sgst: 0, igst: 0 };
    const after = applyRowEdit(invoice([none]), [{ qty: 10.5, rate: 6000 }]);
    expect(after.items[0]).toMatchObject({ gstRate: null, taxable: 63000, amount: 63000, cgst: 0, sgst: 0, igst: 0 });
    expect(recomputeLine({ ...none, rate: 6100 }, true).gstRate).toBeNull();
  });

  it("a genuinely zero-tax line stays zero", () => {
    const zero = { qty: 1, rate: 5000, gstRate: 0, amount: 5000, cgst: 0, sgst: 0, igst: 0 };
    const after = applyRowEdit(invoice([zero]), [{ qty: 1, rate: 5000 }]);
    expect(after.total).toBe(5000);
    expect(after.items[0].gstRate).toBe(0);
  });
});

describe("review of H9 — an edit sends the taxable value it made", () => {
  // The parser sends each line's taxable value and the server checks qty x
  // rate against it. The pencil edit kept the sheet's, so a corrected Qty was
  // refused: "quantity x rate (66000) is not its taxable value (60000)".
  it("replaces the sheet's taxable value with the edited qty x rate", () => {
    const before = invoice([{ ...line(60000), qty: 10, rate: 6000, taxable: 60000 } as ReturnType<typeof line>]);
    const after = applyRowEdit(before, [{ qty: 11, rate: 6000 }]);
    expect(after.items[0]).toMatchObject({ qty: 11, rate: 6000, taxable: 66000, amount: 67980 });
  });
});

describe("an edited row's total is worked out (review of P2-G1, N1)", () => {
  it("says so, for the server to round a sale to the rupee as it does a sheet with no total", () => {
    // Edited, a sheet's ₹10,300 became its lines' ₹10,300.40 and, still marked as the sheet's, stayed at the paisa.
    const after = applyRowEdit({ ...invoice([line(10000)]), totalFromSheet: true }, [{ qty: 2, rate: 10000 }]);
    expect(after.totalFromSheet).toBe(false);
  });
});

describe("an edit that leaves the quantity and rate keeps the sheet's total (review of P2-G1, S-g)", () => {
  it("so a purchase keeps its supplier's rounding when only its party or date changed", () => {
    // Lines of ₹10,300.40, billed at the supplier's ₹10,300.
    const before = { ...invoice([line(10000.39)]), total: 10300, totalFromSheet: true };
    const after = applyRowEdit(before, [{ qty: 1, rate: 10000.39 }]);
    expect([after.total, after.totalFromSheet]).toEqual([10300, true]);
  });
});

describe("a bill's worked-out heads filed again (full review of PR 2, R3-I1)", () => {
  it("moves each line's tax to IGST for a buyer in another State, and back, its money kept", () => {
    const local = invoice([line(10000), line(549.67)]);
    const inter = fileHeads(local, true);
    expect(inter.items.map((i) => [i.cgst, i.sgst, i.igst])).toEqual([[0, 0, 300], [0, 0, 16.49]]);
    expect([inter.totalCGST, inter.totalSGST, inter.totalIGST]).toEqual([0, 0, 316.49]);
    expect([inter.subtotal, inter.total, inter.items[1].amount]).toEqual([local.subtotal, local.total, local.items[1].amount]);
    const back = fileHeads(inter, false);
    expect(back.items.map((i) => [i.cgst, i.sgst, i.igst])).toEqual([[150, 150, 0], [8.25, 8.24, 0]]);
    expect([back.totalCGST, back.totalSGST, back.totalIGST]).toEqual([158.25, 158.24, 0]);
  });

  it("gives the same bill back when its heads are on that side already", () => {
    const local = invoice([line(10000)]);
    expect(fileHeads(local, false)).toBe(local);
  });
});

describe("the pencil edits every line of a bill (A-38)", () => {
  // Gold and silver at 3%, as a two-line sheet bill has them.
  const twoLines = () => ({ ...invoice([{ ...line(60000), qty: 10, rate: 6000 }, { ...line(9000), qty: 100, rate: 90 }]),
                            totalFromSheet: true });

  it("edits a bill's second line (A-38)", () => {
    const before = twoLines();
    const after = applyRowEdit(before, [{ qty: 10, rate: 6000 }, { qty: 100, rate: 95 }]);
    expect(after.items[1]).toMatchObject({ qty: 100, rate: 95, taxable: 9500, cgst: 142.5, sgst: 142.5, amount: 9785 });
    expect(after.subtotal).toBe(69500);
    expect(after.total).toBe(71585);
  });

  it("an unchanged save of a two-line bill keeps the sheet's total", () => {
    // Billed at the supplier's ₹71,070.40, 40 paise over its lines.
    const before = { ...twoLines(), total: 71070.4 };
    const after = applyRowEdit(before, [{ qty: 10, rate: 6000 }, { qty: 100, rate: 90 }]);
    expect(after.items).toEqual(before.items);
    expect([after.total, after.totalFromSheet]).toEqual([71070.4, true]);
  });

  it("a change on the second line alone works the total out and leaves the first as the sheet has it", () => {
    // The first line's sheet figures stay as they are, though 3% of its taxable value isn't quite its tax.
    const before = { ...twoLines(), total: 71070.4 };
    before.items[0] = { ...before.items[0], cgst: 900.01, amount: 61800.01 };
    const after = applyRowEdit(before, [{ qty: 10, rate: 6000 }, { qty: 101, rate: 90 }]);
    expect(after.items[0]).toEqual(before.items[0]);
    expect(after.items[1]).toMatchObject({ qty: 101, taxable: 9090, amount: 9362.7 });
    expect([after.total, after.totalFromSheet]).toEqual([71162.71, false]);
  });
});
