/**
 * Two sales under one key, through the draft doors (the scoped review's FV-1 and FV-2, 22 Nov 2026). PR 3's RW-1 keeps
 * a restored copy's key, so tab 2 restoring tab 1's unsent typing holds tab 1's key while it types another sale. The
 * bill's Create told the two apart (`keyTaken`); the draft doors didn't: the opening check called another sale's draft
 * "already bill N" and removed it, `keyTaken` dropped a draft still on file, and Save draft's two answers acted on the
 * other sale's bill or draft (`already_billed` left for it, `already_booked` saved over it).
 *
 * The server here follows the lane lead's rule ("the draft is that bill's sale", `is_draft_of`): a bill booked under a
 * key, a create answered `already_booked` under it, and a draft create answered `already_billed` under it remove only
 * the drafts under it whose party, date and total (and number, when typed) are the bill's. The 409's bill names its
 * customer and total too.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import { todayLocal } from "@/utils/localDate";
import InvoiceForm from "./InvoiceForm";

type Draft = Record<string, unknown> & { id: number; version: number; intent_key: string | null; label: string; customer: number | null;
  invoice_date: string | null; total: string; invoice_number: string; data?: Record<string, unknown> };
type Row = { id: number; invoice_number: string; invoice_date: string; party_name: string; customer_name: string; total_amount: string; customer: number };
type Sent = { intentKey?: string; draftId?: number; invoiceNumber: string; invoice_date: string; total: number; customerId: string };
type How = "now" | "502";

const { get, post, patch, del, create, toast, server } = vi.hoisted(() => {
  const server = {
    drafts: {} as Record<string, Draft>, nextDraft: 8, bills: [] as Row[], billsByKey: {} as Record<string, Row>,
    // How the next draft create's answer comes: at once, or a 502 after the server saved it.
    draftAnswers: [] as How[],
    // A draft's own GET after the form opened it: answered, or no answer (offline).
    draftGetFails: false,
  };
  const NAMES: Record<string, string> = { "5": "LOCAL BUYER", "13": "ROHIT VERMA" };
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
  const paise = (n: unknown) => Math.round(Number(n) * 100);
  // is_draft_of: the draft is that bill's sale.
  const isDraftOf = (d: Draft, b: Row) => {
    const typed = d.data?.numberTyped === true;
    return d.customer === b.customer && d.invoice_date === b.invoice_date && paise(d.total) === paise(b.total_amount)
      && (!typed || String(d.invoice_number ?? "").trim() === b.invoice_number);
  };
  // drop_drafts_under(bill): that sale's drafts under its key, no other.
  const dropUnder = (key: string | undefined, bill: Row) => {
    if (!key) return;
    for (const [id, d] of Object.entries(server.drafts)) if (d.intent_key === key && isDraftOf(d, bill)) delete server.drafts[id];
  };
  const day = (iso: string) => iso.split("-").reverse().join("-");
  return {
    server,
    toast: vi.fn(),
    get: vi.fn((url: string) => {
      const [path, query = ""] = url.split("?");
      const q = new URLSearchParams(query);
      if (path === "invoices/next_invoice_number/") return Promise.resolve({ data: { next_invoice_number: `KGH/2026-27/${22 + server.bills.length}` } });
      if (path === "invoices/check_duplicate/") return Promise.resolve({ data: { exists: false } });
      if (path === "invoices/" && q.has("intent_key")) {
        const row = server.billsByKey[q.get("intent_key")!];
        return Promise.resolve({ data: { count: row ? 1 : 0, results: row ? [row] : [] } });
      }
      if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
      const one = path.match(/^bill-drafts\/(\d+)\/$/);
      if (one && server.draftGetFails) return Promise.reject(Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" }));
      if (one && !server.drafts[one[1]]) return Promise.reject({ response: { status: 404, data: { detail: "No BillDraft matches the given query." } } });
      if (one) return Promise.resolve({ data: clone(server.drafts[one[1]]) });
      return Promise.resolve({ data: [] });
    }),
    // POST bill-drafts/: a bill under the key is the 409 already_billed (its sale's drafts removed); a draft under it is
    // that draft (already_booked); else a new draft under the page's key.
    post: vi.fn(async (_url: string, body: Record<string, unknown>) => {
      const how = server.draftAnswers.shift() ?? "now";
      const key = typeof body.intent_key === "string" && body.intent_key ? body.intent_key : null;
      const bill = key ? server.billsByKey[key] : undefined;
      if (bill) {
        dropUnder(key!, bill);
        throw { response: { status: 409, data: {
          error: "already_billed", detail: `Already saved: this is bill ${bill.invoice_number} of ${day(bill.invoice_date)} for ${bill.party_name}. The draft wasn't kept.`,
          bill: { id: bill.id, invoice_number: bill.invoice_number, invoice_date: bill.invoice_date, party: bill.party_name, customer: bill.customer, total_amount: bill.total_amount },
        } } };
      }
      const had = key ? Object.values(server.drafts).find((d) => d.intent_key === key) : undefined;
      let reply: unknown;
      if (had) reply = { ...clone(had), already_booked: true, detail: `Already saved: this is the draft for ${had.label}. Nothing was saved twice.` };
      else {
        const draft = { ...clone(body), id: server.nextDraft++, version: 1, intent_key: key ?? "made-by-the-server-0001", label: String(body.label),
          created_by_name: "Kiran", updated_by_name: "Kiran", created_at: "2026-11-22T10:00:00Z", updated_at: "2026-11-22T10:00:00Z" } as unknown as Draft;
        server.drafts[draft.id] = draft;
        reply = clone(draft);
      }
      if (how === "502") throw { response: { status: 502, data: "<html><title>502 Bad Gateway</title></html>" } };
      return { data: reply };
    }),
    patch: vi.fn(async (url: string, body: Record<string, unknown>) => {
      const draft = server.drafts[url.match(/^bill-drafts\/(\d+)\/$/)![1]];
      if (!draft) throw { response: { status: 404, data: { detail: "No BillDraft matches the given query." } } };
      if (String(body.version) !== String(draft.version)) {
        throw { response: { status: 409, data: { error: "draft_changed", detail: "Raju changed this draft at 3:52 pm, 18 Nov. Reload it, or save yours as a new draft." } } };
      }
      Object.assign(draft, clone(body), { version: draft.version + 1 });
      return { data: clone(draft) };
    }),
    del: vi.fn(async (url: string) => {
      const id = url.match(/^bill-drafts\/(\d+)\/$/)?.[1];
      if (!id || !server.drafts[id]) throw { response: { status: 404, data: {} } };
      delete server.drafts[id];
      return { data: null };
    }),
    // POST invoices/: a key on file is answered with its bill (its sale's drafts removed); else the bill, its draft and
    // its sale's drafts under its key going with it.
    create: vi.fn(async (sent: Sent): Promise<unknown> => {
      const had = sent.intentKey ? server.billsByKey[sent.intentKey] : undefined;
      if (had) {
        dropUnder(sent.intentKey, had);
        return { ...had, already_booked: true, detail: `Already saved: this is bill ${had.invoice_number} of ${day(had.invoice_date)} for ${had.party_name}. Nothing was saved twice.` };
      }
      if (sent.draftId && !server.drafts[sent.draftId]) {
        throw { response: { status: 409, data: { error: "draft_gone", detail: "This draft is gone: someone made it into a bill or deleted it. Check the bills first." } } };
      }
      if (sent.draftId) delete server.drafts[sent.draftId];
      const name = NAMES[sent.customerId] ?? "?";
      const row = { id: 401 + server.bills.length, invoice_number: sent.invoiceNumber, invoice_date: sent.invoice_date, party_name: name,
        customer_name: name, total_amount: sent.total.toFixed(2), customer: Number(sent.customerId) };
      server.bills.push(row);
      if (sent.intentKey) server.billsByKey[sent.intentKey] = row;
      dropUnder(sent.intentKey, row);
      return row;
    }),
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [
    { id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" },
    { id: "13", name: "ROHIT VERMA", gst_number: "", state_name: "RAJASTHAN" },
  ] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post, patch, put: vi.fn(), delete: del } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true }) }));

afterEach(() => {
  localStorage.clear();
  Object.assign(server, { drafts: {}, nextDraft: 8, bills: [], billsByKey: {}, draftAnswers: [], draftGetFails: false });
  get.mockClear(); post.mockClear(); patch.mockClear(); del.mockClear(); create.mockClear(); toast.mockClear();
});

const ADD = "/billing/invoice/add";
const LIST = "/billing/invoice/list";
const DRAFTS = `${LIST}?tab=drafts`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KEY = "0b6f3c1e-5555-4555-8555-555555555555";
const open = (entries: string[] = [ADD]) => renderRoutes([{ path: ADD, element: <InvoiceForm mode="create" /> }], entries);
type In = ReturnType<typeof within>;
const copy = () => JSON.parse(localStorage.getItem("gst_invoice_draft") ?? "null");
const sent = (call: number) => create.mock.calls[call][0] as Sent;
const postKeys = () => post.mock.calls.map((c) => (c[1] as { intent_key?: string }).intent_key);
const drafts = () => Object.values(server.drafts).map((d) => [d.label, d.total, d.intent_key]);
const today = () => todayLocal().split("-").reverse().join("-");

/** Tab 1: a sale typed on Add bill (LOCAL BUYER, 10 g at 6,000: ₹61,800), never sent; its copy written. */
async function tab1Typing() {
  const t1 = within(open().container);
  await waitFor(() => expect(t1.getByDisplayValue("KGH/2026-27/22")).toBeInTheDocument());
  fireEvent.click(t1.getByRole("button", { name: "Customer: Search Customer" }));
  fireEvent.click(t1.getByText("LOCAL BUYER"));
  fireEvent.click(t1.getByRole("button", { name: "Product, line 1: Search Product" }));
  fireEvent.click(t1.getByText("Gold Ornaments 22K"));
  fireEvent.change(t1.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
  fireEvent.change(t1.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
  fireEvent(window, new Event("pagehide"));
  return t1;
}
/** Tab 2, the same browser: Add bill offers tab 1's typing; Restore (its key kept); made another sale (ROHIT VERMA, 2 g: ₹12,360) unless `same`. */
async function tab2Restores(same = false) {
  const t2 = within(open().container);
  expect(await t2.findByText("You have an unsaved draft. Would you like to restore it?")).toBeInTheDocument();
  fireEvent.click(t2.getByRole("button", { name: /Restore/ }));
  await waitFor(() => expect(t2.getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("6000"));
  if (same) return t2;
  fireEvent.click(t2.getByRole("button", { name: "Customer: LOCAL BUYER" }));
  fireEvent.click(t2.getByText("ROHIT VERMA"));
  fireEvent.change(t2.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "2" } });
  return t2;
}
async function createIn(t: In | typeof screen = screen) {
  const calls = create.mock.calls.length;
  fireEvent.click(t.getAllByRole("button", { name: /Create Invoice/ })[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(calls + 1));
}
async function saveDraftIn(t: In | typeof screen, button = "Save draft") {
  const calls = post.mock.calls.length + patch.mock.calls.length;
  fireEvent.click(t.getByRole("button", { name: button }));
  await waitFor(() => expect(post.mock.calls.length + patch.mock.calls.length).toBeGreaterThan(calls));
  await waitFor(() => expect(t.queryByRole("button", { name: /Saving/ })).toBeNull());
}

// Kiran's draft of sale A: LOCAL BUYER, 10 g at ₹6,000 (₹61,800), the number only suggested.
const SALE_A = {
  form: { businessId: "1", customerId: "5", invoiceNumber: "", date: "2026-11-16", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
  items: [{ _key: "k1", productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
  numberTyped: false,
};
const draftOf = (id: number, extra: Partial<Draft> = {}): Draft => ({
  id, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, label: "LOCAL BUYER", invoice_number: "", invoice_date: "2026-11-16",
  total: "61800.00", version: 2, intent_key: KEY, created_by_name: "Kiran", updated_by_name: "Kiran",
  created_at: "2026-11-18T10:10:00Z", updated_at: "2026-11-18T10:10:00Z", data: SALE_A, ...extra,
});
// Sale B's draft: ROHIT VERMA, 2 g (₹12,360).
const saleB = (id: number): Draft => draftOf(id, { customer: 13, label: "ROHIT VERMA", total: "12360.00",
  data: { ...SALE_A, form: { ...SALE_A.form, customerId: "13" }, items: [{ ...SALE_A.items[0], qty: "2" }] } });
const BILL_A: Row = { id: 401, invoice_number: "KGH/2026-27/22", invoice_date: "2026-11-16", party_name: "LOCAL BUYER", customer_name: "LOCAL BUYER",
  total_amount: "61800.00", customer: 5 };
const BILL_B: Row = { id: 390, invoice_number: "KGH/2026-27/80", invoice_date: "2026-11-16", party_name: "ROHIT VERMA", customer_name: "ROHIT VERMA",
  total_amount: "12360.00", customer: 13 };
const onFile = (bill: Row, key = KEY) => { server.bills.push(bill); server.billsByKey[key] = bill; };
const BILLED_A = "This draft is already bill KGH/2026-27/22 of 16-11-2026 for LOCAL BUYER: it was made into that bill, so it's gone from Drafts.";

describe("FV-1, the opening check: a draft under a billed key is that bill only when it is its sale", () => {
  it("(v) sale B's draft under sale A's bill opens as a draft: not called that bill, not removed", async () => {
    onFile(BILL_A);
    server.drafts["9"] = saleB(9);
    open([`${ADD}?draft=9`]);
    await waitFor(() => expect(screen.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,"));
    expect(screen.getByRole("button", { name: "Customer: ROHIT VERMA" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Quantity, line 1" })).toHaveValue("2");
    expect(screen.queryByText(/This draft is already/)).toBeNull();
    expect(del).not.toHaveBeenCalled();
    expect(Object.keys(server.drafts)).toEqual(["9"]);
  }, 30000);

  it("a draft with a typed number that isn't the bill's is another sale too, whatever else it shares", async () => {
    onFile(BILL_A);
    server.drafts["9"] = draftOf(9, { invoice_number: "KGH/2026-27/31", data: { ...SALE_A, numberTyped: true,
      form: { ...SALE_A.form, invoiceNumber: "KGH/2026-27/31" } } });
    open([`${ADD}?draft=9`]);
    await waitFor(() => expect(screen.getByText(/Draft saved by/)).toBeInTheDocument());
    expect(screen.getByDisplayValue("KGH/2026-27/31")).toBeInTheDocument();
    expect(screen.queryByText(/This draft is already/)).toBeNull();
    expect(del).not.toHaveBeenCalled();
  }, 30000);

  it("(control) the same sale's draft under its bill's key is still that bill, and the page removes it", async () => {
    onFile(BILL_A);
    server.drafts["9"] = draftOf(9);
    open([`${ADD}?draft=9`]);
    expect(await screen.findByText(BILLED_A)).toBeInTheDocument();
    await waitFor(() => expect(del).toHaveBeenCalledWith("bill-drafts/9/"));
    expect(server.drafts).toEqual({});
    expect(screen.queryByText(/Draft saved by/)).toBeNull();
  }, 30000);
});

/** Draft 4 (sale A) opened, its number suggested; then sale B's bill is booked under its key elsewhere, and the draft stays. */
async function openedThenKeyTaken() {
  server.drafts["4"] = draftOf(4);
  open([`${ADD}?draft=4`]);
  await waitFor(() => expect(screen.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,"));
  await waitFor(() => expect(screen.getByDisplayValue("KGH/2026-27/22")).toBeInTheDocument());
  onFile(BILL_B);
}
const NOT_SAVED_B = /^Not saved yet: bill KGH\/2026-27\/80 of 16-11-2026 for ROHIT VERMA, ₹12,360\.00, was saved earlier/;

describe("FV-1, keyTaken on a form opened from a draft: the draft goes only when it is gone from the server", () => {
  it("still on file: the next Confirm & Save sends the draft and a key of its own, and the draft goes with that bill", async () => {
    await openedThenKeyTaken();
    await createIn();
    expect(sent(0)).toEqual(expect.objectContaining({ intentKey: KEY, draftId: 4 }));
    expect(await screen.findByText(NOT_SAVED_B)).toBeInTheDocument();
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(screen.getByText(/Draft saved by/)).toBeInTheDocument();
    // Asked once more, after the bill under its key turned out another sale's.
    expect(get.mock.calls.filter(([url]) => url === "bill-drafts/4/")).toHaveLength(2);
    fireEvent(window, new Event("pagehide"));
    expect(copy()).toEqual(expect.objectContaining({ serverDraft: expect.objectContaining({ id: 4 }), sentAt: null }));
    expect(copy().intentKey).not.toBe(KEY);
    fireEvent.click(screen.getByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(sent(1).draftId).toBe(4);
    expect(sent(1).intentKey).toMatch(UUID);
    expect(sent(1).intentKey).not.toBe(KEY);
    expect(await screen.findByText(`Landed on ${LIST}`)).toBeInTheDocument();
    // One sale, one record each: sale B's bill, sale A's bill, and no draft left.
    expect(server.bills.map((b) => [b.party_name, b.total_amount])).toEqual([["ROHIT VERMA", "12360.00"], ["LOCAL BUYER", "61800.00"]]);
    expect(server.drafts).toEqual({});
  }, 30000);

  it("its look-up unanswered: the draft stays with the form, and the next Confirm & Save sends it", async () => {
    await openedThenKeyTaken();
    server.draftGetFails = true;
    await createIn();
    expect(await screen.findByText(NOT_SAVED_B)).toBeInTheDocument();
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(screen.getByText(/Draft saved by/)).toBeInTheDocument();
    expect(get.mock.calls.filter(([url]) => url === "bill-drafts/4/")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(sent(1).draftId).toBe(4);
    expect(await screen.findByText(`Landed on ${LIST}`)).toBeInTheDocument();
    expect(server.drafts).toEqual({});
  }, 30000);
});

describe("FV-2 (a), Save draft answered already_billed with another sale's bill", () => {
  it("(iv) tab 2's Create (sale B), then tab 1's Save draft (sale A): tab 1 stays, told, under a key of its own; its next Save draft is a draft of its own", async () => {
    const t1 = await tab1Typing();
    const key = copy().intentKey;
    const t2 = await tab2Restores();
    await createIn(t2);
    expect(await t2.findByText(`Landed on ${LIST}`)).toBeInTheDocument();
    await saveDraftIn(t1);
    const words = await t1.findByText(`Not saved yet: bill KGH/2026-27/22 of ${today()} for ROHIT VERMA, ₹12,360.00, was saved earlier under this bill's save, from another tab or its draft, and it differs from this one.`);
    const notice = words.closest("[role=alert]") as HTMLElement;
    expect(within(notice).getByText("If it is this sale, open it and make the change there. If this is another sale, Save draft keeps it as a draft of its own."))
      .toBeInTheDocument();
    const link = within(notice).getByRole("link", { name: "Open bill KGH/2026-27/22" });
    expect(link).toHaveAttribute("href", "/billing/invoice/401");
    expect(link).toHaveAttribute("target", "_blank");
    expect(t1.queryByText(/Landed on/)).toBeNull();
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Bill KGH/2026-27/22 is on file" }));
    // Its copy stays, under a key of its own, as never sent.
    expect(copy()).toEqual(expect.objectContaining({ sentAt: null, total: 61800, form: expect.objectContaining({ customerId: "5" }) }));
    expect(copy().intentKey).toMatch(UUID);
    expect(copy().intentKey).not.toBe(key);
    await saveDraftIn(t1);
    expect(await t1.findByText(`Landed on ${DRAFTS}`)).toBeInTheDocument();
    expect(postKeys()).toEqual([key, expect.stringMatching(UUID)]);
    expect(postKeys()[1]).not.toBe(key);
    // One sale, one record each: sale B's bill, and sale A's draft.
    expect(server.bills.map((b) => [b.party_name, b.total_amount])).toEqual([["ROHIT VERMA", "12360.00"]]);
    expect(drafts()).toEqual([["LOCAL BUYER", "61800.00", postKeys()[1]]]);
  }, 30000);

  // The draft opened in two tabs: A bills it at 6,100; B, at 12 g, is told the draft is gone, and Save as a new draft.
  async function twoTabs(bChanges = true) {
    server.drafts["3"] = draftOf(3);
    const tA = within(open([`${ADD}?draft=3`]).container);
    const tB = within(open([`${ADD}?draft=3`]).container);
    await waitFor(() => expect(tA.getByText(/Draft saved by/)).toBeInTheDocument());
    await waitFor(() => expect(tB.getByText(/Draft saved by/)).toBeInTheDocument());
    await waitFor(() => expect(tB.getByDisplayValue("KGH/2026-27/22")).toBeInTheDocument());
    if (bChanges) fireEvent.change(tA.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
    await createIn(tA);
    expect(await tA.findByText(`Landed on ${LIST}`)).toBeInTheDocument();
    if (bChanges) fireEvent.change(tB.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "12" } });
    await saveDraftIn(tB);
    expect(await tB.findByText(/This draft is gone/)).toBeInTheDocument();
    await saveDraftIn(tB, "Save as a new draft");
    return tB;
  }

  it("a draft opened in two tabs: B's change is kept, told, and B's next Save draft makes a draft under a new key", async () => {
    const tB = await twoTabs();
    expect(await tB.findByText(/^Not saved yet: bill KGH\/2026-27\/22 of 16-11-2026 for LOCAL BUYER, ₹62,830\.00, was saved earlier/)).toBeInTheDocument();
    expect(tB.queryByText(/Landed on/)).toBeNull();
    expect(tB.getByRole("textbox", { name: "Quantity, line 1" })).toHaveValue("12");
    await saveDraftIn(tB);
    expect(await tB.findByText(`Landed on ${DRAFTS}`)).toBeInTheDocument();
    expect(postKeys()[0]).toBe(KEY);
    expect(postKeys()[1]).toMatch(UUID);
    expect(postKeys()[1]).not.toBe(KEY);
    expect(server.bills.map((b) => b.total_amount)).toEqual(["62830.00"]);
    expect(drafts()).toEqual([["LOCAL BUYER", "74160.00", postKeys()[1]]]);
  }, 30000);

  it("(control) the same sale in tab B, unchanged: the bill on file opens, as before", async () => {
    const tB = await twoTabs(false);
    expect(await tB.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(toast).toHaveBeenLastCalledWith({ title: "Bill KGH/2026-27/22 is on file",
      description: "Already saved: this is bill KGH/2026-27/22 of 16-11-2026 for LOCAL BUYER. The draft wasn't kept." });
    expect(server.drafts).toEqual({});
  }, 30000);
});

describe("FV-2 (b), Save draft answered already_booked with another tab's draft", () => {
  it("(iii) tab 1's Save draft (sale A), then tab 2's Save draft (sale B): not saved over; told, with Open draft; tab 2's next Save draft is a draft of its own", async () => {
    const t1 = await tab1Typing();
    const key = copy().intentKey;
    const t2 = await tab2Restores();
    await saveDraftIn(t1);
    expect(await t1.findByText(`Landed on ${DRAFTS}`)).toBeInTheDocument();
    await saveDraftIn(t2);
    const words = await t2.findByText("Not saved yet: a draft for LOCAL BUYER, ₹61,800.00, saved by Kiran, was saved earlier under this bill's save, from another tab, and it differs from this one.");
    const notice = words.closest("[role=alert]") as HTMLElement;
    expect(within(notice).getByText("If it is this sale, open that draft and make the change there. If this is another sale, Save draft keeps it as a draft of its own."))
      .toBeInTheDocument();
    const link = within(notice).getByRole("link", { name: "Open draft" });
    expect(link).toHaveAttribute("href", `${ADD}?draft=8`);
    expect(link).toHaveAttribute("target", "_blank");
    expect(patch).not.toHaveBeenCalled();
    expect(t2.queryByText(/Landed on/)).toBeNull();
    expect(t2.queryByText(/Draft saved by/)).toBeNull();
    expect(copy().intentKey).not.toBe(key);
    expect(copy().form).toEqual(expect.objectContaining({ customerId: "13" }));
    await saveDraftIn(t2);
    expect(await t2.findByText(`Landed on ${DRAFTS}`)).toBeInTheDocument();
    expect(postKeys()).toEqual([key, key, expect.stringMatching(UUID)]);
    expect(postKeys()[2]).not.toBe(key);
    // One sale, one record each: two drafts.
    expect(drafts()).toEqual([["LOCAL BUYER", "61800.00", key], ["ROHIT VERMA", "12360.00", postKeys()[2]]]);
    expect(toast.mock.calls.filter(([t]) => t.title === "Draft saved: anyone in the shop can open it from Drafts")).toHaveLength(2);
  }, 30000);

  it("(control) the same sale in tab 2, unchanged: it is what the form holds, so it is saved over, one draft", async () => {
    const t1 = await tab1Typing();
    const key = copy().intentKey;
    const t2 = await tab2Restores(true);
    await saveDraftIn(t1);
    expect(await t1.findByText(`Landed on ${DRAFTS}`)).toBeInTheDocument();
    await saveDraftIn(t2);
    expect(await t2.findByText(`Landed on ${DRAFTS}`)).toBeInTheDocument();
    expect(patch).toHaveBeenCalledTimes(1);
    expect(drafts()).toEqual([["LOCAL BUYER", "61800.00", key]]);
  }, 30000);

  it("(guard) a Save draft lost, the page refreshed, Restore, a change, Save draft: saved over, as this form's own, not the notice", async () => {
    const page = open();
    await waitFor(() => expect(screen.getByDisplayValue("KGH/2026-27/22")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Customer: Search Customer" }));
    fireEvent.click(screen.getByText("LOCAL BUYER"));
    fireEvent.click(screen.getByRole("button", { name: "Product, line 1: Search Product" }));
    fireEvent.click(screen.getByText("Gold Ornaments 22K"));
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
    server.draftAnswers = ["502"];
    await saveDraftIn(screen);
    expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Draft may be saved" }));
    // The refresh: the closing page writes its copy, saying its Save draft went unanswered.
    fireEvent(window, new Event("pagehide"));
    expect(copy()).toEqual(expect.objectContaining({ draftSent: true, sentAt: null }));
    page.unmount();
    open();
    expect(await screen.findByText("You have an unsaved draft. Would you like to restore it?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("6000"));
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
    await saveDraftIn(screen);
    expect(await screen.findByText(`Landed on ${DRAFTS}`)).toBeInTheDocument();
    expect(screen.queryByText(/^Not saved yet/)).toBeNull();
    expect(patch).toHaveBeenCalledTimes(1);
    expect(Object.values(server.drafts).map((d) => [d.label, d.total, d.version])).toEqual([["LOCAL BUYER", "62830.00", 2]]);
  }, 30000);
});
