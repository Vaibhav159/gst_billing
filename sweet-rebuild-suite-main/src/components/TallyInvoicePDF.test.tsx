// @vitest-environment node
/**
 * The Tally invoice PDF printed its grand total as "¹62,739.20". Its text is
 * in the PDF's built-in Times fonts, which are WinAnsi-encoded and have no
 * rupee sign, so the PDF writer cut U+20B9 down to the byte 0xB9, and 0xB9 is
 * "¹" in WinAnsi. A real ₹ needs an embedded font that has the glyph, and an
 * embedded font carries a ToUnicode map, which is where the ₹ shows up.
 */
import { inflateSync } from "node:zlib";
import { renderToBuffer } from "@react-pdf/renderer";
import { describe, expect, it } from "vitest";
import TallyInvoicePDF from "./TallyInvoicePDF";
import { challanForPrint, creditNoteForPrint, printMeta } from "@/components/documents/printable";
import type { DjangoChallan, DjangoCreditNote } from "@/types/api";
import { billedTo } from "@/utils/billedTo";

type Props = Parameters<typeof TallyInvoicePDF>[0];

const props = {
  invoice: {
    id: "1842", invoiceNumber: "30", invoice_date: "2026-10-07", type: "OUTWARD", customerId: "190",
    items: [{
      productId: "line:1", productName: "Silver Utensils", hsn: "711411", qty: 520.614, unit: "gms",
      rate: 117, amount: 62739.2, gstRate: 3, cgst: 0, sgst: 0, igst: 1827.36,
    }],
    totalCGST: 0, totalSGST: 0, totalIGST: 1827.36, total: 62739.2,
  },
  business: {
    id: "9", name: "MEERA ORNAMENTS", address: "12 Bazaar, Udaipur", gst_number: "08WWUFP9975S1ZN",
    state_name: "RAJASTHAN",
  },
  customer: {
    id: "190", name: "Kulkarni Jewellers", address: "8 Demo Road", gst_number: "27XTZPS7585P1ZB",
    state_name: "MAHARASHTRA",
  },
} as unknown as Props;

/** Every stream in the PDF, inflated where it was compressed. */
function streams(pdf: Buffer): string[] {
  const text = pdf.toString("latin1");
  const out: string[] = [];
  for (const m of text.matchAll(/stream\r?\n/g)) {
    const start = m.index + m[0].length;
    const raw = pdf.subarray(start, text.indexOf("endstream", start));
    try {
      out.push(inflateSync(raw).toString("latin1"));
    } catch {
      out.push(raw.toString("latin1"));
    }
  }
  return out;
}

describe("TallyInvoicePDF", () => {
  it("prints the total's rupee sign in a font that has ₹", async () => {
    const pdf = await renderToBuffer(<TallyInvoicePDF {...props} />);
    const unicodeMaps = streams(pdf).filter((s) => s.includes("begincmap"));
    expect(unicodeMaps.some((map) => /<20b9>/i.test(map))).toBe(true);
  });
});

/** Each page's text in page order: the strings its content stream shows, decoded from the Times fonts' WinAnsi hex. */
function pageTexts(pdf: Buffer): string[] {
  return streams(pdf)
    .filter((s) => /\bBT\b/.test(s) && /\bT[Jj]\b/.test(s))
    .map((s) => [...s.matchAll(/<([0-9a-fA-F]*)>/g)].map(([, hex]) => Buffer.from(hex, "hex").toString("latin1")).join(""));
}

const pageCount = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type \/Page\b(?!s)/g) || []).length;
const render = (p: Props) => renderToBuffer(<TallyInvoicePDF {...p} />);
const asPurchase = (p: Props) => ({ ...p, invoice: { ...p.invoice, type: "INWARD" } }) as Props;
const ALL_THREE = ["original", "duplicate", "triplicate"];

