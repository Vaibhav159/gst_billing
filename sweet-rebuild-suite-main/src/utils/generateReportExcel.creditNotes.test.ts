/**
 * Credit notes in the CA's Excel (C-30): their own sheet, one row a note line, and taken off the sales in the Summary
 * and each firm's period summary, so the net tax is the sales' tax less the notes', less the purchases'. A re-imported
 * workbook (the import screen takes this file back) never books a note as a sale.
 */
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx-js-style";
import { generateReportExcel } from "./generateReportExcel";
import { parseInvoiceExcel } from "./parseInvoiceExcel";
import type { Business, Customer, Invoice } from "./mockData";
import type { DjangoCreditNote, DjangoCreditNoteLine } from "@/types/api";

function bill(over: Record<string, unknown> = {}): Invoice {
  return {
    id: "1", invoiceNumber: "T-1", invoice_date: "2026-07-10",
    customerId: "1", customerName: "TEST PARTY", businessId: "1",
    businessName: "TEST JEWELLERS", type: "OUTWARD", isIGST: false,
    items: [{ productId: "1", productName: "Silver", hsn: "711311", gstRate: 3, qty: 10, rate: 100, unit: "gms", amount: 1030, cgst: 15, sgst: 15, igst: 0 }],
    subtotal: 1000, totalCGST: 15, totalSGST: 15, totalIGST: 0, totalTax: 30,
    total: 1030, paymentMode: "cash", financialYear: "2026-27",
    createdAt: "", updatedAt: "", lineItemCount: 1,
    ...over,
  } as unknown as Invoice;
}

const line = (over: Partial<DjangoCreditNoteLine>): DjangoCreditNoteLine => ({
  id: 1, source_line_id: 1, product_name: "Silver", hsn_code: "711311", unit: "gms", gst_tax_rate: "0.0300",
  quantity: "4.000", rate: "100.00", cgst: "6.00", sgst: "6.00", igst: "0.00", amount: "412.00", taxable: "400.00", position: 0,
  ...over,
});

const note = (over: Partial<DjangoCreditNote>): DjangoCreditNote => ({
  id: 1, business: 1, business_name: "TEST JEWELLERS", customer: 1, invoice: 1, invoice_number: "T-1", invoice_date: "2026-07-10",
  note_number: "CN/2026-27/1", note_date: "2026-07-20", reason: "returned", round_off: "0.00", total_amount: "412.00",
  taxable: "400.00", cgst: "6.00", sgst: "6.00", igst: "0.00", lines: [line({})], created_by_name: "", created_at: "",
  party_name: "TEST PARTY", party_address: "", party_gstin: "", party_state: "RAJASTHAN", place_of_supply: "08",
  ...over,
});

