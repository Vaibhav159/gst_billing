/**
 * PDF file names (UX2). Every PDF was saved as "<invoice number>.pdf", and
 * invoice #1 exists in all three firms and in every year: a ZIP of #1 from
 * three firms held a single 1.pdf while the toast said "3 PDFs downloaded".
 */
import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";

vi.mock("@react-pdf/renderer", () => ({
  pdf: (element: { props: { invoice: { invoiceNumber: string; businessId: string } } }) => ({
    toBlob: async () => {
      if (element.props.invoice.businessId === "broken") throw new Error("render failed");
      return new Blob([`%PDF ${element.props.invoice.businessId}/${element.props.invoice.invoiceNumber}`]);
    },
  }),
}));
vi.mock("@/components/TallyInvoicePDF", () => ({ default: () => null }));
vi.mock("qrcode", () => ({ default: { toDataURL: async () => "data:image/png;base64," } }));

import { generateBulkPDFZip } from "./generateBulkPDF";
import { fyOf, invoicePdfName, uniqueNames, zipResultToast, exportFileName, exportKind } from "./pdfFileName";
import { zipPdfs } from "./zipPdfs";

const firms = [
  { id: "12", name: "AARAV JEWELLERS (SANDBOX)", invoice_prefix: "" },
  { id: "13", name: "MEERA ORNAMENTS (SANDBOX)", invoice_prefix: "" },
  { id: "14", name: "KIRAN GOLD HOUSE (SANDBOX)", invoice_prefix: "" },
];
const invoiceOne = (businessId: string, businessName: string) => ({
  id: `inv-${businessId}`, invoiceNumber: "1", invoice_date: "2026-04-01", businessId, businessName, customerId: "7",
  customerName: "Ramesh Soni", total: 103, items: [],
}) as any;
const numberOnes = firms.map((f) => invoiceOne(f.id, f.name));

const filesIn = async (zip: Blob) => Object.keys((await JSZip.loadAsync(zip)).files).sort();

