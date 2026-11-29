/**
 * Sorting the invoice list asks the server for that order (B-14). It sorted the 50 bills loaded, so the top bill by
 * Amount was the largest of those 50, not of the year, and Invoice # started at 19. The stat cards' request takes no
 * sort: they would be asked for again on every click.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";
import type { InvoiceFilters } from "@/hooks/useDataStore";

const { asked } = vi.hoisted(() => ({ asked: { list: [] as InvoiceFilters[], stats: [] as InvoiceFilters[] } }));

// The bills as the server sent them for the order asked.
const bill = (id: string, invoiceNumber: string, total: number) => ({
  id, invoiceNumber, invoice_date: "2026-10-05", customerName: "LOCAL BUYER", businessName: "KIRAN GOLD HOUSE",
  type: "OUTWARD", total, subtotal: total, totalTax: 0, items: [], lineItemCount: 1,
});
const sent = [bill("5", "KGH/2026-27/5", 100), bill("7", "KGH/2026-27/7", 300)];

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: (f: InvoiceFilters) => {
    asked.list.push(f);
    return {
      items: sent, remove: vi.fn(), isLoading: false, isLoadingMore: false, hasMore: false, loadMore: vi.fn(),
      totalCount: 2, error: null, refetch: vi.fn(),
    };
  },
  useBusinesses: () => ({ items: [] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: (f: InvoiceFilters) => {
    asked.stats.push(f);
    return { data: null, isLoading: false, error: null, refetch: vi.fn() };
  },
  fetchAllInvoices: vi.fn(),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ role: "admin", isAdmin: true, canDelete: false }) }));

beforeEach(() => { asked.list = []; asked.stats = []; });

function renderList() {
  render(
    <MemoryRouter initialEntries={["/billing/invoice/list"]}>
      <Routes>
        <Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
          <Route path="/billing/invoice/list" element={<InvoiceList />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

const ordering = () => asked.list[asked.list.length - 1].ordering;
const sortBy = (heading: RegExp) => fireEvent.click(screen.getByRole("button", { name: heading }));
const shown = () => screen.getAllByRole("link", { name: /^KGH\// }).map((a) => a.textContent);

describe("InvoiceList's sort (B-14)", () => {
  it("asks the server for the order, and shows the bills in the order it sends them", () => {
    renderList();
    expect(ordering()).toBeUndefined(); // newest first is the server's own order
    sortBy(/^Amount/);
    expect(ordering()).toBe("-total_amount");
    // Not sorted again here: the 50 loaded are a page of the server's order.
    expect(shown()).toEqual(["KGH/2026-27/5", "KGH/2026-27/7"]);
    sortBy(/^Amount/);
    expect(ordering()).toBe("total_amount");
    sortBy(/^Invoice #/);
    expect(ordering()).toBe("invoice_number");
    sortBy(/^Invoice #/);
    expect(ordering()).toBe("-invoice_number");
    sortBy(/^Date/);
    expect(ordering()).toBeUndefined();
    sortBy(/^Date/);
    expect(ordering()).toBe("invoice_date,created_at");
  });

  it("leaves it out of the stat cards' request", () => {
    renderList();
    sortBy(/^Amount/);
    sortBy(/^Invoice #/);
    expect(asked.stats.map((f) => f.ordering)).toEqual(asked.stats.map(() => undefined));
  });
});
