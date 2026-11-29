import { describe, expect, it } from "vitest";
import { round2, halveTax, formatMoney, formatRate, lineTaxable, roundedBill, billTotal, formatRoundOff, purchaseLine, roundOffLabel } from "./money";
import roundOffCases from "@/test/fixtures/round-off.json";
import purchaseCases from "@/test/fixtures/purchase-lines.json";

describe("round2", () => {
  it("quantizes a raw float sum to paise", () => {
    // The A8 case: a strict DecimalField rejects this outright.
    expect(10.1 + 20.2).not.toBe(30.3);
    expect(round2(10.1 + 20.2)).toBe(30.3);
  });

  it("leaves clean values alone", () => {
    for (const n of [0, 1, 100, 10300, 0.25, 16.49]) expect(round2(n)).toBe(n);
  });

  it("is idempotent", () => {
    for (const n of [10.005, 30.299999999999997, 1 / 3]) {
      expect(round2(round2(n))).toBe(round2(n));
    }
  });

  it("rounds a half paisa up, as the server's ROUND_HALF_UP does (H13)", () => {
    // 8.245 is 8.24499999… as a float, so Math.round(x * 100) gave 8.24 while
    // the server's Decimal gives 8.25 — the two halves of every odd-paise tax
    // came out swapped between the preview and the stored line.
    expect(round2(8.245)).toBe(8.25);
    expect(round2(1.005)).toBe(1.01);
    expect(round2(16.49 / 2)).toBe(8.25);
    expect(round2(-8.245)).toBe(-8.25);
  });

  it("treats junk as zero rather than NaN", () => {
    expect(round2(NaN)).toBe(0);
    expect(round2(undefined as any)).toBe(0);
  });
});

describe("halveTax", () => {
  it("halves an even tax exactly", () => {
    expect(halveTax(300)).toEqual({ cgst: 150, sgst: 150 });
  });

  it("keeps the odd paise instead of dropping it (A8)", () => {
    const { cgst, sgst } = halveTax(16.49);
    expect(round2(cgst + sgst)).toBe(16.49);
    // what shipped: both halves rounded independently
    const naive = Math.round((16.49 / 2) * 100) / 100;
    expect(round2(naive * 2)).not.toBe(16.49);
  });

  it("gives CGST the rounded-up half, as tax_rules.split_tax does (H13)", () => {
    expect(halveTax(16.49)).toEqual({ cgst: 8.25, sgst: 8.24 });
    expect(halveTax(0.01)).toEqual({ cgst: 0.01, sgst: 0 });
  });

  it("the halves always sum back to the tax", () => {
    for (let paise = 0; paise <= 2000; paise++) {
      const tax = paise / 100;
      const { cgst, sgst } = halveTax(tax);
      expect(round2(cgst + sgst)).toBe(round2(tax));
    }
  });

  it("never splits more than a paisa apart", () => {
    for (let paise = 0; paise <= 500; paise++) {
      const { cgst, sgst } = halveTax(paise / 100);
      // round2 the difference too — subtracting two floats reintroduces dust.
      expect(round2(Math.abs(cgst - sgst))).toBeLessThanOrEqual(0.01);
    }
  });
});

describe("formatMoney — paise by default (E6)", () => {
  it("keeps the paise the server stored", () => {
    // formatCurrency rounds to the rupee: Rs 57,596 for an invoice saved as 57,595.50.
    expect(formatMoney(57595.5)).toBe("₹57,595.50");
    expect(formatMoney(566.05)).toBe("₹566.05");
  });
  it("uses Indian grouping", () => {
    expect(formatMoney(1234567.89)).toBe("₹12,34,567.89");
  });
  it("can be asked for whole rupees where a dashboard tile wants them", () => {
    expect(formatMoney(57595.5, { paise: false })).toBe("₹57,596");
  });
  it("treats junk as zero", () => {
    expect(formatMoney(NaN)).toBe("₹0.00");
    expect(formatMoney(undefined as unknown as number)).toBe("₹0.00");
  });
});

