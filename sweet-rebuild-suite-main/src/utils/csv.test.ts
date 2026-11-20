import { describe, it, expect, vi } from "vitest";
import { csvCell, downloadCSV, fileText, toCSV } from "./csv";

describe("csvCell", () => {
  it("returns plain string as-is", () => {
    expect(csvCell("hello")).toBe("hello");
  });

  it("wraps string with commas in quotes", () => {
    expect(csvCell("hello, world")).toBe('"hello, world"');
  });

  it("escapes double quotes inside value", () => {
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
  });

  it("wraps string with newlines in quotes", () => {
    expect(csvCell("line1\nline2")).toBe('"line1\nline2"');
  });

  it("wraps a bare carriage return too, which ends a spreadsheet's row (review of G7, round 2)", () => {
    // Bare, the row ended at the return and the next began with a live formula.
    expect(csvCell("Bulk Print\r=HYPERLINK(F3)")).toBe('"Bulk Print\r=HYPERLINK(F3)"');
    expect(csvCell("\r=1+2")).toBe(`"'\r=1+2"`);
  });

  it("handles numbers", () => {
    expect(csvCell(42)).toBe("42");
  });

  it("handles null and undefined", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
  });

  it("handles zero", () => {
    expect(csvCell(0)).toBe("0");
  });
});

describe("toCSV", () => {
  it("converts simple rows to CSV", () => {
    const result = toCSV([["a", "b"], ["1", "2"]]);
    expect(result).toBe("a,b\n1,2");
  });

  it("escapes values with commas", () => {
    const result = toCSV([["Name", "Address"], ["John", "123, Main St"]]);
    expect(result).toBe('Name,Address\nJohn,"123, Main St"');
  });

  it("handles empty rows", () => {
    expect(toCSV([])).toBe("");
  });

  it("handles mixed types", () => {
    const result = toCSV([["Item", "Qty", "Rate"], ["Gold", 5.25, 6500]]);
    expect(result).toBe("Item,Qty,Rate\nGold,5.25,6500");
  });
});

describe("CSV safety (B-43)", () => {
  it("keeps a cell from being read as a formula", () => {
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("+91 98290 12345")).toBe("'+91 98290 12345");
    expect(csvCell("\t=1")).toBe("'\t=1");
    expect(csvCell('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
  });

  it("leaves numbers as numbers, negative ones too", () => {
    expect(csvCell(-500)).toBe("-500");
    expect(csvCell("-500.25")).toBe("-500.25");
  });

  it("downloads with a UTF-8 mark first, so Excel reads ₹ and Hindi names", async () => {
    let saved: Blob | undefined;
    URL.createObjectURL = vi.fn((blob: Blob) => { saved = blob; return "blob:1"; });
    URL.revokeObjectURL = vi.fn();
    downloadCSV("Name\nराम ₹", "x.csv");
    const bytes = await new Promise<Uint8Array>((done) => {
      const reader = new FileReader();
      reader.onload = () => done(new Uint8Array(reader.result as ArrayBuffer));
      reader.readAsArrayBuffer(saved!);
    });
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });
});

describe("fileText: a text file as Excel saves one (review of P2-G3b, M-3)", () => {
  const bytes = (...parts: (string | number)[]) =>
    Uint8Array.from(parts.flatMap((part) => (typeof part === "string" ? [...new TextEncoder().encode(part)] : [part]))).buffer;

  it("reads UTF-8, its byte-order mark dropped", () => {
    expect(fileText(bytes(0xef, 0xbb, 0xbf, "राम ज्वेलर्स, Shop 4 – Market Road"))).toBe("राम ज्वेलर्स, Shop 4 – Market Road");
  });

  it("reads a file that isn't UTF-8 as Windows-1252, Excel's plain CSV on Windows", () => {
    expect(fileText(bytes("Caf", 0xe9, ", Shop 4 ", 0x96, " Market Road"))).toBe("Café, Shop 4 – Market Road");
  });

  it("reads UTF-16 by its byte-order mark, either way round, the mark dropped (review of P2-G3b, S-4)", () => {
    // Excel's "Unicode Text": read as Windows-1252, it gave "No Invoices Found".
    const utf16 = (text: string, bigEnd: boolean) => Uint8Array.from([bigEnd ? 0xfe : 0xff, bigEnd ? 0xff : 0xfe,
      ...[...text].flatMap((ch) => { const c = ch.charCodeAt(0); return bigEnd ? [c >> 8, c & 255] : [c & 255, c >> 8]; })]).buffer;
    expect(fileText(utf16("Bill No.\tराम", false))).toBe("Bill No.\tराम");
    expect(fileText(utf16("Bill No.\tराम", true))).toBe("Bill No.\tराम");
  });
});
