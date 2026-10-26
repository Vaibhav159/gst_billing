/**
 * The bill page names the tax a bill stores (B-39): the GST type row read the prediction from the party, which stayed
 * stale for an hour after the party changed, and the mismatch note told the shop to run a server command.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const { bill } = vi.hoisted(() => ({
  // CGST + SGST stored on a supply the party data now calls inter-state: a dealer registered in another State.
  bill: { invoice: {
    id: "1734", invoiceNumber: "30", invoice_date: "2026-04-01", customerId: "7", customerName: "Kavita Joshi",
    businessId: "14", businessName: "KIRAN GOLD HOUSE", type: "OUTWARD", isIGST: true, placeOfSupply: "",
    party: { name: "Kavita Joshi", address: "", gst_number: "27AAAAA0000A1Z5", state_name: "MAHARASHTRA" },
    items: [{ productId: "line:1", productName: "Gold Chain", hsn: "711319", gstRate: 3, qty: 10, rate: 6000, unit: "gms",
      amount: 61800, cgst: 900, sgst: 900, igst: 0 }],
    subtotal: 60000, totalCGST: 900, totalSGST: 900, totalIGST: 0, totalTax: 1800, total: 61800,
    paymentMode: "cash", financialYear: "2026-27", createdAt: "", updatedAt: "", lineItemCount: 1,
  } as Record<string, unknown> },
}));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoice: () => ({ item: bill.invoice, isLoading: false, candidates: [], refetch: vi.fn() }),
  useInvoices: () => ({ items: [], remove: vi.fn() }),
  useBusiness: () => ({ item: { id: "14", name: "KIRAN GOLD HOUSE" } }),
  useCustomer: () => ({ item: { id: "7", name: "Kavita Joshi", mobile_number: "" } }),
  businessSlug: (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import InvoiceDetail from "./InvoiceDetail";

function renderBill() {
  render(
    <MemoryRouter initialEntries={["/billing/invoice/1734"]}>
      <Routes><Route path="/billing/invoice/:id" element={<InvoiceDetail />} /></Routes>
    </MemoryRouter>,
  );
}

describe("InvoiceDetail's GST type (B-39)", () => {
  it("names the tax the bill stores, and words the mismatch for the shop", () => {
    renderBill();
    expect(screen.getByText("GST Type").nextElementSibling).toHaveTextContent("CGST/SGST (Intrastate)");
    expect(screen.getByText(/This bill charges CGST \+ SGST, but it's an inter-state supply, which takes IGST\./)).toBeInTheDocument();
    // The buyer's details first (review of B-27): a later edit to the customer can change them, and the repair
    // would then change the tax of a bill already issued.
    expect(screen.getByText(/Check the buyer's GSTIN and State on this bill first: an edit to the customer can change them\. If they're right, ask for the tax-head repair \(fix_tax_heads\) to be run on the server/)).toBeInTheDocument();
    expect(screen.queryByText(/manage\.py/)).toBeNull();
  });

  it("asks for the place of supply when the bill can't say where the goods went (review of G8, M7)", () => {
    // A walk-in from another State, with no place recorded: CGST + SGST is right at the counter, IGST if the goods
    // were sent. The repair lists such a bill and moves nothing, so the note pointed the shop at it for nothing.
    const was = bill.invoice;
    bill.invoice = { ...was, party: { name: "Kavita Joshi", address: "", gst_number: "", state_name: "MAHARASHTRA" } };
    try {
      renderBill();
      expect(screen.getByText(/This bill charges CGST \+ SGST to a buyer from another State, and records no place of supply: right if they bought at the counter, IGST if the goods were sent to them\. Edit the bill and set its place of supply: its tax follows\./)).toBeInTheDocument();
      expect(screen.queryByText(/fix_tax_heads/)).toBeNull();
    } finally {
      bill.invoice = was;
    }
  });
});
