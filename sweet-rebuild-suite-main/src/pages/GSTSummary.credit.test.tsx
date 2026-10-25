/**
 * The GST page's credit (C-01, C-06). A period begins with the credit earlier months left, which the server works out
 * month by month; the page took the ECRRS balance (credit reversed and not yet reclaimed, which can't pay tax) for it
 * and counted it in every period. The credit a firm had on the portal when it started is now entered once, for the
 * month it was the balance at the start of.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import GSTSummary from "./GSTSummary";

const { get, update, firms } = vi.hoisted(() => ({
  get: vi.fn(),
  update: vi.fn().mockResolvedValue({}),
  firms: [{
    id: "1", name: "AARAV JEWELLERS", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN",
    opening_credit_cgst: "0.00", opening_credit_sgst: "0.00", opening_credit_igst: "0.00", opening_credit_month: null as string | null,
  }],
}));

vi.mock("@/hooks/useDataStore", () => ({ useBusinesses: () => ({ items: firms, update }) }));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: true }) }));

const heads = (cgst: number, sgst: number, igst = 0) => ({ cgst, sgst, igst, total: cgst + sgst + igst });
const zero = heads(0, 0);

/** The summary for one firm (brought forward, cash, carried on), or across firms when `brought` is null. */
function summary(brought: ReturnType<typeof heads> | null, cash: ReturnType<typeof heads> | null, carried: ReturnType<typeof heads> | null) {
  return {
    rate_slabs: { outward: [], inward: [] }, hsn_summary: [],
    gstr3b: { output_tax: zero, input_tax_credit: zero, net_payable: cash, itc_carry_forward: carried },
    gstr3b_table4: { ecrrs_opening_balance: null, ecrrs_closing_balance: null },
    itc_aging: { buckets: {}, urgent_invoices: [] },
    credit_brought_forward: brought,
    effective: {
      carry_forward_itc: brought?.total ?? 0, current_itc: 0, effective_itc: brought?.total ?? 0,
      effective_net_tax: cash ? cash.total : null, effective_cash: cash, effective_carry_forward: carried,
    },
  };
}

function answer(perFirm: ReturnType<typeof summary>) {
  get.mockImplementation((url: string) => Promise.resolve({
    data: url.startsWith("invoices/gst_summary")
      ? (url.includes("business_id=") ? perFirm : summary(null, null, null))
      : url.startsWith("itc-ledger")
        ? { opening_cgst: "0.00", opening_sgst: "0.00", opening_igst: "0.00", opening_as_of: null }
        : url.startsWith("filed-periods") ? [] : {},
  }));
}

beforeAll(() => {
  // recharts' ResponsiveContainer watches its size.
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
});

// The page asks the API only when someone is logged in.
beforeEach(() => localStorage.setItem("gst_access_token", "token"));

afterEach(() => {
  localStorage.clear();
  get.mockReset();
  update.mockClear();
  Object.assign(firms[0], { opening_credit_cgst: "0.00", opening_credit_sgst: "0.00", opening_credit_igst: "0.00", opening_credit_month: null });
});

function renderPage(url = "/billing/gst-summary") {
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
          <Route path="/billing/gst-summary" element={<GSTSummary />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

const pickFirm = () => fireEvent.change(screen.getByDisplayValue("All Businesses"), { target: { value: "1" } });
const card = (label: string) => screen.getByText(label, { selector: "p" }).parentElement as HTMLElement;

describe("the GST page's credit brought forward (C-01)", () => {
  it("shows the credit the period begins with, and the month the rest goes on to", async () => {
    answer(summary(heads(6054.95, 6054.94), zero, heads(4091.2, 4091.2)));
    renderPage();
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    await waitFor(() => expect(within(card("Credit brought forward")).getByText("Unused credit from earlier months")).toBeInTheDocument());
    expect(card("Credit brought forward")).toHaveAttribute("title", "₹12,110");
    expect(within(card("Net Tax")).getByText("Payable · ₹8,182.40 carried on to October")).toBeInTheDocument();
    const row = screen.getByText("+ Credit brought forward").closest("tr") as HTMLElement;
    expect(within(row).getByText("₹12,110")).toBeInTheDocument();
    expect(screen.queryByText(/Carry-fwd/)).toBeNull();
  });

  it("names the year the rest goes on to, for a year", async () => {
    answer(summary(zero, zero, heads(100, 100)));
    renderPage();
    pickFirm();
    await waitFor(() => expect(within(card("Net Tax")).getByText("Payable · ₹200.00 carried on to April 2027")).toBeInTheDocument());
  });

  it("shows none across firms: it's per GSTIN", async () => {
    answer(summary(zero, zero, zero));
    renderPage();
    await waitFor(() => expect(get).toHaveBeenCalled());
    await waitFor(() => expect(within(card("Credit brought forward")).getByText("Pick one firm: it's per GSTIN")).toBeInTheDocument());
    expect(within(card("Credit brought forward")).getByText("—")).toBeInTheDocument();
  });
});

describe("the credit on the GST portal when the firm started (C-06)", () => {
  const openLedger = async () => {
    renderPage("/billing/gst-summary?tab=itc-ledger");
    pickFirm();
    return screen.findByRole("region", { name: "Credit on the GST portal when you started" });
  };

  it("is saved for the month it was the balance at the start of, and the summary is worked out again", async () => {
    answer(summary(zero, zero, zero));
    const form = await openLedger();
    fireEvent.change(within(form).getByLabelText("As at the start of"), { target: { value: "2026-04" } });
    fireEvent.change(within(form).getByLabelText("CGST"), { target: { value: "30000" } });
    fireEvent.change(within(form).getByLabelText("SGST"), { target: { value: "30000" } });
    const asked = get.mock.calls.filter(([url]) => String(url).startsWith("invoices/gst_summary")).length;
    fireEvent.click(within(form).getByRole("button", { name: "Save credit balance" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("1", {
      opening_credit_month: "2026-04-01", opening_credit_cgst: "30000", opening_credit_sgst: "30000", opening_credit_igst: "0.00",
    }));
    await waitFor(() => expect(get.mock.calls.filter(([url]) => String(url).startsWith("invoices/gst_summary")).length).toBeGreaterThan(asked));
  });

  it("asks for the month before saving a balance: without one it would count nowhere", async () => {
    answer(summary(zero, zero, zero));
    const form = await openLedger();
    fireEvent.change(within(form).getByLabelText("CGST"), { target: { value: "30000" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save credit balance" }));
    expect(update).not.toHaveBeenCalled();
  });

  it("shows the balance saved, for its month", async () => {
    Object.assign(firms[0], { opening_credit_cgst: "30000.00", opening_credit_sgst: "30000.00", opening_credit_month: "2026-04-01" });
    answer(summary(zero, zero, zero));
    const form = await openLedger();
    expect(within(form).getByLabelText("As at the start of")).toHaveValue("2026-04");
    expect(within(form).getByLabelText("CGST")).toHaveValue(30000);
  });

  it("keeps the ECRRS balance apart: credit reversed, never counted as credit", async () => {
    answer(summary(zero, zero, zero));
    await openLedger();
    expect(screen.getByRole("heading", { name: "ITC reversed, not yet reclaimed (ECRRS)" })).toBeInTheDocument();
    expect(screen.getByText(/Never counted as credit you can use/)).toBeInTheDocument();
  });
});
