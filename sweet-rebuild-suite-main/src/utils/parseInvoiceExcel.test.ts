import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx-js-style";
import { matchFirm, normalizeDate, toImportReadyInvoices, parseInvoiceExcel } from "./parseInvoiceExcel";
import type { ParsedExcelResult } from "./parseInvoiceExcel";
import { generateSampleExcelBytes } from "./generateSampleExcel";

describe("normalizeDate", () => {
  it("converts DD-MM-YYYY to YYYY-MM-DD", () => {
    expect(normalizeDate("15-03-2026")).toBe("2026-03-15");
  });

  it("converts DD/MM/YYYY to YYYY-MM-DD", () => {
    expect(normalizeDate("01/12/2025")).toBe("2025-12-01");
  });

  it("returns YYYY-MM-DD as-is", () => {
    expect(normalizeDate("2026-04-10")).toBe("2026-04-10");
  });

  it("handles single-digit day and month", () => {
    expect(normalizeDate("5-3-2026")).toBe("2026-03-05");
  });

  it("returns empty string for empty input", () => {
    expect(normalizeDate("")).toBe("");
  });
});

describe("toImportReadyInvoices — Product master lookup", () => {
  function makeParsed(rows: Array<Partial<{ commodity: string; qty: number; rate: number; gstRate: number | null; totalInvoiceValue: number }>>): ParsedExcelResult {
    return {
      firms: [{
        firmName: "Test Firm",
        gstin: "08AAGPL3375F1ZO",
        supplyType: "Outward Supply",
        month: "Apr 2026",
        invoices: rows.map((r, i) => ({
          supplyType: "Outward Supply",
          sNo: i + 1,
          billNo: String(i + 1),
          invoiceDate: "2026-04-01",
          partyName: `Party ${i + 1}`,
          gstNumber: "",
          commodity: r.commodity || "GOLD",
          hsnCode: "",
          gstRate: r.gstRate ?? null,  // a sheet without the rate gives none
          qty: r.qty ?? 0,
          rate: r.rate ?? 0,
          taxableValue: 0,
          cgst: 0,
          sgst: 0,
          igst: 0,
          totalInvoiceValue: r.totalInvoiceValue ?? 0,
        })),
      }],
      summary: [],
    };
  }

  it("says whether a bill's total is the sheet's or worked out (review of P2-G1, I2)", () => {
    // Worked out, the lines' sum went to the server as if printed, and a sheet's sale stayed at the paisa.
    const products = [{ name: "GOLD ORNAMENTS", hsn_code: "711319", gst_tax_rate: 0.03 }];
    const worked = toImportReadyInvoices(makeParsed([{ commodity: "GOLD ORNAMENTS", qty: 5, rate: 14000 }]), products)[0];
    expect(worked.totalFromSheet).toBe(false);
    const printed = toImportReadyInvoices(
      makeParsed([{ commodity: "GOLD ORNAMENTS", qty: 5, rate: 14000, totalInvoiceValue: 72100 }]), products)[0];
    expect(printed.totalFromSheet).toBe(true);
  });

  it("says whether a bill's heads are the sheet's or worked out (full review of PR 2, R3-I1)", () => {
    // Worked out from the row's GSTIN alone, the review files them again once it knows the GSTIN the bill will carry.
    const products = [{ name: "GOLD ORNAMENTS", hsn_code: "711319", gst_tax_rate: 0.03 }];
    const worked = toImportReadyInvoices(makeParsed([{ commodity: "GOLD ORNAMENTS", qty: 5, rate: 14000 }]), products)[0];
    expect([worked.totalCGST, worked.headsFromSheet]).toEqual([1050, false]);
    const sheet = makeParsed([{ commodity: "GOLD ORNAMENTS", qty: 5, rate: 14000 }]);
    Object.assign(sheet.firms[0].invoices[0], { cgst: 1050, sgst: 1050 });
    expect(toImportReadyInvoices(sheet, products)[0].headsFromSheet).toBe(true);
  });

  it("computes taxable + tax + total when only Qty + Rate are present, looking up GST from Product master", () => {
    const parsed = makeParsed([{ commodity: "GOLD ORNAMENTS", qty: 5, rate: 14000 }]);
    const products = [{ name: "GOLD ORNAMENTS", hsn_code: "711319", gst_tax_rate: 0.03 }];
    const out = toImportReadyInvoices(parsed, products);
    expect(out).toHaveLength(1);
    const inv = out[0];
    // 5g × ₹14,000 = ₹70,000 taxable; 3% GST = ₹2,100 (₹1,050 CGST + ₹1,050 SGST); total = ₹72,100
    expect(inv.subtotal).toBe(70000);
    expect(inv.totalCGST).toBe(1050);
    expect(inv.totalSGST).toBe(1050);
    expect(inv.totalIGST).toBe(0);
    expect(inv.total).toBe(72100);
    // Item should have HSN looked up too
    expect(inv.items[0].hsn).toBe("711319");
    expect(inv.items[0].gstRate).toBe(3); // 3% (percentage form)
    expect(inv.items[0].amount).toBe(72100); // gross
  });

  it("falls back to gstRate from file row when product not in lookup", () => {
    const parsed = makeParsed([{ commodity: "PLATINUM", qty: 2, rate: 50000, gstRate: 5 }]);
    const out = toImportReadyInvoices(parsed, []); // empty product map
    const inv = out[0];
    // 2 × 50,000 = 100,000; 5% = 5,000 (2,500 CGST + 2,500 SGST); total 105,000
    expect(inv.subtotal).toBe(100000);
    expect(inv.totalCGST).toBe(2500);
    expect(inv.total).toBe(105000);
  });

  it("leaves zero values when neither file row nor product master has a GST rate", () => {
    const parsed = makeParsed([{ commodity: "UNKNOWN_THING", qty: 1, rate: 1000 }]);
    const out = toImportReadyInvoices(parsed, []);
    const inv = out[0];
    // Taxable computed (qty*rate) but no GST → no taxes
    expect(inv.subtotal).toBe(1000);
    expect(inv.totalCGST).toBe(0);
    expect(inv.totalSGST).toBe(0);
    expect(inv.total).toBe(1000); // amount = taxable since taxes are 0
  });

  it("keeps an explicit 0% even for a product the master taxes (review of M19)", () => {
    // 0 used to mean "no rate", so the master's 3% replaced it.
    const parsed = makeParsed([{ commodity: "GOLD ORNAMENTS", qty: 5, rate: 14000, gstRate: 0 }]);
    const products = [{ name: "GOLD ORNAMENTS", hsn_code: "711319", gst_tax_rate: 0.03 }];
    const [inv] = toImportReadyInvoices(parsed, products);
    expect(inv.items[0]).toMatchObject({ gstRate: 0, cgst: 0, sgst: 0, amount: 70000 });
  });

  it("sends no rate when neither the sheet nor the master has one", () => {
    const [inv] = toImportReadyInvoices(makeParsed([{ commodity: "UNKNOWN_THING", qty: 1, rate: 1000 }]), []);
    expect(inv.items[0].gstRate).toBeNull();
  });

  it("back-derives taxable from a supplied total + GST rate", () => {
    const parsed = makeParsed([{ commodity: "GOLD ORNAMENTS", totalInvoiceValue: 1030 }]);
    const products = [{ name: "GOLD ORNAMENTS", hsn_code: "711319", gst_tax_rate: 0.03 }];
    const out = toImportReadyInvoices(parsed, products);
    const inv = out[0];
    // 1030 / 1.03 = 1000 taxable; 3% = 30 (15 + 15)
    expect(inv.subtotal).toBe(1000);
    expect(inv.totalCGST).toBe(15);
    expect(inv.totalSGST).toBe(15);
    expect(inv.total).toBe(1030);
  });
});

