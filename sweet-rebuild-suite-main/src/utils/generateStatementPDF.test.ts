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