describe("TallyInvoicePDF's copies (CGST Rule 48)", () => {
  it("reads one page's text, title included", async () => {
    const texts = pageTexts(await render(props));
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("TAX INVOICE");
  });

  it("marks a single print ORIGINAL FOR RECIPIENT", async () => {
    const texts = pageTexts(await render(props));
    expect(texts[0]).toContain("ORIGINAL FOR RECIPIENT");
    expect(texts[0]).not.toMatch(/DUPLICATE|TRIPLICATE/);
  });

  it("prints All three as three whole copies, each marked, in order", async () => {
    const pdf = await render({ ...props, copies: ALL_THREE } as Props);
    expect(pageCount(pdf)).toBe(3);
    const texts = pageTexts(pdf);
    expect(texts.map((t) => t.match(/(ORIGINAL|DUPLICATE|TRIPLICATE) FOR [A-Z]+/)?.[0])).toEqual([
      "ORIGINAL FOR RECIPIENT", "DUPLICATE FOR TRANSPORTER", "TRIPLICATE FOR SUPPLIER",
    ]);
    for (const t of texts) expect(t).toContain("62,739.20");
  });

  it("marks every page of a bill that runs onto a second page", async () => {
    const line = props.invoice.items[0];
    const items = Array.from({ length: 45 }, (_, i) => ({ ...line, productId: `line:${i}`, productName: `Silver Item ${i + 1}` }));
    const pdf = await render({ ...props, invoice: { ...props.invoice, items } } as Props);
    expect(pageCount(pdf)).toBeGreaterThan(1);
    for (const t of pageTexts(pdf)) expect(t).toContain("ORIGINAL FOR RECIPIENT");
  });

  // This bill held 18 lines on a page before the mark existed: the mark sits in the page's top margin, not on a line.
  it("takes no room from the bill: 18 lines still fit on one page", async () => {
    const line = props.invoice.items[0];
    const items = Array.from({ length: 18 }, (_, i) => ({ ...line, productId: `line:${i}`, productName: `Silver Item ${i + 1}` }));
    expect(pageCount(await render({ ...props, invoice: { ...props.invoice, items } } as Props))).toBe(1);
  });

  it("prints a purchase record once, with no copy mark", async () => {
    const pdf = await render({ ...asPurchase(props), copies: ALL_THREE } as Props);
    expect(pageCount(pdf)).toBe(1);
    expect(pageTexts(pdf)[0]).not.toMatch(/FOR (RECIPIENT|TRANSPORTER|SUPPLIER)/);
  });
});

describe("TallyInvoicePDF's bank details", () => {
  const bank = { bank_name: "HDFC BANK", bank_account_number: "50100123456789", bank_ifsc_code: "HDFC0001234", bank_branch_name: "UDAIPUR MAIN" };
  const withBank = { ...props, business: { ...props.business, ...bank } } as Props;

  it("prints the firm's bank on a sales bill", async () => {
    const text = pageTexts(await render(withBank))[0];
    expect(text).toContain("Company's Bank Details");
    expect(text).toContain("HDFC BANK");
    expect(text).toContain("50100123456789");
    expect(text).toContain("UDAIPUR MAIN & HDFC0001234");
  });

  it("prints a long bank name whole, never split inside a word", async () => {
    const long = { ...withBank, business: { ...withBank.business, bank_name: "KOTAK MAHINDRA BANK LIMITED" } } as Props;
    expect(pageTexts(await render(long))[0]).toContain("KOTAK MAHINDRA BANK LIMITED");
    const longer = { ...withBank, business: { ...withBank.business, bank_name: "THE UDAIPUR MAHILA SAMRIDHI URBAN CO-OPERATIVE BANK LIMITED" } } as Props;
    const text = pageTexts(await render(longer))[0];
    for (const word of ["UDAIPUR", "MAHILA", "SAMRIDHI", "CO-OPERATIVE", "LIMITED"]) expect(text).toContain(word);
  });

  it("prints no bank block for a firm without bank details", async () => {
    expect(pageTexts(await render(props))[0]).not.toContain("Bank Details");
  });

  it("prints no bank block on a purchase record", async () => {
    expect(pageTexts(await render(asPurchase(withBank)))[0]).not.toContain("Bank Details");
  });
});

describe("TallyInvoicePDF's place of supply (B-05)", () => {
  it("prints the place the sale records", async () => {
    // Kulkarni Jewellers is registered in Maharashtra and was served at the counter in Udaipur.
    const atTheCounter = { ...props, invoice: { ...props.invoice, placeOfSupply: "08" } } as Props;
    expect(pageTexts(await render(atTheCounter))[0]).toContain("Place of Supply : Rajasthan (08)");
  });

  it("prints the buyer's State on a bill from before the place was recorded", async () => {
    expect(pageTexts(await render(props))[0]).toContain("Place of Supply : Maharashtra (27)");
  });

  it("prints the supplier's State on a purchase record, whatever place it holds", async () => {
    const purchase = asPurchase({ ...props, invoice: { ...props.invoice, placeOfSupply: "08" } } as Props);
    expect(pageTexts(await render(purchase))[0]).toContain("Place of Supply : Maharashtra (27)");
  });
});