describe("formatRate (B-09)", () => {
  // A rate keeps 3 decimals: whole rupees showed Rs 6,153.50 a gram as "Rs 6,154".
  it("shows a rate with its paise, and a third decimal when it has one", () => {
    expect(formatRate(6153.5)).toBe("₹6,153.50");
    expect(formatRate(6153.505)).toBe("₹6,153.505");
    expect(formatRate(1000)).toBe("₹1,000.00");
  });
});

describe("lineTaxable (B-28)", () => {
  it("is the amount less its tax, to the paisa", () => {
    expect(lineTaxable({ amount: 64163.81, igst: 1868.85 })).toBe(62294.96);
    expect(lineTaxable({ amount: 0.3, cgst: 0.1 })).toBe(0.2);
  });
});

describe("roundedBill — a sale's total to the rupee, as billing/tax_rules.rounded_bill (B-42)", () => {
  it.each(roundOffCases.bills)("$case", (bill) => {
    expect(roundedBill(bill.lines.map(Number))).toEqual({ roundOff: Number(bill.round_off), total: Number(bill.total) });
  });
});

describe("billTotal — the total the server will store, as billing/tax_rules.bill_total (B-42)", () => {
  it("rounds a new sale", () => {
    expect(billTotal([40000.24, 24173.08], { sale: true })).toEqual({ roundOff: -0.32, total: 64173 });
  });

  it("keeps the round-off stored when an edit leaves the lines' money, a bill from before round-off included", () => {
    expect(billTotal([64173.32], { sale: true, before: 64173.32, roundOff: 0 })).toEqual({ roundOff: 0, total: 64173.32 });
    expect(billTotal([64173.32], { sale: true, before: 64173.32, roundOff: -0.32 })).toEqual({ roundOff: -0.32, total: 64173 });
  });

  it("rounds again when an edit changes the money", () => {
    expect(billTotal([64648.67], { sale: true, before: 64173.32, roundOff: -0.32 })).toEqual({ roundOff: 0.33, total: 64649 });
  });

  it("keeps a purchase's own round-off", () => {
    expect(billTotal([5529.86, 26003.38], { sale: false, roundOff: -0.24 })).toEqual({ roundOff: -0.24, total: 31533 });
    expect(billTotal([5529.86, 26003.38], { sale: false })).toEqual({ roundOff: 0, total: 31533.24 });
  });
});

describe("formatRoundOff (B-42)", () => {
  it("signs it, as the PDF's (+) and (-) do", () => {
    expect([formatRoundOff(-0.32), formatRoundOff(0.5), formatRoundOff(0)]).toEqual(["−₹0.32", "+₹0.50", "₹0.00"]);
  });
});

describe("purchaseLine — a purchase line as billing/api/inward_bills_service.compute_lines books it (review of G8, I5)", () => {
  for (const c of purchaseCases.lines) {
    it(c.case, () => {
      // As typed: the server books quantity x rate from the text, to every decimal it has (re-review of G8, N1).
      const line = purchaseLine(c.qty, c.rate, Number(c.gst_rate), c.intra);
      expect([line.cgst, line.sgst, line.igst, line.amount]).toEqual([c.cgst, c.sgst, c.igst, c.amount].map(Number));
    });
  }
});

describe("roundOffLabel — past a rupee it isn't rounding (review of G8, S2)", () => {
  it.each([[0.48, "Round off"], [-0.48, "Round off"], [1, "Round off"], [-1, "Round off"]])("calls %s a %s", (n, label) => {
    expect(roundOffLabel(n)).toBe(label);
  });

  // A GSTR-2A purchase keeps the rest of the portal's value there, unchecked: its supplier's TCS or cess.
  it.each([1.01, 641.68, -5])("calls %s other charges", (n) => {
    expect(roundOffLabel(n)).toBe("Other charges");
  });
});
