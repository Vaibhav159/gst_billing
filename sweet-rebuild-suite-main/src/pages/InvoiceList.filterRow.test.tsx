/**
 * The invoice list's filter row on a tablet (B-25, D-22; board 4, approved 7 Nov). Search, FY, firm, customer, type,
 * Clear and the table/grid switch were one row that didn't wrap, 1,128 px wide: from 768 to about 1180 px Type,
 * Clear and the switch were past the edge and the page scrolled sideways. The row now wraps, the switch at the right
 * of the last line, as drawn. jsdom lays nothing out, so this checks the classes; notes/pr3/g2/measure.js measures
 * the page at 768-1280 px.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({
    items: [], remove: () => {}, isLoading: false, isLoadingMore: false, hasMore: false, loadMore: () => {},
    totalCount: 0, error: null, refetch: () => {},
  }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE (SANDBOX)" }] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: () => ({ data: null, isLoading: false, error: null }),
  fetchAllInvoices: () => Promise.resolve([]),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ role: "admin", isAdmin: true, canDelete: false }) }));

describe("the invoice list's filter row (B-25)", () => {
  it("wraps on a tablet, the table/grid switch at the right of its last line", () => {
    render(
      <MemoryRouter initialEntries={["/billing/invoice/list"]}>
        <Routes>
          <Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
            <Route path="/billing/invoice/list" element={<InvoiceList />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    const row = screen.getByPlaceholderText("Search invoices...").closest(".relative")!.parentElement as HTMLElement;
    expect(row).toHaveClass("flex", "flex-wrap", "items-center", "gap-2.5");
    expect(screen.getByDisplayValue("All Types").parentElement).toBe(row);
    // The switch: its own group, pushed to the right of whichever line it ends up on.
    const toggle = row.lastElementChild as HTMLElement;
    expect(toggle.querySelectorAll("button")).toHaveLength(2);
    expect(toggle).toHaveClass("ml-auto", "shrink-0");
  });
});
