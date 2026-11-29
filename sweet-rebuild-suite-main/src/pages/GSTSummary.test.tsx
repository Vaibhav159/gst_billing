/**
 * The GST page's figures. A period begins with the credit earlier months left, which the server works out month by
 * month (C-01); the page took the ECRRS balance (credit reversed and not yet reclaimed, which can't pay tax) for it and
 * counted it in every period. The credit a firm had on the portal when it started is now entered once, for the month
 * it was the balance at the start of (C-06). The trend plots tax (C-13), the tables show paise (C-21), and the CSV's
 * cash/bank split is the period's (C-22).
 */
import { useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import GSTSummary from "./GSTSummary";
import { formatCompactCurrency, formatDate } from "@/utils/mockData";
import { formatMoney } from "@/utils/money";

const { get, update, firms, perm, filed, toast } = vi.hoisted(() => ({
  toast: vi.fn(),
  // admin: deletes (an admin's alone); create: makes records, as an editor and an admin do.
  perm: { admin: true, create: true },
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
  businessSlug: (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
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
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: perm.admin, canCreate: perm.create }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
const { reconFiles, partLoads } = vi.hoisted(() => ({ reconFiles: [] as string[], partLoads: { fail: false } }));
// A part of the app the page loads when it's needed: a test may make it one that can't load (review I-1).
vi.mock("@/utils/loadPart", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/utils/loadPart")>();
  return { ...real, loadPart: <T,>(load: () => Promise<T>) => (partLoads.fail ? Promise.reject(new real.PartLoadError()) : real.loadPart(load)) };
});
vi.mock("@/utils/generateReconExcel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/generateReconExcel")>()),
  downloadReconExcel: (_data: unknown, _split: boolean, name: string) => { reconFiles.push(name); },
}));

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
  // Rs 10,000.39 of silver at 3%: Rs 10,300.40 of lines, billed Rs 10,300.
  payment_split: [{ mode: "bank", invoice_count: 1, gross: "10300.00", taxable: "10000.39", cgst: "0.00", sgst: "0.00", igst: "300.01",
                    round_off: "-0.40", share_pct: "100.0000" }],
};

// The export (mutable for the GSTR-1 tab's tests) and the portal file's meta.
const BLANK_GSTR1 = { b2b: [], b2cs: [], b2cl: [], hsn: [] };
const EXPORT: { gstr1: Record<string, unknown>; gstr3b: Record<string, unknown>; gstr2b: unknown; warnings: unknown[] } = {
  gstr1: { ...BLANK_GSTR1 }, gstr3b: { sup_details: {}, itc_elg: {}, tax_pmt: null }, gstr2b: { inward_invoices: [] }, warnings: [] };
const PORTAL: { file: unknown; meta: Record<string, unknown> } = {
  file: {}, meta: { gstin: "08AAGPL3375F1ZO", fp: "092026", invoice_counts: { b2b: 0, b2cl: 0, b2cs: 0 }, skipped: [], warnings: [], issues: [] } };

function answer(perFirm: ReturnType<typeof summary>) {
  get.mockImplementation((url: string) => Promise.resolve({
    data: url.startsWith("invoices/stats") ? STATS : url.startsWith("reconciliation") ? RECON : url.startsWith("invoices/gst_summary")
      ? (url.includes("business_id=") ? perFirm : { ...summary(null, null, null), net_payable_reason: "per_gstin" })
      : url.startsWith("itc-ledger")
        ? { opening_cgst: "0.00", opening_sgst: "0.00", opening_igst: "0.00", opening_as_of: null }
        : url.startsWith("filed-periods") ? (filed.pages ? filed.pages[url.includes("page=2") ? 1 : 0] : filed.periods)
        : url.startsWith("invoices/gstr_export") ? EXPORT
        : url.startsWith("invoices/gstr1-portal-json") ? PORTAL : {},
  }));
}

beforeAll(() => {
  // recharts' ResponsiveContainer watches its size.
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
});

// The page asks the API only when someone is logged in.
beforeEach(() => localStorage.setItem("gst_access_token", "token"));

