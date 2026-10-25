/**
 * The GST page's figures. A period begins with the credit earlier months left, which the server works out month by
 * month (C-01); the page took the ECRRS balance (credit reversed and not yet reclaimed, which can't pay tax) for it and
 * counted it in every period. The credit a firm had on the portal when it started is now entered once, for the month
 * it was the balance at the start of (C-06). The trend plots tax (C-13), the tables show paise (C-21), and the CSV's
 * cash/bank split is the period's (C-22).
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import GSTSummary from "./GSTSummary";
import { formatCompactCurrency } from "@/utils/mockData";
import { formatMoney } from "@/utils/money";

const { get, update, firms, perm, filed } = vi.hoisted(() => ({
  perm: { admin: true },
  filed: { periods: [] as { id: number; year: number; month: number }[], pages: null as null | unknown[] },
  get: vi.fn(),
  update: vi.fn().mockResolvedValue({}),
  firms: [{
    id: "1", name: "AARAV JEWELLERS", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN",
    opening_credit_cgst: "0.00", opening_credit_sgst: "0.00", opening_credit_igst: "0.00", opening_credit_month: null as string | null,
  }],
}));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: firms, update }),
  // Every page, as the real one walks `next`.
  fetchAllPages: async (url: string) => {
    const rows: unknown[] = [];
    for (let next: string | null = url; next;) {
      const page = (await get(next)).data as { results?: unknown[]; next?: string | null } | unknown[] | undefined;
      rows.push(...(Array.isArray(page) ? page : page?.results ?? []));
      next = Array.isArray(page) ? null : page?.next ?? null;
    }
    return rows;
  },
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: perm.admin }) }));

const heads = (cgst: number, sgst: number, igst = 0) => ({ cgst, sgst, igst, total: cgst + sgst + igst });
const zero = heads(0, 0);

/** The summary for one firm (brought forward, cash, carried on), or across firms when `brought` is null. */
function summary(brought: ReturnType<typeof heads> | null, cash: ReturnType<typeof heads> | null, carried: ReturnType<typeof heads> | null) {
  return {
    rate_slabs: { outward: [], inward: [] }, hsn_summary: [],
    gstr3b: { output_tax: zero, input_tax_credit: zero, net_payable: cash, itc_carry_forward: carried },
    gstr3b_table4: {
      ...Object.fromEntries(["a_1_imports_goods", "a_2_imports_services", "a_3_rcm", "a_4_isd", "a_5_all_other_itc", "a_total",
        "b_1_non_reclaimable", "b_2_reclaimable", "b_total", "c_net_itc", "d_1_reclaimed", "d_2_ineligible"]
        .map((row) => [row, { cgst: 0, sgst: 0, igst: 0 }])),
      ecrrs_opening_balance: null, ecrrs_closing_balance: null,
    },
    itc_aging: { buckets: {}, urgent_invoices: [] },
    credit_brought_forward: brought,
    effective: {
      carry_forward_itc: brought?.total ?? 0, current_itc: 0, effective_itc: brought?.total ?? 0,
      effective_net_tax: cash ? cash.total : null, effective_cash: cash, effective_carry_forward: carried,
    },
  };
}

// September: Rs 1.32 crore of sales and Rs 2.75 crore of purchases, carrying Rs 3.6 lakh of tax and Rs 6.9 lakh of credit.
const STATS = {
  totals: { outward: 13200000, inward: 27500000 },
  monthly: [{ month: 9, year: 2026, outward_total: 13200000, inward_total: 27500000, outward_tax: 361537.4, inward_tax: 685070.17 }],
};

// The period's cash/bank split, as the reconciliation endpoint gives it for the dates asked.
const RECON = {
  fy: "2026-27", quarters: [], checks: [], total: { gstr3b: {}, b2b: {}, b2c: {}, invoice_count: 1 },
  payment_split: [{ mode: "bank", invoice_count: 1, gross: "10300.00", taxable: "10000.00", cgst: "0.00", sgst: "0.00", igst: "300.00", share_pct: "100.0000" }],
};

// The export for one firm and part of a month: no 6.1 cash of its own.
const EXPORT = { gstr1: { b2b: [], b2cs: [], b2cl: [], hsn: [] }, gstr3b: { sup_details: {}, itc_elg: {}, tax_pmt: null },
  gstr2b: { inward_invoices: [] }, warnings: [] };

