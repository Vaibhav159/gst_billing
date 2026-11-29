/**
 * Bulk PDF's row ticks: 44 px to tap around the 16 px box, drawn as before, and a name (D-25). IconButton's 44×44 box
 * would widen the first column and make every row 24 px taller, so the tick gets an invisible ::after, 14 px each side
 * inside the cell's 20 px padding. Its name carries the firm too: three firms' bill 1 were all "Select 1" (review);
 * it reads "Select invoice …", as the invoice list's ticks do (review 2, S-1).
 * jsdom lays nothing out, so this checks the classes.
 */
import type { ReactElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BulkPDF from "./BulkPDF";

const { data } = vi.hoisted(() => ({
  // The data hooks hold what they fetched in state, so the stand-ins hand back the same objects on every render.
  data: {
    bill: {
      id: "9", invoiceNumber: "KGH/2026-27/31", invoice_date: "2026-07-15", type: "OUTWARD", businessId: "1", businessName: "KIRAN GOLD HOUSE",
      customerId: "5", customerName: "LOCAL BUYER", total: 10300, items: [], financialYear: "2026-27",
    },
    businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }] },
    customers: { items: [{ id: "5", name: "LOCAL BUYER" }] },
  },
}));

vi.mock("@react-pdf/renderer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@react-pdf/renderer")>()),
  BlobProvider: (_: { document: ReactElement }) => null,
}));
vi.mock("qrcode", () => ({ default: { toDataURL: () => Promise.resolve("data:image/png;base64,AAAA") } }));
vi.mock("@/utils/pdfInvoices", () => ({ fyInvoicesForPdf: () => Promise.resolve([data.bill]) }));
vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useBusinesses: () => data.businesses,
  useCustomers: () => data.customers,
}));

beforeEach(() => localStorage.setItem("gst_access_token", "token"));
afterEach(() => localStorage.clear());

describe("Bulk PDF's row ticks (D-25)", () => {
  it("have 44 px to tap and say which bill they pick", async () => {
    render(<MemoryRouter><BulkPDF /></MemoryRouter>);
    const tick = await screen.findByRole("checkbox", { name: "Select invoice KGH/2026-27/31, KIRAN GOLD HOUSE" });
    expect(tick).toHaveClass("relative", "after:absolute", "after:-inset-[14px]");
    expect(tick).toHaveAttribute("aria-checked", "false");
    fireEvent.click(tick);
    expect(tick).toHaveAttribute("aria-checked", "true");
  });
});