// The smart template as a user fills it: a bill typed over its first example (the examples are skipped, A-25).
function filledTemplate(): ArrayBuffer {
  const bytes = generateSampleExcelBytes({
    businesses: [{ name: "F1", gst_number: "08AAA1234A1Z1" }],
    products: [{ name: "GOLD ORNAMENTS" }],
    withSamples: true,
  });
  const wb = XLSX.read(bytes, { type: "array" });
  const ws = wb.Sheets["F1 - OUT"];
  ws["B7"] = { t: "s", v: "1" };
  ws["D7"] = { t: "s", v: "ANIL GUPTA" };
  return XLSX.write(wb, { bookType: "xlsx", type: "array" });
}

describe("parseInvoiceExcel — regression: smart template (no HSN/GST Rate columns)", () => {
  it("does NOT misread the Rate column as GST Rate when columns are missing", () => {
    // Smart template has only 8 columns: S.No., Bill, Date, Party, GST,
    // Commodity, Qty, Rate. Old positional fallback (gst rate at index 7)
    // would have picked up the Rate value (~14000) and treated it as 14000%.
    // After fix: gstRate column missing → no rate (null; 0 is 0% since the
    // review of M19), backend resolves from Product master.
    const result = parseInvoiceExcel(filledTemplate());

    expect(result.firms.length).toBeGreaterThan(0);
    const firm = result.firms[0];
    expect(firm.invoices.length).toBeGreaterThan(0);
    for (const inv of firm.invoices) {
      // No rate (not present in file → backend resolves it)
      expect(inv.gstRate).toBeNull();
      // Rate should be the actual Rate value (≥ 100, not weirdly bonkers)
      // and qty should be a sensible weight
      if (inv.qty > 0 && inv.rate > 0) {
        expect(inv.rate).toBeGreaterThan(50); // any realistic rate
        expect(inv.qty).toBeLessThan(10000); // sanity: not millions
      }
    }
  });

  it("computed CGST stays sane for smart-template imports (Product master lookup)", () => {
    const result = parseInvoiceExcel(filledTemplate());
    const products = [{ name: "GOLD ORNAMENTS", hsn_code: "711319", gst_tax_rate: 0.03 }];
    const out = toImportReadyInvoices(result, products);

    // Pre-fix bug: CGST would be ~7300× actual on the sample row.
    // Post-fix: CGST is at most ~5% of taxable.
    for (const inv of out) {
      if (inv.subtotal > 0) {
        const ratio = inv.totalCGST / inv.subtotal;
        expect(ratio).toBeLessThan(0.1); // way under 10% — realistic CGST is 1.5%
      }
    }
  });
});

