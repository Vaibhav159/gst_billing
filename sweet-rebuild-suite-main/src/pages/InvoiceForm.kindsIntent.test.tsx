/**
 * This branch's ways into the bill form follow PR 3's walkthrough fixes (W-1, W-8, W-11; notes/pr2/walk-fixes/
 * CONTRACT.md §1). A bill from a challan's kept pieces and a bill from a saved draft send the bill's key with what they
 * are made from; a lost answer, sent again, is answered with the bill on file; the device copy written at the send keeps
 * the challan and the draft, and Restore brings them back with the key and the number; a save answered after the
 * person moved on leaves the next bill alone. A practice bill keeps no copy of a bill and sends nothing. The server here
 * books a key once, as the contract has it.
 */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { Link } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderAt, renderRoutes } from "@/test/renderRoutes";
import InvoiceForm from "./InvoiceForm";
import { deviceCopy } from "@/test/deviceCopies";

type Line = { quantity: string; rate: string; gst_tax_rate: string; product_name?: string; hsn_code?: string; unit?: string };
type Row = { id: number; invoice_number: string; invoice_date: string; party_name: string; customer_name: string; total_amount: string; customer: number;
  business?: number; type_of_invoice?: string; payment_mode?: string; place_of_supply?: string; is_igst_applicable?: boolean; line_items?: Line[] };
type Sent = { intentKey?: string; draftId?: number; challanLines?: unknown[]; invoiceNumber: string; invoice_date: string; total: number; customerId: string;
  businessId?: string; type?: string; paymentMode?: string; placeOfSupply?: string; isIGST?: boolean; items?: { qty: number; rate: number; gstRate: number; productName?: string; hsn?: string; unit?: string }[] };

