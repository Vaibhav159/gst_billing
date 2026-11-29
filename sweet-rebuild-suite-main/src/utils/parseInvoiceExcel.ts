import * as XLSX from "xlsx-js-style";
import { partyKey } from "./billedTo";
import { fileText } from "./csv";
import { clashWords, firmOfGstin, gstinKey, hasGstin, neitherOf, sharedGstinWords } from "./gstin";
import { lineItemPercent } from "./gstRate";
import { todayLocal } from "./localDate";
import { halveTax, round2 } from "./money";
import { stateCode } from "./taxRules";

/**
 * Parsed invoice row from the user's Excel format.
 * Matches the format:
 *   S.No. | Bill No. | Invoice Date | Party Name | GST Number |
 *   Commodity | HSN Code | GST Rate | Qty | Rate |
 *   Taxable Value | CGST | SGST | IGST | Total Invoice Value
 */
export interface ParsedInvoiceRow {
  sNo: number;
  billNo: string;
  invoiceDate: string; // DD-MM-YYYY format from Excel
  partyName: string;
  gstNumber: string;
  commodity: string;
  hsnCode: string;
  gstRate: number | null; // percentage, e.g. 3; null when the sheet gives none
  qty: number;
  rate: number;
  taxableValue: number;
  cgst: number;
  sgst: number;
  igst: number;
  payment?: string;
  totalInvoiceValue: number;
  /**
   * The section this row was found under. A sheet can hold both an Outward and
   * an Inward section (generateReportExcel writes them onto one sheet), so a
   * single sheet-level supplyType cannot describe every row — reading it that
   * way re-imported purchases as sales.
   */
  supplyType: string;
}

export interface ParsedFirmSheet {
  firmName: string;
  gstin: string;
  supplyType: string; // "Outward Supply" / "Inward Supply"
  month: string; // e.g. "Feb 2026"
  invoices: ParsedInvoiceRow[];
}

export interface ParsedExcelResult {
  firms: ParsedFirmSheet[];
  summary: {
    firmName: string;
    invoiceCount: number;
    totalTaxable: number;
    totalCGST: number;
    totalSGST: number;
    grandTotal: number;
  }[];
}

/**
 * Try to extract a numeric value from a cell that might contain a formula string or a number.
 */
function numVal(cell: any): number {
  if (cell === null || cell === undefined || cell === "" || cell === "-") return 0;
  if (typeof cell === "number") return cell;
  const s = String(cell).replace(/[₹,%\s]/g, "").replace(/,/g, "");
  if (s === "-" || s === "") return 0;
  const n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}

function strVal(cell: any): string {
  if (cell === null || cell === undefined) return "";
  return String(cell).trim();
}

/**
 * A GST-rate cell as a percent, or null when the sheet gives none.
 *
 * The column holds percents. Text such as "0.8%" (the app's own report writes
 * rates that way) is the percent written, and so is a bare number: a slab reads
 * either way (0.03 and 3 are both 3%), an off-slab one as a percent. A cell
 * formatted as a percentage shows "3%" but holds 0.03, so its value is the
 * fraction. Read as a fraction whenever it was 1 or less, a blended 0.8% came
 * back as 80% (review of H10). `shown` is the cell's formatted text.
 */
export function gstPercentOf(value: unknown, shown = ""): number | null {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  if (typeof value === "number") {
    return lineItemPercent({ gstRate: shown.includes("%") ? value * 100 : value });
  }
  const n = parseFloat(String(value).replace(/[%\s]/g, ""));
  return Number.isFinite(n) ? lineItemPercent({ gstRate: n }) : null;
}

/** Section rows the report writes verbatim; recap rows carry a suffix and must not match. */
const SECTION_MARKERS = new Set(["outward supply", "inward supply", "outward", "inward"]);

/**
 * A date as the API takes it (YYYY-MM-DD), or the text as written when it isn't one, for the review to mark (A-02).
 * `date1904`: the workbook counts its date cells from 1904, as Excel for Mac's did: read from 1900, 15-09-2023 was
 * 2019-09-14 (full review of PR 2, R3-M2).
 */