describe("TallyInvoicePDF's amounts (B-28)", () => {
  // A supplier's bill read with a 4-decimal weight keeps the bill's taxable (B-12): weight × rate is 62,298.03.
  const doc = {
    ...props,
    invoice: {
      ...props.invoice,
      items: [{ ...props.invoice.items[0], qty: 10.124, rate: 6153.5, amount: 64163.81, igst: 1868.85 }],
      totalIGST: 1868.85, total: 64163.81,
    },
  } as Props;

  it("prints each line's taxable as stored, on the line and in the tax table", async () => {
    const text = pageTexts(await render(doc))[0];
    expect(text.match(/62,294\.96/g)?.length).toBeGreaterThanOrEqual(3);
    expect(text).not.toContain("62,298.03");
  });
});

describe("TallyInvoicePDF's CGST and SGST rates (B-11)", () => {
  // A diamond at the 0.25% slab and a cut stone at 1.5%, sold in Rajasthan: CGST and SGST at 0.125% and 0.75% each.
  const intra = {
    ...props,
    invoice: {
      ...props.invoice,
      items: [
        { productId: "line:1", productName: "Diamond", hsn: "710239", qty: 1.641, unit: "ct", rate: 50000, amount: 82255.13, gstRate: 0.25, cgst: 102.57, sgst: 102.56, igst: 0 },
        { productId: "line:2", productName: "Cut Stone", hsn: "710391", qty: 10, unit: "ct", rate: 1000, amount: 10150, gstRate: 1.5, cgst: 75, sgst: 75, igst: 0 },
      ],
      totalCGST: 177.57, totalSGST: 177.56, totalIGST: 0, roundedOff: -0.13, total: 92405,
    },
    customer: { ...props.customer, gst_number: "08AAACK1234A1Z5", state_name: "RAJASTHAN" },
  } as Props;

  it("prints 0.125% and 0.75% whole, each on one line, never hyphenated", async () => {
    const text = pageTexts(await render(intra))[0];
    expect(text).toContain("CGST");
    expect(text.match(/0\.(125|75)-?%/g)).toEqual(["0.125%", "0.125%", "0.75%", "0.75%"]);
  });
});

describe("TallyInvoicePDF's payment mode (B-29)", () => {
  const paidBy = (paymentMode: string) =>
    render({ ...props, invoice: { ...props.invoice, paymentMode } } as Props).then((pdf) => pageTexts(pdf)[0]);

  it("prints the bill's payment mode in Mode/Terms of Payment, named as the bill form and the Excel name it", async () => {
    expect(await paidBy("cash")).toContain("Mode/Terms of PaymentCashReference No.");
    expect(await paidBy("bank")).toContain("Mode/Terms of PaymentBankReference No.");
    expect(await paidBy("credit")).toContain("Mode/Terms of PaymentCreditReference No.");
    expect(await paidBy("mixed")).toContain("Mode/Terms of PaymentMixedReference No.");
  });

  it("leaves the box blank when the payment wasn't recorded", async () => {
    expect(await paidBy("")).toContain("Mode/Terms of PaymentReference No.");
  });
});

describe("TallyInvoicePDF's round-off (B-42)", () => {
  const rounded = (roundedOff: number, total: number) =>
    render({ ...props, invoice: { ...props.invoice, roundedOff, total } } as Props).then((pdf) => pageTexts(pdf)[0]);

  it("takes off what the total drops", async () => {
    const text = await rounded(-0.2, 62739);
    expect(text).toContain("Less :");
    expect(text).toContain("(-)0.20");
    expect(text).not.toContain("Add :");
  });

  it("adds what the total gains", async () => {
    const text = await rounded(0.8, 62740);
    expect(text).toContain("Add :");
    expect(text).toContain("(+)0.80");
    expect(text).not.toContain("Less :");
  });

  it("calls a purchase's TCS or cess past a rupee other charges, not rounding (review of G8, S2)", async () => {
    const pdf = await render(asPurchase({ ...props, invoice: { ...props.invoice, roundedOff: 641.68, total: 63380.88 } } as Props));
    const text = pageTexts(pdf)[0];
    expect(text).toContain("Other Charges");
    expect(text).not.toContain("Rounded Off");
    expect(text).toContain("(+)641.68");
  });
});

