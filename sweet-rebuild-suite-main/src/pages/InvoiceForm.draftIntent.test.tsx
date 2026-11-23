/**
 * One intent, one draft, and one bill from it (walkthrough W-9; notes/pr2/walk-fixes/CONTRACT.md §4). Save draft after
 * a lost answer kept the draft twice (drafts 4 and 5). A new draft is now sent with the bill's own key, the same on every
 * send of it, and the server answers a second send with the draft on file (`already_booked`), which the form then saves
 * over. A bill made from a saved draft is created under the draft's key, so the draft opened in two tabs makes one bill.
 * The server here books a key once, as the contract has it.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Link } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import DraftsTab from "@/components/documents/DraftsTab";
import { todayLocal } from "@/utils/localDate";
import InvoiceForm from "./InvoiceForm";
import { deviceCopy } from "@/test/deviceCopies";

type Draft = Record<string, unknown> & { id: number; version: number; intent_key: string | null; label: string };
type Line = { quantity: string; rate: string; gst_tax_rate: string; product_name?: string; hsn_code?: string; unit?: string };
type Row = { id: number; invoice_number: string; invoice_date: string; party_name: string; customer_name: string; total_amount: string; customer: number;
  business?: number; type_of_invoice?: string; payment_mode?: string; place_of_supply?: string; is_igst_applicable?: boolean; line_items?: Line[] };
type Sent = { intentKey?: string; draftId?: number; invoiceNumber: string; invoice_date: string; total: number; customerId: string;
  businessId?: string; type?: string; paymentMode?: string; placeOfSupply?: string; isIGST?: boolean; items?: { qty: number; rate: number; gstRate: number; productName?: string; hsn?: string; unit?: string }[] };
type How = "now" | "502" | "never" | "held";

const { get, post, patch, create, toast, server } = vi.hoisted(() => {
  const server = {
    drafts: {} as Record<string, Draft>,
    nextDraft: 8,
    // How each send's answer comes, in turn: at once; a 502 from the proxy after the server saved; no answer within
    // the time limit (saved too); or held until the test gives it.
    answers: [] as How[],
    held: [] as Array<(instead?: () => unknown) => void>,
    bills: [] as Row[],
    billsByKey: {} as Record<string, Row>,
  };
  const later = (how: How | undefined, reply: () => unknown) => {
    // Held: the server's work and its answer when the test gives them, or what it gives instead.
    if (how === "held") return new Promise((resolve, reject) => server.held.push((instead) => { try { resolve((instead ?? reply)()); } catch (e) { reject(e); } }));
    let answer: unknown;
    try { answer = reply(); } catch (e) { return Promise.reject(e); }
    // The server did its work; only the answer is lost.
    if (how === "502") return Promise.reject({ response: { status: 502, data: "<html><title>502 Bad Gateway</title></html>" } });
    if (how === "never") return Promise.reject(Object.assign(new Error("timeout of 45000ms exceeded"), { code: "ECONNABORTED" }));
    return Promise.resolve(answer);
  };
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
  const keyOf = (body: Record<string, unknown>) => (typeof body.intent_key === "string" && body.intent_key ? body.intent_key : null);
  return {
    server,
    toast: vi.fn(),
    get: vi.fn((url: string) => {
      const [path, query = ""] = url.split("?");
      const q = new URLSearchParams(query);
      if (path === "invoices/next_invoice_number/") return Promise.resolve({ data: { next_invoice_number: "KGH/2026-27/22" } });
      if (path === "invoices/check_duplicate/") return Promise.resolve({ data: { exists: false } });
      if (path === "invoices/" && q.has("intent_key")) {
        // The list's row: no lines (the bill's own page has them).
        const row = server.billsByKey[q.get("intent_key")!];
        const listed = row ? (({ line_items: _lines, ...rest }) => rest)(row) : undefined;
        return Promise.resolve({ data: { count: row ? 1 : 0, results: listed ? [listed] : [] } });
      }
      // The bill's own page, with its lines, read before a bill on file is said to hold the typing (CHECK-2's DR2-2).
      const own = /^invoices\/(\d+)\/$/.exec(path);
      if (own) {
        const row = server.bills.find((b) => String(b.id) === own[1]);
        return row ? Promise.resolve({ data: row }) : Promise.reject(Object.assign(new Error("Not found"), { response: { status: 404 } }));
      }
      if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
      if (path === "bill-drafts/") return Promise.resolve({ data: Object.values(server.drafts) });
      const one = path.match(/^bill-drafts\/(\d+)\/$/);
      if (one && !server.drafts[one[1]]) return Promise.reject({ response: { status: 404, data: { detail: "No BillDraft matches the given query." } } });
      if (one) return Promise.resolve({ data: clone(server.drafts[one[1]]) });
      return Promise.resolve({ data: [] });
    }),
    // bill-drafts/: a key on file is answered with its draft (contract §1.3); else a new draft, its key the page's.
    post: vi.fn((_url: string, body: Record<string, unknown>, _config?: { timeout?: number }) => later(server.answers.shift(), () => {
      const key = keyOf(body);
      const had = key ? Object.values(server.drafts).find((d) => d.intent_key === key) : undefined;
      if (had) return { data: { ...clone(had), already_booked: true, detail: `Already saved: this is the draft for ${had.label}. Nothing was saved twice.` } };
      const draft: Draft = { ...clone(body), id: server.nextDraft++, version: 1, intent_key: key ?? "made-by-the-server-0001",
        label: String(body.label), created_by_name: "Kiran", updated_by_name: "Kiran", created_at: "2026-11-21T10:00:00Z", updated_at: "2026-11-21T10:00:00Z" };
      server.drafts[draft.id] = draft;
      return { data: clone(draft) };
    })),
    // A save over a draft: the version it was opened at, or the 409; a draft gone is a 404.
    patch: vi.fn((url: string, body: Record<string, unknown>, _config?: { timeout?: number }) => later(server.answers.shift(), () => {
      const draft = server.drafts[url.match(/^bill-drafts\/(\d+)\/$/)![1]];
      if (!draft) throw { response: { status: 404, data: { detail: "No BillDraft matches the given query." } } };
      if (String(body.version) !== String(draft.version)) {
        throw { response: { status: 409, data: { error: "draft_changed", detail: "Raju changed this draft at 3:52 pm, 18 Nov. Reload it, or save yours as a new draft." } } };
      }
      Object.assign(draft, clone(body), { version: draft.version + 1 });
      return { data: clone(draft) };
    })),
    // invoices/: a key on file is answered with its bill, whatever else is sent; else the draft it is made from goes
    // with the bill, or the 409 when it is gone.
    create: vi.fn(async (sent: Sent): Promise<unknown> => {
      const had = sent.intentKey ? server.billsByKey[sent.intentKey] : undefined;
      if (had) {
        const day = had.invoice_date.split("-").reverse().join("-");
        return { ...had, already_booked: true, detail: `Already saved: this is bill ${had.invoice_number} of ${day} for ${had.party_name}. Nothing was saved twice.` };
      }
      if (sent.draftId && !server.drafts[sent.draftId]) {
        throw { response: { status: 409, data: { error: "draft_gone", detail: "This draft is gone: someone made it into a bill or deleted it. Check the bills first." } } };
      }
      if (sent.draftId) delete server.drafts[sent.draftId];
      // As the server stores it: the firm, kind, payment, place, heads and lines too (CHECK-2's fixes, DR2-2).
      const row: Row = { id: 401 + server.bills.length, invoice_number: sent.invoiceNumber, invoice_date: sent.invoice_date, party_name: "LOCAL BUYER",
        customer_name: "LOCAL BUYER", total_amount: sent.total.toFixed(2), customer: Number(sent.customerId),
        business: Number(sent.businessId), type_of_invoice: String(sent.type ?? "OUTWARD").toLowerCase(), payment_mode: sent.paymentMode ?? "",
        place_of_supply: sent.placeOfSupply ?? "", is_igst_applicable: !!sent.isIGST,
        line_items: (sent.items ?? []).map((it) => ({ product_name: it.productName || "Item", hsn_code: it.hsn || "", unit: it.unit, quantity: Number(it.qty).toFixed(3), rate: Number(it.rate).toFixed(3), gst_tax_rate: (it.gstRate / 100).toFixed(4) })) };
      server.bills.push(row);
      if (sent.intentKey) server.billsByKey[sent.intentKey] = row;
      return row;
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
vi.mock("@/utils/api", () => ({ default: { get, post, patch, put: vi.fn(), delete: vi.fn() } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true }) }));

// Kiran's draft, saved with the key its form made.
const DRAFT_KEY_3 = "0b6f3c1e-3333-4333-8333-333333333333";
const draft = (id: number, extra: Partial<Draft> = {}): Draft => ({
  id, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, label: "LOCAL BUYER", invoice_number: "", invoice_date: "2026-11-16",
  total: "61800.00", version: 2, intent_key: DRAFT_KEY_3, created_by_name: "Kiran", updated_by_name: "Kiran",
  created_at: "2026-11-18T10:10:00Z", updated_at: "2026-11-18T10:10:00Z",
  data: {
    form: { businessId: "1", customerId: "5", invoiceNumber: "", date: "2026-11-16", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
    items: [{ _key: "k1", productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
    numberTyped: false,
  },
  ...extra,
});

afterEach(() => {
  // The forms go first: a form going writes its copy (CHECK-2's fixes, DESIGN.md §3.2), which mustn't reach the next test.
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  Object.assign(server, { drafts: {}, nextDraft: 8, answers: [], held: [], bills: [], billsByKey: {} });
  get.mockClear(); post.mockClear(); patch.mockClear(); create.mockClear(); toast.mockClear();
});

const ADD = "/billing/invoice/add";
const LIST = "/billing/invoice/list";
const DRAFTS = `${LIST}?tab=drafts`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UNHEARD = "The answer didn't come back, so the draft may be saved. Save draft again: it won't be kept twice.";
const SAVED = "Draft saved: anyone in the shop can open it from Drafts";

// The Drafts tab, and a way to another draft, on a page of their own: the form's saves land on the list.
const TAB = "/drafts-tab";
const open = (entries: string[] = [ADD], index?: number) => renderRoutes([
  { path: ADD, element: <InvoiceForm mode="create" /> },
  { path: TAB, element: <><p>The drafts</p><Link to={`${ADD}?draft=4`}>Open draft 4</Link><DraftsTab phone={false} /></> },
], entries, index);
const numberBox = () => screen.getByLabelText("Invoice Number") as HTMLInputElement;
const pick = (picker: string, text: string) => { fireEvent.click(screen.getByRole("button", { name: picker })); fireEvent.click(screen.getByText(text)); };
const rate = () => screen.getByRole("textbox", { name: "Rate, line 1" });
async function fillBill() {
  await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
  pick("Customer: Search Customer", "LOCAL BUYER");
  pick("Product, line 1: Search Product", "Gold Ornaments 22K");
  fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
  fireEvent.change(rate(), { target: { value: "6000" } });
}
const copy = () => deviceCopy();
/** The opened draft's notice, naming who saved it last (the name is in bold, a node of its own). */
const opened = (who: string, scope: Pick<typeof screen, "getByText"> = screen) =>
  waitFor(() => expect(scope.getByText(/Draft saved by/)).toHaveTextContent(`Draft saved by ${who},`));
