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
});
