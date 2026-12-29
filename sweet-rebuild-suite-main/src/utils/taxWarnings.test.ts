import { describe, expect, it } from "vitest";
import { importHsnWarning, isCounterCustomer, taxWarnings } from "./taxWarnings";

const buyer = { name: "Anil Gupta", gst_number: "", address: "12 Bapu Bazaar, Udaipur", pan_number: "ABCDE1234F", state_name: "RAJASTHAN" };
const sale = (over: Record<string, unknown> = {}) =>
  ({ type: "OUTWARD", subtotal: 10_000, total: 10_300, paymentMode: "bank", customer: buyer, ...over }) as Parameters<typeof taxWarnings>[0];
const keys = (input: Parameters<typeof taxWarnings>[0]) => taxWarnings(input).map((w) => w.key);

describe("taxWarnings: the buyer's name and address (GST Rule 46(f))", () => {
  it("warns at a taxable value of ₹50,000 to a buyer without a GSTIN and no address", () => {
    expect(keys(sale({ subtotal: 50_000, total: 51_500, customer: { ...buyer, address: " " } }))).toEqual(["buyer_address"]);
  });

  it("says nothing at ₹49,999.99", () => {
    expect(keys(sale({ subtotal: 49_999.99, total: 51_499.99, customer: { ...buyer, address: "" } }))).toEqual([]);
  });

  it("names the buyer, asks for the address and speaks of the taxable value", () => {
    const [w] = taxWarnings(sale({ subtotal: 60_000, total: 61_800, customer: { ...buyer, address: null } }));
    expect(w.text).toContain("Anil Gupta");
    expect(w.text).toContain("Rule 46(f)");
    expect(w.text).toMatch(/^A bill to a buyer without a GSTIN, with a taxable value of ₹50,000 or more/);
    expect(w.text).toContain("name, address and State");
    // Only what is missing (W-22): this buyer's State is on file.
    expect(w.text).toContain("then add the address for Anil Gupta in Customers.");
  });

  it("asks only for what is missing: the State, or both (W-22)", () => {
    const ask = (customer: Record<string, unknown>) => taxWarnings(sale({ subtotal: 60_000, total: 61_800, customer: { ...buyer, ...customer } }))[0].text;
    expect(ask({ state_name: "" })).toContain("then add the State for Anil Gupta in Customers.");
    expect(ask({ address: "", state_name: "" })).toContain("then add the address and State for Anil Gupta in Customers.");
    // The rule's own words stay whole.
    expect(ask({ state_name: "" })).toContain("must show the buyer's name, address and State (GST Rule 46(f))");
  });

  it("warns when the State is missing, as Rule 46(f) asks for it too", () => {
    expect(keys(sale({ subtotal: 60_000, total: 61_800, customer: { ...buyer, state_name: "" } }))).toEqual(["buyer_address"]);
    expect(keys(sale({ subtotal: 60_000, total: 61_800, customer: { ...buyer, state_name: undefined } }))).toEqual([]);
  });

  it("takes a real address that starts like a placeholder as an address", () => {
    for (const address of ["Naya Bazaar, Udaipur", "Nathdwara Road", "Nil Kanth Colony"])
      expect(keys(sale({ subtotal: 60_000, total: 61_800, customer: { ...buyer, address } }))).toEqual([]);
  });

  it("counts a placeholder address such as NA, N/A, nil or a dash as none", () => {
    for (const address of ["NA", "n/a", "N.A.", "nil", "None", "-", ".", " -- "])
      expect(keys(sale({ subtotal: 60_000, total: 61_800, customer: { ...buyer, address } }))).toEqual(["buyer_address"]);
  });

  it("warns for a general counter customer even with an address, and asks for the buyer's own record", () => {
    const [w] = taxWarnings(sale({ subtotal: 60_000, total: 61_800, customer: { ...buyer, name: "Cash", address: "Shop" } }));
    expect(w.key).toBe("buyer_address");
    expect(w.text).toContain("buyer's own customer record");
  });

  it("says nothing for a buyer with a GSTIN, even with no address", () => {
    expect(keys(sale({ subtotal: 90_000, total: 92_700, customer: { ...buyer, gst_number: "08AAGPL3375F1ZO", address: "" } }))).toEqual([]);
  });

  it("counts a placeholder like URP as no GSTIN", () => {
    expect(keys(sale({ subtotal: 90_000, total: 92_700, customer: { ...buyer, gst_number: "URP", address: "" } }))).toEqual(["buyer_address"]);
  });
});

