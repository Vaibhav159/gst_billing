import { describe, expect, it } from "vitest";
import { bookedAmount, bookedTax, fromAiReading, gstinMisread, gstinWarning, linesWithoutRate, rateChoice, rateFromChoice, taxDiffers, totalDiffers } from "./aiImportLine";

describe("AI import review lines (M19)", () => {
  it("shows a stored rate as its slab, not rounded to one decimal", () => {
    // The box showed 0.25% as "0.3" and wrote 0.003 back.
    expect(rateChoice({ gst_tax_rate: 0.0025 })).toBe("0.25");
    expect(rateChoice({ gst_tax_rate: 0.03 })).toBe("3");
    expect(rateChoice({ gst_tax_rate: 0 })).toBe("0");
    expect(rateChoice({ gst_tax_rate: null })).toBe("");
  });

  it("writes a picked slab back as the stored fraction", () => {
    expect(rateFromChoice("0.25")).toBe(0.0025);
    expect(rateFromChoice("3")).toBe(0.03);
    expect(rateFromChoice("0")).toBe(0);
    expect(rateFromChoice("")).toBeNull();
  });

  it("shows the amount the server will store", () => {
    // The server recomputes qty x rate x (1 + r); the amount box was editable and ignored.
    expect(bookedAmount({ quantity: 10, rate: 10000, gst_tax_rate: 0.03 }, "outward")).toBe(103000);
    expect(bookedAmount({ quantity: 1, rate: 549.67, gst_tax_rate: 0.03 }, "outward")).toBe(566.16);
    // An unread rate: 3% on a sale (the server's default), nothing on a purchase.
    expect(bookedAmount({ quantity: 1, rate: 1000, gst_tax_rate: null }, "outward")).toBe(1030);
    expect(bookedAmount({ quantity: 1, rate: 1000, gst_tax_rate: null }, "inward")).toBe(1000);
  });
});

describe("rates the AI read (review of M19)", () => {
  // Gemini has to answer a number and answers 0 when a bill prints no per-line
  // rate, the usual jewellery bill with CGST/SGST @1.5% in its footer. Since M19
  // an explicit 0 is booked as 0%, so a 0 the AI read showed as a chosen "0%"
  // and the sale went in tax-free. As on the inward form (C1), a 0, a missing
  // rate or one off the slab list starts unchosen, and a person picks.
  it("starts a 0, a missing rate and an off-slab one unchosen, and keeps a slab", () => {
    const lines = [0, 0.03, 3, 0.25, 0.07, null].map((gst_tax_rate) => ({ quantity: 1, rate: 100, gst_tax_rate }));
    expect(fromAiReading({ line_items: lines }).line_items.map((l) => l.gst_tax_rate))
      .toEqual([null, 0.03, 0.03, 0.0025, null, null]);
  });

  it("counts the lines still waiting for a rate; a picked 0% isn't one", () => {
    expect(linesWithoutRate([{ gst_tax_rate: null }, { gst_tax_rate: 0 }, { gst_tax_rate: 0.03 }])).toBe(1);
  });
});

describe("the review's figures are the server's (review of M19)", () => {
  // The server reads a line's rate through the slab list (normalize_rate,
  // "fraction"): 0.25 is 0.25%, 1 is 1%, 3 is 3%. Taken raw, a Rs 1,00,000
  // line showed Rs 1,25,000, Rs 2,00,000 and Rs 4,00,000.
  it("books a rate the way the server reads it", () => {
    const at = (gst_tax_rate: number) => bookedAmount({ quantity: 1, rate: 100000, gst_tax_rate }, "outward");
    expect([at(0.25), at(1), at(3), at(0.0025), at(0.03)]).toEqual([100250, 101000, 103000, 100250, 103000]);
  });

  it("gives the tax the server will book", () => {
    expect(bookedTax({ quantity: 2, rate: 549.67, gst_tax_rate: 0.03 }, "outward")).toBe(32.98);
  });
});

describe("a weight with 4 decimals (review of B-12)", () => {
  // The document's money stands: a supplier's bill must match its GSTR-1, a sale the paper the buyer holds.
  // build_line_items stores the same figure (test_line_item_service.LineFiguresTests).
  it("shows the amount the server will store: Rs 62,294.96 taxable + Rs 1,868.85 tax", () => {
    expect(bookedAmount({ quantity: 10.1235, rate: 6153.5, gst_tax_rate: 0.03 }, "inward")).toBe(64163.81);
    expect(bookedTax({ quantity: 10.1235, rate: 6153.5, gst_tax_rate: 0.03 }, "inward")).toBe(1868.85);
  });
});

