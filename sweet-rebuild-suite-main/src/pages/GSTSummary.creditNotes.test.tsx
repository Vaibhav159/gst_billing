/**
 * Credit notes on the GST page (C-30, board 8): the GSTR-1 tab lists each note where it is filed (CDNR, CDNUR, or off
 * the B2CS row), the B2CS section says what was taken off it, the "taxable value by table" strip gains CDNR and CDNUR
 * as minus figures, and Table 13 lists the bills' and the notes' number ranges from the portal file. 3B shows the bills,
 * the notes and what is reported; the Outward Supply card is net of the notes. KIRAN JEWELLERS, November 2026.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import GSTSummary from "./GSTSummary";
import { formatDate } from "@/utils/mockData";

const { get, toast } = vi.hoisted(() => ({ get: vi.fn(), toast: vi.fn() }));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN JEWELLERS", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN",
    opening_credit_cgst: "0.00", opening_credit_sgst: "0.00", opening_credit_igst: "0.00", opening_credit_month: null }], update: vi.fn() }),
  businessSlug: (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
  fetchAllPages: async () => [],
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
});

const heads = (cgst: number, sgst: number, igst: number) => ({ cgst, sgst, igst, total: Math.round((cgst + sgst + igst) * 100) / 100 });
const zero = heads(0, 0, 0);

/** The month's summary, net of its two notes, as gst_summary gives it. */
function summary(over: Record<string, unknown> = {}) {
  return {
    rate_slabs: { outward: [{ rate: 3, taxable: 1615370, cgst: 11499.6, sgst: 11499.6, igst: 25599.9, total: 1663969.1, invoice_count: 19 }], inward: [] },
    hsn_summary: [],
    invoice_totals: { outward: 1835990, inward: 0, credit_notes: 172261 },
    gstr3b: {
      output_tax: heads(11499.6, 11499.6, 25599.9), input_tax_credit: zero, net_payable: zero, itc_carry_forward: zero,
      credit_notes: { count: 2, taxable: 167240, cgst: 466.2, sgst: 466.2, igst: 4084.8, total: 5017.2 },
    },
    gstr3b_table4: null,
    itc_aging: { buckets: {}, urgent_invoices: [] },
    credit_brought_forward: zero,
    effective: { current_itc: 0, effective_itc: 0, effective_net_tax: 0, effective_cash: zero, effective_carry_forward: zero },
    ...over,
  };
}

const NOTES = [
  { id: 3, nt_num: "CN/2026-27/3", nt_dt: "2026-11-20", party_name: "Sona Ornaments", invoice_id: 208, inum: "208", table: "cdnr",
    pos: "24", val: 140245, txval: 136160, camt: 0, samt: 0, iamt: 4084.8 },
  { id: 2, nt_num: "CN/2026-27/2", nt_dt: "2026-11-14", party_name: "Anita Sharma", invoice_id: 196, inum: "196", table: "b2cs",
    pos: "08", val: 32012, txval: 31080, camt: 466.2, samt: 466.2, iamt: 0 },
];
const EXPORT = {
  gstr1: {
    b2b: [{ ctin: "24AACFS5512M1Z8", inv: [{ inum: "208", idt: "12-11-2026", val: 867579, itms: [{ itm_det: { rt: 3, txval: 842310, camt: 0, samt: 0, iamt: 25269.3 } }] }] }],
    b2cl: [{ pos: "07", inv: [{ id: 210, inum: "210", idt: "14-11-2026", val: 152440, itms: [{ itm_det: { rt: 3, txval: 148000, iamt: 4440 } }] }] }],
    // Net of the B2CS note.
    b2cs: [{ sply_ty: "INTRA", pos: "08", rt: 3, txval: 761220, camt: 11418.3, samt: 11418.3, iamt: 0 }],
    cdnr: [{ ctin: "24AACFS5512M1Z8", nt: [{ nt_num: "CN/2026-27/3", itms: [{ num: 1, itm_det: { rt: 3, txval: 136160, camt: 0, samt: 0, iamt: 4084.8 } }] }] }],
    cdnur: [],
    hsn: {},
    credit_notes: NOTES,
  },
  gstr3b: { sup_details: { osup_det: { txval: 1615370, camt: 11499.6, samt: 11499.6, iamt: 25599.9 } }, itc_elg: {}, tax_pmt: null },
  gstr2b: { inward_invoices: [] },
  warnings: [],
};
const PORTAL = {
  file: { gstin: "08AAGPL3375F1ZO", fp: "112026", doc_issue: { doc_det: [
    { doc_num: 1, docs: [{ num: 1, from: "196", to: "214", totnum: 19, cancel: 0, net_issue: 19 }] },
    { doc_num: 5, docs: [{ num: 1, from: "CN/2026-27/2", to: "CN/2026-27/3", totnum: 2, cancel: 0, net_issue: 2 }] },
  ] } },
  meta: { gstin: "08AAGPL3375F1ZO", fp: "112026", invoice_counts: { b2b: 1, b2cl: 1, b2cs: 17, cdnr: 1, cdnur: 0, b2cs_notes: 1 },
    taxable_by_table: { b2b: 842310, b2cl: 148000, b2cs: 761220, cdnr: -136160, cdnur: 0 }, taxable_total: 1615370, rows: 4,
    skipped: [], warnings: [], issues: [] },
};