describe("taxWarnings: cash of ₹2,00,000 or more (Income Tax Sec 269ST)", () => {
  it("warns when the payment is cash and the total is ₹2,00,000", () => {
    expect(keys(sale({ subtotal: 194_174.76, total: 200_000, paymentMode: "cash" }))).toEqual(["cash_2_lakh"]);
  });

  it("asks to keep the cash part below ₹2,00,000, and to set Mixed only for a real split", () => {
    const [w] = taxWarnings(sale({ subtotal: 194_174.76, total: 200_000, paymentMode: "cash" }));
    expect(w.text).toContain("Keep the cash part below ₹2,00,000");
    expect(w.text).toContain("only if the buyer paid that way");
  });

  it("says nothing at ₹1,99,999.99 in cash, or at ₹2,00,000 by bank or mixed", () => {
    expect(keys(sale({ subtotal: 194_174.75, total: 199_999.99, paymentMode: "cash" }))).toEqual([]);
    expect(keys(sale({ subtotal: 194_174.76, total: 200_000, paymentMode: "bank" }))).toEqual([]);
    expect(keys(sale({ subtotal: 194_174.76, total: 200_000, paymentMode: "mixed" }))).toEqual([]);
  });
});

describe("taxWarnings: the buyer's PAN (Income Tax Rule 114B)", () => {
  it("warns above ₹2,00,000 when the buyer has neither a PAN nor a GSTIN", () => {
    expect(keys(sale({ subtotal: 195_000, total: 200_850, customer: { ...buyer, pan_number: "" } }))).toEqual(["pan"]);
  });

  it("mentions Form 60 for a buyer who has no PAN", () => {
    const [w] = taxWarnings(sale({ subtotal: 195_000, total: 200_850, customer: { ...buyer, pan_number: "" } }));
    expect(w.text).toContain("Form 60");
  });

  it("warns for a general counter customer even when a PAN is on that record", () => {
    expect(keys(sale({ subtotal: 240_000, total: 250_000, customer: { name: "Cash", address: "Shop", pan_number: "ABCDE1234F" } })))
      .toEqual(["buyer_address", "pan"]);
  });

  it("says nothing at exactly ₹2,00,000, with a PAN, or with a GSTIN", () => {
    expect(keys(sale({ subtotal: 194_174.76, total: 200_000, customer: { ...buyer, pan_number: "" } }))).toEqual([]);
    expect(keys(sale({ subtotal: 195_000, total: 200_850 }))).toEqual([]);
    expect(keys(sale({ subtotal: 195_000, total: 200_850, customer: { ...buyer, pan_number: "", gst_number: "08AAGPL3375F1ZO" } }))).toEqual([]);
  });
});

describe("taxWarnings: when it says nothing at all", () => {
  it("reads the bill's type in any case", () => {
    expect(keys(sale({ type: "outward", subtotal: 194_174.76, total: 200_000, paymentMode: "cash" }))).toEqual(["cash_2_lakh"]);
  });

  it("cites Income Tax without the 1961 Act's section numbers, which the 2025 Act replaced", () => {
    const all = taxWarnings(sale({ subtotal: 300_000, total: 309_000, paymentMode: "cash", customer: { name: "Cash", address: "", pan_number: "" } }));
    for (const w of all) expect(w.text).not.toMatch(/269ST|114B/);
  });

  it("never warns on a purchase", () => {
    expect(keys(sale({ type: "INWARD", subtotal: 300_000, total: 309_000, paymentMode: "cash", customer: { name: "Cash" } }))).toEqual([]);
  });

  it("waits for a customer", () => {
    expect(keys(sale({ subtotal: 300_000, total: 309_000, paymentMode: "cash", customer: undefined }))).toEqual([]);
  });

  it("can give all three at once, in the order the form lists them", () => {
    expect(keys(sale({ subtotal: 300_000, total: 309_000, paymentMode: "cash", customer: { name: "Walk-in Customer", address: "", pan_number: "" } })))
      .toEqual(["buyer_address", "cash_2_lakh", "pan"]);
  });

  it("doesn't call an address or PAN missing when the record it has doesn't include them", () => {
    // The form can hold a stub of a customer it didn't load (name and GSTIN only). A counter name still counts for
    // both: such a record never holds the buyer's own address or PAN.
    expect(keys(sale({ subtotal: 300_000, total: 309_000, customer: { name: "Anil Gupta", gst_number: "" } }))).toEqual([]);
    expect(keys(sale({ subtotal: 300_000, total: 309_000, customer: { name: "Cash", gst_number: "" } }))).toEqual(["buyer_address", "pan"]);
  });
});

