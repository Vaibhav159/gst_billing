/**
 * A draft whose bill is made, opened (the re-walk's RW-4, row 41): Save draft's answer was lost, Create made bill 96,
 * and the draft stayed in Drafts. Opened later, its Create opened bill 96 with "The change made since isn't on it", and
 * a sale typed into it was booked nowhere. An opened draft's key is now looked up before the form is filled: a bill on
 * file under it is said so, with Open bill N; the page removes the draft, and the form is a plain new bill under a key
 * of its own. None on file, or not checked, it opens as before. The server here books a key once, as the contract has
 * it, and answers a look-up by key exactly.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import InvoiceForm from "./InvoiceForm";

type Draft = Record<string, unknown> & { id: number; version: number; intent_key: string | null; label: string };
type Line = { quantity: string; rate: string; gst_tax_rate: string; product_name?: string; hsn_code?: string; unit?: string };
type Row = { id: number; invoice_number: string; invoice_date: string; party_name: string; customer_name: string; total_amount: string; customer: number;
  business?: number; type_of_invoice?: string; payment_mode?: string; place_of_supply?: string; is_igst_applicable?: boolean; line_items?: Line[] };
type Sent = { intentKey?: string; draftId?: number; invoiceNumber: string; invoice_date: string; total: number; customerId: string };

const { get, patch, remove, create, toast, server } = vi.hoisted(() => {
  const server = {
    drafts: {} as Record<string, Draft>,
    bills: [] as Row[],
    billsByKey: {} as Record<string, Row>,
    lookups: [] as string[],
    lookupFails: false,
    // The bill's own page can't be read (CHECK-2's review, FC-11: not known to hold the draft's typing or not).
    pageFails: false,
    // How a draft's delete is answered: removed; already gone (404); or the server's failure.
    removal: "now" as "now" | "404" | "500",
  };
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
  return {
    server,
    toast: vi.fn(),
    get: vi.fn((url: string, _config?: { timeout?: number }) => {
      const [path, query = ""] = url.split("?");
      const q = new URLSearchParams(query);
      if (path === "invoices/" && q.has("intent_key")) {
        server.lookups.push(q.get("intent_key")!);
        if (server.lookupFails) return Promise.reject(Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" }));
        // The list's row: no lines (the bill's own page has them).
        const row = server.billsByKey[q.get("intent_key")!];
        const listed = row ? (({ line_items: _lines, ...rest }) => rest)(row) : undefined;
        return Promise.resolve({ data: { count: row ? 1 : 0, results: listed ? [listed] : [] } });
      }
      // The bill's own page, whole, read before the draft is said to be that bill (CHECK-2's review, FC-11).
      const own = /^invoices\/(\d+)\/$/.exec(path);
      if (own) {
        const row = server.bills.find((b) => String(b.id) === own[1]);
        if (server.pageFails || !row) return Promise.reject(Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" }));
        return Promise.resolve({ data: clone(row) });
      }
      if (path === "invoices/next_invoice_number/") return Promise.resolve({ data: { next_invoice_number: "KGH/2026-27/101" } });
      if (path === "invoices/check_duplicate/") return Promise.resolve({ data: { exists: false } });
      if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
      const one = path.match(/^bill-drafts\/(\d+)\/$/);
      if (one && !server.drafts[one[1]]) return Promise.reject({ response: { status: 404, data: { detail: "No BillDraft matches the given query." } } });
      if (one) return Promise.resolve({ data: clone(server.drafts[one[1]]) });
      return Promise.resolve({ data: [] });
    }),
    // A save over a draft: the version it was opened at, or the 409.
    patch: vi.fn((url: string, body: Record<string, unknown>) => {
      const draft = server.drafts[url.match(/^bill-drafts\/(\d+)\/$/)![1]];
      if (!draft) return Promise.reject({ response: { status: 404, data: {} } });
      if (String(body.version) !== String(draft.version)) {
        // As the server says it since the root fix (S5): who, and the draft as it is now.
        return Promise.reject({ response: { status: 409, data: { error: "draft_changed", detail: "Raju saved this draft at 3:52 pm, 18 Nov, after it was opened here.", version: draft.version,
          draft: { id: draft.id, version: draft.version, label: draft.label, customer: draft.customer, invoice_date: draft.invoice_date, total: draft.total,
            updated_by_name: "Raju", updated_at: "2026-11-18T10:22:00Z" } } } });
      }
      Object.assign(draft, clone(body), { version: draft.version + 1 });
      return Promise.resolve({ data: clone(draft) });
    }),
    remove: vi.fn((url: string) => {
      const id = url.match(/^bill-drafts\/(\d+)\/$/)![1];
      if (server.removal === "500") return Promise.reject({ response: { status: 500, data: "Server Error" } });
      if (server.removal === "404" || !server.drafts[id]) return Promise.reject({ response: { status: 404, data: { detail: "No BillDraft matches the given query." } } });
      delete server.drafts[id];
      return Promise.resolve({ status: 204 });
    }),
    // invoices/: a key on file is answered with its bill; else the bill, and the draft it is made from goes with it.
    create: vi.fn(async (sent: Sent): Promise<unknown> => {
      const had = sent.intentKey ? server.billsByKey[sent.intentKey] : undefined;
      if (had) {
        const day = had.invoice_date.split("-").reverse().join("-");
        return { ...had, already_booked: true, detail: `Already saved: this is bill ${had.invoice_number} of ${day} for ${had.party_name}. Nothing was saved twice.` };
      }
      if (sent.draftId) delete server.drafts[sent.draftId];
      const row = { id: 501 + server.bills.length, invoice_number: sent.invoiceNumber, invoice_date: sent.invoice_date, party_name: "LOCAL BUYER",
        customer_name: "LOCAL BUYER", total_amount: sent.total.toFixed(2), customer: Number(sent.customerId) };
      server.bills.push(row);
      if (sent.intentKey) server.billsByKey[sent.intentKey] = row;
      return row;
    }),
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }, { id: "6", name: "Priya Sharma", gst_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn(), patch, put: vi.fn(), delete: remove } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true }) }));

// Draft 7, saved under the bill's key; Save draft's answer was lost, and Create made bill 96 under the same key.
const KEY = "0b6f3c1e-7777-4777-8777-777777777777";
const draft = (id: number, extra: Partial<Draft> = {}): Draft => ({
  id, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, label: "LOCAL BUYER", invoice_number: "", invoice_date: "2026-11-08",
  total: "61800.00", version: 2, intent_key: KEY, created_by_name: "Kiran", updated_by_name: "Kiran",
  created_at: "2026-11-08T10:10:00Z", updated_at: "2026-11-08T10:10:00Z",
  data: {
    form: { businessId: "1", customerId: "5", invoiceNumber: "", date: "2026-11-08", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
    items: [{ _key: "k1", productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
    numberTyped: false,
  },
  ...extra,
});
// Whole, as the server keeps it: draft 7's sale (CHECK-2's DR2-2; the review's FC-11 reads it before removing the draft).
const BILL_96: Row = { id: 96, invoice_number: "96", invoice_date: "2026-11-08", party_name: "REWALK-Buyer One", customer_name: "REWALK-Buyer One",
  total_amount: "61800.00", customer: 5, business: 1, type_of_invoice: "outward", payment_mode: "", place_of_supply: "08", is_igst_applicable: false,
  line_items: [{ product_name: "Gold Ornaments 22K", hsn_code: "711319", unit: "gms", quantity: "10.000", rate: "6000.000", gst_tax_rate: "0.0300" }] };

afterEach(() => {
  // The forms go first: a form going writes its copy (CHECK-2's fixes, DESIGN.md §3.2), which mustn't reach the next test.
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  Object.assign(server, { drafts: {}, bills: [], billsByKey: {}, lookups: [], lookupFails: false, pageFails: false, removal: "now" });
  get.mockClear(); patch.mockClear(); remove.mockClear(); create.mockClear(); toast.mockClear();
});

const ADD = "/billing/invoice/add";
const LIST = "/billing/invoice/list";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// In D4's words (the root fix's P2): the bill named with its party, date and total.
const BILLED = "This draft was already made into bill 96: REWALK-Buyer One, 08-11-2026, ₹61,800.00. It's gone from Drafts.";
const BILLED_LEFT = "This draft was already made into bill 96: REWALK-Buyer One, 08-11-2026, ₹61,800.00. Delete it from Drafts.";
// The Drafts tab hands the draft's key in the history entry's state, as its link does.
const open = (state: unknown = { intentKey: KEY }) => renderRoutes([{ path: ADD, element: <InvoiceForm mode="create" /> }],
  [{ pathname: ADD, search: "?draft=7", state } as never]);
const numberBox = () => screen.getByLabelText("Invoice Number") as HTMLInputElement;
const pick = (picker: string, text: string) => { fireEvent.click(screen.getByRole("button", { name: picker })); fireEvent.click(screen.getByText(text)); };
const opened = () => waitFor(() => expect(screen.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,"));
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));

/** The draft's bill on file under its key. */
function billedUnderKey() {
  server.drafts["7"] = draft(7);
  server.bills.push(BILL_96);
  server.billsByKey[KEY] = BILL_96;
}

