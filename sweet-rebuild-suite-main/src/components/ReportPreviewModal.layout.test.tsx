/**
 * The report preview's layout. jsdom lays nothing out, so these check the classes that do it; the browser check is
 * notes/pr3/g2/measure.js.
 * - C-42: on a phone the header was one row that couldn't wrap, so the title ran under the "Cash/bank split" box and
 *   the file name was cut to "GS…". The title now takes the first row there, and the file name wraps.
 * - P1-d: at 1280 px the invoice table's 13 columns ran about 60 px past the screen; with a shop's bills (a supplier's
 *   bill number like MBJ/GST/2026-27/001234, long names, lakhs) 106 px at 1280, 20 at 1366, 90 at 1440 (review, m7).
 *   Below 1536 px every cell has 4 px less padding a side (104 px in all), and Commodity, the party and the firm end at
 *   9rem with "…", the full name on hover; Bill No. stays whole, an identifier is never cut. From 1536 px all as
 *   before. Tablets and phones still scroll the table (its min-width is 68rem).
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import ReportPreviewModal from "./ReportPreviewModal";

const bill = {
  id: "1", invoiceNumber: "KGH/2026-27/108", invoice_date: "2026-09-10", customerName: "MEHTA BULLION CO", businessId: "1",
  type: "OUTWARD", items: [{ productName: "Gold Jewellery 22 Karat (Hallmarked, BIS 916)" }],
  subtotal: 100000, totalCGST: 1500, totalSGST: 1500, totalIGST: 0, totalTax: 3000, total: 103000, roundedOff: 0,
};

function open() {
  render(<ReportPreviewModal isOpen onClose={() => {}} onDownload={() => {}} businesses={[]} customers={[]}
    filename="GST-Report_KIRAN-GOLD-HOUSE_FY2026-27_sales-and-purchases.xlsx" invoices={[bill] as never}
    splitChecked={false} onSplitChange={() => {}} />);
}

describe("the report preview's header on a phone (C-42)", () => {
  it("gives the title and the whole file name the first row, with Close, and the other buttons the next", () => {
    open();
    const title = screen.getByRole("heading", { name: "Report Preview" }).parentElement as HTMLElement;
    const header = title.parentElement as HTMLElement;
    expect(header).toHaveClass("flex-wrap", "justify-end");
    // All of the first row but Close's 36 px on a phone; from sm sharing one row with the buttons, as before.
    expect(title).toHaveClass("min-w-0", "flex-1", "basis-[calc(100%-3.5rem)]", "sm:basis-0");
    const name = screen.getByText(/sales-and-purchases\.xlsx/);
    expect(name).toHaveClass("break-words", "sm:truncate");
    expect(name).not.toHaveClass("truncate");
    // Close beside the title, the split box and Download after it; the order of the page from sm.
    expect(screen.getByRole("button", { name: "Close preview" })).toHaveClass("order-1", "sm:order-none");
    expect(screen.getByRole("checkbox").closest("label")).toHaveClass("order-2", "sm:order-none", "whitespace-nowrap");
    expect(screen.getByRole("button", { name: /Download Excel/ })).toHaveClass("order-2", "sm:order-none");
  });
});

describe("the report preview's invoice table at 1280-1535 px (P1-d)", () => {
  it("tightens every cell and caps the three names below 1536 px, and only that table; Bill No. stays whole", () => {
    const firm = "KIRAN GOLD HOUSE (SANDBOX) GOLD AND DIAMOND JEWELLERS";
    render(<ReportPreviewModal isOpen onClose={() => {}} onDownload={() => {}} businesses={[{ id: "1", name: firm }] as never} customers={[]}
      filename="report.xlsx" invoices={[{ ...bill, invoiceNumber: "MBJ/GST/2026-27/001234", customerName: "SHREE MAHAVEER JEWELLERS AND SONS PRIVATE LIMITED" }] as never} />);
    const table = screen.getByRole("columnheader", { name: "Bill No." }).closest("table") as HTMLElement;
    expect(table).toHaveClass("min-w-[68rem]", "[&_th]:px-2", "[&_td]:px-2", "min-[1536px]:[&_th]:px-3", "min-[1536px]:[&_td]:px-3");
    expect(table.className).not.toMatch(/1367/);
    const commodity = screen.getByText("Gold Jewellery 22 Karat (Hallmarked, BIS 916)");
    expect(commodity).toHaveClass("max-w-[9rem]", "min-[1536px]:max-w-[13rem]", "truncate");
    expect(commodity).toHaveAttribute("title", "Gold Jewellery 22 Karat (Hallmarked, BIS 916)");
    // The party and the firm end at 9rem with "…" below 1536, their full names on hover (review, m7).
    const party = screen.getByText("SHREE MAHAVEER JEWELLERS AND SONS PRIVATE LIMITED");
    expect(party).toHaveClass("max-w-[9rem]", "min-[1536px]:max-w-[13rem]", "truncate");
    expect(party).toHaveAttribute("title", "SHREE MAHAVEER JEWELLERS AND SONS PRIVATE LIMITED");
    const business = screen.getByText(firm);
    expect(business).toHaveClass("max-w-[9rem]", "min-[1536px]:max-w-[11rem]", "truncate");
    expect(business).toHaveAttribute("title", firm);
    // An identifier is never cut.
    const number = screen.getByText("MBJ/GST/2026-27/001234");
    expect(number).toHaveClass("whitespace-nowrap");
    expect(number.className).not.toMatch(/truncate|max-w/);
    // The summary above has room at every width: as it was.
    const summary = screen.getByRole("columnheader", { name: "Section" }).closest("table") as HTMLElement;
    expect(summary.className).not.toMatch(/px-2/);
  });
});
