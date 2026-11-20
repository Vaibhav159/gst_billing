/**
 * The report mixes two bases on purpose: component columns carry paise
 * precision, Total Invoice Value carries the whole-rupee figure printed on
 * the invoice. The Round Off column is the bridge — these tests pin that
 * every table cross-foots: Taxable + CGST + SGST + IGST + RoundOff = Total.
 */
import { describe, expect, it } from "vitest";
import type { Invoice, Business, Customer } from "./mockData";
import { buildReconWorkbook, type ReconPayload } from "./generateReconExcel";
import * as XLSX from "xlsx-js-style";
import { generateReportExcel } from "./generateReportExcel";
import { mapDjangoInvoice } from "@/hooks/useDataStore";
import JSZip from "jszip";

// Mirrors the adapter (useDataStore mapDjangoInvoice): total is the
// whole-rupee rounded figure, roundedOff the signed difference.
function inv(id: string, taxable: number, cgst: number, sgst: number, igst: number) {
  const raw = taxable + cgst + sgst + igst;
  const total = Math.round(raw);
  const roundedOff = +(total - raw).toFixed(2);
  return {
    id, invoiceNumber: id, invoice_date: "2025-07-10",
    customerId: "c1", customerName: "Test Party",
    businessId: "b1", businessName: "TEST FIRM",
    type: "OUTWARD", isIGST: igst > 0,
    items: [{ productName: "Silver", hsn: "711311", gstRate: 3, qty: 1, rate: taxable, amount: raw, cgst, sgst, igst }],
    subtotal: taxable, totalCGST: cgst, totalSGST: sgst, totalIGST: igst,
    totalTax: cgst + sgst + igst, total,
    roundedOff: roundedOff !== 0 ? roundedOff : undefined,
    financialYear: "2025-26", createdAt: "", updatedAt: "", lineItemCount: 1,
  } as any;
}

const businesses = [{ id: "b1", name: "TEST FIRM", gst_number: "08AAGPL3375F1ZO" }] as any;
const customers = [{ id: "c1", name: "Test Party", gst_number: "" }] as any;

// 1000.37 rounds down (-0.37), 500.75 rounds up (+0.25): mixed signs like real data.
const INVOICES = [
  inv("1", 971.23, 14.57, 14.57, 0), // raw 1000.37 → total 1000, ro -0.37
  inv("2", 486.17, 7.29, 7.29, 0),   // raw 500.75 → total 501, ro +0.25
];

// jsdom's Blob has no arrayBuffer(); FileReader works in both jsdom and browsers.
function blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result as ArrayBuffer);
    fr.onerror = () => reject(fr.error);
    fr.readAsArrayBuffer(blob);
  });
}

async function sheetOf(name: string) {
  const blob = generateReportExcel({ invoices: INVOICES, businesses, customers });
  const wb = XLSX.read(await blobToArrayBuffer(blob), { type: "array" });
  const ws = wb.Sheets[name];
  expect(ws).toBeTruthy();
  return ws;
}

function num(ws: any, r: number, c: number) {
  const cell = ws[XLSX.utils.encode_cell({ r, c })];
  return cell && typeof cell.v === "number" ? cell.v : 0;
}

function findRow(ws: any, col: number, value: string) {
  const range = XLSX.utils.decode_range(ws["!ref"]);
  for (let r = 0; r <= range.e.r; r++) {
    const cell = ws[XLSX.utils.encode_cell({ r, c: col })];
    if (cell && cell.v === value) return r;
  }
  return -1;
}

describe("generateReportExcel round-off reconciliation", () => {
  it("invoice rows carry Round Off (col 14) and rounded Total (col 15) that cross-foot", async () => {
    const ws = await sheetOf("TEST FIRM");
    const hdr = findRow(ws, 14, "Round Off (₹)");
    expect(hdr).toBeGreaterThan(-1);
    for (let i = 0; i < INVOICES.length; i++) {
      const r = hdr + 1 + i;
      const sum = num(ws, r, 10) + num(ws, r, 11) + num(ws, r, 12) + num(ws, r, 13) + num(ws, r, 14);
      expect(sum).toBeCloseTo(num(ws, r, 15), 2);
      expect(Number.isInteger(num(ws, r, 15))).toBe(true); // whole-rupee invoice total
    }
  });

  it("section TOTAL row cross-foots and shows the accumulated round-off", async () => {
    const ws = await sheetOf("TEST FIRM");
    const r = findRow(ws, 0, "TOTAL");
    expect(num(ws, r, 14)).toBeCloseTo(-0.12, 2); // -0.37 + 0.25
    expect(num(ws, r, 15)).toBe(1501);
    const sum = num(ws, r, 10) + num(ws, r, 11) + num(ws, r, 12) + num(ws, r, 14);
    expect(sum).toBeCloseTo(num(ws, r, 15), 2);
  });

  it("period summary rows cross-foot", async () => {
    const ws = await sheetOf("TEST FIRM");
    const r = findRow(ws, 0, "Outward Supply (2 invoices)");
    expect(r).toBeGreaterThan(-1);
    const sum = num(ws, r, 10) + num(ws, r, 11) + num(ws, r, 12) + num(ws, r, 13) + num(ws, r, 14);
    expect(sum).toBeCloseTo(num(ws, r, 15), 2);
    expect(num(ws, r, 14)).toBeCloseTo(-0.12, 2);
  });

  it("all-firms Summary sheet carries Round Off in both halves and cross-foots", async () => {
    const ws = await sheetOf("Summary");
    const r = findRow(ws, 0, "GRAND TOTAL");
    // Outward half: cols 2..6 components+roundoff, col 7 total.
    const sum = num(ws, r, 2) + num(ws, r, 3) + num(ws, r, 4) + num(ws, r, 5) + num(ws, r, 6);
    expect(sum).toBeCloseTo(num(ws, r, 7), 2);
    expect(num(ws, r, 6)).toBeCloseTo(-0.12, 2);
    // Net Total sits in the last column (15) and equals outward total here.
    expect(num(ws, r, 15)).toBe(1501);
  });

  it("a data anomaly beyond round-off stays visible instead of being absorbed", async () => {
    // Invoice whose stored total was set independently of its line (₹3.40 gap):
    // roundedOff must NOT absorb it — the row deliberately fails to cross-foot.
    const anomaly = { ...inv("9", 48540.39, 728.11, 728.10, 0), total: 50000, roundedOff: undefined } as any;
    const blob = generateReportExcel({ invoices: [anomaly], businesses, customers });
    const wb = XLSX.read(await blobToArrayBuffer(blob), { type: "array" });
    const ws = wb.Sheets["TEST FIRM"];
    const r = findRow(ws, 0, "TOTAL");
    const sum = num(ws, r, 10) + num(ws, r, 11) + num(ws, r, 12) + num(ws, r, 14);
    expect(Math.abs(num(ws, r, 15) - sum)).toBeGreaterThan(1); // gap stays visible
  });
});


