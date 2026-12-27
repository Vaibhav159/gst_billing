/**
 * The bill page shows the buyer as the bill was made out to them (B-27): the customer's record shows them as they are
 * today, moved to Surat with a Gujarat GSTIN.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const { invoice } = vi.hoisted(() => ({
  invoice: {
    id: "1734", invoiceNumber: "30", invoice_date: "2026-04-01", customerId: "7", customerName: "Kavita Joshi & Sons",
    businessId: "14", businessName: "KIRAN GOLD HOUSE", type: "OUTWARD", isIGST: false,
    items: [{ productId: "line:1", productName: "Gold Chain", hsn: "711319", gstRate: 3, qty: 10, rate: 6000, unit: "gms",
      amount: 61800, cgst: 900, sgst: 900, igst: 0 }],
    subtotal: 60000, totalCGST: 900, totalSGST: 900, totalIGST: 0, totalTax: 1800, total: 61800,
    paymentMode: "cash", financialYear: "2026-27", createdAt: "", updatedAt: "", lineItemCount: 1,
    party: { name: "Kavita Joshi", address: "Old Bazaar, Jaipur", gst_number: "08AAAAA0000A1Z5", state_name: "RAJASTHAN" },
  },
}));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoice: () => ({ item: invoice, isLoading: false, candidates: [], refetch: vi.fn() }),
  useInvoices: () => ({ items: [], remove: vi.fn() }),
  useBusiness: () => ({ item: { id: "14", name: "KIRAN GOLD HOUSE" } }),
  useCustomer: () => ({ item: { id: "7", name: "Kavita Joshi & Sons", address: "New Road, Surat", gst_number: "24BBBBB0000B1Z5", mobile_number: "9829012345" } }),
  businessSlug: (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import InvoiceDetail from "./InvoiceDetail";

describe("InvoiceDetail's buyer (B-27)", () => {
  it("is the buyer as on the bill", () => {
    render(
      <MemoryRouter initialEntries={["/billing/invoice/1734"]}>
        <Routes><Route path="/billing/invoice/:id" element={<InvoiceDetail />} /></Routes>
      </MemoryRouter>,
    );
    const card = screen.getByText("To").closest("div.elevated-card") as HTMLElement;
    expect(card).toHaveTextContent("Kavita Joshi");
    expect(card).not.toHaveTextContent("Sons");
    expect(card).toHaveTextContent("08AAAAA0000A1Z5");
    expect(card).toHaveTextContent("Old Bazaar, Jaipur");
    expect(card).not.toHaveTextContent("Surat");
    // Sending goes to the buyer as they are now.
    expect(screen.getAllByRole("button", { name: /WhatsApp/ })[0]).toHaveTextContent("9829012345");
  });
});