afterEach(() => {
  EXPORT.gstr1 = { ...BLANK_GSTR1 };
  PORTAL.meta.issues = [];
  localStorage.clear();
  perm.admin = true;
  perm.create = true;
  filed.periods = [];
  filed.pages = null;
  get.mockReset();
  update.mockClear();
  toast.mockClear();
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

  // Three in a row left a phone 49 px of text for 1234567.89 (D-08); jsdom has no layout, so this checks the classes.
  it("puts the three boxes one under another on a phone, and both rows of them three in a row from sm up (D-08)", async () => {
    answer(summary(zero, zero, zero));
    const form = await openLedger();
    const ecrrs = await screen.findByRole("region", { name: "ECRRS opening balance" });
    for (const box of [within(form).getByLabelText("CGST"), within(ecrrs).getByLabelText("CGST")]) {
      const row = box.closest(".grid") as HTMLElement;
      expect(row).toHaveClass("grid-cols-1", "sm:grid-cols-3");
      expect(row).not.toHaveClass("grid-cols-3");
    }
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
  it("gives a month's Outward Supply as its bills' totals, as the year's is (review of G8, M4)", async () => {
    // Lines of Rs 2,69,506.88, billed Rs 2,69,507: the lines' sum for a month beside the totals' for the year, the
    // months no longer added up to the year.
    const perFirm = { ...summary(zero, zero, zero), invoice_totals: { outward: 269507, inward: 0 } };
    perFirm.rate_slabs.outward = [{ rate: 3, taxable: 268834.45, cgst: 336.22, sgst: 336.21, igst: 0, total: 269506.88, invoice_count: 2 }] as never;
    answer(perFirm);
    renderPage();
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    const card = () => screen.getByText("Outward Supply").closest(".stat-card") as HTMLElement;
    await waitFor(() => expect(card()).toHaveAttribute("title", "₹2,69,507.00"));
    // The bills' totals hold their round-off, which the rate slabs beside it don't (review of PR 1, M6).
    expect(card()).toHaveTextContent("Sales + tax + round-off");
  });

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
    // An HSN code is what someone typed on a product: one starting with = ran as a formula (review of G7).
    answer({ ...summary(zero, zero, zero), hsn_summary: [{ hsn_code: "=1+2", qty: "1", taxable: "100", cgst: "1.5", sgst: "1.5", igst: "0", total: "103" }] as never[] });
    renderPage();
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    // The month's figures in hand before the file is written.
    await waitFor(() => expect(get.mock.calls.some(([url]) => String(url).startsWith("invoices/gst_summary") &&
      String(url).includes("start_date=2026-09-01") && String(url).includes("business_id="))).toBe(true));
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: /Download CSV/ }));
    await waitFor(() => expect(saved).toHaveLength(1));
    const asked = get.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("reconciliation"));
    expect(asked).toEqual([expect.stringContaining("start_date=2026-09-01&end_date=2026-09-30")]);
    const csv = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(saved[0]);
    });
    // The gross is the taxable, the tax and the round-off: without it, nothing cross-footed (review of G8, M3).
    expect(csv).toContain("Mode,Invoices,Gross,Taxable,CGST,SGST,IGST,Round off,Share %");
    // The mode as the CA Excel, the PDF and the bill list name it (B-29, review S-1): it wrote the stored "bank".
    expect(csv).toContain("Bank,1,10300.00,10000.39,0.00,0.00,300.01,-0.40,100.0000");
    expect(csv).toContain("'=1+2,1.000,100.00");
    // Through the guarded writer, marked UTF-8 (B-43, review of G7).
    const bytes = new Uint8Array(await new Promise<ArrayBuffer>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(saved[0]);
    }));
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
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

  it("lets only an admin change the ECRRS opening balance", async () => {
    // As the starting credit is (D-16, decided 26 Oct).
    perm.admin = false;
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?tab=itc-ledger");
    pickFirm();
    const card = await screen.findByRole("region", { name: "ECRRS opening balance" });
    expect(within(card).getByRole("button", { name: "Save Opening Balance" })).toBeDisabled();
    expect(within(card).getByText("Only an admin can change this.")).toBeInTheDocument();
  });

  it("ties the ECRRS amounts to their labels, and to why an editor can't save them", async () => {
    // The disabled Save can't take focus: someone tabbing through typed three amounts and never heard why (review of G9).
    perm.admin = false;
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?tab=itc-ledger");
    pickFirm();
    const card = await screen.findByRole("region", { name: "ECRRS opening balance" });
    expect(within(card).getByLabelText("CGST")).toHaveAccessibleDescription("Only an admin can change this.");
  });

  it("tells an editor on the GSTR-3B tab where to see the ECRRS opening balance, not to edit it", async () => {
    perm.admin = false;
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?tab=gstr3b");
    expect(await screen.findByText(/Select a single business above to see the ECRRS opening balance/)).toBeInTheDocument();
  });

  it("tells an editor with a firm picked to see the ITC Ledger tab, not to edit there", async () => {
    perm.admin = false;
    const base = summary(zero, zero, zero);
    answer({ ...base, gstr3b_table4: { ...base.gstr3b_table4,
      ecrrs_opening_balance: { cgst: 100, sgst: 100, igst: 0, as_of: "2026-04-01" } } } as never);
    renderPage("/billing/gst-summary?tab=gstr3b");
    pickFirm();
    expect(await screen.findByText((_, el) => el?.tagName === "P" && /See the ITC Ledger tab\.$/.test(el.textContent ?? "")))
      .toBeInTheDocument();
  });

  it("lets an admin change the ECRRS opening balance", async () => {
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?tab=itc-ledger");
    pickFirm();
    const card = await screen.findByRole("region", { name: "ECRRS opening balance" });
    expect(within(card).getByRole("button", { name: "Save Opening Balance" })).toBeEnabled();
    expect(within(card).queryByText("Only an admin can change this.")).toBeNull();
  });

  it("says which balance to take from the portal", async () => {
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?tab=itc-ledger");
    pickFirm();
    const form = await screen.findByRole("region", { name: "Credit on the GST portal when you started" });
    expect(within(form).getByText(/after the last return you filed/)).toBeInTheDocument();
  });

  it("shows IGST and the round-off in the reconciliation's cash/bank split", async () => {
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?tab=recon");
    pickFirm();
    const header = await screen.findByText("Payment mode");
    const table = header.closest("table") as HTMLElement;
    expect(within(table).getByText("IGST")).toBeInTheDocument();
    expect(within(table).getByText("₹300.01")).toBeInTheDocument();
    // Gross is taxable, tax and round-off (review of G8, M3).
    expect(within(table).getByText("Round off")).toBeInTheDocument();
    expect(within(table).getByText("-₹0.40")).toBeInTheDocument();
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

describe("the GSTR-1 tab (C-03, C-04, C-18)", () => {
  // September 2026 at AARAV: one dealer, one big sale sent to West Bengal, one consolidated row.
  const september = () => {
    EXPORT.gstr1 = {
      b2b: [{ ctin: "24TYDPZ8035S1ZX", inv: [{ inum: "48", idt: "09-09-2026", val: 319320, itms: [{ num: 1, itm_det: { txval: 310019.42, rt: 3, camt: 0, samt: 0, iamt: 9300.58 } }] }] }],
      b2cl: [{ pos: "19", inv: [{ id: 601, inum: "51", idt: "14-09-2026", val: 163165.15, itms: [{ num: 1, itm_det: { txval: 158412.77, rt: 3, iamt: 4752.38 } }] }] }],
      b2cs: [{ sply_ty: "INTRA", pos: "08", rt: 3, txval: 52701, camt: 790.52, samt: 790.51, iamt: 0 }],
      hsn: {},
    };
    fileHolds(310019.42, 158412.77, 52701, 3);
  };
  // The portal file's own taxable value by table, and its rows.
  const fileHolds = (b2b: number, b2cl: number, b2cs: number, rows: number) => {
    Object.assign(PORTAL.meta, {
      taxable_by_table: { b2b, b2cl, b2cs }, taxable_total: Math.round((b2b + b2cl + b2cs) * 100) / 100, rows });
  };
  const openTab = async (outwardTaxable: number) => {
    const perFirm = summary(zero, zero, zero);
    perFirm.rate_slabs.outward = [{ rate: 3, taxable: outwardTaxable, cgst: 0, sgst: 0, igst: 0, total: outwardTaxable, invoice_count: 3 }] as never;
    answer(perFirm);
    renderPage("/billing/gst-summary?tab=gstr1");
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    return screen.findByRole("heading", { name: "GSTR-1 — Outward Supplies" });
  };
  const totals = async () => (await screen.findByText(/^Taxable value (in the portal file|by table)$/)).closest("section") as HTMLElement;

  it("lists every B2CL sale, with its place of supply and figures, linked by its id", async () => {
    september();
    await openTab(521133.19);
    const table = (await screen.findByText(/^B2CL — unregistered, other State, over ₹1 lakh/)).closest("section") as HTMLElement;
    const row = within(table).getByRole("link", { name: "51" }).closest("tr") as HTMLElement;
    // By id: a purchase numbered 51 too would open a picker by number (review of C-03).
    expect(within(table).getByRole("link", { name: "51" })).toHaveAttribute("href", "/billing/invoice/601");
    for (const text of [formatDate("2026-09-14"), "19 · West Bengal", "3%", "₹1,58,412.77", "₹4,752.38", "₹1,63,165.15"]) {
      expect(within(row).getByText(text)).toBeInTheDocument();
    }
    // The mockup's "New" marked what was new in it, not for the page to keep.
    expect(screen.queryByText("New")).toBeNull();
  });

  it("sets the portal file's own taxable value against the month's", async () => {
    september();
    await openTab(521133.19);
    const section = await totals();
    expect(within(section).getByText("Taxable value in the portal file")).toBeInTheDocument();
    for (const text of ["₹3,10,019.42", "₹1,58,412.77", "₹52,701.00", "₹5,21,133.19"]) expect(within(section).getByText(text)).toBeInTheDocument();
    expect(await within(section).findByText("Matches September's outward taxable value, ₹5,21,133.19")).toBeInTheDocument();
  });

  it("says by how much the portal file falls short, and where to look", async () => {
    // A ₹11,133.19 bill with no number: in the books, out of the file.
    september();
    fileHolds(310019.42, 158412.77, 41567.81, 3);
    await openTab(521133.19);
    const section = await totals();
    expect(await within(section).findByText(
      "₹11,133.19 short of September's outward taxable value, ₹5,21,133.19: see what the portal file leaves out, above.")).toBeInTheDocument();
  });

  it("allows a paisa a row: the file rounds each row", async () => {
    september();
    fileHolds(310019.42, 158412.77, 52700.98, 3);
    await openTab(521133.19);
    expect(await within(await totals()).findByText(/^Matches September's outward taxable value/)).toBeInTheDocument();
  });

  it("gives no verdict when the month's figures fail", async () => {
    september();
    fileHolds(310019.42, 158412.77, 41567.81, 3);
    await openTab(521133.19);
    get.mockImplementation((url: string) => (String(url).startsWith("invoices/gst_summary")
      ? Promise.reject(new Error("offline")) : Promise.resolve({ data: String(url).startsWith("invoices/gstr1-portal-json") ? PORTAL : String(url).startsWith("invoices/gstr_export") ? EXPORT : {} })));
    fireEvent.click(screen.getByRole("button", { name: "Oct" }));
    await screen.findAllByText("Couldn't load: try again");
    const section = await totals();
    expect(within(section).queryByText(/Matches|short of|over /)).toBeNull();
  });

  it("gives the tables' figures for a year, with no verdict, and says why the portal file needs a month", async () => {
    september();
    const perFirm = summary(zero, zero, zero);
    perFirm.rate_slabs.outward = [{ rate: 3, taxable: 521133.19, cgst: 0, sgst: 0, igst: 0, total: 521133.19, invoice_count: 3 }] as never;
    answer(perFirm);
    renderPage("/billing/gst-summary?tab=gstr1");
    pickFirm();
    const section = await totals();
    expect(within(section).getByText("Taxable value by table")).toBeInTheDocument();
    expect(within(section).getByText("₹5,21,133.19")).toBeInTheDocument();
    expect(within(section).queryByText(/Matches|short of/)).toBeNull();
    expect(screen.getByText("Pick one firm and one month for the portal file.")).toBeInTheDocument();
  });

  it("names what the portal file leaves out, and what to check, with where to fix each", async () => {
    PORTAL.meta.issues = [
      { level: "skipped", title: "AUDIT-C-OUT-002", detail: "has no items, so it can't be filed", invoice_id: 12, date: "2026-09-03", customer_id: null, link: "bill", amount: null },
      { level: "skipped", title: "Bill with no number", detail: "missing invoice number or date, so it can't be filed", invoice_id: 14, date: "2026-09-09", customer_id: null, link: "bill", amount: "4120.00" },
      { level: "check", title: "61", detail: "SHREE TRADERS's GSTIN 08AABCS1429B1Z isn't a GSTIN", invoice_id: 61, date: "2026-09-20", customer_id: 5, link: "customer", amount: null },
      { level: "check", title: "Table 13", detail: "numbers 40 to 95 leave 54 unused", invoice_id: null, date: null, customer_id: null, link: "bills", amount: null },
    ];
    september();
    await openTab(521133.19);
    const left = (await screen.findByText("Left out of the portal file (2)")).closest("section") as HTMLElement;
    expect(within(left).getByText((_, el) => el?.tagName === "SPAN"
      && el.textContent === `AUDIT-C-OUT-002 · ${formatDate("2026-09-03")} — has no items, so it can't be filed`)).toBeInTheDocument();
    // A bill with no number is told apart by its amount.
    expect(within(left).getByText((_, el) => el?.tagName === "SPAN"
      && el.textContent === `Bill with no number · ${formatDate("2026-09-09")} · ₹4,120.00 — missing invoice number or date, so it can't be filed`)).toBeInTheDocument();
    // Each link names its bill (review of C-04).
    expect(within(left).getByRole("link", { name: "Open bill AUDIT-C-OUT-002" })).toHaveAttribute("href", "/billing/invoice/12");
    const check = screen.getByText("In the file, but check before uploading (2)").closest("section") as HTMLElement;
    expect(within(check).getByRole("link", { name: "Open the customer on bill 61" })).toHaveAttribute("href", "/billing/customer/5");
    expect(within(check).getByRole("link", { name: "See the month's bills" })).toHaveAttribute(
      "href", "/billing/invoice/list?business_id=1&start_date=2026-09-01&end_date=2026-09-30&type=outward");
  });

  it("says so when nothing is left out", async () => {
    september();
    await openTab(521133.19);
    expect(await screen.findByText("Nothing left out of the portal file, and nothing to check.")).toBeInTheDocument();
  });

  it("says why the portal file can't be checked", async () => {
    // A failed check looked like a clean month (review of C-04).
    september();
    const perFirm = summary(zero, zero, zero);
    answer(perFirm);
    const answered = get.getMockImplementation()!;
    get.mockImplementation((url: string) => (String(url).startsWith("invoices/gstr1-portal-json")
      ? Promise.reject({ response: { data: { error: "Business 'AARAV JEWELLERS' has no 15-character GSTIN — set it before generating a portal file." } } })
      : answered(url)));
    renderPage("/billing/gst-summary?tab=gstr1");
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    expect(await screen.findByText(
      "Couldn't check the portal file: Business 'AARAV JEWELLERS' has no 15-character GSTIN — set it before generating a portal file.")).toBeInTheDocument();
    expect(screen.queryByText("Nothing left out of the portal file, and nothing to check.")).toBeNull();
  });

  it("makes the portal file the main button, and says the raw JSON isn't for upload", async () => {
    september();
    await openTab(521133.19);
    expect(screen.getByRole("button", { name: /Portal JSON/ })).toHaveClass("premium-btn-primary");
    expect(screen.getByRole("button", { name: /Raw data \(not for upload\)/ })).not.toHaveClass("premium-btn-primary");
    expect(screen.queryByRole("button", { name: /^Download JSON$/ })).toBeNull();
    expect(screen.queryByText("Pick one firm and one month for the portal file.")).toBeNull();
    for (const tab of ["GSTR-3B (Tax)", "Purchases (Inward)"]) {
      fireEvent.click(screen.getByRole("button", { name: tab }));
      expect(await screen.findByRole("button", { name: /Raw data \(not for upload\)/ }), tab).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Download JSON/ }), tab).toBeNull();
    }
  });

  const portalAsks = () => get.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("invoices/gstr1-portal-json"));

  it("asks for the portal file's issues for the firm and month, on this tab only", async () => {
    answer(summary(zero, zero, zero));
    renderPage();
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Jan" }));
    await waitFor(() => expect(get.mock.calls.some(([url]) => String(url).startsWith("invoices/gst_summary"))).toBe(true));
    expect(portalAsks()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "GSTR-1 (Outward)" }));
    // January of FY 2026-27 is in 2027.
    await waitFor(() => expect(portalAsks()).toEqual([expect.stringContaining("business_id=1&month=1&year=2027")]));
  });

  it("drops a month's issues once the period is no longer one month", async () => {
    PORTAL.meta.issues = [
      { level: "skipped", title: "AUDIT-C-OUT-002", detail: "has no items, so it can't be filed", invoice_id: 12, date: "2026-09-03", customer_id: null, link: "bill", amount: null },
    ];
    september();
    await openTab(521133.19);
    await screen.findByText("Left out of the portal file (1)");
    fireEvent.click(screen.getAllByRole("button", { name: "All" })[0]);
    // Once the year's figures are in: the tab shows a loader while they come.
    await screen.findByText("Taxable value by table");
    expect(screen.queryByText("Left out of the portal file (1)")).toBeNull();
  });

  const download = () => {
    URL.createObjectURL = vi.fn(() => "blob:portal") as never;
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  };
  const emptied = { level: "skipped", title: "P-9", detail: "has no items, so it can't be filed", invoice_id: 9, date: "2026-09-21", customer_id: null, link: "bill", amount: null };

  it("lists what the download found, and says where", async () => {
    download();
    september();
    await openTab(521133.19);
    // A bill was emptied since the tab asked: the download finds it.
    PORTAL.meta.issues = [emptied];
    PORTAL.meta.skipped = ["P-9: has no items, so it can't be filed"];
    try {
      fireEvent.click(screen.getByRole("button", { name: /Portal JSON/ }));
      const left = (await screen.findByText("Left out of the portal file (1)")).closest("section") as HTMLElement;
      expect(within(left).getByText("P-9")).toBeInTheDocument();
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({
        title: "Portal JSON ready", description: expect.stringMatching(/1 item to look at: listed on the GSTR-1 tab\.$/) }));
    } finally {
      PORTAL.meta.skipped = [];
    }
  });

  // September's check answers only when told to, after the page has gone on to October.
  const lateSeptember = async () => {
    september();
    answer(summary(zero, zero, zero));
    const answered = get.getMockImplementation()!;
    let settle: { resolve: (value: unknown) => void; reject: (reason: unknown) => void } | null = null;
    get.mockImplementation((url: string) => (String(url).startsWith("invoices/gstr1-portal-json") && String(url).includes("month=9")
      ? new Promise((resolve, reject) => { settle = { resolve, reject }; }) : answered(url)));
    renderPage("/billing/gst-summary?tab=gstr1");
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    await waitFor(() => expect(settle).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Oct" }));
    await screen.findByText("Nothing left out of the portal file, and nothing to check.");
    return settle!;
  };

  it("keeps an earlier month's late answer off the next month", async () => {
    (await lateSeptember()).resolve({ data: { file: {}, meta: { ...PORTAL.meta, issues: [emptied] } } });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("P-9")).toBeNull();
  });

  it("keeps an earlier month's late failure off the next month", async () => {
    (await lateSeptember()).reject({ response: { data: { error: "late" } } });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/Couldn't check the portal file/)).toBeNull();
  });

  it("drops the reason a check failed once another month's check works", async () => {
    september();
    answer(summary(zero, zero, zero));
    const answered = get.getMockImplementation()!;
    get.mockImplementation((url: string) => (String(url).startsWith("invoices/gstr1-portal-json") && String(url).includes("month=9")
      ? Promise.reject({ response: { data: { error: "no GSTIN" } } }) : answered(url)));
    renderPage("/billing/gst-summary?tab=gstr1");
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    await screen.findByText("Couldn't check the portal file: no GSTIN");
    fireEvent.click(screen.getByRole("button", { name: "Oct" }));
    await screen.findByText("Nothing left out of the portal file, and nothing to check.");
    expect(screen.queryByText(/Couldn't check the portal file/)).toBeNull();
  });

  it("gives no verdict while the month's figures are coming, nor the file's figures before they come", async () => {
    september();
    fileHolds(310019.42, 158412.77, 41567.81, 3);
    await openTab(521133.19);
    await within(await totals()).findByText(/short of September's/);
    const answered = get.getMockImplementation()!;
    let landFile: (value: unknown) => void = () => {};
    get.mockImplementation((url: string) => (String(url).startsWith("invoices/gst_summary") ? new Promise(() => {})
      : String(url).startsWith("invoices/gstr1-portal-json") ? new Promise((resolve) => { landFile = resolve; }) : answered(url)));
    fireEvent.click(screen.getByRole("button", { name: "Oct" }));
    await waitFor(() => expect(portalAsks().some((url) => url.includes("month=10"))).toBe(true));
    expect(screen.queryByText("Taxable value in the portal file")).toBeNull();
    landFile({ data: PORTAL });
    const section = await totals();
    expect(within(section).getByText("Taxable value in the portal file")).toBeInTheDocument();
    expect(within(section).queryByText(/Matches|short of|over /)).toBeNull();
  });

  it("keeps a month's late summary off the next month's verdict", async () => {
    // September's summary lands after October's (re-review of C-03).
    september();
    const sep = summary(zero, zero, zero);
    sep.rate_slabs.outward = [{ rate: 3, taxable: 531133.19, cgst: 0, sgst: 0, igst: 0, total: 531133.19, invoice_count: 3 }] as never;
    const oct = summary(zero, zero, zero);
    oct.rate_slabs.outward = [{ rate: 3, taxable: 521133.19, cgst: 0, sgst: 0, igst: 0, total: 521133.19, invoice_count: 3 }] as never;
    answer(oct);
    const answered = get.getMockImplementation()!;
    let lateSep: (value: unknown) => void = () => {};
    get.mockImplementation((url: string) => (String(url).startsWith("invoices/gst_summary") && String(url).includes("start_date=2026-09-01")
      ? new Promise((resolve) => { lateSep = resolve; }) : answered(url)));
    renderPage("/billing/gst-summary?tab=gstr1");
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    await waitFor(() => expect(get.mock.calls.some(([url]) => String(url).includes("start_date=2026-09-01"))).toBe(true));
    const toSeptember = lateSep;
    fireEvent.click(screen.getByRole("button", { name: "Oct" }));
    expect(await screen.findByText("Matches October's outward taxable value, ₹5,21,133.19")).toBeInTheDocument();
    toSeptember({ data: sep });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText("Matches October's outward taxable value, ₹5,21,133.19")).toBeInTheDocument();
  });

  // September's summary answers only when told to; October's at once, or never.
  const lateSummary = async (octoberAnswers: boolean) => {
    september();
    answer(summary(zero, zero, zero));
    const answered = get.getMockImplementation()!;
    let settle: { resolve: (value: unknown) => void; reject: (reason: unknown) => void } | null = null;
    get.mockImplementation((url: string) => (String(url).startsWith("invoices/gst_summary") && String(url).includes("start_date=2026-09-01")
      ? new Promise((resolve, reject) => { settle = { resolve, reject }; })
      : String(url).startsWith("invoices/gst_summary") && String(url).includes("start_date=2026-10-01") && !octoberAnswers
        ? new Promise(() => {}) : answered(url)));
    renderPage("/billing/gst-summary?tab=gstr1");
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    await waitFor(() => expect(settle).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Oct" }));
    return settle!;
  };

  it("keeps a month's late summary from ending the next month's wait", async () => {
    const settle = await lateSummary(false);
    await screen.findByText("Nothing left out of the portal file, and nothing to check.");
    const sep = summary(zero, zero, zero);
    sep.rate_slabs.outward = [{ rate: 3, taxable: 521133.19, cgst: 0, sgst: 0, igst: 0, total: 521133.19, invoice_count: 3 }] as never;
    settle.resolve({ data: sep });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/(^Matches|short of|over) October's outward taxable value/)).toBeNull();
  });

  it("keeps a month's late summary failure off the next month", async () => {
    const settle = await lateSummary(true);
    await screen.findByText("Nothing left out of the portal file, and nothing to check.");
    settle.reject(new Error("offline"));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("Couldn't load: try again")).toBeNull();
  });

  it("says a failed download alone, not beside the check it came after", async () => {
    // The latest attempt wins (confirmation of the re-review of C-04).
    download();
    september();
    await openTab(521133.19);
    await screen.findByText("Nothing left out of the portal file, and nothing to check.");
    const answered = get.getMockImplementation()!;
    get.mockImplementationOnce(() => Promise.reject({ response: { data: { error: "timeout" } } }));
    fireEvent.click(screen.getByRole("button", { name: /Portal JSON/ }));
    get.mockImplementation(answered);
    expect(await screen.findByText("Couldn't check the portal file: timeout")).toBeInTheDocument();
    expect(screen.queryByText("Nothing left out of the portal file, and nothing to check.")).toBeNull();
    expect(screen.queryByText(/^Matches September's/)).toBeNull();
  });

  it("keeps a download's late failure off another month", async () => {
    download();
    september();
    await openTab(521133.19);
    await screen.findByText("Nothing left out of the portal file, and nothing to check.");
    const answered = get.getMockImplementation()!;
    let failDownload: (reason: unknown) => void = () => {};
    get.mockImplementationOnce(() => new Promise((_resolve, reject) => { failDownload = reject; }));
    fireEvent.click(screen.getByRole("button", { name: /Portal JSON/ }));
    get.mockImplementation(answered);
    fireEvent.click(screen.getByRole("button", { name: "Oct" }));
    await waitFor(() => expect(portalAsks().some((url) => url.includes("month=10"))).toBe(true));
    await screen.findByText("Nothing left out of the portal file, and nothing to check.");
    failDownload({ response: { data: { error: "late" } } });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/Couldn't check the portal file/)).toBeNull();
  });

  it("says why when a download fails while the tab's own check is out", async () => {
    download();
    september();
    answer(summary(zero, zero, zero));
    const answered = get.getMockImplementation()!;
    let asks = 0;
    get.mockImplementation((url: string) => {
      if (!String(url).startsWith("invoices/gstr1-portal-json")) return answered(url);
      asks += 1;
      return asks === 1 ? new Promise(() => {}) : Promise.reject({ response: { data: { error: "the portal file took too long" } } });
    });
    renderPage("/billing/gst-summary?tab=gstr1");
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    await waitFor(() => expect(asks).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: /Portal JSON/ }));
    expect(await screen.findByText("Couldn't check the portal file: the portal file took too long")).toBeInTheDocument();
  });

  it("keeps a download's list off another month it lands on", async () => {
    // Downloaded for September, switched to October before it came (review of C-04).
    download();
    september();
    await openTab(521133.19);
    await screen.findByText("Nothing left out of the portal file, and nothing to check.");
    let land: (value: unknown) => void = () => {};
    const answered = get.getMockImplementation()!;
    get.mockImplementationOnce(() => new Promise((resolve) => { land = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: /Portal JSON/ }));
    get.mockImplementation(answered);
    fireEvent.click(screen.getByRole("button", { name: "Oct" }));
    await waitFor(() => expect(portalAsks().some((url) => url.includes("month=10"))).toBe(true));
    land({ data: { file: {}, meta: { ...PORTAL.meta, issues: [emptied], skipped: ["P-9: has no items, so it can't be filed"] } } });
    await screen.findByText("Nothing left out of the portal file, and nothing to check.");
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(screen.queryByText("P-9")).toBeNull();
    // The file still downloads; the toast doesn't send anyone to a list that isn't there.
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringMatching(/1 item to look at\.$/) }));
  });
});
describe("filing readiness and ITC aging (C-20)", () => {
  const aging = { buckets: { fresh: { label: "≤ 60 days to cutoff", count: 36, tax: 1147755 }, warning: { count: 0, tax: 0 },
    stale: { count: 0, tax: 0 }, expired: { count: 0, tax: 0 } },
    urgent_invoices: [{ id: 91, invoice_number: "SUP-9", invoice_date: "2025-10-01", total_amount: 50000, tax: 1500, cutoff: "2026-11-30", days_left: 36, bucket: "fresh" }] };

  it("says the period's own purchases are inside the cutoff, not that nothing is urgent", async () => {
    // It can't see other periods' purchases (review of C-20).
    answer(summary(zero, zero, zero));
    renderPage();
    pickFirm();
    expect(await screen.findByText("This period's purchases are inside the cutoff")).toBeInTheDocument();
    expect(screen.queryByText("No urgent ITC")).toBeNull();
  });

  it("counts purchases within 60 days of the cutoff, unless claimed", async () => {
    answer({ ...summary(zero, zero, zero), itc_aging: aging } as never);
    renderPage();
    pickFirm();
    expect(await screen.findByText(/36 purchases within 60 days of the cutoff, unless claimed already/)).toBeInTheDocument();
    expect(screen.queryByText("ITC inside cutoff")).toBeNull();
  });

  it("fixes a purchase on its own page", async () => {
    answer({ ...summary(zero, zero, zero), itc_aging: aging } as never);
    renderPage("/billing/gst-summary?tab=aging");
    pickFirm();
    expect(await screen.findByRole("link", { name: /Fix/ })).toHaveAttribute("href", "/billing/inward-bills/91");
    expect(screen.getByText(/so a purchase counted here may be claimed already/)).toBeInTheDocument();
  });

  it("shows the check in amber, and opens the aging tab from it", async () => {
    answer({ ...summary(zero, zero, zero), itc_aging: aging } as never);
    renderPage();
    pickFirm();
    const label = await screen.findByText("ITC cutoff close");
    expect(label).toHaveClass("text-warning");
    fireEvent.click(label.closest("button") as HTMLElement);
    expect(await screen.findByText("ITC Aging — Sec 16(4) Cutoff")).toBeInTheDocument();
  });

  it("counts purchases within 180 days of the cutoff, and those past it, unless claimed", async () => {
    const buckets = (warning: number, expired: number) => ({ ...summary(zero, zero, zero),
      itc_aging: { urgent_invoices: [], buckets: { fresh: { count: 0, tax: 0 }, warning: { count: warning, tax: 0 }, stale: { count: 0, tax: 0 }, expired: { count: expired, tax: 0 } } } });
    answer(buckets(3, 0) as never);
    renderPage();
    pickFirm();
    expect(await screen.findByText("3 purchases within 180 days of the cutoff, unless claimed already")).toBeInTheDocument();
    expect(screen.getByText("ITC nearing cutoff")).toHaveClass("text-warning");
  });

  it("calls purchases past the cutoff forfeit, unless claimed, in red", async () => {
    answer({ ...summary(zero, zero, zero),
      itc_aging: { urgent_invoices: [], buckets: { fresh: { count: 0, tax: 0 }, warning: { count: 0, tax: 0 }, stale: { count: 0, tax: 0 }, expired: { count: 1, tax: 0 } } } } as never);
    renderPage();
    pickFirm();
    expect(await screen.findByText("1 purchase past the cutoff: forfeit, unless claimed already")).toBeInTheDocument();
    expect(screen.getByText("ITC past cutoff")).toHaveClass("text-destructive");
  });
});