describe("invoicePdfName — the party, the number, the firm and the year (the user's pick, 29 Nov 2026)", () => {
  const lodha = { name: "LODHA JEWELLERS", invoice_prefix: "LODHA" };
  const kiran = { name: "KIRAN JEWELLERS", invoice_prefix: "KIRAN" };
  const sale = (customerName: string, invoiceNumber: string, invoice_date: string) => ({ customerName, invoiceNumber, invoice_date });

  it("names the four bills of the user's sample Customer_Number_Firm_Year", () => {
    expect([
      invoicePdfName(sale("Ramesh Soni", "30", "2026-05-01"), lodha),
      invoicePdfName(sale("Ramesh Soni", "41", "2026-06-12"), lodha),
      invoicePdfName(sale("Sunita Jain", "31", "2026-05-02"), lodha),
      invoicePdfName(sale("Sunita Jain", "30", "2026-02-10"), kiran),
    ]).toEqual([
      "Ramesh-Soni_30_LODHA_2026-27.pdf",
      "Ramesh-Soni_41_LODHA_2026-27.pdf",
      "Sunita-Jain_31_LODHA_2026-27.pdf",
      "Sunita-Jain_30_KIRAN_2025-26.pdf",
    ]);
  });

  it("names the party the PDF is made out to: the caller's, else the bill's own copy (B-27), else its customer's name", () => {
    // Renamed since the bill was made: the bill keeps the name it was made out to.
    const renamed = { ...sale("Ramesh Soni & Sons", "30", "2026-05-01"), party: { name: "Ramesh Soni" } };
    expect(invoicePdfName(renamed, lodha)).toBe("Ramesh-Soni_30_LODHA_2026-27.pdf");
    // The caller's party (billedTo: the bill's copy over the record) comes first.
    expect(invoicePdfName({ invoiceNumber: "30", invoice_date: "2026-05-01" }, lodha, { party: { name: "Ramesh Soni" } }))
      .toBe("Ramesh-Soni_30_LODHA_2026-27.pdf");
    // A copy with no name gives way to the customer's name.
    expect(invoicePdfName({ ...sale("Ramesh Soni", "30", "2026-05-01"), party: { name: "" } }, lodha, { party: { name: "" } }))
      .toBe("Ramesh-Soni_30_LODHA_2026-27.pdf");
  });

  it("leaves the party out when the bill names none: no 'undefined', no leading '_'", () => {
    expect(invoicePdfName({ invoiceNumber: "30", invoice_date: "2026-05-01" }, lodha)).toBe("30_LODHA_2026-27.pdf");
    expect(invoicePdfName(sale("— / —", "30", "2026-05-01"), lodha, { party: null })).toBe("30_LODHA_2026-27.pdf");
  });

  it("tells #30 of one year from #30 of the next", () => {
    const firm = { name: "LODHA JEWELLERS" };
    expect(invoicePdfName(sale("Ramesh Soni", "30", "2026-03-31"), firm)).toBe("Ramesh-Soni_30_LODHA-JEWELLERS_2025-26.pdf");
    expect(invoicePdfName(sale("Ramesh Soni", "30", "2026-04-01"), firm)).toBe("Ramesh-Soni_30_LODHA-JEWELLERS_2026-27.pdf");
  });

  it("uses the firm's invoice prefix when it has one; a number that says it all stands with the party alone", () => {
    const firm = { name: "SHREE GANESH JEWELLERS", invoice_prefix: "SGJ" };
    expect(invoicePdfName(sale("Ramesh Soni", "108", "2026-05-01"), firm)).toBe("Ramesh-Soni_108_SGJ_2026-27.pdf");
    expect(invoicePdfName(sale("Ramesh Soni", "SGJ/2026-27/108", "2026-05-01"), firm)).toBe("Ramesh-Soni_SGJ-2026-27-108.pdf");
    expect(invoicePdfName({ invoiceNumber: "SGJ/2026-27/108", invoice_date: "2026-05-01" }, firm)).toBe("SGJ-2026-27-108.pdf");
  });

  it("names a purchase by its supplier, as on the bill", () => {
    // Bulk PDF's "Inward (Purchases)" rows: the supplier is the bill's party (customerName, and its own copy).
    const purchase = { type: "INWARD", customerName: "Shree Bullion", party: { name: "SHREE BULLION LLP" }, invoiceNumber: "SB/101", invoice_date: "2026-05-01" };
    expect(invoicePdfName(purchase, lodha)).toBe("SHREE-BULLION-LLP_SB-101_LODHA_2026-27.pdf");
  });

  it("names a challan or credit note the same way, its number keeping DC/ or CN/; a practice bill by its number alone", () => {
    const firm = { name: "KIRAN JEWELLERS" };
    expect(invoicePdfName(sale("Sona Ornaments", "DC/2026-27/14", "2026-11-18"), firm, { kind: "challan" }))
      .toBe("Sona-Ornaments_DC-2026-27-14_KIRAN-JEWELLERS_2026-27.pdf");
    expect(invoicePdfName(sale("Sona Ornaments", "CN/2026-27/3", "2026-11-20"), firm, { kind: "credit_note" }))
      .toBe("Sona-Ornaments_CN-2026-27-3_KIRAN-JEWELLERS_2026-27.pdf");
    expect(invoicePdfName(sale("Ramesh Soni", "PRACTICE-3", "2026-11-20"), firm, { kind: "practice", party: { name: "Ramesh Soni" } }))
      .toBe("PRACTICE-3.pdf");
  });

  it("cuts a long name at 40, with no '-' left at the cut", () => {
    expect(invoicePdfName(sale("Shree Mahalaxmi Gold and Silver Jewelry Co", "30", "2026-05-01"), lodha))
      .toBe("Shree-Mahalaxmi-Gold-and-Silver-Jewelry_30_LODHA_2026-27.pdf");
  });

  it("keeps a name in another script whole, its vowel signs and viramas included (M1)", () => {
    expect(invoicePdfName(sale("रमेश सोनी", "30", "2026-05-01"), lodha)).toBe("रमेश-सोनी_30_LODHA_2026-27.pdf");
    // Matras and the virama are combining marks: dropping them made "लोढ़ा ज्वेलर्स" into "ल-ढ-ज-व-लर-स".
    const name = "लोढ़ा ज्वेलर्स";
    expect(invoicePdfName({ invoiceNumber: "30", invoice_date: "2026-05-01" }, { name }))
      .toBe(`30_${name.replace(" ", "-")}_2026-27.pdf`);
  });

  // The scoped review's PN-1: an emoji is left out of the PDF, and its selector or keycap stayed in the name; a joiner
  // split a word with "-".
  it("leaves out what the PDF doesn't show: an emoji's selector or keycap, and a joiner", () => {
    expect(invoicePdfName(sale("Ramesh Soni ❤️", "30", "2026-05-01"), lodha)).toBe("Ramesh-Soni_30_LODHA_2026-27.pdf");
    expect(invoicePdfName(sale("Shop 1️⃣", "30", "2026-05-01"), lodha)).toBe("Shop-1_30_LODHA_2026-27.pdf");
    expect(invoicePdfName(sale("क्\u200Dष Jewellers", "30", "2026-05-01"), lodha)).toBe("क्ष-Jewellers_30_LODHA_2026-27.pdf");
  });

  // PN-2: the cut counted UTF-16 units: it split a conjunct ("श्री" to "श्") and could halve a surrogate pair, which a
  // ZIP writes as broken UTF-8. Inside a word, it goes back to the word's start; a word longer than 40, by character.
  it("never cuts inside a word or a character", () => {
    expect(invoicePdfName(sale("Shree Mahalaxmi Gold and Silver Jewel श्री", "30", "2026-05-01"), lodha))
      .toBe("Shree-Mahalaxmi-Gold-and-Silver-Jewel_30_LODHA_2026-27.pdf");
    expect(invoicePdfName(sale("श्री महालक्ष्मी गोल्ड एंड सिल्वर ज्वेलर्स प्राइवेट लिमिटेड", "30", "2026-05-01"), lodha))
      .toBe("श्री-महालक्ष्मी-गोल्ड-एंड-सिल्वर_30_LODHA_2026-27.pdf");
    expect(invoicePdfName(sale(`${"A".repeat(39)}𝐑x`, "30", "2026-05-01"), lodha)).toBe(`${"A".repeat(39)}_30_LODHA_2026-27.pdf`);
  });

  // PN-3: "_" parts the name's pieces, so a party's own is a space.
  it("keeps a party's own '_' from looking like a part of the name", () => {
    expect(invoicePdfName(sale("_Ramesh_Soni_", "30", "2026-05-01"), lodha)).toBe("Ramesh-Soni_30_LODHA_2026-27.pdf");
    expect(invoicePdfName(sale("___", "30", "2026-05-01"), lodha)).toBe("30_LODHA_2026-27.pdf");
  });

  // PN-5: a supplier's number that starts with our prefix and holds the year is the supplier's, not ours.
  it("keeps our firm and year on a purchase whose number looks like ours", () => {
    const sj = { name: "SHREE JEWELLERS", invoice_prefix: "SJ" };
    expect(invoicePdfName({ type: "INWARD", customerName: "SJ Gold", invoiceNumber: "SJ/2026-27/55", invoice_date: "2026-05-01" }, sj))
      .toBe("SJ-Gold_SJ-2026-27-55_SJ_2026-27.pdf");
  });

  it("falls back to the bill's own firm name, and is safe on every file system", () => {
    expect(invoicePdfName({ invoiceNumber: 'A/B:C*1?"<>|', invoice_date: "2026-05-01", businessName: "M/S. SHREE: LODHA", customerName: 'R/S: "Soni" <Jaipur>' }))
      .toBe("R-S-Soni-Jaipur_A-B-C-1_M-S.-SHREE-LODHA_2026-27.pdf");
  });

  it("gives #1 of three firms three different names", () => {
    const names = numberOnes.map((inv, i) => invoicePdfName(inv, firms[i]));
    expect(names).toEqual([
      "Ramesh-Soni_1_AARAV-JEWELLERS-SANDBOX_2026-27.pdf",
      "Ramesh-Soni_1_MEERA-ORNAMENTS-SANDBOX_2026-27.pdf",
      "Ramesh-Soni_1_KIRAN-GOLD-HOUSE-SANDBOX_2026-27.pdf",
    ]);
  });

  it("reads the financial year off the date string, April to March", () => {
    expect([fyOf("2026-04-01"), fyOf("2027-03-31"), fyOf("2025-12-31"), fyOf("")]).toEqual(["2026-27", "2026-27", "2025-26", ""]);
  });
});

