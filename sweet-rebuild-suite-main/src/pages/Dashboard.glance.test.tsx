/**
 * "This Month at a Glance" early in a month (B-07). With no bill dated in the month yet (paper-book bills are entered
 * later), it summed the 5 newest bills by entry time: on 3 Nov it said "Invoices 2 · Sales ₹0 · Purchases ₹60.71L"
 * where the server held 10 bills and ₹6,16,341.92 of sales for 4 Oct–3 Nov. It asks the server for the 30 days now.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatCurrency } from "@/utils/mockData";

const { calls, stats } = vi.hoisted(() => {
  const totals = (outward: number, inward: number, count: number) => ({ outward, inward, count, net: outward - inward, tax: 0, inward_tax: 0 });
  return {
    calls: [] as { filters: Record<string, unknown>; enabled: boolean }[],
    stats: {
      // The year so far: October's bills, none dated in November yet; the 5 newest entered are mostly purchases.
      fy: {
        totals: totals(900000, 6100000, 40),
        monthly: [{ month: 10, year: 2026, outward_total: 616341.92, inward_total: 6071000, outward_count: 6, inward_count: 4 }],
        recent_invoices: [
          { id: 1, invoice_number: "P-9", invoice_date: "2026-10-30", type_of_invoice: "inward", total_amount: "6071000", line_items: [] },
          { id: 2, invoice_number: "S-1", invoice_date: "2026-09-02", type_of_invoice: "outward", total_amount: "50000", line_items: [] },
        ],
        top_customers: [], top_products: [],
      },
      last30: { totals: totals(616341.92, 6071000, 10), monthly: [], recent_invoices: [], top_customers: [], top_products: [] },
      // The 30 days' answer not here yet.
      pending: false,
    },
  };
});

vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useDashboardStats: (filters: Record<string, unknown> = {}, enabled = true) => {
    calls.push({ filters, enabled });
    if (filters.startDate) return { data: enabled && !stats.pending ? stats.last30 : null, isLoading: enabled && stats.pending, error: null };
    return { data: stats.fy, isLoading: false, error: null };
  },
  useBusinesses: () => ({ items: [] }),
}));
vi.mock("@/hooks/useAuditLog", () => ({ useAuditLog: () => ({ items: [] }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/contexts/MobileModeContext", () => ({ useMobileMode: () => ({ mobileMode: "expert" }) }));
vi.mock("@/components/OnboardingWizard", () => ({ default: () => null, shouldShowOnboarding: () => false }));
vi.mock("@/components/DataQualityBanner", () => ({ default: () => null }));
const { perm } = vi.hoisted(() => ({ perm: { isAdmin: true, canCreate: true } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perm }));

import Dashboard from "./Dashboard";

// The charts' ResponsiveContainer watches its size; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2026, 10, 3, 10, 0)); });
afterEach(() => { vi.useRealTimers(); calls.length = 0; stats.pending = false; });

const open = () => render(
  <MemoryRouter initialEntries={["/"]}>
    <Routes><Route element={<Outlet context={{ selectedFY: "2026-27" }} />}><Route path="/" element={<Dashboard />} /></Route></Routes>
  </MemoryRouter>,
);

describe("This Month at a Glance, early in a month (B-07)", () => {
  it("asks the server for the last 30 days and shows what it holds", async () => {
    open();
    // 30 days, today counted (review of G6: today less 30 was 31).
    expect(calls).toContainEqual({ filters: { startDate: "2026-10-05", endDate: "2026-11-03", businessId: "all" }, enabled: true });
    expect(screen.getByText("Last 30 days")).toBeInTheDocument();
    expect(screen.getByTitle(formatCurrency(616341.92))).toHaveTextContent("₹6.16L");
    expect(screen.getByTitle(formatCurrency(6071000))).toHaveTextContent("₹60.71L");
    await waitFor(() => expect(screen.getByText("Invoices").nextElementSibling).toHaveTextContent("10"));
  });

  it("shows nothing yet, not zeros, while it asks", () => {
    stats.pending = true;
    open();
    const card = screen.getByText("This Month at a Glance").closest("div.elevated-card") as HTMLElement;
    expect(within(card).getByText("Invoices").nextElementSibling).toHaveTextContent("…");
    expect(within(card).queryByText("₹0")).toBeNull();
  });

  it("asks nothing more when the month has bills", () => {
    stats.fy.monthly.push({ month: 11, year: 2026, outward_total: 20600, inward_total: 0, outward_count: 2, inward_count: 0 });
    try {
      open();
      expect(calls.filter((c) => c.filters.startDate && c.enabled)).toEqual([]);
      expect(screen.getByText("November 2026")).toBeInTheDocument();
      expect(screen.getByTitle(formatCurrency(20600))).toBeInTheDocument();
    } finally {
      stats.fy.monthly.pop();
    }
  });
});

describe("the dashboard's quick actions (D-16, review of G7)", () => {
  afterEach(() => { perm.isAdmin = true; perm.canCreate = true; });

  it("offer a viewer the lists, not forms the server refuses them", () => {
    perm.isAdmin = false;
    perm.canCreate = false;
    open();
    for (const label of ["Add Customer", "Add Purchase", "Create Invoice", "Add Product"]) expect(screen.queryByText(label)).toBeNull();
    expect(screen.getByRole("link", { name: /Every bill on file/ })).toHaveAttribute("href", "/billing/invoice/list");
    expect(screen.getByText("GST Summary").closest("a")).toHaveAttribute("href", "/billing/gst-summary");
  });

  it("offer Add Business to an admin only: the server refuses anyone else", () => {
    perm.isAdmin = false;
    const { unmount } = open();
    expect(screen.queryByText("Add Business")).toBeNull();
    expect(screen.getByText("Add Customer")).toBeInTheDocument();
    // A purchase in its place, so the tiles still fill their grid (review of G7, round 2).
    expect(screen.getByText("Add Purchase").closest("a")).toHaveAttribute("href", "/billing/inward-bills/add");
    unmount();
    perm.isAdmin = true;
    open();
    expect(screen.getByText("Add Business")).toBeInTheDocument();
  });
});
