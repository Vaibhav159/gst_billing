/**
 * A saved draft on the bill form meets PR 3's second guard (the re-walk's RW-1, after the move onto 3fe0ded7). A bill
 * booked under a key takes every draft under it, and a create answered `already_booked` under it does too (RW-4), so a
 * form answered with a bill under its draft's key no longer has that draft. Three ways the form still held it, or held
 * another key's send: its next Confirm & Save was answered `draft_gone`, or another tab's sale was taken as its own.
 * The server here books a key once, removes the drafts under a key with its bill, and answers a gone draft `draft_gone`.
 */
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import InvoiceForm from "./InvoiceForm";
import { deviceCopy } from "@/test/deviceCopies";

type Draft = Record<string, unknown> & { id: number; version: number; intent_key: string | null; label: string };
type Row = { id: number; invoice_number: string; invoice_date: string; party_name: string; customer_name: string; total_amount: string; customer: number };
type Sent = { intentKey?: string; draftId?: number; invoiceNumber: string; invoice_date: string; total: number; customerId: string };

const { get, patch, create, toast, server } = vi.hoisted(() => {
  const server = {
    drafts: {} as Record<string, Draft>,
    bills: [] as Row[],
    billsByKey: {} as Record<string, Row>,
    // How the next create's answer comes: at once; lost before it reaches the server (nothing booked); or held until
    // the test gives it with `held()`.
    answer: "now" as "now" | "lost before" | "held",
    held: null as null | (() => void),
  };
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
  // drop_drafts_under: the drafts under a bill's key go with it.
  const dropUnder = (key?: string) => {
    if (!key) return;
    for (const [id, d] of Object.entries(server.drafts)) if (d.intent_key === key) delete server.drafts[id];
  };
  const book = (sent: Sent) => {
    const had = sent.intentKey ? server.billsByKey[sent.intentKey] : undefined;
    if (had) {
      dropUnder(sent.intentKey);
      const day = had.invoice_date.split("-").reverse().join("-");
      return { ...had, already_booked: true, detail: `Already saved: this is bill ${had.invoice_number} of ${day} for ${had.party_name}. Nothing was saved twice.` };
    }
    if (sent.draftId && !server.drafts[sent.draftId]) {
      throw { response: { status: 409, data: { error: "draft_gone", detail: "This draft is gone: someone made it into a bill or deleted it. Check the bills first." } } };
    }
    if (sent.draftId) delete server.drafts[sent.draftId];
    dropUnder(sent.intentKey);
    const row = { id: 401 + server.bills.length, invoice_number: sent.invoiceNumber, invoice_date: sent.invoice_date, party_name: "LOCAL BUYER",
      customer_name: "LOCAL BUYER", total_amount: sent.total.toFixed(2), customer: Number(sent.customerId) };
    server.bills.push(row);
    if (sent.intentKey) server.billsByKey[sent.intentKey] = row;
    return row;
  };
  const challan = {
    id: 12, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, party_name: "LOCAL BUYER", party_address: "Jaipur", party_gstin: "",
    party_state: "RAJASTHAN", place_of_supply: "08", challan_number: "DC/2026-27/14", challan_date: "2026-11-10", note: "", status: "open",
    lines: [{ id: 101, product_name: "Gold Ornaments 22K", hsn_code: "711319", unit: "gms", gst_tax_rate: "0.0300", quantity: "10.000",
      rate: "6000.000", cgst: "0", sgst: "0", igst: "0", amount: "0", taxable: "0", position: 1, state: "with_buyer", invoice: null }],
  };
  return {
    server,
    toast: vi.fn(),
    get: vi.fn((url: string) => {
      const [path, query = ""] = url.split("?");
      const q = new URLSearchParams(query);
      if (path === "invoices/next_invoice_number/") return Promise.resolve({ data: { next_invoice_number: "KGH/2026-27/22" } });
      if (path === "invoices/check_duplicate/") return Promise.resolve({ data: { exists: false } });
      if (path === "invoices/" && q.has("intent_key")) {
        const row = server.billsByKey[q.get("intent_key")!];
        return Promise.resolve({ data: { count: row ? 1 : 0, results: row ? [row] : [] } });
      }
      if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
      if (path === "delivery-challans/12/") return Promise.resolve({ data: clone(challan) });
      const one = path.match(/^bill-drafts\/(\d+)\/$/);
      if (one && !server.drafts[one[1]]) return Promise.reject({ response: { status: 404, data: { detail: "No BillDraft matches the given query." } } });
      if (one) return Promise.resolve({ data: clone(server.drafts[one[1]]) });
      return Promise.resolve({ data: [] });
    }),
    // A save over a draft: the version it was opened at, or the 409; a draft gone is a 404.
    patch: vi.fn(async (url: string, body: Record<string, unknown>) => {
      const draft = server.drafts[url.match(/^bill-drafts\/(\d+)\/$/)![1]];
      if (!draft) throw { response: { status: 404, data: { detail: "No BillDraft matches the given query." } } };
      if (String(body.version) !== String(draft.version)) {
        throw { response: { status: 409, data: { error: "draft_changed", detail: "Raju changed this draft at 3:52 pm, 18 Nov. Reload it, or save yours as a new draft." } } };
      }
      Object.assign(draft, clone(body), { version: draft.version + 1 });
      return { data: clone(draft) };
    }),
    create: vi.fn(async (sent: Sent): Promise<unknown> => {
      const how = server.answer;
      server.answer = "now";
      if (how === "lost before") throw Object.assign(new Error("timeout of 45000ms exceeded"), { code: "ECONNABORTED" });
      if (how === "held") {
        return new Promise((resolve, reject) => { server.held = () => { try { resolve(book(sent)); } catch (e) { reject(e); } }; });
      }
      return book(sent);
    }),
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn(), patch, put: vi.fn(), delete: vi.fn().mockResolvedValue({}) } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true }) }));