describe("a ZIP never drops a PDF under another's name (UX2)", () => {
  it("suffixes a clash, ignoring case as Windows and macOS do", () => {
    const unique = uniqueNames();
    expect(["A_1.pdf", "a_1.pdf", "A_1.pdf", "B.pdf"].map(unique)).toEqual(["A_1.pdf", "a_1-2.pdf", "A_1-3.pdf", "B.pdf"]);
  });

  it("writes every file and counts what it wrote", async () => {
    // One supplier's two bills can both be numbered 1 in the same firm and year.
    const same = invoicePdfName(invoiceOne("12", firms[0].name), firms[0]);
    const { zip, written } = await zipPdfs([same, same, "other.pdf"].map((name) => ({ name, blob: new Blob(["%PDF"]) })));
    expect(written).toBe(3);
    expect(await filesIn(zip)).toEqual(["Ramesh-Soni_1_AARAV-JEWELLERS-SANDBOX_2026-27-2.pdf", "Ramesh-Soni_1_AARAV-JEWELLERS-SANDBOX_2026-27.pdf", "other.pdf"]);
  });

  it("the toast says how many PDFs the ZIP holds, and is an error when it holds fewer than were picked", () => {
    expect(zipResultToast(3, 3)).toEqual({ title: "Download Complete", description: "3 PDFs downloaded as ZIP." });
    expect(zipResultToast(2, 3, ["7"])).toEqual({ title: "Some PDFs are missing",
      description: "The ZIP holds 2 of 3 PDFs; couldn't make #7.", variant: "destructive" });
  });
});