export function normalizeDate(dateStr: string, date1904 = false): string {
  const s = strVal(dateStr);
  if (!s) return "";
  // An Excel date cell, as its serial number (45184 is 15 Sep 2023): read as text it was sent as the year 45184, and
  // the import was a 500 (A-02). A number outside the years a bill could carry stays as written.
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const serial = parseFloat(s);
    if (serial < 20000 || serial >= 80000) return s;
    const d = XLSX.SSF.parse_date_code(serial, { date1904 });
    return calendarDate(d.y, d.m, d.d) ?? s;
  }
  // YYYY-MM-DD already, or a sheet's date and time.
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/);
  if (m) return calendarDate(+m[1], +m[2], +m[3]) ?? s;
  // DD-MM-YYYY, DD/MM/YYYY or DD.MM.YYYY, the year in four digits or two, with a time after it or none: "15/09/2023
  // 10:30" was "Fix date" (review of P2-G3b, S-5).
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?:[ T]\d{1,2}:\d{2}(?::\d{2})?(?: ?[ap]m)?)?$/i);
  if (m) return calendarDate(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]) ?? s;
  // A month named, with its year: "15-Sep-23" and "6 Feb 2026" day first, "Feb 6, 2026" month first. Read by
  // new Date(), any text with a letter and a number was a day, of 2001 with no year: "01-Apr", Excel's CSV of a date
  // typed 1/4, went in ticked and was booked in FY 2001-02 (review of P2-G3b, I-2).
  m = s.match(/^(\d{1,2})[-/. ]([a-z]{3,9})\.?[-/. ,]+(\d{4}|\d{2})$/i);
  if (m) return calendarDate(m[3].length === 2 ? 2000 + +m[3] : +m[3], monthNamed(m[2]), +m[1]) ?? s;
  m = s.match(/^([a-z]{3,9})\.?[ -](\d{1,2}),?[ -](\d{4}|\d{2})$/i);
  if (m) return calendarDate(m[3].length === 2 ? 2000 + +m[3] : +m[3], monthNamed(m[1]), +m[2]) ?? s;
  return s;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october",
  "november", "december"];

/** 1-12 for a month's name or a start of it three letters or longer ("Sep", "Sept"), else 0, no month. */
function monthNamed(word: string): number {
  return MONTHS.findIndex((month) => month.startsWith(word.toLowerCase())) + 1;
}

