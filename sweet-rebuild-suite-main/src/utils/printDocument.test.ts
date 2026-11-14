import { describe, expect, it } from "vitest";
import { bankDetailRows, documentTitle, partyLabels, declarationText, invoiceQrText, withSignatureForPdf } from "./printDocument";

describe("purchase bills are not our tax invoices (audit B5)", () => {
  it("an outward invoice is a TAX INVOICE to a buyer", () => {
    expect(documentTitle({ type: "OUTWARD" })).toBe("TAX INVOICE");
    expect(partyLabels({ type: "OUTWARD" }).billTo).toBe("Buyer (Bill to)");
  });
  it("an inward bill is a PURCHASE RECORD from a supplier", () => {
    expect(documentTitle({ type: "INWARD" })).toBe("PURCHASE RECORD");
    expect(partyLabels({ type: "inward" }).billTo).toBe("Supplier (Bill from)");
    expect(declarationText({ type: "INWARD" })).toMatch(/not a tax invoice issued by us/);
  });
  it("a custom declaration still wins", () => {
    expect(declarationText({ type: "OUTWARD" }, "Goods once sold…")).toBe("Goods once sold…");
  });
});

describe("withSignatureForPdf (audit B9)", () => {
  it("uses the embedded base64 image, never a URL the renderer would have to fetch", () => {
    const biz = { id: 1, signature_image: "/media/sig.png", signature_image_base64: "data:image/png;base64,AAAA" };
    expect(withSignatureForPdf(biz).signature_image).toBe("data:image/png;base64,AAAA");
  });
  it("drops a raw URL when no base64 is available", () => {
    expect(withSignatureForPdf({ id: 1, signature_image: "/media/sig.png" }).signature_image).toBeNull();
  });
  it("survives a missing business", () => {
    expect(withSignatureForPdf(undefined).signature_image).toBeNull();
  });
});

describe("bankDetailRows: the firm's bank on a sales bill", () => {
  it("lists the bank, the account, and the branch with the IFSC, as Tally prints them", () => {
    expect(bankDetailRows({
      bank_name: "HDFC BANK", bank_account_number: "50100123456789", bank_ifsc_code: "HDFC0001234", bank_branch_name: "UDAIPUR MAIN",
    })).toEqual([["Bank Name", "HDFC BANK"], ["A/c No.", "50100123456789"], ["Branch & IFS Code", "UDAIPUR MAIN & HDFC0001234"]]);
  });
  it("leaves out what the firm hasn't filled in", () => {
    expect(bankDetailRows({ bank_name: " SBI ", bank_account_number: "  ", bank_ifsc_code: "SBIN0000123", bank_branch_name: null }))
      .toEqual([["Bank Name", "SBI"], ["Branch & IFS Code", "SBIN0000123"]]);
  });
  it("is empty for a firm with no bank details", () => {
    expect(bankDetailRows({})).toEqual([]);
  });
});

// Every print's QR code holds the same four things, which QR Verify reads (B-40): Bulk PDF's held JSON with the
// firm's name and no date.
describe("invoiceQrText, the one QR format", () => {
  const bill = { invoiceNumber: "KGH/2026-27/31", invoice_date: "2026-10-12", total: 150652.32 };

  it("is the bill's number, the firm's GSTIN, the date and the total", () => {
    expect(invoiceQrText(bill, { gst_number: "08AAGPL3375F1ZO" })).toBe("KGH/2026-27/31|08AAGPL3375F1ZO|2026-10-12|150652.32");
  });

  it("leaves the GSTIN out for a firm without one", () => {
    expect(invoiceQrText(bill, { gst_number: null })).toBe("KGH/2026-27/31||2026-10-12|150652.32");
    expect(invoiceQrText(bill, undefined)).toBe("KGH/2026-27/31||2026-10-12|150652.32");
  });
});
