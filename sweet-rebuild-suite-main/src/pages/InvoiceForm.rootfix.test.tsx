/**
 * The save key's root fix, the drafts' page half (notes/walkthrough/rootfix/DESIGN.md §4): a form opened from a saved
 * draft is that draft's bill, and the page never guesses "this sale or another". Each row of §4's table is a test here:
 * D4 (a draft already billed), S3 (Create sends the version it holds), S5 (a draft saved since: both records, Reload it
 * or Create mine / Save mine over it), S4 (Save draft's lost create, saved over only at version 1), P1 (a draft gone:
 * looked up first), P2 (opened, billed already: no narrowing), P5 (a copy whose typing is in Drafts) and D1 (a draft
 * opened over other typing leaves that typing's copy on the device).
 *
 * The server here is billing/api/documents.py as it answers since 47495648 and 2011f008: a key booked once, every
 * draft under it going with its bill; `draft_version` checked; a Create without the draft taking a version-1 draft
 * under its key and refusing a later one (DR-5); the draft create's `already_booked` and `already_billed`; the PATCH's
 * `draft_changed` with the draft on file.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import { deviceCopies, deviceCopy } from "@/test/deviceCopies";
import InvoiceForm from "./InvoiceForm";

type Draft = Record<string, unknown> & {
  id: number; version: number; intent_key: string | null; label: string; customer: number | null; invoice_date: string | null; total: string;
  updated_by_name: string; updated_at: string;
};
type Line = { quantity: string; rate: string; gst_tax_rate: string };
type Row = { id: number; invoice_number: string; invoice_date: string; party_name: string; customer_name: string; total_amount: string; customer: number;
  business?: number; type_of_invoice?: string; payment_mode?: string; place_of_supply?: string; is_igst_applicable?: boolean; line_items?: Line[] };
type Sent = { intentKey?: string; draftId?: number; draftVersion?: number; invoiceNumber: string; invoice_date: string; total: number; customerId: string;
  businessId?: string; type?: string; paymentMode?: string; placeOfSupply?: string; isIGST?: boolean; items?: { qty: number; rate: number; gstRate: number }[] };
type Body = Record<string, unknown> & { intent_key?: string; version?: number; total?: string; customer?: number | null };

const { get, post, patch, del, create, toast, server } = vi.hoisted(() => {
  const server = {
    drafts: {} as Record<string, Draft>,
    bills: [] as Row[],
    billsByKey: {} as Record<string, Row>,
    // How the next create or draft save is answered: at once, or lost after the server did it.
    answer: "now" as "now" | "lost after",
    lookupFails: false,
    nextDraft: 50,
  };
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
  const changed = (d: Draft) => ({
    response: { status: 409, data: {
      error: "draft_changed", detail: `${d.updated_by_name} saved this draft at 10:41 am, 22 Nov, after it was opened here.`, version: d.version,
      draft: { id: d.id, version: d.version, label: d.label, customer: d.customer, invoice_date: d.invoice_date, total: d.total,
        updated_by_name: d.updated_by_name, updated_at: d.updated_at },
    } },
  });
  const lost = () => Object.assign(new Error("Request failed with status code 502"), { response: { status: 502, data: "<html>Bad Gateway</html>" } });
  const book = (sent: Sent) => {
    const key = sent.intentKey!;
    const had = server.billsByKey[key];
    if (had) {
      for (const [id, d] of Object.entries(server.drafts)) if (d.intent_key === key) delete server.drafts[id];
      return { ...had, already_booked: true, detail: `Already saved: this is bill ${had.invoice_number}. Nothing was saved twice.` };
    }
    if (sent.draftId) {
      const named = server.drafts[sent.draftId];
      if (!named) throw { response: { status: 409, data: { error: "draft_gone", detail: "This draft is gone: someone made it into a bill or deleted it. Check the bills first." } } };
      if (sent.draftVersion !== undefined && sent.draftVersion !== named.version) throw changed(named);
      delete server.drafts[sent.draftId];
    }
    // S1 at a Create: a draft under the key at version 2 or more was saved since by someone who opened it (DR-5).
    for (const d of Object.values(server.drafts)) if (d.intent_key === key && d.version > 1) throw changed(d);
    for (const [id, d] of Object.entries(server.drafts)) if (d.intent_key === key) delete server.drafts[id];
    // As the server stores it, whole (CHECK-2's fixes, DR2-2).
    const row: Row = { id: 401 + server.bills.length, invoice_number: sent.invoiceNumber, invoice_date: sent.invoice_date, party_name: "LOCAL BUYER",
      customer_name: "LOCAL BUYER", total_amount: sent.total.toFixed(2), customer: Number(sent.customerId),
      business: Number(sent.businessId), type_of_invoice: String(sent.type ?? "OUTWARD").toLowerCase(), payment_mode: sent.paymentMode ?? "",
      place_of_supply: sent.placeOfSupply ?? "", is_igst_applicable: !!sent.isIGST,
      line_items: (sent.items ?? []).map((it) => ({ quantity: Number(it.qty).toFixed(3), rate: Number(it.rate).toFixed(3), gst_tax_rate: (it.gstRate / 100).toFixed(4) })) };
    server.bills.push(row);
    server.billsByKey[key] = row;
    return row;
  };
  const answer = <T,>(made: () => T): T => {
    const how = server.answer;
    server.answer = "now";
    const result = made();
    if (how === "lost after") throw lost();
    return result;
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
        if (server.lookupFails) return Promise.reject(Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" }));
        const row = server.billsByKey[q.get("intent_key")!];
        return Promise.resolve({ data: { count: row ? 1 : 0, results: row ? [row] : [] } });
      }
      if (path === "bill-drafts/" && q.has("intent_key")) {
        return Promise.resolve({ data: Object.values(server.drafts).filter((d) => d.intent_key === q.get("intent_key")).map((d) => clone(d)) });
      }
      // The bill's own page, with its lines, read before a bill on file is said to hold the typing (CHECK-2's DR2-2, CF-3).
      const own = /^invoices\/(\d+)\/$/.exec(path);
      if (own) {
        const row = server.bills.find((b) => String(b.id) === own[1]);
        return row ? Promise.resolve({ data: clone(row) }) : Promise.reject(Object.assign(new Error("Not found"), { response: { status: 404 } }));
      }
      if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
      const one = path.match(/^bill-drafts\/(\d+)\/$/);
      if (one && !server.drafts[one[1]]) return Promise.reject({ response: { status: 404, data: { detail: "No BillDraft matches the given query." } } });
      if (one) return Promise.resolve({ data: clone(server.drafts[one[1]]) });
      return Promise.resolve({ data: [] });
    }),
    // The draft create: already_billed under a billed key, already_booked with the draft on file, else a new one.
    post: vi.fn(async (url: string, body: Body) => {
      if (url !== "bill-drafts/") return { data: {} };
      const key = body.intent_key!;
      const bill = server.billsByKey[key];
      if (bill) {
        for (const [id, d] of Object.entries(server.drafts)) if (d.intent_key === key) delete server.drafts[id];
        throw { response: { status: 409, data: { error: "already_billed", detail: `Already saved: this is bill ${bill.invoice_number}. The draft wasn't kept.`,
          bill: { id: bill.id, invoice_number: bill.invoice_number, invoice_date: bill.invoice_date, party: bill.party_name, customer: bill.customer,
            total_amount: bill.total_amount } } } };
      }
      const had = Object.values(server.drafts).find((d) => d.intent_key === key);
      if (had) return { data: { ...clone(had), already_booked: true, detail: "Already saved: this is the draft." } };
      return answer(() => {
        const id = server.nextDraft++;
        server.drafts[id] = { ...(clone(body) as Draft), id, version: 1, intent_key: key, updated_by_name: "Asha", updated_at: "2026-11-22T05:00:00Z",
          invoice_date: String(body.invoice_date ?? ""), total: String(body.total ?? "0"), label: String(body.label ?? "") };
        return { data: clone(server.drafts[id]) };
      });
    }),
    patch: vi.fn(async (url: string, body: Body) => {
      const draft = server.drafts[url.match(/^bill-drafts\/(\d+)\/$/)![1]];
      if (!draft) throw { response: { status: 404, data: { detail: "No BillDraft matches the given query." } } };
      if (String(body.version) !== String(draft.version)) throw changed(draft);
      Object.assign(draft, clone(body), { version: draft.version + 1, updated_by_name: "Asha" });
      return { data: clone(draft) };
    }),
    del: vi.fn(async (url: string) => {
      delete server.drafts[url.match(/^bill-drafts\/(\d+)\/$/)![1]];
      return {};
    }),
    create: vi.fn(async (sent: Sent): Promise<unknown> => answer(() => book(sent))),
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }, { id: "13", name: "ROHIT VERMA", gst_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post, patch, put: vi.fn(), delete: del } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true }) }));

// Draft 4's key; the key of a plain Add bill (the owner form), handed in its history entry.
const KEY_D = "0b6f3c1e-4444-4444-8444-444444444444";
const KEY_O = "0b6f3c1e-0000-4000-8000-000000000000";
const SALE = {
  form: { businessId: "1", customerId: "5", invoiceNumber: "", date: "2026-11-16", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
  items: [{ _key: "k1", productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
  numberTyped: false,
};
// Kiran's draft: 10 g at ₹6,000 for LOCAL BUYER, ₹61,800, at version 2.
const draft = (id: number, over: Partial<Draft> = {}): Draft => ({
  id, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, label: "LOCAL BUYER", invoice_number: "", invoice_date: "2026-11-16",
  total: "61800.00", version: 2, intent_key: KEY_D, created_by_name: "Kiran", updated_by_name: "Kiran",
  created_at: "2026-11-18T10:10:00Z", updated_at: "2026-11-18T10:10:00Z", data: SALE, ...over,
});
/** A bill booked under `key` somewhere else, its drafts gone with it: another party's (ROHIT VERMA, ₹2,997) or `over`. */
const billedElsewhere = (key: string, over: Partial<Row> = {}) => {
  // Whole, as the server keeps it (CHECK-2's fixes, DR2-2): its own page is read before it is said to hold the typing.
  const row: Row = { id: 390, invoice_number: "KGH/2026-27/80", invoice_date: "2026-11-16", party_name: "ROHIT VERMA", customer_name: "ROHIT VERMA",
    total_amount: "2997.00", customer: 13, business: 1, type_of_invoice: "outward", payment_mode: "", place_of_supply: "08", is_igst_applicable: false,
    line_items: [{ quantity: "1.000", rate: "2910.000", gst_tax_rate: "0.0300" }], ...over };
  server.bills.push(row);
  server.billsByKey[key] = row;
  for (const [id, d] of Object.entries(server.drafts)) if (d.intent_key === key) delete server.drafts[id];
};
/** Kiran saves draft 4 again somewhere else, at `total` for `customer`, after this form opened it. */
const savedElsewhere = (over: Partial<Draft>) => Object.assign(server.drafts["4"], { version: server.drafts["4"].version + 1, updated_by_name: "Kiran",
  updated_at: "2026-11-22T05:11:00Z", ...over });