/** YYYY-MM-DD when y-m-d is a day of the calendar, else null: "31-02-2023" was sent as 2023-02-31. */
function calendarDate(y: number, m: number, d: number): string | null {
  const day = new Date(Date.UTC(y, m - 1, d));
  if (day.getUTCFullYear() !== y || day.getUTCMonth() !== m - 1 || day.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Whether `s` is a day of the calendar, as YYYY-MM-DD: what `normalizeDate` couldn't read is left as written. */
export function isCalendarDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return !!m && calendarDate(+m[1], +m[2], +m[3]) === s;
}

/** The first day a GST bill can carry: GST began on 1 July 2017. */
export const GST_START = "2017-07-01";

/**
 * Whether a bill's date is one the import takes: a day of the calendar from GST's start to today, where the user is.
 * Any calendar day was Ready: "06-02-2062", a typo for 2026, was booked in 2062, out of February's returns (full review
 * of PR 2, R3-S1).
 */
export function isImportDate(s: string): boolean {
  return isCalendarDate(s) && s >= GST_START && s <= todayLocal();
}

/**
 * Detect if a row is a header row (contains column names like "S.No.", "Bill No.", etc.)
 */
function isHeaderRow(row: any[]): boolean {
  const joined = row.map(c => strVal(c).toLowerCase()).join("|");
  // Match both "S.No. | Bill No." format and "Bill No. | Invoice Date" format (no S.No.)
  return (joined.includes("s.no") && (joined.includes("bill no") || joined.includes("invoice"))) ||
    (joined.includes("bill no") && joined.includes("invoice date") && joined.includes("party name"));
}

/**
 * Detect if a row is a total/summary row
 */
function isTotalRow(row: any[]): boolean {
  const first = strVal(row[0]).toLowerCase();
  return first === "total" || first === "grand total" || first.startsWith("total");
}

/**
 * Detect if a row is a firm header row (business name, GSTIN, supply type, month)
 */

/**
 * Detect column mapping from header row. Returns a map of logical field -> column index.
 */
function detectColumnMap(row: any[]): Record<string, number> {
  const map: Record<string, number> = {};
  row.forEach((cell, idx) => {
    const val = strVal(cell).toLowerCase();
    if (val.includes("s.no") || val === "s.no." || val === "sno") map.sNo = idx;
    if (val.includes("bill no") || val === "invoice no" || val === "invoice number" || val === "inv no") map.billNo = idx;
    if (val.includes("invoice date") || val === "date" || val === "inv date") map.invoiceDate = idx;
    if (val.includes("party name") || val === "customer" || val === "customer name") map.partyName = idx;
    if (val.includes("gst number") || val.includes("gstin") || val === "gst no") map.gstNumber = idx;
    if (val.includes("commodity") || val.includes("product") || val.includes("item") || val.includes("description")) map.commodity = idx;
    if (val.includes("hsn")) map.hsnCode = idx;
    // A rate in percent ("Rate%", "Rate (%)") is the GST rate, never the price
    // per unit: taken as the price, a register's Rate% 3 became rate 3 (H9).
    // But only a GST or bare rate: "Making Rate %" set a 12% GST, and "CGST %"
    // is a half rate (review of H9). "GST %" is one.
    const percent = val.includes("%");
    const halfRate = val.includes("cgst") || val.includes("sgst") || val.includes("utgst");
    const gstRate = val.includes("gst rate") || val.includes("tax rate")
      || (percent && (val.includes("gst") || val.includes("tax") || /^rate\s*\(?\s*%\s*\)?$/.test(val)));
    if (gstRate && !halfRate) map.gstRate = idx;
    if (val.includes("qty") || val.includes("quantity") || val.includes("weight")) map.qty = idx;
    if (!percent && ((val.includes("rate") && !val.includes("gst") && !val.includes("tax")) || val.includes("price"))) map.rate = idx;
    if (val.includes("taxable")) map.taxableValue = idx;
    // The amount columns, not a rate beside them ("CGST %", "CGST Rate").
    const amount = !percent && !val.includes("rate");
    if (amount && val.includes("cgst")) map.cgst = idx;
    if (amount && val.includes("sgst")) map.sgst = idx;
    if (amount && val.includes("igst")) map.igst = idx;
    if (val.includes("total") && !val.includes("cgst") && !val.includes("sgst") && !val.includes("igst")) map.total = idx;
    if (val.includes("payment")) map.payment = idx;
  });
  return map;
}

/**
 * Parse a single sheet into firm data.
 */
function parseSheet(ws: XLSX.WorkSheet, sheetName: string, date1904 = false): ParsedFirmSheet {
  const range = XLSX.utils.decode_range(ws["!ref"] || "A1");
  const rows: any[][] = [];
  // Each cell's formatted text, beside its value: a GST rate formatted as a
  // percentage is told apart by it (gstPercentOf).
  const shown: string[][] = [];

  for (let r = range.s.r; r <= range.e.r; r++) {
    const row: any[] = [];
    const text: string[] = [];
    for (let c = range.s.c; c <= Math.min(range.e.c, 20); c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      row.push(cell ? cell.v : null);
      text.push(cell?.w ?? "");
    }
    rows.push(row);
    shown.push(text);
  }

  let firmName = sheetName;
  let gstin = "";
  let supplyType = "";  // first section seen; defaulted at return
  let month = "";
  const invoices: ParsedInvoiceRow[] = [];
  let headerFound = false;
  let colMap: Record<string, number> = {};
  let currentSupplyType = "Outward Supply";  // until a section header says otherwise
  let seenHeader = false;  // the firm-name rule may only fire above the first table
  // Multi-line invoices blank Bill No./Date/Party/GSTIN on their 2nd..nth rows,
  // so those rows have to inherit the identity of the row above them.
  let lastBillNo = "";
  let lastPartyName = "";
  let lastInvoiceDate = "";
  let lastGstNumber = "";

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const first = strVal(row[0]);

    // Section headers are read wherever they appear. These used to sit inside
    // the `!headerFound` block, so once the first column-header row was seen
    // every later section kept the first section's type — and since the report
    // generator writes Outward and Inward onto the same sheet, every purchase
    // came back as a sale, doubling outward turnover on re-import.
    // Exact markers only. A substring test also matched the report's own
    // recap rows ("Outward Supply (3 invoices)"), re-armed the pre-header
    // rules, and let "GRAND TOTAL" become the firm name.
    const marker = first.trim().toLowerCase();
    if (SECTION_MARKERS.has(marker)) {
      currentSupplyType = marker.startsWith("inward") ? "Inward Supply" : "Outward Supply";
      if (!supplyType) supplyType = currentSupplyType;
      // A new section restarts the table: re-detect its columns, and do not
      // let its first row inherit the previous section's invoice identity.
      headerFound = false;
      colMap = {};
      lastBillNo = "";
      lastPartyName = "";
      lastInvoiceDate = "";
      lastGstNumber = "";
      continue;
    }

    // Column header row. Before the firm's name: a CSV's heading row in capitals, "BILL NO.,INVOICE DATE,...", was
    // taken for the firm's name, and the file gave "No Invoices Found" (review of P2-G3b, S-3).
    if (isHeaderRow(row)) {
      headerFound = true;
      seenHeader = true;
      colMap = detectColumnMap(row);
      continue;
    }

    // Parse header metadata rows
    if (!headerFound) {
      if (first.toLowerCase().startsWith("gstin:")) {
        gstin = first.replace(/^gstin:\s*/i, "").trim();
        continue;
      }
      if (first.toLowerCase().startsWith("month:")) {
        month = first.replace(/^month:\s*/i, "").trim();
        continue;
      }
      // Business name (first non-empty row that's not a header). Only above
      // the first table: after a section reset this rule would otherwise
      // swallow summary rows like GRAND TOTAL.
      if (!seenHeader && first && first === first.toUpperCase() && first.length > 3 && !first.match(/^s\.?no/i)) {
        firmName = first;
        continue;
      }
    }

    // Skip total rows
    if (isTotalRow(row)) continue;

    // Skip empty rows. This used to test only columns 0-3 (S.No, Bill No.,
    // Date, Party) — which are precisely the columns the generator blanks on
    // rows 2..n of a multi-line invoice, so every continuation row was
    // discarded here and a 3-line invoice re-imported as a 1-line one. Judge
    // emptiness on the whole row instead.
    if (row.every((cell) => strVal(cell) === "")) continue;

    // Data row - must have at least a bill number or party name
    if (headerFound) {
      // Use detected column map, with fallbacks to positional
      const hasSNo = colMap.sNo !== undefined;

      // CORE columns (Bill, Date, Party, GST, Commodity, Qty, Rate) keep a
      // positional fallback for files without recognizable headers — those
      // 7 are required so we have to find them somewhere. OPTIONAL columns
      // (HSN, GST Rate, Taxable, CGST/SGST/IGST, Total) read ONLY when
      // colMap explicitly maps them; otherwise they default to "" / 0 and
      // the backend resolves from Product master. This prevents misreading
      // the Rate column as GST Rate when the file has fewer columns than
      // the legacy template.
      const sNo = colMap.sNo !== undefined ? numVal(row[colMap.sNo]) : 0;
      // Rows 2..n of a multi-line invoice carry only the line's own columns —
      // the generator blanks Bill No./Date/Party/GSTIN on them. Reading those
      // blanks literally made the row fail the "must have a bill#" guard below,
      // so a 3-line invoice came back as a 1-line invoice whose taxable value
      // was the whole bill.
      const rawBillNo = strVal(row[colMap.billNo ?? (hasSNo ? 1 : 0)]);
      const rawDate = strVal(row[colMap.invoiceDate ?? (hasSNo ? 2 : 1)]);
      const rawParty = strVal(row[colMap.partyName ?? (hasSNo ? 3 : 2)]);
      const rawGstin = strVal(row[colMap.gstNumber ?? (hasSNo ? 4 : 3)]);
      const commodity = strVal(row[colMap.commodity ?? (hasSNo ? 5 : 4)]);
      // A continuation row is one with NO identity of its own and a line's
      // worth of content. Identity is inherited all-or-nothing: filling in
      // fields one by one gave a new bill with a legitimately blank GSTIN
      // (unregistered buyer) the previous party's GSTIN, and the backend
      // then booked it under that party. Requiring a commodity keeps an
      // unlabeled subtotal line from becoming a phantom item.
      const continuation = !rawBillNo && !rawParty && !!commodity;
      const billNo = continuation ? lastBillNo : rawBillNo;
      const invoiceDate = continuation ? lastInvoiceDate : rawDate;
      const partyName = continuation ? lastPartyName : rawParty;
      const gstNumber = continuation ? lastGstNumber : rawGstin;
      // Read only from a column the header names. The old positional fallback
      // took a register's Taxable Value column as the quantity: 60,000 x 900
      // instead of 60,000 of taxable (H9). Without them the taxable value or
      // the total carries the line, and the server stores 1 x taxable.
      const qty = colMap.qty !== undefined ? numVal(row[colMap.qty]) : 0;
      const rate = colMap.rate !== undefined ? numVal(row[colMap.rate]) : 0;

      // OPTIONAL columns — only read if the header explicitly maps them.
      // If they're missing, leave blank (parser/backend resolves from Product master).
      const hsnCode = colMap.hsnCode !== undefined ? strVal(row[colMap.hsnCode]) : "";
      // A cell formatted "3%" holds 0.03: taken as a percent, 0.03 taxed
      // 60,000 at 0.03% (H10). gstPercentOf reads the column as percents.
      // null when the sheet gives none, so a 0 stays 0% (review of M19).
      const gstRate = colMap.gstRate !== undefined
        ? gstPercentOf(row[colMap.gstRate], shown[i][colMap.gstRate])
        : null;
      const taxableValue = colMap.taxableValue !== undefined ? numVal(row[colMap.taxableValue]) : 0;
      const cgst = colMap.cgst !== undefined ? numVal(row[colMap.cgst]) : 0;
      const sgst = colMap.sgst !== undefined ? numVal(row[colMap.sgst]) : 0;
      const igst = colMap.igst !== undefined ? numVal(row[colMap.igst]) : 0;
      const totalInvoiceValue = colMap.total !== undefined ? numVal(row[colMap.total]) : 0;
      const payment = colMap.payment !== undefined ? strVal(row[colMap.payment]).trim().toLowerCase() : "";

      // Skip blank lines — must have a bill# AND party name AND at least
      // one signal of monetary content (qty+rate, total, or taxableValue —
      // some manual exports only fill the taxable column).
      if (!billNo || !partyName) continue;
      if ((qty === 0 || rate === 0) && totalInvoiceValue === 0 && taxableValue === 0) continue;

      // Only a row with real monetary content becomes the identity later rows
      // inherit, so a stray blank line cannot absorb the next invoice.
      lastBillNo = billNo;
      lastInvoiceDate = invoiceDate;
      lastPartyName = partyName;
      lastGstNumber = gstNumber;

      // The template's examples, marked so in the bill and the party, are skipped with their lines: uploaded
      // unchanged they were six real bills (A-25).
      if (/^sample-\d+$/i.test(billNo) && /^sample\b/i.test(partyName)) continue;

      invoices.push({
        supplyType: currentSupplyType,
        sNo: sNo || invoices.length + 1,
        billNo,
        invoiceDate: invoiceDate ? normalizeDate(invoiceDate, date1904) : "",
        partyName,
        gstNumber: gstNumber === "-" ? "" : gstNumber,
        commodity,
        hsnCode,
        gstRate,
        qty,
        rate,
        taxableValue,
        cgst,
        sgst,
        igst,
        totalInvoiceValue,
        payment,
      });
    }
  }

  return { firmName, gstin, supplyType: supplyType || "Outward Supply", month, invoices };
}