describe("TallyInvoicePDF and emoji (W-4)", () => {
  // The Times fonts have none: 💍 printed as "=•", in the Buyer and the Consignee alike.
  it("prints the party's and product's names without their emoji, the rest as typed", async () => {
    const [text] = pageTexts(await render({
      ...props,
      customer: { ...props.customer, name: "Asha 💍 Jewellers", address: "8 Demo Road 🏠" },
      invoice: { ...props.invoice, items: [{ ...props.invoice.items[0], productName: "Silver 💎 Utensils" }] },
    } as Props));
    expect(text).toContain("Asha Jewellers");
    expect(text).toContain("8 Demo Road");
    expect(text).toContain("Silver Utensils");
    expect(text).not.toMatch(/Asha \S+ Jewellers|=/);
  });
});

// The three new prints on the mockup board Prints.dc.html: each one's title, labels and copies, and none asks for
// payment, so none carries the firm's bank or the bill's QR.
const QR = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const hasImage = (pdf: Buffer) => /\/Subtype \/Image/.test(pdf.toString("latin1"));
const marksOf = (texts: string[]) => texts.map((t) => t.match(/\((ORIGINAL|DUPLICATE|TRIPLICATE) FOR [A-Z]+\)/)?.[0]);
const asKind = (kind: Props["kind"], extra: Partial<Props> = {}) => ({
  ...props,
  business: { ...props.business, bank_name: "HDFC BANK", bank_account_number: "50100123456789" },
  qrDataUrl: QR,
  kind,
  ...extra,
}) as Props;

describe("TallyInvoicePDF's bank and QR on the new prints", () => {
  it("a bill still prints the firm's bank and the QR", async () => {
    const pdf = await render(asKind(undefined));
    expect(hasImage(pdf)).toBe(true);
    expect(pageTexts(pdf)[0]).toContain("Company's Bank Details");
  });

  it.each(["challan", "credit_note", "practice"] as const)("a %s prints neither", async (kind) => {
    const pdf = await render(asKind(kind));
    expect(hasImage(pdf)).toBe(false);
    expect(pageTexts(pdf)[0]).not.toMatch(/Bank Details|HDFC BANK|50100123456789/);
  });
});

describe("TallyInvoicePDF's delivery challan (CGST Rule 55)", () => {
  const challan = asKind("challan", { invoice: { ...props.invoice, invoiceNumber: "DC/2026-27/14" } });

  it("is a delivery challan, not a tax invoice, in the board's words", async () => {
    const text = pageTexts(await render(challan))[0];
    for (const words of [
      "DELIVERY CHALLANGoods sent on approval · not a tax invoice (CGST Rule 55)",
      "Challan No.DC/2026-27/14Dated07-Oct-26",
      "Value of goods, with tax",
      "A tax invoice will be issued for the pieces kept. Pieces not kept come back on this challan. No payment is due on this challan.",
      "Received the goods above in good conditionConsignee's signature",
      "Authorised Signatory",
      "This is a computer generated delivery challan",
    ]) expect(text).toContain(words);
    for (const words of ["TAX INVOICE", "Invoice No.", "Computer Generated Invoice", "We declare"]) expect(text).not.toContain(words);
  });

  it("charges nothing: no amount in words", async () => {
    const text = pageTexts(await render(challan))[0];
    expect(text).not.toContain("(in words)E. & O.E");
    expect(text).not.toContain("Sixty Two Thousand");
  });

  it("names the consignee as its one party, with the place of supply", async () => {
    const text = pageTexts(await render(challan))[0];
    expect(text).toContain("Consignee (Ship to)Kulkarni Jewellers");
    expect(text).toContain("Place of Supply : Maharashtra (27)");
    expect(text).not.toContain("Buyer (Bill to)");
    expect(text).not.toContain("Reverse Charge");
  });

  it("prints Rule 55(2)'s three copies, in order", async () => {
    const pdf = await render({ ...challan, copies: ALL_THREE } as Props);
    expect(pageCount(pdf)).toBe(3);
    expect(marksOf(pageTexts(pdf))).toEqual([
      "(ORIGINAL FOR CONSIGNEE)", "(DUPLICATE FOR TRANSPORTER)", "(TRIPLICATE FOR CONSIGNER)",
    ]);
  });

  it("prints the courier note under Dispatched through", async () => {
    const text = pageTexts(await render({ ...challan, meta: { note: "Courier, AWB 7741 2208" } } as Props))[0];
    expect(text).toContain("Dispatched throughCourier, AWB 7741 2208Destination");
  });
});