describe("last year's credit, from 1 Oct to 30 Nov (asked for on 26 Oct, mockup approved)", () => {
  const lastYear = (purchases: number) => ({ ...summary(zero, zero, zero),
    last_year_credit: { fy: "2025-26", closes: "2026-11-30", purchases } });

  it("counts last year's purchases in months not marked filed, in amber, among the checks", async () => {
    // The checks saw the period on screen only, so a purchase whose credit was never claimed went unmentioned.
    answer(lastYear(12) as never);
    renderPage();
    pickFirm();
    expect(await screen.findByText("FY 2025-26 credit closes 30 Nov")).toHaveClass("text-warning");
    expect(screen.getByText("12 purchases with GST in months not marked filed")).toBeInTheDocument();
    expect(screen.getByText("/4 checks passing")).toBeInTheDocument();
  });

  it("says so when none is left, in words true whether or not every month is marked filed", async () => {
    // "Months all marked filed" was untrue for a month with no purchase carrying GST (the user's wording, review of G9).
    answer(lastYear(0) as never);
    renderPage();
    pickFirm();
    expect(await screen.findByText("No FY 2025-26 purchases with GST in months not marked filed")).toHaveClass("text-success");
    expect(screen.getByText("Their credit closes 30 Nov 2026")).toBeInTheDocument();
  });

  it("counts again once a month is marked filed", async () => {
    // Locking the month the card asks about left the old count on screen (review of G9, I2).
    answer(lastYear(12) as never);
    renderPage();
    pickFirm();
    expect(await screen.findByText("12 purchases with GST in months not marked filed")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "May" }));
    const lock = await screen.findByRole("button", { name: /as filed & lock/ });
    answer(lastYear(0) as never);
    fireEvent.click(lock);
    expect(await screen.findByText("No FY 2025-26 purchases with GST in months not marked filed")).toBeInTheDocument();
  });

  it("counts again once a month is unlocked", async () => {
    filed.periods = [{ id: 1, year: 2026, month: 5 }];
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      answer(lastYear(0) as never);
      renderPage();
      pickFirm();
      expect(await screen.findByText("No FY 2025-26 purchases with GST in months not marked filed")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "May" }));
      const unlock = await screen.findByRole("button", { name: "Unlock…" });
      answer(lastYear(3) as never);
      fireEvent.click(unlock);
      expect(await screen.findByText("3 purchases with GST in months not marked filed")).toBeInTheDocument();
    } finally {
      confirm.mockRestore();
    }
  });

  it("keeps the panel's shape while it loads, from 1 Oct to 30 Nov", async () => {
    // On a phone the panel grew a row once the fourth check came (review of G9, M1).
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const [day, cards] of [[new Date(2026, 9, 26), 4], [new Date(2026, 11, 1), 3]] as const) {
        vi.setSystemTime(day);
        get.mockImplementation(() => new Promise(() => {}));
        const { unmount } = render(
          <MemoryRouter initialEntries={["/billing/gst-summary"]}>
            <Routes><Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
              <Route path="/billing/gst-summary" element={<GSTSummary />} />
            </Route></Routes>
          </MemoryRouter>,
        );
        expect(await screen.findAllByText("Checking…")).toHaveLength(cards);
        unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("isn't there the rest of the year", async () => {
    answer(summary(zero, zero, zero));
    renderPage();
    pickFirm();
    expect(await screen.findByText("/3 checks passing")).toBeInTheDocument();
    expect(screen.queryByText(/credit closes 30 Nov/)).toBeNull();
  });
});