describe("toImportReadyInvoices — paise-exact split (H13)", () => {
  it("splits an odd-paise tax into whole paise instead of inventing one", () => {
    const parsed: ParsedExcelResult = {
      firms: [{
        firmName: "Test Firm", gstin: "08AAGPL3375F1ZO", supplyType: "Outward Supply", month: "Apr 2026",
        invoices: [{
          supplyType: "Outward Supply", sNo: 1, billNo: "1", invoiceDate: "2026-04-01",
          partyName: "Party 1", gstNumber: "", commodity: "SILVER", hsnCode: "711311",
          gstRate: 3, qty: 1, rate: 549.67, taxableValue: 0, cgst: 0, sgst: 0, igst: 0,
          totalInvoiceValue: 0,
        }],
      }],
      summary: [],
    };
    const [inv] = toImportReadyInvoices(parsed, []);
    // 549.67 at 3% is 16.49 of tax. Each half rounded on its own was 8.25 + 8.25.
    expect(inv.items[0]).toMatchObject({ cgst: 8.25, sgst: 8.24, igst: 0, amount: 566.16 });
    expect(inv.total).toBe(566.16);
  });
});

describe("toImportReadyInvoices — placeholder GSTINs (H12)", () => {
  it("does not take a URP walk-in for an out-of-state buyer", () => {
    const parsed: ParsedExcelResult = {
      firms: [{
        firmName: "Test Firm", gstin: "08AAGPL3375F1ZO", supplyType: "Outward Supply", month: "Apr 2026",
        invoices: [{
          supplyType: "Outward Supply", sNo: 1, billNo: "1", invoiceDate: "2026-04-01",
          partyName: "Walk-in", gstNumber: "URP", commodity: "SILVER", hsnCode: "711311",
          gstRate: 3, qty: 1, rate: 10000, taxableValue: 0, cgst: 0, sgst: 0, igst: 0,
          totalInvoiceValue: 0,
        }],
      }],
      summary: [],
    };
    const [inv] = toImportReadyInvoices(parsed, []);
    expect(inv.items[0]).toMatchObject({ cgst: 150, sgst: 150, igst: 0 });
  });
});

