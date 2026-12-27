/**
 * The report preview's last row is the net, sales less purchases (C-15): its "Grand Total" added purchases to sales,
 * and their tax to the output tax.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import ReportPreviewModal from "./ReportPreviewModal";

const bill = (type: string, subtotal: number, cgst: number) => ({
  id: type, invoiceNumber: type, invoice_date: "2026-07-10", customerName: "PARTY", businessName: "FIRM", type,
  items: [], subtotal, totalCGST: cgst, totalSGST: cgst, totalIGST: 0, totalTax: 2 * cgst, total: subtotal + 2 * cgst,
});

describe("ReportPreviewModal (C-15)", () => {
  it("ends with the net, sales less purchases", () => {
    render(<ReportPreviewModal isOpen onClose={() => {}} onDownload={() => {}} filename="report.xlsx" businesses={[]} customers={[]}
      invoices={[bill("OUTWARD", 1000, 15), bill("INWARD", 500, 7.5)] as never} />);
    const row = screen.getByText("Net: sales less purchases").closest("tr") as HTMLElement;
    expect(row).toHaveTextContent("500.00");
    expect(row).toHaveTextContent("7.50");
    expect(row).toHaveTextContent("515.00");
    expect(screen.queryByText("Grand Total")).toBeNull();
  });

  it("shows the round-off between the tax and the total, so each row adds up (review of G8, M3)", () => {
    // Rs 1,000 + 15 + 15 of lines, billed Rs 1,030: a round-off of 0; Rs 500.20 + 7.50 + 7.50, billed Rs 515: -0.20.
    const rounded = { ...bill("OUTWARD", 500.2, 7.5), id: "S-2", invoiceNumber: "S-2", total: 515, roundedOff: -0.2 };
    render(<ReportPreviewModal isOpen onClose={() => {}} onDownload={() => {}} filename="report.xlsx" businesses={[]} customers={[]}
      invoices={[{ ...bill("OUTWARD", 1000, 15), roundedOff: 0 }, rounded] as never} />);
    const heads = screen.getAllByRole("columnheader").map((th) => th.textContent);
    expect(heads.filter((h) => h === "Round off")).toHaveLength(2);
    const sales = screen.getByText("Outward Supply").closest("tr") as HTMLElement;
    expect([...sales.querySelectorAll("td")].map((td) => td.textContent).slice(2)).toEqual(
      ["1,500.20", "22.50", "22.50", "0.00", "-0.20", "1,545.00"]);
    const row = screen.getByText("S-2").closest("tr") as HTMLElement;
    expect([...row.querySelectorAll("td")].map((td) => td.textContent).slice(-2)).toEqual(["-0.20", "515.00"]);
  });
});
