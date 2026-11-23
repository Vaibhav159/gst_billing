/**
 * CHECK-2's fixes, the features' step 2 (notes/walkthrough/check2fix/DESIGN.md §10.1, 10.2, 10.7 and 10.8): D4 on PR 3's
 * one rule. A saved draft's key is on every form opened from the draft, so a bill under it is never taken for the form's
 * own. A draft's form meets it through `billUnderKey` at every door, as any form does:
 * - it holds the typing: "Already saved", the copy goes, and bill N opens;
 * - it doesn't (`holdsTyping`): D4, §1's notice in D4's words. Nothing is dropped or booked, Create and Save draft are
 *   off, and the copy is kept with `onFile` and `draftKey`. The headline goes by whether a send of this form went
 *   unanswered (DR2-3), and the ways by whether the party and date are bill N's (DR2-4).
 * C2-2 (a lost answer's look-up took another place's bill for the form's own), C2-7 (D4's Restore brought back typing
 * that could never be saved) and C2-8 (the busy line said "type it here") are each a test here, with 10.7's rows on three
 * forms, without Web Locks, and DR2-11 (Save draft held until it ends).
 *
 * The server here is billing/api/documents.py as it answers: a key booked once, every draft under it going with its
 * bill; a bill stored whole (DR2-2), its list row without lines; the draft create's `already_billed`.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import { deviceCopies, deviceCopy } from "@/test/deviceCopies";
import { heldCopies } from "@/utils/billCopies";
import InvoiceForm from "./InvoiceForm";

type Line = { quantity: string; rate: string; gst_tax_rate: string; product_name?: string; hsn_code?: string; unit?: string };
type Row = { id: number; invoice_number: string; invoice_date: string; party_name: string; customer_name: string; total_amount: string; customer: number;
  business: number; type_of_invoice: string; payment_mode: string; place_of_supply: string; is_igst_applicable: boolean; line_items: Line[] };
type Sent = { intentKey?: string; draftId?: number; draftVersion?: number; invoiceNumber: string; invoice_date: string; total: number; customerId: string;
  businessId?: string; type?: string; paymentMode?: string; placeOfSupply?: string; isIGST?: boolean; items?: { qty: number; rate: number; gstRate: number; productName?: string; hsn?: string; unit?: string }[] };
type Draft = Record<string, unknown> & { id: number; version: number; intent_key: string | null; label: string };
type Body = Record<string, unknown> & { intent_key?: string; version?: number };
// How a create is answered: at once; lost after the server did its work (a 502); or held until the test gives it.
type How = "now" | "lost after" | "held";

const { get, post, patch, create, toast, server } = vi.hoisted(() => {
  const server = {
    drafts: {} as Record<string, Draft>,
    bills: [] as Row[],
    billsByKey: {} as Record<string, Row>,
    answers: [] as How[],
    held: [] as Array<() => void>,
    lookupFails: 0,
    // Save draft's create held until the test gives it, the server's work done then.
    draftHeld: false,
    nextDraft: 50,
  };
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
  const lost = () => Object.assign(new Error("Request failed with status code 502"), { response: { status: 502, data: "<html>Bad Gateway</html>" } });
  const book = (sent: Sent) => {
    const key = sent.intentKey!;
    const had = server.billsByKey[key];
    if (had) {
      for (const [id, d] of Object.entries(server.drafts)) if (d.intent_key === key) delete server.drafts[id];
      return { ...clone(had), already_booked: true, detail: `Already saved: this is bill ${had.invoice_number}. Nothing was saved twice.` };
    }
    if (sent.draftId && !server.drafts[sent.draftId]) {
      throw { response: { status: 409, data: { error: "draft_gone", detail: "This draft is gone: someone made it into a bill or deleted it. Check the bills first." } } };
    }
    for (const [id, d] of Object.entries(server.drafts)) if (d.intent_key === key) delete server.drafts[id];
    // As the server stores it: the firm, kind, payment, place, heads and lines too (CHECK-2's fixes, DR2-2).
    const row: Row = { id: 401 + server.bills.length, invoice_number: sent.invoiceNumber, invoice_date: sent.invoice_date, party_name: "LOCAL BUYER",
      customer_name: "LOCAL BUYER", total_amount: sent.total.toFixed(2), customer: Number(sent.customerId), business: Number(sent.businessId),
      type_of_invoice: String(sent.type ?? "OUTWARD").toLowerCase(), payment_mode: sent.paymentMode ?? "", place_of_supply: sent.placeOfSupply ?? "",
      is_igst_applicable: !!sent.isIGST,
      line_items: (sent.items ?? []).map((it) => ({ product_name: it.productName || "Item", hsn_code: it.hsn || "", unit: it.unit, quantity: Number(it.qty).toFixed(3), rate: Number(it.rate).toFixed(3), gst_tax_rate: (it.gstRate / 100).toFixed(4) })) };
    server.bills.push(row);
    server.billsByKey[key] = row;
    return clone(row);
  };
  const makeDraft = (body: Body) => {
    const key = body.intent_key!;
    const bill = server.billsByKey[key];
    if (bill) {
      throw { response: { status: 409, data: { error: "already_billed", detail: `Already saved: this is bill ${bill.invoice_number}. The draft wasn't kept.`,
        bill: { id: bill.id, invoice_number: bill.invoice_number, invoice_date: bill.invoice_date, party: bill.party_name, customer: bill.customer,
          total_amount: bill.total_amount } } } };
    }
    const had = Object.values(server.drafts).find((d) => d.intent_key === key);
    if (had) return { data: { ...clone(had), already_booked: true, detail: "Already saved: this is the draft." } };
    const id = server.nextDraft++;
    server.drafts[id] = { ...(clone(body) as Draft), id, version: 1, intent_key: key, updated_by_name: "Asha", updated_at: "2026-11-22T05:00:00Z",
      label: String(body.label ?? "") };
    return { data: clone(server.drafts[id]) };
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
        if (server.lookupFails > 0) {
          server.lookupFails -= 1;
          return Promise.reject(Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" }));
        }
        // The list's row: no lines (the bill's own page has them).
        const row = server.billsByKey[q.get("intent_key")!];
        const listed = row ? (({ line_items: _lines, ...rest }) => rest)(row) : undefined;
        return Promise.resolve({ data: { count: row ? 1 : 0, results: listed ? [listed] : [] } });
      }
      const own = /^invoices\/(\d+)\/$/.exec(path);
      if (own) {
        const row = server.bills.find((b) => String(b.id) === own[1]);
        return row ? Promise.resolve({ data: clone(row) }) : Promise.reject({ response: { status: 404 } });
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
    post: vi.fn(async (url: string, body: Body) => {
      if (url !== "bill-drafts/") return { data: {} };
      if (server.draftHeld) return new Promise((resolve, reject) => server.held.push(() => { try { resolve(makeDraft(body)); } catch (e) { reject(e); } }));
      return makeDraft(body);
    }),
    patch: vi.fn(async (url: string, body: Body) => {
      const draft = server.drafts[url.match(/^bill-drafts\/(\d+)\/$/)![1]];
      if (!draft) throw { response: { status: 404, data: { detail: "No BillDraft matches the given query." } } };
      Object.assign(draft, clone(body), { version: draft.version + 1, updated_by_name: "Asha" });
      return { data: clone(draft) };
    }),
    create: vi.fn(async (sent: Sent): Promise<unknown> => {
      const how = server.answers.shift() ?? "now";
      if (how === "held") return new Promise((resolve, reject) => server.held.push(() => { try { resolve(book(sent)); } catch (e) { reject(e); } }));
      const reply = book(sent);
      if (how === "lost after") throw lost();
      return reply;
    }),
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }, { id: "13", name: "ROHIT VERMA", gst_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post, patch, put: vi.fn(), delete: vi.fn() } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true }) }));

afterEach(() => {
  // The forms go first: a form going writes its copy (CHECK-2's fixes, DESIGN.md §3.2), which mustn't reach the next test.
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  Object.assign(server, { drafts: {}, bills: [], billsByKey: {}, answers: [], held: [], lookupFails: 0, draftHeld: false, nextDraft: 50 });
  get.mockClear(); post.mockClear(); patch.mockClear(); create.mockClear(); toast.mockClear();
});

const ADD = "/billing/invoice/add";
const LIST = "/billing/invoice/list";
// Draft 4's key; a plain Add bill's key, handed in its history entry.
const KEY_D = "0b6f3c1e-4444-4444-8444-444444444444";
const KEY_O = "0b6f3c1e-0000-4000-8000-000000000000";
const SALE = {
  form: { businessId: "1", customerId: "5", invoiceNumber: "", date: "2026-11-16", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
  items: [{ _key: "k1", productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
  numberTyped: false,
};
// Kiran's draft: 10 g at ₹6,000 for LOCAL BUYER, ₹61,800, at version 2.
const draft = (id: number): Draft => ({
  id, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, label: "LOCAL BUYER", invoice_number: "", invoice_date: "2026-11-16",
  total: "61800.00", version: 2, intent_key: KEY_D, created_by_name: "Kiran", updated_by_name: "Kiran",
  created_at: "2026-11-18T10:10:00Z", updated_at: "2026-11-18T10:10:00Z", data: SALE,
});
// Bills as the server keeps them, whole: ROHIT VERMA's, another sale; and draft 4's sale as it was saved.
const ROHIT = { party_name: "ROHIT VERMA", customer_name: "ROHIT VERMA", customer: 13, total_amount: "2997.30",
  line_items: [{ product_name: "Gold Ornaments 22K", hsn_code: "711319", unit: "gms", quantity: "1.000", rate: "2910.000", gst_tax_rate: "0.0300" }] };
const AS_SAVED = { party_name: "LOCAL BUYER", customer_name: "LOCAL BUYER", customer: 5, total_amount: "61800.00",
  line_items: [{ product_name: "Gold Ornaments 22K", hsn_code: "711319", unit: "gms", quantity: "10.000", rate: "6000.000", gst_tax_rate: "0.0300" }] };
/** Bill 80 booked under `key` somewhere else, its drafts gone with it: ROHIT VERMA's sale, or `over`. */
const billedElsewhere = (key: string, over: Partial<Row> = {}) => {
  const row: Row = { id: 390, invoice_number: "KGH/2026-27/80", invoice_date: "2026-11-16", business: 1, type_of_invoice: "outward", payment_mode: "",
    place_of_supply: "08", is_igst_applicable: false, ...ROHIT, ...over };
  server.bills.push(row);
  server.billsByKey[key] = row;
  for (const [id, d] of Object.entries(server.drafts)) if (d.intent_key === key) delete server.drafts[id];
  return row;
};

