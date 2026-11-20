/**
 * Small things on the Reports page (C-36): a top product's grams or carats showed as "units"; the Sales and Purchase
 * tiles opened the whole bill list; the "GSTR-1" button had a download icon and only opened the GST page.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeAll, describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";
import Reports from "./Reports";

const { stats } = vi.hoisted(() => ({
  stats: {
    data: {
      totals: {}, monthly: [], tax_distribution: {}, top_customers: [],
      top_products: [
        { name: "Diamond", total: 82050, qty: 1.641, hsn: "710239", unit: "ct" },
        { name: "Silver Utensils", total: 60912, qty: 520.614, hsn: "711411", unit: "gms" },
        { name: "Old Line", total: 100, qty: 2, hsn: "", unit: "" },
        // Sold as 12.5 gms and as 1 pcs: 13.5 of no one unit (review of C-36, M-2).
        { name: "Gold Ring", total: 90000, qty: 13.5, hsn: "711319", unit: "pcs", unit_variants: 2 },
      ],
    },
    isLoading: false,
  },
}));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "14", name: "KIRAN GOLD HOUSE" }] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: () => stats,
  mapDjangoInvoice: (row: unknown) => row,
  fetchAllPages: () => Promise.resolve([]),
  // The bill list a tile opens.
  useInvoices: () => ({
    items: [], remove: () => {}, isLoading: false, isLoadingMore: false, hasMore: false, loadMore: () => {},
    totalCount: 0, error: null, refetch: () => {},
  }),
  fetchAllInvoices: () => Promise.resolve([]),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })) } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ role: "admin", isAdmin: true, canDelete: false }) }));

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
});

function renderReports(at = "/billing/reports") {
  render(
    <MemoryRouter initialEntries={[at]}>
      <Routes>
        <Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
          <Route path="/billing/reports" element={<Reports />} />
          <Route path="/billing/invoice/list" element={<InvoiceList />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

const tile = (label: string) => screen.getByText(label).closest("a") as HTMLAnchorElement;

describe("Reports' small things (C-36)", () => {
  it("shows a top product's quantity in its own unit", () => {
    renderReports();
    expect(screen.getByText(/1\.64 ct ·/)).toBeInTheDocument();
    expect(screen.getByText(/521 gms ·/)).toBeInTheDocument();
    // A line kept with no unit still says what the number is.
    expect(screen.getByText(/2\.00 units ·/)).toBeInTheDocument();
  });

  it("says units for a product sold in more than one unit, not the last of them", () => {
    renderReports();
    expect(screen.getByText(/^14 units · HSN 711319/)).toBeInTheDocument();
    expect(screen.queryByText(/14 pcs/)).toBeNull();
  });

  it("opens the sales or the purchases of the period from their tiles", () => {
    renderReports();
    expect(tile("Sales Invoices").getAttribute("href")).toBe("/billing/invoice/list?type=outward&start_date=2026-04-01&end_date=2027-03-31");
    expect(tile("Purchase Invoices").getAttribute("href")).toBe("/billing/invoice/list?type=inward&start_date=2026-04-01&end_date=2027-03-31");
  });

  it("opens the firm's bills when a firm is picked", () => {
    renderReports();
    const firmPicker = screen.getAllByDisplayValue(/./).find((select) => within(select).queryByText("KIRAN GOLD HOUSE"));
    fireEvent.change(firmPicker as HTMLElement, { target: { value: "14" } });
    expect(tile("Sales Invoices").getAttribute("href")).toBe("/billing/invoice/list?type=outward&start_date=2026-04-01&end_date=2027-03-31&business_id=14");
  });

  // The list said "Drill-down: period · 2026-04-01 → 2027-03-31", then "Every invoice behind that GST-page figure",
  // to someone come from Reports (review of C-36, M-1).
  it("opens a bill list that says it holds the period's sales or purchases, not a GST-page figure", () => {
    renderReports();
    fireEvent.click(tile("Sales Invoices"));
    expect(screen.getByText("Sales, 1 Apr 2026 to 31 Mar 2027")).toBeInTheDocument();
    expect(screen.queryByText(/Drill-down:/)).toBeNull();
    expect(screen.queryByText(/GST-page figure/)).toBeNull();
    // Its way out stays.
    fireEvent.click(screen.getByRole("button", { name: "Clear drill-down" }));
    expect(screen.queryByText(/^Sales, /)).toBeNull();
  });

  it("opens the purchases' list named so", () => {
    renderReports();
    fireEvent.click(tile("Purchase Invoices"));
    expect(screen.getByText("Purchases, 1 Apr 2026 to 31 Mar 2027")).toBeInTheDocument();
    expect(screen.queryByText(/GST-page figure/)).toBeNull();
  });

  it("leaves the GST page's slab drill-down saying it is that figure's bills", () => {
    renderReports("/billing/invoice/list?gst_rate=3&start_date=2026-09-01&end_date=2026-09-30&type=outward");
    expect(screen.getByText(/Drill-down: 3% slab · 2026-09-01 → 2026-09-30/)).toBeInTheDocument();
    expect(screen.getByText("Every invoice behind that GST-page figure — nothing more, nothing less.")).toBeInTheDocument();
  });

  it("calls the GSTR-1 button Open GSTR-1, opens that tab, and draws an arrow, not a download", () => {
    renderReports();
    const open = screen.getByRole("link", { name: "Open GSTR-1" });
    expect(open.getAttribute("href")).toBe("/billing/gst-summary?tab=gstr1");
    expect(open.querySelector("svg")?.getAttribute("class")).toContain("lucide-arrow-right");
    expect(open.querySelector(".lucide-download")).toBeNull();
  });
});