// ── cash/bank toggle coverage (appended) ──
/** Minimal invoice satisfying the generator's reads. */
function tInv(over: Partial<Invoice> = {}): Invoice {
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

const tBusinesses = [{ id: "1", name: "TEST JEWELLERS", gst_number: "08X", state_name: "RAJASTHAN" }] as unknown as Business[];
const tCustomers = [{ id: "1", name: "TEST PARTY" }] as unknown as Customer[];

function tBlobToArrayBuffer(b: Blob): Promise<ArrayBuffer> {
  // jsdom's Blob has no .arrayBuffer(); FileReader works everywhere.
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(fr.result as ArrayBuffer);
    fr.onerror = () => rej(fr.error);
    fr.readAsArrayBuffer(b);
  });
}

async function tSheetTexts(blob: Blob): Promise<string[]> {
  const wb = XLSX.read(await tBlobToArrayBuffer(blob), { type: "array" });
  const out: string[] = [];
  wb.SheetNames.forEach((n) => {
    const ws = wb.Sheets[n];
    Object.keys(ws).forEach((k) => {
      if (k.startsWith("!")) return;
      const v = (ws as any)[k]?.v;
      if (v !== undefined && v !== "") out.push(String(v));
    });
  });
  return out;
}

describe("generateReportExcel cash/bank toggle", () => {
  it("plain by default: no Payment column, no split block", async () => {
    const blob = generateReportExcel({ invoices: [tInv()], businesses: tBusinesses, customers: tCustomers });
    const texts = await tSheetTexts(blob);
    expect(texts).not.toContain("Payment");
    expect(texts.join("|")).not.toContain("PAYMENT SPLIT");
    expect(texts.join("|")).toContain("Total Invoice Value");
  });

  it("toggle on: Payment column + per-mode totals block", async () => {
    const blob = generateReportExcel({
      invoices: [tInv(), tInv({ id: "2", invoiceNumber: "T-2", paymentMode: "bank" } as any)],
      businesses: tBusinesses, customers: tCustomers, includePayment: true,
    } as any);
    const texts = await tSheetTexts(blob);
    expect(texts).toContain("Payment");
    expect(texts.join("|")).toContain("PAYMENT SPLIT");
    expect(texts).toContain("Cash");
    expect(texts).toContain("Bank");
    expect(texts).toContain("SHARE %");
  });

  it("gives the split its round-off, so each mode's gross is its taxable, GST and round-off (review of G8, M3)", async () => {
    const blob = generateReportExcel({
      invoices: [tInv({ total: 1029.6, roundedOff: -0.4 }), tInv({ id: "2", invoiceNumber: "T-2", total: 1031, roundedOff: 1 })],
      businesses: tBusinesses, customers: tCustomers, includePayment: true,
    });
    const ws = Object.values((await workbookOf(blob)).Sheets).find((sheet) => rowOf(sheet, "PAYMENT SPLIT (cash / bank)") >= 0)!;
    const head = rowOf(ws, "ROUND OFF (\u20b9)");
    const titles = [0, 1, 2, 3, 4, 5, 6].map((c) => at(ws, head, c));
    const cash = (title: string) => Number(at(ws, head + 1, titles.indexOf(title)));
    expect(at(ws, head + 1, 0)).toBe("Cash");
    expect(cash("ROUND OFF (\u20b9)")).toBeCloseTo(0.6, 10);
    expect(cash("GROSS (\u20b9)")).toBeCloseTo(cash("TAXABLE (\u20b9)") + cash("GST (\u20b9)") + cash("ROUND OFF (\u20b9)"), 10);
  });

  it("toggle state does not leak between calls", async () => {
    generateReportExcel({ invoices: [tInv()], businesses: tBusinesses, customers: tCustomers, includePayment: true } as any);
    const plain = generateReportExcel({ invoices: [tInv()], businesses: tBusinesses, customers: tCustomers });
    const texts = await tSheetTexts(plain);
    expect(texts).not.toContain("Payment");
  });
});