describe("taxDiffers: a bill whose booked tax isn't the tax it shows (A-01)", () => {
  // Rs 2,10,000 of gold showing CGST 3,150 + SGST 3,150: at 3% it books Rs 6,300, at 1.5% half of it.
  const bill = (rate: number, heads = { cgst_total: 3150, sgst_total: 3150, igst_total: 0 }) => ({
    line_items: [{ product_name: "Gold", quantity: 10, rate: 21000, gst_tax_rate: rate, amount: 0 }], ...heads });

  it("is false when they agree, to the rupee", () => {
    expect(taxDiffers(bill(0.03), "inward")).toBe(false);
    expect(taxDiffers(bill(0.03, { cgst_total: 3150.6, sgst_total: 3150, igst_total: 0 }), "inward")).toBe(false);
  });

  it("is true past a rupee", () => {
    expect(taxDiffers(bill(0.015), "inward")).toBe(true);
  });

  it("is false when the bill shows no tax to compare with", () => {
    expect(taxDiffers(bill(0.015, { cgst_total: 0, sgst_total: 0, igst_total: 0 }), "inward")).toBe(false);
  });

  it("is true when a bill with no IGST shows CGST without SGST, or the two unequal (review of P2-G1, M2c)", () => {
    // Its SGST unread, half the tax looked like all of it, and Create All booked gold at 1.5% unseen.
    expect(taxDiffers(bill(0.015, { cgst_total: 3150, sgst_total: 0, igst_total: 0 }), "inward")).toBe(true);
    expect(taxDiffers(bill(0.03, { cgst_total: 4200, sgst_total: 2100, igst_total: 0 }), "inward")).toBe(true);
    expect(taxDiffers(bill(0.03, { cgst_total: 3150.4, sgst_total: 3149.6, igst_total: 0 }), "inward")).toBe(false);
  });
});

describe("totalDiffers: a bill whose stored total isn't the total it shows (A-06)", () => {
  // Rs 2,10,000 of gold at 3%: Rs 2,16,300 to be stored.
  const bill = (total: number) => ({
    line_items: [{ product_name: "Gold", quantity: 10, rate: 21000, gst_tax_rate: 0.03, amount: 0 }], total_amount: total });

  it("is false when they agree, to the rupee", () => {
    expect(totalDiffers(bill(216300), "inward")).toBe(false);
    expect(totalDiffers(bill(216300.9), "inward")).toBe(false);
  });

  it("is true past a rupee, as for a bill whose tax rows were read as goods", () => {
    expect(totalDiffers(bill(72100), "inward")).toBe(true);
  });

  it("is false when the bill shows no total to compare with", () => {
    expect(totalDiffers(bill(0), "inward")).toBe(false);
  });
});

describe("gstinMisread: a GSTIN whose check digit fails (A-11)", () => {
  it("is true for one read wrong, as the reader got the firm's own 4 times in 9", () => {
    expect(gstinMisread({ customer_gst_number: "08ABMCS4821K1ZX" })).toBe(true);
  });

  it("is false for a GSTIN that checks, or none at all", () => {
    expect(gstinMisread({ customer_gst_number: "08AAGPL3375F1ZO" })).toBe(false);
    expect(gstinMisread({ customer_gst_number: " 08aagpl3375f1zo " })).toBe(false);
    expect(gstinMisread({ customer_gst_number: "" })).toBe(false);
    expect(gstinMisread({ customer_gst_number: "   " })).toBe(false);
  });
});

describe("gstinWarning: what's wrong with a misread GSTIN (review of P2-G1, S1)", () => {
  it("says it in the check's own words, as the audit's 16-character and check-digit reads need", () => {
    expect(gstinWarning({ customer_gst_number: "08DLFTFT2681H1ZV" })).toBe("A GSTIN is exactly 15 characters. Check it against the bill.");
    expect(gstinWarning({ customer_gst_number: "08ABMCS4821K1ZX" })).toBe("Check digit doesn't match — likely a typo. Check it against the bill.");
  });

  it("is empty for a GSTIN that checks, or none", () => {
    expect(gstinWarning({ customer_gst_number: "08AAGPL3375F1ZO" })).toBe("");
    expect(gstinWarning({ customer_gst_number: "" })).toBe("");
  });
});