afterEach(() => {
  // The forms go first: a form going writes its copy (CHECK-2's fixes, DESIGN.md §3.2), which mustn't reach the next test.
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  Object.assign(server, { drafts: {}, bills: [], billsByKey: {}, answer: "now", lookupFails: false, nextDraft: 50 });
  get.mockClear(); post.mockClear(); patch.mockClear(); del.mockClear(); create.mockClear(); toast.mockClear();
});

const ADD = "/billing/invoice/add";
type Entry = string | { pathname: string; search?: string; state?: unknown };
const open = (entries: Entry[] = [ADD], index?: number) => renderRoutes([
  { path: ADD, element: <InvoiceForm mode="create" /> },
  { path: "/billing/invoice/list", element: <p>On the list</p> },
], entries, index);
const numberBox = () => screen.getByLabelText("Invoice Number") as HTMLInputElement;
const rate = () => screen.getByRole("textbox", { name: "Rate, line 1" });
const pick = (picker: string, text: string) => { fireEvent.click(screen.getByRole("button", { name: picker })); fireEvent.click(screen.getByText(text)); };
const sent = (call: number) => create.mock.calls[call][0] as Sent;
const createButton = () => screen.getAllByRole("button", { name: /Create Invoice/ })[0];
const saveDraftButton = () => screen.getAllByRole("button", { name: /^Save draft$/ })[0];
const opened = () => waitFor(() => expect(screen.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,"));
/** D4: §1's notice in D4's words (CHECK-2's fixes, the features' 10.1), found by its words. */
const d4 = (words: RegExp) => screen.findByText((_, el) => el?.getAttribute("role") === "alert" && words.test(el.textContent ?? ""));
async function save() {
  const calls = create.mock.calls.length;
  fireEvent.click(createButton());
  fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(calls + 1));
}
/** Draft 4 opened by its address, as the Drafts tab opens it (its key in the entry). */
async function openDraft4(over: Partial<Draft> = {}) {
  server.drafts["4"] = draft(4, over);
  const page = open([{ pathname: ADD, search: "?draft=4", state: { intentKey: KEY_D } }]);
  await opened();
  await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
  return page;
}
/** A sale typed on a plain Add bill whose key is `key`: LOCAL BUYER, 5 g at ₹6,000 (₹30,900). */
async function typedOwnerForm(key = KEY_O) {
  const page = open([{ pathname: ADD, state: { intentKey: key } }]);
  await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
  pick("Customer: Search Customer", "LOCAL BUYER");
  pick("Product, line 1: Search Product", "Gold Ornaments 22K");
  fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "5" } });
  fireEvent.change(rate(), { target: { value: "6000" } });
  return page;
}

