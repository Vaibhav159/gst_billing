/**
 * The bill page lists five of the buyer's other bills, and asks for six (B-24): one may be the bill on screen. It
 * asked for 50. The bill list's own hook runs, with only @/utils/api stood in for.
 */
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoice, get } = vi.hoisted(() => {
  const row = (id: number) => ({
    id, invoice_number: `KGH/2026-27/${id}`, invoice_date: "2026-09-01", customer: 7, customer_name: "Kavita Joshi", business: 14,
    business_name: "KIRAN GOLD HOUSE", type_of_invoice: "outward", total_amount: "61800.00", line_item_count: 1,
  });
  return {
    invoice: {
      id: "1734", invoiceNumber: "KGH/2026-27/1734", invoice_date: "2026-09-01", customerId: "7", customerName: "Kavita Joshi",
      businessId: "14", businessName: "KIRAN GOLD HOUSE", type: "OUTWARD", isIGST: false,
      items: [{ productId: "line:1", productName: "Gold Chain", hsn: "711319", gstRate: 3, qty: 10, rate: 6000, unit: "gms",
        amount: 61800, cgst: 900, sgst: 900, igst: 0 }],
      subtotal: 60000, totalCGST: 900, totalSGST: 900, totalIGST: 0, totalTax: 1800, total: 61800,
      paymentMode: "cash", financialYear: "2026-27", createdAt: "", updatedAt: "", lineItemCount: 1,
    },
    // The buyer's newest six, this bill among them.
    get: vi.fn((url: string) => Promise.resolve({ data: url.startsWith("invoices/?")
      ? { results: [1740, 1734, 1731, 1720, 1712, 1700].map(row), next: null, count: 9 } : {} })),
  };
});

vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useInvoice: () => ({ item: invoice, isLoading: false, candidates: [], refetch: vi.fn() }),
  useBusiness: () => ({ item: { id: "14", name: "KIRAN GOLD HOUSE" } }),
  useCustomer: () => ({ item: { id: "7", name: "Kavita Joshi", mobile_number: "" } }),
}));
vi.mock("@/utils/api", () => ({ default: { get } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import InvoiceDetail from "./InvoiceDetail";

beforeEach(() => localStorage.setItem("gst_access_token", "token"));
afterEach(() => { localStorage.clear(); get.mockClear(); });

describe("the bill page's other bills of the buyer (B-24)", () => {
  it("asks for six and lists the five that aren't this one", async () => {
    render(
      <MemoryRouter initialEntries={["/billing/invoice/1734"]}>
        <Routes><Route path="/billing/invoice/:id" element={<InvoiceDetail />} /></Routes>
      </MemoryRouter>,
    );
    const heading = await screen.findByRole("heading", { name: "Other invoices for Kavita Joshi" });
    expect(get.mock.calls.map(([url]) => url).filter((url) => url.startsWith("invoices/?"))).toEqual(["invoices/?customer_id=7&page_size=6"]);
    const card = heading.closest(".elevated-card") as HTMLElement;
    expect(within(card).getAllByRole("link").map((a) => a.querySelector("p")?.textContent)).toEqual(
      ["KGH/2026-27/1740", "KGH/2026-27/1731", "KGH/2026-27/1720", "KGH/2026-27/1712", "KGH/2026-27/1700"],
    );
  });
});