describe("a draft whose key a bill is on file under, opened (the re-walk's RW-4, row 41)", () => {
  it("says it is that bill, with Open bill 96; the form isn't filled from it, and the page removes it", async () => {
    billedUnderKey();
    const page = open();
    const words = await screen.findByText(BILLED);
    const notice = words.closest("[role=status]") as HTMLElement;
    expect(within(notice).getByRole("link", { name: "Open bill 96" })).toHaveAttribute("href", "/billing/invoice/96");
    expect(server.lookups).toEqual([KEY]);
    // Not the draft: no party, no lines, not "Draft saved by".
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/101"));
    expect(screen.getByRole("button", { name: "Customer: Search Customer" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Product, line 1: Search Product" })).toBeInTheDocument();
    expect(screen.queryByText(/Draft saved by/)).toBeNull();
    expect(remove).toHaveBeenCalledWith("bill-drafts/7/");
    expect(server.drafts).toEqual({});
    // The address no longer opens it.
    expect(page.router.state.location.search).toBe("");
    expect(page.router.state.location.state).toBeNull();
  }, 30000);

  it("a sale typed there is a bill of its own: a key that isn't the draft's, and no draft_id", async () => {
    billedUnderKey();
    open();
    await screen.findByText(BILLED);
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/101"));
    pick("Customer: Search Customer", "Priya Sharma");
    pick("Product, line 1: Search Product", "Gold Ornaments 22K");
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "1.5" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6650" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
    expect(await screen.findByText(`Landed on ${LIST}`)).toBeInTheDocument();
    const sent = create.mock.calls[0][0] as Sent;
    expect(sent.intentKey).toMatch(UUID);
    expect(sent.intentKey).not.toBe(KEY);
    expect(sent.draftId).toBeUndefined();
    expect(server.bills).toHaveLength(2);
  }, 30000);

  it("a reload of the address after the notice doesn't open the draft again", async () => {
    billedUnderKey();
    // The draft left on the server: its delete failed, so only the address keeps it from opening again.
    server.removal = "500";
    const page = open();
    await screen.findByText(BILLED_LEFT);
    const at = page.router.state.location;
    page.unmount();
    get.mockClear();
    renderRoutes([{ path: ADD, element: <InvoiceForm mode="create" /> }], [{ pathname: at.pathname, search: at.search, state: at.state } as never]);
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/101"));
    await settle();
    expect(get.mock.calls.map((c) => c[0])).not.toContain("bill-drafts/7/");
    expect(screen.queryByText(/Draft saved by/)).toBeNull();
    expect(screen.queryByText(/This draft was already made into/)).toBeNull();
  }, 30000);

  it("gone from Drafts already (a 404 for its delete): said as gone", async () => {
    billedUnderKey();
    server.removal = "404";
    open();
    expect(await screen.findByText(BILLED)).toBeInTheDocument();
    await settle();
    expect(screen.getByText(BILLED)).toBeInTheDocument();
  }, 30000);

  it("its delete refused otherwise: the notice says to delete it from Drafts", async () => {
    billedUnderKey();
    server.removal = "500";
    open();
    expect(await screen.findByText(BILLED_LEFT)).toBeInTheDocument();
    expect(screen.queryByText(BILLED)).toBeNull();
    expect(server.drafts["7"]).toBeDefined();
  }, 30000);

  it("reloaded after someone changed it, and billed meanwhile: the same notice, the typing gone with the draft", async () => {
    server.drafts["7"] = draft(7);
    open();
    await opened();
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/101"));
    // Raju saves it and bills it meanwhile.
    Object.assign(server.drafts["7"], { version: 3, updated_by_name: "Raju" });
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText(/Raju saved this draft/)).toBeInTheDocument();
    server.bills.push(BILL_96);
    server.billsByKey[KEY] = BILL_96;
    fireEvent.click(screen.getByRole("button", { name: "Reload it" }));
    expect(await screen.findByText(BILLED)).toBeInTheDocument();
    expect(screen.queryByText(/Raju saved this draft/)).toBeNull();
    expect(screen.queryByText(/Draft saved by/)).toBeNull();
    expect(screen.getByRole("button", { name: "Customer: Search Customer" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("");
    expect(remove).toHaveBeenCalledWith("bill-drafts/7/");
  }, 30000);
});

describe("a draft with no bill under its key, opened (RW-4)", () => {
  it("is looked up, and opens as today, under its key", async () => {
    server.drafts["7"] = draft(7);
    open();
    await opened();
    expect(server.lookups).toEqual([KEY]);
    expect(screen.getByRole("button", { name: "Customer: LOCAL BUYER" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("6000");
    expect(remove).not.toHaveBeenCalled();
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/101"));
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
    expect(await screen.findByText(`Landed on ${LIST}`)).toBeInTheDocument();
    expect(create.mock.calls[0][0]).toEqual(expect.objectContaining({ intentKey: KEY, draftId: 7 }));
  }, 30000);

  it("opens as today when the look-up fails", async () => {
    server.drafts["7"] = draft(7);
    server.lookupFails = true;
    open();
    await opened();
    expect(server.lookups).toEqual([KEY]);
    expect(screen.getByRole("button", { name: "Customer: LOCAL BUYER" })).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
    expect(screen.queryByText(/This draft was already made into/)).toBeNull();
  }, 30000);

  it("saved before drafts had keys, isn't looked up, and opens as today", async () => {
    server.drafts["7"] = draft(7, { intent_key: null });
    open(null);
    await opened();
    expect(server.lookups).toEqual([]);
    expect(screen.getByRole("button", { name: "Customer: LOCAL BUYER" })).toBeInTheDocument();
  }, 30000);
});

// CHECK-2's scoped review, FC-11: a bill under a draft's key is that draft's bill only when it holds the draft's typing.
// An Audit-log undo of a bill's delete can leave a draft saved since beside it: removing it lost that typing.
describe("CHECK-2's review, FC-11: a draft opened whose key has a bill that doesn't hold it", () => {
  const notice = (words: RegExp) => screen.findByText((_, el) => el?.getAttribute("role") === "alert" && words.test(el.textContent ?? ""));
  it("opens as the draft's form with D4's notice, both named, Create and Save draft off; the draft stays in Drafts", async () => {
    server.drafts["7"] = draft(7);
    const corrected: Row = { ...BILL_96, total_amount: "62830.00", line_items: [{ product_name: "Gold Ornaments 22K", hsn_code: "711319", unit: "gms", quantity: "10.000", rate: "6100.000", gst_tax_rate: "0.0300" }] };
    server.bills.push(corrected);
    server.billsByKey[KEY] = corrected;
    open();
    const said = await notice(/^This draft was already made into bill 96: REWALK-Buyer One, 08-11-2026, ₹62,830\.00\. This form holds LOCAL BUYER, 08-11-2026, ₹61,800\.00\. Nothing here was saved\./);
    expect(said).toHaveTextContent("If it is the same sale, open bill 96 and make the change there.");
    expect(within(said).getByRole("button", { name: /Save this as a new bill/ })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("6000");
    expect(screen.getAllByRole("button", { name: /Create Invoice/ })[0]).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
    await settle();
    expect(remove).not.toHaveBeenCalled();
    expect(server.drafts["7"]).toBeDefined();
    expect(screen.queryByText(/It's gone from Drafts/)).toBeNull();
  }, 30000);

  it("its bill's page unread: the draft opens with §1's unread notice and Check again, nothing removed", async () => {
    billedUnderKey();
    server.pageFails = true;
    open();
    const said = await notice(/^Bill 96 is on file under this draft's save key: REWALK-Buyer One, 08-11-2026, ₹61,800\.00\. It couldn't be read just now to compare it with this form/);
    expect(within(said).getByRole("button", { name: "Check again" })).toBeInTheDocument();
    expect(within(said).queryByRole("button", { name: "Save as a new bill" })).toBeNull();
    await settle();
    expect(remove).not.toHaveBeenCalled();
    expect(server.drafts["7"]).toBeDefined();
  }, 30000);
});