/**
 * An .xlsx or .xls as its sheets, a CSV as one sheet (the invoice page's CSV comes here too, review of P2-G3a): its
 * cells as typed, since SheetJS read "06-02-2026" in a CSV as 2 June; its text UTF-8, else Windows-1252, as Excel on
 * Windows saves a CSV.
 */
function readWorkbook(data: ArrayBuffer): XLSX.WorkBook {
  const head = new Uint8Array(data.slice(0, 2));
  if ((head[0] === 0x50 && head[1] === 0x4b) || (head[0] === 0xd0 && head[1] === 0xcf)) {
    return XLSX.read(data, { type: "array" });
  }
  return XLSX.read(fileText(data), { type: "string", raw: true });
}

/**
 * Parse an Excel file (ArrayBuffer) matching the user's invoice format.
 * Supports both multi-firm workbooks (one sheet per firm + summary sheet) and
 * single-firm workbooks (one sheet with all invoices).
 */
export function parseInvoiceExcel(data: ArrayBuffer): ParsedExcelResult {
  const wb = readWorkbook(data);
  const firms: ParsedFirmSheet[] = [];
  const summary: ParsedExcelResult["summary"] = [];

  for (const sheetName of wb.SheetNames) {
    // Skip Summary sheet
    if (sheetName.toLowerCase() === "summary") {
      // Parse summary for validation
      const ws = wb.Sheets[sheetName];
      const range = XLSX.utils.decode_range(ws["!ref"] || "A1");
      for (let r = range.s.r + 2; r <= range.e.r; r++) {
        const nameCell = ws[XLSX.utils.encode_cell({ r, c: 0 })];
        const name = nameCell ? strVal(nameCell.v) : "";
        if (!name || name.toLowerCase() === "grand total") continue;
        summary.push({
          firmName: name,
          invoiceCount: numVal(ws[XLSX.utils.encode_cell({ r, c: 1 })]?.v),
          totalTaxable: numVal(ws[XLSX.utils.encode_cell({ r, c: 2 })]?.v),
          totalCGST: numVal(ws[XLSX.utils.encode_cell({ r, c: 3 })]?.v),
          totalSGST: numVal(ws[XLSX.utils.encode_cell({ r, c: 4 })]?.v),
          grandTotal: numVal(ws[XLSX.utils.encode_cell({ r, c: 5 })]?.v),
        });
      }
      continue;
    }

    // The CA Excel's Credit Notes sheet is no bills: read as one, every note came back a sale (C-30).
    if (sheetName.toLowerCase() === "credit notes") continue;

    const ws = wb.Sheets[sheetName];
    if (!ws["!ref"]) continue;
    const parsed = parseSheet(ws, sheetName, !!wb.Workbook?.WBProps?.date1904);
    if (parsed.invoices.length > 0) {
      firms.push(parsed);
    }
  }

  return { firms, summary };
}

