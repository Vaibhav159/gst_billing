/**
 * The Invoices page's four tabs (boards 1, 2 and 5): Bills, Challans, Credit notes and Drafts, the tab in the address.
 * Only the tab open is loaded, but for one small request for the Challans tab's badge (the Neon compute budget).
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import InvoiceList from "./InvoiceList";

const { phone, perm, gets, deletes, toast } = vi.hoisted(() => ({
  phone: { on: false },
  perm: { canCreate: true, canDelete: true },
  gets: [] as string[],
  deletes: [] as string[],
  toast: vi.fn(),
}));

const challan = (id: number, number: string, date: string, due: string, party: string, note: string, pieces: number, withBuyer: number, value: string) => ({
  id, business: 1, business_name: "KIRAN JEWELLERS", customer: 7, party_name: party, party_address: "", party_gstin: "",
  party_state: "", place_of_supply: "", challan_number: number, challan_date: date, note, lines: [], pieces,
  with_buyer: withBuyer, value, value_with_buyer: value, status: "open", due_date: due, created_by_name: "", created_at: "", updated_at: "",
});
const CHALLANS = [
  challan(14, "DC/2026-27/14", "2026-11-18", "2027-05-18", "Mehta Jewels", "Jaipur · courier, AWB 7741 2208", 6, 4, "342600.00"),
  challan(57, "57", "2026-11-09", "2027-05-09", "Sona Ornaments", "", 5, 2, "112400.00"),
  challan(9, "DC/2026-27/9", "2026-06-22", "2026-12-22", "Kiran Arts", "", 2, 1, "48250.00"),
];
const NOTES = [{
  id: 3, business: 1, business_name: "KIRAN JEWELLERS", customer: 8, invoice: 208, invoice_number: "208", invoice_date: "2026-11-12",
  note_number: "CN/2026-27/3", note_date: "2026-11-20", reason: "returned", party_name: "Sona Ornaments", party_address: "",
  party_gstin: "24AACFS5512M1Z8", party_state: "Gujarat", place_of_supply: "24", round_off: "0.20", total_amount: "140245.00",
  taxable: "136160.00", cgst: "0.00", sgst: "0.00", igst: "4084.80", lines: [], created_by_name: "", created_at: "",
}];
// As the list sends them: each draft's form left out, its lines counted (R2-F19).
const DRAFTS = [
  { id: 5, business: 1, business_name: "KIRAN JEWELLERS", customer: 11, label: "Anita Sharma", invoice_number: "214", invoice_date: "2026-11-16",
    item_count: 1, total: "77135.00", version: 1, created_by_name: "Kiran", updated_by_name: "Kiran",
    created_at: "2026-11-18T10:10:00Z", updated_at: "2026-11-18T10:10:00Z" },
  { id: 6, business: 1, business_name: "KIRAN JEWELLERS", customer: null, label: "No party yet", invoice_number: "", invoice_date: "2026-11-19",
    item_count: 3, total: "210980.00", version: 2, created_by_name: "Raju", updated_by_name: "Raju",
    created_at: "2026-11-19T05:35:00Z", updated_at: "2026-11-19T05:35:00Z" },
];
const SUMMARY = {
  count: 5,
  series: [
    { num: 1, from: "DC/2026-27/11", to: "DC/2026-27/15", totnum: 5, cancel: 1, net_issue: 4 },
    { num: 2, from: "57", to: "57", totnum: 1, cancel: 0, net_issue: 1 },
  ],
};

vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => {
      gets.push(url);
      const page = (results: unknown[]) => ({ data: { count: results.length, next: null, previous: null, results } });
      if (url.startsWith("delivery-challans/summary/")) return Promise.resolve({ data: SUMMARY });
      if (url.startsWith("delivery-challans/")) {
        return Promise.resolve(url.includes("page_size=1") ? { data: { count: 2, next: null, previous: null, results: [] } } : page(CHALLANS));
      }
      if (url.startsWith("credit-notes/")) return Promise.resolve(page(NOTES));
      if (url.startsWith("bill-drafts/")) return Promise.resolve({ data: DRAFTS });
      return Promise.resolve({ data: {} });
    },
    delete: (url: string) => { deletes.push(url); return Promise.resolve({ status: 204 }); },
  },
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perm }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({
    items: [], remove: vi.fn(), isLoading: false, isLoadingMore: false, hasMore: false, loadMore: vi.fn(), totalCount: 0,
    error: null, refetch: vi.fn(),
  }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN JEWELLERS" }, { id: "2", name: "SHREE LODHA" }] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: () => ({ data: null, isLoading: false, error: null, refetch: vi.fn() }),
  fetchAllInvoices: vi.fn(),
}));

beforeEach(() => {
  // Today is 20 Nov 2026 in IST: only the clock is faked, so the debounce and waitFor keep their timers.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-20T10:00:00+05:30") });
  localStorage.setItem("gst_access_token", "token");
  gets.length = 0;
  deletes.length = 0;
  phone.on = false;
  perm.canCreate = true;
  perm.canDelete = true;
});
afterEach(() => { vi.useRealTimers(); localStorage.clear(); });

function renderList(at = "/billing/invoice/list") {
  return renderRoutes([{
    element: <Outlet context={{ selectedFY: "2026-27" }} />,
    children: [{ path: "/billing/invoice/list", element: <InvoiceList /> }],
  }], [at]);
}
const tab = (name: RegExp | string) => screen.getByRole("tab", { name });
const documentGets = () => gets.filter((u) => /^(delivery-challans|credit-notes|bill-drafts)\//.test(u));

describe("the Invoices page's tabs", () => {
  it("opens on Bills, today's list, with Practice beside New Invoice", async () => {
    renderList();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Bills", expect.stringMatching(/^Challans/), "Credit notes", "Drafts"]);
    expect(tab("Bills")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("link", { name: /Practice/ })).toHaveAttribute("href", "/billing/practice");
    expect(screen.getByRole("link", { name: /New Invoice/ })).toHaveAttribute("href", "/billing/invoice/add");
    await within(tab(/^Challans/)).findByText("2 over a week");
  });

  it("keeps the tab in the address", async () => {
    const { router } = renderList();
    fireEvent.click(tab(/^Challans/));
    await waitFor(() => expect(router.state.location.search).toBe("?tab=challans"));
    expect(tab(/^Challans/)).toHaveAttribute("aria-selected", "true");
    fireEvent.click(tab("Credit notes"));
    await waitFor(() => expect(router.state.location.search).toBe("?tab=credit-notes"));
    fireEvent.click(tab("Bills"));
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("shows Drafts only to those who may make bills", async () => {
    perm.canCreate = false;
    renderList("/billing/invoice/list?tab=drafts");
    await within(tab(/^Challans/)).findByText("2 over a week");
    expect(screen.queryByRole("tab", { name: "Drafts" })).toBeNull();
    expect(tab("Bills")).toHaveAttribute("aria-selected", "true");
    expect(documentGets().filter((u) => u.startsWith("bill-drafts/"))).toEqual([]);
  });

  it("badges Challans from one small request for open ones over a week, and loads no other tab", async () => {
    renderList();
    expect(await within(tab(/^Challans/)).findByText("2 over a week")).toBeInTheDocument();
    expect(documentGets()).toEqual(["delivery-challans/?status=open&date_to=2026-11-12&page_size=1"]);
    fireEvent.click(tab("Credit notes"));
    await screen.findByText("CN/2026-27/3");
    expect(documentGets().filter((u) => u.startsWith("credit-notes/"))).toHaveLength(1);
    expect(documentGets().filter((u) => u.startsWith("bill-drafts/"))).toEqual([]);
  });
});

describe("the Challans tab (board 1)", () => {
  it("puts New challan in the header, in place of the bills' buttons", async () => {
    renderList("/billing/invoice/list?tab=challans");
    expect(screen.getByRole("link", { name: /New challan/ })).toHaveAttribute("href", "/billing/challan/new");
    expect(screen.queryByRole("link", { name: /New Invoice/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Practice/ })).toBeNull();
    await screen.findByText("DC/2026-27/14");
  });

  it("lists each challan's number, party and note, pieces, value with the buyer and age, coloured", async () => {
    renderList("/billing/invoice/list?tab=challans");
    const row = (number: string) => screen.getByText(number).closest("tr") as HTMLElement;
    await screen.findByText("DC/2026-27/14");
    expect(row("DC/2026-27/14")).toHaveTextContent("Mehta Jewels");
    expect(row("DC/2026-27/14")).toHaveTextContent("Jaipur · courier, AWB 7741 2208");
    expect(row("DC/2026-27/14")).toHaveTextContent("6 sent · 4 with buyer");
    expect(row("DC/2026-27/14")).toHaveTextContent("₹3,42,600");
    expect(within(row("DC/2026-27/14")).queryByText("paper book")).toBeNull();
    expect(within(row("57")).getByText("paper book")).toBeInTheDocument();
    // Two days: plain; eleven: amber; 151: red, with the date the bill is due.
    expect(within(row("DC/2026-27/14")).getByText("With the buyer 2 days")).not.toHaveAttribute("data-flag");
    expect(within(row("57")).getByText("With the buyer 11 days")).toHaveAttribute("data-flag", "week");
    expect(within(row("DC/2026-27/9")).getByText("Bill or bring back by 22 Dec 2026")).toHaveAttribute("data-flag", "due-soon");
    expect(within(row("57")).getByRole("link", { name: "Open challan 57" })).toHaveAttribute("href", "/billing/challan/57");
  });

  it("totals the list and says a challan is not a sale", async () => {
    renderList("/billing/invoice/list?tab=challans");
    expect(await screen.findByText("3 open challans · 7 pieces with buyers · ₹5,03,250 at the challans' value")).toBeInTheDocument();
    expect(screen.getByText("Not a sale: nothing here is in the GST returns or the sales figures until it is billed.")).toBeInTheDocument();
  });

  it("asks for open challans first, then as searched, by firm, closed or all", async () => {
    renderList("/billing/invoice/list?tab=challans");
    const lists = () => documentGets().filter((u) => u.startsWith("delivery-challans/?") && !u.includes("page_size=1"));
    await waitFor(() => expect(lists()).toEqual(["delivery-challans/?status=open"]));
    fireEvent.change(screen.getByRole("textbox", { name: "Search challans" }), { target: { value: "Mehta" } });
    await waitFor(() => expect(lists().at(-1)).toBe("delivery-challans/?status=open&search=Mehta"));
    fireEvent.change(screen.getByRole("combobox", { name: "Firm" }), { target: { value: "2" } });
    await waitFor(() => expect(lists().at(-1)).toBe("delivery-challans/?status=open&business=2&search=Mehta"));
    fireEvent.click(screen.getByRole("button", { name: /^Closed/ }));
    await waitFor(() => expect(lists().at(-1)).toBe("delivery-challans/?status=closed&business=2&search=Mehta"));
    fireEvent.click(screen.getByRole("button", { name: /^All/ }));
    await waitFor(() => expect(lists().at(-1)).toBe("delivery-challans/?business=2&search=Mehta"));
  });

  it("gives the CA a firm's series for a month, for Table 13's row the app's file leaves out", async () => {
    renderList("/billing/invoice/list?tab=challans");
    await screen.findByText("DC/2026-27/14");
    expect(documentGets().some((u) => u.startsWith("delivery-challans/summary/"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Numbers for the CA" }));
    expect(await screen.findByText("5 challans")).toBeInTheDocument();
    expect(documentGets().filter((u) => u.startsWith("delivery-challans/summary/")))
      .toEqual(["delivery-challans/summary/?business=1&date_from=2026-11-01&date_to=2026-11-30"]);
    expect(screen.getByText("DC/2026-27/11").closest("p")).toHaveTextContent("DC/2026-27/11 to DC/2026-27/15 · 5 numbers · 1 cancelled");
    expect(screen.getByText(/The app's GSTR-1 file leaves challans out/)).toHaveTextContent(
      "Your CA can add Table 13's 'Delivery challan for supply on approval' row from these.");
    fireEvent.click(screen.getByRole("button", { name: "Dates" }));
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-10-01" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-10-15" } });
    await waitFor(() => expect(documentGets().at(-1)).toBe("delivery-challans/summary/?business=1&date_from=2026-10-01&date_to=2026-10-15"));
  });

  it("on a phone, shows pills, cards and a floating New challan", async () => {
    phone.on = true;
    renderList("/billing/invoice/list?tab=challans");
    const card = (await screen.findByText("57 · paper")).closest("a") as HTMLElement;
    expect(card).toHaveAttribute("href", "/billing/challan/57");
    expect(card).toHaveTextContent("2 of 5 pieces with buyer");
    expect(within(card).getByText("With the buyer 11 days")).toHaveAttribute("data-flag", "week");
    expect(screen.getByRole("link", { name: /New challan/ })).toHaveClass("fixed");
    expect(tab(/^Challans/)).toHaveClass("rounded-full");
  });
});

describe("the Credit notes tab", () => {
  it("lists each note's number, date, party, bill, taxable, tax and total, with no New button", async () => {
    renderList("/billing/invoice/list?tab=credit-notes");
    const row = (await screen.findByText("CN/2026-27/3")).closest("tr") as HTMLElement;
    expect(within(row).getByRole("link", { name: "CN/2026-27/3" })).toHaveAttribute("href", "/billing/credit-note/3");
    expect(within(row).getByRole("link", { name: "208" })).toHaveAttribute("href", "/billing/invoice/208");
    expect(row).toHaveTextContent("20 Nov 2026");
    expect(row).toHaveTextContent("Sona Ornaments");
    expect(row).toHaveTextContent("₹1,36,160.00");
    expect(row).toHaveTextContent("₹4,084.80");
    expect(row).toHaveTextContent("₹1,40,245.00");
    expect(screen.queryByRole("link", { name: /New (Invoice|challan)/ })).toBeNull();
  });
});

describe("the Drafts tab (board 5)", () => {
  it("shows each draft's party, total, firm, number and date, items, and who saved it when", async () => {
    renderList("/billing/invoice/list?tab=drafts");
    expect(await screen.findByText("Saved bills not yet made, shared by everyone in the shop. Not in any total or return.")).toBeInTheDocument();
    const first = screen.getByText("Anita Sharma").closest(".elevated-card") as HTMLElement;
    expect(first).toHaveTextContent("₹77,135");
    expect(first).toHaveTextContent("KIRAN JEWELLERS · bill 214 · 16 Nov · 1 item");
    expect(first).toHaveTextContent("Kiran, 3:40 pm, 18 Nov");
    expect(within(first).getByRole("link", { name: /Open/ })).toHaveAttribute("href", "/billing/invoice/add?draft=5");
    const second = screen.getByText("No party yet").closest(".elevated-card") as HTMLElement;
    expect(second).toHaveTextContent("KIRAN JEWELLERS · number to come · 19 Nov · 3 items");
    expect(second).toHaveTextContent("Raju, 11:05 am, 19 Nov");
    expect(screen.queryByRole("link", { name: /New (Invoice|challan)/ })).toBeNull();
  });

  it("says when each was saved in India's time, as the form's banner does, on a device set to another zone", async () => {
    const zone = process.env.TZ;
    process.env.TZ = "Europe/London";
    try {
      renderList("/billing/invoice/list?tab=drafts");
      const first = (await screen.findByText("Anita Sharma")).closest(".elevated-card") as HTMLElement;
      expect(first).toHaveTextContent("Kiran, 3:40 pm, 18 Nov");
    } finally {
      process.env.TZ = zone;
    }
  });

  it("deletes a draft after a confirm, an editor too", async () => {
    perm.canDelete = false;
    renderList("/billing/invoice/list?tab=drafts");
    fireEvent.click(await screen.findByRole("button", { name: "Delete draft: Anita Sharma" }));
    expect(deletes).toEqual([]);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByText("Anita Sharma")).toBeNull());
    expect(deletes).toEqual(["bill-drafts/5/"]);
    expect(screen.getByText("No party yet")).toBeInTheDocument();
  });
});
