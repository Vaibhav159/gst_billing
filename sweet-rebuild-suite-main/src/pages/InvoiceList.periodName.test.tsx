/**
 * The list's heading and its Excel file name the period it shows: a drill-down's month, or a month picked from the
 * pills. Both named the year picked at the top ("FY 2026-27") while the list held one month's invoices, or, on a
 * data-quality drill-down, every year's.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";

const { saved } = vi.hoisted(() => ({ saved: { names: [] as string[] } }));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({
    items: [], remove: () => {}, isLoading: false, isLoadingMore: false, hasMore: false, loadMore: () => {},
    totalCount: 0, error: null, refetch: () => {},
  }),
  useBusinesses: () => ({ items: [] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: () => ({ data: null, isLoading: false, error: null }),
  fetchAllInvoices: () => Promise.resolve([]),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ role: "admin", isAdmin: true, canDelete: false }) }));
vi.mock("@/utils/generateReportExcel", () => ({
  downloadReportExcel: (_data: unknown, name: string) => { saved.names.push(name); },
}));

beforeEach(() => { saved.names = []; });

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

async function exportExcel() {
  fireEvent.keyDown(screen.getByTitle("Export the filtered list"), { key: "Enter" });
  fireEvent.click(await screen.findByText("Export to Excel"));
  await waitFor(() => expect(saved.names).toHaveLength(1));
  return saved.names[0];
}

describe("InvoiceList names the period it shows", () => {
  it("on the GST page's drill-down of a month", async () => {
    renderList("/billing/invoice/list?gst_rate=3&start_date=2026-09-01&end_date=2026-09-30");
    expect(screen.getByText("0 invoices · Sep 2026")).toBeInTheDocument();
    expect(await exportExcel()).toBe("GST Invoices Sep 2026.xlsx");
  });

  it("with a month picked from the pills", async () => {
    renderList("/billing/invoice/list");
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    expect(screen.getByText("0 invoices · Sep 2026")).toBeInTheDocument();
    expect(await exportExcel()).toBe("GST Invoices Sep 2026.xlsx");
  });

  it("on a data-quality drill-down, which lists every year", async () => {
    renderList("/billing/invoice/list?dups=1");
    expect(screen.getByText("0 invoices · FY All")).toBeInTheDocument();
    expect(await exportExcel()).toBe("GST Invoices all.xlsx");
  });

  it("as before, for a whole financial year", async () => {
    renderList("/billing/invoice/list");
    expect(screen.getByText("0 invoices · FY 2026-27")).toBeInTheDocument();
    expect(await exportExcel()).toBe("GST Invoices 2026-27.xlsx");
  });
});