// A viewer clicking it got "Lock failed — You do not have permission" (C-32): marking a month filed is a POST, an
// editor's and an admin's; unlocking it a DELETE, an admin's.
describe("the month's filed & lock by role (C-32)", () => {
  const openSeptember = async () => {
    answer(summary(zero, zero, zero));
    renderPage();
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    return screen.findByRole("button", { name: /CA bundle/ });
  };

  it("isn't offered to a viewer; the CA bundle stays", async () => {
    perm.admin = false;
    perm.create = false;
    expect(await openSeptember()).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /as filed & lock/ })).toBeNull();
  });

  it("is offered to an editor", async () => {
    perm.admin = false;
    await openSeptember();
    expect(screen.getByRole("button", { name: "Mark September 2026 as filed & lock" })).toBeInTheDocument();
  });

  it("leaves a viewer the filed month's badge, with no Unlock", async () => {
    perm.admin = false;
    perm.create = false;
    filed.periods = [{ id: 1, year: 2026, month: 9 }];
    await openSeptember();
    expect(await screen.findByText(/filed & locked/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Unlock…" })).toBeNull();
  });
});

describe("the custom range and the year at the top (C-07)", () => {
  it("starts again on the year picked", async () => {
    answer(summary(zero, zero, zero));
    function Layout() {
      const [fy, setFy] = useState("2026-27");
      return <><button onClick={() => setFy("2025-26")}>FY 2025-26</button><Outlet context={{ selectedFY: fy }} /></>;
    }
    render(
      <MemoryRouter initialEntries={["/billing/gst-summary"]}>
        <Routes><Route element={<Layout />}><Route path="/billing/gst-summary" element={<GSTSummary />} /></Route></Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Custom Range" }));
    fireEvent.click(screen.getByRole("button", { name: "FY 2025-26" }));
    await waitFor(() => expect(get.mock.calls.map(([url]) => String(url)).some((url) =>
      url.startsWith("invoices/gst_summary") && url.includes("start_date=2025-04-01") && url.includes("end_date=2026-03-31"))).toBe(true));
  });
});

describe("the GST page's file names (C-17)", () => {
  const saved = () => {
    const names: string[] = [];
    URL.createObjectURL = vi.fn(() => "blob:file") as never;
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });
    return names;
  };

  it("name the firm, the month and what they hold", async () => {
    const names = saved();
    answer(summary(zero, zero, zero));
    renderPage();
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    fireEvent.click(screen.getByRole("button", { name: /Download CSV/ }));
    await waitFor(() => expect(names).toContain("AARAV-JEWELLERS_Sep-2026_GST-summary.csv"));
    fireEvent.click(screen.getByRole("button", { name: "GSTR-1 (Outward)" }));
    fireEvent.click(await screen.findByRole("button", { name: /Raw data \(not for upload\)/ }));
    await waitFor(() => expect(names).toContain("AARAV-JEWELLERS_Sep-2026_GSTR1-raw-data.json"));
  });

  it("name the CA bundle's three files alike", async () => {
    const names = saved();
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?tab=gstr1");
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    fireEvent.click(await screen.findByRole("button", { name: /CA bundle/ }));
    await waitFor(() => expect(names).toEqual(expect.arrayContaining([
      "AARAV-JEWELLERS_Sep-2026_GSTR1-portal-08AAGPL3375F1ZO.json", "AARAV-JEWELLERS_Sep-2026_GSTR3B.json",
      "AARAV-JEWELLERS_Sep-2026_GST-summary.csv"])));
  });

  // Review of G6: the portal file had two names, and one dropped the GSTIN a CA tells clients apart by.
  it("name the portal file as the bundle does, the GSTIN kept", async () => {
    const names = saved();
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?tab=gstr1");
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Portal JSON/ }));
    await waitFor(() => expect(names).toContain("AARAV-JEWELLERS_Sep-2026_GSTR1-portal-08AAGPL3375F1ZO.json"));
  });
});

