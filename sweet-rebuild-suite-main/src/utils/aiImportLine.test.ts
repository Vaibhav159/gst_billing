import { describe, expect, it } from "vitest";
import type { FileEntry } from "./aiImportEntry";
import { workedOut } from "./aiBatch";
import { asMatched, bookedAmount, bookedTax, bookedTaxable, booksIgst, fromAiReading, gstinMisread, gstinWarning, lineNote, linesWithoutProduct, linesWithoutRate, pickProductWords, rateChoice, rateFromChoice, storedTotal, taxDiffers, taxHeads, totalDiffers, withProduct } from "./aiImportLine";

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

// Board 1's bill: JAIPUR BULLION's J-28 to KIRAN GOLD HOUSE, printed at ₹3,32,804.
const J28 = [
  { quantity: 29.197, rate: 8026.06, gst_tax_rate: 0.03 },
  { quantity: 1.829, rate: 40552.19, gst_tax_rate: 0.0025 },
  { quantity: 1, rate: 15661.08, gst_tax_rate: 0.05 },
  { quantity: 12, rate: 45, gst_tax_rate: 0.18 },
];

describe("lineNote: what the product list replaced on a line, said under it (A-16, board 1)", () => {
  it("names the bill's own words and HSN where the list's were taken", () => {
    expect(lineNote({ product_name: "Gold Ornaments 22K", printed_name: "22K Gold Ornaments (916)", hsn_code: "711319",
      hsn_as_read: "7113" }, true)).toBe('Read as "22K Gold Ornaments (916)" with HSN 7113: the list\'s name and full HSN taken');
    expect(lineNote({ product_name: "Hallmarking Charges", printed_name: "Hallmarking", hsn_code: "998346" }, true))
      .toBe('Read as "Hallmarking": the list\'s name taken');
    expect(lineNote({ product_name: "Gold Ornaments 22K", printed_name: "Gold Ornaments 22K", hsn_code: "711319",
      hsn_as_read: "7113" }, true)).toBe("Read with HSN 7113: the list's full HSN taken");
  });

  it("calls it the full HSN only while it still starts with the one read (review of P2-G5a, M-13)", () => {
    expect(lineNote({ product_name: "Gold Ornaments 22K", printed_name: "Gold Ornaments 22K", hsn_code: "710813",
      hsn_as_read: "7113" }, true)).toBe("Read with HSN 7113: the list's HSN taken");
  });

  it("says only what was read for a name that isn't the list's (review of P2-G5a, M-12)", () => {
    // Rule 2 keeps the bill's own short description for goods not on the list, a part or SKU code left out: the note
    // said the list's name was taken, and the product counts need to know it wasn't.
    expect(lineNote({ product_name: "Gold Chain 22K", printed_name: "SKU-1234 Gold Chain 22K", hsn_code: "7113" }, false))
      .toBe('Read as "SKU-1234 Gold Chain 22K"');
  });

  it("says a line is as on the bill, its case and spacing aside, and nothing when the bill's words weren't read", () => {
    expect(lineNote({ product_name: "Making Charges (Job Work)", printed_name: "Making  charges (job work)",
      hsn_code: "998892" }, true)).toBe("As on the bill");
    expect(lineNote({ product_name: "Gold", hsn_code: "7113" }, false)).toBe("");
  });
});

describe("storedTotal: the bill's total as the server stores it (P2-G1, S2)", () => {
  it("keeps a purchase's printed total within a rupee of its lines, the rest its round-off (A-40)", () => {
    expect(storedTotal({ line_items: J28, total_amount: 332804 }, "inward")).toEqual({ total: 332804, roundOff: 0.31, asShown: true });
    // Further off it's a misread: the lines' sum, the bill's own total shown beside it.
    expect(storedTotal({ line_items: J28, total_amount: 330000 }, "inward")).toEqual({ total: 332803.69, roundOff: 0, asShown: false });
    expect(storedTotal({ line_items: J28, total_amount: 0 }, "inward")).toEqual({ total: 332803.69, roundOff: 0, asShown: false });
  });

  it("rounds a sale to the rupee, half up (B-42), as shown only when that is the bill's own total", () => {
    const sale = (rate: number, total: number) => storedTotal({ line_items: [{ quantity: 1, rate, gst_tax_rate: 0 }], total_amount: total }, "outward");
    expect(sale(1000.4, 1000)).toEqual({ total: 1000, roundOff: -0.4, asShown: true });
    expect(sale(999.5, 1000)).toEqual({ total: 1000, roundOff: 0.5, asShown: true });
    expect(sale(1000.4, 1001)).toEqual({ total: 1000, roundOff: -0.4, asShown: false });
  });
});