/** Save draft, once more: `times` sends have gone, and the press has ended. */
async function saveDraft(times: number, button = "Save draft") {
  fireEvent.click(screen.getByRole("button", { name: button }));
  await waitFor(() => expect(post.mock.calls.length + patch.mock.calls.length).toBe(times));
  await waitFor(() => expect(screen.queryByRole("button", { name: /Saving draft/ })).toBeNull());
}
const postKeys = () => post.mock.calls.map((c) => (c[1] as { intent_key?: string }).intent_key);
const toldUnheard = () => toast.mock.calls.filter(([t]) => t?.description === UNHEARD).length;

describe("Save draft on a new bill, once per intent (W-9)", () => {
  it("sends the bill's own key, the same after a 502 and after no answer, and keeps one draft", async () => {
    open();
    await fillBill();
    fireEvent(window, new Event("pagehide"));
    const billsKey = copy().intentKey;
    server.answers = ["502", "never"];
    await saveDraft(1);
    expect(toast).toHaveBeenLastCalledWith({ title: "Draft may be saved", description: UNHEARD, duration: 12000 });
    expect(screen.queryByText(/Landed on/)).toBeNull();
    await saveDraft(2);
    expect(toldUnheard()).toBe(2);
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringMatching(/^Draft not saved/) }));
    await saveDraft(4);
    expect(await screen.findByText(`Landed on ${DRAFTS}`)).toBeInTheDocument();
    expect(postKeys()).toEqual([billsKey, billsKey, billsKey]);
    expect(billsKey).toMatch(UUID);
    // The bills' time limit, on every send (W-7).
    expect(post.mock.calls.map((c) => c[2])).toEqual([{ timeout: 45000 }, { timeout: 45000 }, { timeout: 45000 }]);
    expect(Object.keys(server.drafts)).toEqual(["8"]);
    expect(toast).toHaveBeenLastCalledWith({ title: SAVED });
  }, 30000);

  it("answered already_booked, saves the form as it is now over the draft on file, once, with the version given", async () => {
    open();
    await fillBill();
    server.answers = ["502"];
    await saveDraft(1);
    // The rate was wrong: corrected before Save draft again.
    fireEvent.change(rate(), { target: { value: "6100" } });
    await saveDraft(3);
    expect(await screen.findByText(`Landed on ${DRAFTS}`)).toBeInTheDocument();
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith("bill-drafts/8/", expect.objectContaining({
      version: 1, total: "62830.00", data: expect.objectContaining({ items: [expect.objectContaining({ rate: "6100" })] }),
    }), { timeout: 45000 });
    expect(server.drafts["8"]).toEqual(expect.objectContaining({ version: 2, total: "62830.00" }));
    expect(Object.keys(server.drafts)).toEqual(["8"]);
    expect(toast).toHaveBeenLastCalledWith({ title: SAVED });
  }, 30000);

  it("keeps today's words for a refusal, and its key for the next send", async () => {
    open();
    await fillBill();
    post.mockRejectedValueOnce({ response: { status: 400, data: { data: ["This draft is too big to keep. Make the bill, or split it."] } } });
    await saveDraft(1);
    expect(toast).toHaveBeenLastCalledWith({ title: "Draft not saved (400)", description: "This draft is too big to keep. Make the bill, or split it.",
      variant: "destructive", duration: 12000 });
    await saveDraft(2);
    expect(await screen.findByText(`Landed on ${DRAFTS}`)).toBeInTheDocument();
    expect(postKeys()[0]).toMatch(UUID);
    expect(postKeys()[1]).toBe(postKeys()[0]);
  }, 30000);

  // W-11: a Save draft answered after the person moved on forgot the next draft in that bill's device copy.
  it("answered with the draft gone after the person moved on to another draft, leaves that draft in its device copy", async () => {
    server.drafts["3"] = draft(3);
    server.drafts["4"] = draft(4, { intent_key: "0b6f3c1e-4444-4444-8444-444444444444", version: 1, updated_by_name: "Raju" });
    const page = open([TAB, `${ADD}?draft=3`], 1);
    await opened("Kiran");
    server.answers = ["held"];
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    await act(() => page.router.navigate(-1));
    fireEvent.click(screen.getByRole("link", { name: "Open draft 4" }));
    await opened("Raju");
    fireEvent.change(rate(), { target: { value: "6100" } });
    fireEvent(window, new Event("pagehide"));
    expect(copy()).toEqual(expect.objectContaining({ serverDraft: expect.objectContaining({ id: 4 }) }));
    // Draft 3 was billed meanwhile: its save over it is a 404.
    delete server.drafts["3"];
    await act(async () => { server.held.splice(0).forEach((answer) => answer(() => { throw { response: { status: 404, data: {} } }; })); });
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(copy()).toEqual(expect.objectContaining({ serverDraft: expect.objectContaining({ id: 4 }), intentKey: "0b6f3c1e-4444-4444-8444-444444444444" }));
    expect(page.router.state.location.search).toBe("?draft=4");
  }, 30000);
});

