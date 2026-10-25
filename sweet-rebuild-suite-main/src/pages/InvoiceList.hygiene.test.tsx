/**
 * The data-quality banner's links open the bill list filtered to the bills behind its count, in every financial
 * year, as the count is. The bills with an HSN that isn't 4, 6 or 8 digits are one such list (C-19).
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";

const { seen } = vi.hoisted(() => ({ seen: { filters: [] as Record<string, unknown>[] } }));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: (filters: Record<string, unknown>) => {
    seen.filters.push(filters);
    return {
      items: [], remove: () => {}, isLoading: false, isLoadingMore: false, hasMore: false, loadMore: () => {},
      totalCount: 0, error: null, refetch: () => {},
    };
  },
  useBusinesses: () => ({ items: [] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: () => ({ data: null, isLoading: false, error: null }),
  fetchAllInvoices: () => Promise.resolve([]),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ role: "admin", isAdmin: true, canDelete: false }) }));

beforeEach(() => { seen.filters = []; });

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

describe("InvoiceList's data-quality drill-down", () => {
  it("lists the bills with an HSN that isn't 4, 6 or 8 digits, in every year (C-19)", () => {
    renderList("/billing/invoice/list?bad_hsn=1");
    expect(screen.getByText("Filtered: Invoices with an HSN that isn't 4, 6 or 8 digits")).toBeInTheDocument();
    expect(seen.filters.at(-1)).toMatchObject({ badHsn: true, fyFilter: "all", monthFilter: "all" });
  });

  it("drops the filter on Clear", async () => {
    renderList("/billing/invoice/list?bad_hsn=1");
    fireEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    await waitFor(() => expect(screen.queryByText(/^Filtered:/)).toBeNull());
    expect(seen.filters.at(-1)?.badHsn).toBeUndefined();
    expect(seen.filters.at(-1)?.fyFilter).toBe("2026-27");
  });
});