describe("parseInvoiceExcel — a register without Qty/Rate columns (H9)", () => {
  // A CA-style register: taxable value and tax, no quantity or price. With no
  // Qty/Rate headers the parser read fixed column positions, and "Rate%" was
  // taken as the price: Taxable 60,000 + CGST 900 imported as 60,000 x 900.
  function register(): ArrayBuffer {
    const ws = XLSX.utils.aoa_to_sheet([
      ["KIRAN GOLD HOUSE"],
      ["GSTIN: 08AAGPL3375F1ZO"],
      ["S.No.", "Bill No.", "Invoice Date", "Party Name", "GST Number", "Commodity", "HSN", "Rate%", "Taxable Value", "CGST", "SGST", "Total"],
      [1, "101", "05-04-2026", "ANIL GUPTA", "", "Gold Ornaments", "711319", 3, 60000, 900, 900, 61800],
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "KIRAN");
    return XLSX.write(wb, { type: "array", bookType: "xlsx" });
  }

  it("reads no quantity or price, and the Rate% column as the GST rate", () => {
    const [row] = parseInvoiceExcel(register()).firms[0].invoices;
    expect(row).toMatchObject({ qty: 0, rate: 0, gstRate: 3, taxableValue: 60000, cgst: 900, sgst: 900 });
  });

  it("sends the taxable value it read", () => {
    const [inv] = toImportReadyInvoices(parseInvoiceExcel(register()), []);
    expect(inv.items[0]).toMatchObject({ qty: 0, rate: 0, taxable: 60000, cgst: 900, sgst: 900, amount: 61800 });
  });
});

describe("parseInvoiceExcel — a cell formatted as a percent (H10)", () => {
  // Excel stores a cell shown as "3%" as 0.03. Used as a percent, 10 x 6,000
  // carried CGST 9 + SGST 9 instead of 900 + 900.
  function sheet(rateCell: number | string): ArrayBuffer {
    const ws = XLSX.utils.aoa_to_sheet([
      ["KIRAN GOLD HOUSE"],
      ["GSTIN: 08AAGPL3375F1ZO"],
      ["S.No.", "Bill No.", "Invoice Date", "Party Name", "GST Number", "Commodity", "HSN", "GST Rate", "Qty", "Rate", "Total"],
      [1, "102", "05-04-2026", "ANIL GUPTA", "", "Gold Ornaments", "711319", rateCell, 10, 6000, 0],
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "KIRAN");
    return XLSX.write(wb, { type: "array", bookType: "xlsx" });
  }

  it("reads 0.03 as 3% and taxes 60,000 at it", () => {
    const [inv] = toImportReadyInvoices(parseInvoiceExcel(sheet(0.03)), []);
    expect(inv.items[0]).toMatchObject({ gstRate: 3, cgst: 900, sgst: 900, amount: 61800 });
  });

  it("still reads 3 and \"3%\" as 3%, and 0.0025 as the 0.25% slab", () => {
    for (const cell of [3, "3%"]) {
      expect(toImportReadyInvoices(parseInvoiceExcel(sheet(cell)), [])[0].items[0].gstRate).toBe(3);
    }
    expect(toImportReadyInvoices(parseInvoiceExcel(sheet(0.0025)), [])[0].items[0].gstRate).toBe(0.25);
  });
});

describe("parseInvoiceExcel — a GST rate under 1% (review of H10)", () => {
  // The column holds percents. Read through rateToPercent, any off-slab value
  // up to 1 was taken for a fraction: the app's own export writes a blended
  // 0.8% (a GSTR-2A purchase) as the text "0.8%", and it came back as 80%.
  function sheet(rateCell: number | string, format?: string): ArrayBuffer {
    const ws = XLSX.utils.aoa_to_sheet([
      ["KIRAN GOLD HOUSE"],
      ["GSTIN: 08AAGPL3375F1ZO"],
      ["S.No.", "Bill No.", "Invoice Date", "Party Name", "GST Number", "Commodity", "HSN", "GST Rate", "Qty", "Rate", "Total"],
      [1, "103", "05-04-2026", "ANIL GUPTA", "", "Gold Ornaments", "711319", rateCell, 10, 6000, 0],
    ]);
    if (format) ws["H4"].z = format;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "KIRAN");
    return XLSX.write(wb, { type: "array", bookType: "xlsx" });
  }
  const rateOf = (rateCell: number | string, format?: string) =>
    toImportReadyInvoices(parseInvoiceExcel(sheet(rateCell, format)), [])[0].items[0];

  it("reads the text 0.8% as 0.8% and taxes at it", () => {
    expect(rateOf("0.8%")).toMatchObject({ gstRate: 0.8, cgst: 240, sgst: 240 });
  });

  it("reads a bare off-slab 0.5 as 0.5%, not 50%", () => {
    expect(rateOf(0.5).gstRate).toBe(0.5);
  });

  it("reads a cell formatted as a percentage by its value: 0.008 shown as 0.8% is 0.8%", () => {
    expect(rateOf(0.008, "0.0%").gstRate).toBe(0.8);
    expect(rateOf(0.03, "0%").gstRate).toBe(3);
  });

  it("still reads every slab either way", () => {
    for (const [cell, pct] of [[0.03, 3], [3, 3], ["3%", 3], [0.0025, 0.25], [0.25, 0.25], [18, 18]] as const) {
      expect(rateOf(cell).gstRate).toBe(pct);
    }
  });
});

describe("parseInvoiceExcel — a blank rate is no rate, a 0 is 0% (review of M19)", () => {
  function sheet(rateCell: number | string | null): ArrayBuffer {
    const ws = XLSX.utils.aoa_to_sheet([
      ["KIRAN GOLD HOUSE"],
      ["GSTIN: 08AAGPL3375F1ZO"],
      ["S.No.", "Bill No.", "Invoice Date", "Party Name", "GST Number", "Commodity", "HSN", "GST Rate", "Qty", "Rate", "Total"],
      [1, "104", "05-04-2026", "ANIL GUPTA", "", "Gold Ornaments", "711319", rateCell, 10, 6000, 0],
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "KIRAN");
    return XLSX.write(wb, { type: "array", bookType: "xlsx" });
  }

  it("reads a blank cell as no rate, and a 0 as 0%", () => {
    expect(parseInvoiceExcel(sheet(null)).firms[0].invoices[0].gstRate).toBeNull();
    expect(parseInvoiceExcel(sheet(0)).firms[0].invoices[0].gstRate).toBe(0);
    expect(parseInvoiceExcel(sheet("0%")).firms[0].invoices[0].gstRate).toBe(0);
  });
});

describe("parseInvoiceExcel — which header is the GST rate (review of H9)", () => {
  // H9 took any header with "rate" and "%" for the GST rate, the last one
  // winning, so "Making Rate %" beside "GST Rate" set a 12% GST; "GST %" wasn't
  // recognised at all, and "CGST %" (a half rate) could be read as CGST.
  function sheet(headers: string[], values: (string | number)[]): ArrayBuffer {
    const ws = XLSX.utils.aoa_to_sheet([
      ["KIRAN GOLD HOUSE"],
      ["GSTIN: 08AAGPL3375F1ZO"],
      ["S.No.", "Bill No.", "Invoice Date", "Party Name", "GST Number", "Commodity", "HSN", ...headers],
      [1, "105", "05-04-2026", "ANIL GUPTA", "", "Gold Ornaments", "711319", ...values],
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "KIRAN");
    return XLSX.write(wb, { type: "array", bookType: "xlsx" });
  }
  const row = (headers: string[], values: (string | number)[]) =>
    parseInvoiceExcel(sheet(headers, values)).firms[0].invoices[0];

  it("reads a GST % column as the GST rate", () => {
    expect(row(["GST %", "Qty", "Rate", "Total"], [3, 10, 6000, 0]).gstRate).toBe(3);
  });

  it("does not take a making-charge percentage for the GST rate", () => {
    expect(row(["GST Rate", "Making Rate %", "Qty", "Rate", "Total"], [3, 12, 10, 6000, 0]).gstRate).toBe(3);
  });

  it("reads CGST from the amount column, not the CGST % beside it", () => {
    const r = row(["GST Rate", "Taxable Value", "CGST", "CGST %", "SGST", "SGST %", "Total"],
      [3, 60000, 900, 1.5, 900, 1.5, 61800]);
    expect(r).toMatchObject({ gstRate: 3, cgst: 900, sgst: 900 });
  });
});

// One bill to a sheet, its columns as the app's own template and report write them, `rows` its data.
function book(rows: unknown[][], format?: { cell: string; z: string }): ArrayBuffer {
  const ws = XLSX.utils.aoa_to_sheet([
    ["KIRAN GOLD HOUSE"],
    ["GSTIN: 08AAGPL3375F1ZO"],
    ["S.No.", "Bill No.", "Invoice Date", "Party Name", "GST Number", "Commodity", "HSN", "Rate%", "Taxable Value", "CGST", "SGST", "Total"],
    ...rows,
  ]);
  if (format) ws[format.cell].z = format.z;
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "KIRAN");
  return XLSX.write(wb, { type: "array", bookType: "xlsx" });
}
const goldRow = (bill: string, date: unknown, party = "ANIL GUPTA") =>
  [1, bill, date, party, "", "Gold Ornaments", "711319", 3, 60000, 900, 900, 61800];

describe("parseInvoiceExcel — a date cell (A-02)", () => {
  it("reads a date cell as its date, not the year 45184", () => {
    // Typed as 15-09-2023 in Excel set to India, the cell holds a date: serial 45184, shown as 45184-01-01.
    const [row] = parseInvoiceExcel(book([goldRow("101", 45184)], { cell: "C4", z: "dd-mm-yyyy" })).firms[0].invoices;
    expect(row.invoiceDate).toBe("2023-09-15");
  });

  it("reads a date written with dots, or with a two-digit year", () => {
    expect(normalizeDate("15.09.2023")).toBe("2023-09-15");
    expect(normalizeDate("5/9/23")).toBe("2023-09-05");
    expect(normalizeDate("05-09-23")).toBe("2023-09-05");
  });

  it("leaves a date that isn't one as written, for the review to mark", () => {
    expect(normalizeDate("31-02-2023")).toBe("31-02-2023");
    expect(normalizeDate("2023")).toBe("2023");
    expect(normalizeDate("not a date")).toBe("not a date");
  });
});

describe("normalizeDate — a month named (review of P2-G3b, I-2)", () => {
  it("reads a month's name day first or month first, with its year", () => {
    expect(normalizeDate("15-Sep-23")).toBe("2023-09-15");
    expect(normalizeDate("6 Feb 2026")).toBe("2026-02-06");
    expect(normalizeDate("Feb 6, 2026")).toBe("2026-02-06");
    // Month first with a two-digit year, one of the ruled shapes (review of P2-G3b's fix round, M-b).
    expect(normalizeDate("Sep 12 25")).toBe("2025-09-12");
    expect(normalizeDate("15 Sept. 2023")).toBe("2023-09-15");
    expect(normalizeDate("6 february 2026")).toBe("2026-02-06");
  });

  it("leaves a date with no year, or any other text with a letter and a number, as written for \"Fix date\"", () => {
    // Read by new Date(), each was a day, of 2001 when it had no year: "01-Apr", an Excel CSV's date typed as 1/4, was
    // booked in FY 2001-02.
    for (const text of ["01-Apr", "Apr-26", "Sep 2023", "Bill 5", "x 1", "6 Fab 2026", "31 Feb 2026"]) {
      expect(normalizeDate(text)).toBe(text);
    }
    const csv = "Bill No.,Invoice Date,Party Name,GST Number,Commodity,Qty,Rate\r\n101,01-Apr,ANIL GUPTA,,Gold,1,5000";
    expect(parseInvoiceExcel(new TextEncoder().encode(csv).buffer).firms[0].invoices[0].invoiceDate).toBe("01-Apr");
  });
});

describe("toImportReadyInvoices — two bills of one number (A-03)", () => {
  it("keeps them apart by date and party: paper series restart each April", () => {
    const invoices = toImportReadyInvoices(parseInvoiceExcel(book([
      goldRow("X3", "28-03-2023", "AUDIT-A Walkin KGH"), goldRow("X3", "05-04-2023", "AUDIT-A Kamla Devi Sharma")])), []);
    expect(invoices.map((i) => [i.invoiceNumber, i.invoice_date, i.customerName])).toEqual([
      ["X3", "2023-03-28", "AUDIT-A Walkin KGH"], ["X3", "2023-04-05", "AUDIT-A Kamla Devi Sharma"]]);
  });
});

describe("toImportReadyInvoices — a line's unit (A-15)", () => {
  it("is its product's, not always grams", () => {
    const [inv] = toImportReadyInvoices(parseInvoiceExcel(book([goldRow("101", "05-04-2026")])),
      [{ name: "Gold Ornaments", hsn: "711319", gstRate: 3, defaultUnit: "ct" }]);
    expect(inv.items[0].unit).toBe("ct");
  });

  it("is left for the server, which takes the product's, when the product isn't in the list", () => {
    const [inv] = toImportReadyInvoices(parseInvoiceExcel(book([goldRow("101", "05-04-2026")])), []);
    expect(inv.items[0].unit).toBe("");
  });
});

describe("parseInvoiceExcel — the template's examples (A-25)", () => {
  it("skips a row marked SAMPLE with its lines, and reads the bills around it", () => {
    const rows = parseInvoiceExcel(book([
      goldRow("11", "05-04-2026"),
      goldRow("SAMPLE-1", "05-04-2026", "SAMPLE Customer A"),
      [2, "", "", "", "", "Silver Ornaments", "711319", 3, 1000, 15, 15, 1030],
      goldRow("12", "05-04-2026"),
    ])).firms[0].invoices;
    // The example's second line is the example's, not bill 11's.
    expect(rows.map((r) => r.billNo)).toEqual(["11", "12"]);
  });

  it("reads a bill numbered SAMPLE to a real party: an example has both marks", () => {
    const rows = parseInvoiceExcel(book([goldRow("SAMPLE-3", "05-04-2026")])).firms[0].invoices;
    expect(rows.map((r) => r.billNo)).toEqual(["SAMPLE-3"]);
  });
});

describe("parseInvoiceExcel — the invoice page's own CSV (review of P2-G3a, R0)", () => {
  // CSV invoices go through this parser and the review, as an .xlsx does: the server's CSV route read 8 of the page's
  // 14 columns and checked no total.
  const header = "Bill No.,Invoice Date,Party Name,GST Number,Commodity,Qty (gm),Rate (₹/gm),HSN Code,GST Rate,"
    + "Taxable Value (₹),CGST (₹),SGST (₹),IGST (₹),Total Invoice Value (₹)";

  it("reads its dates day first, its lines, a quoted line break and a Hindi name", () => {
    const csv = [header,
      "100,06-02-2026,राम ज्वेलर्स,,Gold Ornaments,37.740,16397.00,711319,3%,618822.78,9282.34,9282.34,0.00,637387.46",
      "100,06-02-2026,राम ज्वेलर्स,,Silver Ornaments,100,90,711311,3%,9000,135,135,0,9270",
      "101,07-02-2026,\"Shop 4,\nMarket Road\",,Gold Ornaments,1,5000,,,,,,,"].join("\r\n");
    const rows = parseInvoiceExcel(new TextEncoder().encode(csv).buffer).firms[0].invoices;
    // Read by SheetJS as values, 06-02-2026 was 2 June.
    expect(rows.map((r) => [r.billNo, r.invoiceDate, r.partyName])).toEqual([
      ["100", "2026-02-06", "राम ज्वेलर्स"], ["100", "2026-02-06", "राम ज्वेलर्स"],
      ["101", "2026-02-07", "Shop 4,\nMarket Road"]]);
    expect(rows[0]).toMatchObject({ qty: 37.74, rate: 16397, gstRate: 3, taxableValue: 618822.78,
                                    totalInvoiceValue: 637387.46 });
  });

  it("reads a CSV saved by Excel on Windows (Windows-1252)", () => {
    const text = (s: string) => [...new TextEncoder().encode(s)];
    const bytes = Uint8Array.from([...text(header.replace(/₹/g, "Rs") + "\r\n100,06-02-2026,Caf"), 0xe9,
                                   ...text(",,Gold Ornaments,1,5000,,,,,,,")]);
    expect(parseInvoiceExcel(bytes.buffer).firms[0].invoices[0].partyName).toBe("Café");
  });
});

describe("the parser's rules no test held (review of P2-G3b, M-6)", () => {
  it("keeps one number's bills of one date to two parties apart, and one party's of two dates (A-03)", () => {
    const bills = (rows: unknown[][]) => toImportReadyInvoices(parseInvoiceExcel(book(rows)), [])
      .map((i) => [i.invoiceNumber, i.invoice_date, i.customerName]);
    expect(bills([goldRow("7", "05-04-2026", "ANIL GUPTA"), goldRow("7", "05-04-2026", "KAMLA DEVI")]))
      .toEqual([["7", "2026-04-05", "ANIL GUPTA"], ["7", "2026-04-05", "KAMLA DEVI"]]);
    expect(bills([goldRow("7", "05-04-2026"), goldRow("7", "06-04-2026")]))
      .toEqual([["7", "2026-04-05", "ANIL GUPTA"], ["7", "2026-04-06", "ANIL GUPTA"]]);
  });

  it("reads an .xls as a workbook: read as text, every .xls gave \"No Invoices Found\"", () => {
    const wb = XLSX.read(book([goldRow("101", "05-04-2026")]), { type: "array" });
    const xls: ArrayBuffer = XLSX.write(wb, { type: "array", bookType: "biff8" });
    expect(parseInvoiceExcel(xls).firms[0].invoices.map((r) => r.billNo)).toEqual(["101"]);
  });

  it("reads a sheet's date and time as its day, and leaves an impossible day as written", () => {
    expect(normalizeDate("2026-02-06 00:00:00")).toBe("2026-02-06");
    expect(normalizeDate("2026-02-06T10:30:00")).toBe("2026-02-06");
    expect(normalizeDate("2023-2-31")).toBe("2023-2-31");
  });

  it("reads a date cell's serial only in the years a bill could carry, 1954 to 2119", () => {
    expect(normalizeDate("20000")).toBe("1954-10-03");
    expect(normalizeDate("79999")).toBe("2119-01-10");
    expect(normalizeDate("19999")).toBe("19999");
    expect(normalizeDate("80000")).toBe("80000");
  });

  it("takes a product's unit by the API's own name for it too", () => {
    const [inv] = toImportReadyInvoices(parseInvoiceExcel(book([goldRow("101", "05-04-2026")])),
      [{ name: "Gold Ornaments", hsn_code: "711319", gst_tax_rate: 0.03, default_unit: "ct" }]);
    expect(inv.items[0].unit).toBe("ct");
  });
});

describe("toImportReadyInvoices — one bill's lines (review of P2-G3b, S-2)", () => {
  it("keeps a register's lines one bill when the party is typed in another case or spacing", () => {
    // Keyed on the party as typed, bill 101 was two bills, and the server left the second out as the file's twice.
    const invoices = toImportReadyInvoices(parseInvoiceExcel(book([
      goldRow("101", "05-04-2026", "Anil Gupta"), goldRow("101", "05-04-2026", "ANIL  GUPTA")])), []);
    expect(invoices.map((i) => [i.invoiceNumber, i.customerName, i.items.length])).toEqual([["101", "Anil Gupta", 2]]);
  });
});

describe("parseInvoiceExcel — a heading row in capitals (review of P2-G3b, S-3)", () => {
  it("reads it as the headings, not as the firm's name", () => {
    // The firm-name rule ran first, and "BILL NO." became the firm: "No Invoices Found".
    const csv = "BILL NO.,INVOICE DATE,PARTY NAME,GST NUMBER,COMMODITY,QTY,RATE\r\n101,06-02-2026,ANIL GUPTA,,GOLD,1,5000";
    const [sheet] = parseInvoiceExcel(new TextEncoder().encode(csv).buffer).firms;
    expect(sheet.invoices.map((r) => [r.billNo, r.invoiceDate, r.partyName])).toEqual([["101", "2026-02-06", "ANIL GUPTA"]]);
  });
});

describe("parseInvoiceExcel — Excel's \"Unicode Text\" (review of P2-G3b, S-4)", () => {
  it("reads a UTF-16 file, tab-separated, by its byte-order mark", () => {
    const text = "Bill No.\tInvoice Date\tParty Name\tGST Number\tCommodity\tQty\tRate\r\n"
      + "101\t06-02-2026\tराम ज्वेलर्स\t\tGold\t1\t5000\r\n";
    const bytes = Uint8Array.from([0xff, 0xfe, ...[...text].flatMap((ch) => [ch.charCodeAt(0) & 255, ch.charCodeAt(0) >> 8])]);
    const rows = parseInvoiceExcel(bytes.buffer).firms[0].invoices;
    expect(rows.map((r) => [r.billNo, r.invoiceDate, r.partyName, r.qty, r.rate])).toEqual([["101", "2026-02-06", "राम ज्वेलर्स", 1, 5000]]);
  });
});

describe("normalizeDate — a day-first date with a time (review of P2-G3b, S-5)", () => {
  it("reads the day of \"15/09/2023 10:30\", as it reads a sheet's \"2026-02-06 00:00:00\"", () => {
    expect(normalizeDate("15/09/2023 10:30")).toBe("2023-09-15");
    expect(normalizeDate("15-09-2023 10:30:15")).toBe("2023-09-15");
    expect(normalizeDate("5.9.23 2:05 PM")).toBe("2023-09-05");
    expect(normalizeDate("15/09/2023 by noon")).toBe("15/09/2023 by noon");
  });
});

describe("parseInvoiceExcel — the template's Qty and Rate headings, old and new (A-15's Excel half)", () => {
  // The template's headings no longer say grams for every line; shops still hold templates that do.
  it("reads a line's quantity and rate under either", () => {
    for (const [qty, rate] of [["Qty (gm)", "Rate (₹/gm)"], ["Qty", "Rate (₹ per unit)"]]) {
      const csv = `Bill No.,Invoice Date,Party Name,GST Number,Commodity,${qty},${rate}\r\n101,06-02-2026,ANIL GUPTA,,Diamond,1.15,52000`;
      const [row] = parseInvoiceExcel(new TextEncoder().encode(csv).buffer).firms[0].invoices;
      expect([row.qty, row.rate]).toEqual([1.15, 52000]);
    }
  });

  it("reads the template's own sheet, as filled in", () => {
    const rows = parseInvoiceExcel(filledTemplate()).firms[0].invoices;
    expect(rows.map((r) => [r.billNo, r.partyName, r.qty > 0, r.rate > 0])).toEqual([["1", "ANIL GUPTA", true, true]]);
  });
});

describe("a workbook on Excel's 1904 date system (full review of PR 2, R3-M2)", () => {
  // Excel for Mac's old default: a cell Excel shows as 15-09-2023 holds 43722, read by the 1900 system as 2019-09-14,
  // and the bill was booked four years and a day early.
  const book = (date1904: boolean) => {
    const ws = XLSX.utils.aoa_to_sheet([
      ["Bill No.", "Invoice Date", "Party Name", "GST Number", "Commodity", "Qty", "Rate"],
      ["1", { t: "n", v: date1904 ? 43722 : 45184, z: "dd-mm-yyyy" }, "ANIL GUPTA", "", "Gold Ornaments", 1, 6000],
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "AARAV JEWELLERS");
    if (date1904) wb.Workbook = { WBProps: { date1904: true } } as XLSX.WorkBook["Workbook"];
    return XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  };

  it("reads a date cell as Excel shows it", () => {
    expect(parseInvoiceExcel(book(true)).firms[0].invoices[0].invoiceDate).toBe("2023-09-15");
  });

  it("and a 1900-system workbook's as before", () => {
    expect(parseInvoiceExcel(book(false)).firms[0].invoices[0].invoiceDate).toBe("2023-09-15");
  });
});

describe("a report sheet's two sections (full review of PR 2, R3-M8)", () => {
  it("keeps a sale and a purchase of one number, day and party apart, each of its own type", () => {
    // generateReportExcel writes both sections on one sheet: sale 1 to ANIL GUPTA and purchase 1 from him, one day.
    const line = (supplyType: string, rate: number) => ({ supplyType, sNo: 1, billNo: "1", invoiceDate: "2026-05-10",
      partyName: "ANIL GUPTA", gstNumber: "", commodity: "Gold", hsnCode: "711319", gstRate: 3, qty: 1, rate,
      taxableValue: 0, cgst: 0, sgst: 0, igst: 0, totalInvoiceValue: 0, payment: "" });
    const bills = toImportReadyInvoices({ summary: [], firms: [{ firmName: "AARAV JEWELLERS", gstin: "08AARAV1234A1ZM",
      supplyType: "Outward Supply", month: "", invoices: [line("Outward Supply", 6000), line("Inward Supply", 5000)] }] });
    expect(bills.map((b) => [b.type, b.items.length, b.subtotal])).toEqual([["OUTWARD", 1, 6000], ["INWARD", 1, 5000]]);
  });
});

describe("the firm a sheet is for (matchFirm)", () => {
  const firms = [{ id: 1, name: "AARAV JEWELLERS", gst_number: "08AARAV1234A1ZM" },
                 { id: 2, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }];

  it("a sheet that names a GSTIN no firm has is no firm's, whatever its name (full review of PR 2, R3-M4)", () => {
    // A Maharashtra registration under the trade name went under the Rajasthan firm by its name, ticked, its heads
    // worked out against Maharashtra.
    expect(matchFirm(firms, "AARAV JEWELLERS", "27ABCDE1234F1Z0")).toBeNull();
  });

  it("finds a firm by its GSTIN in any case, as the server does", () => {
    expect(matchFirm(firms, "SHEET1", "08aagpl3375f1zo")?.id).toBe(2);
  });

  it("finds a sheet that names no GSTIN by the first firm whose name holds its name", () => {
    expect(matchFirm(firms, "kiran", "")?.id).toBe(2);
    expect(matchFirm(firms, "AARAV", "(blank)")?.id).toBe(1);
  });

  describe("a sheet that names no GSTIN, as the server's _row_firm reads it (full review of PR 2, R1-I2)", () => {
    // The first firm whose name held the sheet's: the review showed a firm the server then refused or never picked.
    const three = [{ id: 1, name: "AARAV JEWELLERS", gst_number: "08AARAV1234A1ZM" },
                   { id: 2, name: "AARAV JEWELLERS MUMBAI", gst_number: "27ABCDE1234F1Z0" },
                   { id: 3, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }];

    it("is no firm's when two firms' names hold its name", () => {
      expect(matchFirm(three, "AARAV", "")).toBeNull();
      expect(matchFirm(three, "jewellers", "")).toBeNull();
    });

    it("is the one firm whose name holds it: a tab that shortens a firm's name", () => {
      expect(matchFirm(three, "gold house", "")?.id).toBe(3);
    });

    it("is no firm's when its name holds a firm's and more: a branch's sheet isn't the firm's (re-check RC1-2)", () => {
      // AARAV JEWELLERS MUMBAI (27), not in the book, its sheet with no GSTIN row: filed under AARAV JEWELLERS (08), its
      // sale went into the Jaipur firm's GSTR-1 with IGST. The review now says "No Business", and the person picks.
      const firms = [{ id: 1, name: "AARAV JEWELLERS", gst_number: "08AARAV1234A1ZM" }];
      expect(matchFirm(firms, "AARAV JEWELLERS MUMBAI", "")).toBeNull();
      expect(matchFirm(three, "KIRAN GOLD HOUSE SALES", "")).toBeNull();
    });

    it("takes the exact name, case aside, before any other", () => {
      expect(matchFirm(three, "aarav jewellers", "")?.id).toBe(1);
      expect(matchFirm(three, " Aarav Jewellers Mumbai ", "(blank)")?.id).toBe(2);
    });
  });

  it("takes the firm picked over all of it", () => {
    expect(matchFirm(firms, "AARAV JEWELLERS", "08AARAV1234A1ZM", "2")?.id).toBe(2);
  });
});