function answer(perFirm = summary(), exported: unknown = EXPORT) {
  get.mockImplementation((url: string) => Promise.resolve({
    data: url.startsWith("invoices/gst_summary") ? perFirm
      : url.startsWith("invoices/stats") ? { totals: { outward: 1835990, inward: 0 }, monthly: [] }
      : url.startsWith("invoices/gstr_export") ? exported
      : url.startsWith("invoices/gstr1-portal-json") ? PORTAL : {},
  }));
}

beforeEach(() => localStorage.setItem("gst_access_token", "token"));
afterEach(() => { localStorage.clear(); get.mockReset(); toast.mockClear(); });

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
const openNovember = (url: string) => {
  renderPage(url);
  fireEvent.change(screen.getByDisplayValue("All Businesses"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Nov" }));
};
const cells = (row: HTMLElement) => [...row.querySelectorAll("td")].map((td) => td.textContent);
const sectionOf = async (heading: string | RegExp) => (await screen.findByText(heading)).closest("section") as HTMLElement;

describe("the GSTR-1 tab's credit notes (C-30)", () => {
  it("lists each note where it is filed, its figures as minus figures, linked to the note", async () => {
    answer();
    openNovember("/billing/gst-summary?tab=gstr1");
    const section = await sectionOf("Credit notes (2)");
    expect(within(section).getByRole("link", { name: "CN/2026-27/3" })).toHaveAttribute("href", "/billing/credit-note/3");
    const [first, second] = [...section.querySelectorAll("tbody tr")] as HTMLElement[];
    expect(cells(first)).toEqual(["CN/2026-27/3", formatDate("2026-11-20"), "Sona Ornaments · bill 208", "CDNR · 24",
      "-₹1,36,160.00", "-₹4,084.80", "—", "—"]);
    expect(cells(second)).toEqual(["CN/2026-27/2", formatDate("2026-11-14"), "Anita Sharma · bill 196", "B2CS, netted · 08",
      "-₹31,080.00", "—", "-₹466.20", "-₹466.20"]);
    // The board's "New" marked what was new on it, not for the page to keep.
    expect(within(section).queryByText("New")).toBeNull();
  });

  it("files a note against a B2CL bill as CDNUR", async () => {
    answer(summary(), { ...EXPORT, gstr1: { ...EXPORT.gstr1, credit_notes: [{ ...NOTES[0], id: 4, table: "cdnur", pos: "07" }] } });
    openNovember("/billing/gst-summary?tab=gstr1");
    const section = await sectionOf("Credit notes (1)");
    expect(within(section).getByText("CDNUR · 07")).toBeInTheDocument();
  });

  it("says what the notes took off the B2CS rows", async () => {
    answer();
    openNovember("/billing/gst-summary?tab=gstr1");
    expect(await screen.findByText("Less credit notes ₹31,080.00 (taken off these rows)")).toBeInTheDocument();
  });

  it("has no section, and nothing taken off B2CS, in a month with no notes", async () => {
    answer(summary({ gstr3b: { ...summary().gstr3b, credit_notes: { count: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 } } }),
      { ...EXPORT, gstr1: { ...EXPORT.gstr1, cdnr: [], credit_notes: [] } });
    openNovember("/billing/gst-summary?tab=gstr1");
    await screen.findByText(/^B2CS — Unregistered/);
    expect(screen.queryByText(/^Credit notes \(/)).toBeNull();
    expect(screen.queryByText(/taken off these rows/)).toBeNull();
  });
});

describe("the taxable value by table, with credit notes (C-30)", () => {
  it("gains CDNR and CDNUR from the portal file as minus figures, and still matches the month's books", async () => {
    answer();
    openNovember("/billing/gst-summary?tab=gstr1");
    const section = await sectionOf("Taxable value in the portal file");
    const figure = (label: string) => within(section).getByText(label).nextElementSibling?.textContent;
    expect([figure("B2B"), figure("B2CL"), figure("B2CS (net)"), figure("CDNR"), figure("CDNUR"), figure("Total")]).toEqual([
      "₹8,42,310.00", "₹1,48,000.00", "₹7,61,220.00", "-₹1,36,160.00", "₹0.00", "₹16,15,370.00"]);
    expect(await within(section).findByText("Matches November's outward taxable value, ₹16,15,370.00")).toBeInTheDocument();
  });

  it("works them out from the tab's own tables for a year", async () => {
    answer();
    renderPage("/billing/gst-summary?tab=gstr1");
    fireEvent.change(screen.getByDisplayValue("All Businesses"), { target: { value: "1" } });
    const section = await sectionOf("Taxable value by table");
    const figure = (label: string) => within(section).getByText(label).nextElementSibling?.textContent;
    expect([figure("CDNR"), figure("CDNUR"), figure("Total")]).toEqual(["-₹1,36,160.00", "₹0.00", "₹16,15,370.00"]);
  });
});

describe("Table 13 on the GSTR-1 tab (C-30)", () => {
  it("lists the month's bills and credit notes from the portal file, and no challans", async () => {
    answer();
    openNovember("/billing/gst-summary?tab=gstr1");
    const section = await sectionOf("Documents issued (Table 13)");
    await waitFor(() => expect(section.querySelectorAll("tbody tr")).toHaveLength(2));
    expect([...section.querySelectorAll("thead th")].map((th) => th.textContent)).toEqual(["Kind", "From", "To", "Total", "Cancelled", "Issued"]);
    expect([...section.querySelectorAll("tbody tr")].map((tr) => cells(tr as HTMLElement))).toEqual([
      ["Invoices for outward supply", "196", "214", "19", "0", "19"],
      ["Credit notes", "CN/2026-27/2", "CN/2026-27/3", "2", "0", "2"],
    ]);
    expect(within(section).queryByText(/challan/i)).toBeNull();
  });

  it("says how to see it when no portal file is made", async () => {
    answer();
    renderPage("/billing/gst-summary?tab=gstr1");
    const section = await sectionOf("Documents issued (Table 13)");
    expect(within(section).getByText("Make the portal file for a firm and a month to see Table 13.")).toBeInTheDocument();
  });

  it("names the notes in the portal file's toast", async () => {
    URL.createObjectURL = vi.fn(() => "blob:portal") as never;
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    answer();
    openNovember("/billing/gst-summary?tab=gstr1");
    await sectionOf("Credit notes (2)");
    fireEvent.click(screen.getByRole("button", { name: /Portal JSON/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Portal JSON ready", description: expect.stringMatching(/^1 B2B, 1 B2CL, 17 B2C invoices, 2 credit notes — /) })));
  });
});

describe("3B and the cards with credit notes (C-30)", () => {
  it("shows the bills' tax, less the notes', and what is reported, on the Summary tab", async () => {
    answer();
    openNovember("/billing/gst-summary");
    const bills = (await screen.findByText("Output Tax (Sales) · Bills")).closest("tr") as HTMLElement;
    // CGST, SGST, IGST, Total.
    expect(cells(bills).slice(1)).toEqual(["₹11,965.80", "₹11,965.80", "₹29,684.70", "₹53,616.30"]);
    expect(cells(screen.getByText("Less credit notes").closest("tr") as HTMLElement).slice(1))
      .toEqual(["-₹466.20", "-₹466.20", "-₹4,084.80", "-₹5,017.20"]);
    expect(cells(screen.getByText("Output Tax · To report").closest("tr") as HTMLElement).slice(1))
      .toEqual(["₹11,499.60", "₹11,499.60", "₹25,599.90", "₹48,599.10"]);
  });

  it("shows them on the GSTR-3B tab's 3.1 rows", async () => {
    answer();
    openNovember("/billing/gst-summary?tab=gstr3b");
    const bills = (await screen.findByText("3.1 — Outward Supplies · Bills")).closest("tr") as HTMLElement;
    expect(cells(bills).slice(1)).toEqual(["₹11,965.80", "₹11,965.80", "₹29,684.70"]);
    expect(cells(screen.getByText("Less credit notes").closest("tr") as HTMLElement).slice(1)).toEqual(["-₹466.20", "-₹466.20", "-₹4,084.80"]);
    expect(cells(screen.getByText("3.1 — To report").closest("tr") as HTMLElement).slice(1)).toEqual(["₹11,499.60", "₹11,499.60", "₹25,599.90"]);
  });

  it("keeps one Output Tax row, and 3.1 as it was, with no notes", async () => {
    answer(summary({ gstr3b: { ...summary().gstr3b, credit_notes: { count: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 } } }),
      { ...EXPORT, gstr1: { ...EXPORT.gstr1, credit_notes: [] } });
    openNovember("/billing/gst-summary");
    expect(await screen.findByText("Output Tax (Sales)")).toBeInTheDocument();
    expect(screen.queryByText("Less credit notes")).toBeNull();
  });

  it("takes the notes off the Outward Supply card, and says so", async () => {
    answer();
    openNovember("/billing/gst-summary");
    const card = () => screen.getByText("Outward Supply").closest(".stat-card") as HTMLElement;
    await waitFor(() => expect(card()).toHaveAttribute("title", "₹16,63,729.00"));
    expect(card()).toHaveTextContent("Sales + tax + round-off, less credit notes ₹1,72,261.00");
  });

  it("shows a slab the notes took below nothing", async () => {
    // A note for a 0.25% diamond sold last month, in a month with no diamond sales.
    const perFirm = summary();
    perFirm.rate_slabs.outward = [...perFirm.rate_slabs.outward,
      { rate: 0.25, taxable: -40000, cgst: -50, sgst: -50, igst: 0, total: -40100, invoice_count: 0 }];
    answer(perFirm);
    openNovember("/billing/gst-summary");
    const table = (await screen.findByText("Rate-wise Breakdown (Outward)")).parentElement as HTMLElement;
    await waitFor(() => expect(within(table).getByText("0.25%")).toBeInTheDocument());
    expect(within(within(table).getByText("0.25%").closest("tr") as HTMLElement).getByText("-₹40,000.00")).toBeInTheDocument();
  });
});

// R1-F10: a December whose note is more than its sales: 3B "To report" showed -₹466.20 a head, and the carry showed
// nowhere. R1-F11: the monthly trend is the bills' tax, before notes, beside cards that are after them.
describe("notes beyond a month's sales (R1-F10)", () => {
  const december = () => summary({
    rate_slabs: { outward: [], inward: [] },
    invoice_totals: { outward: 0, inward: 0, credit_notes: 32012 },
    gstr3b: {
      output_tax: heads(-466.2, -466.2, 0), input_tax_credit: zero, net_payable: zero, itc_carry_forward: zero,
      credit_notes: { count: 1, taxable: 31080, cgst: 466.2, sgst: 466.2, igst: 0, total: 932.4 },
      negative_carried: heads(466.2, 466.2, 0),
    },
  });
  const exported = (osup: Record<string, number>) => ({
    ...EXPORT,
    gstr1: { ...EXPORT.gstr1, credit_notes: [NOTES[1]] },
    gstr3b: { ...EXPORT.gstr3b, sup_details: { osup_det: { txval: 0, ...osup } } },
  });

  it("reports nothing below 0, and shows the rest as carried to next month's tax", async () => {
    answer(december(), exported({ camt: 0, samt: 0, iamt: 0 }));
    openNovember("/billing/gst-summary");
    const toReport = (await screen.findByText("Output Tax · To report")).closest("tr") as HTMLElement;
    expect(cells(toReport).slice(1)).toEqual(["₹0.00", "₹0.00", "₹0.00", "₹0.00"]);
    expect(cells(screen.getByText("Output Tax (Sales) · Bills").closest("tr") as HTMLElement).slice(1)).toEqual(["₹0.00", "₹0.00", "₹0.00", "₹0.00"]);
    expect(cells(screen.getByText("+ Carried to next month's tax").closest("tr") as HTMLElement).slice(1))
      .toEqual(["₹466.20", "₹466.20", "₹0.00", "₹932.40"]);
    expect(screen.getByText(/^₹932.40 carried to next month's tax: the credit notes are more than the sales/)).toBeInTheDocument();
    const card = screen.getByText("Output Tax").closest(".stat-card") as HTMLElement;
    expect(card).toHaveAttribute("title", "₹0.00");
    expect(card).toHaveTextContent("₹932.40 carried to next month's tax");
  });

  it("says nothing is carried in a month whose sales cover its notes", async () => {
    answer();
    openNovember("/billing/gst-summary");
    await screen.findByText("Output Tax · To report");
    expect(screen.queryByText(/carried to next month's tax/)).toBeNull();
  });

  it("does the same on the GSTR-3B tab, whether or not the file's 3.1 was floored at 0", async () => {
    for (const osup of [{ camt: 0, samt: 0, iamt: 0 }, { camt: -466.2, samt: -466.2, iamt: 0 }]) {
      answer(december(), exported(osup));
      openNovember("/billing/gst-summary?tab=gstr3b");
      const toReport = (await screen.findByText("3.1 — To report")).closest("tr") as HTMLElement;
      expect(cells(toReport).slice(1)).toEqual(["₹0.00", "₹0.00", "₹0.00"]);
      expect(cells(screen.getByText("3.1 — Outward Supplies · Bills").closest("tr") as HTMLElement).slice(1)).toEqual(["₹0.00", "₹0.00", "₹0.00"]);
      expect(cells(screen.getByText("+ Carried to next month's tax").closest("tr") as HTMLElement).slice(1)).toEqual(["₹466.20", "₹466.20", "₹0.00"]);
      cleanup();
    }
  });
});

describe("the monthly trend (R1-F11)", () => {
  it("says its output is the bills' tax, before credit notes", async () => {
    answer();
    renderPage();
    expect(await screen.findByText("Output on bills, before credit notes")).toBeInTheDocument();
    expect(screen.getByText("Monthly tax trend")).toBeInTheDocument();
  });
});