/**
 * Convert parsed Excel data into API-ready invoice objects for bulk import.
 * Each firm's invoices are grouped by bill number to handle multi-item invoices.
 */
export interface ImportReadyInvoice {
  invoiceNumber: string;
  invoice_date: string;
  customerName: string;
  customerGST: string;
  paymentMode?: string; // "bank" | "cash" | "credit" | "mixed" | "" — from the optional Payment column
  type: "OUTWARD" | "INWARD";
  firmName: string;
  firmGSTIN: string;
  items: {
    productName: string;
    hsn: string;
    /** Percent; null when neither the sheet nor the product master gives one. */
    gstRate: number | null;
    qty: number;
    rate: number;
    unit: string;
    /** The taxable value the file gave or the parser worked out (H9). */
    taxable?: number;
    amount: number;
    cgst: number;
    sgst: number;
    igst: number;
  }[];
  subtotal: number;
  totalCGST: number;
  totalSGST: number;
  totalIGST: number;
  total: number;
  /** Whether `total` is the sheet's own, not the lines' sum worked out here: the server rounds a sale with none (B-42). */
  totalFromSheet: boolean;
  /**
   * Whether the sheet gave the bill's heads. Worked out here, they are by the row's GSTIN alone, and the review files
   * them again by the GSTIN the bill will carry, its party's on file or one typed in (full review of PR 2, R3-I1).
   */
  headsFromSheet?: boolean;
}

