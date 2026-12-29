/**
 * The print page with react-pdf's real renderer. react-pdf keeps one change-listener registry for every usePDF on a
 * page, so two of them re-rendered each other: picking a copy re-made the unchanged Original (greying out PDF,
 * WhatsApp and Share meanwhile), and the copies' instance, still without a document, threw on every load. Each
 * document must be made once per change, and nothing logged.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InvoicePrintTally from "./InvoicePrintTally";

// The data hooks hold what they fetched in state, so the stand-ins hand back the same objects on every render.
const { data } = vi.hoisted(() => ({
  data: {
    invoice: {
      item: {
        id: "1842", invoiceNumber: "30", invoice_date: "2026-10-07", type: "OUTWARD", businessId: "9", customerId: "190",
        items: [{
          productId: "line:1", productName: "Silver Utensils", hsn: "711411", qty: 520.614, unit: "gms",
          rate: 117, amount: 62739.2, gstRate: 3, cgst: 0, sgst: 0, igst: 1827.36,
        }],
        totalCGST: 0, totalSGST: 0, totalIGST: 1827.36, total: 62739.2,
      },
      isLoading: false,
    },
    businesses: {
      items: [{ id: "9", name: "MEERA ORNAMENTS", address: "12 Bazaar, Udaipur", gst_number: "08WWUFP9975S1ZN", state_name: "RAJASTHAN" }],
      isLoading: false,
    },
    customers: {
      items: [{ id: "190", name: "Kulkarni Jewellers", address: "8 Demo Road", gst_number: "27XTZPS7585P1ZB", state_name: "MAHARASHTRA" }],
      isLoading: false,
    },
  },
}));

// The browser build, as the shop's browsers load it: tests otherwise resolve react-pdf's Node build.
vi.mock("@react-pdf/renderer", () => import("../../node_modules/@react-pdf/renderer/lib/react-pdf.browser.js"));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoice: () => data.invoice,
  useBusinesses: () => data.businesses,
  // The page finds the bill's customer by id (B-08).
  useCustomer: (id?: string) => ({ item: data.customers.items.find((c) => c.id === id) ?? null, isLoading: false }),
}));
// jsdom has no canvas for the QR code; a bill without one prints the same.
vi.mock("qrcode", () => ({ default: { toDataURL: () => new Promise<string>(() => {}) } }));
// The page offers New bill to those who may make bills (B-22).
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true }) }));

let made = 0;
beforeEach(() => {
  made = 0;
  URL.createObjectURL = vi.fn(() => `blob:pdf-${++made}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => vi.restoreAllMocks());

describe("InvoicePrintTally, rendering real PDFs", () => {
  it("makes the Original once, and the copies picked once, logging nothing", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <MemoryRouter initialEntries={["/billing/invoice/1842/print"]}>
        <Routes><Route path="/billing/invoice/:id/print" element={<InvoicePrintTally />} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByTitle("Invoice PDF Preview", {}, { timeout: 20000 });
    await new Promise((r) => setTimeout(r, 1500));
    expect(made).toBe(1);

    fireEvent.change(screen.getByLabelText("Print copy"), { target: { value: "all" } });
    await waitFor(() => expect(made).toBeGreaterThanOrEqual(2), { timeout: 20000 });
    await new Promise((r) => setTimeout(r, 1500));
    expect(made).toBe(2);
    expect(screen.getByRole("button", { name: "PDF" })).toBeEnabled();
    expect(errors).not.toHaveBeenCalled();
  }, 60000);
});