const firms = [{ id: "1", name: "TEST JEWELLERS", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] as unknown as Business[];
const parties = [{ id: "1", name: "TEST PARTY" }] as unknown as Customer[];

// Two sales (one IGST) and a purchase; 4 g of the first sale back, and two lines of the second, rounded to the rupee.
const bills = [
  bill(),
  bill({ id: "2", invoiceNumber: "T-2", invoice_date: "2026-07-12", isIGST: true, subtotal: 2000, totalCGST: 0, totalSGST: 0,
    totalIGST: 60, totalTax: 60, total: 2060,
    items: [{ productId: "1", productName: "Gold", hsn: "711319", gstRate: 3, qty: 2, rate: 1000, unit: "gms", amount: 2060, cgst: 0, sgst: 0, igst: 60 }] }),
  bill({ id: "3", invoiceNumber: "P-1", type: "INWARD", subtotal: 500, totalCGST: 7.5, totalSGST: 7.5, totalTax: 15, total: 515,
    items: [{ productId: "1", productName: "Silver", hsn: "711311", gstRate: 3, qty: 5, rate: 100, unit: "gms", amount: 515, cgst: 7.5, sgst: 7.5, igst: 0 }] }),
];
const notes = [
  note({}),
  note({
    id: 2, invoice: 2, invoice_number: "T-2", invoice_date: "2026-07-12", note_number: "CN/2026-27/2", note_date: "2026-07-25",
    round_off: "-0.35", total_amount: "618.00", party_gstin: "24AACFS5512M1Z8",
    lines: [
      line({ id: 3, source_line_id: 2, product_name: "Gold", hsn_code: "711319", quantity: "0.500", rate: "1000.58",
        cgst: "0.00", sgst: "0.00", igst: "15.01", amount: "515.30", taxable: "500.29", position: 0 }),
      line({ id: 4, source_line_id: 2, product_name: "Gold", hsn_code: "711319", quantity: "0.100", rate: "1000.50",
        cgst: "0.00", sgst: "0.00", igst: "3.00", amount: "103.05", taxable: "100.05", position: 1 }),
    ],
  }),
];

function toBuffer(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}
const book = async (creditNotes?: DjangoCreditNote[]) =>
  XLSX.read(await toBuffer(generateReportExcel({ invoices: bills, businesses: firms, customers: parties, creditNotes })), { type: "array" });
const rows = (ws: XLSX.WorkSheet) => XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" }) as unknown[][];
const rowStarting = (ws: XLSX.WorkSheet, first: string) => rows(ws).find((r) => r[0] === first) as unknown[];

describe("the Credit Notes sheet (C-30)", () => {
  it("lists each note line in the CA's columns, under its firm and month", async () => {
    const ws = (await book(notes)).Sheets["Credit Notes"];
    expect(ws).toBeTruthy();
    const all = rows(ws);
    expect(all.slice(0, 4).map((r) => r[0])).toEqual(["TEST JEWELLERS", "Credit Notes", "Month: Jul 2026", "GSTIN: 08AAGPL3375F1ZO"]);
    expect(all[4]).toEqual(["S.No.", "Note No.", "Note Date", "Party Name", "GST Number", "Against Bill", "Bill Date",
      "Commodity", "HSN Code", "GST Rate", "Quantity", "Rate (₹/unit)", "Taxable Value (₹)", "CGST (₹)", "SGST (₹)", "IGST (₹)", "Total (₹)"]);
    expect(all[5]).toEqual([1, "CN/2026-27/1", "20-07-2026", "TEST PARTY", "-", "T-1", "10-07-2026", "Silver", "711311", "3%",
      4, 100, 400, 6, 6, 0, 412]);
    // A note of two lines names itself once, its value (as credited, to the rupee) on its first line.
    expect(all[6]).toEqual([2, "CN/2026-27/2", "25-07-2026", "TEST PARTY", "24AACFS5512M1Z8", "T-2", "12-07-2026", "Gold", "711319",
      "3%", 0.5, 1000.58, 500.29, 0, 0, 15.01, 618]);
    expect(all[7].slice(0, 7)).toEqual(["", "", "", "", "", "", ""]);
    expect(all[7].slice(12)).toEqual([100.05, 0, 0, 3, ""]);
    expect(all[8][0]).toBe("TOTAL");
    expect(all[8].slice(12)).toEqual([1000.34, 6, 6, 18.01, 1030]);
  });

  it("is left out when the period has no notes", async () => {
    expect((await book()).SheetNames).toEqual(["Summary", "TEST JEWELLERS"]);
    expect((await book([])).SheetNames).toEqual(["Summary", "TEST JEWELLERS"]);
  });
});

describe("the Summary with credit notes (C-30)", () => {
  it("takes the notes off the sales, as minus figures, and gives the net sales", async () => {
    const ws = (await book(notes)).Sheets.Summary;
    // Count, taxable, CGST, SGST, IGST, round-off, value.
    expect(rowStarting(ws, "Less: credit notes").slice(1, 8)).toEqual([2, -1000.34, -6, -6, -18.01, 0.35, -1030]);
    expect(rowStarting(ws, "Net sales").slice(2, 8)).toEqual([1999.66, 9, 9, 41.99, 0.35, 2060]);
    // Under the sales: after the grand total.
    const all = rows(ws).map((r) => r[0]);
    expect(all.indexOf("Less: credit notes")).toBe(all.indexOf("GRAND TOTAL") + 1);
  });

  it("nets the notes out of each firm's net and the grand total's", async () => {
    const ws = (await book(notes)).Sheets.Summary;
    expect(rows(ws)[2][15]).toBe("Net: Sales less Credit Notes and Purchases (₹)");
    // 3,090 of sales, 1,030 of notes, 515 of purchases.
    expect(rowStarting(ws, "TEST JEWELLERS")[15]).toBe(1545);
    expect(rowStarting(ws, "GRAND TOTAL")[15]).toBe(1545);
  });

  it("gives a firm with notes and no bill in the period its row", async () => {
    const other = note({ id: 9, business: 2, business_name: "OTHER FIRM", total_amount: "412.00" });
    const ws = XLSX.read(await toBuffer(generateReportExcel({ invoices: bills, businesses: firms, customers: parties, creditNotes: [other] })),
      { type: "array" }).Sheets.Summary;
    expect(rowStarting(ws, "OTHER FIRM").slice(1, 8)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(rowStarting(ws, "OTHER FIRM")[15]).toBe(-412);
  });
});

describe("a firm's period summary with credit notes (C-30)", () => {
  it("puts the notes under the sales, and the net tax is the sales' less the notes', less the purchases'", async () => {
    const ws = (await book(notes)).Sheets["TEST JEWELLERS"];
    expect(rowStarting(ws, "Less: credit notes (2)").slice(10, 16)).toEqual([-1000.34, -6, -6, -18.01, 0.35, -1030]);
    expect(rowStarting(ws, "Net sales").slice(10, 16)).toEqual([1999.66, 9, 9, 41.99, 0.35, 2060]);
    // Taxable 3,000 − 1,000.34 − 500; CGST 15 − 6 − 7.5; IGST 60 − 18.01; value 3,090 − 1,030 − 515.
    expect(rowStarting(ws, "NET: SALES LESS CREDIT NOTES AND PURCHASES").slice(10, 16)).toEqual([1499.66, 1.5, 1.5, 41.99, 0.35, 1545]);
    expect(rowStarting(ws, "NET: SALES LESS PURCHASES")).toBeUndefined();
  });
});

describe("the workbook taken back by the import screen (C-30)", () => {
  it("brings back the bills only: no credit note becomes a sale", async () => {
    const buffer = await toBuffer(generateReportExcel({ invoices: bills, businesses: firms, customers: parties, creditNotes: notes }));
    const { firms: read } = parseInvoiceExcel(buffer);
    expect(read.map((f) => f.firmName)).toEqual(["TEST JEWELLERS"]);
    expect(read[0].invoices.map((i) => [i.billNo, i.invoiceDate, i.supplyType])).toEqual([
      ["T-1", "2026-07-10", "Outward Supply"], ["T-2", "2026-07-12", "Outward Supply"], ["P-1", "2026-07-10", "Inward Supply"]]);
  });

  it("skips a sheet named Credit Notes, whatever its columns say", async () => {
    // A bills sheet under the notes' name: before the importer skipped it by name, it was read as sales.
    const wb = await book();
    const firmSheet = wb.SheetNames.find((name) => name.toLowerCase() !== "summary") as string;
    const renamed = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(renamed, wb.Sheets[firmSheet], "Credit Notes");
    const out = XLSX.write(renamed, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
    expect(parseInvoiceExcel(out).firms).toEqual([]);
  });
});