/**
 * The firm on file a sheet or a bill is for, as the import's review matches it: the firm picked, else the one of its
 * GSTIN, else, for a sheet that names none, the firm of its name (its tab, or its title row). The review and the import
 * page both match through this: a sheet named by its tab, under "Auto-detect", kept no firm GSTIN, and a sale to another
 * State was worked out as CGST + SGST (review of P2-G3b's fix round, I-a). A sheet that names a GSTIN no firm has is no
 * firm's: matched by its name, a Maharashtra registration's sales went under the Rajasthan firm of that trade name,
 * their heads worked out against Maharashtra (full review of PR 2, R3-M4). The server books such a row by its exact
 * name, for a restore of a firm whose GSTIN was corrected since; the review leaves it to fix.
 *
 * A name, as the server's _row_firm reads it: the exact name, case aside; else a name inside a firm's (a tab that
 * shortens it), only when it is one firm's. The first firm whose name held the sheet's was a firm the server then
 * refused or never picked (full review of PR 2, R1-I2). A name holding a firm's and more is no firm's: a branch's sheet,
 * AARAV JEWELLERS MUMBAI, not in the book and with no GSTIN row, was filed under AARAV JEWELLERS (re-check RC1-2).
 *
 * A GSTIN two firms share is the one the sheet names exactly, else none, as the server refuses such a row (the audit
 * rerun's O-1): the first firm of it was ticked, where the server took the newest.
 */
export function matchFirm<F extends { id: string | number; name: string; gst_number?: string | null }>(
  firms: F[], name: string, gstin: string, picked?: string,
): F | null {
  if (picked && picked !== "all") return firms.find(f => String(f.id) === picked) ?? null;
  // By the GSTIN in capitals with the spaces out; of two firms of it, the one the sheet names, else none (O-1).
  if (hasGstin(gstinKey(gstin))) return firmOfGstin(firms, gstin, name).firm;
  const key = (name || "").trim().toLowerCase();
  if (!key) return null;
  const exact = firms.find(f => (f.name || "").toLowerCase() === key);
  if (exact) return exact;
  const near = firms.filter(f => (f.name || "").toLowerCase().includes(key));
  return near.length === 1 ? near[0] : null;
}

/**
 * Why matchFirm found no firm for a sheet whose GSTIN two or more firms share, naming none of them (the audit rerun's
 * O-1), as the review says it; "" otherwise.
 */