// I5: GSTR-3B is net of the year's credit notes; the table showed only B2B, B2C and 3B, so its columns didn't add up.
describe("the reconciliation's credit notes (I5)", () => {
  const cell = (taxable: string, tax: string) => ({ taxable, cgst: tax, sgst: tax, igst: "0.00" });
  const none = cell("0.00", "0.00");
  const yearOf = (note: ReturnType<typeof cell>) => {
    const notes = (i: number) => (i === 2 ? note : none);
    return {
      ...RECON,
      quarters: ["APR-JUN 26", "JUL-SEP 26", "OCT-DEC 26", "JAN-MAR 27"].map((label, i) => ({
        label, invoice_count: 1,
        gstr3b: i === 2 ? cell("60000.00", "900.00") : cell("100000.00", "1500.00"),
        b2b: cell("70000.00", "1050.00"), b2c: cell("30000.00", "450.00"),
        credit_notes: notes(i), credit_notes_b2b: notes(i), credit_notes_b2c: none,
      })),
      total: {
        invoice_count: 4, gstr3b: cell("360000.00", "5400.00"), b2b: cell("280000.00", "4200.00"), b2c: cell("120000.00", "1800.00"),
        credit_notes: note, credit_notes_b2b: note, credit_notes_b2c: none,
      },
    };
  };
  const open = async (year: ReturnType<typeof yearOf>) => {
    answer(summary(zero, zero, zero));
    const rest = get.getMockImplementation()!;
    get.mockImplementation((url: string) => (url.startsWith("reconciliation") ? Promise.resolve({ data: year }) : rest(url)));
    renderPage("/billing/gst-summary?tab=recon");
    const q3 = (await screen.findByRole("link", { name: "OCT-DEC 26" })).closest("tr") as HTMLElement;
    const cells = (row: HTMLElement) => within(row).getAllByRole("cell").slice(1).map((td) => td.textContent);
    return { q3: cells(q3), total: cells(screen.getByText("TOTAL").closest("tr") as HTMLElement) };
  };

  it("takes them off beside GSTR-3B, in their own block, so B2B + B2C − notes = 3B shows", async () => {
    const { q3, total } = await open(yearOf(cell("40000.00", "600.00")));
    expect(screen.getByRole("columnheader", { name: "Less: credit notes" })).toHaveAttribute("colspan", "4");
    // GSTR-3B, B2B, B2C, then the notes, each Taxable · IGST · CGST · SGST.
    expect(q3.slice(12)).toEqual([formatMoney(40000), formatMoney(0), formatMoney(600), formatMoney(600)]);
    expect(q3[0]).toBe(formatMoney(60000));
    expect(total.slice(12)).toEqual([formatMoney(40000), formatMoney(0), formatMoney(600), formatMoney(600)]);
  });

  it("leaves a year without them as it was", async () => {
    const { q3, total } = await open(yearOf(none));
    expect(screen.queryByRole("columnheader", { name: "Less: credit notes" })).toBeNull();
    expect(q3).toHaveLength(12);
    expect(total).toHaveLength(12);
  });
});