describe("TallyInvoicePDF's credit note", () => {
  const note = asKind("credit_note", {
    invoice: { ...props.invoice, invoiceNumber: "CN/2026-27/3", invoice_date: "2026-11-20" },
    meta: { againstNumber: "208", againstDate: "2026-11-12", reason: "Goods returned" },
  });

  it("is a credit note against the invoice it reduces, with the reason", async () => {
    const text = pageTexts(await render(note))[0];
    for (const words of [
      "CREDIT NOTE",
      "Credit Note No.CN/2026-27/3Dated20-Nov-26",
      "Against Tax Invoice208 dated 12-Nov-26",
      "ReasonGoods returned",
      "Amount credited",
      "Amount credited (in words)E. & O.EINR Sixty Two Thousand Seven Hundred Thirty Nine Rupees and Twenty Paise Only",
      "This credit note reduces the value and tax of the invoice named above for the goods returned.",
      "This is a computer generated credit note",
    ]) expect(text).toContain(words);
    for (const words of ["TAX INVOICE", "Invoice No.", "Amount Chargeable", "Computer Generated Invoice", "We declare"]) expect(text).not.toContain(words);
  });

  it("is made out in two copies: for the recipient and for the supplier", async () => {
    const pdf = await render({ ...note, copies: ALL_THREE } as Props);
    expect(pageCount(pdf)).toBe(2);
    expect(marksOf(pageTexts(pdf))).toEqual(["(ORIGINAL FOR RECIPIENT)", "(DUPLICATE FOR SUPPLIER)"]);
  });
});

describe("TallyInvoicePDF's practice bill", () => {
  const practice = asKind("practice", { invoice: { ...props.invoice, invoiceNumber: "PRACTICE-3" } });
  // What is left of a page's text without the title and the mark at the top: the big mark across the page.
  const bigMark = (text: string) =>
    text.replace("PRACTICE · NOT A BILL", "").replace("(PRACTICE · NOT FOR A CUSTOMER)", "").includes("PRACTICE");

  it("says it is practice, not a tax invoice, in the board's words", async () => {
    const text = pageTexts(await render(practice))[0];
    for (const words of [
      "PRACTICE · NOT A BILL",
      "(PRACTICE · NOT FOR A CUSTOMER)",
      "Bill No.PRACTICE-3",
      "Total (practice)",
      "Practice only. No GST is charged or collected. This is not a bill.",
    ]) expect(text).toContain(words);
    expect(text).not.toMatch(/FOR (RECIPIENT|TRANSPORTER|SUPPLIER)|Computer Generated Invoice|We declare/);
  });

  it("prints once, whatever copies are asked for", async () => {
    const pdf = await render({ ...practice, copies: ALL_THREE } as Props);
    expect(pageCount(pdf)).toBe(1);
  });

  it("carries the big PRACTICE mark and the top mark on every page", async () => {
    const line = props.invoice.items[0];
    const items = Array.from({ length: 45 }, (_, i) => ({ ...line, productId: `line:${i}`, productName: `Silver Item ${i + 1}` }));
    const pdf = await render({ ...practice, invoice: { ...practice.invoice, items } } as Props);
    expect(pageCount(pdf)).toBeGreaterThan(1);
    for (const t of pageTexts(pdf)) {
      expect(t).toContain("(PRACTICE · NOT FOR A CUSTOMER)");
      expect(bigMark(t)).toBe(true);
    }
  });
});