describe("generateBulkPDFZip — the customer page's Download All (UX2)", () => {
  it("zips #1 of three firms as three files and reports three", async () => {
    const result = await generateBulkPDFZip(numberOnes, firms, []);
    expect(result.written).toBe(3);
    expect(result.failed).toEqual([]);
    expect(await filesIn(result.blob)).toEqual([
      "Ramesh-Soni_1_AARAV-JEWELLERS-SANDBOX_2026-27.pdf",
      "Ramesh-Soni_1_KIRAN-GOLD-HOUSE-SANDBOX_2026-27.pdf",
      "Ramesh-Soni_1_MEERA-ORNAMENTS-SANDBOX_2026-27.pdf",
    ]);
  });

  it("names each PDF for the party it is made out to, as the bill's own download is, and a clash still gets -2", async () => {
    // A bill without its own name: the party is the customer's record, as printed on the PDF.
    const bare = { ...invoiceOne("12", firms[0].name), customerName: "" };
    const result = await generateBulkPDFZip([bare, { ...bare, id: "inv-12b" }], firms, [{ id: "7", name: "LOCAL BUYER" }]);
    expect(result.written).toBe(2);
    expect(await filesIn(result.blob)).toEqual([
      "LOCAL-BUYER_1_AARAV-JEWELLERS-SANDBOX_2026-27-2.pdf",
      "LOCAL-BUYER_1_AARAV-JEWELLERS-SANDBOX_2026-27.pdf",
    ]);
  });

  it("names a PDF it could not make instead of counting it", async () => {
    const result = await generateBulkPDFZip([...numberOnes, invoiceOne("broken", "BROKEN FIRM")], firms, []);
    expect(result.written).toBe(3);
    expect(result.failed).toEqual(["1"]);
  });
});

describe("exportFileName (C-17)", () => {
  it("names the firm, the period and what the file is", () => {
    expect(exportFileName("KIRAN GOLD HOUSE", "2026-09-01", "2026-09-30", "GST-report", "xlsx")).toBe("KIRAN-GOLD-HOUSE_Sep-2026_GST-report.xlsx");
  });

  it("calls a whole year by its FY, and any other range by its days", () => {
    expect(exportFileName("KIRAN GOLD HOUSE", "2026-04-01", "2027-03-31", "report", "csv")).toBe("KIRAN-GOLD-HOUSE_FY2026-27_report.csv");
    expect(exportFileName("KIRAN GOLD HOUSE", "2026-09-01", "2026-09-15", "report", "csv")).toBe("KIRAN-GOLD-HOUSE_01-Sep-2026_to_15-Sep-2026_report.csv");
    // February of a leap year ends on the 29th.
    expect(exportFileName("KIRAN", "2028-02-01", "2028-02-29", "report", "csv")).toBe("KIRAN_Feb-2028_report.csv");
  });

  it("names a single day once (review S-2)", () => {
    expect(exportFileName("KIRAN GOLD HOUSE", "2026-09-14", "2026-09-14", "invoice-PDFs", "zip")).toBe("KIRAN-GOLD-HOUSE_14-Sep-2026_invoice-PDFs.zip");
  });

  it("says ALL-FIRMS for all, and keeps a firm's / out of the name", () => {
    expect(exportFileName(null, "2026-09-01", "2026-09-30", "GST-summary", "csv")).toBe("ALL-FIRMS_Sep-2026_GST-summary.csv");
    expect(exportFileName("M/S AARAV JEWELLERS", "2026-09-01", "2026-09-30", "GST-summary", "csv")).toBe("M-S-AARAV-JEWELLERS_Sep-2026_GST-summary.csv");
  });
});

describe("exportFileName for a list of every year, and what a download holds (P1-b)", () => {
  it("calls every year All-years", () => {
    expect(exportFileName(null, undefined, undefined, "invoices", "csv")).toBe("ALL-FIRMS_All-years_invoices.csv");
    expect(exportFileName("KIRAN GOLD HOUSE", "", "", "GST-invoices", "xlsx")).toBe("KIRAN-GOLD-HOUSE_All-years_GST-invoices.xlsx");
  });

  it("says when a download holds only sales or only purchases", () => {
    expect(exportKind("invoice-PDFs", "OUTWARD")).toBe("invoice-PDFs-sales");
    expect(exportKind("invoice-PDFs", "INWARD")).toBe("invoice-PDFs-purchases");
    expect(exportKind("invoice-PDFs", "all")).toBe("invoice-PDFs");
    expect(exportKind("invoice-PDFs")).toBe("invoice-PDFs");
  });
});