describe("buildReconWorkbook", () => {
  const none = { taxable: "0.00", cgst: "0.00", sgst: "0.00", igst: "0.00" };
  const noNotes = { credit_notes: none, credit_notes_b2b: none, credit_notes_b2c: none };
  const payload: ReconPayload = {
    fy: "2025-26",
    quarters: [1, 2, 3, 4].map((q) => ({
      label: `Q${q}`,
      gstr3b: { taxable: "100.00", cgst: "1.50", sgst: "1.50", igst: "0.00" },
      b2b: { taxable: "40.00", cgst: "0.60", sgst: "0.60", igst: "0.00" },
      b2c: { taxable: "60.00", cgst: "0.90", sgst: "0.90", igst: "0.00" },
      ...noNotes,
    })),
    total: {
      gstr3b: { taxable: "400.00", cgst: "6.00", sgst: "6.00", igst: "0.00" },
      b2b: { taxable: "160.00", cgst: "2.40", sgst: "2.40", igst: "0.00" },
      b2c: { taxable: "240.00", cgst: "3.60", sgst: "3.60", igst: "0.00" },
      ...noNotes,
    },
    payment_split: [{ mode: "bank", gross: "411.60", taxable: "400.00", cgst: "6.00", sgst: "6.00", igst: "0.00", round_off: "-0.40", share_pct: "100.0000" }],
    checks: [{ id: "x", label: "B2B + B2C = 3B", period: "FY", expected: "400.00", actual: "400.00", difference: "0.00", status: "pass" }],
  };

  it("renders the three CA blocks and checks; payment section obeys the toggle", () => {
    const withSplit = buildReconWorkbook(payload, true);
    const ws = withSplit.Sheets[withSplit.SheetNames[0]];
    const texts = Object.keys(ws).filter((k) => !k.startsWith("!")).map((k) => String((ws as any)[k]?.v ?? ""));
    expect(texts.join("|")).toContain("GSTR-1 B2B");
    expect(texts.join("|")).toContain("PAYMENT SPLIT");
    expect(texts.join("|")).toContain("TIE-OUT CHECKS");

    const plain = buildReconWorkbook(payload, false);
    const ws2 = plain.Sheets[plain.SheetNames[0]];
    const texts2 = Object.keys(ws2).filter((k) => !k.startsWith("!")).map((k) => String((ws2 as any)[k]?.v ?? ""));
    expect(texts2.join("|")).not.toContain("PAYMENT SPLIT");
    expect(texts2.join("|")).toContain("TIE-OUT CHECKS");
  });

  it("gives the payment split its round-off, so the gross cross-foots (review of G8, M3)", () => {
    const ws = Object.values(buildReconWorkbook(payload, true).Sheets)[0];
    const head = rowOf(ws, "ROUND OFF");
    const row = (r: number) => [0, 1, 2, 3, 4, 5, 6, 7].map((c) => at(ws, r, c));
    expect(row(head)).toEqual(["MODE", "GROSS", "TAXABLE", "CGST", "SGST", "IGST", "ROUND OFF", "SHARE %"]);
    expect(row(head + 1)).toEqual(["Bank", 411.6, 400, 6, 6, 0, -0.4, 100]);
  });

  // Review S-1: its MODE column wrote the stored word ("bank", "cash") where the CA Excel and the PDF say "Bank", "Cash".
  it("names each payment mode as the CA Excel and the PDF name it (B-29)", () => {
    const mode = (name: string) => ({ ...payload.payment_split[0], mode: name });
    const ws = Object.values(buildReconWorkbook({ ...payload, payment_split: [mode("bank"), mode("cash"), mode("(not set)")] }, true).Sheets)[0];
    const head = rowOf(ws, "MODE");
    expect([1, 2, 3].map((n) => at(ws, head + n, 0))).toEqual(["Bank", "Cash", "(not set)"]);
  });

  // I5: GSTR-3B is net of the credit notes; without their block its column didn't equal B2B + B2C, though the check passed.
  it("takes the credit notes off beside GSTR-3B, in a fourth block, when the year has any", () => {
    const note = { taxable: "10.00", cgst: "0.15", sgst: "0.15", igst: "0.00" };
    const withNotes: ReconPayload = {
      ...payload,
      quarters: payload.quarters.map((q, i) => (i === 2
        ? { ...q, gstr3b: { taxable: "90.00", cgst: "1.35", sgst: "1.35", igst: "0.00" }, credit_notes: note, credit_notes_b2c: note }
        : q)),
      total: { ...payload.total, gstr3b: { taxable: "390.00", cgst: "5.85", sgst: "5.85", igst: "0.00" }, credit_notes: note, credit_notes_b2c: note },
    };
    const ws = Object.values(buildReconWorkbook(withNotes, false).Sheets)[0];
    const blocks = rowOf(ws, "GSTR-3B");
    expect([1, 5, 9, 13].map((c) => at(ws, blocks, c))).toEqual(["GSTR-3B", "GSTR-1 B2B", "GSTR-1 B2C", "Less: credit notes"]);
    expect([13, 14, 15, 16].map((c) => at(ws, blocks + 1, c))).toEqual(["TAXABLE VALUE", "IGST", "CGST", "SGST"]);
    const row = (label: string) => [1, 5, 9, 13, 14, 15, 16].map((c) => at(ws, rowOf(ws, label), c));
    // Taxable of 3B, B2B, B2C, then the notes' taxable, IGST, CGST, SGST: B2B + B2C − notes = 3B.
    expect(row("Q3")).toEqual([90, 40, 60, 10, 0, 0.15, 0.15]);
    expect(row("Q1")).toEqual([100, 40, 60, 0, 0, 0, 0]);
    expect(row("TOTAL")).toEqual([390, 160, 240, 10, 0, 0.15, 0.15]);
    // The sheet and its title run to the 17th column.
    expect(XLSX.utils.decode_range(ws["!ref"]!).e.c).toBe(16);
    expect(ws["!merges"]).toContainEqual({ s: { r: 0, c: 0 }, e: { r: 0, c: 16 } });
    expect(ws["!merges"]).toContainEqual({ s: { r: blocks, c: 13 }, e: { r: blocks, c: 16 } });
  });

  it("looks as it did in a year without credit notes", () => {
    const ws = Object.values(buildReconWorkbook(payload, false).Sheets)[0];
    expect(rowOf(ws, "Less: credit notes")).toBe(-1);
    expect(XLSX.utils.decode_range(ws["!ref"]!).e.c).toBe(12);
    expect(ws["!merges"]).toContainEqual({ s: { r: 0, c: 0 }, e: { r: 0, c: 12 } });
  });
});