describe("a bill made from a saved draft carries the draft's key (contract §4)", () => {
  it("opened from the Drafts tab: the key goes in the history entry, and the bill is created under it", async () => {
    server.drafts["3"] = draft(3);
    const page = open([TAB]);
    fireEvent.click(await screen.findByRole("link", { name: "Open draft: LOCAL BUYER" }));
    await opened("Kiran");
    expect(page.router.state.location.state).toEqual({ intentKey: DRAFT_KEY_3 });
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
    expect(await screen.findByText(`Landed on ${LIST}`)).toBeInTheDocument();
    expect(create.mock.calls[0][0]).toEqual(expect.objectContaining({ intentKey: DRAFT_KEY_3, draftId: 3 }));
  }, 30000);

  it("opened with nothing in the history entry (the Audit log's link, a reload): from the draft it loads", async () => {
    server.drafts["3"] = draft(3);
    open([`${ADD}?draft=3`]);
    await opened("Kiran");
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
    fireEvent.change(rate(), { target: { value: "6100" } });
    fireEvent(window, new Event("pagehide"));
    // Its device copy carries it too, so a restore of it is the same intent.
    expect(copy().intentKey).toBe(DRAFT_KEY_3);
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
    expect(await screen.findByText(`Landed on ${LIST}`)).toBeInTheDocument();
    expect(create.mock.calls[0][0]).toEqual(expect.objectContaining({ intentKey: DRAFT_KEY_3, draftId: 3 }));
  }, 30000);

  it("saved before drafts had keys: the bill keeps its own, and the Drafts tab hands none", async () => {
    server.drafts["3"] = draft(3, { intent_key: null });
    const page = open([TAB]);
    fireEvent.click(await screen.findByRole("link", { name: "Open draft: LOCAL BUYER" }));
    await opened("Kiran");
    expect(page.router.state.location.state).toBeNull();
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/22"));
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0].intentKey).toMatch(UUID);
  }, 30000);

  // The root fix's D4 said "already made into that bill" and stayed, though the bill held the second tab's typing too.
  // Under the one rule (CHECK-2's fixes, the features' 10.1) the typing is on that bill: "Already saved", and it opens.
  it("opened in two tabs, makes one bill: the second tab's Create is answered with it, which holds its typing: Already saved, and the bill opens", async () => {
    server.drafts["3"] = draft(3);
    const tabA = open([`${ADD}?draft=3`]);
    const tabB = open([`${ADD}?draft=3`]);
    const inA = within(tabA.container), inB = within(tabB.container);
    await opened("Kiran", inA);
    await opened("Kiran", inB);
    // Both tabs' boxes share an id: B's is found by its number.
    await waitFor(() => expect(inB.getByDisplayValue("KGH/2026-27/22")).toBeInTheDocument());
    fireEvent.click(inA.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
    expect(await inA.findByText(`Landed on ${LIST}`)).toBeInTheDocument();
    fireEvent.click(inB.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
    expect(await inB.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill KGH/2026-27/22 is on file" }));
    expect(create.mock.calls.map((c) => c[0].intentKey)).toEqual([DRAFT_KEY_3, DRAFT_KEY_3]);
    expect(server.bills).toHaveLength(1);
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringMatching(/^Create Failed/) }));
  }, 30000);
});

