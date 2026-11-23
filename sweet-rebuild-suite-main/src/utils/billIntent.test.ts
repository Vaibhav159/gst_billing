/**
 * One intent, one bill (walkthrough W-1, W-7, W-8; notes/pr2/walk-fixes/CONTRACT.md): the key a bill carries, the
 * lookup by it, and which failed saves may still have booked the bill.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { billOnFile, BODY_FIELDS, derivedKey, UNIT_ALIASES, dropDeviceCopy, heldFromBody, holdsTyping, isIntentKey, isSending, keyBeside, LINE_FIELDS, linesDiffer, lookUpIntent, maybeBooked, newIntentKey, onFileWords, sendEnded, whatDiffers, whileSending, withLines } from "./billIntent";
import { invoiceCreateBody, type InvoiceToSend } from "./invoiceBody";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/utils/api", () => ({ default: { get } }));

afterEach(() => { get.mockReset(); vi.unstubAllGlobals(); localStorage.clear(); });

const row = { id: 81, invoice_number: "81", invoice_date: "2026-09-14", party_name: "Patel Diamonds", customer_name: "PATEL" };

describe("the key a bill carries (contract §1.1, §1.2)", () => {
  it("is a UUID, of the shape the server takes", () => {
    const key = newIntentKey();
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(isIntentKey(key)).toBe(true);
    expect(newIntentKey()).not.toBe(key);
  });

  it("is still made, of that shape, on an address without randomUUID (http on the shop's network)", () => {
    vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => a.fill(7) });
    expect(isIntentKey(newIntentKey())).toBe(true);
    vi.stubGlobal("crypto", undefined);
    const a = newIntentKey();
    expect(isIntentKey(a)).toBe(true);
    expect(newIntentKey()).not.toBe(a);
  });

  it("is refused when it isn't of the server's shape, so a copy saved before keys gets a new one", () => {
    expect(isIntentKey(undefined)).toBe(false);
    expect(isIntentKey("short")).toBe(false);
    expect(isIntentKey("a b c d e f g h")).toBe(false);
    expect(isIntentKey("x".repeat(65))).toBe(false);
  });
});

describe("the key a choice gives (CHECK-2's fixes, 10.3)", () => {
  it("is derived from the old key and the choice, so two places making one choice meet on one key", () => {
    const key = newIntentKey();
    expect(derivedKey(key, "n")).toBe(`${key}-n`);
    expect(derivedKey(key, "n")).toBe(derivedKey(key, "n"));
    expect(derivedKey(key, "d")).toBe(`${key}-d`);
    expect(derivedKey(derivedKey(key, "n"), "n")).toBe(`${key}-n-n`);
    expect(isIntentKey(derivedKey(key, "n"))).toBe(true);
  });

  it("is a new key once the derived one would pass the server's 64 characters", () => {
    const long = `${"a".repeat(62)}-n`;
    const next = derivedKey(long, "n");
    expect(isIntentKey(next)).toBe(true);
    expect(next.startsWith(long)).toBe(false);
  });
});

describe("looking a key up (contract §6)", () => {
  it("finds the one bill with that key, in the shop's words", async () => {
    get.mockResolvedValue({ data: { count: 1, results: [row] } });
    const bill = await lookUpIntent("0b6f3c1e-1111-4222-8333-444455556666");
    expect(get.mock.calls[0][0]).toBe("invoices/?intent_key=0b6f3c1e-1111-4222-8333-444455556666");
    expect(bill).toEqual({ id: "81", number: "81", date: "2026-09-14", party: "Patel Diamonds" });
    expect(onFileWords(bill!)).toBe("Already saved: bill 81 of 14-09-2026 for Patel Diamonds.");
  });

  it("says not on file for an empty list, a page or a plain array", async () => {
    get.mockResolvedValue({ data: { count: 0, results: [] } });
    expect(await lookUpIntent("0b6f3c1e-1111-4222-8333-444455556666")).toBeNull();
    get.mockResolvedValue({ data: [] });
    expect(await lookUpIntent("0b6f3c1e-1111-4222-8333-444455556666")).toBeNull();
  });

  it("couldn't check when the server answers the whole list: one that doesn't look keys up", async () => {
    get.mockResolvedValue({ data: { count: 2, results: [row, { ...row, id: 82 }] } });
    await expect(lookUpIntent("0b6f3c1e-1111-4222-8333-444455556666")).rejects.toThrow();
  });

  it("couldn't check when offline", async () => {
    get.mockRejectedValue(Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" }));
    await expect(lookUpIntent("0b6f3c1e-1111-4222-8333-444455556666")).rejects.toThrow();
  });

  it("names the buyer by the customer when the bill has no party copy", async () => {
    get.mockResolvedValue({ data: [{ ...row, party_name: "" }] });
    expect((await lookUpIntent("0b6f3c1e-1111-4222-8333-444455556666"))?.party).toBe("PATEL");
  });
});

describe("a failed save that may still have booked the bill (W-7, W-8)", () => {
  it("is no answer, the time limit, or the server's own failure (a 502 after it saved)", () => {
    expect(maybeBooked(Object.assign(new Error("timeout of 45000ms exceeded"), { code: "ECONNABORTED" }))).toBe(true);
    expect(maybeBooked(new Error("Network Error"))).toBe(true);
    expect(maybeBooked({ response: { status: 502 } })).toBe(true);
    expect(maybeBooked({ response: { status: 500 } })).toBe(true);
  });

  it("isn't a refusal: nothing was booked", () => {
    for (const status of [400, 401, 403, 409, 429]) expect(maybeBooked({ response: { status } })).toBe(false);
  });
});

describe("the device copy, once its bill is on file (W-1, W-11)", () => {
  it("goes when it is that bill's", () => {
    localStorage.setItem("gst_invoice_draft", JSON.stringify({ intentKey: "key-of-bill-81" }));
    dropDeviceCopy("gst_invoice_draft", "key-of-bill-81");
    expect(localStorage.getItem("gst_invoice_draft")).toBeNull();
  });

  it("stays when it is another bill's, or one saved before keys", () => {
    localStorage.setItem("gst_invoice_draft", JSON.stringify({ intentKey: "key-of-bill-82" }));
    dropDeviceCopy("gst_invoice_draft", "key-of-bill-81");
    expect(localStorage.getItem("gst_invoice_draft")).not.toBeNull();
    localStorage.setItem("gst_invoice_draft", JSON.stringify({ form: {} }));
    dropDeviceCopy("gst_invoice_draft", "key-of-bill-81");
    expect(localStorage.getItem("gst_invoice_draft")).not.toBeNull();
  });
});

// Review R1-2: the next Add bill said "it isn't on file" of a bill whose save was still on its way in this tab.
describe("this tab's creates still on their way", () => {
  it("are waited for by their key until they end; another key's, or none, isn't waited for", async () => {
    let answer!: (bill: unknown) => void;
    const request = whileSending("key-of-bill-81", new Promise((resolve) => { answer = resolve; }));
    const ended: string[] = [];
    void sendEnded("key-of-bill-81").then(() => ended.push("81"));
    void sendEnded("key-of-bill-82").then(() => ended.push("82"));
    await new Promise((r) => setTimeout(r, 0));
    expect(ended).toEqual(["82"]);
    answer({ id: 81 });
    await expect(request).resolves.toEqual({ id: 81 });
    await vi.waitFor(() => expect(ended).toEqual(["82", "81"]));
  });

  it("end on a failure too, which the save still gets", async () => {
    const request = whileSending("key-of-bill-83", Promise.reject(new Error("timeout of 45000ms exceeded")));
    await expect(request).rejects.toThrow("timeout");
    await expect(sendEnded("key-of-bill-83")).resolves.toBeUndefined();
  });
});

// Review R1-1: a change made after a lost answer was dropped without a word, as the server keeps the bill as first sent.
// CHECK-2's fixes (DESIGN.md §1, §9b DR2-2): the typing is dropped only when the bill shows it holds all of it. CHECK-3's
// C3-1: what the form holds is what its create sends (heldFromBody of invoiceCreateBody), every field of it.
describe("the bill on file, set against what the form or its copy holds", () => {
  const stored = { product_name: "Gold Ornaments 22K", hsn_code: "711319", unit: "gms", quantity: "10.000", rate: "6000.000", gst_tax_rate: "0.0300" };
  const whole = {
    ...row, invoice_number: "KGH/2026-27/81", total_amount: "61800.00", customer: 5, business: 1, type_of_invoice: "outward",
    payment_mode: "cash", place_of_supply: "08", is_igst_applicable: false,
    line_items: [{ ...stored, id: 7, cgst: "900.000", sgst: "900.000", igst: "0.000", amount: "61800.000" }],
  };
  const bill = billOnFile(whole);
  // A line as the form saves it (lineToSave), in the units the create is given.
  const line = { productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: 10, rate: 6000, unit: "gms",
    amount: 61800, cgst: 900, sgst: 900, igst: 0 };
  const sale: InvoiceToSend = { invoiceNumber: "KGH/2026-27/81", invoice_date: "2026-09-14", customerId: "5", businessId: "1",
    type: "OUTWARD", paymentMode: "Cash", placeOfSupply: "08", total: 61800, items: [line] as never };
  const sent = (over: Partial<InvoiceToSend> = {}, lines: Record<string, unknown>[] = [line]) =>
    heldFromBody(invoiceCreateBody({ ...sale, items: lines as never, ...over }), { igst: false });
  const held = sent();

  it("carries what the server stores: the total, the customer, the firm, the kind, payment, place, heads and lines", () => {
    expect(bill).toEqual(expect.objectContaining({ total: "61800.00", customer: "5", business: "1", type: "outward", paymentMode: "cash",
      placeOfSupply: "08", igst: false, lines: [stored] }));
    expect(billOnFile({ ...row, customer: { id: 6, name: "SHAH" } }).customer).toBe("6");
    // The look-up's row: no lines.
    expect(billOnFile(row).lines).toBeUndefined();
  });

  // CHECK-4's C4-1: its last change, from the server's own two times, said only when a minute or more after its saving.
  it("carries when it was last changed, if a minute or more after it was saved, by the server's two times only", () => {
    const at = (created_at: string | null, updated_at: string | null) => billOnFile({ ...row, created_at, updated_at }).changedAt;
    expect(at("2026-09-14T10:00:00Z", "2026-09-14T10:05:00Z")).toBe("2026-09-14T10:05:00Z");
    expect(at("2026-09-14T10:00:00Z", "2026-09-14T10:01:00Z")).toBe("2026-09-14T10:01:00Z");
    // The save itself moves updated_at a moment after created_at.
    expect(at("2026-09-14T10:00:00.000Z", "2026-09-14T10:00:00.120Z")).toBeUndefined();
    expect(at("2026-09-14T10:00:00Z", "2026-09-14T10:00:59Z")).toBeUndefined();
    expect(at(null, "2026-09-14T10:05:00Z")).toBeUndefined();
    expect(billOnFile(row).changedAt).toBeUndefined();
  });

  // C3-1: a field the create gains that is neither compared nor left out on purpose fails here, and differs meanwhile.
  it("names every field the create sends, and every field of its lines, as compared or left out on purpose", () => {
    // With the draft it is made from and the challan pieces it bills, and without a draft, whether one under its key
    // may be its own (the features' four, CHECK-3's fixes): draft_own is sent only without draft_id.
    const every = {
      ...invoiceCreateBody({ ...sale, intentKey: "key-of-bill-81", overrideWarnings: true, draftId: 4, draftVersion: 2, challanLines: [{ id: 9, quantity: "10" }] }),
      ...invoiceCreateBody({ ...sale, intentKey: "key-of-bill-81", draftOwn: false }),
    };
    expect(Object.keys(every).filter((k) => !(k in BODY_FIELDS))).toEqual([]);
    const lines = every.line_items as Record<string, unknown>[];
    expect(Object.keys(lines[0]).filter((k) => !(k in LINE_FIELDS))).toEqual([]);
    expect(Object.keys(BODY_FIELDS).filter((k) => !(k in every))).toEqual([]);
    expect(holdsTyping(bill, heldFromBody(every, { igst: false }))).toBe(true);
  });

  // The scoped review's C3R-2: a field sent only when set (if (data.x) …) showed up in no fixture. Asked of an object
  // that answers every property, every field the create can send shows up.
  it("names every field the create can send, asked of an object that has every field", () => {
    const every: object = new Proxy({}, { get: (_, k) => (k === "items" ? [line2] : "1"), has: () => true });
    const line2: object = new Proxy({}, { get: () => "1", has: () => true });
    const body = invoiceCreateBody(every as InvoiceToSend);
    expect(Object.keys(body).filter((k) => !(k in BODY_FIELDS))).toEqual([]);
    // And a field sent only when another isn't (draft_own, without draft_id).
    const without: object = new Proxy({}, { get: (_, k) => (k === "items" ? [line2] : k === "draftId" ? undefined : "1"), has: () => true });
    expect(Object.keys(invoiceCreateBody(without as InvoiceToSend)).filter((k) => !(k in BODY_FIELDS))).toEqual([]);
    expect(invoiceCreateBody(without as InvoiceToSend)).toHaveProperty("draft_own");
    expect(Object.keys((body.line_items as Record<string, unknown>[])[0]).filter((k) => !(k in LINE_FIELDS))).toEqual([]);
  });

  // C3R-2: a field named as compared is compared: changed alone, it differs.
  it("finds each field named as compared different when it alone is changed", () => {
    const body = invoiceCreateBody(sale);
    const other: Record<string, unknown> = { invoice_number: "KGH/2026-27/99", invoice_date: "2026-09-15", customer: "13", business: "2",
      type_of_invoice: "inward", payment_mode: "upi", place_of_supply: "27", total_amount: 61801 };
    for (const [field, how] of Object.entries(BODY_FIELDS)) {
      if (how !== true || field === "line_items") continue;
      expect(field in other, field).toBe(true);
      expect(whatDiffers(bill, heldFromBody({ ...body, [field]: other[field] }, { igst: false })), field).not.toEqual([]);
    }
    const sentLine = (body.line_items as Record<string, unknown>[])[0];
    const otherLine: Record<string, unknown> = { product_name: "Silver Utensils", hsn_code: "711411", unit: "tola", quantity: 9, rate: 5000, gst_tax_rate: 0.05 };
    for (const [field, how] of Object.entries(LINE_FIELDS)) {
      if (how !== true) continue;
      expect(field in otherLine, field).toBe(true);
      expect(linesDiffer(bill.lines, [{ ...sentLine, [field]: otherLine[field] }]), field).not.toEqual([]);
    }
    expect(whatDiffers(bill, heldFromBody({ ...body, line_items: [] }, { igst: false }))).not.toEqual([]);
  });

  it("takes a field neither compared nor left out as differing, never as held", () => {
    expect(whatDiffers(bill, heldFromBody({ ...invoiceCreateBody(sale), discount: 100 }, { igst: false }))).toEqual(["the discount (not compared)"]);
    const lines = invoiceCreateBody(sale).line_items as Record<string, unknown>[];
    expect(linesDiffer(bill.lines, [{ ...lines[0], making: 50 }])).toEqual(["a line's making (not compared)"]);
  });

  it("holds it when every field is the same, the total to the paisa and the lines in any order", () => {
    expect(holdsTyping(bill, held)).toBe(true);
    expect(holdsTyping(bill, sent({ invoiceNumber: "KGH/2026-27/81 " }))).toBe(true);
    expect(holdsTyping(bill, sent({ total: 61800.004 }))).toBe(true);
    const silver = { ...line, productName: "Silver Ornaments", hsn: "711311", qty: 1, rate: 90 };
    const two = billOnFile({ ...whole, line_items: [{ ...stored, product_name: "Silver Ornaments", hsn_code: "711311", quantity: "1", rate: "90", gst_tax_rate: "0.03" }, stored] });
    expect(holdsTyping(two, sent({}, [line, silver]))).toBe(true);
  });

  // C3-1's other side: a bill saved as typed is always "Already saved", whatever the server does to what it keeps.
  it("holds a line as the server keeps it: a blank name as Item, a long one cut at 255, a unit's case, the figures' places", () => {
    const keptAs = (over: Record<string, unknown>) => billOnFile({ ...whole, line_items: [{ ...stored, ...over }] });
    expect(holdsTyping(keptAs({ product_name: "Item" }), sent({}, [{ ...line, productName: "" }]))).toBe(true);
    const long = `Gold ${"Ornament ".repeat(40)}`;
    expect(holdsTyping(keptAs({ product_name: Array.from(long).slice(0, 255).join("") }), sent({}, [{ ...line, productName: long }]))).toBe(true);
    expect(holdsTyping(keptAs({ hsn_code: "" }), sent({}, [{ ...line, hsn: "" }]))).toBe(true);
    expect(holdsTyping(keptAs({ unit: "gms" }), sent({}, [{ ...line, unit: "GMS" }]))).toBe(true);
    expect(holdsTyping(keptAs({ quantity: "10.250", rate: "6000.125" }), sent({ total: 61800 }, [{ ...line, qty: 10.25, rate: 6000.125 }]))).toBe(true);
    expect(holdsTyping(keptAs({ gst_tax_rate: "0.0025" }), sent({}, [{ ...line, gstRate: 0.25 }]))).toBe(true);
    // A tie at the third place, as the column rounds it (half away from zero), not as floats do.
    expect(linesDiffer([{ ...stored, quantity: "2.004", rate: "7622.001" }], [{ ...stored, quantity: 2.0035, rate: "7622.0005" }])).toEqual([]);
    expect(linesDiffer([{ ...stored, quantity: "2.003" }], [{ ...stored, quantity: 2.0035 }])).toHaveLength(1);
  });

  // C3R-7: a duplicated old bill's line in an old spelling, kept by the server the app's way, is the same line.
  it("holds a unit in an old spelling as the server spells it, and keeps the mirror of the server's list", () => {
    expect(linesDiffer([{ ...stored, unit: "ct" }], [{ ...stored, unit: "Cts" }])).toEqual([]);
    expect(linesDiffer([{ ...stored, unit: "gms" }], [{ ...stored, unit: "Gram." }])).toEqual([]);
    expect(linesDiffer([{ ...stored, unit: "Pkt" }], [{ ...stored, unit: "Pkt" }])).toEqual([]);
    expect(linesDiffer([{ ...stored, unit: "ct" }], [{ ...stored, unit: "gms" }])).toHaveLength(1);
    const py = readFileSync(resolve(__dirname, "../../../billing/constants.py"), "utf8");
    const codes = [...py.slice(py.indexOf("UNIT_CHOICES = ("), py.indexOf("UNIT_ALIASES = {")).matchAll(/\("([a-z]+)",/g)].map((m) => m[1]);
    const block = py.slice(py.indexOf("UNIT_ALIASES = {"), py.indexOf("\n}", py.indexOf("UNIT_ALIASES = {")));
    const aliases = Object.fromEntries([...block.matchAll(/"([a-z]+)": "([a-z]+)"/g)].map((m) => [m[1], m[2]]));
    expect(UNIT_ALIASES).toEqual({ ...Object.fromEntries(codes.map((c) => [c, c])), ...aliases });
  });

  // CHECK-3, seen on the way: "What differs: the firm." named neither firm.
  it("names the firm on file, and the form's when it is known", () => {
    const aarav = billOnFile({ ...whole, business_name: "AARAV JEWELLERS (SANDBOX)" });
    expect(whatDiffers(aarav, { ...sent({ businessId: "2" }), firm: "MEERA ORNAMENTS (SANDBOX)" }))
      .toEqual(["the firm (AARAV JEWELLERS (SANDBOX) on file, MEERA ORNAMENTS (SANDBOX) here)"]);
    expect(whatDiffers(aarav, sent({ businessId: "2" }))).toEqual(["the firm (AARAV JEWELLERS (SANDBOX) on file)"]);
    expect(whatDiffers(bill, sent({ businessId: "2" }))).toEqual(["the firm"]);
  });

  it("words a rate's third place, and a blank name as none", () => {
    expect(linesDiffer([{ ...stored, rate: "7622.000" }], [{ ...stored, rate: 7622.001 }])).toEqual(["the line's rate (₹7,622.00 on file, ₹7,622.001 here)"]);
    expect(linesDiffer([{ ...stored, product_name: "" }], [{ ...stored, product_name: "Gold Bar" }])).toEqual(["the line's product (none on file, Gold Bar here)"]);
  });

  it("doesn't, by a paisa of the total, or by the number, the date, the customer, the firm or the kind", () => {
    expect(holdsTyping(bill, sent({ total: 61800.01 }))).toBe(false);
    expect(holdsTyping(bill, sent({ invoiceNumber: "KGH/2026-27/82" }))).toBe(false);
    expect(holdsTyping(bill, sent({ invoice_date: "2026-09-15" }))).toBe(false);
    expect(holdsTyping(bill, sent({ customerId: "6" }))).toBe(false);
    expect(holdsTyping(bill, sent({ businessId: "2" }))).toBe(false);
    expect(holdsTyping(bill, sent({ type: "INWARD" }))).toBe(false);
  });

  // DR2-2: the same total, the sale sent to the buyer instead of sold at the counter, or paid on credit, or a line's
  // weight corrected by milligrams that the bill's rounding to the rupee hides.
  it("doesn't, by the place of supply, the tax heads, the payment, or a line's quantity, rate or GST rate", () => {
    expect(holdsTyping(bill, { ...sent({ placeOfSupply: "27" }), igst: true })).toBe(false);
    expect(holdsTyping(bill, { ...held, igst: true })).toBe(false);
    expect(holdsTyping(bill, sent({ paymentMode: "credit" }))).toBe(false);
    expect(holdsTyping(bill, sent({}, [{ ...line, qty: 10.001 }]))).toBe(false);
    expect(holdsTyping(bill, sent({}, [{ ...line, rate: 6000.01 }]))).toBe(false);
    expect(holdsTyping(bill, sent({}, [{ ...line, rate: 6000.001 }]))).toBe(false);
    expect(holdsTyping(bill, sent({}, [{ ...line, gstRate: 5 }]))).toBe(false);
    expect(holdsTyping(bill, sent({}, [line, { ...line, qty: 1, rate: 1 }]))).toBe(false);
  });

  // CHECK-3's C3-1 (A prod, prod2, unit; B P1–P3): the same figures and total, the product, purity, HSN or unit corrected.
  it("doesn't, by a line's product, purity, HSN or unit, and says which with both sides", () => {
    expect(whatDiffers(bill, sent({}, [{ ...line, productName: "Gold Ornaments 18K" }])))
      .toEqual(["the line's product (Gold Ornaments 22K on file, Gold Ornaments 18K here)"]);
    expect(whatDiffers(bill, sent({}, [{ ...line, productName: "Silver Utensils", hsn: "711411" }])))
      .toEqual(["the line's product (Gold Ornaments 22K on file, Silver Utensils here)", "the line's HSN (711319 on file, 711411 here)"]);
    expect(whatDiffers(bill, sent({}, [{ ...line, hsn: "7113" }]))).toEqual(["the line's HSN (711319 on file, 7113 here)"]);
    expect(whatDiffers(bill, sent({}, [{ ...line, unit: "tola" }]))).toEqual(["the line's unit (gms on file, tola here)"]);
    expect(whatDiffers(bill, sent({}, [{ ...line, productName: "gold ornaments 22k" }]))).toHaveLength(1);
  });

  it("says which field of which line on a bill of several, and a swap between lines as the lines' figures", () => {
    const silver = { ...line, productName: "Silver Ornaments", hsn: "711311", qty: 1, rate: 90 };
    const two = billOnFile({ ...whole, line_items: [{ ...stored, product_name: "Silver Ornaments", hsn_code: "711311", quantity: "1", rate: "90" }, stored] });
    expect(linesDiffer(two.lines, invoiceCreateBody({ ...sale, items: [line, { ...silver, unit: "pcs" }] as never }).line_items as never))
      .toEqual(["a line's unit"]);
    expect(linesDiffer(two.lines, invoiceCreateBody({ ...sale, items: [{ ...line, productName: "Silver Ornaments" }, { ...silver, productName: "Gold Ornaments 22K" }] as never }).line_items as never))
      .toEqual(["the lines' figures (the same figures, on other lines)"]);
  });

  it("doesn't when a field is missing on either side: holding it must be shown, not assumed", () => {
    expect(holdsTyping(billOnFile({ ...whole, line_items: undefined }), held)).toBe(false);
    expect(holdsTyping(bill, { ...held, total: undefined })).toBe(false);
    expect(holdsTyping(bill, { ...held, lines: undefined })).toBe(false);
    expect(holdsTyping(billOnFile({ ...whole, payment_mode: undefined }), held)).toBe(false);
    // A line kept before its fields were: the figures alone don't show it holds the product.
    expect(holdsTyping(billOnFile({ ...whole, line_items: [{ quantity: "10.000", rate: "6000.000", gst_tax_rate: "0.0300" }] }), held)).toBe(false);
    expect(holdsTyping(bill, { ...held, lines: [{ quantity: 10, rate: 6000, gst_tax_rate: 0.03 }] })).toBe(false);
  });

  it("doesn't count a number only suggested (RV-1)", () => {
    expect(holdsTyping(bill, sent({ invoiceNumber: "82" }))).toBe(false);
    expect(holdsTyping(bill, sent({ invoiceNumber: "82" }), false)).toBe(true);
    expect(holdsTyping(bill, sent({ invoiceNumber: "82", customerId: "13" }), false)).toBe(false);
  });
});

describe("the bill whole, for the look-up's row (DR2-2)", () => {
  it("is read from the bill's own page, and the read failing throws, so nothing is dropped on a guess", async () => {
    const listed = billOnFile(row);
    get.mockResolvedValueOnce({ data: { ...row, line_items: [{ product_name: "Gold Bar", hsn_code: "7108", unit: "gms", quantity: "2", rate: "100", gst_tax_rate: "0.03", amount: "206" }] } });
    await expect(withLines(listed)).resolves.toEqual(expect.objectContaining({
      lines: [{ product_name: "Gold Bar", hsn_code: "7108", unit: "gms", quantity: "2", rate: "100", gst_tax_rate: "0.03" }] }));
    expect(get).toHaveBeenLastCalledWith(`invoices/${row.id}/`, expect.anything());
    get.mockRejectedValueOnce(new Error("Network Error"));
    await expect(withLines(listed)).rejects.toThrow();
    get.mockResolvedValueOnce({ data: { results: [] } });
    await expect(withLines(listed)).rejects.toThrow();
  });
});

describe("the key Save as a new bill gives (the features' 10.3)", () => {
  it("is derived from the old one, so two places choosing it meet on one key; past 64 characters, a fresh one", () => {
    expect(keyBeside("0b6f3c1e-1111-4222-8333-444455556666")).toBe("0b6f3c1e-1111-4222-8333-444455556666-n");
    expect(keyBeside("0b6f3c1e-1111-4222-8333-444455556666-n")).toBe("0b6f3c1e-1111-4222-8333-444455556666-n-n");
    const long = "a".repeat(63);
    expect(keyBeside(long)).not.toContain(long);
    expect(isIntentKey(keyBeside(long))).toBe(true);
  });
});

describe("a send on its way (DR2-8)", () => {
  it("is known by its key until it ends", async () => {
    let answer: (v: unknown) => void = () => {};
    const request = whileSending("key-of-bill-90", new Promise((r) => { answer = r; }));
    expect(isSending("key-of-bill-90")).toBe(true);
    answer({ id: 90 });
    await request;
    await sendEnded("key-of-bill-90");
    expect(isSending("key-of-bill-90")).toBe(false);
  });
});
