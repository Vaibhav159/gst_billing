/**
 * Reports' downloads name the firm, the period and what they hold (C-17): "GST Report 2026-27.xlsx" named the year
 * picked, whatever the dates. An Excel that can't be made says so (C-10): it made no file and no message.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Reports from "./Reports";

const { excel, csv, toast, post } = vi.hoisted(() => ({
  excel: { names: [] as string[], fails: false },
  csv: { names: [] as string[] },
  toast: vi.fn(),
  post: vi.fn(() => Promise.resolve({})),
}));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "AARAV JEWELLERS" }] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: () => ({ data: { totals: {}, monthly: [], tax_distribution: {}, top_customers: [], top_products: [] }, isLoading: false }),
  mapDjangoInvoice: (row: unknown) => row,
  fetchAllPages: () => Promise.resolve([{ id: "1", invoiceNumber: "1", invoice_date: "2026-07-10", type: "OUTWARD", items: [], subtotal: 1000, totalTax: 30, total: 1030 }]),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })), post } }));
vi.mock("@/utils/generateReportExcel", () => ({
  downloadReportExcel: (_data: unknown, name: string) => {
    if (excel.fails) throw new Error("Sheet name cannot contain : \\\\ / ? * [ ]");
    excel.names.push(name);
  },
}));
vi.mock("@/utils/csv", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/csv")>()),
  downloadCSV: (_text: string, name: string) => { csv.names.push(name); },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
});
beforeEach(() => localStorage.setItem("gst_access_token", "token"));
afterEach(() => { excel.names = []; excel.fails = false; csv.names = []; toast.mockClear(); post.mockClear(); localStorage.clear(); });

function renderReports() {
  render(
    <MemoryRouter initialEntries={["/billing/reports"]}>
      <Routes><Route element={<Outlet context={{ selectedFY: "2026-27" }} />}><Route path="/billing/reports" element={<Reports />} /></Route></Routes>
    </MemoryRouter>,
  );
}

async function downloadExcel() {
  fireEvent.click(screen.getAllByRole("button", { name: /Excel Report/ })[0]);
  fireEvent.click(await screen.findByRole("button", { name: /Download Excel/ }));
}

describe("Reports' downloads (C-17, C-10)", () => {
  it("name the firm, the period and what they hold", async () => {
    renderReports();
    const firmPicker = screen.getAllByDisplayValue(/./).find((select) => within(select).queryByText("AARAV JEWELLERS"));
    fireEvent.change(firmPicker as HTMLElement, { target: { value: "1" } });
    await downloadExcel();
    await waitFor(() => expect(excel.names).toEqual(["AARAV-JEWELLERS_FY2026-27_GST-report.xlsx"]));
    // The audit log says which file, not just the year.
    expect(post).toHaveBeenCalledWith("audit-logs/log/", expect.objectContaining({ details: expect.stringContaining("AARAV-JEWELLERS_FY2026-27_GST-report.xlsx") }));
    fireEvent.click(screen.getAllByRole("button", { name: /^CSV$/ })[0]);
    await waitFor(() => expect(csv.names).toEqual(["AARAV-JEWELLERS_FY2026-27_report.csv"]));
  });

  it("say so when the Excel can't be made", async () => {
    excel.fails = true;
    renderReports();
    await downloadExcel();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't make the Excel", variant: "destructive" })));
  });
});
