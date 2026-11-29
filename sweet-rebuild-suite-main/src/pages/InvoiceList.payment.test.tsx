/**
 * The invoice list on a desktop or tablet (B-37): a Payment filter, as the phone's filter sheet has, after Type; and
 * the Rate column's figure for a bill of two GST rates (3% gold, 5% making: "3.4%") in plain grey, saying so on hover.
 * It was amber, as if the tax were wrong: the list has no lines, so it can't tell a mixed bill from a wrong one.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";
import type { InvoiceFilters } from "@/hooks/useDataStore";

const { asked, data } = vi.hoisted(() => ({
  asked: { list: [] as InvoiceFilters[], stats: [] as InvoiceFilters[] },
  data: { rows: [] as unknown[] },
}));

const bill = (id: string, subtotal: number, totalTax: number) => ({
  id, invoiceNumber: `KGH/2026-27/${id}`, invoice_date: "2026-10-05", customerName: "LOCAL BUYER",
  businessName: "KIRAN GOLD HOUSE", type: "OUTWARD", subtotal, totalTax, total: subtotal + totalTax, items: [],
  lineItemCount: 2,
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: (f: InvoiceFilters) => {
    asked.list.push(f);
    return {
      items: data.rows, remove: vi.fn(), isLoading: false, isLoadingMore: false, hasMore: false, loadMore: vi.fn(),
      totalCount: data.rows.length, error: null, refetch: vi.fn(),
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

beforeEach(() => { asked.list = []; asked.stats = []; data.rows = []; });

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

const last = (calls: InvoiceFilters[]) => calls[calls.length - 1];

describe("InvoiceList's Payment filter on a desktop (B-37)", () => {
  it("comes after Type with the phone's choices, and filters the list and the cards", () => {
    renderList();
    const payment = screen.getByRole("combobox", { name: "Payment" });
    expect(payment.previousElementSibling).toHaveDisplayValue("All Types");
    expect(within(payment).getAllByRole("option").map((o) => [o.textContent, (o as HTMLOptionElement).value])).toEqual([
      ["Any payment", "all"], ["Cash", "cash"], ["Bank", "bank"], ["Credit", "credit"], ["Mixed", "mixed"], ["Not recorded", "none"],
    ]);
    fireEvent.change(payment, { target: { value: "cash" } });
    expect(last(asked.list).paymentFilter).toBe("cash");
    expect(last(asked.stats).paymentFilter).toBe("cash");
    // Nothing paid in cash: the empty list offers to clear the filters, not to make a first invoice.
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(payment).toHaveValue("all");
    expect(last(asked.list).paymentFilter).toBe("all");
  });
});

const BETWEEN = "Between GST slabs: usually more than one rate on this bill; open it to check";
const rateOf = (number: string, text: string) =>
  within(screen.getByRole("link", { name: number }).closest("tr") as HTMLElement).getByText(text);

describe("InvoiceList's Rate column (B-37)", () => {
  it("shows a bill of two GST rates in plain grey, saying so on hover", () => {
    data.rows = [bill("1", 10000, 340), bill("2", 10000, 300)];
    renderList();
    const mixed = within(screen.getByRole("link", { name: "KGH/2026-27/1" }).closest("tr") as HTMLElement).getByText("3.4%");
    expect(mixed).toHaveAttribute("title", BETWEEN);
    expect(mixed).toHaveClass("text-muted-foreground");
    expect(mixed).not.toHaveClass("text-warning");
    const slab = within(screen.getByRole("link", { name: "KGH/2026-27/2" }).closest("tr") as HTMLElement).getByText("3%");
    expect(slab).toHaveAttribute("title", "Tax ÷ subtotal");
  });
});

describe("InvoiceList's Rate column against the GST slabs (review of B-37, m6)", () => {
  // Its own list of slabs lacked 40% and took the first within 0.3%, not the nearest: 40% read "40.0%" and a 0.25%
  // diamond bill "0%". A bill of one rate off the slabs (9%) said "More than one GST rate", which the list can't know.
  it("reads the app's slabs, the nearest one, and says only what it can know", () => {
    data.rows = [bill("1", 10000, 4000), bill("2", 100000, 250), bill("3", 10000, 900)];
    renderList();
    expect(rateOf("KGH/2026-27/1", "40%")).toHaveAttribute("title", "Tax ÷ subtotal");
    expect(rateOf("KGH/2026-27/2", "0.25%")).toHaveAttribute("title", "Tax ÷ subtotal");
    expect(rateOf("KGH/2026-27/3", "9.0%")).toHaveAttribute("title", BETWEEN);
    const header = screen.getByRole("columnheader", { name: "Rate" });
    expect(header.getAttribute("title")).toMatch(/between GST slabs/i);
    expect(header.getAttribute("title")).not.toMatch(/wrong rate slabs/);
  });
});
