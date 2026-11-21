import { describe, expect, it } from "vitest";
import { draftFromDuplicate, draftFromSaved, draftFromStored, figureProblem, lineMoney, lineToSave, storedLineKey, withProduct } from "./invoiceDraft";

// H17: line items have no product link, and the form used each line's own id
// as its "product id". Where that id matched a catalog product, saving the
// invoice (even to change the payment mode) rewrote the line's name, HSN and
// rate from that product. Duplicates came out as "Item" at 0%, and editing an
// amount-only line zeroed it.

const stored = {
  id: 7, product_name: "Ruby (Cut)", hsn_code: "710391", gst_tax_rate: "0.0025",
  quantity: "2.000", rate: "20000.000", amount: "40100.000", cgst: "50.000", sgst: "50.000", igst: "0.000", unit: "ct",
};
// The catalog product that happens to share the line's id.
const catalog7 = { id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3 };

describe("invoice drafts carry each line's own product (H17)", () => {
  it("keys a stored line apart from every catalog product", () => {
    expect(storedLineKey(7)).not.toBe(catalog7.id);
  });

  it("keeps a stored line's name, HSN and rate however its id collides", () => {
    const draft = draftFromStored(stored, "k1");
    expect(draft).toMatchObject({ productId: "line:7", productName: "Ruby (Cut)", hsn: "710391", gstRate: 0.25, qty: "2", rate: "20000", unit: "ct" });
    expect(lineToSave(draft, false)).toMatchObject({
      productName: "Ruby (Cut)", hsn: "710391", gstRate: 0.25, amount: 40100, cgst: 50, sgst: 50, igst: 0,
    });
  });

  it("keeps a duplicate's names and rates", () => {
    const item = { productId: "7", productName: "Ruby (Cut)", hsn: "710391", gstRate: 0.25, qty: 2, rate: 20000, unit: "ct",
                   amount: 40100, cgst: 50, sgst: 50, igst: 0 };
    expect(lineToSave(draftFromDuplicate(item, "k2"), false)).toMatchObject({ productName: "Ruby (Cut)", gstRate: 0.25, amount: 40100 });
  });

  it("loads an amount-only line as one unit at its taxable value, so saving keeps its amount", () => {
    const amountOnly = { ...stored, quantity: "0.000", rate: "0.000", amount: "10300.000", cgst: "150.000", sgst: "150.000", gst_tax_rate: "0.03" };
    const draft = draftFromStored(amountOnly, "k3");
    expect([draft.qty, draft.rate]).toEqual(["1", "10000"]);
    expect(lineToSave(draft, false).amount).toBe(10300);
  });

  it("keeps a weighed line's weight when it has no rate (review of H8)", () => {
    // 10 x 0 for Rs 10,000 of taxable is 10 x 1,000, not 1 x 10,000.
    const weighed = { ...stored, quantity: "10.000", rate: "0.000", amount: "10300.000", cgst: "150.000", sgst: "150.000", gst_tax_rate: "0.03" };
    const draft = draftFromStored(weighed, "k6");
    expect([draft.qty, draft.rate]).toEqual(["10", "1000"]);
    expect(lineToSave(draft, false).amount).toBe(10300);
  });

  it("takes name, HSN and rate from a product the user picks", () => {
    const draft = withProduct(draftFromStored(stored, "k4"), { ...catalog7, defaultUnit: "gms" });
    expect(draft).toMatchObject({ productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, unit: "gms" });
  });

  it("files the tax under IGST when the invoice is inter-state", () => {
    expect(lineToSave(draftFromStored(stored, "k5"), true)).toMatchObject({ cgst: 0, sgst: 0, igst: 100, amount: 40100 });
  });
});

describe("a draft saved before H17 (review of H17)", () => {
  // Saved drafts held only each line's product id; the form looked the rest
  // up when it saved. Restored after H17, they were saved as "Item", no HSN, 0%.
  it("takes its name, HSN and rate from the product it names", () => {
    const old = { _key: "k1", productId: "7", qty: 2, rate: 6000, unit: "gms" as const };
    expect(draftFromSaved(old, [catalog7])).toMatchObject({
      productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "2", rate: "6000",
    });
  });

  it("keeps a line that carries its own", () => {
    const line = { _key: "k2", productId: "line:7", productName: "Ruby (Cut)", hsn: "710391", gstRate: 0.25, qty: "1", rate: "20000", unit: "gms" as const };
    expect(draftFromSaved(line, [catalog7])).toEqual(line);
  });
});