export function sharedFirmProblem(firms: Array<{ name?: string | null; gst_number?: string | null }>, name: string,
                                  gstin: string): string {
  const { sharing, clash } = firmOfGstin(firms, gstin, name);
  const words = clash ? clashWords(gstin, clash) : sharedGstinWords(gstin, sharing);
  return clash || sharing.length ? `${words[0].toUpperCase()}${words.slice(1)}${clash ? "" : `, and this sheet names `
    + neitherOf(sharing)}: pick its firm before you upload it.` : "";
}

/** Optional Product master used to resolve HSN + GST rate from Commodity name. */
export interface ProductLookup {
  /** Product name (case is preserved; lookup is case-insensitive) */
  name: string;
  hsn?: string;
  hsn_code?: string;
  /** GST rate as decimal (0.03) or percentage (3) — both accepted */
  gstRate?: number;
  gst_tax_rate?: number | string;
  /** The unit its lines start in (ct, pcs...). */
  defaultUnit?: string;
  default_unit?: string;
}

function buildProductMap(products?: ProductLookup[]) {
  // Two-tier lookup: exact-case first, then case-insensitive fallback.
  // Surfaces conflicts (e.g. master has BOTH "GOLD COIN" and "gold coin"
  // with different GST rates) so the import doesn't silently use the wrong
  // tax rate.
  const exact: Record<string, { hsn: string; gstPercent: number; unit: string }> = {};
  const ci: Record<string, { hsn: string; gstPercent: number; unit: string }> = {};
  if (!products) return { exact, ci };

  // Sort by lowercased name with locale-independent comparison so the
  // case-insensitive "first-seen wins" fallback is deterministic across
  // user environments (localeCompare() varies by ICU/locale).
  const sortedProducts = [...products].sort((a, b) => {
    const an = (a.name || "").toLowerCase();
    const bn = (b.name || "").toLowerCase();
    return an < bn ? -1 : an > bn ? 1 : 0;
  });

  for (const p of sortedProducts) {
    if (!p.name) continue;
    const hsn = p.hsn || p.hsn_code || "";
    // gstRate is a percent, gst_tax_rate a stored fraction; pick by key.
    const gstPercent = lineItemPercent({ gstRate: p.gstRate, gst_tax_rate: p.gst_tax_rate });

    const unit = p.defaultUnit || p.default_unit || "";
    const exactKey = p.name.trim();
    const ciKey = exactKey.toLowerCase();
    if (!(exactKey in exact)) exact[exactKey] = { hsn, gstPercent, unit };
    // First-seen wins for case-insensitive lookup. Combined with the
    // exact-case map above, a row with "GOLD COIN" gets the upper-case
    // entry; "gold coin" gets the lower-case entry; "Gold Coin" falls back
    // to whichever sorted alphabetically first (since products[] is
    // pre-sorted by name above for determinism).
    if (!(ciKey in ci)) ci[ciKey] = { hsn, gstPercent, unit };
  }
  return { exact, ci };
}

function lookupProduct(
  commodity: string,
  maps: ReturnType<typeof buildProductMap>,
): { hsn: string; gstPercent: number; unit: string } | undefined {
  if (!commodity) return undefined;
  const key = commodity.trim();
  return maps.exact[key] || maps.ci[key.toLowerCase()];
}