/** Draft 3 open in tabs A and B; A bills it (bill 401, under the draft's key); B, still typing, saves it: gone, its key looked up (P1). */
async function goneInTabB() {
  server.drafts["3"] = draft(3);
  const tabA = open([`${ADD}?draft=3`]);
  const tabB = open([`${ADD}?draft=3`]);
  const inA = within(tabA.container), inB = within(tabB.container);
  await opened("Kiran", inA);
  await opened("Kiran", inB);
  await waitFor(() => expect(inB.getByDisplayValue("KGH/2026-27/22")).toBeInTheDocument());
  fireEvent.click(inA.getAllByRole("button", { name: /Create Invoice/ })[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
  expect(await inA.findByText(`Landed on ${LIST}`)).toBeInTheDocument();
  fireEvent.change(inB.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
  fireEvent.click(inB.getByRole("button", { name: "Save draft" }));
  // D4, §1's notice in D4's words (CHECK-2's fixes, the features' 10.1).
  expect(await inB.findByText((_, el) => el?.getAttribute("role") === "alert"
    && /^This draft was already made into bill KGH\/2026-27\/22: LOCAL BUYER, 16-11-2026, ₹61,800\.00\./.test(el.textContent ?? ""))).toBeInTheDocument();
  return inB;
}

// The scoped review's RW-3: the gone notice's Save as a new draft sent a key of its own, and the new draft's bill booked
// the sale a second time (bills 401 and 402). Under the root fix (P1, CK-2 A 25, S-6) the key is looked up first: a
// bill under it is D4's, with no Save as a new draft, and Create and Save draft are off for the key.
describe("a draft another tab billed, then Save draft (review RW-3; the root fix's P1)", () => {
  it("is D4: both records, nothing saved, no Save as a new draft; one bill, no draft", async () => {
    const inB = await goneInTabB();
    expect(inB.getByText(/This form holds LOCAL BUYER, 16-11-2026, ₹62,830\.00\. Nothing here was saved\./)).toBeInTheDocument();
    expect(inB.queryByRole("button", { name: "Save as a new draft" })).toBeNull();
    expect(inB.getByRole("button", { name: "Save draft" })).toBeDisabled();
    expect(postKeys()).toEqual([]);
    expect(server.bills).toHaveLength(1);
    expect(server.drafts).toEqual({});
  }, 30000);
});

// The scoped review's RW-7: the server refuses a draft whose key a bill is on file under (409 already_billed).
describe("Save draft under a key a bill is on file under (review RW-7)", () => {
  // The bill the 409 names is on file, whole, as fillBill types its sale: its own page is read before it is said to hold
  // the typing (CHECK-2's fixes, DR2-2).
  const onFile = (bill: { id: number; invoice_number: string; invoice_date: string }) => {
    server.bills.push({ ...bill, party_name: "LOCAL BUYER", customer_name: "LOCAL BUYER", total_amount: "61800.00", customer: 5, business: 1,
      type_of_invoice: "outward", payment_mode: "", place_of_supply: "08", is_igst_applicable: false,
      line_items: [{ product_name: "Gold Ornaments 22K", hsn_code: "711319", unit: "gms", quantity: "10.000", rate: "6000.000", gst_tax_rate: "0.0300" }] });
    return bill;
  };
  const refusal = (bill: { id: number; invoice_number: string; invoice_date: string }) => ({
    response: { status: 409, data: {
      error: "already_billed",
      detail: `Already saved: this is bill ${bill.invoice_number} of ${bill.invoice_date.split("-").reverse().join("-")} for LOCAL BUYER. The draft wasn't kept.`,
      bill: { ...bill, party: "LOCAL BUYER" },
    } },
  });

  it("opens the bill on file in the server's words, as a bill answered already_booked does, and drops this bill's device copy", async () => {
    open();
    await fillBill();
    fireEvent(window, new Event("pagehide"));
    const key = copy().intentKey;
    const answer = refusal(onFile({ id: 81, invoice_number: "KGH/2026-27/22", invoice_date: todayLocal() }));
    post.mockRejectedValueOnce(answer);
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("Landed on /billing/invoice/81")).toBeInTheDocument();
    expect(postKeys()).toEqual([key]);
    expect(toast).toHaveBeenLastCalledWith({ title: "Bill KGH/2026-27/22 is on file", description: answer.response.data.detail });
    expect(deviceCopy()).toBeNull();
    expect(server.drafts).toEqual({});
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringMatching(/^Draft/) }));
  }, 30000);

  // A number only suggested isn't a change made since (PR 3's ruling on the re-walk's RW-1): the bill's other date is.
  // From a form whose own Create went unanswered (the scoped review's FV-2): the bill under its key may be its own. It
  // said the change wasn't on it and left for the bill, and the change went with the page; now the form stays with the
  // change, both named, and Save draft and Save off for the key (PR 3's one rule, CHECK-2's fixes, DESIGN.md §1, DR2-3).
  it("after its own Create went unanswered, a bill under the key that differs: the form stays with both named, nothing saved", async () => {
    open();
    await fillBill();
    create.mockRejectedValueOnce({ response: { status: 502, data: "<html><title>502 Bad Gateway</title></html>" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
    expect(await screen.findByText("It isn't on file yet. Save it again when ready: it can't be saved twice.")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    post.mockRejectedValueOnce(refusal(onFile({ id: 81, invoice_number: "KGH/2026-27/21", invoice_date: "2026-11-16" })));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    const said = await screen.findByText((_, el) => el?.getAttribute("role") === "alert" && /under this bill's save key/.test(el.textContent ?? ""));
    const today = todayLocal().split("-").reverse().join("-");
    expect(said).toHaveTextContent(`Bill KGH/2026-27/21 is on file under this bill's save key: LOCAL BUYER, 16-11-2026, ₹61,800.00. This form holds LOCAL BUYER, ${today}, ₹61,800.00, which isn't on bill KGH/2026-27/21.`);
    expect(within(said).getByRole("link", { name: "Open bill KGH/2026-27/21" })).toHaveAttribute("href", "/billing/invoice/81");
    expect(screen.queryByText(/Landed on/)).toBeNull();
    expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
    expect(deviceCopy()).toEqual(expect.objectContaining({ onFile: expect.objectContaining({ number: "KGH/2026-27/21" }) }));
    expect(server.drafts).toEqual({});
  }, 30000);

  it("a number only suggested, the other bill's, isn't a change made since: the server's words", async () => {
    open();
    await fillBill();
    const answer = refusal(onFile({ id: 81, invoice_number: "KGH/2026-27/21", invoice_date: todayLocal() }));
    post.mockRejectedValueOnce(answer);
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("Landed on /billing/invoice/81")).toBeInTheDocument();
    expect(toast).toHaveBeenLastCalledWith({ title: "Bill KGH/2026-27/21 is on file", description: answer.response.data.detail });
  }, 30000);


});