type Entry = string | { pathname: string; search?: string; state?: unknown };
const open = (entries: Entry[] = [ADD], index?: number) => renderRoutes([
  { path: ADD, element: <InvoiceForm mode="create" /> },
  { path: LIST, element: <p>On the list</p> },
], entries, index);
type Tab = { page: ReturnType<typeof open>; t: ReturnType<typeof within> };
/** Draft 4 opened by its address, as the Drafts tab opens it (its key in the entry), in a tab of its own. */
async function draftTab(entries: Entry[] = [{ pathname: ADD, search: "?draft=4", state: { intentKey: KEY_D } }], index?: number): Promise<Tab> {
  if (!server.drafts["4"] && !server.billsByKey[KEY_D]) server.drafts["4"] = draft(4);
  const page = open(entries, index);
  const t = within(page.container);
  await waitFor(() => expect(t.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,"));
  await waitFor(() => expect(t.getByDisplayValue("KGH/2026-27/22")).toBeInTheDocument());
  return { page, t };
}
const rate = (t: Tab["t"]) => t.getByRole("textbox", { name: "Rate, line 1" });
const createButton = (t: Tab["t"]) => t.getAllByRole("button", { name: /Create Invoice/ })[0];
const saveDraftButton = (t: Tab["t"]) => t.getAllByRole("button", { name: /^Save draft$/ })[0];
/** Create Invoice and Confirm & Save on the tab, its answer as `how` says. */
async function createIn(t: Tab["t"], how: How = "now") {
  server.answers.push(how);
  const calls = create.mock.calls.length;
  fireEvent.click(createButton(t));
  fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(calls + 1));
}
const sent = (call: number) => create.mock.calls[call][0] as Sent;
/** The notice that names a bill under the form's key, by its words. */
const notice = (scope: Pick<typeof screen, "findByText">, words: RegExp) =>
  scope.findByText((_, el) => el?.getAttribute("role") === "alert" && words.test(el.textContent ?? ""));
const hide = () => {
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
};
const noLocks = () => {
  const locks = Object.getOwnPropertyDescriptor(navigator, "locks")!;
  Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
  return () => Object.defineProperty(navigator, "locks", locks);
};

// D4's two headlines (DR2-3) and its ways (DR2-4).
const D4_ROHIT = /^This draft was already made into bill KGH\/2026-27\/80: ROHIT VERMA, 16-11-2026, ₹2,997\.30\. This form holds LOCAL BUYER, 16-11-2026, ₹61,800\.00\. Nothing here was saved\./;
const D4_ROHIT_SENT = /^Bill KGH\/2026-27\/80 is on file under this draft's save key: ROHIT VERMA, 16-11-2026, ₹2,997\.30\. This form holds LOCAL BUYER, 16-11-2026, ₹61,800\.00, which isn't on bill KGH\/2026-27\/80\./;
const ANOTHER_FIRST = "If it is another sale, save it as a new bill. If it is bill KGH/2026-27/80's sale, open bill KGH/2026-27/80 and make the change there.";

describe("10.1: a draft's form meets a bill under its key through §1's rule, at every door", () => {
  it("a heard answer whose bill holds the typing: \"Already saved\", the copy goes, and the bill opens (one draft in two places)", async () => {
    const a = await draftTab();
    const b = await draftTab();
    await createIn(a.t);
    expect(await a.t.findByText("On the list")).toBeInTheDocument();
    await createIn(b.t);
    expect(await b.t.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill KGH/2026-27/22 is on file" }));
    expect(server.bills).toHaveLength(1);
    expect(deviceCopies()).toEqual([]);
  }, 30000);

  it("a heard answer whose bill differs: D4 in §1's notice, both named, nothing booked, Create and Save draft off, the copy kept with onFile and draftKey", async () => {
    const { t } = await draftTab();
    billedElsewhere(KEY_D);
    await createIn(t);
    const said = await notice(t, D4_ROHIT);
    expect(said).toHaveTextContent(ANOTHER_FIRST);
    expect(within(said).getByRole("button", { name: "Save as a new bill" })).toBeInTheDocument();
    const openBill = within(said).getByRole("link", { name: "Open bill KGH/2026-27/80" });
    expect(openBill).toHaveAttribute("href", "/billing/invoice/390");
    expect(openBill).toHaveAttribute("target", "_blank");
    // No "New bill" (C2-8), no Save as a new draft (10.2's ruling).
    expect(t.queryByRole("link", { name: "New bill" })).toBeNull();
    expect(t.queryByRole("button", { name: "Save as a new draft" })).toBeNull();
    expect(createButton(t)).toBeDisabled();
    expect(saveDraftButton(t)).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Confirm & Save" })).toBeNull();
    expect(rate(t)).toHaveValue("6000");
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: KEY_D, draftKey: KEY_D, sentAt: null,
      onFile: expect.objectContaining({ number: "KGH/2026-27/80" }) }));
    expect(deviceCopy().billedAs).toBeUndefined();
    expect(server.bills).toHaveLength(1);
  }, 30000);

  it("C2-2 (B 41, 42): its answer lost, the look-up finds a bill that differs: D4 in the \"one did\" words, kept, nothing booked", async () => {
    const { t } = await draftTab();
    billedElsewhere(KEY_D);
    await createIn(t, "lost after");
    const said = await notice(t, D4_ROHIT_SENT);
    expect(said).toHaveTextContent(ANOTHER_FIRST);
    expect(createButton(t)).toBeDisabled();
    expect(saveDraftButton(t)).toBeDisabled();
    expect(screen.queryByText(/Landed on/)).toBeNull();
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Bill KGH/2026-27/80 is on file" }));
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: KEY_D, draftKey: KEY_D, onFile: expect.objectContaining({ number: "KGH/2026-27/80" }) }));
    expect(server.bills).toHaveLength(1);
  }, 30000);

  it("C2-2's second press after a failed look-up: the heard answer is D4 too, in the \"one did\" words", async () => {
    const { t } = await draftTab();
    billedElsewhere(KEY_D);
    server.lookupFails = 1;
    await createIn(t, "lost after");
    await screen.findByText(/couldn't be checked just now/);
    fireEvent.click(screen.getByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(await notice(t, D4_ROHIT_SENT)).toBeInTheDocument();
    expect(createButton(t)).toBeDisabled();
    expect(server.bills).toHaveLength(1);
  }, 30000);

  it("the draft gone at Save draft (P1's look-up), its bill holding the typing: \"Already saved\" and the bill opens", async () => {
    const a = await draftTab();
    const b = await draftTab();
    await createIn(a.t);
    expect(await a.t.findByText("On the list")).toBeInTheDocument();
    fireEvent.click(saveDraftButton(b.t));
    expect(await b.t.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(patch).toHaveBeenCalledWith("bill-drafts/4/", expect.anything(), expect.anything());
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill KGH/2026-27/22 is on file" }));
    expect(deviceCopies()).toEqual([]);
  }, 30000);

  it("Save draft's already_billed on a draft's form whose bill holds the typing: \"Already saved\", not D4", async () => {
    // The copy of a form opened from draft 4, its draft forgotten (P1): the draft's key is still its own.
    localStorage.setItem("gst_invoice_draft:seed", JSON.stringify({ ...SALE, intentKey: KEY_D, draftKey: KEY_D, sentAt: null, total: 61800, savedAt: "2026-11-18T10:09:00Z" }));
    const page = open();
    const t = within(page.container);
    fireEvent.click(await t.findByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(rate(t)).toHaveValue("6000"));
    billedElsewhere(KEY_D, AS_SAVED);
    fireEvent.click(saveDraftButton(t));
    expect(await t.findByText("Landed on /billing/invoice/390")).toBeInTheDocument();
    expect(toast).toHaveBeenLastCalledWith({ title: "Bill KGH/2026-27/80 is on file", description: "Already saved: this is bill KGH/2026-27/80. The draft wasn't kept." });
    expect(deviceCopies()).toEqual([]);
  }, 30000);

  it("DR2-2: a bill that differs only in its payment is D4, not \"Already saved\"", async () => {
    const { t } = await draftTab();
    billedElsewhere(KEY_D, { ...AS_SAVED, payment_mode: "cash" });
    await createIn(t);
    const said = await notice(t, /^This draft was already made into bill KGH\/2026-27\/80: LOCAL BUYER, 16-11-2026, ₹61,800\.00\. This form holds LOCAL BUYER, 16-11-2026, ₹61,800\.00\. Nothing here was saved\./);
    expect(said).toHaveTextContent("If it is the same sale, open bill KGH/2026-27/80 and make the change there.");
    expect(screen.queryByText(/Landed on/)).toBeNull();
    expect(deviceCopy()).toEqual(expect.objectContaining({ onFile: expect.objectContaining({ number: "KGH/2026-27/80" }) }));
  }, 30000);

  // CHECK-3's fixes, the move onto PR 3's C3R-3: D4 stops Create only while something differs.
  it("D4 typed back to what bill N holds: the notice says so in a draft's words, Create is on, and its answer is \"Already saved\"", async () => {
    const { t } = await draftTab();
    billedElsewhere(KEY_D, { ...AS_SAVED, payment_mode: "cash" });
    await createIn(t);
    await notice(t, /^This draft was already made into bill KGH\/2026-27\/80: /);
    // The review (at the page's foot) closed, if it is open.
    for (const back of screen.queryAllByRole("button", { name: "Go back" }).slice(0, 1)) fireEvent.click(back);
    expect(createButton(t)).toBeDisabled();
    fireEvent.change(t.getByLabelText("Payment"), { target: { value: "cash" } });
    expect(await notice(t, /^Bill KGH\/2026-27\/80 is on file under this draft's save key: LOCAL BUYER, 16-11-2026, ₹61,800\.00\. This form now holds what bill KGH\/2026-27\/80 holds: saving it opens bill KGH\/2026-27\/80, and nothing is saved twice\./)).toBeInTheDocument();
    expect(createButton(t)).toBeEnabled();
    await createIn(t);
    expect(await t.findByText("Landed on /billing/invoice/390")).toBeInTheDocument();
    expect(server.bills).toHaveLength(1);
  }, 30000);

  it("DR2-4: the party and date bill N's: Open bill N is the only button; the link gives K-n and closes the review; Create and Confirm & Save book it", async () => {
    const { t } = await draftTab();
    billedElsewhere(KEY_D, AS_SAVED);
    fireEvent.change(rate(t), { target: { value: "6200" } });
    await createIn(t);
    const said = await notice(t, /^This draft was already made into bill KGH\/2026-27\/80: LOCAL BUYER, 16-11-2026, ₹61,800\.00\. This form holds LOCAL BUYER, 16-11-2026, ₹63,860\.00\./);
    expect(said).toHaveTextContent("If it is the same sale, open bill KGH/2026-27/80 and make the change there.");
    expect(within(said).queryByRole("button", { name: "Save as a new bill" })).toBeNull();
    expect(within(said).getByRole("link", { name: "Open bill KGH/2026-27/80" })).toBeInTheDocument();
    fireEvent.click(within(said).getByRole("button", { name: "Not bill KGH/2026-27/80's sale (LOCAL BUYER, ₹61,800.00)? Save this as a new bill" }));
    // The notice goes, the review isn't open, and the form is no longer the draft's.
    await waitFor(() => expect(t.queryByText(/already made into bill/)).toBeNull());
    expect(screen.queryByRole("button", { name: "Confirm & Save" })).toBeNull();
    expect(t.queryByText(/Draft saved by/)).toBeNull();
    expect(createButton(t)).not.toBeDisabled();
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: `${KEY_D}-n`, newBeside: expect.objectContaining({ number: "KGH/2026-27/80" }) }));
    expect(deviceCopy().draftKey).toBeUndefined();
    await createIn(t);
    expect(await t.findByText("On the list")).toBeInTheDocument();
    expect(sent(1)).toEqual(expect.objectContaining({ intentKey: `${KEY_D}-n`, draftOwn: false }));
    expect(sent(1).draftId).toBeUndefined();
    expect(server.bills.map((b) => [b.invoice_number, b.total_amount])).toEqual([["KGH/2026-27/80", "61800.00"], ["KGH/2026-27/22", "63860.00"]]);
  }, 30000);

  it("answered after the form was left: a toast in D4's words, the copy kept with the bill named, nothing booked", async () => {
    const { page, t } = await draftTab();
    billedElsewhere(KEY_D);
    await createIn(t, "held");
    await act(() => page.router.navigate(LIST));
    await act(async () => { server.held.splice(0).forEach((give) => give()); });
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill not saved",
      description: "This draft was already made into bill KGH/2026-27/80: ROHIT VERMA, 16-11-2026, ₹2,997.30. The typing here (LOCAL BUYER, 16-11-2026, ₹61,800.00) isn't on it. Nothing was saved. Add bill offers it back." })));
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: KEY_D, draftKey: KEY_D, onFile: expect.objectContaining({ number: "KGH/2026-27/80" }) }));
    expect(server.bills).toHaveLength(1);
  }, 30000);
});

