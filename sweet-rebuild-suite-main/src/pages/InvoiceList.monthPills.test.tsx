/**
 * With "All FY" picked the month pills did nothing (B-15): Sep lit up while the list still held every year's bills. They
 * are greyed and can't be pressed until a year is picked, "Pick a year first" says why, and a month already picked goes
 * back to all months.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";
import type { InvoiceFilters } from "@/hooks/useDataStore";

// view.phone: the phone layout, as a phone turned upright after a month was picked on the wider one shows.
const { asked, view } = vi.hoisted(() => ({ asked: [] as InvoiceFilters[], view: { phone: false } }));

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => view.phone }));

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

beforeEach(() => { asked.length = 0; view.phone = false; });

const list = () => (
  <MemoryRouter initialEntries={["/billing/invoice/list"]}>
    <Routes>
      <Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
        <Route path="/billing/invoice/list" element={<InvoiceList />} />
      </Route>
    </Routes>
  </MemoryRouter>
);
const renderList = () => render(list());

const pill = (name: string) => screen.getByRole("button", { name });
const month = () => asked[asked.length - 1].monthFilter;

describe("InvoiceList's month pills under All FY (B-15)", () => {
  it("are greyed until a year is picked, and a month picked before goes back to all", () => {
    renderList();
    fireEvent.click(pill("Sep"));
    expect(month()).toBe("9");

    fireEvent.change(screen.getByDisplayValue("FY 2026-27"), { target: { value: "all" } });
    expect(month()).toBe("all");
    for (const m of ["Apr", "Sep", "Mar"]) expect(pill(m)).toBeDisabled();
    expect(pill("Sep")).toHaveClass("disabled:opacity-60"); // board 4's shade (review of B-15, S5)
    expect(pill("All Months")).toBeEnabled();
    expect(screen.getByText("Pick a year first")).toBeInTheDocument();
    fireEvent.click(pill("Oct"));
    expect(month()).toBe("all");

    fireEvent.change(screen.getByDisplayValue("All FY"), { target: { value: "2025-26" } });
    expect(pill("Sep")).toBeEnabled();
    expect(screen.queryByText("Pick a year first")).toBeNull();
  });
});

describe("The phone filter sheet's All FY (B-15)", () => {
  // It set the year alone: a month picked on the wider screen stayed, and came back as soon as a year was picked.
  it("drops a month picked before, as the year select does", () => {
    const { rerender } = renderList();
    fireEvent.click(pill("Sep"));
    expect(month()).toBe("9");
    view.phone = true;
    rerender(list());
    fireEvent.click(screen.getByRole("button", { name: "Filter invoices" }));
    fireEvent.change(screen.getByDisplayValue("FY 2026-27"), { target: { value: "all" } });
    expect(asked[asked.length - 1]).toMatchObject({ fyFilter: "all", monthFilter: "all" });
  });
});
