/**
 * A saved draft on the bill form meets PR 3's second guard (the re-walk's RW-1, after the move onto 3fe0ded7). A bill
 * booked under a key takes every draft under it, and a create answered `already_booked` under it does too (RW-4), so a
 * form answered with a bill under its draft's key no longer has that draft. Three ways the form still held it, or held
 * another key's send: its next Confirm & Save was answered `draft_gone`, or another tab's sale was taken as its own.
 * The server here books a key once, removes the drafts under a key with its bill, and answers a gone draft `draft_gone`.
 */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import InvoiceForm from "./InvoiceForm";
import { deviceCopy } from "@/test/deviceCopies";

type Draft = Record<string, unknown> & { id: number; version: number; intent_key: string | null; label: string };
type Line = { quantity: string; rate: string; gst_tax_rate: string };
type Row = { id: number; invoice_number: string; invoice_date: string; party_name: string; customer_name: string; total_amount: string; customer: number;
  business?: number; type_of_invoice?: string; payment_mode?: string; place_of_supply?: string; is_igst_applicable?: boolean; line_items?: Line[] };
type Sent = { intentKey?: string; draftId?: number; invoiceNumber: string; invoice_date: string; total: number; customerId: string;
  businessId?: string; type?: string; paymentMode?: string; placeOfSupply?: string; isIGST?: boolean; items?: { qty: number; rate: number; gstRate: number }[] };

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
    // As the server stores it, whole (CHECK-2's fixes, DR2-2).
    const row: Row = { id: 401 + server.bills.length, invoice_number: sent.invoiceNumber, invoice_date: sent.invoice_date, party_name: "LOCAL BUYER",
      customer_name: "LOCAL BUYER", total_amount: sent.total.toFixed(2), customer: Number(sent.customerId),
      business: Number(sent.businessId), type_of_invoice: String(sent.type ?? "OUTWARD").toLowerCase(), payment_mode: sent.paymentMode ?? "",
      place_of_supply: sent.placeOfSupply ?? "", is_igst_applicable: !!sent.isIGST,
      line_items: (sent.items ?? []).map((it) => ({ quantity: Number(it.qty).toFixed(3), rate: Number(it.rate).toFixed(3), gst_tax_rate: (it.gstRate / 100).toFixed(4) })) };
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
      // The bill's own page, with its lines, read before a bill on file is said to hold the typing (CHECK-2's DR2-2, CF-3).
      const own = /^invoices\/(\d+)\/$/.exec(path);
      if (own) {
        const row = server.bills.find((b) => String(b.id) === own[1]);
        return row ? Promise.resolve({ data: clone(row) }) : Promise.reject(Object.assign(new Error("Not found"), { response: { status: 404 } }));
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
        // As the server says it since the root fix (S5): who, and the draft as it is now.
        throw { response: { status: 409, data: { error: "draft_changed", detail: "Raju saved this draft at 3:52 pm, 18 Nov, after it was opened here.", version: draft.version,
          draft: { id: draft.id, version: draft.version, label: draft.label, customer: draft.customer, invoice_date: draft.invoice_date, total: draft.total,
            updated_by_name: "Raju", updated_at: "2026-11-18T10:22:00Z" } } } };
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
  // Whole, as the server keeps it (CHECK-2's fixes, DR2-2): its own page is read before it is said to hold the typing.
  const row: Row = { id: 390, invoice_number: "KGH/2026-27/80", invoice_date: "2026-11-16", party_name: "ROHIT VERMA", customer_name: "ROHIT VERMA",
    total_amount: "2997.00", customer: 13, business: 1, type_of_invoice: "outward", payment_mode: "", place_of_supply: "08", is_igst_applicable: false,
    line_items: [{ quantity: "1.000", rate: "2910.000", gst_tax_rate: "0.0300" }] };
  server.bills.push(row);
  server.billsByKey[key] = row;
  for (const [id, d] of Object.entries(server.drafts)) if (d.intent_key === key) delete server.drafts[id];
};