describe("TallyInvoicePDF's bill and purchase, unchanged by the new kinds", () => {
  it("a bill prints today's words", async () => {
    const text = pageTexts(await render(asKind("bill")))[0];
    for (const words of [
      "(ORIGINAL FOR RECIPIENT)TAX INVOICE", "Buyer (Bill to)", "Invoice No.30Dated07-Oct-26", "Delivery NoteMode/Terms of Payment",
      "Amount Chargeable (in words)", "Company's Bank Details", "We declare", "This is a Computer Generated Invoice",
    ]) expect(text).toContain(words);
    expect(text).not.toMatch(/CHALLAN|CREDIT|PRACTICE|Consignee's signature|Against Tax Invoice/);
  });

  it("a purchase prints today's record", async () => {
    const pdf = await render({ ...asPurchase(asKind(undefined)), copies: ALL_THREE } as Props);
    expect(pageCount(pdf)).toBe(1);
    const text = pageTexts(pdf)[0];
    for (const words of ["PURCHASE RECORD", "Supplier (Bill from)", "Invoice No.30", "This document is not a tax invoice issued by us."]) expect(text).toContain(words);
    expect(text).not.toMatch(/Bank Details|FOR (RECIPIENT|TRANSPORTER|SUPPLIER)|CHALLAN|CREDIT|PRACTICE/);
  });
});

describe("TallyInvoicePDF and emoji on a challan, a credit note and a practice bill (W-4)", () => {
  // The move put the new kinds through the bill's withoutEmojiDeep(props), their meta too. Each is built here as its
  // print page builds it: DocumentPrint from the document (printable.ts) with its own party copy over the record,
  // PracticePrint from the bill as the device keeps it. The party, a product and the note print without their emoji.
  const party = { party_name: "Asha 💍 Jewellers", party_address: "8 Demo Road 🏠, Pune", party_gstin: "27XTZPS7585P1ZB", party_state: "MAHARASHTRA" };
  const line = {
    id: 1, product_name: "Silver 💎 Utensils", hsn_code: "711411", unit: "gms", gst_tax_rate: "0.03", quantity: "520.614",
    rate: "117", cgst: "0", sgst: "0", igst: "1827.36", amount: "62739.20", taxable: "60911.84", position: 0,
  };
  const doc = { id: 14, business: 9, business_name: "MEERA ORNAMENTS", customer: 190, place_of_supply: "27", lines: [line], ...party };
  const record = { ...props.customer, name: "Kulkarni Jewellers", mobile_number: "9800000000" };
  const printed = async (p: Partial<Props>) => pageTexts(await render({ ...props, ...p } as Props))[0];
  const asTyped = (text: string) => {
    expect(text).toContain("Asha Jewellers");
    expect(text).toContain("8 Demo Road, Pune");
    expect(text).toContain("Silver Utensils");
    expect(text).not.toMatch(/Asha \S+ Jewellers|Road \S+, Pune|Silver \S+ Utensils|=/);
  };

  it("a challan: its party, a piece and its courier note", async () => {
    const challan = { ...doc, challan_number: "DC/2026-27/14", challan_date: "2026-10-07", note: "Courier 🚚, AWB 7741 2208 📦" } as unknown as DjangoChallan;
    const invoice = challanForPrint(challan);
    const text = await printed({ invoice, customer: billedTo(invoice, record), kind: "challan", meta: printMeta("challan", challan) } as Partial<Props>);
    asTyped(text);
    expect(text).toContain("Dispatched throughCourier, AWB 7741 2208Destination");
  });

  it("a credit note: its party, a line and its reason", async () => {
    const note = {
      ...doc, note_number: "CN/2026-27/3", note_date: "2026-11-20", invoice: 208, invoice_number: "208", invoice_date: "2026-11-12",
      reason: "returned", round_off: "0.80", total_amount: "62740.00",
    } as unknown as DjangoCreditNote;
    const invoice = creditNoteForPrint(note);
    // The reason is the app's own words today; the print takes whatever its meta holds through the same filter.
    const meta = { ...printMeta("credit_note", note), reason: "Goods returned 🔁 unworn" };
    const text = await printed({ invoice, customer: billedTo(invoice, record), kind: "credit_note", meta } as Partial<Props>);
    asTyped(text);
    expect(text).toContain("ReasonGoods returned unworn");
    expect(text).toContain("Against Tax Invoice208 dated 12-Nov-26");
  });

  it("a practice bill: its party, a line and its firm (it has no note)", async () => {
    const invoice = {
      ...props.invoice, invoiceNumber: "PRACTICE-3", customerName: "Asha 💍 Jewellers", businessName: "MEERA 🌟 ORNAMENTS",
      items: [{ ...props.invoice.items[0], productName: "Silver 💎 Utensils" }],
    };
    const text = await printed({
      invoice, kind: "practice",
      business: { ...props.business, name: "MEERA 🌟 ORNAMENTS" },
      customer: { ...props.customer, name: "Asha 💍 Jewellers", address: "8 Demo Road 🏠, Pune" },
    } as Partial<Props>);
    asTyped(text);
    expect(text).toContain("MEERA ORNAMENTS");
    expect(text).not.toMatch(/MEERA \S+ ORNAMENTS/);
  });
});