describe("the reconciliation Excel's name (C-17)", () => {
  it("names the firm and the year", async () => {
    reconFiles.length = 0;
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?tab=recon");
    pickFirm();
    fireEvent.click(await screen.findByRole("button", { name: /Export Excel/ }));
    await waitFor(() => expect(reconFiles).toEqual(["AARAV-JEWELLERS_FY2026-27_reconciliation.xlsx"]));
  });
});

// C-37: the tab listed the purchase register as "GSTR-2B — Inward Supply Matching", though the app reads no 2B file.
describe("the GST page's purchases tab (C-37)", () => {
  it("is the purchase register, says to check it against GSTR-2B on the portal, and still opens at ?tab=gstr2b", async () => {
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?tab=gstr2b");
    expect(screen.getByRole("button", { name: "Purchases (Inward)" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Purchase register" })).toBeInTheDocument();
    expect(screen.getByText("Check these against GSTR-2B on the portal: the app doesn't read a 2B file.")).toBeInTheDocument();
    expect(screen.queryByText(/GSTR-2B \(Inward\)|Inward Supply Matching|for matching/)).toBeNull();
  });

  it("names its raw data the purchase register's, not a GSTR-2B file", async () => {
    const names: string[] = [];
    URL.createObjectURL = vi.fn(() => "blob:file") as never;
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?tab=gstr2b");
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    fireEvent.click(await screen.findByRole("button", { name: /Raw data \(not for upload\)/ }));
    await waitFor(() => expect(names).toEqual(["AARAV-JEWELLERS_Sep-2026_purchase-register-raw-data.json"]));
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: "Purchase register JSON exported" }));
  });
});