function answer(perFirm: ReturnType<typeof summary>) {
  get.mockImplementation((url: string) => Promise.resolve({
    data: url.startsWith("invoices/stats") ? STATS : url.startsWith("reconciliation") ? RECON : url.startsWith("invoices/gst_summary")
      ? (url.includes("business_id=") ? perFirm : { ...summary(null, null, null), net_payable_reason: "per_gstin" })
      : url.startsWith("itc-ledger")
        ? { opening_cgst: "0.00", opening_sgst: "0.00", opening_igst: "0.00", opening_as_of: null }
        : url.startsWith("filed-periods") ? (filed.pages ? filed.pages[url.includes("page=2") ? 1 : 0] : filed.periods)
        : url.startsWith("invoices/gstr_export") ? EXPORT : {},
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
  perm.admin = true;
  filed.periods = [];
  filed.pages = null;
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
    expect(card("Credit brought forward")).toHaveAttribute("title", "₹12,109.89");
    expect(within(card("Net Tax")).getByText("Payable · ₹8,182.40 carried on to October")).toBeInTheDocument();
    const row = screen.getByText("+ Credit brought forward").closest("tr") as HTMLElement;
    expect(within(row).getByText("₹12,109.89")).toBeInTheDocument();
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

describe("the monthly tax trend (C-13)", () => {
  it("plots tax and credit, not sales and purchases", async () => {
    answer(summary(null, null, null));
    renderPage();
    const trend = screen.getByRole("heading", { name: "Monthly tax trend" }).closest(".elevated-card") as HTMLElement;
    await waitFor(() => expect(within(trend).getByText(formatCompactCurrency(361537.4))).toBeInTheDocument());
    expect(within(trend).getByText(formatCompactCurrency(685070.17))).toBeInTheDocument();
  });
});

describe("the GST page's figures (C-21)", () => {
  it("shows paise, so a row adds up", async () => {
    const perFirm = summary(zero, zero, zero);
    perFirm.rate_slabs.outward = [{ rate: 3, taxable: 268834.45, cgst: 336.22, sgst: 336.21, igst: 0, total: 269506.88, invoice_count: 2 }] as never;
    answer(perFirm);
    renderPage();
    pickFirm();
    await waitFor(() => expect(screen.getByText("₹2,68,834.45")).toBeInTheDocument());
    expect(screen.getByText("₹672.43")).toBeInTheDocument();
    expect(screen.getByText("₹2,69,506.88")).toBeInTheDocument();
  });
});

describe("the summary CSV's cash/bank split (C-22)", () => {
  it("is the period's, IGST included", async () => {
    localStorage.setItem("gst_export_split_pref", "1");
    const saved: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => { saved.push(blob); return "blob:csv"; }) as never;
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    answer(summary(zero, zero, zero));
    renderPage();
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    fireEvent.click(screen.getByRole("button", { name: /Download CSV/ }));
    await waitFor(() => expect(saved).toHaveLength(1));
    const asked = get.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("reconciliation"));
    expect(asked).toEqual([expect.stringContaining("start_date=2026-09-01&end_date=2026-09-30")]);
    const csv = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(saved[0]);
    });
    expect(csv).toContain("Mode,Invoices,Gross,Taxable,CGST,SGST,IGST,Share %");
    expect(csv).toContain("bank,1,10300.00,10000.00,0.00,0.00,300.00,100.0000");
  });
});

