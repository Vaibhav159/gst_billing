/**
 * On a phone, a list opened from a data-quality or GST-page link says why it is short (P1-g): the desktop's amber
 * "Filtered: …" strip and the slab drill-down chip show under the phone header too, and the filter button lights up
 * while one is on. The phone list was short, and nothing said why.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";
import type { InvoiceFilters } from "@/hooks/useDataStore";

const { asked } = vi.hoisted(() => ({ asked: [] as InvoiceFilters[] }));

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: (f: InvoiceFilters) => {
    asked.push(f);
    return {
      items: [], remove: vi.fn(), isLoading: false, isLoadingMore: false, hasMore: false, loadMore: vi.fn(),
      totalCount: 0, error: null, refetch: vi.fn(),
    };
  },
  useBusinesses: () => ({ items: [] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: () => ({ data: null, isLoading: false, error: null, refetch: vi.fn() }),
  fetchAllInvoices: vi.fn(),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ role: "admin", isAdmin: true, canDelete: false }) }));

beforeEach(() => { asked.length = 0; });

function renderList(url: string) {
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
          <Route path="/billing/invoice/list" element={<InvoiceList />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

const filterButton = () => screen.getByRole("button", { name: "Filter invoices" });

describe("The phone invoice list opened from a link (P1-g)", () => {
  it("says it is filtered for duplicate numbers, and clears it", () => {
    renderList("/billing/invoice/list?dups=1");
    expect(screen.getByText("Filtered: Duplicate invoice numbers")).toBeInTheDocument();
    expect(filterButton()).toHaveClass("text-primary");
    fireEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    expect(screen.queryByText(/Filtered:/)).toBeNull();
    expect(asked[asked.length - 1].dups).toBeUndefined();
    expect(filterButton()).not.toHaveClass("text-primary");
  });

  it("shows the GST page's slab drill-down, and clears it", () => {
    renderList("/billing/invoice/list?gst_rate=3&start_date=2026-09-01&end_date=2026-09-30");
    expect(screen.getByText(/Drill-down: 3% slab · 2026-09-01 → 2026-09-30/)).toBeInTheDocument();
    expect(filterButton()).toHaveClass("text-primary");
    fireEvent.click(screen.getByRole("button", { name: "Clear drill-down" }));
    expect(screen.queryByText(/Drill-down:/)).toBeNull();
    expect(asked[asked.length - 1].gstRate).toBeUndefined();
  });

  it("shows neither on a list opened plainly", () => {
    renderList("/billing/invoice/list");
    expect(screen.queryByText(/Filtered:|Drill-down:/)).toBeNull();
    expect(filterButton()).not.toHaveClass("text-primary");
  });
});
