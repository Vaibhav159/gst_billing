/**
 * One intent, one bill (walkthrough W-1, W-7, W-8; notes/pr2/walk-fixes/CONTRACT.md): the key a bill carries, the
 * lookup by it, and which failed saves may still have booked the bill.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { billOnFile, dropDeviceCopy, holdsTyping, isIntentKey, isSending, keyBeside, lookUpIntent, maybeBooked, newIntentKey, onFileWords, sendEnded, whileSending, withLines } from "./billIntent";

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
// CHECK-2's fixes (DESIGN.md §1, §9b DR2-2): the typing is dropped only when the bill shows it holds all of it.
describe("the bill on file, set against what the form or its copy holds", () => {
  const whole = {
    ...row, invoice_number: "KGH/2026-27/81", total_amount: "61800.00", customer: 5, business: 1, type_of_invoice: "outward",
    payment_mode: "cash", place_of_supply: "08", is_igst_applicable: false,
    line_items: [{ quantity: "10.000", rate: "6000.000", gst_tax_rate: "0.0300" }],
  };
  const bill = billOnFile(whole);
  const held = {
    number: "KGH/2026-27/81", date: "2026-09-14", customerId: "5", total: 61800, business: "1", type: "OUTWARD",
    paymentMode: "Cash", placeOfSupply: "08", igst: false, lines: [{ qty: 10, rate: 6000, gstRate: 3 }],
  };

  it("carries what the server stores: the total, the customer, the firm, the kind, payment, place, heads and lines", () => {
    expect(bill).toEqual(expect.objectContaining({ total: "61800.00", customer: "5", business: "1", type: "outward", paymentMode: "cash",
      placeOfSupply: "08", igst: false, lines: [{ qty: 10, rate: 6000, gstRate: 3 }] }));
    expect(billOnFile({ ...row, customer: { id: 6, name: "SHAH" } }).customer).toBe("6");
    // The look-up's row: no lines.
    expect(billOnFile(row).lines).toBeUndefined();
  });

  it("holds it when every field is the same, the total to the paisa and the lines in any order", () => {
    expect(holdsTyping(bill, held)).toBe(true);
    expect(holdsTyping(bill, { ...held, number: "KGH/2026-27/81 " })).toBe(true);
    expect(holdsTyping(bill, { ...held, total: 61800.004 })).toBe(true);
    const two = billOnFile({ ...whole, line_items: [{ quantity: "1", rate: "90", gst_tax_rate: "0.03" }, { quantity: "10.000", rate: "6000.000", gst_tax_rate: "0.0300" }] });
    expect(holdsTyping(two, { ...held, lines: [{ qty: 10, rate: 6000, gstRate: 3 }, { qty: 1, rate: 90, gstRate: 3 }] })).toBe(true);
  });

  it("doesn't, by a paisa of the total, or by the number, the date, the customer, the firm or the kind", () => {
    expect(holdsTyping(bill, { ...held, total: 61800.01 })).toBe(false);
    expect(holdsTyping(bill, { ...held, number: "KGH/2026-27/82" })).toBe(false);
    expect(holdsTyping(bill, { ...held, date: "2026-09-15" })).toBe(false);
    expect(holdsTyping(bill, { ...held, customerId: "6" })).toBe(false);
    expect(holdsTyping(bill, { ...held, business: "2" })).toBe(false);
    expect(holdsTyping(bill, { ...held, type: "INWARD" })).toBe(false);
  });

  // DR2-2: the same total, the sale sent to the buyer instead of sold at the counter, or paid on credit, or a line's
  // weight corrected by milligrams that the bill's rounding to the rupee hides.
  it("doesn't, by the place of supply, the tax heads, the payment, or a line's quantity, rate or GST rate", () => {
    expect(holdsTyping(bill, { ...held, placeOfSupply: "27", igst: true })).toBe(false);
    expect(holdsTyping(bill, { ...held, igst: true })).toBe(false);
    expect(holdsTyping(bill, { ...held, paymentMode: "credit" })).toBe(false);
    expect(holdsTyping(bill, { ...held, lines: [{ qty: 10.001, rate: 6000, gstRate: 3 }] })).toBe(false);
    expect(holdsTyping(bill, { ...held, lines: [{ qty: 10, rate: 6000.01, gstRate: 3 }] })).toBe(false);
    expect(holdsTyping(bill, { ...held, lines: [{ qty: 10, rate: 6000, gstRate: 5 }] })).toBe(false);
    expect(holdsTyping(bill, { ...held, lines: [...held.lines, { qty: 1, rate: 1, gstRate: 3 }] })).toBe(false);
  });

  it("doesn't when a field is missing on either side: holding it must be shown, not assumed", () => {
    expect(holdsTyping(billOnFile({ ...whole, line_items: undefined }), held)).toBe(false);
    expect(holdsTyping(bill, { ...held, total: undefined })).toBe(false);
    expect(holdsTyping(bill, { ...held, lines: undefined })).toBe(false);
    expect(holdsTyping(billOnFile({ ...whole, payment_mode: undefined }), held)).toBe(false);
  });

  it("doesn't count a number only suggested (RV-1)", () => {
    expect(holdsTyping(bill, { ...held, number: "82" })).toBe(false);
    expect(holdsTyping(bill, { ...held, number: "82" }, false)).toBe(true);
    expect(holdsTyping(bill, { ...held, number: "82", customerId: "13" }, false)).toBe(false);
  });
});

describe("the bill whole, for the look-up's row (DR2-2)", () => {
  it("is read from the bill's own page, and the read failing throws, so nothing is dropped on a guess", async () => {
    const listed = billOnFile(row);
    get.mockResolvedValueOnce({ data: { ...row, line_items: [{ quantity: "2", rate: "100", gst_tax_rate: "0.03" }] } });
    await expect(withLines(listed)).resolves.toEqual(expect.objectContaining({ lines: [{ qty: 2, rate: 100, gstRate: 3 }] }));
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
