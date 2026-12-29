import { describe, expect, it } from "vitest";
import { aiImportTaxWarnings } from "./aiImportWarnings";

// 10 g at ₹21,000 and 3%: ₹2,10,000 taxable, ₹2,16,300 in all. Over both the ₹50,000 address line and the ₹2 lakh
// PAN line, and paid however the buyer paid: AI import reads no payment mode.
const bill = {
  customer_name: " local buyer", customer_gst_number: "", customer_address: "", customer_pan_number: "",
  line_items: [{ product_name: "Gold Ornaments 22K", quantity: 10, rate: 21000, hsn_code: "711319", gst_tax_rate: 0.03, amount: 216300 }],
};
const buyer = { id: "5", name: "LOCAL BUYER", gst_number: "", address: "", pan_number: "", state_name: "RAJASTHAN", businesses: ["1"] };
const keys = (ws: { key: string }[]) => ws.map((w) => w.key);

describe("aiImportTaxWarnings: the bill form's warnings, before an AI-read sale is created", () => {
  it("warns about the address and the PAN of a customer who has neither", () => {
    expect(keys(aiImportTaxWarnings("outward", bill, [buyer], "1"))).toEqual(["buyer_address", "pan"]);
  });

  it("counts what the bill shows, since the server fills the customer's empty address and PAN from it", () => {
    const shown = { ...bill, customer_address: "4 Hathipole, Udaipur", customer_pan_number: "ABCPL1234D" };
    expect(aiImportTaxWarnings("outward", shown, [buyer], "1")).toEqual([]);
  });

  it("warns about the address when the customer has no State", () => {
    const noState = { ...buyer, address: "4 Hathipole, Udaipur", pan_number: "ABCPL1234D", state_name: "" };
    expect(keys(aiImportTaxWarnings("outward", bill, [noState], "1"))).toEqual(["buyer_address"]);
  });

  it("reads a customer's empty State as the bill's, which Create fills it with (review of P2-G5a, M-11)", () => {
    const noState = { ...buyer, address: "4 Hathipole, Udaipur", pan_number: "ABCPL1234D", state_name: "" };
    expect(aiImportTaxWarnings("outward", { ...bill, customer_state_name: "GUJARAT" }, [noState], "1")).toEqual([]);
  });

  it("warns of ₹2,00,000 or more taken in cash, now that the bill's payment is read (A-30)", () => {
    // The circled "Cash" was lost, and this couldn't be checked at all.
    expect(keys(aiImportTaxWarnings("outward", { ...bill, payment_mode: "cash" }, [buyer], "1")))
      .toEqual(["buyer_address", "cash_2_lakh", "pan"]);
    expect(keys(aiImportTaxWarnings("outward", { ...bill, payment_mode: "bank" }, [buyer], "1"))).toEqual(["buyer_address", "pan"]);
  });

  it("says nothing about a purchase", () => {
    expect(aiImportTaxWarnings("inward", bill, [buyer], "1")).toEqual([]);
  });

  it("says nothing about a buyer with a GSTIN", () => {
    expect(aiImportTaxWarnings("outward", { ...bill, customer_gst_number: "08AAGPL3375F1ZO" }, [buyer], "1")).toEqual([]);
  });

  // Create makes a buyer on no file from the bill (A-05, A-22): the paper book's usual walk-in, whom the warnings
  // skipped, so a cash sale of ₹2,40,000 to him warned of nothing (review of P2-G5a, M-10).
  it("reads a buyer on no file as Create makes him: the bill's own name, address, PAN and State", () => {
    expect(keys(aiImportTaxWarnings("outward", { ...bill, payment_mode: "cash" }, [], "1")))
      .toEqual(["buyer_address", "cash_2_lakh", "pan"]);
    const shown = { ...bill, customer_address: "4 Hathipole, Udaipur", customer_pan_number: "ABCPL1234D",
      customer_state_name: "RAJASTHAN" };
    expect(aiImportTaxWarnings("outward", shown, [], "1")).toEqual([]);
    expect(keys(aiImportTaxWarnings("outward", { ...shown, customer_state_name: "" }, [], "1"))).toEqual(["buyer_address"]);
  });

  it("reads another firm's buyer of that name, whom Create takes for a bill with no GSTIN (A-05)", () => {
    const elsewhere = { ...buyer, address: "4 Hathipole, Udaipur", pan_number: "ABCPL1234D", businesses: ["2"] };
    expect(aiImportTaxWarnings("outward", bill, [elsewhere], "1")).toEqual([]);
  });
});