describe("D4: a form opened from a draft already billed (CK-2 A 8, 26, 32; B 25; DR-4)", () => {
  it("Create answered already_booked with another party's bill: both records, nothing saved, another sale first; Create and Save draft off", async () => {
    await openDraft4();
    billedElsewhere(KEY_D);
    await save();
    const notice = await d4(/^This draft was already made into bill KGH\/2026-27\/80: ROHIT VERMA, 16-11-2026, ₹2,997\.00\./);
    expect(notice).toHaveTextContent("This form holds LOCAL BUYER, 16-11-2026, ₹61,800.00. Nothing here was saved.");
    // §1's ways (CHECK-2's fixes, DR2-4): another sale is saved as a new bill from here, not typed again (C2-7).
    expect(notice).toHaveTextContent("If it is another sale, save it as a new bill. If it is bill KGH/2026-27/80's sale, open bill KGH/2026-27/80 and make the change there.");
    expect(within(notice).getByRole("button", { name: "Save as a new bill" })).toBeInTheDocument();
    const openBill = within(notice).getByRole("link", { name: "Open bill KGH/2026-27/80" });
    expect(openBill).toHaveAttribute("href", "/billing/invoice/390");
    expect(openBill).toHaveAttribute("target", "_blank");
    // The form stays, its typing on screen; nothing books it from here.
    expect(rate()).toHaveValue("6000");
    expect(screen.queryByText(/bill of its own|Save as a new draft|Not saved yet/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Confirm & Save" })).toBeNull();
    expect(createButton()).toBeDisabled();
    expect(saveDraftButton()).toBeDisabled();
    expect(server.bills).toHaveLength(1);
    expect(create).toHaveBeenCalledTimes(1);
  }, 30000);

  it("the same party and date, the total corrected: bill N's sale first", async () => {
    await openDraft4();
    billedElsewhere(KEY_D, { party_name: "LOCAL BUYER", customer_name: "LOCAL BUYER", customer: 5, total_amount: "61800.00" });
    fireEvent.change(rate(), { target: { value: "6200" } });
    await save();
    const notice = await d4(/^This draft was already made into bill KGH\/2026-27\/80: LOCAL BUYER, 16-11-2026, ₹61,800\.00\./);
    expect(notice).toHaveTextContent("This form holds LOCAL BUYER, 16-11-2026, ₹63,860.00. Nothing here was saved.");
    // DR2-4: Open bill N is the only button; another sale is the link under it.
    expect(notice).toHaveTextContent("If it is the same sale, open bill KGH/2026-27/80 and make the change there.");
    expect(within(notice).queryByRole("button", { name: "Save as a new bill" })).toBeNull();
    expect(createButton()).toBeDisabled();
  }, 30000);

  it("Save draft answered already_billed (a draft form's copy, restored, its draft forgotten): D4's words, nothing saved, no Save as a new draft", async () => {
    // The copy of a form opened from draft 4, whose draft was forgotten (deleted, P1): the draft's key is still its own.
    localStorage.setItem("gst_invoice_draft", JSON.stringify({ ...SALE, intentKey: KEY_D, draftKey: KEY_D, sentAt: null, total: 61800, savedAt: "2026-11-18T10:09:00Z" }));
    open();
    fireEvent.click(await screen.findByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(rate()).toHaveValue("6000"));
    billedElsewhere(KEY_D);
    fireEvent.click(saveDraftButton());
    expect(await d4(/^This draft was already made into bill KGH\/2026-27\/80: ROHIT VERMA/)).toBeInTheDocument();
    expect(post.mock.calls.at(-1)![1]).toEqual(expect.objectContaining({ intent_key: KEY_D }));
    expect(screen.queryByRole("button", { name: "Save as a new draft" })).toBeNull();
    expect(saveDraftButton()).toBeDisabled();
  }, 30000);

  it("answered after the form was left: a toast in D4's words, and nothing booked", async () => {
    const page = await openDraft4();
    billedElsewhere(KEY_D);
    let give = () => {};
    create.mockImplementationOnce((s: Sent) => new Promise((resolve) => { give = () => resolve({ ...server.billsByKey[s.intentKey!], already_booked: true }); }));
    await save();
    await act(() => page.router.navigate("/billing/invoice/list"));
    await act(async () => { give(); });
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill not saved",
      description: expect.stringMatching(/^This draft was already made into bill KGH\/2026-27\/80: ROHIT VERMA, 16-11-2026, ₹2,997\.00\. The typing here \(LOCAL BUYER/) })));
    expect(server.bills).toHaveLength(1);
  }, 30000);
});

