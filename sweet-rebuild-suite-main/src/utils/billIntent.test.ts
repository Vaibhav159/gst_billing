/**
 * One intent, one bill (walkthrough W-1, W-7, W-8; notes/pr2/walk-fixes/CONTRACT.md): the key a bill carries, the
 * lookup by it, and which failed saves may still have booked the bill.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { billOnFile, differsFromFile, dropDeviceCopy, firstSavedWords, isIntentKey, lookUpIntent, maybeBooked, newIntentKey, noteRestored, onFileWords, restoredInto, sendEnded, whileSending } from "./billIntent";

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
describe("the bill on file, set against what the form or its copy holds", () => {
  const bill = billOnFile({ ...row, invoice_number: "KGH/2026-27/81", total_amount: "61800.00", customer: 5 });
  const held = { number: "KGH/2026-27/81", date: "2026-09-14", customerId: "5", total: 61800 };

  it("carries the bill's total as the server stores it, and its customer", () => {
    expect(bill).toEqual(expect.objectContaining({ total: "61800.00", customer: "5" }));
    expect(billOnFile({ ...row, customer: { id: 6, name: "SHAH" } }).customer).toBe("6");
  });

  it("agrees when the number, the date, the customer and the total to the paisa are the same", () => {
    expect(differsFromFile(bill, held)).toBe(false);
    expect(differsFromFile(bill, { ...held, number: "KGH/2026-27/81 " })).toBe(false);
    expect(differsFromFile(bill, { ...held, total: 61800.004 })).toBe(false);
  });

  it("differs by a paisa of the total, or by the number, the date or the customer", () => {
    expect(differsFromFile(bill, { ...held, total: 61800.01 })).toBe(true);
    expect(differsFromFile(bill, { ...held, total: 62830 })).toBe(true);
    expect(differsFromFile(bill, { ...held, number: "KGH/2026-27/82" })).toBe(true);
    expect(differsFromFile(bill, { ...held, date: "2026-09-15" })).toBe(true);
    expect(differsFromFile(bill, { ...held, customerId: "6" })).toBe(true);
  });

  it("compares the number, the date and the customer only, when no total is held (a copy written before totals)", () => {
    expect(differsFromFile(bill, { ...held, total: undefined })).toBe(false);
    expect(differsFromFile(bill, { ...held, total: undefined, date: "2026-09-15" })).toBe(true);
  });

  it("says the bill is on file as first saved, with its total, date and buyer as on file, and the way to it", () => {
    expect(firstSavedWords(bill)).toBe(
      "Bill KGH/2026-27/81 is on file as first saved: ₹61,800.00 of 14-09-2026 for Patel Diamonds. The change made since isn't on it: open the bill and edit it.");
    expect(firstSavedWords({ ...bill, total: undefined })).toBe(
      "Bill KGH/2026-27/81 is on file as first saved: dated 14-09-2026 for Patel Diamonds. The change made since isn't on it: open the bill and edit it.");
  });
});

// The re-walk's RW-1: a copy never sent, restored, gets a key of its own; which copy it took is kept on the device.
describe("noteRestored / restoredInto", () => {
  const KEY = "gst_invoice_draft_restored";
  afterEach(() => localStorage.clear());
  const k = (n: number) => `key-of-copy-${String(n).padStart(3, "0")}`;

  it("gives the key a copy was last restored under, and null for one never restored", () => {
    noteRestored(KEY, k(1), k(101), null);
    noteRestored(KEY, k(1), k(102), null);
    expect(restoredInto(KEY, k(1))).toBe(k(102));
    expect(restoredInto(KEY, k(2))).toBeNull();
    expect(JSON.parse(localStorage.getItem(KEY)!)).toHaveLength(1);
  });

  it("keeps the last 20, and reads past a note it can't use", () => {
    localStorage.setItem(KEY, JSON.stringify([{ from: "x", into: 3 }, "junk"]));
    for (let n = 1; n <= 22; n++) noteRestored(KEY, k(n), k(100 + n), null);
    const notes = JSON.parse(localStorage.getItem(KEY)!);
    expect(notes).toHaveLength(20);
    expect(restoredInto(KEY, k(2))).toBeNull();
    expect(restoredInto(KEY, k(3))).toBe(k(103));
    expect(restoredInto(KEY, k(22))).toBe(k(122));
  });

  it("writes nothing for a person no longer signed in here", () => {
    localStorage.setItem("gst_last_user", "7");
    noteRestored(KEY, k(1), k(101), "6");
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});

describe("differsFromFile without the number (RW-1)", () => {
  const bill = { id: "401", number: "81", date: "2026-09-14", party: "LOCAL BUYER", total: "61800.00", customer: "5" };
  it("doesn't count a suggested number, and counts the customer, date and total as before", () => {
    expect(differsFromFile(bill, { number: "82", date: "2026-09-14", customerId: "5", total: 61800 })).toBe(true);
    expect(differsFromFile(bill, { number: "82", date: "2026-09-14", customerId: "5", total: 61800 }, false)).toBe(false);
    expect(differsFromFile(bill, { number: "82", date: "2026-09-14", customerId: "13", total: 61800 }, false)).toBe(true);
    expect(differsFromFile(bill, { number: "82", date: "2026-09-15", customerId: "5", total: 61800 }, false)).toBe(true);
    expect(differsFromFile(bill, { number: "82", date: "2026-09-14", customerId: "5", total: 30900 }, false)).toBe(true);
  });
});
