/**
 * The rules of the bills' table (board 3; A-32, A-17): what each bill needs, said in the board's words; which are ready
 * to create in one go; the chips; "Set for all" and "Apply". Create All said "Created 7, 17 failed — Review the failed
 * entries above", the reasons inside 24 cards about 21 screens long, 14 bills with no firm and 11 with rates to pick.
 */
import { describe, expect, it } from "vitest";
import type { Extracted, FileEntry, LineItem } from "./aiImportEntry";
import {
  applyRate, asPrinted, counts, ddmmyyyy, inFilter, isReady, linesToRate, rowState, setForAll, whatToCheck,
} from "./aiBatch";

const KIRAN = { id: 1, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" };
const AARAV = { id: 2, name: "AARAV JEWELLERS", gst_number: "08AARAV1234A1ZM" };

// Rs 1,03,000 of gold at 3%: Rs 1,06,090 as the bill shows it, its tax CGST 1,545 + SGST 1,545.
const line = (over: Partial<LineItem> = {}): LineItem => ({ product_name: "Gold Ornaments 22K", quantity: 10, rate: 10300,
  hsn_code: "711319", gst_tax_rate: 0.03, amount: 106090, unit: "gms", ...over });

/** Board 3's row 1187, read with nothing to check: SURAT GOLD's purchase by KIRAN GOLD HOUSE. */
function bill(over: Partial<FileEntry> = {}, ex: Partial<Extracted> = {}): FileEntry {
  return {
    id: "1187", file: new File(["jpeg"], "IMG_1187.jpg", { type: "image/jpeg" }), previewUrl: "blob:1187", type: "inward",
    status: "ready",
    extracted: {
      buyer_gst_number: KIRAN.gst_number, buyer_name: KIRAN.name, seller_gst_number: "08BBBBB0000B1ZT",
      seller_name: "SURAT GOLD", invoice_number: "1187", invoice_date: "2026-09-11", invoice_date_as_read: "",
      customer_name: "SURAT GOLD", customer_address: "", customer_gst_number: "08BBBBB0000B1ZT", customer_pan_number: "",
      customer_mobile_number: "", line_items: [line()], total_amount: 106090, cgst_total: 1545, sgst_total: 1545,
      igst_total: 0, ...ex,
    },
    matchedBusiness: KIRAN, businessOverrideId: "1", errorMsg: "", onFile: "", preview: "", typeConfirmed: true,
    creating: false, createdInvoiceId: null, expanded: false, keyIndex: null, keyTotal: null, interFirm: false,
    interFirmBuyer: null, firmMatch: { buyer: "gstin" }, ...over,
  };
}
const noFirm = { matchedBusiness: null, businessOverrideId: "", typeConfirmed: false };
const unread = (errorMsg: string) => bill({ status: "error", extracted: null, errorMsg, matchedBusiness: null, businessOverrideId: "" });
const LOCKED = "09/2026 is filed and locked for AARAV JEWELLERS — this create would make the books disagree with the "
  + "filed return. Unlock the month on the GST page first (the unlock is audit-logged).";

describe("what each bill needs (board 3's 'What to check')", () => {
  it("a bill read with nothing to check is Ready", () => {
    expect(isReady(bill())).toBe(true);
    expect(rowState(bill())).toBe("ready");
    expect(whatToCheck(bill())).toEqual({ words: "", tint: "none" });
  });

  it("says 'No firm: neither GSTIN is one of ours' for bill 1187", () => {
    const b = bill(noFirm);
    expect(whatToCheck(b)).toEqual({ words: "No firm: neither GSTIN is one of ours", tint: "amber" });
    expect([isReady(b), rowState(b)]).toEqual([false, "check"]);
  });

  it("says two of our firms have its GSTIN when they share it and the bill names neither (RR-6)", () => {
    const pair = [KIRAN, { ...KIRAN, id: 3, name: "KIRAN GOLD HOUSE PVT LTD" }];
    const b = bill({ matchedBusiness: null, businessOverrideId: "", sharedFirms: pair });
    expect(whatToCheck(b)).toEqual({ words: "No firm: two of your firms have its GSTIN", tint: "amber" });
    expect(whatToCheck(bill({ matchedBusiness: null, businessOverrideId: "", sharedFirms: [...pair, { ...KIRAN, id: 4 }] })).words)
      .toBe("No firm: 3 of your firms have its GSTIN");
    expect(isReady(b)).toBe(false);
  });

  it("a bill whose firm was found and un-picked on its card has no firm: it isn't Ready (review R4-3)", () => {
    // Its row named the firm found and Create All booked it there, while the card's own Create was off.
    const b = bill({ businessOverrideId: "" });
    expect(whatToCheck(b)).toEqual({ words: "No firm: pick one", tint: "amber" });
    expect([isReady(b), rowState(b)]).toEqual([false, "check"]);
  });

  it("a bill with Sale or Purchase picked and no firm isn't Ready (review R4-9's isReady survivor)", () => {
    const b = bill({ matchedBusiness: null, businessOverrideId: "", typeConfirmed: true });
    expect([isReady(b), rowState(b)]).toEqual([false, "check"]);
  });

  it("a line with no product isn't Ready, and says so: it was booked as \"Item\" with no HSN (review R4-6)", () => {
    const b = bill({}, { line_items: [line(), line({ product_name: "  " })] });
    expect(whatToCheck(b)).toEqual({ words: "Pick a product for line 2", tint: "amber" });
    expect(isReady(b)).toBe(false);
  });

  it("asks Sale or Purchase of a bill whose firm was picked but not its type", () => {
    const b = bill({ matchedBusiness: null, typeConfirmed: false });
    expect(whatToCheck(b)).toEqual({ words: "Pick Sale or Purchase", tint: "amber" });
    expect(isReady(b)).toBe(false);
  });

  it("counts the lines with no rate: '2 lines have no GST rate', '1 line has no GST rate'", () => {
    // Bill 1188: two of its lines read with no rate.
    const two = bill({}, { line_items: [line({ gst_tax_rate: null, amount: 25000 }), line({ gst_tax_rate: null, amount: 29250 })] });
    expect(whatToCheck(two)).toEqual({ words: "2 lines have no GST rate", tint: "amber" });
    const one = bill({}, { line_items: [line(), line({ gst_tax_rate: null })] });
    expect(whatToCheck(one).words).toBe("1 line has no GST rate");
    // A picked 0% is a rate.
    expect(whatToCheck(bill({}, { line_items: [line({ gst_tax_rate: 0 })], total_amount: 0, cgst_total: 0, sgst_total: 0 })).words).toBe("");
    expect([isReady(two), isReady(one)]).toEqual([false, false]);
  });

  it("says by how much the total differs: 'Total differs from the bill by ₹3,515' for 0412", () => {
    // BIKANER SILVER's 0412: Rs 2,00,000 at 3% is Rs 2,06,000 worked out; the bill shows Rs 2,02,485.
    const b = bill({}, { invoice_number: "0412", line_items: [line({ quantity: 1, rate: 200000, amount: 206000 })],
      total_amount: 202485, cgst_total: 3000, sgst_total: 3000 });
    expect(whatToCheck(b)).toEqual({ words: "Total differs from the bill by ₹3,515", tint: "amber" });
  });

  it("says by how much the tax differs: read at half its rate (A-01), or half of it unread", () => {
    const halfRate = bill({}, { line_items: [line({ quantity: 10, rate: 21000, gst_tax_rate: 0.015 })], total_amount: 0,
      cgst_total: 3150, sgst_total: 3150 });
    expect(whatToCheck(halfRate)).toEqual({ words: "Tax differs from the bill by ₹3,150", tint: "amber" });
    // Its SGST unread, gold at 1.5% added up: each head is ₹1,575 off the bill's (review of P2-G1, M2c).
    const halfUnread = bill({}, { line_items: [line({ quantity: 10, rate: 21000, gst_tax_rate: 0.015 })], total_amount: 0,
      cgst_total: 3150, sgst_total: 0 });
    expect(whatToCheck(halfUnread).words).toBe("Tax differs from the bill by ₹1,575");
  });

  it("shows what was read for a date it couldn't take: 'No date: read as \"15th of Sept\"'", () => {
    expect(whatToCheck(bill({}, { invoice_date: "", invoice_date_as_read: "15th of Sept" })))
      .toEqual({ words: 'No date: read as "15th of Sept"', tint: "amber" });
    expect(whatToCheck(bill({}, { invoice_date: "", invoice_date_as_read: "" })).words).toBe("No date read");
    expect(isReady(bill({}, { invoice_date: "" }))).toBe(false);
  });

  it("names the supplier's GSTIN on a purchase and the buyer's on a sale when the check digit fails", () => {
    // KAMAL GOLD's 77: its GSTIN read a character off (A-11).
    const misread = { customer_gst_number: "08ABMCS4821K1ZX" };
    expect(whatToCheck(bill({}, misread))).toEqual({ words: "Supplier GSTIN fails its check digit", tint: "amber" });
    expect(whatToCheck(bill({ type: "outward" }, misread)).words).toBe("Buyer GSTIN fails its check digit");
  });

  it("says a create the server refused in its words, 'Not created: …' (A-17)", () => {
    // AARAV's sale 0098, in a month filed and locked: the card said "Create failed."
    const b = bill({ type: "outward", matchedBusiness: AARAV, businessOverrideId: "2", errorMsg: LOCKED });
    expect(whatToCheck(b)).toEqual({ words: `Not created: ${LOCKED}`, tint: "red" });
    expect(rowState(b)).toBe("check");
  });

  it("says why a bill wasn't read, 'Not read: the bill reader is busy. Try again in a minute.'", () => {
    const b = unread("The bill reader is busy. Try again in a minute.");
    expect(whatToCheck(b)).toEqual({ words: "Not read: the bill reader is busy. Try again in a minute.", tint: "red" });
    expect(rowState(b)).toBe("notRead");
    // A first word in capitals stays as it is.
    expect(whatToCheck(unread("PDF pages past the first aren't read.")).words).toBe("Not read: PDF pages past the first aren't read.");
    expect(whatToCheck(unread("KIRAN can't import bills.")).words).toBe("Not read: KIRAN can't import bills.");
  });

  it("puts the read and create failures before the rest, and a missing firm before a missing rate", () => {
    const everything = bill({ ...noFirm, errorMsg: LOCKED }, {
      invoice_date: "", line_items: [line({ gst_tax_rate: null })], customer_gst_number: "08ABMCS4821K1ZX", total_amount: 1 });
    expect(whatToCheck(everything).words).toBe(`Not created: ${LOCKED}`);
    expect(whatToCheck({ ...everything, errorMsg: "" }).words).toBe("No firm: neither GSTIN is one of ours");
    expect(whatToCheck({ ...everything, errorMsg: "", ...{ businessOverrideId: "1" } }).words).toBe("Pick Sale or Purchase");
    const typed = { ...everything, errorMsg: "", businessOverrideId: "1", typeConfirmed: true };
    expect(whatToCheck(typed).words).toBe("No date read");
    const dated = { ...typed, extracted: { ...typed.extracted!, invoice_date: "2026-09-11" } };
    expect(whatToCheck(dated).words).toBe("1 line has no GST rate");
    const rated = { ...dated, extracted: { ...dated.extracted!, line_items: [line()] } };
    expect(whatToCheck(rated).words).toBe("Total differs from the bill by ₹1,06,089");
    const totalled = { ...rated, extracted: { ...rated.extracted!, total_amount: 106090, cgst_total: 1 } };
    expect(whatToCheck(totalled).words).toMatch(/^Tax differs from the bill by/);
    const taxed = { ...totalled, extracted: { ...totalled.extracted!, cgst_total: 1545 } };
    expect(whatToCheck(taxed).words).toBe("Supplier GSTIN fails its check digit");
    // Read at half its rate with its total read too: both differ, the total first.
    expect(whatToCheck(bill({}, { line_items: [line({ quantity: 10, rate: 21000, gst_tax_rate: 0.015 })], total_amount: 216300,
      cgst_total: 3150, sgst_total: 3150 })).words).toBe("Total differs from the bill by ₹3,150");
  });

  it("isn't Ready when its total, tax or GSTIN differs, or its create failed (A-01, A-06, A-11, A-17)", () => {
    expect(isReady(bill({}, { total_amount: 202485 }))).toBe(false);
    expect(isReady(bill({}, { cgst_total: 3090, sgst_total: 3090 }))).toBe(false);
    expect(isReady(bill({}, { customer_gst_number: "08ABMCS4821K1ZX" }))).toBe(false);
    expect(isReady(bill({ errorMsg: LOCKED }))).toBe(false);
  });

  it("isn't Ready while it's read or created, nor once created, on file or not read", () => {
    for (const over of [{ status: "pending" as const }, { status: "processing" as const }, { creating: true },
      { status: "created" as const }, { status: "duplicate" as const }]) {
      expect(isReady(bill(over)), JSON.stringify(over)).toBe(false);
    }
    expect(isReady(unread("The bill couldn't be read."))).toBe(false);
  });

  it("a tax warning is a note: the bill stays Ready", () => {
    const b = bill({ type: "outward" });
    expect(whatToCheck(b, [{ title: "The buyer's PAN" }, { title: "Cash of ₹2,00,000 or more" }]))
      .toEqual({ words: "The buyer's PAN", tint: "amber" });
    expect([isReady(b), rowState(b)]).toEqual([true, "ready"]);
  });

  it("says a bill on file in the server's words, a created one 'Created', one under way 'Reading…' or 'Creating…'", () => {
    expect(whatToCheck(bill({ status: "duplicate", onFile: "Bill J-28 of 14-09-2026 is already on file.", createdInvoiceId: 454 })))
      .toEqual({ words: "Bill J-28 of 14-09-2026 is already on file.", tint: "teal" });
    // On file at Create, where the server gives no words.
    expect(whatToCheck(bill({ status: "duplicate", createdInvoiceId: 454 }))).toEqual({ words: "On file already", tint: "teal" });
    expect(whatToCheck(bill({ status: "created", createdInvoiceId: 77 }))).toEqual({ words: "Created", tint: "green" });
    expect(whatToCheck(bill({ status: "processing", extracted: null }))).toEqual({ words: "Reading…", tint: "none" });
    expect(whatToCheck(bill({ status: "pending", extracted: null }))).toEqual({ words: "Reading…", tint: "none" });
    expect(whatToCheck(bill({ creating: true }))).toEqual({ words: "Creating…", tint: "none" });
  });

  it("a bill read as one on file is on file in the server's words, still to review, and no one's Ready (review of P2-G5a, I-1)", () => {
    // Bill 58 read as 53, and sale 53 on file: it stays "ready" to review, its own Create deciding whether it is that
    // bill. Counted Ready, Create All and the footer would have taken a bill only its card can tell apart.
    const read = bill({ id: "53", onFile: "Bill 53 of 11-09-2026 is already on file.", createdInvoiceId: 454 },
      { invoice_number: "53", line_items: [line({ gst_tax_rate: null })] });
    expect([rowState(read), isReady(read)]).toEqual(["onFile", false]);
    expect(whatToCheck(read)).toEqual({ words: "Bill 53 of 11-09-2026 is already on file.", tint: "teal" });
    // Its own Create under way says so.
    expect(rowState({ ...read, creating: true })).toBe("creating");
    expect(counts([read, bill()])).toMatchObject({ ready: 1, onFile: 1, check: 0 });
    // Set for all and Apply leave it to its card, as they leave a bill Create found on file (ruling 4).
    const shown = new Set(["53"]);
    expect([setForAll([{ ...read, ...noFirm }], shown, "1", "inward"), applyRate([read], shown, 3), linesToRate([read], shown)])
      .toEqual([[], [], 0]);
  });
});

describe("a rate at half a slab, with nothing on the bill to check it (rerun NEW 2)", () => {
  // The rerun's KIRAN sale: gold 20 g × 6,000 read at 1.5%, half of 3%, its CGST, SGST and total not read. Nothing
  // could be compared, so it was Ready, and Create All booked half its credit (the CA's half-rate rule: flagged, left).
  const gold = (rate: number) => line({ quantity: 20, rate: 6000, gst_tax_rate: rate, amount: 0 });
  const edge = (ex: Partial<Extracted> = {}) => bill({ type: "outward" },
    { line_items: [gold(0.015)], cgst_total: 0, sgst_total: 0, igst_total: 0, total_amount: 0, ...ex });
  const HELD = "GST 1.5% is half of 3%, and the bill shows no tax or total to check it: pick the rate";

  it("is held, saying so, and isn't counted Ready", () => {
    expect(whatToCheck(edge())).toEqual({ words: HELD, tint: "amber" });
    expect([isReady(edge()), rowState(edge())]).toEqual([false, "check"]);
    expect(counts([edge(), bill()])).toMatchObject({ ready: 1, check: 1 });
    // Its figures not given at all, as a reader may leave them out, it's the same.
    const unsaid = edge({ cgst_total: undefined, sgst_total: undefined, igst_total: undefined, total_amount: undefined });
    expect([whatToCheck(unsaid).words, isReady(unsaid)]).toEqual([HELD, false]);
  });

  it("names the line on a bill of more than one", () => {
    expect(whatToCheck(edge({ line_items: [gold(0.03), gold(0.015)] })).words)
      .toBe("GST 1.5% on line 2 is half of 3%, and the bill shows no tax or total to check it: pick the rate");
  });

  it("with its total read, still says the total differs", () => {
    expect(whatToCheck(edge({ total_amount: 123600 })).words).toBe("Total differs from the bill by ₹1,800");
    // With its tax read, the tax.
    expect(whatToCheck(edge({ cgst_total: 1800, sgst_total: 1800 })).words).toBe("Tax differs from the bill by ₹1,800");
  });

  it("a full 3% line with no tax or total read is still Ready, as is the same bill once 3% is picked", () => {
    const full = edge({ line_items: [gold(0.03)] });
    expect([isReady(full), whatToCheck(full)]).toEqual([true, { words: "", tint: "none" }]);
    // A 0% line is no half of anything.
    expect(isReady(edge({ line_items: [gold(0)] }))).toBe(true);
  });
});

describe("the chips and the filters", () => {
  it("the chips add up to every bill; 'Needs a look' shows the unread too", () => {
    const bills = [bill({ id: "a" }), bill({ id: "b" }), bill({ id: "c", ...noFirm }), bill({ id: "d" }, { invoice_date: "" }),
      bill({ id: "e", status: "duplicate", onFile: "Bill 53 of 11-09-2026 is already on file." }), unread("The bill couldn't be read."),
      bill({ id: "g", status: "pending", extracted: null }), bill({ id: "h", status: "processing", extracted: null }),
      bill({ id: "i", creating: true }), bill({ id: "j", status: "created" })];
    const n = counts(bills);
    expect(n).toEqual({ ready: 2, check: 2, onFile: 1, notRead: 1, reading: 2, creating: 1, created: 1 });
    expect(Object.values(n).reduce((s, v) => s + v, 0)).toBe(bills.length);
    expect(["check", "notRead", "ready", "onFile", "reading", "creating", "created"].filter((s) => inFilter("check", s as never)))
      .toEqual(["check", "notRead"]);
    expect(["check", "notRead", "ready", "onFile", "reading"].filter((s) => inFilter("ready", s as never))).toEqual(["ready"]);
    expect(["check", "notRead", "ready", "onFile", "created"].filter((s) => inFilter("onFile", s as never))).toEqual(["onFile"]);
    expect(["check", "notRead", "ready", "onFile", "reading", "creating", "created"].every((s) => inFilter("all", s as never))).toBe(true);
  });
});

describe("Set for all and Apply", () => {
  it("Set for all fills a firm and type only where the bill gave none and no one picked one", () => {
    const rows = [
      bill({ id: "1187", ...noFirm }),
      // AARAV JEWELLERS' sale 0098, found on the bill: overwritten, a sale would be booked as KIRAN's purchase.
      bill({ id: "0098", type: "outward", matchedBusiness: AARAV, businessOverrideId: "2", errorMsg: LOCKED }),
      bill({ id: "firm-picked", matchedBusiness: null, businessOverrideId: "1", typeConfirmed: false }),
      bill({ id: "sale-picked", type: "outward", matchedBusiness: null, businessOverrideId: "", typeConfirmed: true }),
      // Left alone however they stand: inter-firm (its firm locked, A-13), created, on file, not read, under way.
      bill({ id: "inter-firm", interFirm: true, typeConfirmed: false, businessOverrideId: "", matchedBusiness: null }),
      bill({ id: "created", status: "created", ...noFirm }),
      bill({ id: "on-file", status: "duplicate", ...noFirm }),
      { ...unread("The bill couldn't be read."), id: "unread", typeConfirmed: false },
      bill({ id: "reading", status: "processing", extracted: null, ...noFirm }),
      bill({ id: "creating", creating: true, ...noFirm }),
      bill({ id: "not-shown", ...noFirm }),
    ];
    const shown = new Set(rows.map((r) => r.id).filter((id) => id !== "not-shown"));
    expect(setForAll(rows, shown, "1", "inward")).toEqual([
      { id: "1187", patch: { businessOverrideId: "1", type: "inward", typeConfirmed: true } },
      { id: "firm-picked", patch: { type: "inward", typeConfirmed: true } },
      { id: "sale-picked", patch: { businessOverrideId: "1" } },
    ]);
    expect(setForAll(rows, new Set(["0098", "inter-firm", "created"]), "1", "inward")).toEqual([]);
  });

  it("Set for all leaves the type alone until one is picked (R4's S-3, the user's choice)", () => {
    // A sale read with our GSTIN misread: a press meant for its firm must not make it a purchase from its buyer.
    const rows = [
      bill({ id: "1187", ...noFirm }),
      bill({ id: "firm-picked", matchedBusiness: null, businessOverrideId: "1", typeConfirmed: false }),
    ];
    expect(setForAll(rows, new Set(["1187", "firm-picked"]), "1", "")).toEqual([
      { id: "1187", patch: { businessOverrideId: "1" } },
    ]);
  });

  it("Apply sets the slab on the lines with no rate, on the rows shown only, and keeps a 0% picked", () => {
    const rows = [
      bill({ id: "1188" }, { line_items: [line({ gst_tax_rate: null }), line(), line({ gst_tax_rate: 0 }), line({ gst_tax_rate: null })] }),
      bill({ id: "not-shown" }, { line_items: [line({ gst_tax_rate: null })] }),
      bill({ id: "created", status: "created" }, { line_items: [line({ gst_tax_rate: null })] }),
      bill({ id: "creating", creating: true }, { line_items: [line({ gst_tax_rate: null })] }),
      unread("The bill couldn't be read."),
    ];
    const shown = new Set(["1188", "created", "creating", "1187"]);
    expect(linesToRate(rows, shown)).toBe(2);
    const patches = applyRate(rows, shown, 3);
    expect(patches.map((p) => p.id)).toEqual(["1188"]);
    expect(patches[0].patch.extracted!.line_items.map((li) => li.gst_tax_rate)).toEqual([0.03, 0.03, 0, 0.03]);
    // The rest of the read stays as it was.
    expect(patches[0].patch.extracted!.invoice_number).toBe("1187");
    expect(applyRate(rows, shown, 0.25)[0].patch.extracted!.line_items[0].gst_tax_rate).toBe(0.0025);
  });
});

describe("figures as board 3 prints them", () => {
  it("a bill's total as printed: ₹1,06,090 whole, ₹2,16,299.60 with paise", () => {
    expect([asPrinted(106090), asPrinted(216299.6), asPrinted(3515), asPrinted(0.5)]).toEqual(["₹1,06,090", "₹2,16,299.60", "₹3,515", "₹0.50"]);
  });

  it("dates as dd-mm-yyyy from the read", () => {
    expect([ddmmyyyy("2026-09-11"), ddmmyyyy("2027-03-31"), ddmmyyyy("2026-04-01"), ddmmyyyy("")]).toEqual(["11-09-2026", "31-03-2027", "01-04-2026", ""]);
  });
});
