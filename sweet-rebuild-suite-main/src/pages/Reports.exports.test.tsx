/**
 * Reports' downloads name the firm, the period and what they hold (C-17): "GST Report 2026-27.xlsx" named the year
 * picked, whatever the dates. An Excel that can't be made says so (C-10): it made no file and no message.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Reports from "./Reports";

const { excel, csv, toast, post, more } = vi.hoisted(() => ({
  // gate: a pending answer for every customer, to hold the download while it gathers them.
  more: { customers: false, gate: null as Promise<unknown[]> | null },
  excel: { names: [] as string[], customers: [] as unknown[], fails: false, titles: [] as Array<{ firm?: string | null; period?: string }> },
  csv: { names: [] as string[], texts: [] as string[] },
  toast: vi.fn(),
  post: vi.fn(() => Promise.resolve({})),
}));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "AARAV JEWELLERS" }] }),
  useCustomers: () => ({ items: [{ id: "1", name: "FIRST BUYER" }], hasMore: more.customers }),
  useDashboardStats: () => ({ data: { totals: {}, monthly: [], tax_distribution: {}, top_customers: [], top_products: [] }, isLoading: false }),
  mapDjangoInvoice: (row: unknown) => row,
  fetchAllPages: (url: string) => (url.startsWith("customers/") && more.gate) || Promise.resolve(url.startsWith("customers/")
    ? [{ id: "1", name: "FIRST BUYER" }, { id: "1001", name: "LATE BUYER", pan_number: "ABCDE1234F" }]
    : [{ id: "1", invoiceNumber: "1", invoice_date: "2026-07-10", type: "OUTWARD", items: [], subtotal: 1000.2, totalTax: 30, roundedOff: -0.2, total: 1030 }]),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })), post } }));
vi.mock("@/utils/generateReportExcel", () => ({
  downloadReportExcel: (data: { customers: unknown[]; firm?: string | null; period?: string }, name: string) => {
    if (excel.fails) throw new Error("Sheet name cannot contain : \\\\ / ? * [ ]");
    excel.names.push(name);
    excel.customers = data.customers;
    excel.titles.push({ firm: data.firm, period: data.period });
  },
}));
vi.mock("@/utils/csv", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/csv")>()),
  downloadCSV: (text: string, name: string) => { csv.names.push(name); csv.texts.push(text); },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
});
beforeEach(() => localStorage.setItem("gst_access_token", "token"));
afterEach(() => { excel.names = []; excel.customers = []; excel.titles = []; excel.fails = false; more.customers = false; more.gate = null; csv.names = []; csv.texts = []; toast.mockClear(); post.mockClear(); localStorage.clear(); });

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
    // A total is its subtotal, tax and round-off: without the round-off no row added up (review of G8, M3).
    expect(csv.texts[0]).toContain("Subtotal,Tax,Round off,Total");
    expect(csv.texts[0]).toContain("1000.2,30,-0.2,1030");
  });

  // Review of G6: the preview named "GST Report 2026-27.xlsx", and a sales-only and a purchases-only download one name.
  it("show the preview the file it downloads", async () => {
    renderReports();
    fireEvent.click(screen.getAllByRole("button", { name: /Excel Report/ })[0]);
    expect(await screen.findByText(/ALL-FIRMS_FY2026-27_GST-report\.xlsx/)).toBeInTheDocument();
  });

  it("say which kind of bill a filtered download holds", async () => {
    renderReports();
    const typePicker = screen.getAllByDisplayValue(/./).find((select) => within(select).queryByText("Purchases"));
    fireEvent.change(typePicker as HTMLElement, { target: { value: "INWARD" } });
    await downloadExcel();
    await waitFor(() => expect(excel.names).toEqual(["ALL-FIRMS_FY2026-27_GST-report-purchases.xlsx"]));
    fireEvent.change(typePicker as HTMLElement, { target: { value: "OUTWARD" } });
    fireEvent.click(screen.getAllByRole("button", { name: /^CSV$/ })[0]);
    await waitFor(() => expect(csv.names).toEqual(["ALL-FIRMS_FY2026-27_report-sales.csv"]));
  });

  // Review of G6: an unregistered buyer past the first 1,000 lost the PAN a CA looks for on large cash sales.
  it("give the Excel every customer when there are more than the page loads", async () => {
    more.customers = true;
    renderReports();
    await downloadExcel();
    await waitFor(() => expect(excel.customers).toEqual(expect.arrayContaining([expect.objectContaining({ id: "1001", pan_number: "ABCDE1234F" })])));
  });

  // Review of G6, round 2: it fetched every customer with nothing on screen, and a second click saved a second file.
  it("says it's preparing while it gathers them, and takes one click", async () => {
    more.customers = true;
    let release: (rows: unknown[]) => void = () => {};
    more.gate = new Promise((done) => { release = done; });
    renderReports();
    await downloadExcel();
    const button = await screen.findByRole("button", { name: /Preparing/ });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    release([{ id: "1", name: "FIRST BUYER" }]);
    await waitFor(() => expect(excel.names).toHaveLength(1));
  });

  it("asks for no more customers when the page has them all", async () => {
    renderReports();
    await downloadExcel();
    await waitFor(() => expect(excel.customers).toEqual([{ id: "1", name: "FIRST BUYER" }]));
  });

  it("say so when the Excel can't be made", async () => {
    excel.fails = true;
    renderReports();
    await downloadExcel();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't make the Excel", variant: "destructive" })));
  });
});

// C-39: the Excel's Summary is titled with the firm and the period, as the file is named; it said "ALL FIRMS" and no period.
describe("Reports' Excel title", () => {
  it("names the firm picked and the period", async () => {
    renderReports();
    const firmPicker = screen.getAllByDisplayValue(/./).find((select) => within(select).queryByText("AARAV JEWELLERS"));
    fireEvent.change(firmPicker as HTMLElement, { target: { value: "1" } });
    await downloadExcel();
    await waitFor(() => expect(excel.titles).toEqual([{ firm: "AARAV JEWELLERS", period: "FY 2026-27" }]));
  });

  it("names no firm when all are picked", async () => {
    renderReports();
    await downloadExcel();
    await waitFor(() => expect(excel.titles).toEqual([{ firm: null, period: "FY 2026-27" }]));
  });
});
