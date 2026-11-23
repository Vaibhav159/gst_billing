/**
 * CHECK-2's fixes, the features' step 1 on the drafts' side (notes/walkthrough/check2fix/DESIGN.md §10.3, §10.5, §10.8).
 * A key a choice gives is derived (`derivedKey`), so two places making one choice meet on one key: then a draft under a
 * key isn't taken for this form's own unless this form sent a Save draft create under it that got no answer
 * (`draftSentUnder`, kept in the copy as `draftSent`). S4 saves over only that, S5 says which of three it is, and a
 * Create tells the server whether a draft under its key may be its own (`draft_own`). F1-5: a draft isn't opened over
 * typing the device refuses to keep.
 *
 * The server here is billing/api/documents.py as it answers at 92cc9d6c: a key booked once; `draft_version` checked; a
 * Create without the draft taking a version-1 draft under its key unless `draft_own` is false, and refusing a later one
 * (DR-5); the draft create's `already_booked`; the PATCH's `draft_changed` with the draft on file.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import { deviceCopies, deviceCopy } from "@/test/deviceCopies";
import InvoiceForm from "./InvoiceForm";

type Draft = Record<string, unknown> & {
  id: number; version: number; intent_key: string | null; label: string; customer: number | null; invoice_date: string | null; total: string;
  updated_by_name: string; updated_at: string;
};
type Row = { id: number; invoice_number: string; invoice_date: string; party_name: string; customer_name: string; total_amount: string; customer: number };
type Sent = { intentKey?: string; draftId?: number; draftVersion?: number; draftOwn?: boolean; invoiceNumber: string; invoice_date: string; total: number; customerId: string };
type Body = Record<string, unknown> & { intent_key?: string; version?: number; total?: string; customer?: number | null };

const { get, post, patch, create, toast, server, pageGone, device } = vi.hoisted(() => {
  const server = {
    drafts: {} as Record<string, Draft>,
    bills: [] as Row[],
    billsByKey: {} as Record<string, Row>,
    // How the next create or draft create is answered: at once, lost after the server did it, never (the page refreshed
    // first), or refused (a 400, nothing done).
    answer: "now" as "now" | "lost after" | "never" | "refused",
    nextDraft: 50,
  };
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
  const changed = (d: Draft) => ({
    response: { status: 409, data: {
      error: "draft_changed", detail: `${d.updated_by_name} saved a draft under this bill's save key.`, version: d.version,
      draft: { id: d.id, version: d.version, label: d.label, customer: d.customer, invoice_date: d.invoice_date, total: d.total,
        updated_by_name: d.updated_by_name, updated_at: d.updated_at },
    } },
  });
  const lost = () => Object.assign(new Error("Request failed with status code 502"), { response: { status: 502, data: "<html>Bad Gateway</html>" } });
  const book = (sent: Sent) => {
    const key = sent.intentKey!;
    const had = server.billsByKey[key];
    if (had) return { ...had, already_booked: true, detail: `Already saved: this is bill ${had.invoice_number}. Nothing was saved twice.` };
    if (sent.draftId) {
      const named = server.drafts[sent.draftId];
      if (!named) throw { response: { status: 409, data: { error: "draft_gone", detail: "This draft is gone." } } };
      if (sent.draftVersion !== undefined && sent.draftVersion !== named.version) throw changed(named);
      delete server.drafts[sent.draftId];
    } else {
      // S1 (consume_for_bill): `draft_own` false, a draft of any version under the key is another form's (10.3); else
      // version 2 or more was saved since (DR-5); a version-1 draft goes with the bill.
      for (const d of Object.values(server.drafts)) if (d.intent_key === key && (sent.draftOwn === false || d.version > 1)) throw changed(d);
    }
    for (const [id, d] of Object.entries(server.drafts)) if (d.intent_key === key) delete server.drafts[id];
    const row = { id: 401 + server.bills.length, invoice_number: sent.invoiceNumber, invoice_date: sent.invoice_date, party_name: "LOCAL BUYER",
      customer_name: "LOCAL BUYER", total_amount: sent.total.toFixed(2), customer: Number(sent.customerId) };
    server.bills.push(row);
    server.billsByKey[key] = row;
    return row;
  };
  const answer = <T,>(made: () => T): T => {
    const how = server.answer;
    server.answer = "now";
    if (how === "refused") throw { response: { status: 400, data: { detail: "Pick a firm." } } };
    const result = made();
    if (how === "lost after") throw lost();
    if (how === "never") return new Promise(() => {}) as T;
    return result;
  };
  return {
    server,
    // The keys whose page went with its request (a refresh): this tab's own sends of them are nothing to wait for.
    pageGone: new Set<string>(),
    // A phone's width (CHECK-4's C4-2), or not.
    device: { phone: false },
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
      if (path === "bill-drafts/" && q.has("intent_key")) {
        return Promise.resolve({ data: Object.values(server.drafts).filter((d) => d.intent_key === q.get("intent_key")).map((d) => clone(d)) });
      }
      if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
      const one = path.match(/^bill-drafts\/(\d+)\/$/);
      if (one && !server.drafts[one[1]]) return Promise.reject({ response: { status: 404, data: { detail: "No BillDraft matches the given query." } } });
      if (one) return Promise.resolve({ data: clone(server.drafts[one[1]]) });
      return Promise.resolve({ data: [] });
    }),
    // The draft create: already_booked with the draft on file under its key, else a new one, Asha's.
    post: vi.fn(async (url: string, body: Body) => {
      if (url !== "bill-drafts/") return { data: {} };
      const key = body.intent_key!;
      const had = Object.values(server.drafts).find((d) => d.intent_key === key);
      return answer(() => {
        if (had) return { data: { ...clone(had), already_booked: true, detail: "Already saved: this is the draft." } };
        const id = server.nextDraft++;
        server.drafts[id] = { ...(clone(body) as Draft), id, version: 1, intent_key: key, updated_by_name: "Asha", updated_at: "2026-11-22T05:00:00Z",
          invoice_date: String(body.invoice_date ?? ""), total: String(body.total ?? "0"), label: String(body.label ?? ""), customer: body.customer ?? null };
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
    create: vi.fn(async (sent: Sent): Promise<unknown> => answer(() => book(sent))),
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post, patch, put: vi.fn(), delete: vi.fn(async () => ({})) } }));
// A refresh ends the page and its requests: in this one test page, a send of a gone page's isn't waited for.
vi.mock("@/utils/billIntent", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/utils/billIntent")>();
  return { ...real, isSending: (key: string) => !pageGone.has(key) && real.isSending(key),
    sendEnded: (key: string) => (pageGone.has(key) ? Promise.resolve() : real.sendEnded(key)) };
});
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => device.phone }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true }) }));

// Draft 4's key; the key of a plain Add bill, handed in its history entry.
const KEY_D = "0b6f3c1e-4444-4444-8444-444444444444";
const KEY_O = "0b6f3c1e-0000-4000-8000-000000000000";
const SALE = {
  form: { businessId: "1", customerId: "5", invoiceNumber: "", date: "2026-11-16", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
  items: [{ _key: "k1", productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
  numberTyped: false,
};
// Kiran's draft: 10 g at ₹6,000 for LOCAL BUYER, ₹61,800, saved at 3:40 pm, 18 Nov.
const draft = (id: number, over: Partial<Draft> = {}): Draft => ({
  id, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, label: "LOCAL BUYER", invoice_number: "", invoice_date: "2026-11-16",
  total: "61800.00", version: 2, intent_key: KEY_D, created_by_name: "Kiran", updated_by_name: "Kiran",
  created_at: "2026-11-18T10:10:00Z", updated_at: "2026-11-18T10:10:00Z", data: SALE, ...over,
});

afterEach(() => {
  // The forms go first: a form going writes its copy (CHECK-2's fixes, DESIGN.md §3.2), which mustn't reach the next test.
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  Object.assign(server, { drafts: {}, bills: [], billsByKey: {}, answer: "now", nextDraft: 50 });
  pageGone.clear();
  device.phone = false;
  get.mockClear(); post.mockClear(); patch.mockClear(); create.mockClear(); toast.mockClear();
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
async function save() {
  const calls = create.mock.calls.length;
  fireEvent.click(createButton());
  fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(calls + 1));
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
/** Save draft pressed, its create's answer lost after the server made the draft (W-9). */
async function lostSaveDraft() {
  server.answer = "lost after";
  const calls = post.mock.calls.length;
  fireEvent.click(saveDraftButton());
  await waitFor(() => expect(post).toHaveBeenCalledTimes(calls + 1));
  await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft may be saved" })));
}
const HOLDS = /This form holds LOCAL BUYER, \d\d-\d\d-\d{4}, ₹30,900\.00\.$/;

