/**
 * Reports' CA Excel takes the period's credit notes, for the same firm and dates as its bills, every page (C-30). A
 * purchases-only file takes none: notes are on the sales side.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Reports from "./Reports";

const { excel, get } = vi.hoisted(() => ({
  excel: { notes: [] as unknown[][] },
  get: vi.fn(),
}));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "AARAV JEWELLERS" }] }),
  useCustomers: () => ({ items: [{ id: "1", name: "FIRST BUYER" }], hasMore: false }),
  useDashboardStats: () => ({ data: { totals: {}, monthly: [], tax_distribution: {}, top_customers: [], top_products: [] }, isLoading: false }),
  mapDjangoInvoice: (row: unknown) => row,
  fetchAllPages: () => Promise.resolve([{ id: "1", invoiceNumber: "1", invoice_date: "2026-07-10", type: "OUTWARD", items: [], subtotal: 1000, totalTax: 30, total: 1030 }]),
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn(() => Promise.resolve({})) } }));
vi.mock("@/utils/generateReportExcel", () => ({
  downloadReportExcel: (data: { creditNotes?: unknown[] }) => { excel.notes.push(data.creditNotes ?? []); },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }), toast: vi.fn() }));

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
});
beforeEach(() => {
  localStorage.setItem("gst_access_token", "token");
  // Two pages of notes.
  get.mockImplementation((url: string) => Promise.resolve({
    data: !url.startsWith("credit-notes/") ? {}
      : url.includes("page=2") ? { count: 2, next: null, results: [{ id: 12, note_number: "CN/2026-27/2" }] }
      : { count: 2, next: "http://testserver/api/credit-notes/?page=2", results: [{ id: 11, note_number: "CN/2026-27/1" }] },
  }));
});
afterEach(() => { excel.notes = []; get.mockReset(); localStorage.clear(); });

const noteAsks = () => get.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("credit-notes/"))
  .map((url) => Object.fromEntries(new URL(url, "http://testserver/api/").searchParams));

function renderReports() {
  render(
    <MemoryRouter initialEntries={["/billing/reports"]}>
      <Routes><Route element={<Outlet context={{ selectedFY: "2026-27" }} />}><Route path="/billing/reports" element={<Reports />} /></Route></Routes>
    </MemoryRouter>,
  );
}
const pick = (option: string, value: string) => {
  const select = screen.getAllByDisplayValue(/./).find((s) => within(s).queryByText(option));
  fireEvent.change(select as HTMLElement, { target: { value } });
};
async function downloadExcel() {
  fireEvent.click(screen.getAllByRole("button", { name: /Excel Report/ })[0]);
  fireEvent.click(await screen.findByRole("button", { name: /Download Excel/ }));
}

describe("Reports' Excel and the period's credit notes (C-30)", () => {
  it("takes every page of the firm's notes for the same dates", async () => {
    renderReports();
    pick("AARAV JEWELLERS", "1");
    await downloadExcel();
    await waitFor(() => expect(excel.notes).toHaveLength(1));
    expect(excel.notes[0]).toEqual([{ id: 11, note_number: "CN/2026-27/1" }, { id: 12, note_number: "CN/2026-27/2" }]);
    expect(noteAsks()).toEqual([
      { business: "1", date_from: "2026-04-01", date_to: "2027-03-31", page_size: "200", page: "1" },
      { business: "1", date_from: "2026-04-01", date_to: "2027-03-31", page_size: "200", page: "2" },
    ]);
  });

  it("asks for every firm's notes with every firm picked", async () => {
    renderReports();
    await downloadExcel();
    await waitFor(() => expect(excel.notes).toHaveLength(1));
    expect(noteAsks()[0]).toEqual({ date_from: "2026-04-01", date_to: "2027-03-31", page_size: "200", page: "1" });
  });

  it("takes none in a purchases-only file", async () => {
    renderReports();
    pick("Purchases", "INWARD");
    await downloadExcel();
    await waitFor(() => expect(excel.notes).toHaveLength(1));
    expect(excel.notes[0]).toEqual([]);
    expect(noteAsks()).toEqual([]);
  });
});