describe("generateReportExcel's party (C-23)", () => {
  it("writes each bill's party as on the bill, as the return filed it", async () => {
    const bill = tInv({ customerName: "TEST PARTY & SONS",
      party: { name: "TEST PARTY", address: "", gst_number: "08AAAAA0000A1Z5", state_name: "RAJASTHAN" } });
    const texts = await tSheetTexts(generateReportExcel({ invoices: [bill], businesses: tBusinesses,
      customers: [{ id: "1", name: "TEST PARTY & SONS", gst_number: "" }] as unknown as Customer[] }));
    expect(texts).toContain("TEST PARTY");
    expect(texts).not.toContain("TEST PARTY & SONS");
    expect(texts).toContain("08AAAAA0000A1Z5");
  });
});

describe("generateReportExcel's party on a bill of several lines (C-23)", () => {
  it("writes the party as on the bill on its first line", async () => {
    const line = { productId: "1", productName: "Silver", hsn: "711311", gstRate: 3, qty: 10, rate: 100, unit: "gms" as const, amount: 1030, cgst: 15, sgst: 15, igst: 0 };
    const bill = tInv({ customerName: "TEST PARTY & SONS", items: [line, { ...line, productName: "Gold" }],
      party: { name: "TEST PARTY", address: "", gst_number: "08AAAAA0000A1Z5", state_name: "RAJASTHAN" } });
    const texts = await tSheetTexts(generateReportExcel({ invoices: [bill], businesses: tBusinesses,
      customers: [{ id: "1", name: "TEST PARTY & SONS", gst_number: "" }] as unknown as Customer[] }));
    expect(texts).toContain("TEST PARTY");
    expect(texts).not.toContain("TEST PARTY & SONS");
  });
});