// Draft 4's key, as its form made it; the key a challan's bill was handed.
const KEY_D = "0b6f3c1e-4444-4444-8444-444444444444";
const KEY_C = "0b6f3c1e-cccc-4ccc-8ccc-cccccccccccc";
const SALE = {
  form: { businessId: "1", customerId: "5", invoiceNumber: "", date: "2026-11-16", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
  items: [{ _key: "k1", productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
  numberTyped: false,
};
const CHALLAN_SOURCE = { challanId: 12, challanNumber: "DC/2026-27/14" };
// Kiran's draft: 10 g at ₹6,000 for LOCAL BUYER, ₹61,800.
const draft = (id: number, data: Record<string, unknown> = {}): Draft => ({
  id, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, label: "LOCAL BUYER", invoice_number: "", invoice_date: "2026-11-16",
  total: "61800.00", version: 2, intent_key: KEY_D, created_by_name: "Kiran", updated_by_name: "Kiran",
  created_at: "2026-11-18T10:10:00Z", updated_at: "2026-11-18T10:10:00Z", data: { ...SALE, ...data },
});
/** Another sale booked under `key` elsewhere (a second tab made the draft into it): its bill, and the drafts under the key gone. */
const billedElsewhere = (key: string) => {
  const row = { id: 390, invoice_number: "KGH/2026-27/80", invoice_date: "2026-11-16", party_name: "ROHIT VERMA", customer_name: "ROHIT VERMA",
    total_amount: "2997.00", customer: 13 };
  server.bills.push(row);
  server.billsByKey[key] = row;
  for (const [id, d] of Object.entries(server.drafts)) if (d.intent_key === key) delete server.drafts[id];
};

afterEach(() => {
  localStorage.clear();
  Object.assign(server, { drafts: {}, bills: [], billsByKey: {}, answer: "now", held: null });
  get.mockClear(); patch.mockClear(); create.mockClear(); toast.mockClear();
});

const ADD = "/billing/invoice/add";
const LIST = "/billing/invoice/list";
const DRAFT_KEY = "gst_invoice_draft";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Entry = string | { pathname: string; state?: unknown };
const open = (entries: Entry[] = [ADD], index?: number) => renderRoutes([{ path: ADD, element: <InvoiceForm mode="create" /> }], entries, index);

const numberBox = () => screen.getByLabelText("Invoice Number") as HTMLInputElement;
const rate = () => screen.getByRole("textbox", { name: "Rate, line 1" });
const pick = (picker: string, text: string) => { fireEvent.click(screen.getByRole("button", { name: picker })); fireEvent.click(screen.getByText(text)); };
const copy = () => deviceCopy();
const sent = (call: number) => create.mock.calls[call][0] as Sent;
/** The opened draft's notice, naming who saved it last. */
const opened = () => waitFor(() => expect(screen.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,"));
const NOT_SAVED = /^Not saved yet: bill KGH\/2026-27\/80 of 16-11-2026 for ROHIT VERMA, ₹2,997\.00, was saved earlier/;
async function save() {
  const calls = create.mock.calls.length;
  fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(calls + 1));
}
/** Draft 4 opened by its address, its bill's number suggested; then another tab bills it as another sale. */
async function draftBilledElsewhere() {
  server.drafts["4"] = draft(4);
  open([`${ADD}?draft=4`]);
  await opened();
  await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
  billedElsewhere(KEY_D);
}
/** A sale typed on a plain Add bill whose Create was lost before it reached the server, its review closed. */
async function lostCreate() {
  const page = open();
  await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
  pick("Customer: Search Customer", "LOCAL BUYER");
  pick("Product, line 1: Search Product", "Gold Ornaments 22K");
  fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "5" } });
  fireEvent.change(rate(), { target: { value: "6000" } });
  server.answer = "lost before";
  await save();
  expect(await screen.findByText("It isn't on file yet. Save it again when ready: it can't be saved twice.")).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
  return page;
}

describe("fix 1: a form opened from a saved draft, answered with a bill under the draft's key that isn't what it holds", () => {
  it("is told, and the draft goes from the form: the next Confirm & Save sends a key of its own and no draft, and books", async () => {
    await draftBilledElsewhere();
    await save();
    expect(sent(0)).toEqual(expect.objectContaining({ intentKey: KEY_D, draftId: 4 }));
    expect(await screen.findByText(NOT_SAVED)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(sent(1).intentKey).toMatch(UUID);
    expect(sent(1).intentKey).not.toBe(KEY_D);
    expect(sent(1).draftId).toBeUndefined();
    expect(await screen.findByText(`Landed on ${LIST}`)).toBeInTheDocument();
    expect(server.bills.map((b) => b.total_amount)).toEqual(["2997.00", "61800.00"]);
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringMatching(/^Create Failed/) }));
  }, 30000);

  it("keeps its device copy under the new key without the draft, and the draft's notice goes", async () => {
    await draftBilledElsewhere();
    await save();
    expect(await screen.findByText(NOT_SAVED)).toBeInTheDocument();
    const kept = copy().intentKey as string;
    expect(kept).not.toBe(KEY_D);
    expect(copy()).not.toHaveProperty("serverDraft");
    expect(screen.queryByText(/Draft saved by/)).toBeNull();
    // The copy as the hidden or closing tab writes it next.
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    expect(copy()).toEqual(expect.objectContaining({ intentKey: kept, sentAt: null }));
    expect(copy()).not.toHaveProperty("serverDraft");
  }, 30000);

  it("from a challan's pieces, keeps the challan in the copy it writes", async () => {
    // Its key handed, as a restored copy's or a draft's would be: how a bill came to be under it doesn't matter here.
    server.billsByKey[KEY_C] = { id: 390, invoice_number: "KGH/2026-27/80", invoice_date: "2026-11-16", party_name: "ROHIT VERMA",
      customer_name: "ROHIT VERMA", total_amount: "2997.00", customer: 13 };
    open([{ pathname: ADD, state: { fromChallan: { ...CHALLAN_SOURCE, lines: [{ id: 101, quantity: "10.000" }] }, intentKey: KEY_C } }]);
    expect(await screen.findByText(/Billing 1 piece from challan/)).toBeInTheDocument();
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
    await save();
    expect(sent(0).intentKey).toBe(KEY_C);
    expect(await screen.findByText(NOT_SAVED)).toBeInTheDocument();
    expect(copy().intentKey).not.toBe(KEY_C);
    expect(copy().fromChallan).toEqual(CHALLAN_SOURCE);
  }, 30000);

  // The scoped review's FV-1: off the page, the copy keeps the draft too; the Create after Restore settles it.
  it("answered after the form was left, keeps the challan and the draft in the copy it writes (RV-6, FV-1)", async () => {
    // A draft saved from a challan's bill: both come back with it.
    server.drafts["5"] = draft(5, { fromChallan: CHALLAN_SOURCE });
    server.answer = "held";
    const page = open(["/elsewhere", `${ADD}?draft=5`], 1);
    await opened();
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
    await save();
    expect(copy()).toEqual(expect.objectContaining({ intentKey: KEY_D, serverDraft: expect.objectContaining({ id: 5 }) }));
    await act(() => page.router.navigate(-1));
    expect(screen.getByText("Landed on /elsewhere")).toBeInTheDocument();
    billedElsewhere(KEY_D);
    await act(async () => { server.held!(); });
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill not saved" })));
    expect(copy().intentKey).not.toBe(KEY_D);
    expect(copy().sentAt).toBeNull();
    expect(copy().fromChallan).toEqual(CHALLAN_SOURCE);
    expect(copy()).toEqual(expect.objectContaining({ serverDraft: expect.objectContaining({ id: 5 }) }));
  }, 30000);
});