afterEach(() => {
  // The forms go first: a form going writes its copy (CHECK-2's fixes, DESIGN.md §3.2), which mustn't reach the next test.
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  Object.assign(server, { drafts: {}, bills: [], billsByKey: {}, answer: "now", held: null });
  get.mockClear(); patch.mockClear(); create.mockClear(); toast.mockClear();
});

const ADD = "/billing/invoice/add";
const LIST = "/billing/invoice/list";
const DRAFT_KEY = "gst_invoice_draft";
type Entry = string | { pathname: string; state?: unknown };
const open = (entries: Entry[] = [ADD], index?: number) => renderRoutes([{ path: ADD, element: <InvoiceForm mode="create" /> }], entries, index);

const numberBox = () => screen.getByLabelText("Invoice Number") as HTMLInputElement;
const rate = () => screen.getByRole("textbox", { name: "Rate, line 1" });
const pick = (picker: string, text: string) => { fireEvent.click(screen.getByRole("button", { name: picker })); fireEvent.click(screen.getByText(text)); };
const copy = () => deviceCopy();
const sent = (call: number) => create.mock.calls[call][0] as Sent;
/** The opened draft's notice, naming who saved it last. */
const opened = () => waitFor(() => expect(screen.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,"));
// The root fix's D4: the draft already made into that bill, both records named, nothing saved.
const BILLED_HERE = /^This draft was already made into bill KGH\/2026-27\/80: ROHIT VERMA, 16-11-2026, ₹2,997\.00\. This form holds LOCAL BUYER, /;
// D4, §1's notice in D4's words (CHECK-2's fixes, the features' 10.1), found by its words.
const billedHere = () => screen.findByText((_, el) => el?.getAttribute("role") === "alert" && BILLED_HERE.test(el.textContent ?? ""));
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
  // Changed by the root fix (D4): it isn't booked as a bill of its own by the next Confirm & Save. Both records are
  // named, nothing was saved, and Create is off for the draft's key; another sale is typed as a new bill.
  it("is told in D4's words, nothing saved, and nothing books it from here", async () => {
    await draftBilledElsewhere();
    await save();
    expect(sent(0)).toEqual(expect.objectContaining({ intentKey: KEY_D, draftId: 4 }));
    expect(await billedHere()).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirm & Save" })).toBeNull();
    expect(screen.getAllByRole("button", { name: /Create Invoice/ })[0]).toBeDisabled();
    expect(create).toHaveBeenCalledTimes(1);
    expect(server.bills.map((b) => b.total_amount)).toEqual(["2997.00"]);
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringMatching(/^Create Failed/) }));
  }, 30000);


});

describe("fix 2: a device copy from a saved draft, never sent, whose bill on file differs (savedElsewhere)", () => {
  // The copy the form opened from draft 4 (saved from a challan's bill) wrote, never sent; its key's bill was booked
  // elsewhere, the draft with it.
  const draftCopy = () => JSON.stringify({ ...SALE, savedAt: "2026-11-18T10:20:00Z", intentKey: KEY_D, sentAt: null, total: 61800,
    fromChallan: CHALLAN_SOURCE, serverDraft: { id: 4, version: 2, by: "Kiran", at: "2026-11-18T10:10:00Z" } });

  it("restored as an unsaved draft, nothing on file under its key, comes back with its draft, as before", async () => {
    server.drafts["4"] = draft(4);
    localStorage.setItem(DRAFT_KEY, draftCopy());
    open();
    expect(await screen.findByText(/^A bill for LOCAL BUYER, ₹61,800\.00, typed at .+, wasn't saved\. Restore it\?$/)).toBeInTheDocument();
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
    expect(await billedHere()).toBeInTheDocument();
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
    expect(await screen.findByText(/^Raju saved this draft at 3:52 pm, 18 Nov, after it was opened here/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reload it" }));
    await waitFor(() => expect(screen.queryByText(/^Raju saved this draft/)).toBeNull());
    fireEvent.change(rate(), { target: { value: "6100" } });
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    expect(copy()).toEqual(expect.objectContaining({ intentKey: KEY_D, sentAt: expect.any(String) }));
  }, 30000);
});