// ── The CA Excel, group 6 (C-10, C-15, C-16) ──
async function workbookOf(blob: Blob) {
  return XLSX.read(await tBlobToArrayBuffer(blob), { type: "array" });
}
const cellsOf = (ws: XLSX.WorkSheet) => Object.keys(ws).filter((k) => !k.startsWith("!"));
const rowOf = (ws: XLSX.WorkSheet, text: string) => {
  const key = cellsOf(ws).find((k) => (ws[k] as XLSX.CellObject).v === text);
  return key ? XLSX.utils.decode_cell(key).r : -1;
};
const at = (ws: XLSX.WorkSheet, r: number, c: number) => (ws[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined)?.v;

describe("generateReportExcel's sheet names (C-10)", () => {
  it("makes a sheet for a firm whose name has / or [ ], and for two that match in their first 31 characters", async () => {
    const firms = [
      { id: "1", name: "M/S AARAV [JEWELLERS] (SANDBOX)", gst_number: "08AAGPL3375F1ZO" },
      { id: "2", name: "KIRAN GOLD HOUSE AND JEWELLERS PVT LTD JAIPUR", gst_number: "08AAAAA0000A1Z5" },
      { id: "3", name: "KIRAN GOLD HOUSE AND JEWELLERS PVT LTD UDAIPUR", gst_number: "08BBBBB0000B1Z5" },
      { id: "4", name: "Summary", gst_number: "08CCCCC0000C1Z5" },
    ] as unknown as Business[];
    const wb = await workbookOf(generateReportExcel({
      invoices: firms.map((f) => tInv({ id: f.id, businessId: f.id })), businesses: firms, customers: tCustomers }));
    expect(wb.SheetNames).toHaveLength(5);
    expect(new Set(wb.SheetNames).size).toBe(5);
    for (const name of wb.SheetNames) {
      expect(name.length, name).toBeLessThanOrEqual(31);
      expect(name, name).not.toMatch(/[\\/?*[\]:]/);
    }
    expect(wb.SheetNames[1]).toBe("M-S AARAV -JEWELLERS- (SANDBOX)");
  });

  it("ends no sheet name with an apostrophe or a space, which Excel refuses (review of G6)", async () => {
    const firms = [{ id: "1", name: "SHREE GANESH JEWELLERS AND SON'S PVT LTD", gst_number: "08AAGPL3375F1ZO" },
      { id: "2", name: "SHREE GANESH JEWELLERS AND SO ' X", gst_number: "08AAAAA0000A1Z5" }] as unknown as Business[];
    const wb = await workbookOf(generateReportExcel({
      invoices: firms.map((f) => tInv({ id: f.id, businessId: f.id })), businesses: firms, customers: tCustomers }));
    expect(wb.SheetNames.slice(1)).toEqual(["SHREE GANESH JEWELLERS AND SON", "SHREE GANESH JEWELLERS AND SO"]);
  });
});

describe("generateReportExcel's net (C-15)", () => {
  // A sale of 10,300 and a purchase of 5,150 at TEST JEWELLERS.
  const both = [
    tInv(),
    tInv({ id: "2", invoiceNumber: "P-1", type: "INWARD", subtotal: 500, totalCGST: 7.5, totalSGST: 7.5, totalTax: 15, total: 515,
      items: [{ productId: "1", productName: "Silver", hsn: "711311", gstRate: 3, qty: 5, rate: 100, unit: "gms", amount: 515, cgst: 7.5, sgst: 7.5, igst: 0 }] }),
  ];

  it("takes purchases from sales in the summary's net column", async () => {
    const ws = (await workbookOf(generateReportExcel({ invoices: both, businesses: tBusinesses, customers: tCustomers }))).Sheets.Summary;
    expect(at(ws, 2, 15)).toBe("Net: Sales less Purchases (₹)");
    const firm = rowOf(ws, "TEST JEWELLERS");
    expect(at(ws, firm, 15)).toBe(515);
    expect(at(ws, rowOf(ws, "GRAND TOTAL"), 15)).toBe(515);
  });

  it("closes each firm's period summary with the net, not sales and purchases added", async () => {
    const ws = (await workbookOf(generateReportExcel({ invoices: both, businesses: tBusinesses, customers: tCustomers }))).Sheets["TEST JEWELLERS"];
    const net = rowOf(ws, "NET: SALES LESS PURCHASES");
    expect(net).toBeGreaterThan(0);
    expect(rowOf(ws, "GRAND TOTAL")).toBe(-1);
    // Taxable 1,000 − 500; CGST 15 − 7.5 (output tax less credit); total 1,030 − 515.
    expect([at(ws, net, 10), at(ws, net, 11), at(ws, net, 15)]).toEqual([500, 7.5, 515]);
  });
});

describe("generateReportExcel's place of supply and GSTR-1 table (C-16)", () => {
  const firm = [{ id: "1", name: "TEST JEWELLERS", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] as unknown as Business[];
  const sale = (over: Partial<Invoice>) => tInv({ ...over, invoiceNumber: String(over.id) });

  it("says where each sale went and which table it files in, after the CA's usual columns", async () => {
    const invoices = [
      sale({ id: "1", party: { name: "DEALER", address: "", gst_number: "24AAAAA0000A1Z5", state_name: "GUJARAT" } }),
      sale({ id: "2", total: 154500, subtotal: 150000, placeOfSupply: "24", party: { name: "WALK-IN", address: "", gst_number: "", state_name: "GUJARAT" } }),
      sale({ id: "3", placeOfSupply: "08", party: { name: "WALK-IN", address: "", gst_number: "", state_name: "GUJARAT" } }),
      tInv({ id: "4", invoiceNumber: "P-4", type: "INWARD", party: { name: "SUPPLIER", address: "", gst_number: "27BBBBB0000B1Z5", state_name: "MAHARASHTRA" } }),
    ];
    const ws = (await workbookOf(generateReportExcel({ invoices, businesses: firm, customers: tCustomers }))).Sheets["TEST JEWELLERS"];
    const head = rowOf(ws, "S.No.");
    expect([at(ws, head, 15), at(ws, head, 16), at(ws, head, 17)]).toEqual(["Total Invoice Value (₹)", "Place of Supply", "GSTR-1 Table"]);
    const line = (number: string) => rowOf(ws, number);
    expect([at(ws, line("1"), 16), at(ws, line("1"), 17)]).toEqual(["Gujarat (24)", "B2B"]);
    expect([at(ws, line("2"), 16), at(ws, line("2"), 17)]).toEqual(["Gujarat (24)", "B2CL"]);
    // A counter sale to a Gujarat walk-in, supplied in the shop's State.
    expect([at(ws, line("3"), 16), at(ws, line("3"), 17)]).toEqual(["Rajasthan (08)", "B2CS"]);
    // A purchase that charged CGST + SGST, from a supplier registered in Maharashtra: supplied at its counter, in its
    // State (the scoped re-check's RR-3); no GSTR-1 table.
    expect([at(ws, line("P-4"), 16), at(ws, line("P-4"), 17) ?? ""]).toEqual(["Maharashtra (27)", ""]);
  });

  // Rerun NEW 9: a purchase's place of supply was its supplier's State. Where the goods are delivered is the shop, so
  // an IGST purchase from Maharashtra read "Maharashtra (27)" beside IGST, which a CA can read as credit not available.
  it("gives a purchase the firm's State, or the place it has stored; the supplier's GSTIN stays in its column", async () => {
    const supplier = { name: "MUMBAI BULLION", address: "", gst_number: "27BBBBB0000B1Z5", state_name: "MAHARASHTRA" };
    const igst = { subtotal: 1000, totalCGST: 0, totalSGST: 0, totalIGST: 30, isIGST: true,
      items: [{ productId: "1", productName: "Gold Bar", hsn: "710813", gstRate: 3, qty: 1, rate: 1000, unit: "gms", amount: 1030, cgst: 0, sgst: 0, igst: 30 }] };
    const invoices = [
      tInv({ id: "8", invoiceNumber: "P-8", type: "INWARD", party: supplier, ...igst } as Partial<Invoice>),
      tInv({ id: "9", invoiceNumber: "P-9", type: "INWARD", party: supplier, placeOfSupply: "24", ...igst } as Partial<Invoice>),
    ];
    const ws = (await workbookOf(generateReportExcel({ invoices, businesses: firm, customers: tCustomers }))).Sheets["TEST JEWELLERS"];
    expect([at(ws, rowOf(ws, "P-8"), 4), at(ws, rowOf(ws, "P-8"), 13), at(ws, rowOf(ws, "P-8"), 16)])
      .toEqual(["27BBBBB0000B1Z5", 30, "Rajasthan (08)"]);
    expect(at(ws, rowOf(ws, "P-9"), 16)).toBe("Gujarat (24)");
  });

  // The scoped re-check's RR-3: NEW 9 gave a CGST + SGST purchase from another State's supplier the shop's State, so the
  // CA read a local purchase, where another State's SGST is no credit here. With no place stored, a purchase's heads
  // say where it was supplied: IGST, delivered to the shop; CGST + SGST, at the supplier's counter, in its State (its
  // GSTIN's, else its State on file, else the shop's); no tax, the shop's.
  it("gives a purchase with no place stored the place its heads say", async () => {
    const none = { subtotal: 1000, totalCGST: 0, totalSGST: 0, totalIGST: 0, totalTax: 0, total: 1000,
      items: [{ productId: "1", productName: "Silver", hsn: "711311", gstRate: 0, qty: 10, rate: 100, unit: "gms", amount: 1000, cgst: 0, sgst: 0, igst: 0 }] };
    const buy = (id: string, party: Record<string, string>, over: Partial<Invoice> = {}) =>
      tInv({ id, invoiceNumber: `P-${id}`, type: "INWARD", party: { name: "SUPPLIER", address: "", ...party }, ...over } as Partial<Invoice>);
    const invoices = [
      buy("21", { gst_number: "27BBBBB0000B1Z5", state_name: "RAJASTHAN" }),
      buy("22", { gst_number: "", state_name: "GUJARAT" }),
      buy("23", { gst_number: "", state_name: "" }),
      buy("24", { gst_number: "27BBBBB0000B1Z5", state_name: "MAHARASHTRA" }, none as Partial<Invoice>),
      buy("25", { gst_number: "27BBBBB0000B1Z5", state_name: "MAHARASHTRA" }, { placeOfSupply: "08" }),
    ];
    const ws = (await workbookOf(generateReportExcel({ invoices, businesses: firm, customers: tCustomers }))).Sheets["TEST JEWELLERS"];
    expect(["P-21", "P-22", "P-23", "P-24", "P-25"].map((n) => at(ws, rowOf(ws, n), 16)))
      .toEqual(["Maharashtra (27)", "Gujarat (24)", "Rajasthan (08)", "Rajasthan (08)", "Rajasthan (08)"]);
  });

  // As classify_b2c files them (review of G6): a walk-in with no State, or one the app doesn't know, on a bill from
  // before the place was recorded, files B2CS in the firm's State; it showed "-".
  it("gives a sale with no known State the firm's place, as GSTR-1 files it", async () => {
    const gujarat = { name: "GUJARAT WALK-IN", address: "", gst_number: "", state_name: "GUJARAT" };
    const igst = { totalCGST: 0, totalSGST: 0, totalIGST: 30 };
    const invoices = [
      sale({ id: "5", party: { name: "WALK-IN", address: "", gst_number: "", state_name: "" } }),
      sale({ id: "6", party: { name: "WALK-IN", address: "", gst_number: "", state_name: "KALINGA" } }),
      sale({ id: "7", party: gujarat, ...igst }),
      sale({ id: "8", party: gujarat }),
    ];
    const ws = (await workbookOf(generateReportExcel({ invoices, businesses: firm, customers: tCustomers }))).Sheets["TEST JEWELLERS"];
    for (const number of ["5", "6"]) expect([at(ws, rowOf(ws, number), 16), at(ws, rowOf(ws, number), 17)], number).toEqual(["Rajasthan (08)", "B2CS"]);
    // An inter-state walk-in under Rs 1 lakh, booked IGST: B2CS, in their State.
    expect([at(ws, rowOf(ws, "7"), 16), at(ws, rowOf(ws, "7"), 17)]).toEqual(["Gujarat (24)", "B2CS"]);
    // Booked CGST + SGST, at the counter: in the firm's State, as it was booked (the walkthrough re-check's WK-3).
    expect([at(ws, rowOf(ws, "8"), 16), at(ws, rowOf(ws, "8"), 17)]).toEqual(["Rajasthan (08)", "B2CS"]);
  });

  // The scoped re-check's RR-2: a stored sale that records no place, to a walk-in on file as "ORISSA", booked CGST +
  // SGST, read "Odisha (21), B2CL" through the aliases. It files as it was booked; a new one sent there records 21.
  it("gives a stored sale to an older State name the place it was booked in", async () => {
    const orissa = { name: "CUTTACK BUYER", address: "", gst_number: "", state_name: "ORISSA" };
    const invoices = [
      sale({ id: "11", total: 154500, subtotal: 150000, party: orissa }),
      sale({ id: "12", total: 154500, subtotal: 150000, placeOfSupply: "21", party: orissa }),
      // The walkthrough re-check's WK-3: booked IGST, it was sent to Odisha, as its heads say.
      sale({ id: "13", total: 61800, subtotal: 60000, totalCGST: 0, totalSGST: 0, totalIGST: 1800, party: orissa }),
    ];
    const ws = (await workbookOf(generateReportExcel({ invoices, businesses: firm, customers: tCustomers }))).Sheets["TEST JEWELLERS"];
    expect([at(ws, rowOf(ws, "11"), 16), at(ws, rowOf(ws, "11"), 17)]).toEqual(["Rajasthan (08)", "B2CS"]);
    expect([at(ws, rowOf(ws, "12"), 16), at(ws, rowOf(ws, "12"), 17)]).toEqual(["Odisha (21)", "B2CL"]);
    expect([at(ws, rowOf(ws, "13"), 16), at(ws, rowOf(ws, "13"), 17)]).toEqual(["Odisha (21)", "B2CS"]);
  });

  it("puts them after Payment when the split is asked for", async () => {
    const ws = (await workbookOf(generateReportExcel({ invoices: [tInv()], businesses: firm, customers: tCustomers, includePayment: true }))).Sheets["TEST JEWELLERS"];
    const head = rowOf(ws, "S.No.");
    expect([at(ws, head, 16), at(ws, head, 17), at(ws, head, 18)]).toEqual(["Payment", "Place of Supply", "GSTR-1 Table"]);
  });
});

describe("generateReportExcel's Round Off, as the server stores it (B-42)", () => {
  it("fills the column from a stored bill, which then cross-foots", async () => {
    const stored = mapDjangoInvoice({
      id: 9, invoice_number: "RO-1", invoice_date: "2025-07-10", customer: 1, business: "b1", type_of_invoice: "outward",
      total_amount: "64173.000", round_off: "-0.320",
      line_items: [{ id: 1, product_name: "Gold Chain", hsn_code: "711319", gst_tax_rate: "0.0300", quantity: "10.125",
        rate: "6153.500", amount: "64173.320", cgst: "934.570", sgst: "934.560", igst: "0.000", unit: "gms" }],
    } as any);
    const blob = generateReportExcel({ invoices: [{ ...stored, businessId: "b1", businessName: "TEST FIRM" }], businesses, customers });
    const ws = XLSX.read(await blobToArrayBuffer(blob), { type: "array" }).Sheets["TEST FIRM"];
    const r = findRow(ws, 14, "Round Off (₹)") + 1;
    expect([num(ws, r, 14), num(ws, r, 15)]).toEqual([-0.32, 64173]);
    expect(num(ws, r, 10) + num(ws, r, 11) + num(ws, r, 12) + num(ws, r, 13) + num(ws, r, 14)).toBeCloseTo(64173, 2);
  });
});

describe("generateReportExcel's quantities, in their own units (B-26, C-39)", () => {
  // A diamond in carats on a bill of its own, and imitation jewellery in pieces with hallmarking by number on another:
  // none of them grams, and all three were headed "Qty (gm)" at "Rate (₹/gm)".
  const diamond = { productId: "1", productName: "Diamond", hsn: "710239", gstRate: 0.25, qty: 1.641, rate: 50000, unit: "ct" as const, amount: 82255.13, cgst: 102.57, sgst: 102.56, igst: 0 };
  const imitation = { productId: "2", productName: "Imitation Jewellery", hsn: "711719", gstRate: 3, qty: 6, rate: 250, unit: "pcs" as const, amount: 1545, cgst: 22.5, sgst: 22.5, igst: 0 };
  const hallmark = { productId: "3", productName: "Hallmarking", hsn: "998346", gstRate: 18, qty: 4, rate: 45, unit: "nos" as const, amount: 212.4, cgst: 16.2, sgst: 16.2, igst: 0 };
  const bills = [
    tInv({ id: "1", invoiceNumber: "D-1", items: [diamond] }),
    tInv({ id: "2", invoiceNumber: "D-2", items: [imitation, hallmark] }),
  ];
  const firmSheet = async () => (await workbookOf(generateReportExcel({ invoices: bills, businesses: tBusinesses, customers: tCustomers }))).Sheets["TEST JEWELLERS"];

  it("heads the columns Qty and Rate (₹/unit)", async () => {
    const ws = await firmSheet();
    const head = rowOf(ws, "S.No.");
    expect([at(ws, head, 8), at(ws, head, 9)]).toEqual(["Qty", "Rate (₹/unit)"]);
  });

  it("shows each quantity with its line's unit, and keeps it a number", async () => {
    const ws = await firmSheet();
    const qty = (product: string) => ws[XLSX.utils.encode_cell({ r: rowOf(ws, product), c: 8 })] as XLSX.CellObject;
    for (const [product, value, shown] of [["Diamond", 1.641, "1.641 ct"], ["Imitation Jewellery", 6, "6.000 pcs"], ["Hallmarking", 4, "4.000 nos"]] as const) {
      expect(qty(product).t, product).toBe("n");
      expect(qty(product).v, product).toBe(value);
      expect(qty(product).w, product).toBe(shown);
    }
  });
});

describe("generateReportExcel's title (C-39)", () => {
  const titleOf = async (scope: { firm?: string | null; period?: string }) =>
    at((await workbookOf(generateReportExcel({ invoices: [tInv()], businesses: tBusinesses, customers: tCustomers, ...scope }))).Sheets.Summary, 0, 0);

  it("names the firm and the period the file holds", async () => {
    expect(await titleOf({ firm: "TEST JEWELLERS", period: "Sep 2026" })).toBe("GST INVOICE SUMMARY – TEST JEWELLERS – SEP 2026");
  });

  it("says all firms when none was picked", async () => {
    expect(await titleOf({ firm: null, period: "FY 2026-27" })).toBe("GST INVOICE SUMMARY – ALL FIRMS – FY 2026-27");
  });
});

describe("generateReportExcel's other charges (P1-e)", () => {
  const NOTE = "Other charges on the supplier's bill (TCS, cess or another rate), not a rounding.";
  // A GSTR-2A purchase keeps its supplier's TCS or cess in its round-off: past a rupee, it isn't a rounding.
  const line = tInv().items[0];
  const invoices = [
    tInv({ id: "1", invoiceNumber: "P-1", type: "INWARD", total: 1671.68, roundedOff: 641.68 }),
    tInv({ id: "2", invoiceNumber: "P-2", type: "INWARD", items: [line, { ...line, productName: "Gold" }], total: 2101, roundedOff: 41 }),
    tInv({ id: "3", invoiceNumber: "S-1", total: 1029.6, roundedOff: -0.4 }),
  ];
  const roundOffs = async () => {
    const ws = (await workbookOf(generateReportExcel({ invoices, businesses: tBusinesses, customers: tCustomers }))).Sheets["TEST JEWELLERS"];
    return (bill: string) => ws[XLSX.utils.encode_cell({ r: rowOf(ws, bill), c: 14 })] as XLSX.CellObject;
  };

  it("notes a Round Off past ₹1 as other charges, on a bill of one line and on the first line of several", async () => {
    const roundOff = await roundOffs();
    expect(roundOff("P-1").v).toBe(641.68);
    expect(roundOff("P-1").c?.map((note) => note.t)).toEqual([NOTE]);
    expect(roundOff("P-2").c?.map((note) => note.t)).toEqual([NOTE]);
  });

  it("writes the notes to show on hover, as Excel's are, not open over the cells beside them", async () => {
    const zip = await JSZip.loadAsync(await tBlobToArrayBuffer(generateReportExcel({ invoices, businesses: tBusinesses, customers: tCustomers })));
    const drawings = await Promise.all(Object.keys(zip.files).filter((name) => name.endsWith(".vml")).map((name) => zip.file(name)!.async("string")));
    expect(drawings.join("").match(/ObjectType="Note"/g)).toHaveLength(2);
    expect(drawings.join("")).not.toContain("<x:Visible/>");
  });

  it("leaves a rounding without a note", async () => {
    expect((await roundOffs())("S-1").c).toBeUndefined();
  });
});

// Review M-1: the toggle's test read "Cash" and "Bank" off the split block; each bill's own Payment cell went unchecked.
describe("generateReportExcel's Payment column (B-29, review M-1)", () => {
  it("names each bill's payment in its own row, as the bill form and the PDF name it", async () => {
    const invoices = [tInv(), tInv({ id: "2", invoiceNumber: "T-2", paymentMode: "bank" }), tInv({ id: "3", invoiceNumber: "T-3", paymentMode: "" })];
    const ws = (await workbookOf(generateReportExcel({ invoices, businesses: tBusinesses, customers: tCustomers, includePayment: true }))).Sheets["TEST JEWELLERS"];
    expect(at(ws, rowOf(ws, "S.No."), 16)).toBe("Payment");
    expect(["T-1", "T-2", "T-3"].map((bill) => at(ws, rowOf(ws, bill), 16) ?? "")).toEqual(["Cash", "Bank", ""]);
  });
});

// Review M-3: LineItem.unit is free text, and the AI and the imports keep whatever unit they read. A quote or a
// backslash would end the number format's text early, and Excel would "repair" the CA's file and drop its formats.
describe("generateReportExcel's quantities with odd units, and their column (B-26, review M-3)", () => {
  const withUnit = (id: string, unit: string) =>
    tInv({ id, invoiceNumber: `U-${id}`, items: [{ ...tInv().items[0], unit: unit as unknown as Invoice["items"][number]["unit"] }] });

  it("leaves a quote or a backslash out of the unit in the number format", async () => {
    const blob = generateReportExcel({ invoices: [withUnit("1", 'in"'), withUnit("2", "a\\b")], businesses: tBusinesses, customers: tCustomers });
    const ws = XLSX.read(await tBlobToArrayBuffer(blob), { type: "array", cellNF: true }).Sheets["TEST JEWELLERS"];
    const format = (bill: string) => (ws[XLSX.utils.encode_cell({ r: rowOf(ws, bill), c: 8 })] as XLSX.CellObject).z;
    expect([format("U-1"), format("U-2")]).toEqual(['#,##0.000 "in"', '#,##0.000 "ab"']);
  });

  it("gives the Qty column 16 characters, so a long weight with its unit never shows as ####", async () => {
    const blob = generateReportExcel({ invoices: [tInv()], businesses: tBusinesses, customers: tCustomers });
    const ws = XLSX.read(await tBlobToArrayBuffer(blob), { type: "array", cellStyles: true }).Sheets["TEST JEWELLERS"];
    expect(ws["!cols"]?.[8]?.wch).toBe(16);
  });
});