describe("aiImportTaxWarnings reads the bill as the server books it", () => {
  // Five lines that come to exactly ₹50,000 before tax: a float sum makes it 49,999.99999999999.
  const fifty = {
    ...bill,
    line_items: [10000.1, 10000.2, 10000.3, 9999.4, 10000].map((rate) => ({
      product_name: "Silver", quantity: 1, rate, hsn_code: "711411", gst_tax_rate: 0.03, amount: 0,
    })),
  };
  const withPan = { ...buyer, pan_number: "ABCPL1234D" };

  it("counts a taxable value of exactly ₹50,000 as ₹50,000 or more", () => {
    expect(keys(aiImportTaxWarnings("outward", fifty, [withPan], "1"))).toEqual(["buyer_address"]);
  });

  it("takes the customer's GSTIN when the bill shows a placeholder like URP, as the server does", () => {
    const registered = { ...buyer, gst_number: "08AAGPL3375F1ZO" };
    expect(aiImportTaxWarnings("outward", { ...bill, customer_gst_number: "URP" }, [registered], "1")).toEqual([]);
    expect(aiImportTaxWarnings("outward", { ...bill, customer_gst_number: "NA" }, [registered], "1")).toEqual([]);
  });
});

describe("aiImportTaxWarnings: a sale's HSN codes GSTR-1 won't take (PR 1's hand-on to PR 2, HSN review HSN-2)", () => {
  // The card's own HSN is the one Create sends and the server stores: it fills none from the product list. Read as
  // 71131, or with none, a sale was created with no warning, where the Excel review and the bill form warn of it.
  const shown = { ...bill, customer_address: "4 Hathipole, Udaipur", customer_pan_number: "ABCPL1234D",
    customer_state_name: "RAJASTHAN" };
  const lines = (...hsns: string[]) => ({ ...shown, line_items: hsns.map((hsn_code, i) => ({ ...bill.line_items[0],
    product_name: ["Gold Ornaments 22K", "Silver Payal", "Gold Chain"][i], hsn_code, quantity: 1, amount: 0 })) });

  it("warns of a sale's line whose HSN isn't 4, 6 or 8 digits, in the bill form's words, corrected on the card", () => {
    expect(aiImportTaxWarnings("outward", lines("71131", "711311"), [], "1")).toEqual([{
      key: "hsn", title: "The items' HSN codes",
      text: "GSTR-1 takes HSN codes of 4, 6 or 8 digits: Gold Ornaments 22K has 71131. "
        + "Correct it on this card, and in Products if your product list has it.",
    }]);
  });

  it("warns of a line with none too, and of two in the plural", () => {
    expect(aiImportTaxWarnings("outward", lines("71131", ""), [], "1").map((w) => w.text)).toEqual([
      "GSTR-1 takes HSN codes of 4, 6 or 8 digits: Gold Ornaments 22K has 71131 and Silver Payal has none. "
        + "Correct them on this card, and in Products if your product list has them."]);
  });

  it("says nothing of codes of 4, 6 or 8 digits", () => {
    expect(aiImportTaxWarnings("outward", lines("7113", "711311", "71131910"), [], "1")).toEqual([]);
  });

  it("says nothing of a purchase's: a supplier's code blocks no filing", () => {
    expect(aiImportTaxWarnings("inward", lines("71131", ""), [], "1")).toEqual([]);
  });
});