describe("fix 2: a device copy from a saved draft, never sent, whose bill on file differs (savedElsewhere)", () => {
  // The copy the form opened from draft 4 (saved from a challan's bill) wrote, never sent; its key's bill was booked
  // elsewhere, the draft with it.
  const draftCopy = () => JSON.stringify({ ...SALE, savedAt: "2026-11-18T10:20:00Z", intentKey: KEY_D, sentAt: null, total: 61800,
    fromChallan: CHALLAN_SOURCE, serverDraft: { id: 4, version: 2, by: "Kiran", at: "2026-11-18T10:10:00Z" } });
  const ELSEWHERE = /^A bill was saved from this typing, in another tab or from its draft: bill KGH\/2026-27\/80 /;

  it("restored as another sale, sends a key of its own and no draft, and books", async () => {
    localStorage.setItem(DRAFT_KEY, draftCopy());
    billedElsewhere(KEY_D);
    open();
    expect(await screen.findByText(ELSEWHERE)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(rate()).toHaveValue("6000"));
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
    await save();
    expect(sent(0).intentKey).toMatch(UUID);
    expect(sent(0).intentKey).not.toBe(KEY_D);
    expect(sent(0).draftId).toBeUndefined();
    expect(await screen.findByText(`Landed on ${LIST}`)).toBeInTheDocument();
    expect(server.bills.map((b) => b.total_amount)).toEqual(["2997.00", "61800.00"]);
  }, 30000);

  it("restored as another sale, shows no draft's notice, and its copy carries none, the challan still", async () => {
    localStorage.setItem(DRAFT_KEY, draftCopy());
    billedElsewhere(KEY_D);
    open();
    expect(await screen.findByText(ELSEWHERE)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(rate()).toHaveValue("6000"));
    expect(screen.queryByText(/Draft saved by/)).toBeNull();
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    expect(copy().intentKey).not.toBe(KEY_D);
    expect(copy()).not.toHaveProperty("serverDraft");
    expect(copy().fromChallan).toEqual(CHALLAN_SOURCE);
  }, 30000);

  it("restored as an unsaved draft, nothing on file under its key, comes back with its draft, as before", async () => {
    server.drafts["4"] = draft(4);
    localStorage.setItem(DRAFT_KEY, draftCopy());
    open();
    expect(await screen.findByText("You have an unsaved draft. Would you like to restore it?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await opened();
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
    await save();
    expect(sent(0)).toEqual(expect.objectContaining({ intentKey: KEY_D, draftId: 4 }));
    expect(await screen.findByText(`Landed on ${LIST}`)).toBeInTheDocument();
    expect(server.drafts).toEqual({});
  }, 30000);
});

// The same mounted form opens a draft when its address gains ?draft= on the same route (the browser's Back to such an
// entry): a router navigation here.
describe("fix 3: a draft opened in a form whose Create under another key went unanswered", () => {
  it("is this draft's sale only: another tab's bill under the draft's key that differs is told, not opened as this form's", async () => {
    server.drafts["4"] = draft(4);
    const page = await lostCreate();
    await act(() => page.router.navigate(`${ADD}?draft=4`));
    await opened();
    billedElsewhere(KEY_D);
    await save();
    expect(sent(1).intentKey).toBe(KEY_D);
    expect(await screen.findByText(NOT_SAVED)).toBeInTheDocument();
    expect(screen.queryByText(/Landed on/)).toBeNull();
  }, 30000);

  it("writes its device copy as never sent, under the draft's key", async () => {
    server.drafts["4"] = draft(4);
    const page = await lostCreate();
    await act(() => page.router.navigate(`${ADD}?draft=4`));
    await opened();
    fireEvent.change(rate(), { target: { value: "6100" } });
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    expect(copy()).toEqual(expect.objectContaining({ intentKey: KEY_D, sentAt: null }));
  }, 30000);

  it("reloaded under its own key (Reload it, after someone changed it), keeps the send it had", async () => {
    server.drafts["4"] = draft(4);
    open([`${ADD}?draft=4`]);
    await opened();
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
    server.answer = "lost before";
    await save();
    expect(await screen.findByText("It isn't on file yet. Save it again when ready: it can't be saved twice.")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    // Raju saves draft 4 meanwhile.
    server.drafts["4"].version = 3;
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText(/^Raju changed this draft/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reload it" }));
    await waitFor(() => expect(screen.queryByText(/^Raju changed this draft/)).toBeNull());
    fireEvent.change(rate(), { target: { value: "6100" } });
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    expect(copy()).toEqual(expect.objectContaining({ intentKey: KEY_D, sentAt: expect.any(String) }));
  }, 30000);
});
