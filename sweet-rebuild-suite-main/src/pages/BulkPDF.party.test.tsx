/**
 * Bulk PDF prints each bill's buyer as on the bill (B-27), not the record as it is today.
 */
import type { ReactElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BulkPDF from "./BulkPDF";

const { printedTo, qrTexts, data } = vi.hoisted(() => ({
  printedTo: [] as Record<string, unknown>[],
  // What each bill's QR code holds.
  qrTexts: [] as string[],
  // The data hooks hold what they fetched in state, so the stand-ins hand back the same objects on every render.
  data: {
    bill: {
      id: "9", invoiceNumber: "31", invoice_date: "2026-07-15", type: "OUTWARD", businessId: "1", customerId: "5",
      customerName: "LOCAL BUYER", total: 10300, items: [], financialYear: "2026-27",
      party: { name: "LOCAL BUYER", address: "Old Bazaar, Jaipur", gst_number: "", state_name: "RAJASTHAN" },
    },
    businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }] },
    customers: { items: [{ id: "5", name: "LOCAL BUYER", address: "New Road, Surat", state_name: "GUJARAT" }] },
  },
}));

vi.mock("@react-pdf/renderer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@react-pdf/renderer")>()),
  BlobProvider: ({ document }: { document: ReactElement<{ customer: Record<string, unknown> }> }) => {
    printedTo.push(document.props.customer);
    return null;
  },
}));
vi.mock("qrcode", () => ({
  default: { toDataURL: (text: string) => { qrTexts.push(text); return Promise.resolve("data:image/png;base64,AAAA"); } },
}));
vi.mock("@/utils/pdfInvoices", () => ({ fyInvoicesForPdf: () => Promise.resolve([data.bill]) }));
vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useBusinesses: () => data.businesses,
  useCustomers: () => data.customers,
}));

beforeEach(() => { printedTo.length = 0; qrTexts.length = 0; localStorage.setItem("gst_access_token", "token"); });
afterEach(() => localStorage.clear());

describe("BulkPDF's buyer (B-27)", () => {
  it("prints each bill's buyer as on the bill", async () => {
    render(<MemoryRouter><BulkPDF /></MemoryRouter>);
    const download = await screen.findByRole("button", { name: /Download/ });
    await waitFor(() => expect(download).toBeEnabled());
    fireEvent.click(download);
    await waitFor(() => expect(printedTo.length).toBeGreaterThan(0));
    expect(printedTo[0]).toMatchObject({ address: "Old Bazaar, Jaipur", state_name: "RAJASTHAN" });
  });
});

describe("BulkPDF's QR code (B-40)", () => {
  // It held JSON with the firm's name and no date, where every other print holds number|GSTIN|date|total.
  it("holds what the print page's does", async () => {
    render(<MemoryRouter><BulkPDF /></MemoryRouter>);
    const download = await screen.findByRole("button", { name: /Download/ });
    await waitFor(() => expect(download).toBeEnabled());
    fireEvent.click(download);
    await waitFor(() => expect(qrTexts.length).toBeGreaterThan(0));
    expect(qrTexts[0]).toBe("31|08AAGPL3375F1ZO|2026-07-15|10300");
  });
});
