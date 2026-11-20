/**
 * The phone's bill preview shows what the PDF prints, to the paisa (B-10): it worked weight × rate out again and
 * printed "62,304.188", "Taxable Value ₹1,10,754.188" and a rate of "6,153.5" where the PDF says 62,304.19.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import InvoiceHTMLPreview from "./InvoiceHTMLPreview";

const invoice = {
  id: "1", invoiceNumber: "AUDIT-B-001", invoice_date: "2026-07-15", type: "OUTWARD", total: 64173.32,
  items: [{ productName: "Gold Chain", hsn: "711319", qty: 10.125, rate: 6153.5, unit: "gms", amount: 64173.32, cgst: 934.57, sgst: 934.56, igst: 0 }],
} as never;
const business = { id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" } as never;
const customer = { id: "5", name: "LOCAL BUYER" } as never;

describe("InvoiceHTMLPreview's amounts (B-10)", () => {
  it("shows each line's stored taxable and every amount to 2 decimals", () => {
    const { container } = render(<InvoiceHTMLPreview invoice={invoice} business={business} customer={customer} />);
    const text = container.textContent || "";
    expect(screen.getByText("62,304.19")).toBeInTheDocument();
    expect(text).toContain("Taxable Value₹62,304.19");
    expect(screen.getByText("6,153.50")).toBeInTheDocument();
    // Every amount on its own, a cell or a total: two decimals, the rate apart.
    const figures = [...container.querySelectorAll("td, span")].map((e) => e.textContent || "").filter((t) => /^₹?[\d,]+\.\d+$/.test(t));
    expect(figures).toEqual(["6,153.50", "62,304.19", "₹62,304.19", "₹934.57", "₹934.56", "₹64,173.32"]);
  });

  it("shows a document's taxable as stored, not weight × rate again", () => {
    const doc = { ...(invoice as object), total: 64163.81, items: [{ productName: "Gold Bar", hsn: "710813", qty: 10.124, rate: 6153.5, unit: "gms", amount: 64163.81, cgst: 0, sgst: 0, igst: 1868.85 }] } as never;
    const { container } = render(<InvoiceHTMLPreview invoice={doc} business={business} customer={customer} />);
    expect(container.textContent).toContain("Taxable Value₹62,294.96");
    expect(container.textContent).not.toContain("62,298.03");
  });

  it("shows a head stored to 3 decimals to the paisa", () => {
    const legacy = { ...(invoice as object), total: 64163.82, items: [{ productName: "Gold Bar", hsn: "710813", qty: 10.124, rate: 6153.5, unit: "gms", amount: 64163.817, cgst: 0, sgst: 0, igst: 1868.857 }] } as never;
    const { container } = render(<InvoiceHTMLPreview invoice={legacy} business={business} customer={customer} />);
    expect(container.textContent).toContain("IGST₹1,868.86");
    expect(container.textContent).not.toContain("1,868.857");
  });
});

describe("InvoiceHTMLPreview's round-off (B-42)", () => {
  it("shows the round-off and the rupee total, in figures and in words", () => {
    const rounded = { ...(invoice as object), total: 64173, roundedOff: -0.32 } as never;
    const { container } = render(<InvoiceHTMLPreview invoice={rounded} business={business} customer={customer} />);
    const text = container.textContent || "";
    expect(text).toContain("SGST₹934.56Round off−₹0.32Total₹64,173.00");
    expect(text).toContain("INR Sixty Four Thousand One Hundred Seventy Three Rupees Only");
  });
});

// The phone shows the PDF's words for each kind of print (mockup board Prints.dc.html); it said "Tax Invoice" and
// "Invoice No." on all of them.
describe("InvoiceHTMLPreview's words for each kind", () => {
  const textOf = (props: object) => render(<InvoiceHTMLPreview invoice={invoice} business={business} customer={customer} {...props} />).container.textContent || "";

  it("names a bill as before", () => {
    const text = textOf({});
    expect(text).toContain("TAX INVOICE");
    expect(text).toContain("Buyer (Bill to)");
    expect(text).toContain("Invoice No.AUDIT-B-001");
    expect(text).toContain("Total₹64,173.32");
    expect(text).toContain("Amount Chargeable (in words): INR");
  });

  it("names a purchase a PURCHASE RECORD from the supplier, as its PDF does", () => {
    const text = render(<InvoiceHTMLPreview invoice={{ ...(invoice as object), type: "INWARD" } as never} business={business} customer={customer} />).container.textContent || "";
    expect(text).toContain("PURCHASE RECORD");
    expect(text).toContain("Supplier (Bill from)");
  });

  it("shows a challan's title, consignee and value of goods, and no amount in words", () => {
    const text = textOf({ kind: "challan" });
    expect(text).toContain("DELIVERY CHALLANGoods sent on approval · not a tax invoice (CGST Rule 55)");
    expect(text).toContain("Consignee (Ship to)");
    expect(text).toContain("Challan No.AUDIT-B-001");
    expect(text).toContain("Value of goods₹64,173.32");
    expect(text).not.toContain("(in words)");
    expect(text).not.toMatch(/TAX INVOICE|Invoice No\.|Buyer \(Bill to\)/);
  });

  it("shows a credit note's amount credited, in figures and in words", () => {
    const text = textOf({ kind: "credit_note" });
    expect(text).toContain("CREDIT NOTE");
    expect(text).toContain("Credit Note No.AUDIT-B-001");
    expect(text).toContain("Amount credited₹64,173.32");
    expect(text).toContain("Amount credited (in words): INR");
  });

  it("shows a practice bill as practice", () => {
    const text = textOf({ kind: "practice" });
    expect(text).toContain("PRACTICE BILL: NOT A TAX INVOICE");
    expect(text).toContain("Bill No.AUDIT-B-001");
    expect(text).toContain("Total (practice)₹64,173.32");
  });
});