describe("review of C-01 and C-06", () => {
  const asked = (prefix: string) => get.mock.calls.filter(([url]) => String(url).startsWith(prefix)).length;

  it("shows a portal balance inside the period, and what it replaced, so the summary adds up", async () => {
    const perFirm = summary(heads(500, 500), heads(300, 300), zero);
    Object.assign(perFirm, { opening_applied: { month: "2026-10-01", portal: zero, replaced: heads(500, 500) } });
    answer(perFirm);
    renderPage();
    pickFirm();
    const row = (await screen.findByText("± Portal balance, start of October 2026")).closest("tr") as HTMLElement;
    expect(within(row).getByText(formatMoney(-1000))).toBeInTheDocument();
    expect(within(row).getByText("in place of ₹1,000.00")).toBeInTheDocument();
    // So the credit to set against the tax is the period's own and the portal's, not the Rs 1,000 replaced.
    const effective = screen.getByText("= Effective ITC").closest("tr") as HTMLElement;
    expect(within(effective).queryByText("₹500.00")).toBeNull();
  });

  it("says why part of a month has no net tax", async () => {
    const perFirm = summary(null, null, null);
    Object.assign(perFirm, { net_payable_note: "Net tax is worked out per return month: pick whole months to see it.",
      net_payable_reason: "per_month" });
    answer(perFirm);
    renderPage();
    pickFirm();
    await waitFor(() => expect(within(card("Net Tax")).getByText(/per return month/)).toBeInTheDocument());
    expect(within(card("Credit brought forward")).getByText(/per return month/)).toBeInTheDocument();
  });

  it("works the GSTR-3B tab out again once the starting credit is saved", async () => {
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?tab=itc-ledger");
    pickFirm();
    const form = await screen.findByRole("region", { name: "Credit on the GST portal when you started" });
    await waitFor(() => expect(asked("invoices/gstr_export")).toBeGreaterThan(0));
    const before = asked("invoices/gstr_export");
    fireEvent.change(within(form).getByLabelText("As at the start of"), { target: { value: "2026-04" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save credit balance" }));
    await waitFor(() => expect(asked("invoices/gstr_export")).toBeGreaterThan(before));
  });

  it("warns that a filed month after the chosen one will show other figures", async () => {
    filed.periods = [{ id: 1, year: 2026, month: 9 }];
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?tab=itc-ledger");
    pickFirm();
    const form = await screen.findByRole("region", { name: "Credit on the GST portal when you started" });
    fireEvent.change(within(form).getByLabelText("As at the start of"), { target: { value: "2026-04" } });
    expect(await within(form).findByText(/September 2026 is filed/)).toBeInTheDocument();
  });

  it("warns for a filed month that is the chosen one", async () => {
    filed.periods = [{ id: 1, year: 2026, month: 4 }];
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?tab=itc-ledger");
    pickFirm();
    const form = await screen.findByRole("region", { name: "Credit on the GST portal when you started" });
    fireEvent.change(within(form).getByLabelText("As at the start of"), { target: { value: "2026-04" } });
    expect(await within(form).findByText(/April 2026 is filed/)).toBeInTheDocument();
  });

  it("lets only an admin change the starting credit", async () => {
    perm.admin = false;
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?tab=itc-ledger");
    pickFirm();
    const form = await screen.findByRole("region", { name: "Credit on the GST portal when you started" });
    expect(within(form).getByRole("button", { name: "Save credit balance" })).toBeDisabled();
    expect(within(form).getByText("Only an admin can change this.")).toBeInTheDocument();
  });

  it("says which balance to take from the portal", async () => {
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?tab=itc-ledger");
    pickFirm();
    const form = await screen.findByRole("region", { name: "Credit on the GST portal when you started" });
    expect(within(form).getByText(/after the last return you filed/)).toBeInTheDocument();
  });

  it("shows IGST in the reconciliation's cash/bank split", async () => {
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?tab=recon");
    pickFirm();
    const header = await screen.findByText("Payment mode");
    const table = header.closest("table") as HTMLElement;
    expect(within(table).getByText("IGST")).toBeInTheDocument();
    expect(within(table).getByText("₹300.00")).toBeInTheDocument();
  });
});

describe("re-review of C-01 and C-06", () => {
  const ledger = async () => {
    renderPage("/billing/gst-summary?tab=itc-ledger");
    pickFirm();
    return screen.findByRole("region", { name: "Credit on the GST portal when you started" });
  };

  it("says nothing of why while the firm's figures are coming", async () => {
    get.mockImplementation((url: string) => (String(url).includes("business_id=")
      ? new Promise(() => {})
      : Promise.resolve({ data: url.startsWith("invoices/gst_summary") ? { ...summary(null, null, null), net_payable_reason: "per_gstin" } : {} })));
    renderPage();
    await waitFor(() => expect(within(card("Net Tax")).getByText("Pick one firm: it's per GSTIN")).toBeInTheDocument());
    pickFirm();
    await waitFor(() => expect(within(card("Net Tax")).queryByText("Pick one firm: it's per GSTIN")).toBeNull());
    expect(within(card("Net Tax")).queryByText(/per return month/)).toBeNull();
  });

  it("keeps no other period's figures when the firm's can't be had", async () => {
    get.mockImplementation((url: string) => (String(url).startsWith("invoices/gst_summary") && String(url).includes("business_id=")
      ? Promise.reject(new Error("offline"))
      : Promise.resolve({ data: url.startsWith("invoices/gst_summary") ? { ...summary(null, null, null), net_payable_reason: "per_gstin" } : {} })));
    renderPage();
    await waitFor(() => expect(within(card("Net Tax")).getByText("Pick one firm: it's per GSTIN")).toBeInTheDocument());
    pickFirm();
    // Once the firm's request has failed, not before.
    await waitFor(() => expect(get.mock.calls.some(([url]) => String(url).startsWith("invoices/gst_summary")
      && String(url).includes("business_id="))).toBe(true));
    await new Promise((settle) => setTimeout(settle, 50));
    expect(within(card("Net Tax")).queryByText("Pick one firm: it's per GSTIN")).toBeNull();
  });

  it("says it couldn't load the firm's figures, not that nothing is payable", async () => {
    // Re-review of C-01: with the figures cleared, the page's zero fallbacks read "Rs 0 payable", in green.
    get.mockImplementation((url: string) => (String(url).startsWith("invoices/gst_summary") && String(url).includes("business_id=")
      ? Promise.reject(new Error("offline"))
      : Promise.resolve({ data: url.startsWith("invoices/gst_summary") ? { ...summary(null, null, null), net_payable_reason: "per_gstin" } : {} })));
    renderPage();
    pickFirm();
    expect(await within(card("Net Tax")).findByText("Couldn't load: try again")).toBeInTheDocument();
    expect(within(card("Net Tax")).getByText("—")).toBeInTheDocument();
    const row = screen.getByText("Net Tax Payable").closest("tr") as HTMLElement;
    expect(within(row).queryByText("₹0.00")).toBeNull();
  });

  it("drops the failure once the figures come", async () => {
    let failOnce = true;
    get.mockImplementation((url: string) => {
      if (String(url).startsWith("invoices/gst_summary") && String(url).includes("business_id=")) {
        if (failOnce) { failOnce = false; return Promise.reject(new Error("offline")); }
        return Promise.resolve({ data: summary(zero, heads(250, 250), zero) });
      }
      return Promise.resolve({ data: url.startsWith("invoices/gst_summary") ? { ...summary(null, null, null), net_payable_reason: "per_gstin" } : {} });
    });
    renderPage();
    pickFirm();
    expect(await within(card("Net Tax")).findByText("Couldn't load: try again")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    await waitFor(() => expect(card("Net Tax")).toHaveAttribute("title", "₹500.00"));
    expect(within(card("Net Tax")).queryByText("Couldn't load: try again")).toBeNull();
    // Nor does it linger where there is no figure for another reason.
    fireEvent.change(screen.getByDisplayValue("AARAV JEWELLERS"), { target: { value: "all" } });
    expect(await within(card("Net Tax")).findByText("Pick one firm: it's per GSTIN")).toBeInTheDocument();
  });

  it("gives row 6.1 the reason too", async () => {
    answer({ ...summary(null, null, null), net_payable_reason: "per_month" } as never);
    renderPage("/billing/gst-summary?tab=gstr3b");
    pickFirm();
    const row = (await screen.findByText("6.1 — Net Tax Payable")).closest("tr") as HTMLElement;
    await waitFor(() => expect(within(row).getAllByText("Worked out per return month: pick whole months")).toHaveLength(3));
  });

  it("names a filed month only when the balance would change", async () => {
    Object.assign(firms[0], { opening_credit_cgst: "100.00", opening_credit_sgst: "100.00", opening_credit_month: "2026-04-01" });
    filed.periods = [{ id: 1, year: 2026, month: 9 }];
    answer(summary(zero, zero, zero));
    const form = await ledger();
    expect(within(form).queryByText(/is filed/)).toBeNull();
    fireEvent.change(within(form).getByLabelText("CGST"), { target: { value: "250" } });
    expect(within(form).getByText(/September 2026 is filed/)).toBeInTheDocument();
  });

  it("reads every page of the filed months", async () => {
    // 15 a page, newest first: September 2026 is on the second.
    const later = Array.from({ length: 15 }, (_, i) => ({ id: 100 + i, year: 2026 + Math.floor((9 + i) / 12), month: ((9 + i) % 12) + 1 }));
    filed.pages = [{ results: later, next: "filed-periods/?business_id=1&page=2" }, { results: [{ id: 1, year: 2026, month: 9 }], next: null }];
    answer(summary(zero, zero, zero));
    const form = await ledger();
    fireEvent.change(within(form).getByLabelText("As at the start of"), { target: { value: "2026-04" } });
    expect(await within(form).findByText(/September 2026 and 15 later months are filed/)).toBeInTheDocument();
  });

  it("shows a portal balance that takes credit away as a loss, not in green", async () => {
    const perFirm = summary(heads(500, 500), heads(300, 300), zero);
    Object.assign(perFirm, { opening_applied: { month: "2026-10-01", portal: zero, replaced: heads(500, 500) } });
    answer(perFirm);
    renderPage();
    pickFirm();
    const row = (await screen.findByText("± Portal balance, start of October 2026")).closest("tr") as HTMLElement;
    expect(within(row).getByText(formatMoney(-1000))).toHaveClass("text-destructive");
  });
});