// A D4'd form closed, then Add bill: its copy isn't dropped as "on file as first saved" (PR 3's words for the key's own
// form), which lost the typing D4 kept on screen and told the person to edit the other sale's bill (DR-4).
describe("D4 on opening: a draft's form's copy whose key has a bill that isn't what it holds", () => {
  // The review's RF-1: seeded as a Create leaves it, marked sent (this test seeded `sentAt: null`, a copy D4 through
  // Create never left). Sent or not, it is offered in D4's words and kept.
  // CHECK-2's C2-7 (the features' 10.2): Restore brought back typing that could never be saved, Create refused again
  // by D4. It now comes back with D4's notice up and Save off, its key kept, and Save as a new bill is its way.
  it("sent, is offered in D4's words, with Open bill N, Restore and Discard, and kept; Restore brings D4's notice up, Save off, the key kept", async () => {
    localStorage.setItem("gst_invoice_draft", JSON.stringify({ ...SALE, intentKey: KEY_D, draftKey: KEY_D, sentAt: "2026-11-22T05:00:00Z", total: 61800, savedAt: "2026-11-22T05:00:00Z" }));
    billedElsewhere(KEY_D);
    open();
    // What differs is named too (PR 3's code review, CF-4).
    const words = await screen.findByText(/^Typing kept on this device isn't saved: a bill for LOCAL BUYER, ₹61,800\.00\. This draft was already made into bill KGH\/2026-27\/80: ROHIT VERMA, 16-11-2026, ₹2,997\.00\. What differs: /);
    const offer = words.closest("[role=alert]") as HTMLElement;
    expect(within(offer).getByRole("link", { name: "Open bill KGH/2026-27/80" })).toHaveAttribute("target", "_blank");
    expect(within(offer).getByRole("button", { name: "Discard" })).toBeInTheDocument();
    expect(screen.queryByText(/on file as first saved|Already saved/)).toBeNull();
    expect(deviceCopies()).toHaveLength(1);
    fireEvent.click(within(offer).getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(rate()).toHaveValue("6000"));
    // Its send went unanswered (it is marked sent): bill N may be its own first send (DR2-3).
    const notice = await d4(/^Bill KGH\/2026-27\/80 is on file under this draft's save key: ROHIT VERMA, 16-11-2026, ₹2,997\.00\. This form holds LOCAL BUYER, 16-11-2026, ₹61,800\.00, which isn't on bill KGH\/2026-27\/80\./);
    expect(within(notice).getByRole("button", { name: "Save as a new bill" })).toBeInTheDocument();
    expect(createButton()).toBeDisabled();
    expect(saveDraftButton()).toBeDisabled();
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: KEY_D }));
    expect(server.bills).toHaveLength(1);
  }, 30000);
});

describe("S3: Create from an opened draft sends the version it holds", () => {
  it("the version opened (after Reload it, the version reloaded: S5's test of another party's save)", async () => {
    await openDraft4();
    await save();
    expect(sent(0)).toEqual(expect.objectContaining({ draftId: 4, draftVersion: 2, intentKey: KEY_D }));
    expect(await screen.findByText("On the list")).toBeInTheDocument();
  }, 30000);
});