export function toImportReadyInvoices(
  result: ParsedExcelResult,
  products?: ProductLookup[],
): ImportReadyInvoice[] {
  const productMaps = buildProductMap(products);
  const invoices: ImportReadyInvoice[] = [];

  for (const firm of result.firms) {
    const isInterState = !!firm.gstin && !!firm.gstin.slice(0, 2);

    // Group by (section, bill number) to handle multi-item invoices. The type
    // is read per bill from its own rows: the sheet-level supplyType is only
    // the FIRST section seen, and a report sheet holds both sections — so a
    // purchase under an Outward-first sheet was posted as a sale.
    const byBill = new Map<string, ParsedInvoiceRow[]>();
    for (const row of firm.invoices) {
      // And by date and party: two bills of one number, typed together across April's restart, were merged into
      // one invoice and the second party's bill lost (A-03). The party as the server compares two names: by its
      // spelling, a register's "Anil Gupta" and "ANIL GUPTA" lines were two bills, and the server left the second
      // out as the file's twice (review of P2-G3b, S-2).
      const key = `${row.supplyType}|${row.billNo || `auto-${row.sNo}`}|${row.invoiceDate}|${partyKey(row.partyName)}`;
      if (!byBill.has(key)) byBill.set(key, []);
      byBill.get(key)!.push(row);
    }

    for (const [, rows] of byBill) {
      const billNo = rows[0].billNo || `auto-${rows[0].sNo}`;
      const type: "OUTWARD" | "INWARD" =
        rows[0].supplyType.toLowerCase().includes("inward") ? "INWARD" : "OUTWARD";
      const firstRow = rows[0];
      // Inter-state when first 2 chars of customer GSTIN differ from firm GSTIN.
      // Used to decide CGST+SGST split vs IGST. Defaults to intra-state.
      // A placeholder ("URP", "NA") has no state code (H12).
      const custStateCode = stateCode(firstRow.gstNumber);
      const firmStateCode = stateCode(firm.gstin);
      const useIGST = isInterState && custStateCode && firmStateCode && custStateCode !== firmStateCode;

      const items = rows.map(row => {
        // Resolve GST% (in percentage form): row → product → 0
        // The master fills a missing rate only: a 0% line is 0%, not "no rate"
        // (review of M19).
        let gstPercent = row.gstRate;
        const lookup = lookupProduct(row.commodity, productMaps);
        if (gstPercent === null && lookup) gstPercent = lookup.gstPercent;
        const hsn = row.hsnCode || (lookup?.hsn ?? "");

        // Compute taxable: prefer file value → qty*rate → back-derive from total
        let taxable = row.taxableValue;
        if (taxable === 0 && row.qty > 0 && row.rate > 0) {
          taxable = Math.round(row.qty * row.rate * 100) / 100;
        }
        if (taxable === 0 && row.totalInvoiceValue > 0 && gstPercent !== null) {
          taxable = Math.round((row.totalInvoiceValue / (1 + gstPercent / 100)) * 100) / 100;
        }

        // Compute taxes if not in file
        let cgst = row.cgst, sgst = row.sgst, igst = row.igst;
        if (cgst === 0 && sgst === 0 && igst === 0 && taxable > 0 && gstPercent) {
          const tax = round2(taxable * gstPercent / 100);
          // One tax, split exactly: rounding each half-rate head on its own
          // turned 16.49 into 8.25 + 8.25 (H13).
          if (useIGST) igst = tax;
          else ({ cgst, sgst } = halveTax(tax));
        }

        return {
          productName: row.commodity || "Item",
          hsn,
          gstRate: gstPercent,
          qty: row.qty,
          rate: row.rate,
          // Its product's, or none for the server to give it its product's: all grams, a diamond's carats were lost
          // (A-15).
          unit: lookup?.unit ?? "",
          amount: Math.round((taxable + cgst + sgst + igst) * 100) / 100, // GROSS
          cgst,
          sgst,
          igst,
          // We expose taxable separately via subtotal below — keep amount = gross
          // so backend's safety net stays consistent.
          taxable: Math.round(taxable * 100) / 100,
        } as any;
      });

      const subtotal = items.reduce((s: number, i: any) => s + (i.taxable ?? 0), 0);
      const totalCGST = items.reduce((s: number, i: any) => s + i.cgst, 0);
      const totalSGST = items.reduce((s: number, i: any) => s + i.sgst, 0);
      const totalIGST = items.reduce((s: number, i: any) => s + i.igst, 0);
      const total = firstRow.totalInvoiceValue > 0
        ? firstRow.totalInvoiceValue
        : Math.round((subtotal + totalCGST + totalSGST + totalIGST) * 100) / 100;

      invoices.push({
        invoiceNumber: billNo,
        invoice_date: firstRow.invoiceDate,
        customerName: firstRow.partyName,
        customerGST: firstRow.gstNumber,
        paymentMode: firstRow.payment || "",
        type,
        firmName: firm.firmName,
        firmGSTIN: firm.gstin,
        items: items.map((i: any) => ({
          productName: i.productName, hsn: i.hsn, gstRate: i.gstRate,
          qty: i.qty, rate: i.rate, unit: i.unit,
          // The taxable value the parser worked out (H9): the server checks
          // qty x rate against it and stores 1 x taxable when there is none.
          taxable: i.taxable,
          amount: i.amount, cgst: i.cgst, sgst: i.sgst, igst: i.igst,
        })),
        subtotal: Math.round(subtotal * 100) / 100,
        totalCGST: Math.round(totalCGST * 100) / 100,
        totalSGST: Math.round(totalSGST * 100) / 100,
        totalIGST: Math.round(totalIGST * 100) / 100,
        total: Math.round(total * 100) / 100,
        // Said, or the lines' sum went to the server as if printed, and a sale stayed at the paisa (review of P2-G1, I2).
        totalFromSheet: firstRow.totalInvoiceValue > 0,
        headsFromSheet: rows.some(row => row.cgst !== 0 || row.sgst !== 0 || row.igst !== 0),
      });
    }
  }

  return invoices;
}
