/**
 * Small things on the Reports page (C-36): a top product's grams or carats showed as "units"; the Sales and Purchase
 * tiles opened the whole bill list; the "GSTR-1" button had a download icon and only opened the GST page.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeAll, describe, expect, it, vi } from "vitest";
import Reports from "./Reports";

const { stats } = vi.hoisted(() => ({
  stats: {
    data: {
      totals: {}, monthly: [], tax_distribution: {}, top_customers: [],
      top_products: [
        { name: "Diamond", total: 82050, qty: 1.641, hsn: "710239", unit: "ct" },
        { name: "Silver Utensils", total: 60912, qty: 520.614, hsn: "711411", unit: "gms" },
        { name: "Old Line", total: 100, qty: 2, hsn: "", unit: "" },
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
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })) } }));

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
});

function renderReports() {
  render(
    <MemoryRouter initialEntries={["/billing/reports"]}>
      <Routes><Route element={<Outlet context={{ selectedFY: "2026-27" }} />}><Route path="/billing/reports" element={<Reports />} /></Route></Routes>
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

  it("calls the GSTR-1 button Open GSTR-1, opens that tab, and draws an arrow, not a download", () => {
    renderReports();
    const open = screen.getByRole("link", { name: "Open GSTR-1" });
    expect(open.getAttribute("href")).toBe("/billing/gst-summary?tab=gstr1");
    expect(open.querySelector("svg")?.getAttribute("class")).toContain("lucide-arrow-right");
    expect(open.querySelector(".lucide-download")).toBeNull();
  });
});