describe("taxWarnings: HSN codes GSTR-1 won't take (C-19)", () => {
  const line = (name: string, hsn: string) => ({ name, hsn });

  it("names each item whose HSN isn't 4, 6 or 8 digits, or that has none", () => {
    const [w, ...rest] = taxWarnings(sale({ lines: [line("Silver Chain", "71131"), line("Gold Ring", "711319"), line("Anklet", "")] }));
    expect(rest).toEqual([]);
    expect(w.key).toBe("hsn");
    expect(w.title).toBe("The items' HSN codes");
    expect(w.text).toBe("GSTR-1 takes HSN codes of 4, 6 or 8 digits: Silver Chain has 71131 and Anklet has none. "
      + "Correct them in Products, then pick the products again on this bill.");
  });

  it("speaks of one item in the singular, and names it once however many lines it's on", () => {
    const [w] = taxWarnings(sale({ lines: [line("Silver Chain", "71131"), line("Silver Chain", "71131")] }));
    expect(w.text).toBe("GSTR-1 takes HSN codes of 4, 6 or 8 digits: Silver Chain has 71131. "
      + "Correct it in Products, then pick the product again on this bill.");
  });

  it("checks the items before a customer is picked", () => {
    expect(keys(sale({ customer: null, lines: [line("Silver Chain", "71")] }))).toEqual(["hsn"]);
  });

  it("comes after the buyer's warnings", () => {
    expect(keys(sale({ subtotal: 300_000, total: 309_000, paymentMode: "cash", customer: { ...buyer, address: "", pan_number: "" },
      lines: [line("Silver Chain", "71")] }))).toEqual(["buyer_address", "cash_2_lakh", "pan", "hsn"]);
  });

  it("takes a line saved before lines held their own name and HSN, with neither", () => {
    // A local draft from before H17 whose product was deleted (review of C-19).
    expect(keys(sale({ lines: [{ name: undefined, hsn: undefined } as never] }))).toEqual([]);
    expect(keys(sale({ lines: [{ name: "Silver Chain", hsn: undefined } as never] }))).toEqual(["hsn"]);
  });

  it("says nothing of good codes, of a line with no item picked, or of a purchase", () => {
    expect(keys(sale({ lines: [line("Gold Ring", "7113"), line("Payal", "71171900"), line("", "")] }))).toEqual([]);
    expect(keys(sale({ type: "INWARD", lines: [line("Silver Chain", "71131")] }))).toEqual([]);
  });
});

describe("importHsnWarning: an imported sale's HSN codes (PR 1's hand-on to PR 2, C-19)", () => {
  // A sale's lines as the Excel review holds them: each one's HSN is the code bulk import books, the sheet's, or for a
  // blank one its product's, which the parser fills from the product list as the server does.
  const bill = (type: string, ...items: [string, string][]) =>
    ({ type, items: items.map(([productName, hsn]) => ({ productName, hsn })) });

  // Corrected in Products after the import, a bill imported keeps the code it was booked with (HSN review, HSN-1): what
  // fixes it is the sheet, or Products for a line the sheet gives none, and the file uploaded again.
  it("names a line whose HSN isn't 4, 6 or 8 digits, in the bill form's words, corrected before the file goes again", () => {
    expect(importHsnWarning(bill("OUTWARD", ["Gold Ornaments", "71131"], ["Gold Chain", "711319"])))
      .toBe("GSTR-1 takes HSN codes of 4, 6 or 8 digits: Gold Ornaments has 71131. "
        + "Correct it in the sheet, or in Products if the sheet gives none, then upload the file again.");
  });

  it("names a line with none too, and speaks of two in the plural", () => {
    expect(importHsnWarning(bill("OUTWARD", ["Gold Ornaments", " 71131 "], ["Silver Payal", ""], ["Silver Coin", "7106"])))
      .toBe("GSTR-1 takes HSN codes of 4, 6 or 8 digits: Gold Ornaments has 71131 and Silver Payal has none. "
        + "Correct them in the sheet, or in Products if the sheet gives none, then upload the file again.");
  });

  it("says nothing of codes of 4, 6 or 8 digits", () => {
    expect(importHsnWarning(bill("OUTWARD", ["Silver Coin", "7106"], ["Gold Chain", "711319"], ["Diamond Ring", "71131910"])))
      .toBe("");
  });

  it("says nothing of a purchase: GSTR-1's HSN summary is of sales, and a supplier's code blocks no filing", () => {
    expect(importHsnWarning(bill("INWARD", ["Gold Ornaments", "71131"], ["Silver Payal", ""]))).toBe("");
  });
});

describe("isCounterCustomer", () => {
  it("knows the names people give a general counter customer", () => {
    for (const n of ["Cash", "cash sale", "CASH SALES", "Walk-in", "walk in customer", "Walkin", "Counter", "Counter Sale", "Customer",
      "Cash A/c", "Cash Account", "Cash Party", "Cash Customers", "Walk-in Customers", "Walk-in Buyer", "General",
      "General Customer", "Retail Sale", "Retail Customers"])
      expect(isCounterCustomer(n), n).toBe(true);
  });

  it("doesn't mistake a real name that only contains those words", () => {
    for (const n of ["Cashew Traders", "Anil Gupta", "Counter Point Jewellers", "General Traders", "Retail Gold Works", ""])
      expect(isCounterCustomer(n), n).toBe(false);
  });
});