describe("a line holds what was typed (UX7)", () => {
  // qty and rate were numbers in inputs that started at "1" and "0", so typing
  // "10.5" into a fresh quantity gave "10.51", a rate came out "06543.21", and
  // clearing a field put the 0 back. Lines keep the typed text; the money,
  // the save and the drafts read it.
  it("reads typed text for the money", () => {
    expect(lineMoney({ qty: "10.5", rate: "1000", gstRate: 3 })).toEqual({ amount: 10500, tax: 315 });
    expect(lineMoney({ qty: "1", rate: "6543.21", gstRate: 3 })).toEqual({ amount: 6543.21, tax: 196.3 });
  });

  it("counts an empty quantity as the 1 its placeholder shows, an empty rate as nothing", () => {
    expect(lineMoney({ qty: "", rate: "1000", gstRate: 3 })).toEqual({ amount: 1000, tax: 30 });
    expect(lineMoney({ qty: "2", rate: "", gstRate: 3 })).toEqual({ amount: 0, tax: 0 });
  });

  it("saves numbers", () => {
    const line = { ...draftFromStored(stored, "k7"), qty: "10.5", rate: "1000" };
    expect(lineToSave(line, false)).toMatchObject({ qty: 10.5, rate: 1000, amount: 10526.25, cgst: 13.13, sgst: 13.12 });
  });

  it("loads a stored line's figures as text", () => {
    expect(draftFromStored(stored, "k8")).toMatchObject({ qty: "2", rate: "20000" });
  });

  it("reads commas that group digits, Indian or international (M2)", () => {
    expect(lineMoney({ qty: "1", rate: "1,23,456", gstRate: 0 }).amount).toBe(123456);
    expect(lineMoney({ qty: "1", rate: "123,456.50", gstRate: 0 }).amount).toBe(123456.5);
    expect(lineMoney({ qty: "1,000", rate: "1", gstRate: 0 }).amount).toBe(1000);
    expect([figureProblem("1,23,456"), figureProblem("1,234,567.5"), figureProblem("10.5")]).toEqual([null, null, null]);
  });

  it("refuses a decimal comma instead of making 10,5 into 105 (M2)", () => {
    // Phones set to a comma-decimal keypad type "10,5" for ten and a half.
    expect(figureProblem("10,5")).toMatch(/point/);
    expect(lineMoney({ qty: "1", rate: "10,5", gstRate: 0 }).amount).toBe(0);
    for (const text of ["1,2345", "12,3,456", "1.5,0"]) expect(figureProblem(text)).not.toBeNull();
  });

  it("asks for at most 3 digits after the point, which is all the bill keeps (B-12)", () => {
    // 10.1235 g was stored as 10.124, while the amount and tax kept 10.1235: the printed line no longer added up.
    for (const text of ["10.1235", "6153.5005", "1,23,456.1234"]) expect(figureProblem(text)).toMatch(/3 digits after the point/);
    for (const text of ["10.123", "10.1230", "6153.5", "10", "10."]) expect(figureProblem(text)).toBeNull();
  });

  it("still works out the amount of a figure with too many digits, while it asks for fewer", () => {
    expect(lineMoney({ qty: "10.1235", rate: "1000", gstRate: 0 }).amount).toBe(10123.5);
  });

  it("restores a draft saved while lines held numbers", () => {
    const saved = { _key: "k9", productId: "line:7", productName: "Ruby (Cut)", hsn: "710391", gstRate: 0.25, qty: 2, rate: 20000, unit: "ct" as const };
    const restored = draftFromSaved(saved, []);
    expect([restored.qty, restored.rate]).toEqual(["2", "20000"]);
    expect(lineToSave(restored, false).amount).toBe(40100);
  });
});