describe("S5: a draft saved since it was opened (DR-4)", () => {
  it("on Create: both records side by side, Reload it and Create mine each saying what goes; no Save as a new draft", async () => {
    await openDraft4();
    savedElsewhere({ total: "63860.00" });
    await save();
    const words = await screen.findByText(/^Kiran saved this draft at 10:41 am, 22 Nov, after it was opened here: LOCAL BUYER, 16-11-2026, ₹63,860\.00\./);
    const notice = words.closest("[role=alert]") as HTMLElement;
    expect(notice).toHaveTextContent("This form holds LOCAL BUYER, 16-11-2026, ₹61,800.00.");
    expect(notice).toHaveTextContent("Reload it puts Kiran's save on the form, and the typing here goes. Create mine books this form's bill, and Kiran's save goes.");
    expect(within(notice).getByRole("button", { name: "Reload it" })).toBeInTheDocument();
    expect(within(notice).queryByRole("link", { name: /Open draft/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save as a new draft" })).toBeNull();
    expect(server.bills).toHaveLength(0);
    // Create mine names the draft at the version the answer gave.
    fireEvent.click(within(notice).getByRole("button", { name: "Create mine" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(sent(1)).toEqual(expect.objectContaining({ draftId: 4, draftVersion: 3, intentKey: KEY_D, total: 61800 }));
    expect(await screen.findByText("On the list")).toBeInTheDocument();
    expect(server.bills).toHaveLength(1);
    expect(server.drafts).toEqual({});
  }, 30000);

  it("on Create, another party's save: two sales are said, with Open draft in a new tab; Reload it puts theirs on the form", async () => {
    await openDraft4();
    savedElsewhere({ customer: 13, label: "ROHIT VERMA", total: "2997.00", data: { ...SALE, form: { ...SALE.form, customerId: "13" },
      items: [{ ...SALE.items[0], qty: "0.5", rate: "5820" }] } });
    await save();
    const words = await screen.findByText(/^Kiran saved this draft at 10:41 am, 22 Nov, after it was opened here: ROHIT VERMA, 16-11-2026, ₹2,997\.00\./);
    const notice = words.closest("[role=alert]") as HTMLElement;
    expect(notice).toHaveTextContent("If they are two sales, open Kiran's draft (Open draft, new tab) and type this one as a new bill.");
    const openIt = within(notice).getByRole("link", { name: "Open draft" });
    expect(openIt).toHaveAttribute("href", "/billing/invoice/add?draft=4");
    expect(openIt).toHaveAttribute("target", "_blank");
    fireEvent.click(within(notice).getByRole("button", { name: "Reload it" }));
    await waitFor(() => expect(rate()).toHaveValue("5820"));
    expect(screen.queryByText(/after it was opened here/)).toBeNull();
    await save();
    expect(sent(1)).toEqual(expect.objectContaining({ draftId: 4, draftVersion: 3 }));
  }, 30000);

  it("on Create without the draft (DR-5): the owner's lost Save draft, a colleague's save since: nothing booked; Create mine names it", async () => {
    await typedOwnerForm();
    // Its own Save draft, its answer lost (CHECK-2's fixes, 10.3: only then is a draft under the key its own).
    server.answer = "lost after";
    fireEvent.click(saveDraftButton());
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft may be saved" })));
    Object.assign(server.drafts["50"], { version: 2, total: "31930.00", updated_by_name: "Kiran", updated_at: "2026-11-18T10:10:00Z", invoice_date: "2026-11-16" });
    await save();
    // This form never opened the draft: its own Save draft made it, and the colleague saved over it.
    const words = await screen.findByText(/^Kiran saved this draft at 3:40 pm, 18 Nov, after this bill's own Save draft: LOCAL BUYER, 16-11-2026, ₹31,930\.00\./);
    expect(server.bills).toHaveLength(0);
    fireEvent.click(within(words.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "Create mine" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(sent(1)).toEqual(expect.objectContaining({ draftId: 50, draftVersion: 2, intentKey: KEY_O }));
    expect(server.bills).toHaveLength(1);
    expect(server.drafts).toEqual({});
  }, 30000);

  it("on Save draft: Reload it or Save mine over it, which sends the answer's version; no Save as a new draft", async () => {
    await openDraft4();
    savedElsewhere({ total: "63860.00" });
    fireEvent.change(rate(), { target: { value: "6100" } });
    fireEvent.click(saveDraftButton());
    const words = await screen.findByText(/^Kiran saved this draft at 10:41 am, 22 Nov, after it was opened here: LOCAL BUYER, 16-11-2026, ₹63,860\.00\./);
    const notice = words.closest("[role=alert]") as HTMLElement;
    expect(notice).toHaveTextContent("This form holds LOCAL BUYER, 16-11-2026, ₹62,830.00.");
    expect(notice).toHaveTextContent("Reload it puts Kiran's save on the form, and the typing here goes. Save mine over it keeps this form's, and Kiran's save goes.");
    expect(screen.queryByRole("button", { name: "Save as a new draft" })).toBeNull();
    fireEvent.click(within(notice).getByRole("button", { name: "Save mine over it" }));
    expect(await screen.findByText("On the list")).toBeInTheDocument();
    expect(patch.mock.calls.at(-1)![1]).toEqual(expect.objectContaining({ version: 3, total: "62830.00" }));
    expect(Object.keys(server.drafts)).toEqual(["4"]);
  }, 30000);
});

// CHECK-2's fixes, 10.3: the draft on file is this form's own lost create only when this form sent that create and got
// no answer; a draft another place saved under the key is S5's (InvoiceForm.check2Drafts.test.tsx).
describe("S4: Save draft's already_booked, a draft on file under the key", () => {
  /** Save draft, its create's answer lost after the server made the draft (draft 50). */
  async function lostSaveDraft() {
    server.answer = "lost after";
    fireEvent.click(saveDraftButton());
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft may be saved" })));
  }

  it("at version 1 (its own lost create, W-9): saved over, one draft", async () => {
    await typedOwnerForm();
    await lostSaveDraft();
    fireEvent.click(saveDraftButton());
    expect(await screen.findByText("On the list")).toBeInTheDocument();
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch.mock.calls[0]).toEqual(["bill-drafts/50/", expect.objectContaining({ version: 1 }), expect.anything()]);
    expect(Object.keys(server.drafts)).toEqual(["50"]);
  }, 30000);

  it("at version 2 (a colleague saved it since): S5's words, nothing saved over", async () => {
    await typedOwnerForm();
    await lostSaveDraft();
    Object.assign(server.drafts["50"], { version: 2, total: "61800.00", updated_by_name: "Kiran", updated_at: "2026-11-18T10:10:00Z", invoice_date: "2026-11-16" });
    fireEvent.click(saveDraftButton());
    expect(await screen.findByText(/^Kiran saved this draft at 3:40 pm, 18 Nov, after this bill's own Save draft: LOCAL BUYER, 16-11-2026, ₹61,800\.00\./)).toBeInTheDocument();
    expect(screen.getByText(/This form holds LOCAL BUYER, \d\d-\d\d-\d{4}, ₹30,900\.00\./)).toBeInTheDocument();
    expect(patch).not.toHaveBeenCalled();
    expect(server.drafts["50"].version).toBe(2);
  }, 30000);
});

describe("P1: the opened draft gone, looked up first", () => {
  it("Save draft's 404 with a bill under the key (CK-2 A 25, S-6): D4's words, no Save as a new draft", async () => {
    await openDraft4();
    billedElsewhere(KEY_D);
    fireEvent.change(rate(), { target: { value: "6100" } });
    fireEvent.click(saveDraftButton());
    expect(await d4(/^This draft was already made into bill KGH\/2026-27\/80: ROHIT VERMA, 16-11-2026, ₹2,997\.00\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save as a new draft" })).toBeNull();
    expect(post).not.toHaveBeenCalled();
    expect(saveDraftButton()).toBeDisabled();
  }, 30000);

  it("Create's draft_gone with a bill under the key: D4's words", async () => {
    await openDraft4();
    // The bill lands under the draft's key just as this Create reaches the server: answered draft_gone.
    billedElsewhere(KEY_D);
    create.mockImplementationOnce(() => Promise.reject({ response: { status: 409, data: { error: "draft_gone", detail: "This draft is gone: someone made it into a bill or deleted it. Check the bills first." } } }));
    await save();
    expect(await d4(/^This draft was already made into bill KGH\/2026-27\/80: ROHIT VERMA, 16-11-2026, ₹2,997\.00\./)).toBeInTheDocument();
    expect(screen.queryByText(/deleted from Drafts/)).toBeNull();
    expect(createButton()).toBeDisabled();
  }, 30000);

  it("deleted (no bill under its key), then Save as a new draft: the key and -d, the form and its device copy moved to it (DR-9)", async () => {
    await openDraft4();
    delete server.drafts["4"];
    fireEvent.change(rate(), { target: { value: "6100" } });
    window.dispatchEvent(new Event("pagehide"));
    fireEvent.click(saveDraftButton());
    const words = await screen.findByText("This draft was deleted from Drafts. Save as a new draft keeps your typing.");
    expect(screen.queryByText(/Draft saved by/)).toBeNull();
    server.answer = "lost after";
    fireEvent.click(within(words.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "Save as a new draft" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const newKey = post.mock.calls[0][1].intent_key as string;
    // Derived (CHECK-2's fixes, 10.3): two forms keeping one deleted draft meet on one key.
    expect(newKey).toBe(`${KEY_D}-d`);
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft may be saved" })));
    window.dispatchEvent(new Event("pagehide"));
    // Nothing is left on the device under the old key: the copy moved with the form.
    expect(deviceCopies().map((c) => c.intentKey)).toEqual([newKey]);
    expect(deviceCopy().serverDraft).toBeUndefined();
    // Save draft again: the same new key, answered with that draft (version 1), saved over: one draft.
    fireEvent.click(saveDraftButton());
    expect(await screen.findByText("On the list")).toBeInTheDocument();
    expect(post.mock.calls[1][1]).toEqual(expect.objectContaining({ intent_key: newKey }));
    expect(Object.values(server.drafts).map((d) => d.intent_key)).toEqual([newKey]);
  }, 30000);

  // On the key's -d (CHECK-2's review, FC-10): where another place keeping the deleted draft keeps it.
  it("deleted, then Create: books it under the key's -d, without the draft", async () => {
    await openDraft4();
    delete server.drafts["4"];
    await save();
    await screen.findByText("This draft was deleted from Drafts. Save as a new draft keeps your typing.");
    await save();
    expect(sent(1)).toEqual(expect.objectContaining({ intentKey: `${KEY_D}-d` }));
    expect(sent(1).draftId).toBeUndefined();
    expect(await screen.findByText("On the list")).toBeInTheDocument();
    expect(server.bills).toHaveLength(1);
  }, 30000);

  it("not checked: couldn't be checked, Check again; nothing saved until it is", async () => {
    await openDraft4();
    delete server.drafts["4"];
    server.lookupFails = true;
    fireEvent.click(saveDraftButton());
    const words = await screen.findByText("This draft is gone, and whether it was billed couldn't be checked.");
    expect(saveDraftButton()).toBeDisabled();
    expect(createButton()).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save as a new draft" })).toBeNull();
    server.lookupFails = false;
    fireEvent.click(within(words.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("This draft was deleted from Drafts. Save as a new draft keeps your typing.")).toBeInTheDocument();
    expect(saveDraftButton()).not.toBeDisabled();
  }, 30000);
});

// The root fix's P2 removed the draft whatever its bill held. CHECK-2's review (FC-11): only when the bill holds the
// draft's typing, its lines read; else the draft opens as its form with D4's notice, and stays in Drafts.
describe("P2: a draft opened whose key has a bill", () => {
  it("another party's bill under its key: the draft opens with D4's notice, both named, Create off, and isn't removed", async () => {
    server.drafts["4"] = draft(4);
    billedElsewhere(KEY_D);
    server.drafts["4"] = draft(4);
    open([{ pathname: ADD, search: "?draft=4", state: { intentKey: KEY_D } }]);
    expect(await d4(/^This draft was already made into bill KGH\/2026-27\/80: ROHIT VERMA, 16-11-2026, ₹2,997\.00\. This form holds LOCAL BUYER, 16-11-2026, ₹61,800\.00\./)).toBeInTheDocument();
    expect(rate()).toHaveValue("6000");
    expect(createButton()).toBeDisabled();
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(del).not.toHaveBeenCalled();
    expect(server.drafts["4"]).toBeDefined();
  }, 30000);
});

describe("P5: a device copy whose typing is in Drafts (DR-13)", () => {
  it("is offered as the draft, with Open the draft, Restore and Discard, not as an unsaved draft", async () => {
    server.drafts["9"] = draft(9, { intent_key: KEY_O, version: 1, updated_at: "2026-11-18T10:10:00Z" });
    localStorage.setItem("gst_invoice_draft", JSON.stringify({ ...SALE, intentKey: KEY_O, sentAt: null, total: 61800, savedAt: "2026-11-18T10:09:00Z" }));
    open();
    const words = await screen.findByText("This typing is in Drafts: the draft for LOCAL BUYER, ₹61,800.00, saved at 3:40 pm, 18 Nov.");
    const offer = words.closest("[role=status]") as HTMLElement;
    expect(within(offer).getByRole("link", { name: "Open the draft" })).toHaveAttribute("href", "/billing/invoice/add?draft=9");
    expect(screen.queryByText(/You have an unsaved draft/)).toBeNull();
    // Restore: the same key, so Save draft is answered with that draft. The copy doesn't say it sent that create
    // (`draftSent`, CHECK-2's fixes 10.3), so the draft may be another place's on one key: named, and saved over only
    // by Save mine over it, at the version given.
    fireEvent.click(within(offer).getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(rate()).toHaveValue("6000"));
    fireEvent.click(saveDraftButton());
    const named = await screen.findByText(/^Kiran saved a draft under this bill's save key at 3:40 pm, 18 Nov: LOCAL BUYER, 16-11-2026, ₹61,800\.00\./);
    expect(patch).not.toHaveBeenCalled();
    fireEvent.click(within(named.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "Save mine over it" }));
    expect(await screen.findByText("On the list")).toBeInTheDocument();
    expect(post.mock.calls[0][1]).toEqual(expect.objectContaining({ intent_key: KEY_O }));
    expect(patch.mock.calls[0][0]).toBe("bill-drafts/9/");
    expect(patch.mock.calls[0][1]).toEqual(expect.objectContaining({ version: 1 }));
  }, 30000);

  it("no draft under its key: the offer as before", async () => {
    localStorage.setItem("gst_invoice_draft", JSON.stringify({ ...SALE, intentKey: KEY_O, sentAt: null, total: 61800, savedAt: "2026-11-18T10:09:00Z" }));
    open();
    // PR 3's offer, naming the bill (CHECK-2's C2-10).
    expect(await screen.findByText(/^A bill for LOCAL BUYER, ₹61,800\.00, typed at .+, wasn't saved\. Restore it\?$/)).toBeInTheDocument();
    expect(get.mock.calls.map((c) => String(c[0]))).toContain(`bill-drafts/?intent_key=${KEY_O}`);
  }, 30000);
});

describe("D1: a draft opened over other typing on a mounted form", () => {
  it("leaves that typing's copy on the device as a copy of its own, offered by the next Add bill", async () => {
    server.drafts["4"] = draft(4);
    const page = await typedOwnerForm();
    window.dispatchEvent(new Event("pagehide"));
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: KEY_O }));
    await act(() => page.router.navigate(`${ADD}?draft=4`));
    await opened();
    fireEvent.change(rate(), { target: { value: "6100" } });
    window.dispatchEvent(new Event("pagehide"));
    const keys = deviceCopies().map((c) => c.intentKey).sort();
    expect(keys).toEqual([KEY_D, KEY_O].sort());
    expect(deviceCopies().find((c) => c.intentKey === KEY_O)!.items[0]).toEqual(expect.objectContaining({ qty: "5", rate: "6000" }));
    page.unmount();
    open();
    expect(await screen.findByText(/more to look at after this one|wasn't saved\. Restore it\?/)).toBeInTheDocument();
  }, 30000);
});

// The scoped review's findings (notes/features/rootfix/REVIEW.md), each in its scenario.
describe("the review's fixes", () => {
  it("RF-1: D4 through Create, then a reload: the copy is never sent and kept, and the next Add bill offers it in D4's words", async () => {
    const page = await openDraft4();
    billedElsewhere(KEY_D);
    await save();
    await d4(/^This draft was already made into bill KGH\/2026-27\/80/);
    // The bill it met kept with it (§1's `onFile`, CHECK-2's fixes 10.2), in place of `billedAs`.
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: KEY_D, sentAt: null, draftKey: KEY_D, onFile: expect.objectContaining({ number: "KGH/2026-27/80" }) }));
    page.unmount();
    open();
    expect(await screen.findByText(/^Typing kept on this device isn't saved: a bill for LOCAL BUYER, ₹61,800\.00\. This draft was already made into bill KGH\/2026-27\/80: ROHIT VERMA, 16-11-2026, ₹2,997\.00\. What differs: /)).toBeInTheDocument();
    expect(screen.queryByText(/on file as first saved|Already saved/)).toBeNull();
    expect(deviceCopies()).toHaveLength(1);
  }, 30000);

  /** The owner form whose Save draft went unanswered (the draft made, v1), and then a colleague billed that draft, corrected. */
  async function lostSaveDraftThenBilled() {
    const page = await typedOwnerForm();
    server.answer = "lost after";
    fireEvent.click(saveDraftButton());
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft may be saved" })));
    billedElsewhere(KEY_O, { party_name: "LOCAL BUYER", customer_name: "LOCAL BUYER", customer: 5, total_amount: "31930.00" });
    return page;
  }
  const BILLED_O = /^This draft was already made into bill KGH\/2026-27\/80: LOCAL BUYER, 16-11-2026, ₹31,930\.00\./;

  it("RF-2 (a): the owner's Create after its lost Save draft, the draft billed elsewhere: D4, not the net", async () => {
    await lostSaveDraftThenBilled();
    await save();
    expect(await d4(BILLED_O)).toBeInTheDocument();
    expect(screen.queryByText(/^Not saved: /)).toBeNull();
    expect(createButton()).toBeDisabled();
    expect(saveDraftButton()).toBeDisabled();
  }, 30000);

  it("RF-2 (b): its Save draft again, answered already_billed: D4, the form kept, not left for the bill", async () => {
    await lostSaveDraftThenBilled();
    fireEvent.click(saveDraftButton());
    expect(await d4(BILLED_O)).toBeInTheDocument();
    expect(screen.queryByText(/^On the list/)).toBeNull();
    expect(rate()).toHaveValue("6000");
  }, 30000);

  it("RF-2 (c): the tab closed after the lost Save draft: the next Add bill offers its copy in D4's words, kept", async () => {
    const page = await lostSaveDraftThenBilled();
    window.dispatchEvent(new Event("pagehide"));
    page.unmount();
    open();
    expect(await screen.findByText(/^Typing kept on this device isn't saved: a bill for LOCAL BUYER, ₹30,900\.00\. This draft was already made into bill KGH\/2026-27\/80: LOCAL BUYER, 16-11-2026, ₹31,930\.00\. What differs: .*the total \(₹31,930\.00 on file, ₹30,900\.00 here\)/)).toBeInTheDocument();
    expect(screen.queryByText(/Already saved/)).toBeNull();
    expect(deviceCopies()).toHaveLength(1);
  }, 30000);

  // The one net went with PR 3's one rule (CHECK-2's fixes, DESIGN.md §1): a bill under the key that differs is §1's notice.
  it("RF-2: a bill under the key that isn't this form's (§1's notice), Save draft is off too", async () => {
    await typedOwnerForm();
    billedElsewhere(KEY_O);
    await save();
    expect(await screen.findByText(/^Not saved: bill \S+ is on file under this bill's save key, saved elsewhere\./)).toBeInTheDocument();
    expect(saveDraftButton()).toBeDisabled();
  }, 30000);

  it("RF-4: a draft deleted while open, restored later from its copy: Save draft keeps it under a new key", async () => {
    localStorage.setItem("gst_invoice_draft", JSON.stringify({ ...SALE, intentKey: KEY_D, draftKey: KEY_D, draftDeleted: true, sentAt: null, total: 61800, savedAt: "2026-11-22T05:00:00Z" }));
    open();
    fireEvent.click(await screen.findByRole("button", { name: /Restore/ }));
    expect(await screen.findByText("This draft was deleted from Drafts. Save as a new draft keeps your typing.")).toBeInTheDocument();
    fireEvent.click(saveDraftButton());
    expect(await screen.findByText("On the list")).toBeInTheDocument();
    // Its key and -d (CHECK-2's fixes, 10.3).
    expect(post.mock.calls[0][1].intent_key).toBe(`${KEY_D}-d`);
  }, 30000);

  it("RF-6: a billed draft opened over other typing on a mounted form leaves that typing's copy on the device", async () => {
    server.drafts["4"] = draft(4);
    billedElsewhere(KEY_D);
    server.drafts["4"] = draft(4);
    const page = await typedOwnerForm();
    window.dispatchEvent(new Event("pagehide"));
    await act(() => page.router.navigate(`${ADD}?draft=4`));
    await screen.findByText(/^This draft was already made into bill KGH\/2026-27\/80/);
    window.dispatchEvent(new Event("pagehide"));
    const kept = deviceCopies().find((c) => c.intentKey === KEY_O);
    expect(kept?.items[0]).toEqual(expect.objectContaining({ qty: "5", rate: "6000" }));
  }, 30000);

  // CHECK-2's C2-8 (the features' 10.2): "type it here" dropped D4's "if it is another sale", and followed, bill N's
  // corrected sale was billed again. D4's own New bill went with it; Save as a new bill is on D4's notice.
  it("RF-7, C2-8: Add bill while a D4 tab is open names it and its bill, and says to finish it in that tab; no \"type it here\"", async () => {
    await openDraft4();
    billedElsewhere(KEY_D);
    await save();
    await d4(/^This draft was already made into bill KGH\/2026-27\/80/);
    expect(screen.queryByRole("link", { name: "New bill" })).toBeNull();
    const second = open();
    expect(await within(second.container).findByText("A bill for LOCAL BUYER, ₹61,800.00, is open in another tab, where it isn't saved: its draft was already made into bill KGH/2026-27/80. Finish it in that tab.")).toBeInTheDocument();
    expect(within(second.container).queryByText(/type it here|Once that tab is closed/)).toBeNull();
  }, 30000);

  it("RF-8: P5's words name both when the typing changed after the lost Save draft", async () => {
    server.drafts["9"] = draft(9, { intent_key: KEY_O, version: 1 });
    localStorage.setItem("gst_invoice_draft", JSON.stringify({ ...SALE, items: [{ ...SALE.items[0], qty: "5" }], intentKey: KEY_O, sentAt: null, total: 30900, savedAt: "2026-11-18T10:20:00Z" }));
    open();
    expect(await screen.findByText("The draft for LOCAL BUYER, ₹61,800.00, saved at 3:40 pm, 18 Nov, is in Drafts. This typing holds LOCAL BUYER, 16-11-2026, ₹30,900.00.")).toBeInTheDocument();
    expect(screen.queryByText(/^This typing is in Drafts/)).toBeNull();
  }, 30000);

  it("RF-9: S4's save over its own lost create, refused 404 (the draft deleted between): P1, not the plain toast", async () => {
    await typedOwnerForm();
    // Its own create, its answer lost (draft 50): only then is it saved over (CHECK-2's fixes, 10.3).
    server.answer = "lost after";
    fireEvent.click(saveDraftButton());
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft may be saved" })));
    patch.mockImplementationOnce(async () => { delete server.drafts["50"]; throw { response: { status: 404, data: { detail: "No BillDraft matches the given query." } } }; });
    fireEvent.click(saveDraftButton());
    expect(await screen.findByText("This draft was deleted from Drafts. Save as a new draft keeps your typing.")).toBeInTheDocument();
    // Not the plain error's toast: the only "Draft not saved" is P1's own words (C4-2's review, FE-2).
    const notSaved = toast.mock.calls.map((c) => c[0] as { title?: string }).filter((t) => /^Draft not saved/.test(t.title ?? ""));
    expect(notSaved).toEqual([expect.objectContaining({ title: "Draft not saved",
      description: "This draft was deleted from Drafts. Save as a new draft keeps your typing: at the top of the form." })]);
  }, 30000);
});