describe("10.2: D4's offer and Restore (C2-7)", () => {
  // What differs named with both sides, as §1's own offer names it (PR 3's code review, CF-4), each line field too (C3-1).
  const OFFER = "Typing kept on this device isn't saved: a bill for LOCAL BUYER, ₹61,800.00. This draft was already made into bill KGH/2026-27/80: ROHIT VERMA, 16-11-2026, ₹2,997.30."
    + " What differs: the buyer (ROHIT VERMA on file, LOCAL BUYER here); the total (₹2,997.30 on file, ₹61,800.00 here);"
    + " the line's quantity (1 on file, 10 here); the line's rate (₹2,910.00 on file, ₹6,000.00 here).";

  it("the D4 tab closed, then Add bill, Restore, Save as a new bill, Create, Confirm & Save: the other sale booked under K-n, one bill each", async () => {
    const tab = await draftTab();
    billedElsewhere(KEY_D);
    await createIn(tab.t);
    await notice(tab.t, D4_ROHIT);
    fireEvent(window, new Event("pagehide"));
    tab.page.unmount();
    const page = open();
    const t = within(page.container);
    const offer = await t.findByText(OFFER);
    const box = offer.closest("[role=alert]") as HTMLElement;
    expect(within(box).getByRole("link", { name: "Open bill KGH/2026-27/80" })).toHaveAttribute("target", "_blank");
    expect(within(box).getByRole("button", { name: "Discard" })).toBeInTheDocument();
    fireEvent.click(within(box).getByRole("button", { name: /Restore/ }));
    // D4's notice up, Save off, the key kept.
    const said = await notice(t, D4_ROHIT);
    expect(rate(t)).toHaveValue("6000");
    expect(createButton(t)).toBeDisabled();
    expect(saveDraftButton(t)).toBeDisabled();
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: KEY_D }));
    fireEvent.click(within(said).getByRole("button", { name: "Save as a new bill" }));
    await waitFor(() => expect(createButton(t)).not.toBeDisabled());
    await createIn(t);
    expect(await t.findByText("On the list")).toBeInTheDocument();
    expect(sent(1).intentKey).toBe(`${KEY_D}-n`);
    expect(server.bills.map((b) => [b.party_name, b.total_amount])).toEqual([["ROHIT VERMA", "2997.30"], ["LOCAL BUYER", "61800.00"]]);
  }, 30000);

  it("without Web Locks: a closed D4 tab's copy is offered in D4's words; Restore copies it, not adopts it (DR2-1)", async () => {
    const back = noLocks();
    try {
      const tab = await draftTab();
      billedElsewhere(KEY_D);
      await createIn(tab.t);
      await notice(tab.t, D4_ROHIT);
      fireEvent(window, new Event("pagehide"));
      tab.page.unmount();
      const page = open();
      const t = within(page.container);
      const offer = await t.findByText(OFFER);
      fireEvent.click(within(offer.closest("[role=alert]") as HTMLElement).getByRole("button", { name: /Restore/ }));
      await notice(t, D4_ROHIT);
      hide();
      // Copied into a slot of its own under the same key; the first marked restored.
      expect(deviceCopies().map((c) => c.intentKey)).toEqual([KEY_D, KEY_D]);
      expect(deviceCopies().filter((c) => c.restoredAt)).toHaveLength(1);
      expect(createButton(t)).toBeDisabled();
    } finally {
      back();
    }
  }, 30000);
});

