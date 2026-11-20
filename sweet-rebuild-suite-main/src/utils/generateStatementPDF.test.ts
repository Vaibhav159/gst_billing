/**
 * The statement PDF (C-08, C-09). "Dr/Cr" sat over "Amount", so every amount read like "1,02,56Dr14", and it called
 * paid bills receivable. It now prints what was billed, each column apart.
 */
import { describe, expect, it, vi } from "vitest";

const { drawn } = vi.hoisted(() => ({ drawn: [] as { text: string; x: number; y: number; align?: string }[] }));

vi.mock("jspdf", () => ({
  default: class {
    text(text: string, x: number, y: number, opts?: { align?: string }) { drawn.push({ text, x, y, align: opts?.align }); }
    setFontSize() {} setFont() {} setDrawColor() {} setLineWidth() {} line() {} setFillColor() {} rect() {} setTextColor() {} addPage() {}
    output() { return new Blob(); }
  },
}));

import { generateStatementPDF } from "./generateStatementPDF";

const opts = {
  customerName: "MEHTA BULLION CO", dateRange: { from: "01 Apr 2025", to: "31 Mar 2026" },
  invoices: [
    { invoiceNumber: "5", date: "10 Jun 2025", businessName: "KIRAN GOLD HOUSE", type: "OUTWARD", amount: 102560.14, balance: 102560.14 },
    { invoiceNumber: "S-1", date: "11 Jun 2025", businessName: "KIRAN GOLD HOUSE", type: "INWARD", amount: 2560.14, balance: 100000 },
  ],
  totals: { outward: 102560.14, inward: 2560.14, net: 100000 },
  firm: null,
};

describe("generateStatementPDF", () => {
  it("prints no Dr or Cr, and no 'Net Balance' claim", () => {
    drawn.length = 0;
    generateStatementPDF(opts);
    expect(drawn.filter((d) => /\b(Dr|Cr)\b/.test(d.text))).toEqual([]);
    expect(drawn.map((d) => d.text)).toContain("Net billed (sales less purchases)");
    // It goes to the customer (review of G6): not "your payment wasn't recorded".
    expect(drawn.map((d) => d.text)).toContain("Bills issued; payments aren't shown, so this isn't a statement of dues.");
  });

  it("keeps each figure in a column of its own", () => {
    drawn.length = 0;
    generateStatementPDF(opts);
    const row = drawn.filter((d) => d.y === drawn.find((e) => e.text === "10 Jun 2025")!.y);
    expect(row.map((d) => d.text)).toEqual(["1", "10 Jun 2025", "5", "KIRAN GOLD HOUSE", "Sale", "1,02,560.14", "1,02,560.14"]);
    // Right-aligned figures end at least 25 mm apart, so neither runs into the other.
    const [amount, total] = row.slice(-2);
    expect(total.x - amount.x).toBeGreaterThanOrEqual(25);
  });
});

// C-29: the statement named the customer and no one else; a firm's statement went out without saying whose it was.
describe("generateStatementPDF's issuer (C-29)", () => {
  const y = (text: string) => drawn.find((d) => d.text === text)!.y;
  // Centred under the title, above the customer; the period stands at the right.
  const underTheTitle = () => drawn
    .filter((d) => d.align === "center" && d.y > y("CUSTOMER STATEMENT") && d.y < y("MEHTA BULLION CO")).map((d) => d.text);

  it("says under the title which firm it is from, and its GSTIN", () => {
    drawn.length = 0;
    generateStatementPDF({ ...opts, firm: { name: "KIRAN GOLD HOUSE", gstin: "08AAGPL3375F1ZO" } });
    expect(underTheTitle()).toEqual(["From: KIRAN GOLD HOUSE · GSTIN 08AAGPL3375F1ZO"]);
  });

  it("leaves out a GSTIN the firm hasn't got", () => {
    drawn.length = 0;
    generateStatementPDF({ ...opts, firm: { name: "KIRAN GOLD HOUSE" } });
    expect(underTheTitle()).toEqual(["From: KIRAN GOLD HOUSE"]);
  });

  it("says All firms for a statement of every firm's bills", () => {
    drawn.length = 0;
    generateStatementPDF({ ...opts, firm: null });
    expect(underTheTitle()).toEqual(["All firms"]);
  });

  it("names a credit note's row and gives the notes their own total (C-30)", () => {
    drawn.length = 0;
    generateStatementPDF({
      ...opts,
      invoices: [
        ...opts.invoices,
        { invoiceNumber: "CN/2025-26/1", date: "12 Jun 2025", businessName: "KIRAN GOLD HOUSE", type: "CREDIT_NOTE", amount: 1000, balance: 99000 },
      ],
      totals: { outward: 102560.14, inward: 2560.14, notes: 1000, net: 99000 },
    });
    const texts = drawn.map((d) => d.text);
    expect(texts).toContain("Credit note");
    expect(texts.filter((t) => t === "Purchase")).toHaveLength(1);
    expect(texts).toContain("Less credit notes");
    expect(texts).toContain("Net billed (sales less credit notes and purchases)");
  });
});

describe("generateStatementPDF's text (W-4)", () => {
  // The breaker walkthrough's W-4: the PDFs' Times fonts have no emoji, so 💍 printed as "=•". Left out, as on the bill's
  // PDF (src/utils/pdfText.ts); the rest of each name kept.
  it("leaves emoji out of the customer's, the address's and a firm's names", () => {
    drawn.length = 0;
    generateStatementPDF({ ...opts, customerName: "WALK-A 💍 Ring Buyer 😀", customerAddress: "12 Bapu Bazaar 🏠, Udaipur",
      invoices: [{ ...opts.invoices[0], businessName: "KIRAN 💎 GOLD" }], firm: { name: "KIRAN GOLD HOUSE ✨" } });
    const texts = drawn.map((d) => d.text).join("\n");
    expect(texts).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(texts).toContain("WALK-A Ring Buyer");
    expect(texts).toContain("12 Bapu Bazaar, Udaipur");
    expect(texts).toContain("KIRAN GOLD");
  });
});
