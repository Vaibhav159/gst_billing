/**
 * Every row of every table the phone reorders (C-27, review m6): on a phone each row must be its desktop row permuted
 * exactly as the heads are. Each row lists its own cells' keys, so one row's slip left it in the desktop order (CGST
 * under "Total") while the others were right; the old test looked at 2 of the GSTR-3B summary's 7 rows. Here all 7
 * are drawn (the portal balance and the credit carried on too), with the rate and HSN tables, the GSTR-1 tab's B2B
 * and B2CL tables, and the purchases tab's (review, m9). Adapted from the reviewer's lab test.
 */
import { cleanup, render, screen } from "@testing-library/react";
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

// Every head different in every row, so a misplaced cell can't pass for the right one.
const h = (cgst: number, sgst: number, igst = 0) => ({ cgst, sgst, igst, total: cgst + sgst + igst });
const SUMMARY = {
  rate_slabs: { outward: [{ rate: 3, taxable: 1000000, cgst: 15000, sgst: 15001, igst: 2, total: 1030003, invoice_count: 12 }], inward: [] },
  hsn_summary: [{ hsn_code: "711319", qty: 120.5, taxable: 1000000, cgst: 15000, sgst: 15001, igst: 2, total: 1030003, count: 12 }],
  gstr3b: { output_tax: h(15000, 15001, 1), input_tax_credit: h(9000, 9001, 2), net_payable: null, itc_carry_forward: null },
  gstr3b_table4: null,
  itc_aging: { buckets: {}, urgent_invoices: [] },
  credit_brought_forward: h(100, 101, 3),
  effective: { carry_forward_itc: 204, current_itc: 18003, effective_itc: 18207, effective_net_tax: 0, effective_cash: { cgst: 0, sgst: 0, igst: 0 },
    effective_carry_forward: { cgst: 5, sgst: 6, igst: 7, total: 18 } },
  opening_applied: { month: "2026-04-01", portal: h(300, 301, 4), replaced: h(100, 101, 3) },
  net_payable_reason: "per_gstin",
};
const EXPORT = {
  gstr1: {
    b2b: [{ ctin: "08BBBBB0000B1ZT", inv: [{ inum: "KGH/2026-27/31", val: 103000, itms: [{ itm_det: { rt: 3, txval: 100000, camt: 1500, samt: 1500, iamt: 0 } }] }] }],
    b2cl: [{ pos: "27", inv: [{ id: 9, inum: "KGH/2026-27/32", idt: "15-09-2026", val: 309000, itms: [{ itm_det: { rt: 3, txval: 300000, iamt: 9000 } }] }] }],
    b2cs: [], hsn: {},
  },
  gstr3b: { sup_details: {}, itc_elg: {}, tax_pmt: null },
  gstr2b: { inward_invoices: [{ invoice_number: "MBJ/GST/2026-27/001234", invoice_date: "2026-09-02", supplier_name: "JAIPUR BULLION",
    supplier_gstin: "08BBBBB0000B1ZT", taxable_value: 300000, tax_amount: 9000, total: 309000 }] },
  warnings: [],
};

beforeEach(() => {
  localStorage.setItem("gst_access_token", "token");
  get.mockImplementation((url: string) => Promise.resolve({
    data: url.startsWith("invoices/gst_summary") ? SUMMARY : url.startsWith("invoices/gstr_export") ? EXPORT : {},
  }));
});
afterEach(() => { localStorage.clear(); phone.on = false; get.mockReset(); });

type Table = { heads: string[]; rows: string[][] };
const read = (table: HTMLTableElement): Table => ({
  heads: [...table.querySelectorAll("thead th")].map((t) => t.textContent ?? ""),
  rows: [...table.querySelectorAll("tbody tr")].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent ?? "")),
});
const tableAfter = (text: string) => {
  const at = screen.getByText(text);
  return [...document.querySelectorAll("table")].find((t) => at.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING) as HTMLTableElement;
};

async function grab(on: boolean, url: string, ready: string, names: string[]) {
  phone.on = on;
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
          <Route path="/billing/gst-summary" element={<GSTSummary />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByText(ready, undefined, { timeout: 15000 });
  const out: Record<string, Table> = {};
  for (const name of names) out[name] = read(tableAfter(name));
  cleanup();
  return out;
}

function permutedAsHeads(desk: Record<string, Table>, ph: Record<string, Table>) {
  for (const name of Object.keys(desk)) {
    const order = ph[name].heads.map((head) => desk[name].heads.indexOf(head));
    expect(order.every((i) => i >= 0), name).toBe(true);
    expect(order[1], `${name}: the total second`).not.toBe(1);
    expect(ph[name].rows.length, name).toBe(desk[name].rows.length);
    desk[name].rows.forEach((row, i) => expect([name, i, ph[name].rows[i]]).toEqual([name, i, order.map((j) => row[j])]));
  }
}

describe("every row the phone reorders (C-27, review m6)", () => {
  it("is its desktop row permuted as the heads are: rate, all 7 GSTR-3B rows, HSN", async () => {
    const tables = ["Rate-wise Breakdown (Outward)", "GSTR-3B Summary", "HSN Summary"];
    const desk = await grab(false, "/billing/gst-summary", "711319", tables);
    const ph = await grab(true, "/billing/gst-summary", "711319", tables);
    expect(desk["GSTR-3B Summary"].rows).toHaveLength(7);
    permutedAsHeads(desk, ph);
  });

  it("is its desktop row permuted as the heads are: GSTR-1's B2B and B2CL", async () => {
    const tables = ["B2B — Registered Dealers (1 party)", "B2CL — unregistered, other State, over ₹1 lakh (1 invoice)"];
    const desk = await grab(false, "/billing/gst-summary?tab=gstr1", "08BBBBB0000B1ZT", tables);
    const ph = await grab(true, "/billing/gst-summary?tab=gstr1", "08BBBBB0000B1ZT", tables);
    permutedAsHeads(desk, ph);
  });

  it("is its desktop row permuted as the heads are: the purchases tab (review, m9)", async () => {
    const tables = ["GSTR-2B — Inward Supply Matching"];
    const desk = await grab(false, "/billing/gst-summary?tab=gstr2b", "JAIPUR BULLION", tables);
    const ph = await grab(true, "/billing/gst-summary?tab=gstr2b", "JAIPUR BULLION", tables);
    expect(ph[tables[0]].heads).toEqual(["Invoice #", "Total", "Date", "Supplier", "GSTIN", "Taxable", "Tax"]);
    permutedAsHeads(desk, ph);
  });
});