describe("10.2: the busy line (C2-8)", () => {
  it("Add bill while a D4 tab is open names it, its draft made into bill N, and says to finish it there: no \"type it here\"", async () => {
    const tab = await draftTab();
    billedElsewhere(KEY_D);
    await createIn(tab.t);
    await notice(tab.t, D4_ROHIT);
    const second = open();
    const t = within(second.container);
    expect(await t.findByText("A bill for LOCAL BUYER, ₹61,800.00, is open in another tab, where it isn't saved: its draft was already made into bill KGH/2026-27/80. Finish it in that tab.")).toBeInTheDocument();
    expect(t.queryByText(/type it here/)).toBeNull();
    expect(t.queryByRole("button", { name: /Restore/ })).toBeNull();
  }, 30000);
});

describe("10.7: a draft's key on three forms", () => {
  it("one bills another sale; the two others are D4'd, and both press Save as a new bill: the second meets the first's bill on K-n, holding the same sale: \"Already saved\"", async () => {
    const b = await draftTab();
    const c = await draftTab();
    billedElsewhere(KEY_D);
    await createIn(b.t);
    fireEvent.click(within(await notice(b.t, D4_ROHIT)).getByRole("button", { name: "Save as a new bill" }));
    await createIn(c.t);
    fireEvent.click(within(await notice(c.t, D4_ROHIT)).getByRole("button", { name: "Save as a new bill" }));
    await createIn(b.t);
    expect(await b.t.findByText("On the list")).toBeInTheDocument();
    await createIn(c.t);
    expect(await c.t.findByText("Landed on /billing/invoice/402")).toBeInTheDocument();
    expect(create.mock.calls.map((call) => (call[0] as Sent).intentKey)).toEqual([KEY_D, KEY_D, `${KEY_D}-n`, `${KEY_D}-n`]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill KGH/2026-27/22 is on file" }));
    // Buyer One's sale on one bill.
    expect(server.bills.map((b) => b.party_name)).toEqual(["ROHIT VERMA", "LOCAL BUYER"]);
  }, 30000);

  it("the same, the third holding another sale: §1's notice names bill M, and its own Save as a new bill gives K-n-n", async () => {
    const b = await draftTab();
    const c = await draftTab();
    fireEvent.change(rate(c.t), { target: { value: "6200" } });
    billedElsewhere(KEY_D);
    await createIn(b.t);
    fireEvent.click(within(await notice(b.t, D4_ROHIT)).getByRole("button", { name: "Save as a new bill" }));
    await createIn(c.t);
    fireEvent.click(within(await notice(c.t, /^This draft was already made into bill KGH\/2026-27\/80/)).getByRole("button", { name: "Save as a new bill" }));
    await createIn(b.t);
    expect(await b.t.findByText("On the list")).toBeInTheDocument();
    await createIn(c.t);
    // No longer the draft's form: §1's own words, bill M named.
    const said = await notice(screen, /^Not saved: bill KGH\/2026-27\/22 is on file under this bill's save key, saved elsewhere\. On file: LOCAL BUYER, 16-11-2026, ₹61,800\.00\. This form holds LOCAL BUYER, 16-11-2026, ₹63,860\.00\. Nothing here was saved\./);
    fireEvent.click(within(said).getByRole("button", { name: "Not bill KGH/2026-27/22's sale (LOCAL BUYER, ₹61,800.00)? Save this as a new bill" }));
    await waitFor(() => expect(deviceCopies().find((copy) => copy.total === 63860)?.intentKey).toBe(`${KEY_D}-n-n`));
    expect(server.bills).toHaveLength(2);
  }, 30000);

  it("the answers lost at the second and the third: each meets bill N on its own, D4 in the \"one did\" words", async () => {
    const b = await draftTab();
    const c = await draftTab();
    billedElsewhere(KEY_D);
    await createIn(b.t, "lost after");
    expect(await notice(b.t, D4_ROHIT_SENT)).toBeInTheDocument();
    await createIn(c.t, "lost after");
    expect(await notice(c.t, D4_ROHIT_SENT)).toBeInTheDocument();
    expect(createButton(b.t)).toBeDisabled();
    expect(createButton(c.t)).toBeDisabled();
    expect(server.bills).toHaveLength(1);
  }, 30000);
});

// Save draft is kept as on its way by its key (whileSending), as a bill's create is (R1-2, DR2-8): Back, then Add bill in
// this tab, waits for it rather than naming the typing as open in another tab.
describe("DR2-11: Save draft holds the form's copy until it ends", () => {
  it("Back while \"Saving draft…\": the copy stays held; Add bill in this tab waits for it, and the answer then drops the copy", async () => {
    server.draftHeld = true;
    const page = open([{ pathname: ADD, state: { intentKey: KEY_O } }]);
    const t = within(page.container);
    await waitFor(() => expect(t.getByDisplayValue("KGH/2026-27/22")).toBeInTheDocument());
    fireEvent.click(t.getByRole("button", { name: "Customer: Search Customer" }));
    fireEvent.click(t.getByText("LOCAL BUYER"));
    fireEvent.click(t.getByRole("button", { name: "Product, line 1: Search Product" }));
    fireEvent.click(t.getByText("Gold Ornaments 22K"));
    fireEvent.change(t.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "5" } });
    fireEvent.change(rate(t), { target: { value: "6000" } });
    hide();
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: KEY_O }));
    fireEvent.click(saveDraftButton(t));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const slot = Object.keys({ ...localStorage }).find((k) => k.startsWith("gst_invoice_draft:"))!.slice("gst_invoice_draft:".length);
    page.unmount();
    // Held while the draft is on its way: another tab names it, not offers it (§3.1).
    expect(await heldCopies()).toContain(slot);
    const next = open();
    const n = within(next.container);
    await act(() => new Promise((r) => setTimeout(r, 50)));
    // This tab's own: waited for, not named as another tab's, nor offered.
    expect(n.queryByText(/open in another tab|wasn't saved/)).toBeNull();
    await act(async () => { server.held.splice(0).forEach((give) => give()); });
    await waitFor(() => expect(deviceCopies()).toEqual([]));
    await waitFor(async () => expect(await heldCopies()).not.toContain(slot));
    expect(n.queryByRole("button", { name: /Restore/ })).toBeNull();
    expect(Object.values(server.drafts).map((d) => d.intent_key)).toEqual([KEY_O]);
  }, 30000);
});