// Review I-1, S-6: the reconciliation Excel's generator loads when it's asked for; one that couldn't load gave no word.
describe("the reconciliation Excel when its part can't load (review I-1, S-6)", () => {
  it("says to reload the page, and saves nothing", async () => {
    reconFiles.length = 0;
    partLoads.fail = true;
    try {
      answer(summary(zero, zero, zero));
      renderPage("/billing/gst-summary?tab=recon");
      pickFirm();
      fireEvent.click(await screen.findByRole("button", { name: /Export Excel/ }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
        title: "Couldn't make the Excel", variant: "destructive",
        description: "Couldn't load part of the app (no connection, or it was just updated). Reload the page, then try again.",
      })));
      expect(reconFiles).toEqual([]);
    } finally {
      partLoads.fail = false;
    }
  });
});

describe("the GST page opened on a month (B-33)", () => {
  // The Easy home's GST tile opens the month being filed; the page always started on the whole year.
  it("starts on the month the address names, and asks for its dates", async () => {
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?month=October");
    expect(screen.getByText("October · FY 2026-27")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Oct" })).toHaveClass("bg-primary");
    await waitFor(() => expect(get.mock.calls.some(([url]) => String(url).startsWith("invoices/gst_summary")
      && String(url).includes("start_date=2026-10-01") && String(url).includes("end_date=2026-10-31"))).toBe(true));
  });

  it("starts on the whole year for a month it doesn't know", () => {
    answer(summary(zero, zero, zero));
    renderPage("/billing/gst-summary?month=Octember");
    expect(screen.getByText("Full Year · FY 2026-27")).toBeInTheDocument();
  });
});

// NEW 3's shape on this page (the scoped review's R2): the trend's stats and the filing tabs' export showed whichever
// answer landed last, so a firm and then a month picked quickly could leave the year's 3B figures under October's pill.
// Only the latest question's answer and loading count, as useGSTSummary and NEW 3's useDashboardStats have it.
describe("late answers on the filing tabs and the trend (R2, NEW 3's shape)", () => {
  type Held = { resolve: (value: unknown) => void; reject: (reason: unknown) => void };
  const threeB = (camt: number) => ({ data: { ...EXPORT, gstr3b: { sup_details: { osup_det: { camt, samt: camt, iamt: 0 } }, itc_elg: {}, tax_pmt: null } } });
  const shown = (camt: number) => screen.queryAllByText(formatMoney(camt)).length > 0;
  /** The 3B tab, with its exports for the firm's year and for `months` held until told, the rest answered. */
  const holding = (months: Record<string, number | null>) => {
    answer(summary(zero, zero, zero));
    const answered = get.getMockImplementation()!;
    const held: Record<string, Held> = {};
    get.mockImplementation((url: string) => {
      const asked = String(url);
      if (asked.startsWith("invoices/gstr_export") && asked.includes("business_id=1")) {
        const from = /start_date=(\d{4}-\d\d)-01/.exec(asked)?.[1] ?? "";
        const span = asked.includes("end_date=2027-03-31") ? "year" : from;
        const camt = months[span];
        if (camt === undefined) return answered(url);
        if (camt !== null) return Promise.resolve(threeB(camt));
        return new Promise((resolve, reject) => { held[span] = { resolve, reject }; });
      }
      return answered(url);
    });
    renderPage("/billing/gst-summary?tab=gstr3b");
    return held;
  };

  it("keeps the firm's year, landing after October, off October's pill", async () => {
    const held = holding({ year: null, "2026-10": 1111.11 });
    pickFirm();
    await waitFor(() => expect(held.year).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "Oct" }));
    await waitFor(() => expect(shown(1111.11)).toBe(true));
    held.year.resolve(threeB(9999.99));
    await new Promise((r) => setTimeout(r, 50));
    expect(shown(9999.99)).toBe(false);
    expect(shown(1111.11)).toBe(true);
    // The tab's cache knows October's figures as October's: back from the summary, nothing is asked again.
    const asks = get.mock.calls.filter(([url]) => String(url).startsWith("invoices/gstr_export")).length;
    fireEvent.click(screen.getByRole("button", { name: /^Summary/ }));
    fireEvent.click(screen.getByRole("button", { name: /GSTR-3B/ }));
    expect(shown(1111.11)).toBe(true);
    expect(get.mock.calls.filter(([url]) => String(url).startsWith("invoices/gstr_export")).length).toBe(asks);
  });

  it("keeps the firm's year, landing first, from ending October's wait", async () => {
    const held = holding({ year: null, "2026-10": null });
    pickFirm();
    await waitFor(() => expect(held.year).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "Oct" }));
    await waitFor(() => expect(held["2026-10"]).toBeDefined());
    held.year.resolve(threeB(9999.99));
    await new Promise((r) => setTimeout(r, 50));
    expect(shown(9999.99)).toBe(false);
    expect(screen.getByText("Loading GSTR-3B…")).toBeInTheDocument();
    held["2026-10"].resolve(threeB(1111.11));
    await waitFor(() => expect(shown(1111.11)).toBe(true));
  });

  it("keeps a month left before its answer off the month gone back to", async () => {
    const held = holding({ "2026-09": 5555.55, "2026-10": null });
    pickFirm();
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    await waitFor(() => expect(shown(5555.55)).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Oct" }));
    await waitFor(() => expect(held["2026-10"]).toBeDefined());
    // Back to September, whose figures the tab has: shown at once, not left loading.
    fireEvent.click(screen.getByRole("button", { name: "Sep" }));
    await waitFor(() => expect(shown(5555.55)).toBe(true));
    held["2026-10"].resolve(threeB(1111.11));
    await new Promise((r) => setTimeout(r, 50));
    expect(shown(1111.11)).toBe(false);
    expect(shown(5555.55)).toBe(true);
  });

  /** The trend's stats, all firms' held until told, the firm's as `firm` (held when null). */
  const statsHolding = (firm: number | null) => {
    answer(summary(zero, zero, zero));
    const answered = get.getMockImplementation()!;
    const held: Record<string, Held> = {};
    const stats = (tax: number) => ({ data: { ...STATS, monthly: [{ ...STATS.monthly[0], outward_tax: tax }] } });
    get.mockImplementation((url: string) => {
      const asked = String(url);
      if (!asked.startsWith("invoices/stats")) return answered(url);
      const who = asked.includes("business_id=1") ? "firm" : "all";
      if (who === "firm" && firm !== null) return Promise.resolve(stats(firm));
      return new Promise((resolve, reject) => { held[who] = { resolve, reject }; });
    });
    renderPage();
    const trend = () => screen.getByRole("heading", { name: "Monthly tax trend" }).closest(".elevated-card") as HTMLElement;
    return { held, stats, trend };
  };

  it("keeps all firms' trend, landing after the firm's, off the firm picked", async () => {
    const { held, stats, trend } = statsHolding(250000);
    await waitFor(() => expect(held.all).toBeDefined());
    pickFirm();
    await waitFor(() => expect(within(trend()).getByText(formatCompactCurrency(250000))).toBeInTheDocument());
    held.all.resolve(stats(900000));
    await new Promise((r) => setTimeout(r, 50));
    expect(within(trend()).queryByText(formatCompactCurrency(900000))).toBeNull();
    expect(within(trend()).getByText(formatCompactCurrency(250000))).toBeInTheDocument();
  });

  it("keeps all firms' trend, landing first, off the firm picked while the firm's is coming", async () => {
    const { held, stats, trend } = statsHolding(null);
    await waitFor(() => expect(held.all).toBeDefined());
    pickFirm();
    await waitFor(() => expect(held.firm).toBeDefined());
    held.all.resolve(stats(900000));
    await new Promise((r) => setTimeout(r, 50));
    expect(within(trend()).queryByText(formatCompactCurrency(900000))).toBeNull();
    held.firm.resolve(stats(250000));
    await waitFor(() => expect(within(trend()).getByText(formatCompactCurrency(250000))).toBeInTheDocument());
  });
});
