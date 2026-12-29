/**
 * The GST page's layout on a tablet and a phone. jsdom lays nothing out, so these check the classes and the order of
 * the cells; notes/pr3/g2/measure.js checks the boxes in a browser.
 * - D-25: the month pills are 32 px tall. On a tablet each gets an invisible ::after 6 px above and below (44 px to
 *   tap); they touch side by side, so no wider. The strip clipped anything outside it (overflow-hidden, there only to
 *   round its corners), so its first pill rounds its own; the strip ends past March, which stays square. A phone's
 *   strip scrolls sideways, and a scroller clips what sticks out of it: there the scroller reaches 6 px past the strip
 *   each way, taking no room, and a frame on top draws the strip's border and masks its corners (audit rerun, board 2).
 * - C-27 (board 5, approved 7 Nov): on a phone the rate table (8 columns), the GSTR-3B summary and the HSN table hid
 *   their totals past the edge of a 314 px box. There the total now comes straight after the row's name: Rate, Total
 *   Tax, then the rest; the 3B rows' Total before CGST, SGST, IGST; HSN, Total Value, then the rest. The GSTR-1 tab's
 *   B2B and B2CL tables, which hid theirs the same way, too. Tablets and desktops keep the order.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import GSTSummary from "./GSTSummary";

const { get, phone } = vi.hoisted(() => ({ get: vi.fn(), phone: { on: false } }));

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "AARAV JEWELLERS", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }], update: vi.fn() }),
  businessSlug: (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
  fetchAllPages: async () => [],
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }), toast: vi.fn() }));

beforeAll(() => {
  // recharts' ResponsiveContainer watches its size.
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
});
const heads = (cgst: number, sgst: number, igst = 0) => ({ cgst, sgst, igst, total: cgst + sgst + igst });
// A month of Rs 10 lakh of 3% gold: Rs 30,000 of tax against Rs 18,000 of credit.
const SUMMARY = {
  rate_slabs: { outward: [{ rate: 3, taxable: 1000000, cgst: 15000, sgst: 15000, igst: 0, total: 1030000, invoice_count: 12 }], inward: [] },
  hsn_summary: [{ hsn_code: "711319", qty: 120.5, taxable: 1000000, cgst: 15000, sgst: 15000, igst: 0, total: 1030000, count: 12 }],
  gstr3b: { output_tax: heads(15000, 15000), input_tax_credit: heads(9000, 9000), net_payable: null, itc_carry_forward: null },
  gstr3b_table4: null,
  itc_aging: { buckets: {}, urgent_invoices: [] },
  credit_brought_forward: null,
  effective: { carry_forward_itc: 0, current_itc: 18000, effective_itc: 18000, effective_net_tax: null, effective_cash: null, effective_carry_forward: null },
  net_payable_reason: "per_gstin",
};
const EXPORT = {
  gstr1: {
    b2b: [{ ctin: "08BBBBB0000B1ZT", inv: [{ inum: "KGH/2026-27/31", val: 103000, itms: [{ itm_det: { rt: 3, txval: 100000, camt: 1500, samt: 1500, iamt: 0 } }] }] }],
    b2cl: [{ pos: "27", inv: [{ id: 9, inum: "KGH/2026-27/32", idt: "15-09-2026", val: 309000, itms: [{ itm_det: { rt: 3, txval: 300000, iamt: 9000 } }] }] }],
    b2cs: [], hsn: {},
  },
  gstr3b: { sup_details: {}, itc_elg: {}, tax_pmt: null },
  // A supplier's 22-character bill number.
  gstr2b: { inward_invoices: [{ invoice_number: "MBJ/GST/2026-27/001234", invoice_date: "2026-09-02", supplier_name: "JAIPUR BULLION",
    supplier_gstin: "08BBBBB0000B1ZT", taxable_value: 2500000, tax_amount: 75000, total: 2575000 }] },
  warnings: [],
};

beforeEach(() => {
  localStorage.setItem("gst_access_token", "token");
  get.mockImplementation((url: string) => Promise.resolve({
    data: url.startsWith("invoices/gst_summary") ? SUMMARY : url.startsWith("invoices/gstr_export") ? EXPORT : {},
  }));
});
afterEach(() => { localStorage.clear(); phone.on = false; get.mockReset(); });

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

const pills = () => {
  const all = screen.getByRole("button", { name: "All" });
  return { strip: all.parentElement as HTMLElement, all, sep: screen.getByRole("button", { name: "Sep" }), mar: screen.getByRole("button", { name: "Mar" }) };
};

describe("the GST page's month pills (D-25)", () => {
  it("have 44 px to tap on a tablet, drawn as before", async () => {
    renderPage();
    await screen.findByText("3%");
    const { strip, all, sep, mar } = pills();
    for (const pill of [all, sep, mar]) expect(pill).toHaveClass("relative", "after:absolute", "after:inset-x-0", "after:-inset-y-[6px]");
    expect(strip).not.toHaveClass("overflow-hidden");
    // The strip's left corners, 12 px less its 1 px border, as the clip drew them. Its right end is past the last
    // pill (the strip spans the page), so March stays square, as before (review, m3).
    expect(strip).toHaveClass("rounded-xl", "border");
    for (const pill of [all, sep, mar]) expect(pill).toHaveClass("first:rounded-l-[11px]");
    for (const pill of [all, sep, mar]) expect(pill.className).not.toMatch(/last:rounded/);
  });

  // A phone's strip scrolls sideways, and a scroller clips what reaches outside it, so its pills had 33 px to tap
  // (audit rerun, D-25). Board 2, approved 21 Nov: the pills look as before and take a tap 6 px above and below. The
  // scroller reaches 6 px past the strip each way, taking no room (-6 px margins), and its 1 px border is drawn by a
  // box on top where the strip's was, its rounded corners masked with the page's colour as the strip's clip did.
  it("have 44 px to tap on a phone too, the strip scrolling and drawn as before", async () => {
    phone.on = true;
    renderPage();
    await screen.findByText("3%");
    const { strip, all, sep, mar } = pills();
    expect(strip).toHaveClass("overflow-hidden", "overflow-x-auto", "-my-[6px]", "py-[7px]", "-ml-[3px]", "w-[calc(100%-2px)]", "px-1");
    expect(strip).not.toHaveClass("border", "rounded-xl", "max-w-full");
    for (const pill of [all, sep, mar]) {
      expect(pill).toHaveClass("relative", "after:absolute", "after:inset-x-0", "after:-inset-y-[6px]");
      // The strip's corners still clip on a phone (the mask), so no pill rounds its own.
      expect(pill.className).not.toMatch(/rounded/);
    }
    const wrap = strip.parentElement!;
    expect(wrap).toHaveClass("relative", "flow-root");
    const frame = strip.nextElementSibling!;
    expect(frame).toHaveAttribute("aria-hidden");
    expect(frame).toHaveClass("pointer-events-none", "absolute", "inset-y-0", "-left-1", "right-1", "rounded-xl", "border", "border-border",
      "shadow-[0_0_0_4px_hsl(var(--background))]");
    // The fade at the right still lies over both.
    expect(frame.nextElementSibling).toHaveClass("pointer-events-none", "bg-gradient-to-l", "from-background");
  });
});

const headsOf = (table: HTMLElement) => within(table).getAllByRole("columnheader").map((th) => th.textContent);
const tableAfter = async (heading: string) =>
  (await screen.findByText(heading)).parentElement!.querySelector("table") as HTMLElement;
const cellsOf = (row: HTMLElement) => [...row.querySelectorAll("td")].map((td) => td.textContent);

describe("the GST page's tables on a phone (C-27)", () => {
  it("put the total straight after the row's name in the rate, GSTR-3B and HSN tables", async () => {
    phone.on = true;
    renderPage();
    const rates = await tableAfter("Rate-wise Breakdown (Outward)");
    expect(await within(rates).findByText("3%")).toBeInTheDocument();
    expect(headsOf(rates)).toEqual(["Rate", "Total Tax", "Taxable", "CGST", "SGST", "IGST", "Inv. Total", "Invoices"]);
    expect(cellsOf(within(rates).getByText("3%").closest("tr")!).slice(0, 3)).toEqual(["3%", "₹30,000.00", "₹10,00,000.00"]);

    const summary = await tableAfter("GSTR-3B Summary");
    expect(headsOf(summary)).toEqual(["", "Total", "CGST", "SGST", "IGST"]);
    expect(cellsOf(within(summary).getByText("Output Tax (Sales)").closest("tr")!))
      .toEqual(["Output Tax (Sales)", "₹30,000.00", "₹15,000.00", "₹15,000.00", "₹0.00"]);
    expect(cellsOf(within(summary).getByText("Net Tax Payable").closest("tr")!)).toEqual(["Net Tax Payable", "—", "—", "—", "—"]);

    const hsn = await tableAfter("HSN Summary");
    expect(headsOf(hsn)).toEqual(["HSN Code", "Total Value", "Qty", "Taxable", "CGST", "SGST", "IGST", "Items"]);
    expect(cellsOf(within(hsn).getByText("711319").closest("tr")!).slice(0, 2)).toEqual(["711319", "₹10,30,000.00"]);
  });

  it("put the GSTR-1 tab's B2B and B2CL totals second too", async () => {
    phone.on = true;
    renderPage("/billing/gst-summary?tab=gstr1");
    const b2b = (await screen.findByText("08BBBBB0000B1ZT")).closest("table") as HTMLElement;
    expect(headsOf(b2b)).toEqual(["GSTIN", "Total Value", "Invoices"]);
    expect(cellsOf(within(b2b).getByText("08BBBBB0000B1ZT").closest("tr")!)).toEqual(["08BBBBB0000B1ZT", "₹1,03,000.00", "1"]);
    const b2cl = screen.getByText("KGH/2026-27/32").closest("table") as HTMLElement;
    expect(headsOf(b2cl)).toEqual(["Invoice", "Invoice value", "Date", "Place of supply", "Rate", "Taxable", "IGST"]);
    expect(cellsOf(screen.getByText("KGH/2026-27/32").closest("tr")!).slice(0, 2)).toEqual(["KGH/2026-27/32", "₹3,09,000.00"]);
  });

  it("let B2B and B2CL shrink on a phone, so their totals aren't pushed past the edge (review, m5)", async () => {
    phone.on = true;
    renderPage("/billing/gst-summary?tab=gstr1");
    // A minimum width spread B2B's three columns over 480 px, and its right-aligned total sat past a phone's edge.
    const b2b = (await screen.findByText("08BBBBB0000B1ZT")).closest("table") as HTMLElement;
    expect(b2b).toHaveClass("sm:min-w-[480px]");
    expect(b2b).not.toHaveClass("min-w-[480px]");
    // At 320 px its three columns' 40 px of padding each, and a 14 px GSTIN, still pushed the total 35 px past: on a
    // phone 12 px a side, and the GSTIN at 12 px.
    expect(b2b).toHaveClass("max-sm:[&_th]:!px-3", "max-sm:[&_td]:!px-3");
    expect(screen.getByText("08BBBBB0000B1ZT")).toHaveClass("font-mono", "max-sm:text-[12px]");
    // B2CL: a prefixed firm's bill number (KGH/2026-27/32) on one line and 20 px a side pushed its value 45-54 px past
    // a 320 px phone's edge and 5-14 past at 360 (review 2, Minor 1): B2B's phone cells, and on a phone the number may
    // wrap (after "/" and "-"). md:min-w-[640px] changed nothing at any width (its columns are wider), so it's gone.
    const num = screen.getByText("KGH/2026-27/32");
    const b2cl = num.closest("table") as HTMLElement;
    expect(b2cl).toHaveClass("max-sm:[&_th]:!px-3", "max-sm:[&_td]:!px-3", "whitespace-nowrap");
    expect(b2cl.className).not.toMatch(/min-w-/);
    expect(num.closest("td")).toHaveClass("max-sm:whitespace-normal");
  });

  it("give the purchases table B2B's phone cells, so a 22-character bill number leaves its Total on screen (review 2, Minor 1)", async () => {
    phone.on = true;
    renderPage("/billing/gst-summary?tab=gstr2b");
    // MBJ/GST/2026-27/001234 already wraps here (the table isn't nowrap); 20 px a side still put the Total 3-12 px past
    // a 320 px phone's edge.
    const table = (await screen.findByText("MBJ/GST/2026-27/001234")).closest("table") as HTMLElement;
    expect(table).toHaveClass("max-sm:[&_th]:!px-3", "max-sm:[&_td]:!px-3");
    expect(table.className).not.toMatch(/min-w-|whitespace-nowrap/);
  });

  it("keep today's order on a tablet or desktop", async () => {
    renderPage();
    const rates = await tableAfter("Rate-wise Breakdown (Outward)");
    expect(await within(rates).findByText("3%")).toBeInTheDocument();
    expect(headsOf(rates)).toEqual(["Rate", "Taxable", "CGST", "SGST", "IGST", "Total Tax", "Inv. Total", "Invoices"]);
    expect(headsOf(await tableAfter("GSTR-3B Summary"))).toEqual(["", "CGST", "SGST", "IGST", "Total"]);
    expect(headsOf(await tableAfter("HSN Summary"))).toEqual(["HSN Code", "Qty", "Taxable", "CGST", "SGST", "IGST", "Total Value", "Items"]);
    fireEvent.click(screen.getByRole("button", { name: "GSTR-1 (Outward)" }));
    const b2b = (await screen.findByText("08BBBBB0000B1ZT")).closest("table") as HTMLElement;
    expect(headsOf(b2b)).toEqual(["GSTIN", "Invoices", "Total Value"]);
  });
});

// On a phone the GSTR-3B tab's tables were 435 and 520 px wide in a 316 px box: IGST, 6.1's Net Tax Payable included,
// sat past the edge until slid sideways (audit rerun, NEW 8). Board 3, approved 21 Nov: on a phone each row's name
// takes its own line, its CGST, SGST and IGST under it in three columns under one head; Table 4 keeps its 4(A), 4(B)
// and 4(D) bands. jsdom lays nothing out, so these check the classes that make each row a grid; look/m-3b.js measures.
describe("the GSTR-3B tab on a phone (NEW 8)", () => {
  const T4 = {
    ...Object.fromEntries(["a_1_imports_goods", "a_2_imports_services", "a_3_rcm", "a_4_isd", "a_5_all_other_itc", "a_total",
      "b_1_non_reclaimable", "b_2_reclaimable", "b_total", "c_net_itc", "d_1_reclaimed", "d_2_ineligible"].map((row) => [row, heads(9000, 9000, 16582.91)])),
    ecrrs_opening_balance: null, ecrrs_closing_balance: null,
  };
  beforeEach(() => {
    get.mockImplementation((url: string) => Promise.resolve({
      data: url.startsWith("invoices/gst_summary") ? { ...SUMMARY, gstr3b_table4: T4 } : url.startsWith("invoices/gstr_export") ? EXPORT : {},
    }));
  });
  const tables = async () => [
    (await screen.findByText("3.1 — Outward Supplies")).closest("table") as HTMLElement,
    (await screen.findByText("4(A)(1) Import of goods")).closest("table") as HTMLElement,
  ];
  const ROWS = ["block", "[&_thead]:block", "[&_tbody]:block", "[&_tr]:grid", "[&_tr]:grid-cols-[repeat(3,minmax(min-content,1fr))]", "[&_tr]:gap-x-2",
    "[&_tr>:first-child]:col-span-3", "[&_th:first-child]:hidden"];

  it("stacks each row: its name on a line of its own, then CGST, SGST and IGST in three columns under one head", async () => {
    phone.on = true;
    renderPage("/billing/gst-summary?tab=gstr3b");
    const [summary, table4] = await tables();
    for (const table of [summary, table4]) {
      expect(table).toHaveClass(...ROWS);
      // A figure's column grows rather than run into the next (min-content); no minimum width to slide past.
      expect(table.className).not.toMatch(/min-w-/);
      // The name is each row's first cell (the grid's first line), the three figures after it.
      expect(headsOf(table).slice(1)).toEqual(["CGST", "SGST", "IGST"]);
    }
    const net = cellsOf(within(summary).getByText("6.1 — Net Tax Payable").closest("tr")!);
    expect(net).toHaveLength(4);
    expect(net[0]).toBe("6.1 — Net Tax Payable");
    // Table 4 is boxed: each row padded 12 px a side, a sub-row's name 12 px further in, and the bands kept, full width.
    expect(table4).toHaveClass("[&_tr]:px-3", "[&_td.pl-6]:pl-3", "[&_tr>td[colspan]]:-mx-3", "[&_tr>td[colspan]]:px-3");
    for (const band of ["4(A) ITC Available", "4(B) ITC Reversed", "4(D) Other Details"]) {
      expect(within(table4).getByText(band).closest("td")).toHaveAttribute("colspan", "4");
    }
    // Below 360 px (a 320 px phone) three bold five-figure sums didn't fit Table 4's rows: there the tab is padded 16 px
    // a side, Table 4's rows 8 and its columns 4 px apart.
    expect(table4).toHaveClass("max-[359px]:[&_tr]:!px-2", "max-[359px]:[&_tr]:!gap-x-1", "max-[359px]:[&_tr>td[colspan]]:!-mx-2");
    expect(summary.closest(".p-5")).toHaveClass("max-[359px]:!px-4");
    // No Cess column, as today.
    expect(within(table4).queryByText(/Cess/)).toBeNull();
  });

  it("keeps today's tables on a tablet or desktop", async () => {
    renderPage("/billing/gst-summary?tab=gstr3b");
    const [summary, table4] = await tables();
    expect(summary).toHaveClass("table-premium", "text-[13px]", "min-w-[420px]");
    expect(table4).toHaveClass("table-premium", "text-[12px]", "min-w-[520px]");
    for (const table of [summary, table4]) expect(table.className).not.toMatch(/\[&_/);
    expect(summary.closest(".p-5")!.className).toBe("p-5");
    expect(headsOf(summary)).toEqual(["", "CGST", "SGST", "IGST"]);
  });
});