// CHECK-2's scoped review (notes/features/check2fix/REVIEW.md): D4's fixes.
describe("CHECK-2's review: D4", () => {
  it("FC-6 (a guard since PR 3's CF-5): D4 after a second press is named with C2-8's words in another tab, not \"being saved\"", async () => {
    const a = await draftTab();
    billedElsewhere(KEY_D);
    server.lookupFails = 1;
    await createIn(a.t, "lost after");
    await screen.findByText(/couldn't be checked just now/);
    fireEvent.click(screen.getByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    await notice(a.t, D4_ROHIT_SENT);
    const second = open();
    const t = within(second.container);
    expect(await t.findByText("A bill for LOCAL BUYER, ₹61,800.00, is open in another tab, where it isn't saved: its draft was already made into bill KGH/2026-27/80. Finish it in that tab.")).toBeInTheDocument();
    expect(t.queryByText(/being saved/)).toBeNull();
  }, 30000);

  it("FC-7: a draft's form's copy restored as D4 drops the draft gone with bill N: no \"Create makes the bill\" beside D4, and the copy without it", async () => {
    localStorage.setItem("gst_invoice_draft:seed", JSON.stringify({ ...SALE, intentKey: KEY_D, sentAt: null, total: 61800, savedAt: "2026-11-18T10:09:00Z",
      serverDraft: { id: 4, version: 2, by: "Kiran", at: "2026-11-18T10:10:00Z" } }));
    billedElsewhere(KEY_D);
    const page = open();
    const t = within(page.container);
    const offer = await t.findByText(/^Typing kept on this device isn't saved: a bill for LOCAL BUYER, ₹61,800\.00\. This draft was already made into bill KGH\/2026-27\/80/);
    fireEvent.click(within(offer.closest("[role=alert]") as HTMLElement).getByRole("button", { name: /Restore/ }));
    await notice(t, D4_ROHIT);
    expect(t.queryByText(/Draft saved by/)).toBeNull();
    expect(createButton(t)).toBeDisabled();
    expect(deviceCopy().serverDraft).toBeUndefined();
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: KEY_D, draftKey: KEY_D }));
    // Still the draft's form: closed and offered again, in D4's words.
    hide();
    page.unmount();
    const next = open();
    expect(await within(next.container).findByText(/^Typing kept on this device isn't saved: a bill for LOCAL BUYER, ₹61,800\.00\. This draft was already made into bill KGH\/2026-27\/80/)).toBeInTheDocument();
  }, 30000);

  it("FC-8: a D4 copy whose draft was also deleted: no Save as a new draft beside D4, and nothing moves the key or drops bill N's mark", async () => {
    localStorage.setItem("gst_invoice_draft:seed", JSON.stringify({ ...SALE, intentKey: KEY_D, draftKey: KEY_D, draftDeleted: true, sentAt: null, total: 61800,
      savedAt: "2026-11-18T10:09:00Z" }));
    billedElsewhere(KEY_D);
    const page = open();
    const t = within(page.container);
    const offer = await t.findByText(/^Typing kept on this device isn't saved: a bill for LOCAL BUYER, ₹61,800\.00\. This draft was already made into bill KGH\/2026-27\/80/);
    fireEvent.click(within(offer.closest("[role=alert]") as HTMLElement).getByRole("button", { name: /Restore/ }));
    await notice(t, D4_ROHIT);
    expect(t.queryByRole("button", { name: "Save as a new draft" })).toBeNull();
    expect(t.queryByText(/deleted from Drafts/)).toBeNull();
    expect(saveDraftButton(t)).toBeDisabled();
    hide();
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: KEY_D, onFile: expect.objectContaining({ number: "KGH/2026-27/80" }) }));
    expect(deviceCopy().draftDeleted).toBeUndefined();
    expect(post).not.toHaveBeenCalled();
  }, 30000);
});