describe("a minus typed in a figure (W-14, review R2-1)", () => {
  // Kept in the box as typed and flagged, as a comma-decimal is: dropped at the key, "-2" typed became 2 without a word.
  it("is a figure problem, in the quantity's words or the rate's", () => {
    for (const text of ["-2", "-", "-0.5", "10-2", "-1,000"]) {
      expect(figureProblem(text)).toBe("A quantity can't be below 0. Goods that came back go on a credit note.");
    }
    expect(figureProblem("-6500", "rate")).toBe("A rate can't be below 0.");
    expect(figureProblem("6500", "rate")).toBeNull();
  });

  it("bills nothing and sends nothing below 0", () => {
    expect(lineMoney({ qty: "-2", rate: "1000", gstRate: 3 })).toEqual({ amount: 0, tax: 0 });
    expect(lineMoney({ qty: "10-2", rate: "1000", gstRate: 3 })).toEqual({ amount: 0, tax: 0 });
    expect(lineMoney({ qty: "2", rate: "-6500", gstRate: 3 })).toEqual({ amount: 0, tax: 0 });
    expect(lineToSave({ ...draftFromStored(stored, "k10"), qty: "-2", rate: "-6500" }, false))
      .toMatchObject({ qty: 0, rate: 0, amount: 0, cgst: 0, sgst: 0, igst: 0 });
  });
});

describe("a stored line keeps its money while its figures are as loaded (review of B-12)", () => {
  // A supplier's bill with a 4-decimal weight: stored at the bill's taxable, Rs 62,294.96, with its weight rounded to
  // 10.124. Worked out again from 10.124 x 6,153.50 it came to Rs 62,298.03, so changing only the payment mode moved
  // the bill off the supplier's GSTR-1.
  const document = {
    id: 7, product_name: "Gold", hsn_code: "711319", gst_tax_rate: "0.0300", quantity: "10.124", rate: "6153.500",
    amount: "64163.800", cgst: "934.420", sgst: "934.420", igst: "0.000", unit: "gms",
  };

  it("shows and saves the stored money, with the stored line's id", () => {
    const line = draftFromStored(document, "k1");
    expect(lineMoney(line)).toEqual({ amount: 62294.96, tax: 1868.84 });
    expect(lineToSave(line, false)).toMatchObject({ amount: 64163.8, cgst: 934.42, sgst: 934.42, igst: 0, storedLineId: "7" });
  });

  it("files the stored tax under IGST when the bill turns inter-state, total unchanged", () => {
    expect(lineToSave(draftFromStored(document, "k2"), true)).toMatchObject({ amount: 64163.8, cgst: 0, sgst: 0, igst: 1868.84 });
  });

  it("works the money out again once the weight, rate or GST rate changes", () => {
    const line = draftFromStored(document, "k3");
    expect(lineMoney({ ...line, qty: "10.125" })).toEqual({ amount: 62304.19, tax: 1869.13 });
    expect(lineToSave({ ...line, rate: "6200" }, false)).not.toHaveProperty("storedLineId");
    expect(lineMoney({ ...line, gstRate: 5 }).tax).toBe(3114.9);
  });
});

describe("which stored money a line keeps (re-review of B-12)", () => {
  const base = { id: 8, product_name: "Gold", hsn_code: "711319", gst_tax_rate: "0.0300", unit: "gms", igst: "0.000" };

  it("only the gap a weight's 4th decimal leaves: Rs 100 over quantity x rate is worked out again", () => {
    // Its tax is its own taxable's (3% of 60,100): only the gap from quantity x rate gives it away.
    const line = draftFromStored({ ...base, quantity: "10.000", rate: "6000.000", amount: "61903.000", cgst: "901.500", sgst: "901.500" }, "k4");
    expect(lineMoney(line)).toEqual({ amount: 60000, tax: 1800 });
    expect(lineToSave(line, false)).not.toHaveProperty("storedLineId");
  });

  it("not a stored tax off the line's rate", () => {
    const line = draftFromStored({ ...base, quantity: "10.000", rate: "6000.000", amount: "61810.000", cgst: "905.000", sgst: "905.000" }, "k5");
    expect(lineMoney(line)).toEqual({ amount: 60000, tax: 1800 });
  });

  it("keeps a stored split to the paisa while the direction stays", () => {
    const line = draftFromStored({ ...base, quantity: "10.124", rate: "6153.500", amount: "64163.810", cgst: "934.420", sgst: "934.430" }, "k6");
    expect(lineToSave(line, false)).toMatchObject({ cgst: 934.42, sgst: 934.43, igst: 0, amount: 64163.81 });
    expect(lineToSave(line, true)).toMatchObject({ cgst: 0, sgst: 0, igst: 1868.85, amount: 64163.81 });
  });
});
