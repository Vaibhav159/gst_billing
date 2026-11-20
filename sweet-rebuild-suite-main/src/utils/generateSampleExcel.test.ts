import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx-js-style";
import { generateSampleExcelBytes } from "./generateSampleExcel";
import { parseInvoiceExcel } from "./parseInvoiceExcel";
import { validateGstin } from "./gstin";

function buildWorkbook(opts: Parameters<typeof generateSampleExcelBytes>[0]) {
  const bytes = generateSampleExcelBytes(opts);
  return XLSX.read(bytes, { type: "array" });
}

function getCellText(ws: XLSX.WorkSheet, addr: string): string {
  const c = ws[addr];
  if (!c) return "";
  return String(c.v ?? "");
}

describe("generateSampleExcel — smart import template", () => {
  it("includes an Instructions sheet first", async () => {
    const wb = buildWorkbook({
      businesses: [{ name: "LODHA", gst_number: "08AAGPL3375F1ZO" }],
      products: [{ name: "GOLD" }],
    });
    
    expect(wb.SheetNames[0]).toBe("Instructions");
  });

  it("creates one Outward sheet per business by default", async () => {
    const wb = buildWorkbook({
      businesses: [
        { name: "ALPHA", gst_number: "08A1" },
        { name: "BETA", gst_number: "08B2" },
      ],
      products: [{ name: "GOLD" }],
      includeInward: false,
    });
    
    expect(wb.SheetNames).toContain("ALPHA - OUT");
    expect(wb.SheetNames).toContain("BETA - OUT");
    expect(wb.SheetNames).not.toContain("ALPHA - IN");
  });

  it("adds Inward sheets when includeInward: true", async () => {
    const wb = buildWorkbook({
      businesses: [{ name: "ALPHA", gst_number: "08A1" }],
      products: [{ name: "GOLD" }],
      includeInward: true,
    });
    
    expect(wb.SheetNames).toContain("ALPHA - OUT");
    expect(wb.SheetNames).toContain("ALPHA - IN");
  });

  it("pre-fills business name and GSTIN in firm sheets", async () => {
    const wb = buildWorkbook({
      businesses: [{ name: "Test Firm", gst_number: "08TESTGSTIN1Z1" }],
      products: [{ name: "GOLD" }],
    });
    
    const ws = wb.Sheets["Test Firm - OUT"];
    expect(getCellText(ws, "A1")).toBe("TEST FIRM"); // uppercase title
    expect(getCellText(ws, "A2")).toContain("08TESTGSTIN1Z1");
    expect(getCellText(ws, "A3")).toBe("Outward Supply");
  });

  it("uses real product names in sample rows", async () => {
    const wb = buildWorkbook({
      businesses: [{ name: "F1", gst_number: "08X" }],
      products: [{ name: "GOLD ORNAMENTS" }, { name: "SILVER ORNAMENTS" }],
      withSamples: true,
    });
    
    const ws = wb.Sheets["F1 - OUT"];
    // Sample data starts at row 7 (index 6) — col F is index 5
    const sampleCommodity1 = getCellText(ws, "F7");
    const sampleCommodity2 = getCellText(ws, "F8");
    expect(sampleCommodity1).toBe("GOLD ORNAMENTS");
    expect(sampleCommodity2).toBe("SILVER ORNAMENTS");
  });

  it("marks its examples SAMPLE, with a GSTIN that checks, and the import skips them (A-25)", () => {
    // Uploaded unchanged, the template's examples were six real bills, one with a GSTIN failing its check digit.
    const bytes = generateSampleExcelBytes({
      businesses: [{ name: "F1", gst_number: "08AAGPL3375F1ZO" }],
      products: [{ name: "GOLD ORNAMENTS" }, { name: "SILVER ORNAMENTS" }],
      withSamples: true,
    });
    const ws = XLSX.read(bytes, { type: "array" }).Sheets["F1 - OUT"];
    expect([getCellText(ws, "B7"), getCellText(ws, "B8")]).toEqual(["SAMPLE-1", "SAMPLE-2"]);
    expect(validateGstin(getCellText(ws, "E8")).ok).toBe(true);
    expect(parseInvoiceExcel(new Uint8Array(bytes).buffer).firms.flatMap((f) => f.invoices)).toEqual([]);
  });

  it("says on its Instructions sheet that the examples are skipped, every note on its own row", () => {
    const ws = buildWorkbook({ businesses: [{ name: "F1", gst_number: "08X" }], products: [{ name: "GOLD" }] }).Sheets["Instructions"];
    const lines = Object.keys(ws).filter((k) => !k.startsWith("!")).map((k) => getCellText(ws, k));
    expect(lines.some((t) => t.includes("SAMPLE-1"))).toBe(true);
    // The notes were written to one row, each over the one before.
    expect(lines.some((t) => t.startsWith("If a row doesn't have either"))).toBe(true);
  });

  it("says on its Instructions sheet that a line's Qty and Rate are in its product's unit (A-15)", () => {
    const ws = buildWorkbook({ businesses: [{ name: "F1", gst_number: "08X" }], products: [{ name: "GOLD" }] }).Sheets["Instructions"];
    const lines = Object.keys(ws).filter((k) => !k.startsWith("!")).map((k) => getCellText(ws, k));
    expect(lines.filter((t) => /gram|\/gm|\(gm\)/.test(t))).toEqual([]);
    expect(lines.some((t) => t.startsWith("6.  Qty") && t.includes("its product's unit"))).toBe(true);
    expect(lines.some((t) => t.startsWith("7.  Rate (₹ per unit)"))).toBe(true);
  });

  it("falls back gracefully when no businesses/products supplied", async () => {
    const wb = buildWorkbook({});
    
    expect(wb.SheetNames[0]).toBe("Instructions");
    expect(wb.SheetNames.length).toBeGreaterThan(1); // at least one fallback firm sheet
  });

  it("template has 9 column headers (7 required + optional Total and Payment)", async () => {
    const wb = buildWorkbook({
      businesses: [{ name: "F1", gst_number: "08X" }],
      products: [{ name: "GOLD" }],
    });
    
    const ws = wb.Sheets["F1 - OUT"];
    // Header row at row 6 (index 5)
    expect(getCellText(ws, "A6")).toBe("S.No.");
    expect(getCellText(ws, "B6")).toBe("Bill No.");
    expect(getCellText(ws, "C6")).toBe("Invoice Date");
    expect(getCellText(ws, "D6")).toBe("Party Name");
    expect(getCellText(ws, "E6")).toBe("GST Number");
    expect(getCellText(ws, "F6")).toBe("Commodity");
    // In each line's own unit, its product's (A-15): "Qty (gm)" and "Rate (₹/gm)" said grams for every line.
    expect(getCellText(ws, "G6")).toBe("Qty");
    expect(getCellText(ws, "H6")).toBe("Rate (₹ per unit)");
    expect(getCellText(ws, "I6")).toContain("Total Invoice Value");
    expect(getCellText(ws, "J6")).toContain("Payment");
    // Should NOT have a "GST Rate" or "HSN Code" column in the smart template
    expect(getCellText(ws, "K6")).toBe("");
  });
});
