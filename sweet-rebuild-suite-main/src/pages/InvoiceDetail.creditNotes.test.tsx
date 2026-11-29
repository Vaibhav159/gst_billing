/**
 * A sale's page (board 4): a Credit note button beside Duplicate for those who may make one, and the notes made
 * against the bill. A purchase has neither.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoice, perm, phone, gets } = vi.hoisted(() => ({
  invoice: {
    id: "208", invoiceNumber: "208", invoice_date: "2026-11-12", customerId: "8", customerName: "Sona Ornaments",
    businessId: "1", businessName: "KIRAN JEWELLERS", type: "OUTWARD", isIGST: true,
    items: [{ productId: "line:1", productName: "Gold necklace 22K", hsn: "711319", gstRate: 3, qty: 18.4, rate: 7400, unit: "gms",
      amount: 140244.8, cgst: 0, sgst: 0, igst: 4084.8 }],
    subtotal: 136160, totalCGST: 0, totalSGST: 0, totalIGST: 4084.8, totalTax: 4084.8, total: 140245,
    paymentMode: "cash", financialYear: "2026-27", createdAt: "", updatedAt: "", lineItemCount: 1,
  } as Record<string, unknown>,
  perm: { canCreate: true, canDelete: false },
  phone: { on: false },
  gets: [] as string[],
}));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoice: () => ({ item: invoice, isLoading: false, candidates: [], refetch: vi.fn() }),
  useInvoices: () => ({ items: [], remove: vi.fn() }),
  useBusiness: () => ({ item: { id: "1", name: "KIRAN JEWELLERS" } }),
  useCustomer: () => ({ item: { id: "8", name: "Sona Ornaments", mobile_number: "" } }),
  businessSlug: (name: string) => name.toLowerCase(),
}));
vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => {
      gets.push(url);
      return Promise.resolve({ data: url.startsWith("credit-notes/?") ? {
        count: 1, next: null, previous: null,
        results: [{ id: 3, note_number: "CN/2026-27/3", note_date: "2026-11-20", total_amount: "140245.00", lines: [] }],
      } : {} });
    },
  },
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perm }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import InvoiceDetail from "./InvoiceDetail";

beforeEach(() => {
  localStorage.setItem("gst_access_token", "token");
  invoice.type = "OUTWARD";
  perm.canCreate = true;
  phone.on = false;
  gets.length = 0;
});
afterEach(() => localStorage.clear());

const renderBill = () => render(
  <MemoryRouter initialEntries={["/billing/invoice/208"]}>
    <Routes>
      <Route path="/billing/invoice/:id/credit-note" element={<p>CREDIT NOTE FORM</p>} />
      <Route path="/billing/invoice/:id" element={<InvoiceDetail />} />
    </Routes>
  </MemoryRouter>,
);

describe("a sale's credit notes", () => {
  it("has a Credit note button beside Duplicate", () => {
    renderBill();
    const button = screen.getByRole("link", { name: /Credit note/ });
    expect(button).toHaveAttribute("href", "/billing/invoice/208/credit-note");
    expect(button.previousElementSibling).toHaveTextContent("Duplicate");
  });

  it("lists the notes made against the bill", async () => {
    renderBill();
    const note = await screen.findByRole("link", { name: /CN\/2026-27\/3/ });
    expect(note).toHaveAttribute("href", "/billing/credit-note/3");
    expect(note).toHaveTextContent("20 Nov 2026");
    expect(note).toHaveTextContent("₹1,40,245.00");
    expect(screen.getByRole("heading", { name: "Credit notes on this bill" })).toBeInTheDocument();
    expect(gets).toContain("credit-notes/?invoice=208");
  });

  it("is in the phone's ⋯ for one who may make bills", async () => {
    phone.on = true;
    renderBill();
    fireEvent.keyDown(screen.getByRole("button", { name: "More actions" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Credit note/ }));
    expect(await screen.findByText("CREDIT NOTE FORM")).toBeInTheDocument();
  });

  it("isn't offered to a viewer", () => {
    perm.canCreate = false;
    renderBill();
    expect(screen.queryByRole("link", { name: /Credit note/ })).toBeNull();
  });

  it("isn't on a purchase, which asks for no notes", () => {
    invoice.type = "INWARD";
    renderBill();
    expect(screen.queryByRole("link", { name: /Credit note/ })).toBeNull();
    expect(gets.filter((u) => u.startsWith("credit-notes/"))).toEqual([]);
  });
});
