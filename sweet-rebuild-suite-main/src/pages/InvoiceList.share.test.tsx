/**
 * Share on the phone list's card sends the bill's PDF (B-16): it sent "Amount: ₹32,445 / Date: 2026-10-19" with no
 * file. It opens the print page with ?share=1, as the desktop row's "Share PDF" does, whose share sheet has the PDF.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({
    items: [{
      id: "5", invoiceNumber: "KGH/2026-27/5", invoice_date: "2026-10-19", customerName: "LOCAL BUYER",
      businessName: "KIRAN GOLD HOUSE", type: "OUTWARD", total: 32445.4, subtotal: 31500, totalTax: 945, items: [],
      lineItemCount: 1,
    }],
    remove: vi.fn(), isLoading: false, isLoadingMore: false, hasMore: false, loadMore: vi.fn(), totalCount: 1, error: null,
    refetch: vi.fn(),
  }),
  useBusinesses: () => ({ items: [] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: () => ({ data: null, isLoading: false, error: null, refetch: vi.fn() }),
  fetchAllInvoices: vi.fn(),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ role: "admin", isAdmin: true, canDelete: false }) }));

const Where = () => { const at = useLocation(); return <p data-testid="where">{at.pathname + at.search}</p>; };

afterEach(() => { vi.restoreAllMocks(); delete (navigator as unknown as { share?: unknown }).share; });

describe("Share on the phone list's card (B-16)", () => {
  it("opens the print page's share sheet, which sends the PDF", async () => {
    const share = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "share", { configurable: true, value: share });
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    render(
      <MemoryRouter initialEntries={["/billing/invoice/list"]}>
        <Routes>
          <Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
            <Route path="/billing/invoice/list" element={<InvoiceList />} />
          </Route>
          <Route path="/billing/invoice/:id/print" element={<Where />} />
          <Route path="/billing/invoice/:id" element={<p>BILL PAGE</p>} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Share invoice" }));
    expect(await screen.findByTestId("where")).toHaveTextContent(/^\/billing\/invoice\/5\/print\?share=1$/);
    expect(share).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });
});
