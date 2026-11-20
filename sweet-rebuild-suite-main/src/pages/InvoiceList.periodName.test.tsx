/**
 * The list's heading and its Excel file name the period it shows: a drill-down's month, or a month picked from the
 * pills. Both named the year picked at the top ("FY 2026-27") while the list held one month's invoices, or, on a
 * data-quality drill-down, every year's.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";

const { saved } = vi.hoisted(() => ({
  saved: { names: [] as string[], titles: [] as Array<{ firm?: string | null; period?: string }>, csvs: [] as string[], rows: [] as unknown[] },
}));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({
    items: saved.rows, remove: () => {}, isLoading: false, isLoadingMore: false, hasMore: false, loadMore: () => {},
    totalCount: saved.rows.length, error: null, refetch: () => {},
  }),
  useBusinesses: () => ({ items: [{ id: "14", name: "KIRAN GOLD HOUSE" }] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: () => ({ data: null, isLoading: false, error: null }),
  fetchAllInvoices: () => Promise.resolve([]),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ role: "admin", isAdmin: true, canDelete: false }) }));
vi.mock("@/utils/creditNotesForExport", () => ({ creditNotesForExport: () => Promise.resolve([]) }));
vi.mock("@/utils/generateReportExcel", () => ({
  downloadReportExcel: (data: { firm?: string | null; period?: string }, name: string) => {
    saved.names.push(name);
    saved.titles.push({ firm: data.firm, period: data.period });
  },
}));

vi.mock("@/utils/csv", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/csv")>()),
  downloadCSV: (_text: string, name: string) => { saved.csvs.push(name); },
}));

beforeEach(() => { saved.names = []; saved.titles = []; saved.csvs = []; saved.rows = []; });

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
    expect(await exportExcel()).toBe("ALL-FIRMS_Sep-2026_GST-invoices.xlsx");
  });

  it("with a month picked from the pills", async () => {
    renderList("/billing/invoice/list");
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    expect(screen.getByText("0 invoices · Sep 2026")).toBeInTheDocument();
    expect(await exportExcel()).toBe("ALL-FIRMS_Sep-2026_GST-invoices.xlsx");
  });

  it("on a data-quality drill-down, which lists every year", async () => {
    renderList("/billing/invoice/list?dups=1");
    expect(screen.getByText("0 invoices · FY All")).toBeInTheDocument();
    expect(await exportExcel()).toBe("ALL-FIRMS_All-years_GST-invoices.xlsx");
  });

  it("as before, for a whole financial year", async () => {
    renderList("/billing/invoice/list");
    expect(screen.getByText("0 invoices · FY 2026-27")).toBeInTheDocument();
    expect(await exportExcel()).toBe("ALL-FIRMS_FY2026-27_GST-invoices.xlsx");
  });
});

// C-39: the Excel's Summary is titled with the firm and the period the list shows; it said "ALL FIRMS" and no period.
describe("InvoiceList's Excel title", () => {
  it("names the firm and the month of a drill-down", async () => {
    renderList("/billing/invoice/list?gst_rate=3&start_date=2026-09-01&end_date=2026-09-30&business_id=14");
    await exportExcel();
    expect(saved.titles).toEqual([{ firm: "KIRAN GOLD HOUSE", period: "Sep 2026" }]);
  });

  it("names no firm, and the year, for every firm's bills of a year", async () => {
    renderList("/billing/invoice/list");
    await exportExcel();
    expect(saved.titles).toEqual([{ firm: undefined, period: "FY 2026-27" }]);
  });

  it("says all years on a data-quality drill-down, which lists every year", async () => {
    renderList("/billing/invoice/list?dups=1");
    await exportExcel();
    expect(saved.titles).toEqual([{ firm: undefined, period: "All years" }]);
  });
});

// P1-b: the list's downloads are named as Reports' are (C-17): the firm, the period and what they hold. They were
// "invoices-export.csv", "selected-invoices.csv" and "GST Invoices Sep 2026.xlsx", with no firm or kind.
describe("InvoiceList's download names", () => {
  async function exportCSV() {
    fireEvent.keyDown(screen.getByTitle("Export the filtered list"), { key: "Enter" });
    fireEvent.click(await screen.findByText("Export to CSV"));
    await waitFor(() => expect(saved.csvs).toHaveLength(1));
    return saved.csvs[0];
  }

  it("names the firm, the month and the kind on a drill-down of one firm's sales", async () => {
    renderList("/billing/invoice/list?gst_rate=3&start_date=2026-09-01&end_date=2026-09-30&business_id=14&type=outward");
    expect(await exportExcel()).toBe("KIRAN-GOLD-HOUSE_Sep-2026_GST-invoices-sales.xlsx");
    expect(await exportCSV()).toBe("KIRAN-GOLD-HOUSE_Sep-2026_invoices-sales.csv");
  });

  it("names the year for every firm's bills of a year", async () => {
    renderList("/billing/invoice/list");
    expect(await exportCSV()).toBe("ALL-FIRMS_FY2026-27_invoices.csv");
  });

  it("says all years when the list shows every year", async () => {
    renderList("/billing/invoice/list?dups=1");
    expect(await exportCSV()).toBe("ALL-FIRMS_All-years_invoices.csv");
  });

  it("names the rows picked by the list's firm, period and kind", async () => {
    saved.rows = [{
      id: "1", invoiceNumber: "7", invoice_date: "2026-09-10", customerName: "LOCAL BUYER", businessId: "14", businessName: "KIRAN GOLD HOUSE",
      type: "OUTWARD", items: [], subtotal: 1000, totalTax: 30, total: 1030, lineItemCount: 1,
    }];
    const { container } = render(
      <MemoryRouter initialEntries={["/billing/invoice/list"]}>
        <Routes><Route element={<Outlet context={{ selectedFY: "2026-27" }} />}><Route path="/billing/invoice/list" element={<InvoiceList />} /></Route></Routes>
      </MemoryRouter>,
    );
    fireEvent.click(container.querySelector("th button") as HTMLElement);
    // The selection bar's Export, not the menu's (titled "Export the filtered list").
    await screen.findByText("1 selected");
    fireEvent.click(screen.getAllByRole("button", { name: /^Export$/ }).find((button) => !button.title) as HTMLElement);
    expect(saved.csvs).toEqual(["ALL-FIRMS_FY2026-27_selected-invoices.csv"]);
  });
});
