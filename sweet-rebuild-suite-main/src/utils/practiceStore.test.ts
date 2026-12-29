/**
 * Practice bills live on this device, for the person signed in (utils/practiceStore): at most 50, the oldest dropped,
 * numbers never handed out twice, and cleared at log out with the bill form's own unsaved work.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  deleteAllPracticeBills, deletePracticeBill, getPracticeBill, listPracticeBills, nextPracticeNumber, PRACTICE_LIMIT,
  practiceFirm, savePracticeBill, type PracticeBill,
} from "./practiceStore";
import { clearUserStorage, LAST_USER_KEY, USER_KEYS } from "./userStorage";

afterEach(() => localStorage.clear());

const bill = (number: number): Omit<PracticeBill, "savedAt"> => ({
  number,
  form: { businessId: "1", customerId: "5", invoiceNumber: `PRACTICE-${number}`, date: "2026-11-20", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
  items: [],
  invoice: { id: `practice-${number}`, invoiceNumber: `PRACTICE-${number}`, total: 1000 } as PracticeBill["invoice"],
  business: { id: "1", name: "KIRAN GOLD HOUSE" } as PracticeBill["business"],
  customer: { id: "5", name: "LOCAL BUYER" },
});

describe("practice bills on this device", () => {
  it("counts its numbers up from 1, newest first", () => {
    expect(nextPracticeNumber()).toBe(1);
    savePracticeBill(bill(1));
    savePracticeBill(bill(2));
    expect(nextPracticeNumber()).toBe(3);
    expect(listPracticeBills().map((b) => b.number)).toEqual([2, 1]);
  });

  it("saves one opened again under its own number, not twice", () => {
    savePracticeBill(bill(1));
    savePracticeBill({ ...bill(1), invoice: { ...bill(1).invoice, total: 2500 } });
    expect(listPracticeBills()).toHaveLength(1);
    expect(getPracticeBill(1)?.invoice.total).toBe(2500);
  });

  it(`keeps at most ${PRACTICE_LIMIT}, dropping the oldest`, () => {
    for (let n = 1; n <= PRACTICE_LIMIT + 1; n++) savePracticeBill(bill(n));
    const kept = listPracticeBills().map((b) => b.number);
    expect(kept).toHaveLength(PRACTICE_LIMIT);
    expect(kept).not.toContain(1);
    expect(kept[0]).toBe(PRACTICE_LIMIT + 1);
  });

  it("never hands a deleted bill's number out again", () => {
    savePracticeBill(bill(1));
    savePracticeBill(bill(2));
    deletePracticeBill(2);
    expect(listPracticeBills().map((b) => b.number)).toEqual([1]);
    expect(nextPracticeNumber()).toBe(3);
    deleteAllPracticeBills();
    expect(listPracticeBills()).toEqual([]);
    expect(nextPracticeNumber()).toBe(3);
  });

  it("is cleared at log out, as the bill form's unsaved work is", () => {
    savePracticeBill(bill(1));
    localStorage.setItem(USER_KEYS.draft, "{}");
    clearUserStorage();
    expect([localStorage.getItem(USER_KEYS.practice), localStorage.getItem(USER_KEYS.draft)]).toEqual([null, null]);
    expect(nextPracticeNumber()).toBe(1);
  });

  it("writes nothing for the last person once someone else signed in", () => {
    localStorage.setItem(LAST_USER_KEY, "9");
    savePracticeBill(bill(1), "7");
    expect(listPracticeBills()).toEqual([]);
  });

  it("keeps the firm without its signature", () => {
    const firm = practiceFirm({ id: "1", name: "KIRAN", signature_image_base64: "data:image/png;base64,AAAA" } as PracticeBill["business"]);
    expect(firm.signature_image_base64).toBeNull();
    expect(firm.name).toBe("KIRAN");
  });
});
