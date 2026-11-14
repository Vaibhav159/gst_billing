/**
 * The invoice list's ticks, as Bulk PDF's (D-25, review m10): 44 px to tap around the 16 px box on a tablet, drawn as
 * before (an invisible ::after, 14 px each side inside the cell's 20 px padding), and named checkboxes that say whether
 * they're ticked: they were the same 16 px unnamed buttons. The grid view's tick, a 22 px unnamed button, too (review
 * 2, Minor 3). jsdom lays nothing out, so this checks the classes and the names; notes/pr3/g2/measure.js and
 * notes/pr3/g2/lab2/tools/grid.cjs measure the boxes.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";

const { bills } = vi.hoisted(() => ({
  bills: [
    { id: "9", invoiceNumber: "1", invoice_date: "2026-09-15", customerName: "LOCAL BUYER", businessId: "1", businessName: "KIRAN GOLD HOUSE",
      type: "OUTWARD", subtotal: 10000, totalTax: 300, total: 10300, items: [], paymentMode: "cash" },
    { id: "10", invoiceNumber: "1", invoice_date: "2026-09-16", customerName: "LOCAL BUYER", businessId: "2", businessName: "AARAV JEWELLERS",
      type: "OUTWARD", subtotal: 20000, totalTax: 600, total: 20600, items: [], paymentMode: "cash" },
  ],
}));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({
    items: bills, remove: () => {}, isLoading: false, isLoadingMore: false, hasMore: false, loadMore: () => {},
    totalCount: 2, error: null, refetch: () => {},
  }),
  useBusinesses: () => ({ items: [] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: () => ({ data: null, isLoading: false, error: null }),
  fetchAllInvoices: () => Promise.resolve([]),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ role: "admin", isAdmin: true, canDelete: true }) }));

const AREA = ["relative", "after:absolute", "after:-inset-[14px]"];

const renderList = () => render(
  <MemoryRouter initialEntries={["/billing/invoice/list"]}>
    <Routes>
      <Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
        <Route path="/billing/invoice/list" element={<InvoiceList />} />
      </Route>
    </Routes>
  </MemoryRouter>,
);

describe("the invoice list's ticks (D-25, review m10)", () => {
  it("are named checkboxes with 44 px to tap, the firm in each bill's name", () => {
    renderList();
    const all = screen.getByRole("checkbox", { name: "Select every invoice shown" });
    expect(all).toHaveClass(...AREA);
    expect(all).toHaveAttribute("aria-checked", "false");
    // Two firms' bill 1 told apart, in the words of the list's "Invoice #" and the head's tick (review 2, S-1).
    const kiran = screen.getByRole("checkbox", { name: "Select invoice 1, KIRAN GOLD HOUSE" });
    const aarav = screen.getByRole("checkbox", { name: "Select invoice 1, AARAV JEWELLERS" });
    for (const tick of [kiran, aarav]) expect(tick).toHaveClass(...AREA);
    fireEvent.click(kiran);
    expect(kiran).toHaveAttribute("aria-checked", "true");
    expect(aarav).toHaveAttribute("aria-checked", "false");
    // Some bills picked, not all: the head's tick says "mixed" (review 2, S-1).
    expect(all).toHaveAttribute("aria-checked", "mixed");
    fireEvent.click(all);
    expect(all).toHaveAttribute("aria-checked", "true");
    expect(aarav).toHaveAttribute("aria-checked", "true");
    fireEvent.click(all);
    expect(all).toHaveAttribute("aria-checked", "false");
    expect(kiran).toHaveAttribute("aria-checked", "false");
  });

  it("in the grid view too: named checkboxes with 44 px to tap that stop short of the type badge (review 2, Minor 3)", () => {
    renderList();
    fireEvent.click(document.querySelector("svg.lucide-layout-grid")?.closest("button") as HTMLElement);
    // Drawn 22 px as before (a 14 px icon, 4 px around it); an invisible ::after makes 44×44: 11 px above and below,
    // 3 px toward the badge 4 px beside it, and 19 px into the card's 20 px padding. It was a 22 px unnamed button.
    const kiran = screen.getByRole("checkbox", { name: "Select invoice 1, KIRAN GOLD HOUSE" });
    const aarav = screen.getByRole("checkbox", { name: "Select invoice 1, AARAV JEWELLERS" });
    for (const tick of [kiran, aarav]) {
      expect(tick).toHaveClass("p-1", "relative", "after:absolute", "after:-inset-y-[11px]", "after:-left-[3px]", "after:-right-[19px]");
      expect(tick).toHaveAttribute("aria-checked", "false");
    }
    fireEvent.click(kiran);
    expect(kiran).toHaveAttribute("aria-checked", "true");
    expect(aarav).toHaveAttribute("aria-checked", "false");
  });
});