describe("S4's own check (10.3): Save draft's already_booked is saved over only when this form sent that create", () => {
  it("a version-1 draft this form never sent: S5's words, a draft under this bill's save key; nothing saved over", async () => {
    server.drafts["9"] = draft(9, { intent_key: KEY_O, version: 1 });
    await typedOwnerForm();
    fireEvent.click(saveDraftButton());
    const words = await screen.findByText(/^Kiran saved a draft under this bill's save key at 3:40 pm, 18 Nov: LOCAL BUYER, 16-11-2026, ₹61,800\.00\. /);
    expect(words).toHaveTextContent(HOLDS);
    const notice = words.closest("[role=alert]") as HTMLElement;
    expect(notice).toHaveTextContent("Reload it puts Kiran's save on the form, and the typing here goes. Save mine over it keeps this form's, and Kiran's save goes.");
    expect(within(notice).getByRole("button", { name: "Save mine over it" })).toBeInTheDocument();
    expect(patch).not.toHaveBeenCalled();
    expect(server.drafts["9"].version).toBe(1);
    expect(screen.queryByText("On the list")).toBeNull();
  }, 30000);

  it("its own create, whose answer was lost: saved over at version 1, one draft", async () => {
    await typedOwnerForm();
    await lostSaveDraft();
    fireEvent.change(rate(), { target: { value: "6100" } });
    fireEvent.click(saveDraftButton());
    expect(await screen.findByText("On the list")).toBeInTheDocument();
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch.mock.calls[0]).toEqual(["bill-drafts/50/", expect.objectContaining({ version: 1, total: "31415.00" }), expect.anything()]);
    expect(Object.keys(server.drafts)).toEqual(["50"]);
  }, 30000);

  it("its own create, saved over since by a colleague (version 2): 'after this bill's own Save draft'", async () => {
    await typedOwnerForm();
    await lostSaveDraft();
    Object.assign(server.drafts["50"], { version: 2, updated_by_name: "Kiran", updated_at: "2026-11-18T10:10:00Z", total: "61800.00" });
    fireEvent.click(saveDraftButton());
    expect(await screen.findByText(/^Kiran saved this draft at 3:40 pm, 18 Nov, after this bill's own Save draft: LOCAL BUYER, \d\d-\d\d-\d{4}, ₹61,800\.00\./)).toBeInTheDocument();
    expect(patch).not.toHaveBeenCalled();
  }, 30000);

  it("a version-2 draft this form never sent: 'a draft under this bill's save key', not 'this bill's own'", async () => {
    server.drafts["9"] = draft(9, { intent_key: KEY_O, version: 2 });
    await typedOwnerForm();
    fireEvent.click(saveDraftButton());
    expect(await screen.findByText(/^Kiran saved a draft under this bill's save key at 3:40 pm, 18 Nov: LOCAL BUYER, 16-11-2026, ₹61,800\.00\. /)).toHaveTextContent(HOLDS);
    expect(screen.queryByText(/after this bill's own Save draft/)).toBeNull();
    expect(patch).not.toHaveBeenCalled();
  }, 30000);

  it("is kept in the device copy (draftSent) and comes back with it: the restored form's Create takes its own draft", async () => {
    const page = await typedOwnerForm();
    await lostSaveDraft();
    window.dispatchEvent(new Event("pagehide"));
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: KEY_O, draftSent: KEY_O }));
    page.unmount();
    open();
    // Its typing is in Drafts (P5): offered as that draft.
    fireEvent.click(await screen.findByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(rate()).toHaveValue("6000"));
    await save();
    expect(sent(0)).toEqual(expect.objectContaining({ intentKey: KEY_O, draftOwn: true }));
    expect(await screen.findByText("On the list")).toBeInTheDocument();
    expect(server.bills).toHaveLength(1);
    expect(server.drafts).toEqual({});
  }, 30000);
});

describe("C3-5: a Save draft is marked this form's own as it is sent, so the mark outlives a refresh", () => {
  it("Save draft, a refresh before its answer (the server made the draft), Restore, Create: its own draft, one bill, the draft gone", async () => {
    const page = await typedOwnerForm();
    // The typing's own copy first, as CHECK-3 had it (the 2 s autosave): Save draft's press ends the autosave.
    await waitFor(() => expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: KEY_O })), { timeout: 5000 });
    expect(deviceCopy()).not.toHaveProperty("draftSent");
    server.answer = "never";
    fireEvent.click(saveDraftButton());
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    // Marked in the copy as it is sent, before any answer.
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: KEY_O, draftSent: KEY_O }));
    expect(Object.values(server.drafts)).toHaveLength(1);
    // The refresh: the page goes with its request, and nothing of it runs again.
    pageGone.add(KEY_O);
    window.dispatchEvent(new Event("pagehide"));
    page.unmount();
    open();
    expect(await screen.findByText(/^This typing is in Drafts: the draft for LOCAL BUYER, ₹30,900\.00/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(rate()).toHaveValue("6000"));
    await save();
    expect(sent(0)).toEqual(expect.objectContaining({ intentKey: KEY_O, draftOwn: true }));
    expect(screen.queryByText(/saved a draft under this bill's save key/)).toBeNull();
    expect(await screen.findByText("On the list")).toBeInTheDocument();
    expect(server.bills).toHaveLength(1);
    expect(server.drafts).toEqual({});
  }, 30000);

  it("a Save draft refused (nothing made): the mark is put back, in the form and its copy, and Create sends false", async () => {
    await typedOwnerForm();
    server.answer = "refused";
    fireEvent.click(saveDraftButton());
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringMatching(/^Draft not saved/) })));
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: KEY_O }));
    expect(deviceCopy()).not.toHaveProperty("draftSent");
    await save();
    expect(sent(0)).toEqual(expect.objectContaining({ intentKey: KEY_O, draftOwn: false }));
  }, 30000);

  it("a draft under its key that isn't its own (S5): its copy no longer says it sent one", async () => {
    server.drafts["9"] = draft(9, { intent_key: KEY_O, version: 1 });
    await typedOwnerForm();
    fireEvent.click(saveDraftButton());
    expect(await screen.findByText(/^Kiran saved a draft under this bill's save key/)).toBeInTheDocument();
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: KEY_O }));
    expect(deviceCopy()).not.toHaveProperty("draftSent");
  }, 30000);
});

