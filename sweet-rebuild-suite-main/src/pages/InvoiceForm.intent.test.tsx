/**
 * One intent, one bill (walkthrough W-1; notes/pr2/walk-fixes/CONTRACT.md §1, §6). A bill saved while the page wasn't
 * looking came back as "an unsaved draft"; Restore gave it the next number, and Save booked the same sale again (seen
 * 8 times). Each bill typed now carries one key, kept with its device copy and sent with every create of it; a copy
 * whose Save was sent is looked up before it is offered, keeps its number, and the server answers a second send of
 * it with the bill on file (`already_booked`). The server here books a key once, as the contract has it.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import InvoiceForm from "./InvoiceForm";
import { deviceCopies, deviceCopy } from "@/test/deviceCopies";
import { holdCopy } from "@/utils/billCopies";
import { invoiceCreateBody } from "@/utils/invoiceBody";

type Line = { quantity: string; rate: string; gst_tax_rate: string; product_name?: string; hsn_code?: string; unit?: string };
type Row = { id: number; invoice_number: string; invoice_date: string; party_name: string; customer_name: string; total_amount?: string; customer?: number;
  business?: number; business_name?: string; type_of_invoice?: string; payment_mode?: string; place_of_supply?: string; is_igst_applicable?: boolean; line_items?: Line[];
  created_at?: string; updated_at?: string };
type Sent = { intentKey?: string; invoiceNumber: string; invoice_date: string; overrideWarnings?: boolean; total: number; customerId: string;
  businessId?: string; type?: string; paymentMode?: string; placeOfSupply?: string; isIGST?: boolean; items?: { qty: number; rate: number; gstRate: number }[] };

const { get, create, update, server, toast, device } = vi.hoisted(() => {
  const server = {
    next: 81,
    // The server's book, and each key's bill on it.
    booked: [] as Row[],
    byKey: {} as Record<string, Row>,
    // How a create's answer comes: at once; never (the page is gone first); after the time limit; or the request
    // never reaches the server at all.
    answer: "now" as "now" | "never" | "late" | "lost before",
    lookupFails: false,
    lookups: [] as string[],
    // A look-up held until the test lets it through, and the bill's own page failing to read (the code review's CF-2, CF-3).
    gate: null as null | Promise<void>,
    readFails: false,
    // The real create's one number a year per firm (409 duplicate_invoice_number), when on.
    unique: false,
    // A create held until the test answers it with `held()`.
    hold: false,
    held: null as null | (() => void),
    // The requests a page left unanswered: a reload ends them, as it ends the page that sent them.
    hanging: [] as Array<() => void>,
    // The real create's body (utils/invoiceBody.ts), set once the modules load.
    bodyOf: null as null | ((sent: Sent) => Record<string, unknown>),
  };
  const unanswered = () => new Promise((_, reject) => {
    server.hanging.push(() => reject(Object.assign(new Error("Request aborted"), { code: "ECONNABORTED" })));
  });
  const words = (row: Row) => `bill ${row.invoice_number} of ${row.invoice_date.split("-").reverse().join("-")} for ${row.party_name}`;
  // Each line from the create's own body, as the server keeps it (services/line_items.py): a name cut at 255, a blank one
  // "Item", the HSN as sent, the unit as sent, the figures to 3 places and the GST rate to 4 (CHECK-3's C3-1).
  const lines = (sent: Sent): Line[] => ((server.bodyOf?.(sent)?.line_items ?? []) as Record<string, unknown>[]).map((l) => ({
    product_name: Array.from(String(l.product_name ?? "")).slice(0, 255).join("") || "Item", hsn_code: String(l.hsn_code || ""),
    unit: String(l.unit ?? "").trim(), quantity: Number(l.quantity).toFixed(3), rate: Number(l.rate).toFixed(3),
    gst_tax_rate: Number(l.gst_tax_rate).toFixed(4),
  }));
  const book = (sent: Sent) => {
    const had = sent.intentKey ? server.byKey[sent.intentKey] : undefined;
    if (had) return { ...had, already_booked: true, detail: `Already saved: this is ${words(had)}. Nothing was saved twice.` };
    const clash = server.unique ? server.booked.find((b) => b.invoice_number === sent.invoiceNumber) : undefined;
    if (clash) {
      throw Object.assign(new Error("Request failed with status code 409"), { response: { status: 409, data: {
        error: "duplicate_invoice_number",
        detail: `An outward invoice with this number already exists for this business in the same financial year: ${words(clash)}.`,
      } } });
    }
    // As the server stores it: the firm, kind, payment, place, heads and lines too (CHECK-2's fixes, DR2-2).
    const row: Row = { id: 401 + server.booked.length, invoice_number: sent.invoiceNumber, invoice_date: sent.invoice_date,
      party_name: "LOCAL BUYER", customer_name: "LOCAL BUYER", total_amount: sent.total.toFixed(2), customer: Number(sent.customerId),
      business: Number(sent.businessId), type_of_invoice: String(sent.type ?? "OUTWARD").toLowerCase(), payment_mode: sent.paymentMode ?? "",
      place_of_supply: sent.placeOfSupply ?? "", is_igst_applicable: !!sent.isIGST,
      line_items: lines(sent) };
    server.booked.push(row);
    if (sent.intentKey) server.byKey[sent.intentKey] = row;
    server.next += 1;
    return row;
  };
  const answer = (url: string) => {
    const [path, query = ""] = url.split("?");
    const q = new URLSearchParams(query);
    if (path === "invoices/" && q.has("intent_key")) {
      const key = q.get("intent_key")!;
      server.lookups.push(key);
      const reply = () => {
        if (server.lookupFails) return Promise.reject(Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" }));
        const row = server.byKey[key];
        // The list's row: no lines (the bill's own page has them).
        const listed = row ? (({ line_items: _lines, ...rest }) => rest)(row) : undefined;
        return Promise.resolve({ data: { count: row ? 1 : 0, results: listed ? [listed] : [] } });
      };
      return server.gate ? server.gate.then(reply) : reply();
    }
    const own = /^invoices\/(\d+)\/$/.exec(path);
    if (own && own[1] !== "9") {
      if (server.lookupFails || server.readFails) return Promise.reject(Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" }));
      const row = server.booked.find((b) => String(b.id) === own[1]);
      return row ? Promise.resolve({ data: row }) : Promise.reject(Object.assign(new Error("Not found"), { response: { status: 404 } }));
    }
    if (path === "invoices/next_invoice_number/") return Promise.resolve({ data: { next_invoice_number: `KGH/2026-27/${server.next}` } });
    if (path === "invoices/check_duplicate/") return Promise.resolve({ data: { exists: false, message: "" } });
    if (path === "invoices/9/") {
      return Promise.resolve({ data: {
        id: 9, business: 1, customer: 5, invoice_number: "U-1", invoice_date: "2026-09-14", type_of_invoice: "outward",
        payment_mode: "", is_igst_applicable: false, customer_name: "LOCAL BUYER", business_name: "KIRAN GOLD HOUSE",
        line_items: [{ id: 7, product_name: "Gold Ornaments 22K", hsn_code: "711319", gst_tax_rate: "0.03", quantity: "10.000",
          rate: "6000.000", amount: "61800.000", cgst: "900.000", sgst: "900.000", igst: "0.000", unit: "gms" }],
      } });
    }
    if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
    return Promise.resolve({ data: [] });
  };
  return {
    server,
    device: { phone: false, mode: "expert" as "easy" | "expert" },
    toast: vi.fn(),
    get: vi.fn(answer),
    update: vi.fn().mockResolvedValue({}),
    create: vi.fn(async (sent: Sent): Promise<unknown> => {
      const how = server.answer;
      if (how === "lost before") return unanswered();
      if (server.hold) {
        return new Promise((resolve, reject) => { server.held = () => { try { resolve(book(sent)); } catch (e) { reject(e); } }; });
      }
      const reply = book(sent);
      if (how === "never") return unanswered();
      if (how === "late") throw Object.assign(new Error("timeout of 45000ms exceeded"), { code: "ECONNABORTED" });
      return reply;
    }),
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" },
    { id: "8", name: "Gold Ornaments 18K", hsn: "711319", gstRate: 3, defaultUnit: "gms" },
    { id: "9", name: "Silver Utensils", hsn: "711411", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
  mapDjangoInvoice: (inv: unknown) => inv,
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn() } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => device.phone }));
vi.mock("@/contexts/MobileModeContext", () => ({ useMobileMode: () => ({ mobileMode: device.mode, setMobileMode: vi.fn() }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

server.bodyOf = invoiceCreateBody as (sent: Sent) => Record<string, unknown>;

const DRAFT_KEY = "gst_invoice_draft";
// The offer's words, naming the bill (CHECK-2's fixes, DESIGN.md §7): one never sent, and one whose Save was sent.
const UNSENT = /wasn't saved\. Restore it\?/;
const SENT = /was sent to be saved at /;

afterEach(() => {
  // The forms go first: a form going writes its copy (CHECK-2's fixes, DESIGN.md §3.2), which mustn't reach the next test.
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  Object.assign(server, { next: 81, booked: [], byKey: {}, answer: "now", lookupFails: false, lookups: [], hanging: [], unique: false, hold: false, held: null, gate: null, readFails: false });
  Object.assign(device, { phone: false, mode: "expert" });
  create.mockClear(); get.mockClear(); update.mockClear(); toast.mockClear();
});

type Entry = string | { pathname: string; state?: unknown };
const ADD = "/billing/invoice/add";
const open = (entries: Entry[] = [ADD], index?: number) => renderRoutes([
  { path: ADD, element: <InvoiceForm mode="create" /> },
  { path: "/billing/invoice/edit/:id", element: <InvoiceForm mode="edit" /> },
], entries, index);

const numberBox = () => screen.getByLabelText("Invoice Number") as HTMLInputElement;
const pick = (picker: string, text: string) => { fireEvent.click(screen.getByRole("button", { name: picker })); fireEvent.click(screen.getByText(text)); };
/** A sale of 10 g at ₹6,000 to LOCAL BUYER on 14 Sep, its number the suggested one. */
async function typeBill() {
  await waitFor(() => expect(numberBox().value).toBe(`KGH/2026-27/${server.next}`));
  fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-09-14" } });
  pick("Customer: Search Customer", "LOCAL BUYER");
  pick("Product, line 1: Search Product", "Gold Ornaments 22K");
  fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
}
async function save(button: "Confirm & Save" | "Save & next bill" = "Confirm & Save") {
  const calls = create.mock.calls.length;
  fireEvent.click(screen.getAllByRole("button", { name: device.phone ? /^Create$/ : /Create Invoice/ })[0]);
  fireEvent.click(await screen.findByRole("button", { name: button }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(calls + 1));
}
const sentKey = (call: number) => (create.mock.calls[call][0] as Sent).intentKey;
const copy = () => deviceCopy();
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
/** A bill on file under `key`, as the server stores it: by default the test's sale, 10 g at ₹6,000 to LOCAL BUYER on 14 Sep. */
const onFile = (key: string, over: Partial<Row> = {}) => {
  const row: Row = { id: 401 + server.booked.length, invoice_number: "KGH/2026-27/81", invoice_date: "2026-09-14", party_name: "LOCAL BUYER",
    customer_name: "LOCAL BUYER", total_amount: "61800.00", customer: 5, business: 1, type_of_invoice: "outward", payment_mode: "",
    place_of_supply: "08", is_igst_applicable: false, line_items: [{ product_name: "Gold Ornaments 22K", hsn_code: "711319", unit: "gms", quantity: "10.000",
      rate: "6000.000", gst_tax_rate: "0.0300" }], ...over };
  server.booked.push(row);
  server.byKey[key] = row;
  return row;
};
// The notice for a bill under the form's key that isn't this one (CHECK-2's fixes, DESIGN.md §1, §9b DR2-3, DR2-4).
const notice = () => screen.findByText((_, el) => el?.getAttribute("role") === "alert" && /under this bill's save key/.test(el.textContent ?? ""));
/** The page's requests still on their way, ended with it: a reload, a closed tab or Back to another site ends both. */
const endRequests = () => act(async () => { server.hanging.splice(0).forEach((end) => end()); });
const ended = async (page: Page) => { page.unmount(); await endRequests(); };

describe("the bill's key (CONTRACT.md §1.1)", () => {
  it("is made when the bill starts, kept with its device copy, and sent unchanged with every create, a refused one's retry too", async () => {
    open();
    await typeBill();
    fireEvent(window, new Event("pagehide"));
    const key = copy().intentKey;
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    create.mockRejectedValueOnce({ response: { status: 400, data: { invoice_date: ["Enter a valid date."] } } });
    await save();
    await screen.findByRole("button", { name: "Confirm & Save" });
    fireEvent.click(screen.getByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(sentKey(0)).toBe(key);
    expect(sentKey(1)).toBe(key);
    expect(await screen.findByText("Landed on /billing/invoice/list")).toBeInTheDocument();
  }, 30000);

  it("is new for the bill after Save & next bill", async () => {
    open();
    await typeBill();
    await save("Save & next bill");
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/82"));
    pick("Customer: Search Customer", "LOCAL BUYER");
    pick("Product, line 1: Search Product", "Gold Ornaments 22K");
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "5000" } });
    await save("Save & next bill");
    expect(sentKey(1)).toBeTruthy();
    expect(sentKey(1)).not.toBe(sentKey(0));
    expect(server.booked).toHaveLength(2);
  }, 30000);

  it("is new for a duplicate of a bill, not the device copy's", async () => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ form: { businessId: "1", customerId: "5", invoiceNumber: "77" }, items: [],
      numberTyped: true, intentKey: "0b6f3c1e-1111-4222-8333-444455556666" }));
    const duplicateFrom = { businessId: "1", customerId: "5", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08",
      items: [{ productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: 10, rate: 6000, amount: 61800, cgst: 900, sgst: 900, igst: 0, unit: "gms" }] };
    open([{ pathname: ADD, state: { duplicateFrom } }]);
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/81"));
    await save();
    expect(sentKey(0)).toMatch(/^[0-9a-f-]{36}$/);
    expect(sentKey(0)).not.toBe("0b6f3c1e-1111-4222-8333-444455556666");
  }, 30000);

  // A copy whose Save was sent gets its key back (W-1, below). One never sent gets a key of its own: the tab it came from
  // may still be typing it under its key (the re-walk's RW-1).
  it("comes back with a restored device copy never sent: one typing is one intent, in whichever tab it is saved (the re-walk's review, RV-1)", async () => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      form: { businessId: "1", customerId: "5", invoiceNumber: "P-77", date: "2026-09-14", type: "OUTWARD", paymentMode: "", isIGST: false },
      items: [{ productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
      numberTyped: true, intentKey: "0b6f3c1e-1111-4222-8333-444455556666" }));
    open();
    expect(await screen.findByText(UNSENT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(numberBox().value).toBe("P-77"));
    await save();
    expect(sentKey(0)).toBe("0b6f3c1e-1111-4222-8333-444455556666");
    expect(localStorage.getItem("gst_invoice_draft_restored")).toBeNull();
    // A copy never sent is looked up too, once (review R1-5): not on file, it is offered as a draft, as before.
    expect(server.lookups).toEqual(["0b6f3c1e-1111-4222-8333-444455556666"]);
  }, 30000);

  it("can be handed to the form, as a saved draft will hand its own", async () => {
    open([{ pathname: ADD, state: { intentKey: "draft-9-0b6f3c1e-1111-4222" } }]);
    await typeBill();
    await save();
    expect(sentKey(0)).toBe("draft-9-0b6f3c1e-1111-4222");
  }, 30000);

  // Review R1-8: the history entry kept the handed key, so a reload or Back handed it to the next bill, whose Save was
  // then answered with the draft's bill (already_booked) and never saved.
  it("handed in the history entry, is cleared from it when the save is sent: a reload after Save & next bill gives the next bill its own", async () => {
    const page = open([{ pathname: ADD, state: { intentKey: "draft-9-0b6f3c1e-1111-4222" } }]);
    await typeBill();
    await save("Save & next bill");
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/82"));
    const kept = page.router.state.location;
    expect((kept.state as { intentKey?: string } | null)?.intentKey).toBeUndefined();
    page.unmount();
    open([{ pathname: kept.pathname, state: kept.state }]);
    await typeBill();
    await save();
    expect(sentKey(1)).not.toBe("draft-9-0b6f3c1e-1111-4222");
    expect(server.booked).toHaveLength(2);
  }, 30000);

  it("isn't sent with an edit", async () => {
    open(["/billing/invoice/edit/9"]);
    await waitFor(() => expect(screen.getByDisplayValue("U-1")).toBeInTheDocument());
    fireEvent.change(screen.getByDisplayValue("U-1"), { target: { value: "U-1A" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1]).not.toHaveProperty("intentKey");
    expect(create).not.toHaveBeenCalled();
  }, 30000);
});

