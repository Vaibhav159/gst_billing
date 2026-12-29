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
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import InvoiceForm from "./InvoiceForm";

type Draft = Record<string, unknown> & { id: number; version: number; intent_key: string | null; label: string; customer: number | null;
  invoice_date: string | null; total: string; invoice_number: string; data?: Record<string, unknown> };
type Line = { quantity: string; rate: string; gst_tax_rate: string; product_name?: string; hsn_code?: string; unit?: string };
type Row = { id: number; invoice_number: string; invoice_date: string; party_name: string; customer_name: string; total_amount: string; customer: number;
  business?: number; type_of_invoice?: string; payment_mode?: string; place_of_supply?: string; is_igst_applicable?: boolean; line_items?: Line[] };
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
        // The list's row: no lines (the bill's own page has them).
        const row = server.billsByKey[q.get("intent_key")!];
        const listed = row ? (({ line_items: _lines, ...rest }) => rest)(row) : undefined;
        return Promise.resolve({ data: { count: row ? 1 : 0, results: listed ? [listed] : [] } });
      }
      // The bill's own page, whole, read before a draft is said to be that bill (CHECK-2's review, FC-11).
      const own = /^invoices\/(\d+)\/$/.exec(path);
      if (own) {
        const row = server.bills.find((b) => String(b.id) === own[1]);
        return row ? Promise.resolve({ data: clone(row) }) : Promise.reject(Object.assign(new Error("Not found"), { response: { status: 404 } }));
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
  // The forms go first: a form going writes its copy (CHECK-2's fixes, DESIGN.md §3.2), which mustn't reach the next test.
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  Object.assign(server, { drafts: {}, nextDraft: 8, bills: [], billsByKey: {}, draftAnswers: [], draftGetFails: false });
  get.mockClear(); post.mockClear(); patch.mockClear(); del.mockClear(); create.mockClear(); toast.mockClear();
});

const ADD = "/billing/invoice/add";
const KEY = "0b6f3c1e-5555-4555-8555-555555555555";
const open = (entries: string[] = [ADD]) => renderRoutes([{ path: ADD, element: <InvoiceForm mode="create" /> }], entries);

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
// Whole, as the server keeps it: sale A (CHECK-2's DR2-2; the review's FC-11 reads it before removing a draft).
const BILL_A: Row = { id: 401, invoice_number: "KGH/2026-27/22", invoice_date: "2026-11-16", party_name: "LOCAL BUYER", customer_name: "LOCAL BUYER",
  total_amount: "61800.00", customer: 5, business: 1, type_of_invoice: "outward", payment_mode: "", place_of_supply: "08", is_igst_applicable: false,
  line_items: [{ product_name: "Gold Ornaments 22K", hsn_code: "711319", unit: "gms", quantity: "10.000", rate: "6000.000", gst_tax_rate: "0.0300" }] };
const onFile = (bill: Row, key = KEY) => { server.bills.push(bill); server.billsByKey[key] = bill; };
const BILLED_A = "This draft was already made into bill KGH/2026-27/22: LOCAL BUYER, 16-11-2026, ₹61,800.00. It's gone from Drafts.";

// Changed by the root fix (P2, D3): a bill under a draft's key was that draft's bill, whatever it held. Changed again by
// CHECK-2's review (FC-11): it is that bill only when it holds the draft's typing, its lines read; else the draft opens
// as its form with D4's notice, both named, and stays in Drafts.
describe("FV-1, the opening check: a draft under a billed key is that bill only when the bill holds it (P2; FC-11)", () => {
  it("(v) another party's draft under the bill's key: opened with D4's notice, both named, and not removed", async () => {
    onFile(BILL_A);
    server.drafts["9"] = saleB(9);
    open([`${ADD}?draft=9`]);
    expect(await screen.findByText((_, el) => el?.getAttribute("role") === "alert"
      && /^This draft was already made into bill KGH\/2026-27\/22: LOCAL BUYER, 16-11-2026, ₹61,800\.00\. This form holds ROHIT VERMA, 16-11-2026, ₹12,360\.00\./.test(el.textContent ?? ""))).toBeInTheDocument();
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(del).not.toHaveBeenCalled();
    expect(server.drafts["9"]).toBeDefined();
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

// The rest of this file (FV-1's keyTaken on a draft's form, FV-2 (a) and (b): two sales under one key through Save draft)
// went with the root fix (DESIGN.md §4, P3): PR 3's ownership gives a second tab no copy of an open tab's typing, so no
// second sale gets the key (D2). What those doors answer now is in InvoiceForm.rootfix.test.tsx (D4, S4, S5, P1).
