/**
 * Net tax on Reports is per GSTIN (C-05). With "All" it netted one firm's credit against another firm's tax, and it
 * took the ECRRS balance as credit; one firm's figure is now the GST page's own, paid month by month from the credit
 * brought forward.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Reports from "./Reports";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "AARAV JEWELLERS" }, { id: "2", name: "MEERA ORNAMENTS" }, { id: "3", name: "KIRAN JEWELLERS" }] }),
  useCustomers: () => ({ items: [] }),
  // Output tax Rs 69,832.92 and ITC Rs 65,166.84 across the firms: "Rs 4.7k payable" by subtraction.
  useDashboardStats: () => ({
    data: { totals: { outward: 2400000, inward: 2200000, tax: 69832.92, inward_tax: 65166.84, count: 9, outward_count: 5, inward_count: 4 },
            monthly: [], tax_distribution: {}, top_customers: [], top_products: [] },
    isLoading: false,
  }),
  mapDjangoInvoice: (row: unknown) => row,
  fetchAllPages: () => Promise.resolve([]),
}));
vi.mock("@/utils/api", () => ({ default: { get } }));

const heads = (cgst: number, sgst: number) => ({ cgst, sgst, igst: 0, total: cgst + sgst });

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
});
beforeEach(() => {
  localStorage.setItem("gst_access_token", "token");
  get.mockImplementation((url: string) => Promise.resolve({
    data: !url.startsWith("invoices/gst_summary") ? {}
      : url.includes("business_id=1")
        ? { credit_brought_forward: heads(6054.95, 6054.94),
            effective: { effective_net_tax: 6223.43, effective_carry_forward: heads(0, 0) } }
        // The GST page's 3B for a firm whose notes took ₹5,017.20 off its bills' tax: one head below nothing.
        : url.includes("business_id=3")
          ? { credit_brought_forward: heads(0, 0), effective: { effective_net_tax: 0, effective_carry_forward: heads(0, 0) },
              gstr3b: { output_tax: { cgst: 30000, sgst: 30000, igst: -500, total: 59500 }, credit_notes: { count: 2, total: 5017.2 } } }
        : url.includes("business_id=2")
          ? { credit_brought_forward: heads(100, 100), effective: { effective_net_tax: 0, effective_carry_forward: heads(50, 50) } }
        // Across firms there is no net tax: it is per GSTIN.
        : { credit_brought_forward: null, effective: { effective_net_tax: null, effective_carry_forward: null } },
  }));
});
afterEach(() => { localStorage.clear(); get.mockReset(); });

function renderReports() {
  render(
    <MemoryRouter initialEntries={["/billing/reports"]}>
      <Routes>
        <Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
          <Route path="/billing/reports" element={<Reports />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

const card = (label: string) => screen.getByText(label, { selector: "p" }).closest(".stat-card") as HTMLElement;
const pickFirm = (id: string) => {
  const firmPicker = screen.getAllByDisplayValue(/./).find((select) => within(select).queryByText("AARAV JEWELLERS"));
  fireEvent.change(firmPicker as HTMLElement, { target: { value: id } });
};
const askedSummary = () => get.mock.calls.filter(([url]) => String(url).startsWith("invoices/gst_summary"));

describe("Reports' net tax (C-05)", () => {
  it("shows none across firms: one firm's credit can't pay another's tax", async () => {
    renderReports();
    await waitFor(() => expect(within(card("Net Tax")).getByText("Pick one firm: it's per GSTIN")).toBeInTheDocument());
    expect(within(card("Net Tax")).getByText("—")).toBeInTheDocument();
    expect(within(card("Credit brought forward")).getByText("—")).toBeInTheDocument();
    expect(askedSummary()).toEqual([]);
  });

  it("shows one firm's cash due after the credit it brought forward, as the GST page does", async () => {
    renderReports();
    pickFirm("1");
    await waitFor(() => expect(card("Net Tax")).toHaveAttribute("title", "₹6,223"));
    expect(within(card("Net Tax")).getByText("Payable after ITC (Rule 88A)")).toBeInTheDocument();
    expect(card("Credit brought forward")).toHaveAttribute("title", "₹12,110");
  });

  it("says what credit goes on to the next period", async () => {
    renderReports();
    pickFirm("2");
    await waitFor(() => expect(within(card("Net Tax")).getByText("Payable · ₹100.00 carried on")).toBeInTheDocument());
  });

  it("shows none again once All is picked back", async () => {
    renderReports();
    pickFirm("1");
    await waitFor(() => expect(card("Net Tax")).toHaveAttribute("title", "₹6,223"));
    pickFirm("all");
    expect(within(card("Net Tax")).getByText("—")).toBeInTheDocument();
  });

  it("ignores a firm's answer that comes after another choice", async () => {
    let answerLate: (value: unknown) => void = () => {};
    get.mockImplementation(() => new Promise((resolve) => { answerLate = resolve; }));
    renderReports();
    pickFirm("1");
    await waitFor(() => expect(askedSummary()).toHaveLength(1));
    pickFirm("all");
    answerLate({ data: { credit_brought_forward: heads(1, 1), effective: { effective_net_tax: 99, effective_carry_forward: heads(0, 0) } } });
    await new Promise((settle) => setTimeout(settle, 0));
    expect(within(card("Net Tax")).getByText("—")).toBeInTheDocument();
  });
});

describe("Reports' net tax while it loads (review of C-05)", () => {
  it("says it is loading, not to pick a firm", async () => {
    get.mockImplementation(() => new Promise(() => {}));
    renderReports();
    pickFirm("1");
    expect(await within(card("Net Tax")).findByText("Loading…")).toBeInTheDocument();
  });

  it("says when the firm's figures couldn't be had", async () => {
    get.mockImplementation(() => Promise.reject(new Error("offline")));
    renderReports();
    pickFirm("1");
    expect(await within(card("Net Tax")).findByText("Couldn't load: try again")).toBeInTheDocument();
  });
});

// R1-F11: Output Tax was the bills' tax, before credit notes, beside a Net Tax that is after them.
describe("Reports' output tax and credit notes (R1-F11)", () => {
  it("says it is the bills' tax, before credit notes, across firms", async () => {
    renderReports();
    await waitFor(() => expect(within(card("Output Tax")).getByText("Bills, before credit notes")).toBeInTheDocument());
    expect(card("Output Tax")).toHaveAttribute("title", "₹69,833");
  });

  it("is the GST page's figure for one firm: net of its notes, no head below nothing", async () => {
    renderReports();
    pickFirm("3");
    await waitFor(() => expect(card("Output Tax")).toHaveAttribute("title", "₹60,000"));
    expect(within(card("Output Tax")).getByText("Net of credit notes, ₹5,017.20")).toBeInTheDocument();
  });
});