describe("taxHeads: the heads the server books, each line's tax split as split_tax splits it", () => {
  it("halves each line's tax, CGST the half rounded up", () => {
    expect(taxHeads(J28, "inward", false)).toEqual({ cgst: 4047.9, sgst: 4047.88, igst: 0 });
  });

  it("books it all as IGST across States", () => {
    expect(taxHeads(J28, "inward", true)).toEqual({ cgst: 0, sgst: 0, igst: 8095.78 });
  });

  it("adds the heads up to the paisa: ₹10.10 and ₹20.20 of tax are ₹30.30, not 30.299999999999997", () => {
    const lines = [{ quantity: 1, rate: 202, gst_tax_rate: 0.05 }, { quantity: 1, rate: 404, gst_tax_rate: 0.05 }];
    expect(taxHeads(lines, "inward", true).igst).toBe(30.3);
    expect(taxHeads(lines, "inward", false)).toEqual({ cgst: 15.15, sgst: 15.15, igst: 0 });
  });
});

describe("booksIgst: whether the server books the tax as IGST (supply_interstate)", () => {
  const firm = { gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" };
  const bill = (over: Record<string, unknown> = {}) => ({ customer_gst_number: "", customer_state_name: "", cgst_total: 0,
    sgst_total: 0, igst_total: 0, place_of_supply: "", ...over });

  it("takes a purchase's supplier's State, by GSTIN else as read, against the firm's", () => {
    expect(booksIgst("inward", bill({ customer_gst_number: "08BBBBB0000B1ZT" }), firm)).toBe(false);
    expect(booksIgst("inward", bill({ customer_gst_number: "24AAACG1234A1Z5" }), firm)).toBe(true);
    expect(booksIgst("inward", bill({ customer_state_name: "GUJARAT" }), firm)).toBe(true);
    // Unknown on either side is local, the safe default.
    expect(booksIgst("inward", bill({ customer_gst_number: "24AAACG1234A1Z5" }), {})).toBe(false);
  });

  it("takes a sale's place from the heads it charged, else the place it prints, else where the goods were handed over", () => {
    const buyer24 = { customer_gst_number: "24AAACG1234A1Z5" };
    expect(booksIgst("outward", bill({ ...buyer24, cgst_total: 1500, sgst_total: 1500 }), firm)).toBe(false);
    expect(booksIgst("outward", bill({ ...buyer24, igst_total: 3000 }), firm)).toBe(true);
    expect(booksIgst("outward", bill({ place_of_supply: "24" }), firm)).toBe(true);
    // A walk-in from Gujarat at the counter pays CGST + SGST (IGST Act s.10(1)(a)); a registered buyer's goods go there.
    expect(booksIgst("outward", bill({ customer_state_name: "GUJARAT" }), firm)).toBe(false);
    expect(booksIgst("outward", bill(buyer24), firm)).toBe(true);
  });

  it("a place it works out as 99 is none, the parties deciding, as the server stores it (the place-99 ruling)", () => {
    // A bill printing place 99, the Centre's jurisdiction and no place goods go: none, so a walk-in's is local.
    expect(booksIgst("outward", bill({ place_of_supply: "99" }), firm)).toBe(false);
    expect(booksIgst("outward", bill({ customer_gst_number: "08BBBBB0000B1ZT", place_of_supply: "99" }), firm)).toBe(false);
    expect(booksIgst("outward", bill({ customer_gst_number: "24AAACG1234A1Z5", place_of_supply: "99" }), firm)).toBe(true);
    // Checked at the chain's end: an IGST bill to a buyer of 99 stays IGST. Dropped inside the chain, its 99 fell back
    // to the counter's place, and it was booked CGST + SGST.
    expect(booksIgst("outward", bill({ customer_state_name: "CENTRE JURISDICTION", igst_total: 3000 }), firm)).toBe(true);
    expect(booksIgst("outward", bill({ customer_state_name: "CENTRE JURISDICTION", cgst_total: 1500, sgst_total: 1500 }), firm)).toBe(false);
  });
});


describe("withProduct: a product picked for a line (A-16; review of P2-G5a, M-9)", () => {
  const diamonds = { name: "Cut & Polished Diamonds", hsn: "710239", gstRate: 0.25, defaultUnit: "ct" };
  const gold = { name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" };
  const unread = { product_name: "Ornaments", unit: "", gst_tax_rate: null, hsn_code: "" };
  const fields = (li: { unit?: string; gst_tax_rate: number | null; hsn_code: string }) => [li.unit, li.gst_tax_rate, li.hsn_code];

  it("fills only what the bill didn't show, and the list's HSN over a blank or short one", () => {
    expect(fields(withProduct(unread, gold))).toEqual(["gms", 0.03, "711319"]);
    expect(fields(withProduct({ product_name: "CPD", unit: "ct", gst_tax_rate: 0.03, hsn_code: "7102" }, diamonds)))
      .toEqual(["ct", 0.03, "710239"]);
    // Another HSN than the list's stays as the bill has it, as match_products keeps it.
    expect(withProduct({ ...unread, hsn_code: "7117" }, gold).hsn_code).toBe("7117");
  });

  it("a second pick replaces what the first filled: gold isn't left at 0.25% in carats", () => {
    expect(fields(withProduct(withProduct(unread, diamonds), gold))).toEqual(["gms", 0.03, "711319"]);
    // The bill's own HSN, unit and rate stand through both.
    const shown = { product_name: "Ornaments", unit: "ct", gst_tax_rate: 0.03, hsn_code: "7117" };
    expect(fields(withProduct(withProduct(shown, diamonds), gold))).toEqual(["ct", 0.03, "7117"]);
  });

  it("keeps a field put right by hand since the last pick", () => {
    const picked = withProduct(unread, diamonds);
    expect(fields(withProduct({ ...picked, unit: "gms" }, gold))).toEqual(["gms", 0.03, "711319"]);
    expect(fields(withProduct({ ...picked, gst_tax_rate: 0.05 }, gold))).toEqual(["gms", 0.05, "711319"]);
  });

  it("a product with no rate or unit of its own leaves those as the bill had them, not as the last pick did", () => {
    expect(fields(withProduct(withProduct(unread, diamonds), { name: "Making charges", hsn: "", gstRate: null, defaultUnit: "" })))
      .toEqual(["", null, ""]);
  });
});

describe("a line the server's match filled from the list (re-check RC2-2)", () => {
  const diamonds = { name: "Cut & Polished Diamonds", hsn: "710239", gstRate: 0.25, defaultUnit: "ct" };
  const gold = { name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" };
  const fields = (li: { unit?: string; gst_tax_rate: number | null; hsn_code: string }) => [li.unit, li.gst_tax_rate, li.hsn_code];
  const read = (...lines: Array<{ product_name: string; unit: string; hsn_code: string; gst_tax_rate: number | null;
    hsn_as_read?: string; from_list?: Array<"unit" | "hsn_code"> }>) => fromAiReading({ line_items: lines }).line_items;

  it("a pick replaces what the match filled, as it replaces its own pick's; the read's word for it isn't kept", () => {
    const [line] = read({ product_name: "Cut & Polished Diamonds", unit: "ct", hsn_code: "710239", gst_tax_rate: 0, from_list: ["unit", "hsn_code"] });
    expect(line).not.toHaveProperty("from_list");
    expect(fields(withProduct(line, gold))).toEqual(["gms", 0.03, "711319"]);
    expect(fields(withProduct(withProduct(line, gold), diamonds))).toEqual(["ct", 0.0025, "710239"]);
  });

  it("keeps what the bill printed: its own unit and HSN, and the short HSN the list's full one replaced", () => {
    const [own, short] = read(
      { product_name: "Gold Ornaments 22K", unit: "pcs", hsn_code: "7117", gst_tax_rate: 0.03, from_list: [] },
      { product_name: "Gold Ornaments 22K", unit: "ct", hsn_code: "711319", hsn_as_read: "7113", gst_tax_rate: null, from_list: ["hsn_code"] });
    expect(fields(withProduct(own, diamonds))).toEqual(["pcs", 0.03, "7117"]);
    expect(fields(withProduct(short, diamonds))).toEqual(["ct", 0.0025, "7113"]);
  });

  it("on a card read before the match said so, a listed line with that product's unit and HSN is taken as matched", () => {
    const list = [gold, diamonds];
    const old = { product_name: "Cut & Polished Diamonds", unit: "ct", hsn_code: "710239", gst_tax_rate: null };
    expect(fields(withProduct(asMatched(old, list), gold))).toEqual(["gms", 0.03, "711319"]);
    // Not one with a unit or HSN of its own, one whose short HSN was read, one picked since, or one not on the list.
    expect(fields(withProduct(asMatched({ ...old, unit: "pcs" }, list), gold))).toEqual(["pcs", 0.03, "710239"]);
    expect(fields(withProduct(asMatched({ ...old, hsn_code: "7102" }, list), gold))).toEqual(["ct", 0.03, "7102"]);
    expect(asMatched({ ...old, hsn_as_read: "7102" }, list)).not.toHaveProperty("picked");
    const picked = withProduct({ product_name: "CPD", unit: "", gst_tax_rate: null, hsn_code: "" }, diamonds);
    expect(asMatched(picked, list)).toBe(picked);
    expect(asMatched({ ...old, product_name: "Polki" }, list)).not.toHaveProperty("picked");
    // A line read since says what the match filled, so it's never guessed.
    const [bills] = read({ product_name: "Gold Ornaments 22K", unit: "gms", hsn_code: "711319", gst_tax_rate: null, from_list: [] });
    expect(fields(withProduct(asMatched(bills, list), diamonds))).toEqual(["gms", 0.0025, "711319"]);
  });
});

describe("the card's figures to the paisa, as the server books an AI line in Decimals (review R4-4)", () => {
  // In floats 1 gold-like line in 60 showed a taxable a paisa under what Create books (line_items, source "ai":
  // to_paise(qty x rate), then split_tax of that times the rate).
  const li = (quantity: number, rate: number, gst_tax_rate: number) => ({ quantity, rate, gst_tax_rate });

  it("0.013 g at Rs 6,235 is Rs 81.055 exactly: Rs 81.06 taxable and Rs 83.49 with its tax, not 81.05 and 83.48", () => {
    const l = li(0.013, 6235, 0.03);
    expect([bookedTaxable(l), bookedTax(l, "inward"), bookedAmount(l, "inward")]).toEqual([81.06, 2.43, 83.49]);
    expect(storedTotal({ line_items: [l], total_amount: 0 }, "inward").total).toBe(83.49);
    expect(workedOut({ type: "inward", extracted: { line_items: [l] } } as unknown as FileEntry)).toBe(83.49);
  });

  it("0.107 g at Rs 8,950.90 at 18% is Rs 172.395 of tax exactly: Rs 172.40, CGST 86.20 + SGST 86.20", () => {
    const l = li(0.107, 8950.9, 0.18);
    expect(bookedTax(l, "outward")).toBe(172.4);
    expect(taxHeads([l], "outward", false)).toEqual({ cgst: 86.2, sgst: 86.2, igst: 0 });
  });

  it("3 at Rs 1.005 is Rs 3.015 exactly: Rs 3.02", () => {
    expect(bookedAmount(li(3, 1.005, 0), "inward")).toBe(3.02);
    // 2.135 g at Rs 5,999 is Rs 12,807.865.
    expect(bookedTaxable(li(2.135, 5999, 0.03))).toBe(12807.87);
  });
});

describe("linesWithoutProduct (review R4-6)", () => {
  it("names each line with no product, one picked or the bill's own name being one", () => {
    const lines = [{ product_name: "Gold Ornaments 22K" }, { product_name: "" }, { product_name: "Making charges" }, { product_name: " " }];
    expect(linesWithoutProduct(lines)).toEqual([2, 4]);
    expect(linesWithoutProduct([])).toEqual([]);
    expect([pickProductWords(lines), pickProductWords(lines.slice(0, 2)), pickProductWords(lines.slice(0, 1))])
      .toEqual(["Pick a product for lines 2 and 4", "Pick a product for line 2", ""]);
  });
});

describe("the rupee's edges, as the server keeps them (review R4-9)", () => {
  // Rs 1,000 at 3%: Rs 30 of tax, Rs 1,030 with it.
  const lines = [{ quantity: 1, rate: 1000, gst_tax_rate: 0.03 }];

  it("keeps a purchase's printed total exactly Rs 1 from its lines, as the bill shows (ai_import's <= 1, A-40)", () => {
    expect(storedTotal({ line_items: lines, total_amount: 1031 }, "inward")).toEqual({ total: 1031, roundOff: 1, asShown: true });
    expect(storedTotal({ line_items: lines, total_amount: 1029 }, "inward")).toEqual({ total: 1029, roundOff: -1, asShown: true });
    expect(storedTotal({ line_items: lines, total_amount: 1031.01 }, "inward").total).toBe(1030);
  });

  it("a total or a tax exactly Rs 1 from the bill's doesn't differ; a paisa past it does", () => {
    expect(totalDiffers({ line_items: lines, total_amount: 1031 }, "inward")).toBe(false);
    expect(totalDiffers({ line_items: lines, total_amount: 1031.01 }, "inward")).toBe(true);
    expect(taxDiffers({ line_items: lines, cgst_total: 15.5, sgst_total: 15.5, igst_total: 0 }, "inward")).toBe(false);
    expect(taxDiffers({ line_items: lines, cgst_total: 15.51, sgst_total: 15.5, igst_total: 0 }, "inward")).toBe(true);
  });
});