describe("C3-6's A sdb: another tab names a Save draft in the air truly", () => {
  // The other tab is another page: this one's sends aren't its own (pageGone), as in a real second tab.
  it("Back while Save draft is on its way, then Add bill in another tab: 'being saved as a draft', not 'offered here once closed'", async () => {
    const page = await typedOwnerForm();
    server.answer = "never";
    fireEvent.click(saveDraftButton());
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    page.unmount();
    pageGone.add(KEY_O);
    open();
    expect(await screen.findByText("A bill for LOCAL BUYER, ₹30,900.00, is being saved as a draft in another tab of this browser. Once saved, it is in Drafts.")).toBeInTheDocument();
    expect(screen.queryByText(/Once that tab is closed, Add bill offers it here/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Restore/ })).toBeNull();
  }, 30000);

  it("its answer lost, the form still open: 'its Save draft got no answer: finish it there'", async () => {
    await typedOwnerForm();
    await lostSaveDraft();
    pageGone.add(KEY_O);
    open();
    expect(await screen.findByText("A bill for LOCAL BUYER, ₹30,900.00, is open in another tab, where its Save draft got no answer: finish it there.")).toBeInTheDocument();
  }, 30000);
});

describe("draft_own on Create (10.3, S1)", () => {
  it("a form that sent no Save draft under its key sends false: a draft there is S5's at Create, named; Create mine books it with the draft", async () => {
    // Another place's Save draft under this key (two places on one derived key).
    server.drafts["9"] = draft(9, { intent_key: KEY_O, version: 1 });
    await typedOwnerForm();
    await save();
    expect(sent(0)).toEqual(expect.objectContaining({ intentKey: KEY_O, draftOwn: false }));
    expect(sent(0).draftId).toBeUndefined();
    const words = await screen.findByText(/^Kiran saved a draft under this bill's save key at 3:40 pm, 18 Nov: LOCAL BUYER, 16-11-2026, ₹61,800\.00\. /);
    expect(words).toHaveTextContent(HOLDS);
    const notice = words.closest("[role=alert]") as HTMLElement;
    expect(notice).toHaveTextContent("Create mine books this form's bill, and Kiran's save goes.");
    expect(server.bills).toHaveLength(0);
    fireEvent.click(within(notice).getByRole("button", { name: "Create mine" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(sent(1)).toEqual(expect.objectContaining({ intentKey: KEY_O, draftId: 9, draftVersion: 1 }));
    expect(sent(1)).not.toHaveProperty("draftOwn");
    expect(await screen.findByText("On the list")).toBeInTheDocument();
    expect(server.bills).toHaveLength(1);
    expect(server.drafts).toEqual({});
  }, 30000);

  it("after its own Save draft went unanswered, sends true: the draft goes with the bill (W-9)", async () => {
    await typedOwnerForm();
    await lostSaveDraft();
    await save();
    expect(sent(0)).toEqual(expect.objectContaining({ intentKey: KEY_O, draftOwn: true }));
    expect(await screen.findByText("On the list")).toBeInTheDocument();
    expect(server.drafts).toEqual({});
  }, 30000);

  it("sends none with the draft it is made from", async () => {
    server.drafts["4"] = draft(4);
    open([{ pathname: ADD, search: "?draft=4", state: { intentKey: KEY_D } }]);
    await waitFor(() => expect(screen.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,"));
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
    await save();
    expect(sent(0)).toEqual(expect.objectContaining({ draftId: 4, draftVersion: 2 }));
    expect(sent(0)).not.toHaveProperty("draftOwn");
  }, 30000);
});

describe("P1's Save as a new draft is derivedKey(old, \"d\") (10.3, F2-3)", () => {
  /** Draft 4 open on a form, deleted meanwhile; its Save draft says so (P1). */
  async function deletedOn(scope: ReturnType<typeof within>) {
    fireEvent.click(scope.getAllByRole("button", { name: /^Save draft$/ })[0]);
    return scope.findByText("This draft was deleted from Drafts. Save as a new draft keeps your typing.");
  }

  it("the new draft goes under the deleted draft's key and -d", async () => {
    server.drafts["4"] = draft(4);
    const page = open([{ pathname: ADD, search: "?draft=4", state: { intentKey: KEY_D } }]);
    const here = within(page.container);
    await waitFor(() => expect(here.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,"));
    delete server.drafts["4"];
    const words = await deletedOn(here);
    fireEvent.click(within(words.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "Save as a new draft" }));
    expect(await screen.findByText("On the list")).toBeInTheDocument();
    expect(post.mock.calls[0][1]).toEqual(expect.objectContaining({ intent_key: `${KEY_D}-d` }));
  }, 30000);

  it("deleted in two places, both keep it as a new draft: they meet on one key, and the second is told of the first's, not saved over it", async () => {
    server.drafts["4"] = draft(4);
    const tabA = open([{ pathname: ADD, search: "?draft=4", state: { intentKey: KEY_D } }]);
    const tabB = open([{ pathname: ADD, search: "?draft=4", state: { intentKey: KEY_D } }]);
    const inA = within(tabA.container), inB = within(tabB.container);
    await waitFor(() => expect(inA.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,"));
    await waitFor(() => expect(inB.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,"));
    delete server.drafts["4"];
    const goneA = await deletedOn(inA);
    // B's typing: the rate corrected (₹63,860).
    fireEvent.change(inB.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6200" } });
    const goneB = await deletedOn(inB);
    fireEvent.click(within(goneA.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "Save as a new draft" }));
    expect(await inA.findByText("On the list")).toBeInTheDocument();
    fireEvent.click(within(goneB.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "Save as a new draft" }));
    const words = await inB.findByText(/^Asha saved a draft under this bill's save key at 10:30 am, 22 Nov: LOCAL BUYER, 16-11-2026, ₹61,800\.00\. /);
    expect(words).toHaveTextContent("This form holds LOCAL BUYER, 16-11-2026, ₹63,860.00.");
    expect(post.mock.calls.map((c) => (c[1] as Body).intent_key)).toEqual([`${KEY_D}-d`, `${KEY_D}-d`]);
    // Only the two saves over draft 4 that found it deleted: nothing saved over the first's new draft.
    expect(patch.mock.calls.map((c) => c[0])).toEqual(["bill-drafts/4/", "bill-drafts/4/"]);
    expect(Object.values(server.drafts).map((d) => [d.intent_key, d.total])).toEqual([[`${KEY_D}-d`, "61800.00"]]);
  }, 30000);
});

describe("F1-5 (10.5): a draft opened over typing the device refuses to keep", () => {
  it("isn't opened over it: the typing, its key and its copy stay, ?draft= goes, and the notice offers the draft in a new tab", async () => {
    server.drafts["4"] = draft(4);
    const page = await typedOwnerForm();
    window.dispatchEvent(new Event("pagehide"));
    const own = deviceCopies();
    expect(own.map((c) => c.intentKey)).toEqual([KEY_O]);
    // The device full from here: no new copy lands.
    const setItem = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name: string, value: string) {
      if (name.startsWith("gst_invoice_draft:")) throw new DOMException("full", "QuotaExceededError");
      return setItem.call(this, name, value);
    });
    try {
      await act(() => page.router.navigate(`${ADD}?draft=4`));
      const words = await screen.findByText("This device's storage is full: save or discard this bill first, or open the draft in a new tab.");
      const openIt = within(words.closest("[role=alert]") as HTMLElement).getByRole("link", { name: "Open the draft" });
      expect(openIt).toHaveAttribute("href", "/billing/invoice/add?draft=4");
      expect(openIt).toHaveAttribute("target", "_blank");
      expect(screen.queryByText(/Draft saved by/)).toBeNull();
      expect(screen.getByRole("textbox", { name: "Quantity, line 1" })).toHaveValue("5");
      expect(page.router.state.location.search).toBe("");
      expect(deviceCopies()).toEqual(own);
    } finally {
      full.mockRestore();
    }
    await save();
    expect(sent(0)).toEqual(expect.objectContaining({ intentKey: KEY_O, total: 30900 }));
    expect(sent(0).draftId).toBeUndefined();
  }, 30000);
});

// CHECK-2's scoped review (notes/features/check2fix/REVIEW.md): the drafts' fixes.
describe("CHECK-2's review: drafts", () => {
  /** Draft 4 open on a form, deleted meanwhile; its Save draft says so (P1). */
  async function deletedOn(scope: ReturnType<typeof within>) {
    fireEvent.click(scope.getAllByRole("button", { name: /^Save draft$/ })[0]);
    return scope.findByText("This draft was deleted from Drafts. Save as a new draft keeps your typing.");
  }
  const draftTab = async () => {
    const page = open([{ pathname: ADD, search: "?draft=4", state: { intentKey: KEY_D } }]);
    const t = within(page.container);
    await waitFor(() => expect(t.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,"));
    await waitFor(() => expect(t.getByDisplayValue("KGH/2026-27/22")).toBeInTheDocument());
    return { page, t };
  };

  it("FC-10: deleted in two places, one keeps it as a new draft and the other Creates: both on K-d, and the Create is told of the draft, nothing booked", async () => {
    server.drafts["4"] = draft(4);
    const a = await draftTab();
    const b = await draftTab();
    delete server.drafts["4"];
    const goneA = await deletedOn(a.t);
    fireEvent.click(within(goneA.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "Save as a new draft" }));
    expect(await a.t.findByText("On the list")).toBeInTheDocument();
    // B: Create finds the draft gone (draft_gone): deleted, the form on K-d; Create again meets A's new draft there.
    fireEvent.click(b.t.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
    await b.t.findByText("This draft was deleted from Drafts. Save as a new draft keeps your typing.");
    fireEvent.click(b.t.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
    expect(await b.t.findByText(/^Asha saved a draft under this bill's save key at 10:30 am, 22 Nov: LOCAL BUYER, 16-11-2026, ₹61,800\.00\./)).toBeInTheDocument();
    expect(create.mock.calls.map((c) => [(c[0] as Sent).intentKey, (c[0] as Sent).draftId, (c[0] as Sent).draftOwn]))
      .toEqual([[KEY_D, 4, undefined], [`${KEY_D}-d`, undefined, false]]);
    expect(server.bills).toEqual([]);
    expect(Object.values(server.drafts).map((d) => d.intent_key)).toEqual([`${KEY_D}-d`]);
  }, 30000);

  it("FC-10: while a send under the deleted draft's key is unanswered, Save as a new draft is off and the form stays on the key", async () => {
    server.drafts["4"] = draft(4);
    const { t } = await draftTab();
    delete server.drafts["4"];
    // A Create that never reached an answer: it may be the bill.
    create.mockRejectedValueOnce(Object.assign(new Error("timeout of 45000ms exceeded"), { code: "ECONNABORTED" }));
    fireEvent.click(t.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
    await screen.findByText("It isn't on file yet. Save it again when ready: it can't be saved twice.");
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    const gone = await deletedOn(t);
    const keep = within(gone.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "Save as a new draft" });
    expect(keep).toBeDisabled();
    fireEvent.click(keep);
    expect(post).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("pagehide"));
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: KEY_D, sentAt: expect.any(String) }));
  }, 30000);

  it("FC-9: a draft opened over typing when only the device's storage refuses it (kept in this tab only): not opened, as F1-5", async () => {
    server.drafts["4"] = draft(4);
    const page = await typedOwnerForm();
    window.dispatchEvent(new Event("pagehide"));
    const setItem = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name: string, value: string) {
      if (this === window.localStorage && name.startsWith("gst_invoice_draft:")) throw new DOMException("full", "QuotaExceededError");
      return setItem.call(this, name, value);
    });
    try {
      await act(() => page.router.navigate(`${ADD}?draft=4`));
      expect(await screen.findByText("This device's storage is full: save or discard this bill first, or open the draft in a new tab.")).toBeInTheDocument();
      expect(screen.queryByText(/Draft saved by/)).toBeNull();
      expect(screen.getByRole("textbox", { name: "Quantity, line 1" })).toHaveValue("5");
      // No copy of the typing left in a slot no form holds, in this tab's storage.
      const inTab: string[] = [];
      for (let i = 0; i < sessionStorage.length; i++) if (sessionStorage.key(i)!.startsWith("gst_invoice_draft:")) inTab.push(sessionStorage.key(i)!);
      expect(inTab).toEqual([]);
    } finally {
      full.mockRestore();
    }
  }, 30000);
});

// The scoped review of CHECK-3's fixes (notes/features/check3fix/REVIEW.md), the drafts' four.
describe("the scoped review's FD-1: on a key two places share, a draft is this form's own only when it holds what its create sent", () => {
  const KEY_DD = `${KEY_D}-d`;
  /** Draft 4 open on a form, deleted meanwhile; its Save draft says so (P1). */
  const deletedHere = async (scope: ReturnType<typeof within>) => {
    fireEvent.click(scope.getAllByRole("button", { name: /^Save draft$/ })[0]);
    return scope.findByText("This draft was deleted from Drafts. Save as a new draft keeps your typing.");
  };
  const keepNewDraft = (words: HTMLElement) =>
    fireEvent.click(within(words.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "Save as a new draft" }));
  /**
   * Draft 4 open in A and B, deleted; A keeps its typing as a new draft (K-d, ₹61,800); B, its rate corrected (₹63,860),
   * keeps it too, and its create meets A's draft (already_booked), the answer as `how` says.
   */
  async function twoOnOneKey(how: "never" | "lost after") {
    server.drafts["4"] = draft(4);
    const tabA = open([{ pathname: ADD, search: "?draft=4", state: { intentKey: KEY_D } }]);
    const tabB = open([{ pathname: ADD, search: "?draft=4", state: { intentKey: KEY_D } }]);
    const inA = within(tabA.container), inB = within(tabB.container);
    await waitFor(() => expect(inA.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,"));
    await waitFor(() => expect(inB.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,"));
    delete server.drafts["4"];
    const goneA = await deletedHere(inA);
    fireEvent.change(inB.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6200" } });
    const goneB = await deletedHere(inB);
    keepNewDraft(goneA);
    expect(await inA.findByText("On the list")).toBeInTheDocument();
    const aDraft = Object.values(server.drafts)[0];
    server.answer = how;
    keepNewDraft(goneB);
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    return { tabB, inB, aDraft };
  }
  const refreshB = (tabB: { unmount: () => void }) => {
    pageGone.add(KEY_DD);
    window.dispatchEvent(new Event("pagehide"));
    tabB.unmount();
    cleanup();
  };

  it("B refreshed before its create's answer, restored and Created: not its own (draft_own false), S5 names A's draft, nothing booked", async () => {
    const { tabB, aDraft } = await twoOnOneKey("never");
    refreshB(tabB);
    open();
    fireEvent.click(await screen.findByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(rate()).toHaveValue("6200"));
    await save();
    expect(sent(0)).toEqual(expect.objectContaining({ intentKey: KEY_DD, draftOwn: false }));
    expect(await screen.findByText(/saved a draft under this bill's save key/)).toBeInTheDocument();
    expect(server.bills).toHaveLength(0);
    expect(server.drafts[String(aDraft.id)]).toEqual(expect.objectContaining({ total: "61800.00", version: 1 }));
  }, 30000);

  it("restored and Save draft again: S5 names A's draft, which isn't saved over", async () => {
    const { tabB, aDraft } = await twoOnOneKey("never");
    refreshB(tabB);
    open();
    fireEvent.click(await screen.findByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(rate()).toHaveValue("6200"));
    // The two Save drafts over the deleted draft 4 (each tab's P1) are the setup's.
    const patched = patch.mock.calls.length;
    fireEvent.click(saveDraftButton());
    expect(await screen.findByText(/saved a draft under this bill's save key/)).toBeInTheDocument();
    expect(patch).toHaveBeenCalledTimes(patched);
    expect(server.drafts[String(aDraft.id)]).toEqual(expect.objectContaining({ total: "61800.00", version: 1 }));
  }, 30000);

  it("its answer lost on the page (502), then Create: the draft under the key is asked first; not its own, S5 names it", async () => {
    const { inB, aDraft } = await twoOnOneKey("lost after");
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft may be saved" })));
    fireEvent.click(inB.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(sent(0)).toEqual(expect.objectContaining({ intentKey: KEY_DD, draftOwn: false }));
    expect(await screen.findByText(/saved a draft under this bill's save key/)).toBeInTheDocument();
    expect(server.drafts[String(aDraft.id)]).toEqual(expect.objectContaining({ total: "61800.00" }));
  }, 30000);
});

describe("the scoped review's FD-5, FD-6, FD-8: the drafts' marks say what is so", () => {
  it("FD-5: Back while an opened draft's Save draft (a save over it) is on its way: another tab says it is being saved as a draft", async () => {
    server.drafts["4"] = draft(4);
    const page = open([{ pathname: ADD, search: "?draft=4", state: { intentKey: KEY_D } }]);
    await waitFor(() => expect(screen.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,"));
    fireEvent.change(rate(), { target: { value: "6100" } });
    patch.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.click(saveDraftButton());
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    page.unmount();
    pageGone.add(KEY_D);
    open();
    expect(await screen.findByText("A bill for LOCAL BUYER, ₹62,830.00, is being saved as a draft in another tab of this browser. Once saved, it is in Drafts.")).toBeInTheDocument();
  }, 30000);

  it("FD-6: a plain bill's own Create on file, then a Save draft cut off by a refresh: offered in a bill's words, not D4's", async () => {
    const real = get.getMockImplementation()!;
    let failLookup = 1;
    get.mockImplementation(((url: string) => {
      if (url.startsWith("invoices/?") && url.includes("intent_key") && failLookup > 0) { failLookup -= 1; return Promise.reject(new Error("Network Error")); }
      const one = url.match(/^invoices\/(\d+)\/$/);
      const row = one && server.bills.find((b) => String(b.id) === one[1]);
      if (row) return Promise.resolve({ data: { ...row, business: 1, type_of_invoice: "OUTWARD", payment_mode: "", place_of_supply: "08",
        is_igst_applicable: false, line_items: [{ product_name: "Gold Ornaments 22K", hsn_code: "711319", unit: "gms", quantity: "5.000", rate: "6000.000", gst_tax_rate: "0.0300" }] } });
      return real(url);
    }) as never);
    try {
      const page = await typedOwnerForm();
      server.answer = "lost after";
      await save();
      await waitFor(() => expect(server.bills).toHaveLength(1));
      await screen.findByText(/couldn't be checked just now/i);
      fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
      fireEvent.change(rate(), { target: { value: "6100" } });
      post.mockImplementationOnce(() => new Promise(() => {}));
      fireEvent.click(saveDraftButton());
      await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
      pageGone.add(KEY_O);
      window.dispatchEvent(new Event("pagehide"));
      page.unmount();
      open();
      const said = await screen.findByText(/^Typing kept on this device isn't saved:|isn't what is on file under its save key/);
      expect(said).not.toHaveTextContent(/This draft was already made/);
      fireEvent.click(await screen.findByRole("button", { name: /Restore/ }));
      expect(await screen.findByText(/is on file under this bill's save key/)).toBeInTheDocument();
      expect(screen.queryByText(/under this draft's save key/)).toBeNull();
    } finally {
      get.mockImplementation(real);
    }
  }, 30000);

  it("FD-8: a copy restored after a refresh mid-Save-draft: another tab says its Save draft got no answer, not that it is being saved", async () => {
    const page = await typedOwnerForm();
    server.answer = "never";
    fireEvent.click(saveDraftButton());
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    pageGone.add(KEY_O);
    window.dispatchEvent(new Event("pagehide"));
    page.unmount();
    const restored = open();
    fireEvent.click(await within(restored.container).findByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(within(restored.container).getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("6000"));
    expect(deviceCopy()).not.toHaveProperty("draftSendingAt");
    const other = open();
    expect(await within(other.container).findByText("A bill for LOCAL BUYER, ₹30,900.00, is open in another tab, where its Save draft got no answer: finish it there.")).toBeInTheDocument();
  }, 30000);
});

// CHECK-4's C4-2 (A pdc, pdc2): on a phone, Confirm & Save on a draft someone saved over elsewhere closed the review on
// the middle of the form and said nothing; the notice was 900–1,200 px above.
describe("C4-2: a draft saved over elsewhere, then Create on a phone: the notice is brought into view, and a toast says it", () => {
  it("the review closes, a toast says the bill wasn't saved, the notice is scrolled to; a second Create the same", async () => {
    device.phone = true;
    const seen: Array<{ el: Element; how: unknown }> = [];
    const was = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, how?: unknown) { seen.push({ el: this, how }); };
    try {
      server.drafts["4"] = draft(4);
      open([{ pathname: ADD, search: "?draft=4", state: { intentKey: KEY_D } }]);
      await waitFor(() => expect(screen.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,"));
      await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
      // The laptop saves the draft over (the rate corrected), after it was opened here.
      Object.assign(server.drafts["4"], { version: 3, total: "62830.00", updated_by_name: "Asha", updated_at: "2026-11-23T15:33:00Z" });
      // The phone corrects the weight, Create, Confirm & Save.
      fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "11" } });
      const press = async () => {
        const calls = create.mock.calls.length;
        fireEvent.click(screen.getByRole("button", { name: /^\s*Create$/ }));
        fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
        await waitFor(() => expect(create).toHaveBeenCalledTimes(calls + 1));
      };
      const seenNotice = () => seen.filter(({ el, how }) => /after it was opened here/.test(el.textContent ?? "") && (how as { block?: string })?.block === "nearest"
        && /5rem/.test((el as HTMLElement).style.scrollMarginTop) && /9rem/.test((el as HTMLElement).style.scrollMarginBottom)).length;
      await press();
      expect(await screen.findByText(/after it was opened here/)).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByRole("dialog", { name: /Review/ })).toBeNull());
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill not saved", variant: "destructive",
        description: expect.stringMatching(/after it was opened here.* Reload it or Create mine: at the top of the form\.$/) }));
      await waitFor(() => expect(seenNotice()).toBe(1));
      expect(server.bills).toHaveLength(0);
      // A second Create: the same answer, said and shown again.
      await press();
      await waitFor(() => expect(toast.mock.calls.filter(([t]) => (t as { title?: string }).title === "Bill not saved")).toHaveLength(2));
      await waitFor(() => expect(seenNotice()).toBe(2));
      expect(server.bills).toHaveLength(0);
    } finally {
      Element.prototype.scrollIntoView = was;
    }
  }, 30000);
});


// The scoped review of C4-2 (notes/features/check4fix/REVIEW.md): FE-1 to FE-5.
describe("C4-2's review: the toast follows its notice, a deleted draft is said too, and the scroll is once per answer", () => {
  const seen: Array<{ el: Element; how: unknown }> = [];
  let was: typeof Element.prototype.scrollIntoView;
  const dismissed: string[] = [];
  beforeEach(() => {
    device.phone = true;
    seen.length = 0;
    dismissed.length = 0;
    was = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, how?: unknown) { seen.push({ el: this, how }); };
    // Each toast with a handle that says when it was dismissed, by its title and turn.
    let n = 0;
    toast.mockImplementation((t: { title?: string }) => { const id = `${t.title} #${++n}`; return { id, dismiss: () => dismissed.push(id) }; });
  });
  afterEach(() => {
    Element.prototype.scrollIntoView = was;
    toast.mockReset();
  });
  const scrolledTo = (words: RegExp) => seen.filter(({ el, how }) => words.test(el.textContent ?? "") && (how as { block?: string })?.block === "nearest").length;
  /** Draft 4 opened on the phone; `meanwhile` happens elsewhere; then the weight corrected. */
  async function openedThen(meanwhile: () => void) {
    server.drafts["4"] = draft(4);
    open([{ pathname: ADD, search: "?draft=4", state: { intentKey: KEY_D } }]);
    await waitFor(() => expect(screen.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,"));
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
    meanwhile();
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "11" } });
  }
  const savedOver = (over: Partial<Draft> = {}) => () => Object.assign(server.drafts["4"], { version: 3, total: "62830.00", updated_by_name: "Asha", updated_at: "2026-11-23T15:33:00Z", ...over });
  async function pressCreate() {
    const calls = create.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: /^\s*Create$/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(calls + 1));
  }
  const notSaved = () => toast.mock.calls.filter(([t]) => /not saved$/.test((t as { title?: string }).title ?? ""));

  it("FE-1: a second Create's toast replaces the first; Reload it takes it away", async () => {
    await openedThen(savedOver());
    await pressCreate();
    await screen.findByText(/after it was opened here/);
    await pressCreate();
    await waitFor(() => expect(notSaved()).toHaveLength(2));
    expect(dismissed).toEqual(["Bill not saved #1"]);
    fireEvent.click(screen.getByRole("button", { name: "Reload it" }));
    await waitFor(() => expect(dismissed).toEqual(["Bill not saved #1", "Bill not saved #2"]));
  }, 30000);

  it("FE-1: Create mine books the bill, and the toast goes with the form", async () => {
    await openedThen(savedOver());
    await pressCreate();
    await screen.findByText(/after it was opened here/);
    fireEvent.click(screen.getByRole("button", { name: "Create mine" }));
    expect(await screen.findByText(/^Landed on \/billing\/invoice\/401/)).toBeInTheDocument();
    expect(server.bills).toHaveLength(1);
    expect(dismissed).toContain("Bill not saved #1");
  }, 30000);

  it("FE-2: the draft deleted elsewhere, then Create on a phone: said in a toast, and the notice brought into view", async () => {
    await openedThen(() => { delete server.drafts["4"]; });
    await pressCreate();
    expect(await screen.findByText("This draft was deleted from Drafts. Save as a new draft keeps your typing.")).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill not saved", variant: "destructive",
      description: "This draft was deleted from Drafts. Save as a new draft keeps your typing: at the top of the form." }));
    await waitFor(() => expect(scrolledTo(/This draft was deleted from Drafts/)).toBe(1));
    expect(server.bills).toHaveLength(0);
  }, 30000);

  it("FE-3: the review opened and closed again with the notice up doesn't scroll to it again", async () => {
    await openedThen(savedOver());
    await pressCreate();
    await waitFor(() => expect(scrolledTo(/after it was opened here/)).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: /^\s*Create$/ }));
    fireEvent.click((await screen.findAllByRole("button", { name: "Go back" }))[0]);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Confirm & Save" })).toBeNull());
    expect(scrolledTo(/after it was opened here/)).toBe(1);
  }, 30000);

  it("FE-4, FE-5: Save draft over a draft saved since, another date there: 'Draft not saved', its three ways, the notice in view", async () => {
    await openedThen(savedOver({ invoice_date: "2026-11-17" }));
    fireEvent.click(saveDraftButton());
    expect(await screen.findByText(/after it was opened here/)).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft not saved",
      description: expect.stringMatching(/ Reload it, Save mine over it or Open draft: at the top of the form\.$/) }));
    await waitFor(() => expect(scrolledTo(/after it was opened here/)).toBe(1));
  }, 30000);
});