describe("a device copy saved before bills had keys", () => {
  it("is given a key on restore and treated as never sent: a suggested number taken since is asked for afresh (B-01)", async () => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      form: { businessId: "1", customerId: "5", invoiceNumber: "KGH/2026-27/81", date: "2026-09-14", type: "OUTWARD", paymentMode: "", isIGST: false },
      items: [{ productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
      numberTyped: false, savedAt: "2026-09-14T10:00:00.000Z" }));
    server.next = 82;
    open();
    expect(await screen.findByText(UNSENT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/82"));
    await save();
    expect(sentKey(0)).toMatch(/^[0-9a-f-]{36}$/);
    expect(server.lookups).toEqual([]);
  }, 30000);
});

// Review R1-5: only a copy whose Save was sent was looked up. Tab A typing a bill and tab B restoring its copy and
// saving it left tab A to write the copy again, and the next Add bill offered it as "an unsaved draft" of a bill on
// file; Restore gave it a fresh number, and Save said "Already saved".
describe("a device copy never sent, with a key", () => {
  const unsent = () => localStorage.setItem(DRAFT_KEY, JSON.stringify({
    form: { businessId: "1", customerId: "5", invoiceNumber: "KGH/2026-27/81", date: "2026-09-14", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
    items: [{ productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
    numberTyped: false, intentKey: "0b6f3c1e-1111-4222-8333-444455556666", sentAt: null, total: 61800 }));

  it("is looked up, and when its bill is on file (saved from another tab) is shown as saved, and its copy goes", async () => {
    unsent();
    onFile("0b6f3c1e-1111-4222-8333-444455556666");
    open();
    expect(await screen.findByText("Already saved: bill KGH/2026-27/81 of 14-09-2026 for LOCAL BUYER.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open" })).toHaveAttribute("href", "/billing/invoice/401");
    expect(screen.queryByText(UNSENT)).toBeNull();
    expect(screen.queryByRole("button", { name: /Restore/ })).toBeNull();
    expect(deviceCopy()).toBeNull();
  }, 30000);

  it("is offered as today's draft when the lookup can't be had", async () => {
    unsent();
    server.lookupFails = true;
    open();
    expect(await screen.findByText(UNSENT)).toBeInTheDocument();
    expect(server.lookups).toEqual(["0b6f3c1e-1111-4222-8333-444455556666"]);
  }, 30000);
});

// The eight sightings (RESULT.md, W-1): six are the bill form's own, in five ways; the two through drafts are the
// features lane's. In each the server saved the bill and the page never heard its answer.
type Page = ReturnType<typeof open>;
const hide = () => {
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
};
const ways: { way: string; phone?: boolean; entries?: Entry[]; answer?: "never" | "late"; leave: (page: Page) => Promise<void> | void }[] = [
  { way: "a refresh mid-save (AARAV 493/494; KIRAN 513/514)", leave: (page) => { fireEvent(window, new Event("pagehide")); page.unmount(); } },
  { way: "the tab closed mid-save (AARAV 495/497)", leave: (page) => { hide(); fireEvent(window, new Event("pagehide")); page.unmount(); } },
  {
    way: "Back mid-save, Add bill opened as a page of its own (AARAV 491/492)",
    entries: ["/elsewhere", ADD],
    leave: async (page) => { await act(() => page.router.navigate(-1)); expect(screen.getByText("Landed on /elsewhere")).toBeInTheDocument(); page.unmount(); },
  },
  { way: "a phone's refresh mid-save, in Easy (AARAV 590/591)", phone: true, leave: (page) => { hide(); page.unmount(); } },
  {
    way: "a save never answered, then a refresh (KIRAN 543/544)",
    answer: "late",
    leave: async (page) => { await settle(); fireEvent(window, new Event("pagehide")); page.unmount(); },
  },
];

describe.each(ways)("W-1: $way", ({ phone, entries, answer = "never", leave }) => {
  async function savedUnheard() {
    device.phone = !!phone;
    device.mode = phone ? "easy" : "expert";
    const page = open(entries ?? [ADD], entries ? entries.length - 1 : undefined);
    await typeBill();
    server.answer = answer;
    // Past the time limit the page looks the bill up itself (W-7): here it can't, so the person refreshes.
    if (answer === "late") server.lookupFails = true;
    await save();
    const key = sentKey(0);
    if (answer === "late") expect(await screen.findByText(/couldn't be checked just now/)).toBeInTheDocument();
    expect(copy()).toEqual(expect.objectContaining({ intentKey: key, sentAt: expect.any(String) }));
    await leave(page);
    await endRequests();
    server.answer = "now";
    server.lookupFails = false;
    return key;
  }

  it("is looked up when Add bill opens again, shown as saved with a way to open it, and its copy goes", async () => {
    const key = await savedUnheard();
    open();
    expect(await screen.findByText("Already saved: bill KGH/2026-27/81 of 14-09-2026 for LOCAL BUYER.")).toBeInTheDocument();
    expect(server.lookups.at(-1)).toBe(key);
    expect(screen.getByRole("link", { name: "Open" })).toHaveAttribute("href", "/billing/invoice/401");
    expect(screen.queryByRole("button", { name: /Restore/ })).toBeNull();
    expect(screen.queryByText(UNSENT)).toBeNull();
    expect(deviceCopy()).toBeNull();
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("when the lookup can't be had, comes back with its own number, and its second save carries the first key: the bill on file opens, and nothing is made", async () => {
    const key = await savedUnheard();
    server.lookupFails = true;
    open();
    expect(await screen.findByText(SENT)).toBeInTheDocument();
    expect(screen.queryByText(UNSENT)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    // Not the next number (82): the bill keeps the number it was sent with.
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/81"));
    await settle();
    expect(numberBox().value).toBe("KGH/2026-27/81");
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringMatching(/can't be saved twice/) }));
    await save();
    expect(sentKey(1)).toBe(key);
    expect(await screen.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      description: "Already saved: this is bill KGH/2026-27/81 of 14-09-2026 for LOCAL BUYER. Nothing was saved twice.",
    }));
    expect(server.booked).toHaveLength(1);
    expect(deviceCopy()).toBeNull();
  }, 30000);
});

describe("W-1: a sent bill that isn't on file", () => {
  it("is offered back in true words, keeps its number, and is saved once", async () => {
    const page = open();
    await typeBill();
    server.answer = "lost before";
    await save();
    const key = sentKey(0);
    fireEvent(window, new Event("pagehide"));
    await ended(page);
    server.answer = "now";
    open();
    // What the page knows: not on file yet (review R1-2).
    expect(await screen.findByText(/was sent to be saved at .+ and isn't on file yet\. Restore it to save it\? Saving it again can't book it twice\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/81"));
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: "It isn't on file yet, so it's back on the form, with its number." }));
    // Looked up on opening, and once more at Restore.
    expect(server.lookups).toEqual([key, key]);
    await save();
    expect(sentKey(1)).toBe(key);
    expect(await screen.findByText("Landed on /billing/invoice/list")).toBeInTheDocument();
    expect(server.booked).toHaveLength(1);
  }, 30000);

  // Review R1-2: Restore took the copy as it was offered, though the bill could have been saved since (its own late
  // answer, or another tab).
  it("is looked up once more at Restore: on file since it was offered, it is shown as saved and not put back", async () => {
    const page = open();
    await typeBill();
    server.answer = "lost before";
    await save();
    const key = sentKey(0)!;
    fireEvent(window, new Event("pagehide"));
    await ended(page);
    server.answer = "now";
    open();
    await screen.findByText(/isn't on file yet/);
    onFile(key);
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    expect(await screen.findByText("Already saved: bill KGH/2026-27/81 of 14-09-2026 for LOCAL BUYER.")).toBeInTheDocument();
    expect(server.lookups).toEqual([key, key]);
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Bill restored" }));
    expect(deviceCopy()).toBeNull();
    expect(screen.getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("");
  }, 30000);
});

// Review R1-1: a copy changed after a lost answer, found on file on opening: the changes went with the copy, and the
// notice said only "Already saved". Then "first saved … open the bill and edit it", with the copy gone, which lost a
// sale when the bill was another's (CHECK-2's C2-1, C2-2): now the copy stays, and both are named (DESIGN.md §1).
describe("W-1: a device copy changed after its save went unanswered", () => {
  it("found on file on opening, is offered with both named, and kept: restored, Save is off and the way is bill N", async () => {
    const page = open();
    await typeBill();
    server.answer = "late";
    server.lookupFails = true;
    await save();
    await screen.findByText(/couldn't be checked just now/);
    // The rate was wrong: corrected, and the page closed before it was saved again.
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
    fireEvent(window, new Event("pagehide"));
    expect(copy()).toEqual(expect.objectContaining({ sentAt: expect.any(String), total: 62830 }));
    await ended(page);
    server.answer = "now";
    server.lookupFails = false;
    open();
    // What differs is named with both sides (the code review's CF-4).
    expect(await screen.findByText("A bill for LOCAL BUYER, ₹62,830.00, typed here isn't what is on file under its save key: "
      + "bill KGH/2026-27/81 of 14-09-2026 for LOCAL BUYER, ₹61,800.00. What differs: the total (₹61,800.00 on file, ₹62,830.00 here); "
      + "the line's rate (₹6,000.00 on file, ₹6,100.00 here). Restore it to compare, or discard it.")).toBeInTheDocument();
    expect(deviceCopy()).toEqual(expect.objectContaining({ total: 62830 }));
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    const said = await notice();
    // Its own first send may be bill N: not "another bill" (DR2-3).
    expect(said).toHaveTextContent("Bill KGH/2026-27/81 is on file under this bill's save key: LOCAL BUYER, 14-09-2026, ₹61,800.00. "
      + "This form holds LOCAL BUYER, 14-09-2026, ₹62,830.00, which isn't on bill KGH/2026-27/81.");
    expect(within(said).getByRole("link", { name: "Open bill KGH/2026-27/81" })).toHaveAttribute("href", "/billing/invoice/401");
    expect(screen.getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("6100");
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    expect(await screen.findByRole("button", { name: "Confirm & Save" })).toBeDisabled();
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("written before copies kept their total, isn't shown to hold it: offered with both named, not dropped (DR2-2)", async () => {
    const key = "0b6f3c1e-1111-4222-8333-444455556666";
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      form: { businessId: "1", customerId: "5", invoiceNumber: "KGH/2026-27/81", date: "2026-09-14", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
      items: [{ productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
      numberTyped: true, intentKey: key, sentAt: "2026-09-14T10:00:00.000Z" }));
    onFile(key);
    open();
    expect(await screen.findByText(/^A bill for LOCAL BUYER typed here isn't what is on file under its save key: bill KGH\/2026-27\/81 of 14-09-2026/)).toBeInTheDocument();
    expect(localStorage.getItem(DRAFT_KEY)).not.toBeNull();
  }, 30000);

  it("whose bill holds all of it is shown as saved and goes (a guard)", async () => {
    const key = "0b6f3c1e-1111-4222-8333-444455556666";
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      form: { businessId: "1", customerId: "5", invoiceNumber: "KGH/2026-27/81", date: "2026-09-14", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
      items: [{ productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
      numberTyped: true, intentKey: key, sentAt: "2026-09-14T10:00:00.000Z", total: 61800 }));
    onFile(key);
    open();
    expect(await screen.findByText("Already saved: bill KGH/2026-27/81 of 14-09-2026 for LOCAL BUYER.")).toBeInTheDocument();
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  }, 30000);

  // DR2-2: the same total, sent to the buyer instead of sold at the counter, or paid on credit: not "Already saved".
  it("whose bill differs only by the payment or the place of supply isn't taken for it", async () => {
    const key = "0b6f3c1e-1111-4222-8333-444455556666";
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      form: { businessId: "1", customerId: "5", invoiceNumber: "KGH/2026-27/81", date: "2026-09-14", type: "OUTWARD", paymentMode: "credit", isIGST: false, placeOfSupply: "08" },
      items: [{ productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
      numberTyped: true, intentKey: key, sentAt: "2026-09-14T10:00:00.000Z", total: 61800 }));
    onFile(key, { payment_mode: "cash" });
    open();
    expect(await screen.findByText(/typed here isn't what is on file under its save key/)).toBeInTheDocument();
    expect(screen.queryByText(/^Already saved/)).toBeNull();
  }, 30000);
});

// CHECK-3's C3-1 (A prod, prod2, unit, prodc; B P3): after a lost answer, a correction to only a line's product, its
// purity, its HSN or its unit was "Already saved … Nothing was saved twice.", the copy dropped and the bill left as it
// was. What the form holds is what its create sends, every field of it, so these are named and kept.
describe("CHECK-3's C3-1: a correction to a line's product, purity, HSN or unit after a lost answer", () => {
  const lostThenCorrected = async (correct: () => void) => {
    const page = open();
    await typeBill();
    server.answer = "late";
    server.lookupFails = true;
    await save();
    await screen.findByText(/couldn't be checked just now/);
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    correct();
    server.answer = "now";
    server.lookupFails = false;
    return page;
  };
  const product = (name: string) => pick("Product, line 1: Gold Ornaments 22K", name);

  it("the product and HSN (A prod, B P3): saved again, both named with what differs, the typing kept, nothing booked", async () => {
    await lostThenCorrected(() => product("Silver Utensils"));
    await save();
    const said = await notice();
    expect(said).toHaveTextContent("Bill KGH/2026-27/81 is on file under this bill's save key: LOCAL BUYER, 14-09-2026, ₹61,800.00.");
    expect(said).toHaveTextContent("What differs: the line's product (Gold Ornaments 22K on file, Silver Utensils here); the line's HSN (711319 on file, 711411 here).");
    expect(screen.queryByText(/Nothing was saved twice/)).toBeNull();
    expect(screen.getByRole("button", { name: "Product, line 1: Silver Utensils" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm & Save" })).toBeDisabled();
    expect(server.booked).toHaveLength(1);
    expect(copy()).toEqual(expect.objectContaining({ items: [expect.objectContaining({ productName: "Silver Utensils", hsn: "711411" })] }));
  }, 30000);

  it("the purity alone, the same HSN (A prod2): named, not dropped", async () => {
    await lostThenCorrected(() => product("Gold Ornaments 18K"));
    await save();
    expect(await notice()).toHaveTextContent("What differs: the line's product (Gold Ornaments 22K on file, Gold Ornaments 18K here).");
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("the unit alone (A unit): named, not dropped", async () => {
    await lostThenCorrected(() => fireEvent.change(screen.getByRole("combobox", { name: "Unit, line 1" }), { target: { value: "tola" } }));
    await save();
    expect(await notice()).toHaveTextContent("What differs: the line's unit (gms on file, tola here).");
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("the product, then the tab closed (A prodc): Add bill offers the copy as differing, not \"Already saved\", and keeps it", async () => {
    const page = await lostThenCorrected(() => product("Silver Utensils"));
    fireEvent(window, new Event("pagehide"));
    await ended(page);
    open();
    expect(await screen.findByText(/typed here isn't what is on file under its save key: bill KGH\/2026-27\/81 of 14-09-2026 for LOCAL BUYER, ₹61,800\.00\. What differs: the line's product \(Gold Ornaments 22K on file, Silver Utensils here\); the line's HSN \(711319 on file, 711411 here\)\./)).toBeInTheDocument();
    expect(screen.queryByText(/^Already saved/)).toBeNull();
    expect(copy()).toEqual(expect.objectContaining({ items: [expect.objectContaining({ productName: "Silver Utensils" })] }));
  }, 30000);

  it("the product, offered when the look-up couldn't be had, then found at Restore: the notice, not \"Already saved\"", async () => {
    const page = await lostThenCorrected(() => product("Silver Utensils"));
    fireEvent(window, new Event("pagehide"));
    await ended(page);
    server.lookupFails = true;
    open();
    expect(await screen.findByText(/It couldn't be checked just now/)).toBeInTheDocument();
    server.lookupFails = false;
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    expect(await notice()).toHaveTextContent("What differs: the line's product (Gold Ornaments 22K on file, Silver Utensils here)");
    expect(screen.queryByText(/^Already saved/)).toBeNull();
    expect(server.booked).toHaveLength(1);
  }, 30000);

  // The scoped review's C3R-3: the notice follows the form. Typed back to what bill N holds, nothing differs: Save is on,
  // and its answer is "Already saved", the bill opened, booked once.
  it("typed back after the notice: it says the form holds bill N now, Save is on, and saving opens bill N", async () => {
    await lostThenCorrected(() => product("Silver Utensils"));
    await save();
    await notice();
    expect(screen.getByRole("button", { name: "Confirm & Save" })).toBeDisabled();
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    pick("Product, line 1: Silver Utensils", "Gold Ornaments 22K");
    const said = await notice();
    expect(said).toHaveTextContent("This form now holds what bill KGH/2026-27/81 holds: saving it opens bill KGH/2026-27/81, and nothing is saved twice.");
    expect(within(said).queryByRole("button", { name: /Save this as a new bill|Save as a new bill/ })).toBeNull();
    await save();
    expect(await screen.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(server.booked).toHaveLength(1);
  }, 30000);

  // The other side (the director's brief): saved again exactly as typed, it is still "Already saved", the bill opened.
  it("nothing corrected: saved again, it is the bill on file, opened, once", async () => {
    await lostThenCorrected(() => {});
    await save();
    expect(await screen.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(server.booked).toHaveLength(1);
  }, 30000);
});

// CHECK-3's C3-3, C3-4, C3-6 and the phone slip (A pw1, pw2): each test fails without its change.
// A browser without Web Locks (plain http, an iPhone before iOS 15.4), and the slot of the one copy on the device.
const noLocks = () => {
  const locks = Object.getOwnPropertyDescriptor(navigator, "locks")!;
  Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
  return () => Object.defineProperty(navigator, "locks", locks);
};
const slotOf = () => Object.keys({ ...localStorage }).find((k) => k.startsWith("gst_invoice_draft:"))!.slice("gst_invoice_draft:".length);

describe("CHECK-3's C3-3, C3-4, C3-6 and the phone slip", () => {

  // A lc1: Restore left the closed tab's copy behind; offered again once the sale was corrected and saved, its Restore and
  // "Save as a new bill" made one sale two bills.
  it("C3-3 without Web Locks: a copy restored in another tab, corrected and saved there, isn't offered again, and goes", async () => {
    const back = noLocks();
    try {
      const tab1 = open();
      await typeBill();
      hide();
      const slot = slotOf();
      tab1.unmount();
      localStorage.removeItem(`gst-bill-alive:${slot}`);
      const tab2 = open();
      const t2 = within(tab2.container);
      fireEvent.click(await t2.findByRole("button", { name: /Restore/ }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft Restored" })));
      expect(localStorage.getItem(`gst_invoice_draft:${slot}`)).toContain("restoredAt");
      fireEvent.change(t2.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
      fireEvent.click(t2.getAllByRole("button", { name: /Create Invoice/ })[0]);
      fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
      await waitFor(() => expect(server.booked).toHaveLength(1));
      tab2.unmount();
      open();
      await waitFor(() => expect(localStorage.getItem(`gst_invoice_draft:${slot}`)).toBeNull());
      await settle();
      expect(screen.queryByRole("button", { name: /Restore/ })).toBeNull();
      expect(screen.queryByText(/isn't what is on file under its save key/)).toBeNull();
      expect(server.booked).toHaveLength(1);
    } finally {
      back();
    }
  }, 30000);

  // B P13, P15: the tab closed while its save was out asked nothing, and the bill on file was typed again from paper.
  it("C3-4 storage full, kept in this tab only: while its save is out, leaving asks, in words that say a closed tab loses it", async () => {
    const real = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (this === localStorage && k.startsWith("gst_invoice_draft")) throw new DOMException("full", "QuotaExceededError");
      return real.call(this, k, v);
    });
    try {
      const page = open(["/elsewhere", ADD], 1);
      await typeBill();
      hide();
      expect(await screen.findByText(/kept in this tab only/)).toBeInTheDocument();
      server.hold = true;
      await save();
      const unload = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(unload);
      expect(unload.defaultPrevented).toBe(true);
      act(() => { void page.router.navigate(-1); });
      expect(await screen.findByText("This bill may already be saved, and is kept in this tab only: closing the tab loses it. Leave anyway?")).toBeInTheDocument();
    } finally {
      full.mockRestore();
    }
  }, 30000);

  // A bs1, e04: a save refused after one that got no answer was "being saved" in another tab while its own tab showed the refusal.
  it("C3-6: a save refused after one got no answer isn't said to be being saved in another tab", async () => {
    open();
    await typeBill();
    server.answer = "late";
    server.lookupFails = true;
    await save();
    await screen.findByText(/couldn't be checked just now/);
    server.answer = "now";
    server.lookupFails = false;
    create.mockRejectedValueOnce({ response: { status: 400, data: { invoice_date: ["This month is filed and locked."] } } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    await settle();
    const tab2 = open();
    expect(await within(tab2.container).findByText(/is open in another tab, where its save was refused: finish it there\./)).toBeInTheDocument();
    expect(within(tab2.container).queryByText(/is being saved in another tab/)).toBeNull();
  }, 30000);

  // A t4b: Restore while another tab's Discard held the copy was told "open in another tab", which it was nowhere.
  it("C3-6: Restore while another tab's Discard holds the copy is told it was removed there", async () => {
    const tab1 = open();
    await typeBill();
    hide();
    const slot = slotOf();
    tab1.unmount();
    const tab2 = open();
    const t2 = within(tab2.container);
    expect(await t2.findByText(UNSENT)).toBeInTheDocument();
    // The other tab's Discard, for its moment: the copy's lock held, then the copy removed and the lock let go.
    const release = holdCopy(slot);
    fireEvent.click(t2.getByRole("button", { name: /Restore/ }));
    await settle();
    localStorage.removeItem(`gst_invoice_draft:${slot}`);
    release();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Not restored",
      description: "That bill was saved or removed meanwhile, in another tab." })), { timeout: 3000 });
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ description: "That bill is open in another tab now: finish it there." }));
  }, 30000);

  // The scoped review's C3S-1: tab 1 only asleep, its copy restored and saved elsewhere, then written back as it was.
  it("C3S-1 without Web Locks: an asleep tab's copy, restored and saved elsewhere, isn't written back and offered again", async () => {
    const back = noLocks();
    try {
      open();
      await typeBill();
      hide();
      const slot = slotOf();
      localStorage.setItem(`gst-bill-alive:${slot}`, String(Date.now() - 60_000));
      const tab2 = open();
      const t2 = within(tab2.container);
      fireEvent.click(await t2.findByRole("button", { name: /Restore/ }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft Restored" })));
      fireEvent.change(t2.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
      fireEvent.click(t2.getAllByRole("button", { name: /Create Invoice/ })[0]);
      fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
      await waitFor(() => expect(server.booked).toHaveLength(1));
      tab2.unmount();
      // Tab 1 looked at once, then hidden again: its autosave and its going write as they did.
      hide();
      fireEvent(window, new Event("pagehide"));
      expect(JSON.parse(localStorage.getItem(`gst_invoice_draft:${slot}`) ?? "{}").restoredAt).toBeTruthy();
      localStorage.setItem(`gst-bill-alive:${slot}`, String(Date.now() - 60_000));
      const tab3 = open();
      await settle();
      await settle();
      expect(within(tab3.container).queryByRole("button", { name: /Restore/ })).toBeNull();
      expect(within(tab3.container).queryByText(/isn't what is on file under its save key/)).toBeNull();
    } finally {
      back();
    }
  }, 30000);

  // C3S-2: the leave question for a tab-only copy was drawn under the review, and a phone asks nothing at a swipe.
  it("C3S-2 storage full, kept in this tab only: the review says to keep the tab open, and the leave question is drawn above it", async () => {
    const real = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (this === localStorage && k.startsWith("gst_invoice_draft")) throw new DOMException("full", "QuotaExceededError");
      return real.call(this, k, v);
    });
    try {
      const page = open(["/elsewhere", ADD], 1);
      await typeBill();
      hide();
      await screen.findByText(/kept in this tab only/);
      server.hold = true;
      await save();
      const review = screen.getByRole("dialog", { name: "Review invoice before saving" });
      expect(within(review).getByText("Keep this tab open until it is saved: this device's storage is full, and the bill is kept in this tab only.")).toBeInTheDocument();
      act(() => { void page.router.navigate(-1); });
      const asked = await screen.findByRole("dialog", { name: "Unsaved changes" });
      expect(asked).toHaveClass("z-[80]");
    } finally {
      full.mockRestore();
    }
  }, 30000);

  // C3S-3: a restored sent copy was "being saved" in another tab, though nothing was being sent.
  it("C3S-3: a sent copy restored here isn't said to be being saved in another tab", async () => {
    // A page killed while its save was out: its copy is sent, with no word of how the send ended.
    const sent = new Date().toISOString();
    localStorage.setItem("gst_invoice_draft:killed-1", JSON.stringify({
      form: { businessId: "1", customerId: "5", invoiceNumber: "KGH/2026-27/81", date: "2026-09-14", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
      items: [{ productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
      numberTyped: true, intentKey: "killed-key-0001", sentAt: sent, total: 61800, savedAt: sent }));
    const tab2 = open();
    expect(await within(tab2.container).findByText(SENT)).toBeInTheDocument();
    fireEvent.click(within(tab2.container).getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill restored" })));
    hide();
    const tab3 = open();
    expect(await within(tab3.container).findByText(/is open in another tab, where its save got no answer: finish it there\./)).toBeInTheDocument();
    expect(within(tab3.container).queryByText(/is being saved in another tab/)).toBeNull();
  }, 30000);

  // C3S-5: Discard while another tab held the copy a moment said "open in another tab" of a copy gone as asked.
  it("C3S-5: Discard while another tab's Discard holds the copy says nothing of a copy gone as asked", async () => {
    const tab1 = open();
    await typeBill();
    hide();
    const slot = slotOf();
    tab1.unmount();
    const tab2 = open();
    const t2 = within(tab2.container);
    expect(await t2.findByText(UNSENT)).toBeInTheDocument();
    const release = holdCopy(slot);
    fireEvent.click(t2.getByRole("button", { name: "Discard" }));
    await settle();
    localStorage.removeItem(`gst_invoice_draft:${slot}`);
    release();
    await act(() => new Promise((r) => setTimeout(r, 1200)));
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Not discarded" }));
  }, 30000);

  // C3S-6: a copy's offer named only the firm on file.
  it("C3S-6: a copy's offer names the copy's firm beside the bill's", async () => {
    const key = "0b6f3c1e-1111-4222-8333-444455556666";
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      form: { businessId: "1", customerId: "5", invoiceNumber: "KGH/2026-27/81", date: "2026-09-14", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
      items: [{ productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
      numberTyped: true, intentKey: key, sentAt: "2026-09-14T10:00:00.000Z", total: 61800 }));
    onFile(key, { business: 2, business_name: "MEERA ORNAMENTS" });
    open();
    expect(await screen.findByText(/What differs: the firm \(MEERA ORNAMENTS on file, KIRAN GOLD HOUSE here\)\./)).toBeInTheDocument();
  }, 30000);

  // A pw1, pw2: on a phone the form's notice sat under the fixed Cancel / Create bar, its link seen through it, a tap on
  // the bar.
  it("on a phone the form's notice is scrolled as it shows so its end, with its ways, is above the fixed bar (C3S-4)", async () => {
    device.phone = true;
    const seen: Array<{ el: Element; how: unknown }> = [];
    const was = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, how?: unknown) { seen.push({ el: this, how }); };
    try {
      onFile("draft-9-0b6f3c1e-1111-4222", { id: 390, invoice_number: "KGH/2026-27/80", party_name: "ROHIT VERMA", customer_name: "ROHIT VERMA",
        total_amount: "2997.00", customer: 13 });
      open([{ pathname: ADD, state: { intentKey: "draft-9-0b6f3c1e-1111-4222" } }]);
      await typeBill();
      await save();
      await notice();
      fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
      await waitFor(() => expect(seen.some(({ el, how }) => /under this bill's save key/.test(el.textContent ?? "")
        && (how as { block?: string })?.block === "end" && /9rem/.test((el as HTMLElement).style.scrollMarginBottom))).toBe(true));
    } finally {
      Element.prototype.scrollIntoView = was;
    }
  }, 30000);
});

// CHECK-4's C4-1 (A ed1, na2): a sale corrected after it was sent (on its bill's page after a lost answer; or, without
// Web Locks, by another tab while the typing tab slept) came back at Add bill as typing that "isn't what is on file",
// Restore its main way; Restore and "Save this as a new bill" put one sale on two bills. A copy holding only what its
// first send sent is no new typing: said so, bill N the way for its party and date, Restore a lesser link, Discard the
// person's.
describe("CHECK-4's C4-1: a copy holding only what it sent, its bill not holding it", () => {
  const lostThenClosed = async () => {
    const page = open();
    await typeBill();
    server.answer = "late";
    server.lookupFails = true;
    await save();
    await screen.findByText(/couldn't be checked just now/);
    fireEvent(window, new Event("pagehide"));
    await ended(page);
    server.answer = "now";
    server.lookupFails = false;
  };
  // Bill 81 corrected on its own page five minutes after it was saved: the rate ₹6,100 (the server's own times).
  const correctedOnFile = () => Object.assign(server.booked[0], { total_amount: "62830.00", created_at: "2026-09-14T10:00:00Z",
    updated_at: "2026-09-14T10:05:00Z", line_items: [{ ...server.booked[0].line_items![0], rate: "6100.000" }] });
  const OFFER_ED1 = new RegExp("^A bill for LOCAL BUYER, ₹61,800\\.00, sent from here, isn't what is on file under its save key now: "
    + "bill KGH/2026-27/81 of 14-09-2026 for LOCAL BUYER, ₹62,830\\.00, last changed at 3:35 pm, 14 Sept\\. Nothing was typed here after it was sent\\. "
    + "What differs: the total \\(₹62,830\\.00 on file, ₹61,800\\.00 here\\); the line's rate \\(₹6,100\\.00 on file, ₹6,000\\.00 here\\)\\. "
    + "If bill KGH/2026-27/81 is this sale, open it and check what differs: make there any change it lacks, then discard this\\.$");

  it("A ed1: its answer lost, the tab closed, the bill corrected on its page: said so, bill N the way, Restore lesser; Discard the person's", async () => {
    await lostThenClosed();
    correctedOnFile();
    open();
    expect(await screen.findByText(OFFER_ED1)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open bill KGH/2026-27/81" })).toHaveAttribute("href", "/billing/invoice/401");
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    expect(screen.getByRole("button", { name: "Not bill KGH/2026-27/81's sale? Restore it" })).toBeInTheDocument();
    // Nothing goes by itself: the copy stays until Discard is pressed.
    expect(copy()).toEqual(expect.objectContaining({ total: 61800 }));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(copy()).toBeNull());
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("A ed1, the lesser link: restored, the notice keeps bill N the way and the new bill a link; nothing booked", async () => {
    await lostThenClosed();
    correctedOnFile();
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Not bill KGH/2026-27/81's sale? Restore it" }));
    const said = await notice();
    expect(within(said).getByRole("link", { name: "Open bill KGH/2026-27/81" })).toBeInTheDocument();
    expect(within(said).getByRole("button", { name: /^Not bill KGH\/2026-27\/81's sale .*\? Save this as a new bill$/ })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("6000");
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("A na2 without Web Locks: an asleep tab's sale corrected and saved elsewhere, sent and told so, then closed: said so, bill N the way", async () => {
    const back = noLocks();
    try {
      const tab1 = open();
      await typeBill();
      hide();
      const slot = slotOf();
      localStorage.setItem(`gst-bill-alive:${slot}`, String(Date.now() - 60_000));
      const tab2 = open();
      const t2 = within(tab2.container);
      fireEvent.click(await t2.findByRole("button", { name: /Restore/ }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft Restored" })));
      fireEvent.change(t2.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
      fireEvent.click(t2.getAllByRole("button", { name: /Create Invoice/ })[0]);
      fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
      await waitFor(() => expect(server.booked).toHaveLength(1));
      tab2.unmount();
      // Tab 1 woken: its Confirm & Save is told bill 81 was saved elsewhere; then it is closed.
      fireEvent.click(within(tab1.container).getAllByRole("button", { name: /Create Invoice/ })[0]);
      fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
      expect(await notice()).toHaveTextContent("Not saved: bill KGH/2026-27/81 is on file under this bill's save key, saved elsewhere.");
      fireEvent(window, new Event("pagehide"));
      await ended(tab1);
      const tab4 = within(open().container);
      expect(await tab4.findByText(new RegExp("^A bill for LOCAL BUYER, ₹61,800\\.00, sent from here at .+, wasn't saved: bill KGH/2026-27/81 of 14-09-2026 "
        + "for LOCAL BUYER, ₹62,830\\.00, was on file under its save key already, saved elsewhere\\. Nothing was typed here after it was sent\\. "
        + "What differs: .*the line's rate \\(₹6,100\\.00 on file, ₹6,000\\.00 here\\)\\. If bill KGH/2026-27/81 is this sale, open it and check what differs: make there any change it lacks, then discard this\\."))).toBeInTheDocument();
      expect(tab4.queryByRole("button", { name: "Restore" })).toBeNull();
      expect(tab4.getByRole("link", { name: "Open bill KGH/2026-27/81" })).toBeInTheDocument();
      expect(server.booked).toHaveLength(1);
    } finally {
      back();
    }
  }, 30000);

  // The scoped review's C4R-1: saved again after the lost answer, the bill corrected between, then closed. Its own send,
  // not "saved elsewhere"; and with the buyer corrected on file (T1b) bill N is still the way, not "another sale".
  const resentAfterCorrection = async (correct: () => void, again: () => void = () => fireEvent.click(screen.getByRole("button", { name: "Confirm & Save" }))) => {
    const page = open();
    await typeBill();
    server.answer = "late";
    server.lookupFails = true;
    await save();
    await screen.findByText(/couldn't be checked just now/);
    correct();
    server.answer = "now";
    server.lookupFails = false;
    again();
    await notice();
    fireEvent(window, new Event("pagehide"));
    await ended(page);
    open();
  };
  const buyerCorrected = () => Object.assign(server.booked[0], { customer: 13, party_name: "ROHIT VERMA", customer_name: "ROHIT VERMA",
    created_at: "2026-09-14T10:00:00Z", updated_at: "2026-09-14T10:05:00Z" });

  it("C4R-1: saved again after the lost answer, the bill corrected between: its own send, not \"saved elsewhere\"", async () => {
    await resentAfterCorrection(correctedOnFile);
    expect(await screen.findByText(/sent from here, isn't what is on file under its save key now: bill KGH\/2026-27\/81 .*, last changed at 3:35 pm, 14 Sept\./)).toBeInTheDocument();
    expect(screen.queryByText(/saved elsewhere/)).toBeNull();
    expect(screen.getByRole("link", { name: "Open bill KGH/2026-27/81" })).toBeInTheDocument();
  }, 30000);

  it("C4R-1 (T1b): the same with the buyer corrected on file: bill N the way, Restore lesser", async () => {
    await resentAfterCorrection(buyerCorrected);
    expect(await screen.findByText(/What differs: the buyer \(ROHIT VERMA on file, LOCAL BUYER here\)\. If bill KGH\/2026-27\/81 is this sale, open it and check what differs/)).toBeInTheDocument();
    expect(screen.queryByText(/saved elsewhere/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    expect(screen.getByRole("link", { name: "Open bill KGH/2026-27/81" })).toBeInTheDocument();
  }, 30000);

  it("C4R-1 (T7): Check if saved after the correction: its own send, not \"saved elsewhere\"", async () => {
    await resentAfterCorrection(correctedOnFile, () => fireEvent.click(screen.getByRole("button", { name: "Check if saved" })));
    expect(await screen.findByText(/sent from here, isn't what is on file under its save key now: bill KGH\/2026-27\/81/)).toBeInTheDocument();
    expect(screen.queryByText(/saved elsewhere/)).toBeNull();
  }, 30000);

  // C4R-2: ed1 with the date corrected on file (a paper bill's date typo): bill N the way, not Restore.
  it("C4R-2: ed1 with the date corrected on file: bill N the way, Restore a lesser link", async () => {
    await lostThenClosed();
    Object.assign(server.booked[0], { invoice_date: "2026-09-15", created_at: "2026-09-14T10:00:00Z", updated_at: "2026-09-14T10:05:00Z" });
    open();
    expect(await screen.findByText(/What differs: the date \(15-09-2026 on file, 14-09-2026 here\)\. If bill KGH\/2026-27\/81 is this sale, open it/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open bill KGH/2026-27/81" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
  }, 30000);

  // C4R-4: the first send never reached the server, a change booked unheard, then typed back to the first: not what
  // was last sent, so typing, offered as before.
  it("C4R-4: typed back to its first send after another send was booked: offered as typing, Restore the way", async () => {
    const page = open();
    await typeBill();
    server.answer = "lost before";
    server.lookupFails = true;
    await save();
    await endRequests();
    await screen.findByText(/couldn't be checked just now/);
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
    server.answer = "late";
    await save();
    await screen.findByText(/couldn't be checked just now/);
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
    await settle();
    fireEvent(window, new Event("pagehide"));
    await ended(page);
    server.answer = "now";
    server.lookupFails = false;
    open();
    expect(await screen.findByText(/typed here isn't what is on file under its save key/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restore" })).toBeInTheDocument();
  }, 30000);

  // C4R-6 (T6): restored by the lesser link and closed unchanged, it is still a copy of what it sent.
  it("C4R-6: restored by the lesser link, then closed unchanged: offered again with bill N the way", async () => {
    await lostThenClosed();
    correctedOnFile();
    const page = open();
    fireEvent.click(await screen.findByRole("button", { name: "Not bill KGH/2026-27/81's sale? Restore it" }));
    await notice();
    await settle();
    fireEvent(window, new Event("pagehide"));
    await ended(page);
    open();
    expect(await screen.findByText(OFFER_ED1)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open bill KGH/2026-27/81" })).toBeInTheDocument();
  }, 30000);

  // C4R-6: a purchase typed on the bill form is named so.
  it("C4R-6: a purchase on the bill form: \"this purchase\", and \"Not bill N's purchase? Restore it\"", async () => {
    const page = open();
    await typeBill();
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "INWARD" } });
    fireEvent.change(numberBox(), { target: { value: "SUP-7" } });
    server.answer = "late";
    server.lookupFails = true;
    await save();
    await screen.findByText(/couldn't be checked just now/);
    fireEvent(window, new Event("pagehide"));
    await ended(page);
    server.answer = "now";
    server.lookupFails = false;
    correctedOnFile();
    open();
    expect(await screen.findByText(/If bill SUP-7 is this purchase, open it and check what differs/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Not bill SUP-7's purchase? Restore it" })).toBeInTheDocument();
  }, 30000);

  // C4R-5: on a phone, the lesser link is a full tap's height.
  it("C4R-5: on a phone the lesser link is a full tap's height", async () => {
    device.phone = true;
    await lostThenClosed();
    correctedOnFile();
    open();
    expect(await screen.findByRole("button", { name: "Not bill KGH/2026-27/81's sale? Restore it" })).toHaveClass("min-h-11");
  }, 30000);

  // C4R-3 (T8), without Web Locks: tab 1, woken, typed a change of its own after tab 2 saved bill N, sent it and was told:
  // the offer doesn't say to discard it bare, it says to carry the change over.
  it("C4R-3 without Web Locks: a change typed in the woken tab before its send: named, and the ask says to carry it over", async () => {
    const back = noLocks();
    try {
      const tab1 = open();
      await typeBill();
      hide();
      const slot = slotOf();
      localStorage.setItem(`gst-bill-alive:${slot}`, String(Date.now() - 60_000));
      const tab2 = open();
      const t2 = within(tab2.container);
      fireEvent.click(await t2.findByRole("button", { name: /Restore/ }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft Restored" })));
      fireEvent.change(t2.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
      fireEvent.click(t2.getAllByRole("button", { name: /Create Invoice/ })[0]);
      fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
      await waitFor(() => expect(server.booked).toHaveLength(1));
      tab2.unmount();
      fireEvent.change(within(tab1.container).getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "11" } });
      fireEvent.click(within(tab1.container).getAllByRole("button", { name: /Create Invoice/ })[0]);
      fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
      await notice();
      fireEvent(window, new Event("pagehide"));
      await ended(tab1);
      const tab4 = within(open().container);
      expect(await tab4.findByText(/the line's quantity \(10 on file, 11 here\).*If bill KGH\/2026-27\/81 is this sale, open it and check what differs: make there any change it lacks, then discard this\./)).toBeInTheDocument();
      expect(server.booked).toHaveLength(1);
    } finally {
      back();
    }
  }, 30000);

  // The other side: typing after the first send is new typing, offered as before (C3-1's prodc), and a bill for another
  // party keeps Restore the way (DR2-4), for it may be another sale.
  it("typed after its first send, then closed: offered as typing, Restore the way (a guard)", async () => {
    const page = open();
    await typeBill();
    server.answer = "late";
    server.lookupFails = true;
    await save();
    await screen.findByText(/couldn't be checked just now/);
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
    server.answer = "now";
    server.lookupFails = false;
    await save();
    await notice();
    fireEvent(window, new Event("pagehide"));
    await ended(page);
    open();
    expect(await screen.findByText(/typed here isn't what is on file under its save key: bill KGH\/2026-27\/81 .* Restore it to compare, or discard it\.$/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restore" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Open bill/ })).toBeNull();
  }, 30000);
});

describe("W-1: a sent bill restored and changed", () => {
  it("saved again, meets its first send: nothing booked, the typing kept, both named, and the way is bill N (DR2-3, DR2-4)", async () => {
    const page = open();
    await typeBill();
    server.answer = "never";
    await save();
    const key = sentKey(0);
    hide();
    page.unmount();
    await endRequests();
    server.answer = "now";
    server.lookupFails = true;
    open();
    expect(await screen.findByText(SENT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/81"));
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
    server.lookupFails = false;
    await save();
    expect(sentKey(1)).toBe(key);
    const said = await notice();
    expect(said).toHaveTextContent(/^Bill KGH\/2026-27\/81 is on file under this bill's save key: .* which isn't on bill KGH\/2026-27\/81\./);
    // The same party and date: likely this sale, so Open bill N is the one button, and "another sale" a link (DR2-4).
    expect(within(said).getAllByRole("button").map((b) => b.textContent)).toEqual(["Not bill KGH/2026-27/81's sale (LOCAL BUYER, ₹61,800.00)? Save this as a new bill"]);
    expect(screen.getByRole("button", { name: "Confirm & Save" })).toBeDisabled();
    expect(screen.queryByText(/Landed on/)).toBeNull();
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: key, total: 62830, onFile: expect.objectContaining({ number: "KGH/2026-27/81" }) }));
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("\"another sale\": a key derived from the first, the review closed, and booked only by Create and Confirm & Save after it", async () => {
    const page = open();
    await typeBill();
    server.answer = "never";
    await save();
    const key = sentKey(0)!;
    hide();
    page.unmount();
    await endRequests();
    server.answer = "now";
    server.lookupFails = true;
    open();
    fireEvent.click(await screen.findByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/81"));
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
    server.lookupFails = false;
    await save();
    const said = await notice();
    fireEvent.click(within(said).getByRole("button", { name: /Save this as a new bill/ }));
    expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull();
    // Bill N's number is asked for afresh.
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/82"));
    await save();
    expect(sentKey(2)).toBe(`${key}-n`);
    expect(await screen.findByText("Landed on /billing/invoice/list")).toBeInTheDocument();
    expect(server.booked.map((b) => [b.invoice_number, b.total_amount])).toEqual([["KGH/2026-27/81", "61800.00"], ["KGH/2026-27/82", "62830.00"]]);
  }, 30000);
});

describe("W-1: a duplicated bill left mid-save", () => {
  // The history entry kept the bill it was copied from: a refresh copied it again, with a new key and the next number.
  it("is looked up after a refresh, not copied again", async () => {
    const duplicateFrom = { businessId: "1", customerId: "5", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08",
      items: [{ productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: 10, rate: 6000, amount: 61800, cgst: 900, sgst: 900, igst: 0, unit: "gms" }] };
    const page = open([{ pathname: ADD, state: { duplicateFrom } }]);
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/81"));
    server.answer = "never";
    await save();
    await waitFor(() => expect(page.router.state.location.state).toBeNull());
    const kept = page.router.state.location;
    fireEvent(window, new Event("pagehide"));
    await ended(page);
    server.answer = "now";
    open([{ pathname: kept.pathname, state: kept.state }]);
    expect(await screen.findByText(/^Already saved: bill KGH\/2026-27\/81 of /)).toBeInTheDocument();
    expect(server.booked).toHaveLength(1);
  }, 30000);
});

// The re-walk's RW-1 (21 Nov, row 39): tab 1 typing sale A; tab 2 restored "an unsaved draft" (tab 1's typing) and
// kept its key, made it another sale and saved it; tab 1's Confirm & Save was answered with tab 2's bill
// (already_booked), and sale A was booked nowhere. A key of its own for the restored copy made one typing two intents
// (the fix's review, RV-1 and RV-2), so the copy keeps its key: one typing is one intent in whichever tab it is saved,
// and a bill under that key that isn't what a form holds is said, with the bill and its total, for the person to
// decide. The server here keeps the one-number-a-year rule.
// The save key's root fix (22 Nov; notes/walkthrough/rootfix/DESIGN.md §2): one form at a time holds a device copy. A
// second tab restored the first tab's typing while it was open, both held one key, and the page had to guess whether a
// bill under it was this sale or another: a sale was lost (the final check's CK-1) and one billed twice (CK-2). Two
// forms rendered here share one localStorage and one lock manager, as two tabs of one browser do: a form still mounted
// is a tab open, hidden or asleep; one unmounted is a tab closed.
describe("the save key's root fix: one form at a time holds a device copy", () => {
  // Two forms on one page share the number box's id: a tab's own box.
  const ownNumber = (page: Page) => page.container.querySelector("#invoice-number") as HTMLInputElement;
  const booked = () => server.booked.map((b) => [b.invoice_number, b.total_amount]);
  const BUSY = "A bill for LOCAL BUYER, ₹61,800.00, is open in another tab of this browser. Once that tab is closed, Add bill offers it here.";
  /** Tab 1 typing sale A (10 g at ₹6,000), its copy written as a hidden tab writes it: hidden, not gone. */
  async function typedInTab1() {
    const tab1 = open();
    await typeBill();
    hide();
    const k1 = copy().intentKey as string;
    expect(copy().sentAt).toBeNull();
    return { tab1, k1 };
  }
  async function restoreIn(page: Page) {
    const t = within(page.container);
    expect(await t.findByText(UNSENT)).toBeInTheDocument();
    fireEvent.click(t.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(ownNumber(page).value).toBe(`KGH/2026-27/${server.next}`));
    return t;
  }
  async function saveIn(t: ReturnType<typeof within>) {
    const calls = create.mock.calls.length;
    fireEvent.click(t.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(calls + 1));
  }

  it("row 39 (RW-1, CK-1): tab 1's typing, open (or asleep), isn't offered to tab 2, which is told where it is and types under a key of its own; each tab's sale is booked once, and nothing is asked", async () => {
    server.unique = true;
    const { tab1, k1 } = await typedInTab1();
    const tab2 = open();
    const t2 = within(tab2.container);
    expect(await t2.findByText(BUSY)).toBeInTheDocument();
    expect(t2.queryByRole("button", { name: /Restore/ })).toBeNull();
    // Tab 2's own bill: a copy of its own, under a key of its own.
    fireEvent.change(t2.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "5" } });
    hide();
    const keys = deviceCopies().map((c) => c.intentKey);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2);
    // Tab 1 saves its own: booked under its key, at once, with nothing asked.
    tab2.unmount();
    await save();
    expect(sentKey(0)).toBe(k1);
    expect(await within(tab1.container).findByText("Landed on /billing/invoice/list")).toBeInTheDocument();
    expect(screen.queryByText(/Not saved/)).toBeNull();
    expect(booked()).toEqual([["KGH/2026-27/81", "61800.00"]]);
  }, 30000);

  it("tab 1 closed first: its typing is offered, and Restore makes it this tab's under its key; saved, it is one bill, and the next Add bill offers nothing", async () => {
    const { tab1, k1 } = await typedInTab1();
    tab1.unmount();
    const tab2 = open();
    const t2 = await restoreIn(tab2);
    expect(t2.queryByText(BUSY)).toBeNull();
    await saveIn(t2);
    expect(sentKey(0)).toBe(k1);
    expect(await t2.findByText("Landed on /billing/invoice/list")).toBeInTheDocument();
    tab2.unmount();
    expect(deviceCopies()).toEqual([]);
    open();
    await settle();
    expect(screen.queryByText(/wasn't saved\. Restore it|open in another tab/)).toBeNull();
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("two tabs pressing Restore on one free copy at once: one gets it, the other is told and stays a new bill under its own key (DESIGN.md §2.3)", async () => {
    const { tab1, k1 } = await typedInTab1();
    tab1.unmount();
    const tab2 = open();
    const tab3 = open();
    const t2 = within(tab2.container);
    const t3 = within(tab3.container);
    expect(await t2.findByText(UNSENT)).toBeInTheDocument();
    expect(await t3.findByText(UNSENT)).toBeInTheDocument();
    fireEvent.click(t2.getByRole("button", { name: /Restore/ }));
    fireEvent.click(t3.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Not restored", description: "That bill is open in another tab now: finish it there." })), { timeout: 4000 });
    expect(toast.mock.calls.filter(([t]) => t.title === "Draft Restored")).toHaveLength(1);
    const copies = deviceCopies();
    expect(copies.filter((c) => c.intentKey === k1)).toHaveLength(1);
  }, 30000);

  it("typing of this form's own, then Restore of another's: its own typing stays on the device, offered later", async () => {
    const { tab1 } = await typedInTab1();
    tab1.unmount();
    const tab2 = open();
    const t2 = within(tab2.container);
    expect(await t2.findByText(UNSENT)).toBeInTheDocument();
    fireEvent.change(t2.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "4321" } });
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    fireEvent.click(t2.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft Restored" })));
    const rates = deviceCopies().map((c) => c.items?.[0]?.rate);
    expect(rates).toEqual(expect.arrayContaining(["4321", "6000"]));
  }, 30000);

  it("a copy discarded from one tab while another restores it: only one of them gets it", async () => {
    const { tab1 } = await typedInTab1();
    tab1.unmount();
    const tab2 = open();
    const tab3 = open();
    const t2 = within(tab2.container);
    const t3 = within(tab3.container);
    expect(await t2.findByText(UNSENT)).toBeInTheDocument();
    expect(await t3.findByText(UNSENT)).toBeInTheDocument();
    fireEvent.click(t2.getByRole("button", { name: /Restore/ }));
    fireEvent.click(t3.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Not discarded" })), { timeout: 3000 });
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft Restored" })));
  }, 30000);
});

describe("the save key's root fix: the copies on the device (the review's RF-4, RF-8, RF-10, RF-11)", () => {
  /** A copy left by a form whose tab is gone: free, as no live form holds it. */
  const left = (slot: string, extra: Record<string, unknown>) => localStorage.setItem(`gst_invoice_draft:${slot}`, JSON.stringify({
    form: { businessId: "1", customerId: "5", invoiceNumber: "KGH/2026-27/77", date: "2026-09-14", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
    items: [{ productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
    numberTyped: true, total: 61800, sentAt: null, savedAt: new Date().toISOString(), ...extra,
  }));
  const OFFER = UNSENT;

  it("a second Restore of a copy another tab restored a moment before finds it that tab's now, and doesn't restore it again (§6: adopted)", async () => {
    left("seed-1", { intentKey: "seed-key-0001" });
    const tab2 = open();
    const tab3 = open();
    const t2 = within(tab2.container);
    const t3 = within(tab3.container);
    expect(await t2.findByText(OFFER)).toBeInTheDocument();
    expect(await t3.findByText(OFFER)).toBeInTheDocument();
    fireEvent.click(t2.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft Restored" })));
    fireEvent.click(t3.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Not restored", description: "That bill is open in another tab now: finish it there." })), { timeout: 4000 });
    expect(toast.mock.calls.filter(([t]) => t.title === "Draft Restored")).toHaveLength(1);
    // Adopted: the same slot, held by tab 2, nothing moved or removed.
    expect(deviceCopies().map((c) => c.intentKey)).toEqual(["seed-key-0001"]);
  }, 30000);

  it("a copy whose Save was sent is offered before a newer one never sent, each named (C2-10)", async () => {
    left("seed-new", { intentKey: "seed-key-new1", savedAt: new Date().toISOString() });
    left("seed-sent", { intentKey: "seed-key-sent", sentAt: "2026-11-22T09:00:00.000Z", savedAt: "2026-11-22T09:00:00.000Z" });
    open();
    expect(await screen.findByText("A bill for LOCAL BUYER, ₹61,800.00, was sent to be saved at 2:30 pm, 22 Nov and isn't on file yet. "
      + "Restore it to save it? Saving it again can't book it twice. 1 more to look at after this one.")).toBeInTheDocument();
  }, 30000);

  it("one on file is said so and goes, and the next copy is offered after it (RF-4)", async () => {
    onFile("seed-key-sent", { invoice_number: "KGH/2026-27/77" });
    left("seed-sent", { intentKey: "seed-key-sent", sentAt: "2026-11-22T09:00:00.000Z", savedAt: "2026-11-22T09:00:00.000Z" });
    left("seed-new", { intentKey: "seed-key-new1" });
    open();
    expect(await screen.findByText("Already saved: bill KGH/2026-27/77 of 14-09-2026 for LOCAL BUYER.")).toBeInTheDocument();
    expect(await screen.findByText(OFFER)).toBeInTheDocument();
    expect(deviceCopies().map((c) => c.intentKey)).toEqual(["seed-key-new1"]);
  }, 30000);

  // CHECK-2's L1-3: the month rule let a copy go unseen. A person's own copies are offered, whatever their age, and
  // named; another person's are never shown here, and one of theirs never sent goes at 90 days (DR2-13 e).
  it("a person's own copy a month old is offered, named; another person's isn't shown, and goes once 90 days old if never sent", async () => {
    localStorage.setItem("gst_last_user", "7");
    const old = new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString();
    const older = new Date(Date.now() - 100 * 24 * 3600 * 1000).toISOString();
    left("seed-old", { intentKey: "seed-key-old1", savedAt: old, owner: "7" });
    left("seed-theirs-old", { intentKey: "seed-key-old2", savedAt: older, owner: "9" });
    left("seed-theirs", { intentKey: "seed-key-old3", savedAt: old, owner: "9" });
    open();
    expect(await screen.findByText(/^A bill for LOCAL BUYER, ₹61,800\.00, typed at .+, wasn't saved\. Restore it\?$/)).toBeInTheDocument();
    expect(deviceCopies().map((c) => c.intentKey).sort()).toEqual(["seed-key-old1", "seed-key-old3"]);
  }, 30000);

  it("a page gone into the back-forward cache (pagehide) isn't a live form: its copy is offered (the design review's DR-17)", async () => {
    open();
    await typeBill();
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    const tab2 = open();
    expect(await within(tab2.container).findByText(OFFER)).toBeInTheDocument();
  }, 30000);

  it("main's copy kept back while fresh is said, so it isn't typed again meanwhile (RF-11)", async () => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ form: { businessId: "1", customerId: "5", invoiceNumber: "" },
      items: [{ productId: "7", qty: "2", rate: "6000" }], savedAt: new Date(Date.now() - 60 * 1000).toISOString() }));
    open();
    expect(await screen.findByText("A bill typed before the app was updated is kept on this device, and offered here once it has been left for 10 minutes.")).toBeInTheDocument();
  }, 30000);
});

describe("the save key's root fix: where the browser has less", () => {
  const noLocks = () => {
    const locks = Object.getOwnPropertyDescriptor(navigator, "locks")!;
    Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
    return () => Object.defineProperty(navigator, "locks", locks);
  };
  const slotOf = () => Object.keys({ ...localStorage }).find((k) => k.startsWith("gst_invoice_draft:"))!.slice("gst_invoice_draft:".length);

  // CHECK-2's C2-4: a closed tab's typing was never offered again without Web Locks, nor named.
  it("without Web Locks: a live tab's typing is named, not offered; once that tab is closed, it is offered, and restored keeps its key (C2-3, C2-4)", async () => {
    const back = noLocks();
    try {
      const tab1 = open();
      await typeBill();
      hide();
      const k1 = copy().intentKey as string;
      const tab2 = open();
      const t2 = within(tab2.container);
      expect(await t2.findByText("A bill for LOCAL BUYER, ₹61,800.00, is open in another tab of this browser. Once that tab is closed, Add bill offers it here.")).toBeInTheDocument();
      expect(t2.queryByRole("button", { name: /Restore/ })).toBeNull();
      tab2.unmount();
      tab1.unmount();
      const tab3 = open();
      const t3 = within(tab3.container);
      fireEvent.click(await t3.findByRole("button", { name: /Restore/ }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft Restored" })));
      hide();
      // Copied into a slot of its own (its tab may yet be open, DR2-1), under the same key; the first marked restored.
      expect(deviceCopies().map((c) => c.intentKey)).toEqual([k1, k1]);
      expect(deviceCopies().filter((c) => c.restoredAt)).toHaveLength(1);
    } finally {
      back();
    }
  }, 30000);

  // C2-3: a duplicated tab was offered the live tab's typing under a key of its own: one sale, two bills.
  it("without Web Locks: a tab whose mark went stale (hidden, frozen) is offered with a word about it; both then saving is one bill", async () => {
    const back = noLocks();
    try {
      server.unique = true;
      const tab1 = open();
      await typeBill();
      hide();
      const k1 = copy().intentKey as string;
      localStorage.setItem(`gst-bill-alive:${slotOf()}`, String(Date.now() - 60_000));
      const tab2 = open();
      const t2 = within(tab2.container);
      expect(await t2.findByText(/wasn't saved\. Restore it\? If the tab that typed it is still open, finish it there\.$/)).toBeInTheDocument();
      fireEvent.click(t2.getByRole("button", { name: /Restore/ }));
      await waitFor(() => expect((tab2.container.querySelector("#invoice-number") as HTMLInputElement).value).toBe("KGH/2026-27/81"));
      fireEvent.click(t2.getAllByRole("button", { name: /Create Invoice/ })[0]);
      fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
      expect(sentKey(0)).toBe(k1);
      await waitFor(() => expect(server.booked).toHaveLength(1));
      // Tab 1, still holding the sale: its save meets that bill, which holds it.
      const t1 = within(tab1.container);
      fireEvent.click(t1.getAllByRole("button", { name: /Create Invoice/ })[0]);
      fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
      expect(sentKey(1)).toBe(k1);
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill KGH/2026-27/81 is on file" })));
      expect(server.booked).toHaveLength(1);
    } finally {
      back();
    }
  }, 30000);

  it("without Web Locks: × on a copy whose tab may be open hides it here only; one whose tab ended is removed (DR2-1)", async () => {
    const back = noLocks();
    try {
      const tab1 = open();
      await typeBill();
      hide();
      const slot = slotOf();
      localStorage.setItem(`gst-bill-alive:${slot}`, String(Date.now() - 60_000));
      const tab2 = open();
      fireEvent.click(await within(tab2.container).findByRole("button", { name: "Discard" }));
      expect(localStorage.getItem(`gst_invoice_draft:${slot}`)).not.toBeNull();
      tab2.unmount();
      expect(within(open().container).queryByRole("button", { name: /Restore/ })).toBeNull();
      await settle();
      cleanup();
      sessionStorage.clear();
      tab1.unmount?.();
      // Its tab closed cleanly (no mark): × removes it.
      localStorage.removeItem(`gst-bill-alive:${slot}`);
      const tab3 = open();
      fireEvent.click(await within(tab3.container).findByRole("button", { name: "Discard" }));
      expect(localStorage.getItem(`gst_invoice_draft:${slot}`)).toBeNull();
    } finally {
      back();
    }
  }, 30000);

  it("without Web Locks: a closed tab's bill whose Save was sent is looked up, and offered under its key", async () => {
    const back = noLocks();
    try {
      server.answer = "lost before";
      const tab1 = open();
      await typeBill();
      await save();
      const k1 = sentKey(0);
      await ended(tab1);
      server.answer = "now";
      open();
      expect(await screen.findByText(/isn't on file yet\. Restore it to save it\? Saving it again can't book it twice\.$/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill restored" })));
      await save();
      expect(sentKey(1)).toBe(k1);
      expect(server.booked).toHaveLength(1);
    } finally {
      back();
    }
  }, 30000);

  it("storage full: the form says its bill isn't kept on the device", async () => {
    open();
    await typeBill();
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    try {
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(await screen.findByText("This device's storage is full: this bill isn't kept on it if the tab closes or the page reloads.")).toBeInTheDocument();
    } finally {
      full.mockRestore();
    }
  }, 30000);

  // C2-5: a refresh while a save was on its way, on a full device, left an empty form and no word, the bill on file.
  it("storage full: the bill is kept in this tab, said so; a refresh mid-save then says it is already saved", async () => {
    const real = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (this === localStorage && k.startsWith("gst_invoice_draft")) throw new DOMException("full", "QuotaExceededError");
      return real.call(this, k, v);
    });
    try {
      const page = open();
      await typeBill();
      hide();
      expect(await screen.findByText("This device's storage is full: this bill is kept in this tab only (a refresh keeps it), not if the tab is closed.")).toBeInTheDocument();
      server.answer = "never";
      await save();
      await ended(page);
      server.answer = "now";
      open();
      expect(await screen.findByText("Already saved: bill KGH/2026-27/81 of 14-09-2026 for LOCAL BUYER.")).toBeInTheDocument();
    } finally {
      full.mockRestore();
    }
  }, 30000);

  it("main's copy (from before the update, no key) isn't offered while fresh, as its tab may still be typing it; once quiet, it is, with a word about that tab", async () => {
    const mains = (savedAt: string) => localStorage.setItem(DRAFT_KEY, JSON.stringify({ form: { businessId: "1", customerId: "5", invoiceNumber: "" },
      items: [{ productId: "7", qty: "2", rate: "6000" }], savedAt }));
    mains(new Date(Date.now() - 60 * 1000).toISOString());
    const first = open();
    await settle();
    expect(screen.queryByRole("button", { name: /Restore/ })).toBeNull();
    first.unmount();
    mains(new Date(Date.now() - 11 * 60 * 1000).toISOString());
    open();
    expect(await screen.findByText(/wasn't saved\. Restore it\? It is from before the app was updated: if it is still open in another tab, finish it there\.$/)).toBeInTheDocument();
    // Moved into a slot of the form's own, not adopted: main's slot goes once the move landed (DR2-9).
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft Restored" })));
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    expect(deviceCopies()).toHaveLength(1);
  }, 30000);
});

// The one rule (CHECK-2's fixes, DESIGN.md §1): a bill under this form's key that doesn't hold what it holds, however it
// got there (here, a key handed in the history entry, as a saved draft hands its own). Nothing is dropped and nothing is
// booked: the form stays, Save is off for the key, both records are named, and the copy is kept with the bill named.
describe("a bill under this form's key that isn't what it holds", () => {
  const HANDED = "draft-9-0b6f3c1e-1111-4222";
  const rohit = () => onFile(HANDED, { id: 390, invoice_number: "KGH/2026-27/80", party_name: "ROHIT VERMA", customer_name: "ROHIT VERMA",
    total_amount: "2997.00", customer: 13, line_items: [{ product_name: "Gold Ornaments 22K", hsn_code: "711319", unit: "gms", quantity: "30.000", rate: "97.000", gst_tax_rate: "0.0300" }] });

  it("on its first send: books nothing, names both, Save off, the way another sale; the typing kept under the key, offered back named", async () => {
    rohit();
    const page = open([{ pathname: ADD, state: { intentKey: HANDED } }]);
    await typeBill();
    await save();
    expect(sentKey(0)).toBe(HANDED);
    const said = await notice();
    expect(said).toHaveTextContent("Not saved: bill KGH/2026-27/80 is on file under this bill's save key, saved elsewhere. On file: ROHIT VERMA, 14-09-2026, ₹2,997.00. "
      + "This form holds LOCAL BUYER, 14-09-2026, ₹61,800.00. Nothing here was saved.");
    // Another party: both ways side by side (DR2-4).
    expect(within(said).getByRole("button", { name: "Save as a new bill" })).toBeInTheDocument();
    expect(within(said).getByRole("link", { name: "Open bill KGH/2026-27/80" })).toHaveAttribute("href", "/billing/invoice/390");
    expect(screen.getByRole("button", { name: /Confirm & Save/ })).toBeDisabled();
    expect(screen.queryByText(/Landed on/)).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    // On the form too, with the review closed.
    expect(await notice()).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    expect(screen.getByRole("button", { name: /Confirm & Save/ })).toBeDisabled();
    expect(create).toHaveBeenCalledTimes(1);
    expect(server.booked).toHaveLength(1);
    expect(copy()).toEqual(expect.objectContaining({ intentKey: HANDED, onFile: expect.objectContaining({ number: "KGH/2026-27/80" }) }));
    page.unmount();
    open();
    // Sent and told so (CHECK-4's C4-1): said, and for another party Restore stays the way (DR2-4).
    expect(await screen.findByText(/^A bill for LOCAL BUYER, ₹61,800\.00, sent from here at .+, wasn't saved: bill KGH\/2026-27\/80 of 14-09-2026 for ROHIT VERMA, ₹2,997\.00, was on file under its save key already, saved elsewhere\. Nothing was typed here after it was sent\. What differs: .*the buyer \(ROHIT VERMA on file, LOCAL BUYER here\).* If it is another sale, restore it and save it as a new bill\. If it is bill KGH\/2026-27\/80's sale, discard this\.$/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restore" })).toBeInTheDocument();
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("Save as a new bill: a derived key, the review closed, and the bill booked once by Create and Confirm & Save", async () => {
    rohit();
    open([{ pathname: ADD, state: { intentKey: HANDED } }]);
    await typeBill();
    await save();
    fireEvent.click(within(await notice()).getByRole("button", { name: "Save as a new bill" }));
    expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull();
    await save();
    expect(sentKey(1)).toBe(`${HANDED}-n`);
    expect(await screen.findByText("Landed on /billing/invoice/list")).toBeInTheDocument();
    expect(server.booked.map((b) => b.party_name)).toEqual(["ROHIT VERMA", "LOCAL BUYER"]);
  }, 30000);

  it("after an unheard save, a 429 and a change: its own first send, said so; nothing booked, the typing kept (RV-4, DR2-3)", async () => {
    open();
    await typeBill();
    server.answer = "late";
    server.lookupFails = true;
    await save();
    expect(await screen.findByText(/couldn't be checked just now/)).toBeInTheDocument();
    server.answer = "now";
    server.lookupFails = false;
    create.mockRejectedValueOnce({ response: { status: 429, data: { detail: "Request was throttled." } } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Confirm & Save" })).not.toBeDisabled());
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
    await save();
    expect(await notice()).toHaveTextContent(/^Bill KGH\/2026-27\/81 is on file under this bill's save key: LOCAL BUYER, 14-09-2026, ₹61,800\.00\. This form holds LOCAL BUYER, 14-09-2026, ₹62,830\.00, which isn't on bill KGH\/2026-27\/81\./);
    expect(screen.queryByText(/Nothing here was saved/)).toBeNull();
    expect(screen.getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("6100");
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("a refusal (a 429) after an unheard save keeps the copy sent: closed, the next Add bill offers it with both named (RF-2)", async () => {
    const page = open();
    await typeBill();
    server.answer = "late";
    server.lookupFails = true;
    await save();
    expect(await screen.findByText(/couldn't be checked just now/)).toBeInTheDocument();
    server.answer = "now";
    create.mockRejectedValueOnce({ response: { status: 429, data: { detail: "Request was throttled." } } });
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    hide();
    expect(copy()).toEqual(expect.objectContaining({ sentAt: expect.any(String) }));
    page.unmount();
    server.lookupFails = false;
    open();
    expect(await screen.findByText(/^A bill for LOCAL BUYER, ₹62,830\.00, typed here isn't what is on file under its save key: bill KGH\/2026-27\/81 of 14-09-2026 for LOCAL BUYER, ₹61,800\.00\./)).toBeInTheDocument();
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("a refusal after an unheard save, then the look-up can't be had: the copy comes back as sent, and its save opens the bill on file, booked once (RF-2)", async () => {
    const page = open();
    await typeBill();
    server.answer = "late";
    server.lookupFails = true;
    await save();
    expect(await screen.findByText(/couldn't be checked just now/)).toBeInTheDocument();
    server.answer = "now";
    create.mockRejectedValueOnce({ response: { status: 429, data: { detail: "Request was throttled." } } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    hide();
    page.unmount();
    open();
    expect(await screen.findByText(/was sent to be saved at .+\. It couldn't be checked just now/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill restored" })));
    server.lookupFails = false;
    await save();
    expect(await screen.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("answered after the form was left: the toast names both, nothing is booked, and the typing is kept under its key, offered back", async () => {
    rohit();
    server.hold = true;
    const page = open(["/elsewhere", { pathname: ADD, state: { intentKey: HANDED } }], 1);
    await typeBill();
    await save();
    await act(() => page.router.navigate(-1));
    expect(screen.getByText("Landed on /elsewhere")).toBeInTheDocument();
    await act(async () => { server.held!(); });
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill not saved",
      description: "Not saved: bill KGH/2026-27/80 of 14-09-2026 for ROHIT VERMA, ₹2,997.00 is on file under the save key of a bill typed in this tab, and isn't it: "
        + "LOCAL BUYER, 14-09-2026, ₹61,800.00. Nothing was saved. Add bill offers it back." })));
    expect(server.booked).toHaveLength(1);
    expect(copy()).toEqual(expect.objectContaining({ intentKey: HANDED, onFile: expect.objectContaining({ number: "KGH/2026-27/80" }) }));
    page.unmount();
    open();
    expect(await screen.findByText(/sent from here at .+, wasn't saved: bill KGH\/2026-27\/80 .*, was on file under its save key already, saved elsewhere\./)).toBeInTheDocument();
  }, 30000);
});

// CHECK-2's C2-1: Back while a bill saved freed its copy at once; another tab restored it under the same key, made it
// another sale, and that sale was lost under "first saved … edit it". The form holds its copy until its send has ended
// and its answer been handled (DESIGN.md §3.1).
describe("a request that outlives its form (CHECK-2's C2-1)", () => {
  // Forms on one test page share one JS realm, as forms in one tab do: this is Back, then New Invoice, in the same tab.
  it("Back while saving, then Add bill in the same tab: it waits for that save, and says it is already saved (R1-2, DR2-8)", async () => {
    server.hold = true;
    const tab1 = open(["/billing/invoice/list", ADD], 1);
    await typeBill();
    await save();
    await act(() => tab1.router.navigate(-1));
    const next = open();
    const t = within(next.container);
    await settle();
    expect(t.queryByText(/in another tab/)).toBeNull();
    await act(async () => { server.held!(); });
    expect(await t.findByText("Already saved: bill KGH/2026-27/81 of 14-09-2026 for LOCAL BUYER.")).toBeInTheDocument();
    expect(deviceCopies()).toHaveLength(0);
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("a copy another tab holds while its save is on its way is said to be being saved there; once let go, it is looked at again", async () => {
    const slot = "seed-sending";
    localStorage.setItem(`gst_invoice_draft:${slot}`, JSON.stringify({
      form: { businessId: "1", customerId: "5", invoiceNumber: "KGH/2026-27/81", date: "2026-09-14", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
      items: [{ productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
      numberTyped: true, total: 61800, intentKey: "seed-key-sending", sentAt: new Date().toISOString(), savedAt: new Date().toISOString() }));
    const release = holdCopy(slot);
    const page = open();
    const t = within(page.container);
    expect(await t.findByText("A bill for LOCAL BUYER, ₹61,800.00, is being saved in another tab of this browser.")).toBeInTheDocument();
    expect(t.queryByRole("button", { name: /Restore/ })).toBeNull();
    // That tab's form lets it go after its answer: unheard, the copy kept. Looked at again here, and offered.
    act(() => release());
    expect(await t.findByText(/was sent to be saved at .+ and isn't on file yet\./)).toBeInTheDocument();
    expect(t.queryByText(/is being saved in another tab/)).toBeNull();
  }, 30000);

  it("a held copy whose save got no answer is said so, not as being saved", async () => {
    const slot = "seed-unheard";
    localStorage.setItem(`gst_invoice_draft:${slot}`, JSON.stringify({
      form: { businessId: "1", customerId: "5", invoiceNumber: "KGH/2026-27/81", date: "2026-09-14", type: "OUTWARD" },
      items: [{ productId: "7", qty: "10", rate: "6000", gstRate: 3 }], numberTyped: true, total: 61800, intentKey: "seed-key-unheard",
      sentAt: new Date().toISOString(), unheardAt: new Date().toISOString(), savedAt: new Date().toISOString() }));
    holdCopy(slot);
    open();
    expect(await screen.findByText("A bill for LOCAL BUYER, ₹61,800.00, is open in another tab, where its save got no answer: finish it there.")).toBeInTheDocument();
  }, 30000);

  it("its copy restored anyway (the tab closed mid-save) and made another sale meets the bill: both named, nothing lost", async () => {
    server.answer = "lost before";
    const tab1 = open();
    await typeBill();
    await save();
    const key = sentKey(0)!;
    await ended(tab1);
    server.answer = "now";
    open();
    fireEvent.click(await screen.findByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/81"));
    // Tab 1's request lands meanwhile.
    onFile(key);
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "31" } });
    await save();
    expect(sentKey(1)).toBe(key);
    expect(await notice()).toHaveTextContent(/This form holds LOCAL BUYER, 14-09-2026, ₹1,91,580\.00, which isn't on bill KGH\/2026-27\/81\./);
    expect(copy()).toEqual(expect.objectContaining({ total: 191580 }));
    expect(server.booked).toHaveLength(1);
  }, 30000);
});

// CHECK-2's C2-6: a sign-out in another tab sent the typing tab to the sign-in page, even after "Stay", with no word,
// and the bill was gone: the copies went with the sign-out, and the form couldn't write its own once its person had.
describe("signed out, here or in another tab (CHECK-2's C2-6)", () => {
  it("the form writes its copy for its owner, the sign-in page is told it is kept, and only its owner is offered it", async () => {
    localStorage.setItem("gst_last_user", "7");
    const page = open();
    await typeBill();
    // Another tab signs out: the person's mark goes.
    localStorage.removeItem("gst_last_user");
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: "gst_last_user", newValue: null })); });
    expect(copy()).toEqual(expect.objectContaining({ owner: "7", total: 61800 }));
    expect(sessionStorage.getItem("gst_kept_on_signout")).toBe("1");
    page.unmount();
    // Someone else signs in here: not shown it.
    localStorage.setItem("gst_last_user", "9");
    const other = open();
    await settle();
    expect(within(other.container).queryByRole("button", { name: /Restore/ })).toBeNull();
    other.unmount();
    // Its owner again: offered.
    localStorage.setItem("gst_last_user", "7");
    open();
    expect(await screen.findByText(UNSENT)).toBeInTheDocument();
  }, 30000);
});

describe("signed out in another tab, its events one key at a time (CHECK-2's DR2-10)", () => {
  it("the sign-in token's going is a sign-out: the copy is written and the sign-in page told, before the person's mark goes", async () => {
    localStorage.setItem("gst_last_user", "7");
    localStorage.setItem("gst_access_token", "token");
    open();
    await typeBill();
    localStorage.removeItem("gst_access_token");
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: "gst_access_token", oldValue: "token", newValue: null })); });
    expect(copy()).toEqual(expect.objectContaining({ owner: "7", total: 61800 }));
    expect(sessionStorage.getItem("gst_kept_on_signout")).toBe("1");
  }, 30000);

  it("a token renewed isn't one", async () => {
    localStorage.setItem("gst_last_user", "7");
    open();
    await typeBill();
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: "gst_access_token", oldValue: "a", newValue: "b" })); });
    expect(sessionStorage.getItem("gst_kept_on_signout")).toBeNull();
  }, 30000);
});

describe("the leave dialog's words (CHECK-2's C2-9)", () => {
  it("say a bill being typed is kept, as it is", async () => {
    const page = open(["/billing/invoice/list", ADD], 1);
    await typeBill();
    hide();
    act(() => { void page.router.navigate(-1); });
    expect(await screen.findByText("This bill is kept on this device: Add bill offers it back.")).toBeInTheDocument();
  }, 30000);
});

// The code review of CHECK-2's fixes (notes/pr3/check2fix/REVIEW.md): each test fails without its fix.
describe("the code review's findings (CF-1 to CF-11)", () => {
  const HANDED = "draft-9-0b6f3c1e-1111-4222";
  const rohit = () => onFile(HANDED, { id: 390, invoice_number: "KGH/2026-27/80", party_name: "ROHIT VERMA", customer_name: "ROHIT VERMA",
    total_amount: "2997.00", customer: 13, line_items: [{ product_name: "Gold Ornaments 22K", hsn_code: "711319", unit: "gms", quantity: "30.000", rate: "97.000", gst_tax_rate: "0.0300" }] });
  const left = (slot: string, extra: Record<string, unknown>) => localStorage.setItem(`gst_invoice_draft:${slot}`, JSON.stringify({
    form: { businessId: "1", customerId: "5", invoiceNumber: "KGH/2026-27/77", date: "2026-09-14", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
    items: [{ productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "1", rate: "10000", unit: "gms" }],
    numberTyped: true, total: 10300, sentAt: null, savedAt: new Date().toISOString(), ...extra,
  }));
  const gated = () => { let open = () => {}; server.gate = new Promise<void>((r) => { open = r; }); return () => { server.gate = null; open(); }; };

  it("CF-1: Restore of another bill after this form was stopped clears the notice: Save is on for the restored bill", async () => {
    rohit();
    left("seed-x", { intentKey: "seed-key-x" });
    open([{ pathname: ADD, state: { intentKey: HANDED } }]);
    await screen.findByText(UNSENT);
    await typeBill();
    await save();
    await notice();
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("10000"));
    expect(screen.queryByText(/under this bill's save key/)).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    expect(await screen.findByRole("button", { name: "Confirm & Save" })).not.toBeDisabled();
  }, 30000);

  it("CF-2: typing done while Restore looks the copy up is kept, in this form's own copy", async () => {
    left("seed-sent", { intentKey: "seed-key-sent", sentAt: "2026-11-22T09:00:00.000Z" });
    open();
    await screen.findByText(SENT);
    const letThrough = gated();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    // Typed, and not yet written: before its autosave, while the look-up is still out.
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "7777" } });
    await act(async () => { letThrough(); });
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill restored" })));
    expect(deviceCopies().some((c) => c.items?.[0]?.rate === "7777")).toBe(true);
  }, 30000);

  it("CF-3: a bill whose own page can't be read isn't said to differ: named, Save off, and Check again decides", async () => {
    open();
    await typeBill();
    server.answer = "late";
    server.readFails = true;
    await save();
    const said = await notice();
    expect(said).toHaveTextContent("It couldn't be read just now to compare it with this form (LOCAL BUYER, 14-09-2026, ₹61,800.00).");
    expect(within(said).queryByRole("button", { name: /Save this as a new bill|Save as a new bill/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Confirm & Save" })).toBeDisabled();
    server.readFails = false;
    fireEvent.click(within(said).getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("CF-4: a difference outside the party, date and total is named with both sides", async () => {
    open();
    await typeBill();
    server.answer = "late";
    server.lookupFails = true;
    await save();
    await screen.findByText(/couldn't be checked just now/);
    server.lookupFails = false;
    server.answer = "now";
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    fireEvent.change(screen.getByLabelText("Payment"), { target: { value: "credit" } });
    await save();
    expect(await notice()).toHaveTextContent("What differs: the payment (not recorded on file, credit here).");
  }, 30000);

  it("CF-5: a copy another tab holds, stopped there by a bill under its key, isn't said to be being saved", async () => {
    left("seed-stopped", { intentKey: "seed-key-stopped", sentAt: new Date().toISOString(),
      onFile: { id: "390", number: "KGH/2026-27/80", date: "2026-09-14", party: "ROHIT VERMA" } });
    holdCopy("seed-stopped");
    open();
    expect(await screen.findByText("A bill for LOCAL BUYER, ₹10,300.00, is open in another tab, where it isn't saved: bill KGH/2026-27/80 is on file under its save key. Finish it in that tab.")).toBeInTheDocument();
  }, 30000);

  it("CF-7 a: an answer for a key the form no longer holds touches nothing of the bill restored since", async () => {
    left("seed-x", { intentKey: "seed-key-x" });
    open();
    await screen.findByText(UNSENT);
    await typeBill();
    server.answer = "late";
    const letThrough = gated();
    await save();
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("10000"));
    await act(async () => { letThrough(); });
    await settle();
    expect(screen.queryByText(/Landed on/)).toBeNull();
    expect(screen.queryByText(/under this bill's save key/)).toBeNull();
    hide();
    expect(deviceCopies().find((c) => c.intentKey === "seed-key-x")).toEqual(expect.not.objectContaining({ onFile: expect.anything() }));
  }, 30000);

  it("§3.2: a form left at once, before its autosave, writes its copy as it goes", async () => {
    const page = open();
    await typeBill();
    page.unmount();
    expect(deviceCopy()).toEqual(expect.objectContaining({ total: 61800 }));
  }, 30000);

  it("DR2-13 a: once a bill holding the typing is found, the form going writes nothing back", async () => {
    const page = open();
    await typeBill();
    server.answer = "late";
    await save();
    expect(await screen.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    page.unmount();
    expect(deviceCopies()).toEqual([]);
  }, 30000);

  it("§5, DR2-13 d: leaving while a save's fate is unknown and nothing is kept asks, in words that say so", async () => {
    const page = open(["/billing/invoice/list", ADD], 1);
    await typeBill();
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    try {
      hide();
      server.answer = "never";
      await save();
      act(() => { void page.router.navigate(-1); });
      expect(await screen.findByText("This bill may already be saved, and isn't kept on this device. Leave anyway?")).toBeInTheDocument();
    } finally {
      full.mockRestore();
    }
  }, 30000);

  it("DR2-13 h: a bill made a new bill beside bill N and left unsaved says so when offered", async () => {
    rohit();
    const page = open([{ pathname: ADD, state: { intentKey: HANDED } }]);
    await typeBill();
    await save();
    fireEvent.click(within(await notice()).getByRole("button", { name: "Save as a new bill" }));
    hide();
    page.unmount();
    open();
    expect(await screen.findByText(/wasn't saved\. It was to be a new bill beside bill KGH\/2026-27\/80\. Restore it\?$/)).toBeInTheDocument();
  }, 30000);

  it("DR2-13 g: an offer names the party kept with the copy, past the customers loaded", async () => {
    left("seed-far", { intentKey: "seed-key-far", form: { businessId: "1", customerId: "99", invoiceNumber: "", date: "2026-09-14", type: "OUTWARD" }, partyName: "SHAH TRADERS" });
    open();
    expect(await screen.findByText(/^A bill for SHAH TRADERS, ₹10,300\.00, typed at /)).toBeInTheDocument();
  }, 30000);

  it("DR2-13 c: a copy met as not its bill's is offered so when the look-up can't be had", async () => {
    left("seed-marked", { intentKey: "seed-key-marked", sentAt: new Date().toISOString(),
      onFile: { id: "390", number: "KGH/2026-27/80", date: "2026-09-14", party: "ROHIT VERMA", total: "2997.00" } });
    server.lookupFails = true;
    open();
    expect(await screen.findByText(/typed here isn't what is on file under its save key: bill KGH\/2026-27\/80 of 14-09-2026 for ROHIT VERMA, ₹2,997\.00\./)).toBeInTheDocument();
  }, 30000);

  it("CF-10: on the form, the notice sits with Create, not at the top of the page", async () => {
    rohit();
    open([{ pathname: ADD, state: { intentKey: HANDED } }]);
    await typeBill();
    await save();
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    const create = screen.getAllByRole("button", { name: /Create Invoice/ })[0];
    expect(within(create.parentElement!).getByRole("alert")).toHaveTextContent(/under this bill's save key/);
  }, 30000);

  it("CF-11 a: kept only in this tab (the device full), the sign-in page is told so", async () => {
    localStorage.setItem("gst_last_user", "7");
    const real = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (this === localStorage && k.startsWith("gst_invoice_draft")) throw new DOMException("full", "QuotaExceededError");
      return real.call(this, k, v);
    });
    try {
      open();
      await typeBill();
      localStorage.removeItem("gst_last_user");
      act(() => { window.dispatchEvent(new StorageEvent("storage", { key: "gst_last_user", newValue: null })); });
      expect(sessionStorage.getItem("gst_kept_on_signout")).toBe("tab");
    } finally {
      full.mockRestore();
    }
  }, 30000);
});