const { get, post, put, patch, del, create, toast, server } = vi.hoisted(() => {
  const server = {
    next: 22,
    booked: [] as Row[],
    byKey: {} as Record<string, Row>,
    // How a create's answer comes: at once; a 502 after the server booked it; never (the server booked it); the request
    // never reaching the server; or held until the test gives it.
    answer: "now" as "now" | "502" | "never" | "lost before" | "held",
    lookupFails: false,
    hanging: [] as Array<() => void>,
    held: [] as Array<() => void>,
  };
  const unanswered = () => new Promise((_, reject) => {
    server.hanging.push(() => reject(Object.assign(new Error("Request aborted"), { code: "ECONNABORTED" })));
  });
  const book = (sent: Sent) => {
    const had = sent.intentKey ? server.byKey[sent.intentKey] : undefined;
    if (had) {
      const day = had.invoice_date.split("-").reverse().join("-");
      return { ...had, already_booked: true, detail: `Already saved: this is bill ${had.invoice_number} of ${day} for ${had.party_name}. Nothing was saved twice.` };
    }
    // As the server stores it: the firm, kind, payment, place, heads and lines too (CHECK-2's fixes, DR2-2).
    const row: Row = { id: 401 + server.booked.length, invoice_number: sent.invoiceNumber, invoice_date: sent.invoice_date, party_name: "LOCAL BUYER",
      customer_name: "LOCAL BUYER", total_amount: sent.total.toFixed(2), customer: Number(sent.customerId),
      business: Number(sent.businessId), type_of_invoice: String(sent.type ?? "OUTWARD").toLowerCase(), payment_mode: sent.paymentMode ?? "",
      place_of_supply: sent.placeOfSupply ?? "", is_igst_applicable: !!sent.isIGST,
      line_items: (sent.items ?? []).map((it) => ({ product_name: it.productName || "Item", hsn_code: it.hsn || "", unit: it.unit, quantity: Number(it.qty).toFixed(3), rate: Number(it.rate).toFixed(3), gst_tax_rate: (it.gstRate / 100).toFixed(4) })) };
    server.booked.push(row);
    if (sent.intentKey) server.byKey[sent.intentKey] = row;
    server.next += 1;
    return row;
  };
  const piece = (id: number, name: string, quantity: string) => ({
    id, product_name: name, hsn_code: "711319", unit: "gms", gst_tax_rate: "0.0300", quantity, rate: "7400.000",
    cgst: "0", sgst: "0", igst: "0", amount: "0", taxable: "0", position: id, state: "with_buyer", invoice: null,
    invoice_number: "", invoice_date: null, returned_on: null,
  });
  return {
    server,
    toast: vi.fn(),
    post: vi.fn(), put: vi.fn(), patch: vi.fn(), del: vi.fn(),
    get: vi.fn((url: string) => {
      const [path, query = ""] = url.split("?");
      const q = new URLSearchParams(query);
      if (path === "invoices/" && q.has("intent_key")) {
        if (server.lookupFails) return Promise.reject(Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" }));
        // The list's row: no lines (the bill's own page has them).
        const row = server.byKey[q.get("intent_key")!];
        const listed = row ? (({ line_items: _lines, ...rest }) => rest)(row) : undefined;
        return Promise.resolve({ data: { count: row ? 1 : 0, results: listed ? [listed] : [] } });
      }
      // The bill's own page, with its lines, read before a bill on file is said to hold the typing (CHECK-2's DR2-2).
      const own = /^invoices\/(\d+)\/$/.exec(path);
      if (own) {
        const row = server.booked.find((b) => String(b.id) === own[1]);
        return row ? Promise.resolve({ data: row }) : Promise.reject(Object.assign(new Error("Not found"), { response: { status: 404 } }));
      }
      if (path === "invoices/next_invoice_number/") return Promise.resolve({ data: { next_invoice_number: `KGH/2026-27/${server.next}` } });
      if (path === "invoices/check_duplicate/") return Promise.resolve({ data: { exists: false } });
      if (path === "delivery-challans/12/") {
        return Promise.resolve({ data: {
          id: 12, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, party_name: "LOCAL BUYER", party_address: "", party_gstin: "",
          party_state: "RAJASTHAN", place_of_supply: "08", challan_number: "DC/2026-27/14", challan_date: "2026-11-18", note: "", pieces: 2,
          with_buyer: 2, value: "0", value_with_buyer: "0", status: "open", due_date: "2027-05-18", created_by_name: "Kiran", created_at: "",
          updated_at: "", lines: [piece(101, "Gold necklace 22K", "24.180"), piece(102, "Gold bangles 22K (pair)", "20.800")],
        } });
      }
      if (path === "bill-drafts/3/") {
        return Promise.resolve({ data: {
          id: 3, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, label: "LOCAL BUYER", invoice_number: "", invoice_date: "2026-11-16",
          total: "61800.00", version: 2, intent_key: "0b6f3c1e-3333-4333-8333-333333333333", created_by_name: "Kiran", updated_by_name: "Kiran",
          created_at: "2026-11-18T10:10:00Z", updated_at: "2026-11-18T10:10:00Z",
          data: {
            form: { businessId: "1", customerId: "5", invoiceNumber: "", date: "2026-11-16", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
            items: [{ _key: "k1", productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
            numberTyped: false,
          },
        } });
      }
      if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
      return Promise.resolve({ data: [] });
    }),
    create: vi.fn(async (sent: Sent): Promise<unknown> => {
      const how = server.answer;
      if (how === "lost before") return unanswered();
      if (how === "held") return new Promise((resolve) => server.held.push(() => resolve(book(sent))));
      const reply = book(sent);
      if (how === "never") return unanswered();
      if (how === "502") throw { response: { status: 502, data: "<html><title>502 Bad Gateway</title></html>" } };
      return reply;
    }),
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
  mapDjangoInvoice: (inv: unknown) => inv,
}));
vi.mock("@/utils/api", () => ({ default: { get, post, put, patch, delete: del } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true }) }));

afterEach(() => {
  // The forms go first: a form going writes its copy (CHECK-2's fixes, DESIGN.md §3.2), which mustn't reach the next test.
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  Object.assign(server, { next: 22, booked: [], byKey: {}, answer: "now", lookupFails: false, hanging: [], held: [] });
  vi.clearAllMocks();
});

const ADD = "/billing/invoice/add";
const LIST = "/billing/invoice/list";
const DRAFT = "gst_invoice_draft";
const DRAFT_KEY_3 = "0b6f3c1e-3333-4333-8333-333333333333";
const numberBox = () => screen.getByLabelText("Invoice Number") as HTMLInputElement;
const pick = (picker: string, text: string) => { fireEvent.click(screen.getByRole("button", { name: picker })); fireEvent.click(screen.getByText(text)); };
const copy = () => deviceCopy();
const sentKey = (call: number) => (create.mock.calls[call][0] as Sent).intentKey;
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
/** The page's requests still on their way, ended with it, as a reload or a closed tab ends them. */
const endRequests = () => act(async () => { server.hanging.splice(0).forEach((end) => end()); });
async function save() {
  const calls = create.mock.calls.length;
  fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(calls + 1));
}

const fromChallan = { challanId: 12, challanNumber: "DC/2026-27/14", lines: [{ id: 101, quantity: "24.180" }, { id: 102, quantity: "10.400" }] };
const kinds = [
  {
    kind: "a bill from a challan's kept pieces",
    entry: { pathname: ADD, state: { fromChallan } },
    // The challan's number is a link of its own.
    ready: () => waitFor(() => expect(screen.getByText(/Billing 2 pieces from challan/)).toHaveTextContent("Billing 2 pieces from challan DC/2026-27/14")),
    source: { challanLines: [{ id: 101, quantity: "24.18" }, { id: 102, quantity: "10.4" }] },
    kept: { fromChallan: { challanId: 12, challanNumber: "DC/2026-27/14" } },
    key: undefined as string | undefined,
  },
  {
    kind: "a bill from a saved draft",
    entry: `${ADD}?draft=3`,
    ready: () => waitFor(() => expect(screen.getByText(/Draft saved by/)).toHaveTextContent("Draft saved by Kiran,")),
    source: { draftId: 3 },
    kept: { serverDraft: expect.objectContaining({ id: 3, version: 2 }) },
    key: DRAFT_KEY_3 as string | undefined,
  },
];

describe.each(kinds)("$kind", ({ entry, ready, source, kept, key }) => {
  const open = () => renderRoutes([{ path: ADD, element: <InvoiceForm mode="create" /> }], [entry]);
  async function opened() {
    await ready();
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/22"));
  }

  it("is created under the bill's key, with what it is made from; a lost answer, sent again, is answered with the bill on file, which opens (W-8)", async () => {
    open();
    await opened();
    server.answer = "502";
    server.lookupFails = true;
    await save();
    expect(await screen.findByText(/couldn't be checked just now/)).toBeInTheDocument();
    server.answer = "now";
    fireEvent.click(screen.getByRole("button", { name: "Confirm & Save" }));
    expect(await screen.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(sentKey(0)).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    if (key) expect(sentKey(0)).toBe(key);
    expect(sentKey(1)).toBe(sentKey(0));
    expect(create.mock.calls.map((c) => c[0])).toEqual([expect.objectContaining(source), expect.objectContaining(source)]);
    expect(server.booked).toHaveLength(1);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill KGH/2026-27/22 is on file" }));
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringMatching(/^Create Failed/) }));
  }, 30000);

  it("keeps what it is made from in the device copy written at the send; Restore brings it back with the key and the number (W-1)", async () => {
    const page = open();
    await opened();
    server.answer = "never";
    await save();
    const sent = sentKey(0);
    expect(copy()).toEqual(expect.objectContaining({ intentKey: sent, sentAt: expect.any(String), ...kept }));
    fireEvent(window, new Event("pagehide"));
    page.unmount();
    await endRequests();
    // The bill was booked, so the next number is 23; the lookup can't be had.
    server.answer = "now";
    server.lookupFails = true;
    renderAt(ADD, <InvoiceForm mode="create" />);
    expect(await screen.findByText(/^A bill for LOCAL BUYER, .+, was sent to be saved at .+\. It couldn't be checked just now\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await ready();
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/22"));
    await settle();
    expect(numberBox().value).toBe("KGH/2026-27/22");
    await save();
    expect(sentKey(1)).toBe(sent);
    expect(create.mock.calls[1][0]).toEqual(expect.objectContaining(source));
    expect(await screen.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(server.booked).toHaveLength(1);
    expect(deviceCopy()).toBeNull();
  }, 30000);

  // The scoped review's RW-2: a reload keeps the history entry, and the entry still held the challan's pieces or
  // ?draft=. The form filled from them again, under a new key, and the copy written at the send was never looked up.
  /** A reload in the middle of the save: the page and its request go, and the history entry as it is now opens again. */
  async function reloadMidSave(answer: "never" | "lost before") {
    const page = open();
    await opened();
    server.answer = answer;
    await save();
    const sent = sentKey(0);
    expect(copy()).toEqual(expect.objectContaining({ intentKey: sent, sentAt: expect.any(String), ...kept }));
    const entry = page.router.state.location;
    fireEvent(window, new Event("pagehide"));
    page.unmount();
    await endRequests();
    server.answer = "now";
    get.mockClear();
    renderRoutes([{ path: ADD, element: <InvoiceForm mode="create" /> }], [entry]);
    return { sent, entry };
  }
  /** The entry the reload opened: plain Add bill, replaced at the send, as for a duplicate (R1-8). */
  const plainEntry = expect.objectContaining({ pathname: ADD, search: "", state: null });
  const lookups = () => get.mock.calls.map((c) => String(c[0])).filter((url) => url.startsWith("invoices/?intent_key="))
    .map((url) => decodeURIComponent(url.split("=")[1]));

  it("reloaded in the middle of its save, opens a plain new bill that looks its copy up by its key: on file, it says so (W-1)", async () => {
    const { sent, entry } = await reloadMidSave("never");
    expect(await screen.findByRole("status")).toHaveTextContent(/^Already saved: bill KGH\/2026-27\/22 of \d\d-\d\d-\d{4} for LOCAL BUYER\.Open$/);
    expect(lookups()).toEqual([sent]);
    // Not filled from the challan or the draft again.
    expect(get.mock.calls.map((c) => String(c[0])).filter((url) => /^(delivery-challans|bill-drafts)\//.test(url))).toEqual([]);
    expect(screen.queryByText(/Billing 2 pieces from challan|Draft saved by/)).toBeNull();
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Draft not opened" }));
    expect(deviceCopy()).toBeNull();
    expect(entry).toEqual(plainEntry);
  }, 30000);

  it("reloaded in the middle of its save, not on file: Restore brings back what it is made from, and Create sends it again under its key", async () => {
    const { sent, entry } = await reloadMidSave("lost before");
    expect(await screen.findByText(/^A bill for LOCAL BUYER, .+, was sent to be saved at .+ and isn't on file yet\. Restore it to save it\? Saving it again can't book it twice\.$/)).toBeInTheDocument();
    expect(lookups()).toEqual([sent]);
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await ready();
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/22"));
    await save();
    expect(sentKey(1)).toBe(sent);
    expect(create.mock.calls[1][0]).toEqual(expect.objectContaining(source));
    expect(await screen.findByText(`Landed on ${LIST}`)).toBeInTheDocument();
    expect(server.booked).toHaveLength(1);
    expect(entry).toEqual(plainEntry);
  }, 30000);

  it("answered after the person moved on, leaves the next bill where it is and keeps its device copy (W-11)", async () => {
    const page = renderRoutes([
      { path: LIST, element: <><p>The invoice list</p><Link to={ADD}>New Invoice</Link></> },
      { path: ADD, element: <InvoiceForm mode="create" /> },
    ], [LIST, entry], 1);
    await opened();
    server.answer = "held";
    await save();
    const first = sentKey(0);
    await act(() => page.router.navigate(-1));
    expect(screen.getByText("The invoice list")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "New Invoice" }));
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/22"));
    pick("Customer: Search Customer", "LOCAL BUYER");
    fireEvent.change(numberBox(), { target: { value: "P-23" } });
    fireEvent(window, new Event("pagehide"));
    expect(copy().intentKey).not.toBe(first);
    await act(async () => { server.held.splice(0).forEach((answer) => answer()); await new Promise((r) => setTimeout(r, 50)); });
    expect(page.router.state.location.pathname).toBe(ADD);
    expect(page.router.state.location.search).toBe("");
    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).toBeNull();
    expect(numberBox().value).toBe("P-23");
    const next = copy();
    expect(next).toEqual(expect.objectContaining({ form: expect.objectContaining({ invoiceNumber: "P-23" }) }));
    expect(next.intentKey).not.toBe(first);
    expect(next.fromChallan).toBeUndefined();
    expect(next.serverDraft).toBeUndefined();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Invoice Created", description: expect.stringContaining("KGH/2026-27/22") }));
  }, 30000);
});

describe("a practice bill", () => {
  async function review() {
    localStorage.setItem("gst_last_user", "7");
    renderAt("/billing/practice", <InvoiceForm mode="create" kind="practice" />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Business: KIRAN GOLD HOUSE" })).toBeInTheDocument());
    pick("Customer: Search Customer", "LOCAL BUYER");
    pick("Product, line 1: Search Product", "Gold Ornaments 22K");
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "4.5" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "7400" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Save practice bill/ })[0]);
    return screen.findByRole("dialog", { name: "Review invoice before saving" });
  }

  // The rebase put PR 3's copy written at the send behind `if (!isPractice)`.
  it("writes no device copy of a bill when it is saved, and sends nothing", async () => {
    const billsOwn = JSON.stringify({ form: { businessId: "1", customerId: "5", invoiceNumber: "77" }, items: [], intentKey: "0b6f3c1e-1111-4222-8333-444455556666" });
    localStorage.setItem(DRAFT, billsOwn);
    await review();
    fireEvent.click(screen.getByRole("button", { name: /Confirm & Save/ }));
    expect(await screen.findByText("Landed on /billing/practice/1/print")).toBeInTheDocument();
    expect(localStorage.getItem(DRAFT)).toBe(billsOwn);
    expect({ post: post.mock.calls, put: put.mock.calls, patch: patch.mock.calls, delete: del.mock.calls, create: create.mock.calls })
      .toEqual({ post: [], put: [], patch: [], delete: [], create: [] });
  }, 30000);

  // W-20: the second click of a double-click on Save practice bill landed on the review's backdrop and closed it.
  it("opens its review on a double-click of Save practice bill, and it stays open; a click of its own on the backdrop still closes it", async () => {
    const sheet = await review();
    fireEvent.click(sheet, { detail: 2 });
    expect(screen.getByRole("dialog", { name: "Review invoice before saving" })).toBeInTheDocument();
    fireEvent.click(sheet, { detail: 1 });
    expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull();
  }, 30000);
});
