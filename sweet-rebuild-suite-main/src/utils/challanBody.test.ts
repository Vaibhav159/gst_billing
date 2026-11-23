/**
 * CHECK-3's C3-1, the challan's half: "is the challan on file what this form sends?" is answered from the body Create
 * challan sends (`challanBody`), every field of it compared or named as left out on purpose (`CHALLAN_FIELDS`, and
 * billIntent.ts's LINE_FIELDS for its pieces), each as the server keeps it.
 */
import { describe, expect, it } from "vitest";
import type { DjangoChallan } from "@/types/api";
import { LINE_FIELDS, UNIT_ALIASES } from "./billIntent";
import { CHALLAN_FIELDS, challanBody, challanDiffers } from "./challanBody";
import type { BillHeader, DraftLine } from "./invoiceDraft";
import { itemUnits } from "./mockData";

const FORM: BillHeader = { businessId: "1", customerId: "5", invoiceNumber: "DC/2026-27/15", date: "2026-11-16", type: "OUTWARD", paymentMode: "",
  isIGST: false, placeOfSupply: "08" };
// A piece as the form holds it: 10 g of Gold Ornaments 22K at ₹6,000, 3%.
const PIECE = { _key: "k1", productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" } as unknown as DraftLine;
const SILVER = { ...PIECE, _key: "k2", productId: "8", productName: "Silver Utensils", hsn: "711411", qty: "2", rate: "90" } as unknown as DraftLine;
// A piece as the server keeps it (services/line_items.py, source "form"): 3 places, the rate a 4-place fraction.
const kept = (over: Record<string, unknown> = {}) => ({ id: 301, position: 0, state: "with_buyer", product_name: "Gold Ornaments 22K", hsn_code: "711319",
  unit: "gms", quantity: "10.000", rate: "6000.000", gst_tax_rate: "0.0300", cgst: "900.00", sgst: "900.00", igst: "0.00", amount: "61800.00", ...over });
const onFile = (over: Partial<DjangoChallan> = {}, lines = [kept()]): DjangoChallan => ({
  id: 31, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, challan_number: "DC/2026-27/15", challan_date: "2026-11-16",
  note: "By hand", place_of_supply: "08", party_name: "LOCAL BUYER", party_address: "", party_gstin: "", party_state: "RAJASTHAN",
  lines, ...over,
} as unknown as DjangoChallan);
const sent = (over: Partial<BillHeader> = {}, items: DraftLine[] = [PIECE], note = "By hand") => challanBody({ ...FORM, ...over }, items, note);

describe("CHALLAN_FIELDS: every field Create challan sends is compared or left out on purpose", () => {
  it("names every field of the body and of its lines, and every name is a field the body sends", () => {
    // With its key, as Create challan sends it (the scoped review's FS-1: the create is given this body itself).
    const every = challanBody(FORM, [PIECE], "By hand", "key-of-challan-15");
    expect(every.intent_key).toBe("key-of-challan-15");
    expect(Object.keys(every).filter((k) => !(k in CHALLAN_FIELDS))).toEqual([]);
    expect(Object.keys(CHALLAN_FIELDS).filter((k) => !(k in every))).toEqual([]);
    expect(Object.keys(every.lines![0]).filter((k) => !(k in LINE_FIELDS))).toEqual([]);
    expect(challanDiffers(every, onFile())).toEqual([]);
  });

  // As PR 3's C3R-2 test: asked of a form that has every field, a field sent only when set shows up.
  it("names every field the body can send, asked of a form that has every field", () => {
    const every: object = new Proxy({}, { get: () => "1", has: () => true });
    const body = challanBody(every as BillHeader, [], "x");
    expect(Object.keys(body).filter((k) => !(k in CHALLAN_FIELDS))).toEqual([]);
  });

  it("finds each field named as compared different when it alone is changed", () => {
    const body = sent();
    const other: Record<string, unknown> = { business: "2", customer: "13", challan_number: "DC/2026-27/16", challan_date: "2026-11-17",
      place_of_supply: "27", note: "By courier, AWB 991" };
    for (const [field, how] of Object.entries(CHALLAN_FIELDS)) {
      if (how !== true || field === "lines") continue;
      expect(field in other, field).toBe(true);
      expect(challanDiffers({ ...body, [field]: other[field] }, onFile()), field).not.toEqual([]);
    }
    const line = body.lines![0] as unknown as Record<string, unknown>;
    const otherLine: Record<string, unknown> = { product_name: "Silver Utensils", hsn_code: "711411", unit: "tola", quantity: 9, rate: 5000, gst_tax_rate: 0.05 };
    for (const [field, how] of Object.entries(LINE_FIELDS)) {
      if (how !== true) continue;
      expect(challanDiffers({ ...body, lines: [{ ...line, [field]: otherLine[field] }] as never }, onFile()), field).not.toEqual([]);
    }
    expect(challanDiffers({ ...body, lines: [] }, onFile())).not.toEqual([]);
  });

  it("takes a field neither compared nor left out as differing, never as held", () => {
    expect(challanDiffers({ ...sent(), discount: 100 } as never, onFile())).toEqual(["the discount (not compared)"]);
    expect(challanDiffers({ ...sent(), lines: [{ ...sent().lines![0], making: 50 }] as never }, onFile())).toEqual(["a line's making (not compared)"]);
  });
});

describe("a challan saved as typed is always 'Already saved', whatever the server does to what it keeps", () => {
  it("a piece with no product named, kept as Item; a blank HSN; the lines in another order", () => {
    expect(challanDiffers(sent({}, [{ ...PIECE, productName: "", productId: "" } as unknown as DraftLine]), onFile({}, [kept({ product_name: "Item" })]))).toEqual([]);
    expect(challanDiffers(sent({}, [{ ...PIECE, hsn: "" } as unknown as DraftLine]), onFile({}, [kept({ hsn_code: "" })]))).toEqual([]);
    const two = onFile({}, [kept({ id: 302, position: 1, product_name: "Silver Utensils", hsn_code: "711411", quantity: "2.000", rate: "90.000" }), kept()]);
    expect(challanDiffers(sent({}, [PIECE, SILVER]), two)).toEqual([]);
  });

  it("each unit the form offers, as the server spells it", () => {
    for (const unit of itemUnits) {
      const spelled = UNIT_ALIASES[unit.toLowerCase()] ?? unit;
      expect(challanDiffers(sent({}, [{ ...PIECE, unit } as unknown as DraftLine]), onFile({}, [kept({ unit: spelled })])), unit).toEqual([]);
    }
    // A duplicated old line's spelling, kept the app's way (C3R-7's mirror).
    expect(challanDiffers(sent({}, [{ ...PIECE, unit: "Cts" } as unknown as DraftLine]), onFile({}, [kept({ unit: "ct" })]))).toEqual([]);
  });

  it("the number, the note and the place stripped, as the server keeps them; a blank note against the server's ''", () => {
    expect(challanDiffers(sent({ invoiceNumber: "  DC/2026-27/15 " }, [PIECE], "  By hand "), onFile())).toEqual([]);
    // The place as the form holds it is sent as it is; the server strips it (validate_place_of_supply).
    expect(challanDiffers(sent({ placeOfSupply: "08 " }), onFile())).toEqual([]);
    expect(challanDiffers(sent({}, [PIECE], ""), onFile({ note: "" }))).toEqual([]);
    expect(challanDiffers(sent({}, [PIECE], ""), onFile({ note: null as never }))).toEqual([]);
  });
});

describe("what differs, said with both sides", () => {
  it("a piece's product, HSN, unit or weight corrected (CHECK-3's C3-1 on a challan)", () => {
    expect(challanDiffers(sent({}, [{ ...PIECE, productName: "Silver Utensils", hsn: "711411" } as unknown as DraftLine]), onFile()))
      .toEqual(["the line's product (Gold Ornaments 22K on file, Silver Utensils here)", "the line's HSN (711319 on file, 711411 here)"]);
    expect(challanDiffers(sent({}, [{ ...PIECE, unit: "tola" } as unknown as DraftLine]), onFile())).toEqual(["the line's unit (gms on file, tola here)"]);
    expect(challanDiffers(sent({}, [{ ...PIECE, qty: "12" } as unknown as DraftLine]), onFile())).toEqual(["the line's quantity (10 on file, 12 here)"]);
  });

  it("the header: the number, the date, the note, the place, the firm and the party", () => {
    expect(challanDiffers(sent({ invoiceNumber: "DC/2026-27/16" }), onFile())).toEqual(["the number (DC/2026-27/15 on file, DC/2026-27/16 here)"]);
    // A number only suggested isn't the person's (RV-1): suggested again when the date changed, it isn't named.
    expect(challanDiffers(sent({ invoiceNumber: "DC/2026-27/16" }), onFile(), {}, false)).toEqual([]);
    expect(challanDiffers(sent({ date: "2026-11-17" }), onFile())).toEqual(["the date (16-11-2026 on file, 17-11-2026 here)"]);
    expect(challanDiffers(sent({}, [PIECE], "AWB 991"), onFile())).toEqual(["the note (By hand on file, AWB 991 here)"]);
    expect(challanDiffers(sent({}, [PIECE], ""), onFile())).toEqual(["the note (By hand on file, none here)"]);
    expect(challanDiffers(sent({ placeOfSupply: "27" }), onFile())).toEqual(["the place of supply (08 on file, 27 here)"]);
    expect(challanDiffers(sent({ businessId: "2" }), onFile(), { firm: "MEERA JEWELLERS" })).toEqual(["the firm (KIRAN GOLD HOUSE on file, MEERA JEWELLERS here)"]);
    expect(challanDiffers(sent({ customerId: "13" }), onFile(), { party: "ROHIT VERMA" })).toEqual(["the party (LOCAL BUYER on file, ROHIT VERMA here)"]);
  });

  it("a field the challan on file lacks isn't shown to match: it differs", () => {
    expect(challanDiffers(sent(), onFile({ challan_number: undefined as never }))).toEqual(["the number (not known on file, DC/2026-27/15 here)"]);
    expect(challanDiffers(sent(), onFile({ lines: undefined as never }))).toEqual(["the lines (not known)"]);
    expect(challanDiffers(sent(), onFile({}, [kept({ unit: undefined })]))).not.toEqual([]);
  });
});

// The scoped review's FD-7: a piece billed in part since its lost answer is split on file, one position on two lines.
describe("a challan billed in part since is the same challan (the scoped review's FD-7)", () => {
  it("the lines of one position are one piece, their weights added up", () => {
    const split = onFile({}, [kept({ id: 301, quantity: "4.000", amount: "24720.00" }), kept({ id: 305, quantity: "6.000", amount: "37080.00" })]);
    expect(challanDiffers(sent(), split)).toEqual([]);
    expect(challanDiffers(sent({}, [{ ...PIECE, qty: "9" } as unknown as DraftLine]), split)).toEqual(["the line's quantity (10 on file, 9 here)"]);
  });

  it("pieces at other positions stay apart", () => {
    const two = onFile({}, [kept({ position: 0 }), kept({ id: 302, position: 1, product_name: "Silver Utensils", hsn_code: "711411", quantity: "2.000", rate: "90.000" })]);
    expect(challanDiffers(sent({}, [PIECE, SILVER]), two)).toEqual([]);
    expect(challanDiffers(sent(), two)).toEqual(["the lines (2 on file, 1 here)"]);
  });
});

// The scoped review's FS-3: a challan line's money is left out because it follows from what is compared.
describe("a challan line's money follows from its compared fields (the scoped review's FS-3)", () => {
  it("two pieces alike in product, HSN, unit, weight, rate and GST rate send the same money", () => {
    const [a, b] = sent({}, [PIECE, { ...PIECE, _key: "k9", productId: "77" } as unknown as DraftLine]).lines!;
    for (const f of ["cgst", "sgst", "igst", "amount"] as const) expect(a[f], f).toEqual(b[f]);
    const [c, d] = sent({ isIGST: true, placeOfSupply: "27" }, [PIECE, { ...PIECE, _key: "k9" } as unknown as DraftLine]).lines!;
    for (const f of ["cgst", "sgst", "igst", "amount"] as const) expect(c[f], f).toEqual(d[f]);
  });
});
