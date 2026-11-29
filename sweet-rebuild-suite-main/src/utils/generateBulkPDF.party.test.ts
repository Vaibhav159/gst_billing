/**
 * The customer page's Download All prints each bill's buyer as on the bill (review of B-27), as the print page and
 * the bulk-PDF page do: it printed the record as it is today, a buyer since moved to Surat on a Jaipur bill.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const { printedTo, qrTexts } = vi.hoisted(() => ({ printedTo: [] as Record<string, unknown>[], qrTexts: [] as string[] }));
vi.mock("@react-pdf/renderer", () => ({
  pdf: (element: { props: { customer: Record<string, unknown> } }) => {
    printedTo.push(element.props.customer);
    return { toBlob: async () => new Blob(["%PDF"]) };
  },
}));
vi.mock("@/components/TallyInvoicePDF", () => ({ default: () => null }));
vi.mock("qrcode", () => ({ default: { toDataURL: async (text: string) => { qrTexts.push(text); return "data:image/png;base64,"; } } }));

import { generateBulkPDFZip } from "./generateBulkPDF";

const firms = [{ id: "1", name: "KIRAN GOLD HOUSE" }];
const record = { id: "5", name: "LOCAL BUYER", address: "New Road, Surat", state_name: "GUJARAT", mobile_number: "9829012345" };
const bill = (extra = {}) => ({
  id: "9", invoiceNumber: "31", invoice_date: "2026-07-15", businessId: "1", customerId: "5", total: 10300, items: [], ...extra,
}) as never;

afterEach(() => { printedTo.length = 0; qrTexts.length = 0; });

describe("Download All's buyer (B-27)", () => {
  it("prints each bill's buyer as on the bill, with the record's other details", async () => {
    const party = { name: "LOCAL BUYER", address: "Old Bazaar, Jaipur", gst_number: "", state_name: "RAJASTHAN" };
    await generateBulkPDFZip([bill({ party })], firms, [record]);
    expect(printedTo[0]).toMatchObject({ address: "Old Bazaar, Jaipur", state_name: "RAJASTHAN", mobile_number: "9829012345" });
  });

  it("prints the record for a bill without the copy, and nothing for a buyer it can't find", async () => {
    await generateBulkPDFZip([bill(), bill({ customerId: "404" })], firms, [record]);
    expect(printedTo).toEqual([record, {}]);
  });
});

describe("Download All's QR codes (B-40)", () => {
  it("hold what the print page's do: number|GSTIN|date|total", async () => {
    await generateBulkPDFZip([bill()], [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }], [record]);
    expect(qrTexts).toEqual(["31|08AAGPL3375F1ZO|2026-07-15|10300"]);
  });
});
