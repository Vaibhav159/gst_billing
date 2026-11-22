/**
 * One intent, one bill (walkthrough W-1; notes/pr2/walk-fixes/CONTRACT.md §1, §6). A bill saved while the page wasn't
 * looking came back as "an unsaved draft"; Restore gave it the next number, and Save booked the same sale again (seen
 * 8 times). Each bill typed now carries one key, kept with its device copy and sent with every create of it; a copy
 * whose Save was sent is looked up before it is offered, keeps its number, and the server answers a second send of
 * it with the bill on file (`already_booked`). The server here books a key once, as the contract has it.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import InvoiceForm from "./InvoiceForm";
import { deviceCopies, deviceCopy } from "@/test/deviceCopies";

type Row = { id: number; invoice_number: string; invoice_date: string; party_name: string; customer_name: string; total_amount?: string; customer?: number };
type Sent = { intentKey?: string; invoiceNumber: string; invoice_date: string; overrideWarnings?: boolean; total: number; customerId: string };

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
    // The real create's one number a year per firm (409 duplicate_invoice_number), when on.
    unique: false,
    // A create held until the test answers it with `held()`.
    hold: false,
    held: null as null | (() => void),
    // The requests a page left unanswered: a reload ends them, as it ends the page that sent them.
    hanging: [] as Array<() => void>,
  };
  const unanswered = () => new Promise((_, reject) => {
    server.hanging.push(() => reject(Object.assign(new Error("Request aborted"), { code: "ECONNABORTED" })));
  });
  const words = (row: Row) => `bill ${row.invoice_number} of ${row.invoice_date.split("-").reverse().join("-")} for ${row.party_name}`;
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
    const row = { id: 401 + server.booked.length, invoice_number: sent.invoiceNumber, invoice_date: sent.invoice_date,
      party_name: "LOCAL BUYER", customer_name: "LOCAL BUYER", total_amount: sent.total.toFixed(2), customer: Number(sent.customerId) };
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
      if (server.lookupFails) return Promise.reject(Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" }));
      const row = server.byKey[key];
      return Promise.resolve({ data: { count: row ? 1 : 0, results: row ? [row] : [] } });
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
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
  mapDjangoInvoice: (inv: unknown) => inv,
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn() } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => device.phone }));
vi.mock("@/contexts/MobileModeContext", () => ({ useMobileMode: () => ({ mobileMode: device.mode, setMobileMode: vi.fn() }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const DRAFT_KEY = "gst_invoice_draft";

afterEach(() => {
  localStorage.clear();
  Object.assign(server, { next: 81, booked: [], byKey: {}, answer: "now", lookupFails: false, lookups: [], hanging: [], unique: false, hold: false, held: null });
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
    expect(await screen.findByText("You have an unsaved draft. Would you like to restore it?")).toBeInTheDocument();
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
    expect(await screen.findByText(/You have an unsaved draft/)).toBeInTheDocument();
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
    form: { businessId: "1", customerId: "5", invoiceNumber: "KGH/2026-27/81", date: "2026-09-14", type: "OUTWARD", paymentMode: "", isIGST: false },
    items: [{ productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
    numberTyped: false, intentKey: "0b6f3c1e-1111-4222-8333-444455556666", sentAt: null }));

  it("is looked up, and when its bill is on file (saved from another tab) is shown as saved, and its copy goes", async () => {
    unsent();
    server.byKey["0b6f3c1e-1111-4222-8333-444455556666"] = { id: 401, invoice_number: "KGH/2026-27/81", invoice_date: "2026-09-14",
      party_name: "LOCAL BUYER", customer_name: "LOCAL BUYER" };
    open();
    expect(await screen.findByText("Already saved: bill KGH/2026-27/81 of 14-09-2026 for LOCAL BUYER.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open" })).toHaveAttribute("href", "/billing/invoice/401");
    expect(screen.queryByText(/unsaved draft/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Restore/ })).toBeNull();
    expect(deviceCopy()).toBeNull();
  }, 30000);

  it("is offered as today's draft when the lookup can't be had", async () => {
    unsent();
    server.lookupFails = true;
    open();
    expect(await screen.findByText("You have an unsaved draft. Would you like to restore it?")).toBeInTheDocument();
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
    expect(screen.queryByText(/unsaved draft/)).toBeNull();
    expect(deviceCopy()).toBeNull();
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("when the lookup can't be had, comes back with its own number, and its second save carries the first key: the bill on file opens, and nothing is made", async () => {
    const key = await savedUnheard();
    server.lookupFails = true;
    open();
    expect(await screen.findByText(/A bill was being saved when this page closed/)).toBeInTheDocument();
    expect(screen.queryByText(/unsaved draft/)).toBeNull();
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
    expect(await screen.findByText("A bill was being saved when this page closed, and it isn't on file yet. Restore it to save it?")).toBeInTheDocument();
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
    await screen.findByText(/it isn't on file yet/);
    server.byKey[key] = { id: 401, invoice_number: "KGH/2026-27/81", invoice_date: "2026-09-14", party_name: "LOCAL BUYER", customer_name: "LOCAL BUYER" };
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    expect(await screen.findByText("Already saved: bill KGH/2026-27/81 of 14-09-2026 for LOCAL BUYER.")).toBeInTheDocument();
    expect(server.lookups).toEqual([key, key]);
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Bill restored" }));
    expect(deviceCopy()).toBeNull();
    expect(screen.getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("");
  }, 30000);
});

// Review R1-1: a copy changed after a lost answer, found on file on opening: the changes went with the copy, and the
// notice said only "Already saved".
describe("W-1: a device copy changed after its save went unanswered", () => {
  it("found on file on opening, says the change isn't on the bill, with the bill as on file and a way to it", async () => {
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
    expect(await screen.findByText("Bill KGH/2026-27/81 is on file as first saved: ₹61,800.00 of 14-09-2026 for LOCAL BUYER. "
      + "The change made since isn't on it: open the bill and edit it.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open" })).toHaveAttribute("href", "/billing/invoice/401");
    expect(screen.queryByRole("button", { name: /Restore/ })).toBeNull();
    expect(deviceCopy()).toBeNull();
  }, 30000);

  it("written before copies kept their total, compares the number, date and customer only", async () => {
    const key = "0b6f3c1e-1111-4222-8333-444455556666";
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      form: { businessId: "1", customerId: "5", invoiceNumber: "KGH/2026-27/81", date: "2026-09-14", type: "OUTWARD", paymentMode: "", isIGST: false },
      items: [{ productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6100", unit: "gms" }],
      numberTyped: true, intentKey: key, sentAt: "2026-09-14T10:00:00.000Z" }));
    server.byKey[key] = { id: 401, invoice_number: "KGH/2026-27/81", invoice_date: "2026-09-14", party_name: "LOCAL BUYER",
      customer_name: "LOCAL BUYER", total_amount: "61800.00", customer: 5 };
    open();
    expect(await screen.findByText("Already saved: bill KGH/2026-27/81 of 14-09-2026 for LOCAL BUYER.")).toBeInTheDocument();
  }, 30000);
});

describe("W-1: a sent bill restored and changed", () => {
  it("is this form's own bill when saved again: the bill on file opens, with the change said not to be on it, not asked about as another's (RW-1's guard)", async () => {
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
    expect(await screen.findByText(/A bill was being saved when this page closed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/81"));
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
    await save();
    expect(sentKey(1)).toBe(key);
    expect(await screen.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill KGH/2026-27/81 is on file", description: expect.stringMatching(/The change made since isn't on it/) }));
    expect(screen.queryByText(/Not saved yet/)).toBeNull();
    expect(server.booked).toHaveLength(1);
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
    expect(await t.findByText("You have an unsaved draft. Would you like to restore it?")).toBeInTheDocument();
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
    expect(screen.queryByText(/unsaved draft|open in another tab/)).toBeNull();
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("two tabs pressing Restore on one free copy at once: one gets it, the other is told and stays a new bill under its own key (DESIGN.md §2.3)", async () => {
    const { tab1, k1 } = await typedInTab1();
    tab1.unmount();
    const tab2 = open();
    const tab3 = open();
    const t2 = within(tab2.container);
    const t3 = within(tab3.container);
    expect(await t2.findByText("You have an unsaved draft. Would you like to restore it?")).toBeInTheDocument();
    expect(await t3.findByText("You have an unsaved draft. Would you like to restore it?")).toBeInTheDocument();
    fireEvent.click(t2.getByRole("button", { name: /Restore/ }));
    fireEvent.click(t3.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Not restored", description: "That bill is open in another tab now: finish it there." })));
    expect(toast.mock.calls.filter(([t]) => t.title === "Draft Restored")).toHaveLength(1);
    const copies = deviceCopies();
    expect(copies.filter((c) => c.intentKey === k1)).toHaveLength(1);
  }, 30000);

  it("typing of this form's own, then Restore of another's: its own typing stays on the device, offered later", async () => {
    const { tab1 } = await typedInTab1();
    tab1.unmount();
    const tab2 = open();
    const t2 = within(tab2.container);
    expect(await t2.findByText("You have an unsaved draft. Would you like to restore it?")).toBeInTheDocument();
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
    expect(await t2.findByText("You have an unsaved draft. Would you like to restore it?")).toBeInTheDocument();
    expect(await t3.findByText("You have an unsaved draft. Would you like to restore it?")).toBeInTheDocument();
    fireEvent.click(t2.getByRole("button", { name: /Restore/ }));
    fireEvent.click(t3.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Not discarded" })));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft Restored" })));
  }, 30000);
});

describe("the save key's root fix: the copies on the device (the review's RF-4, RF-8, RF-10, RF-11)", () => {
  /** A copy left by a form whose tab is gone: free, as no live form holds it. */
  const left = (slot: string, extra: Record<string, unknown>) => localStorage.setItem(`gst_invoice_draft:${slot}`, JSON.stringify({
    form: { businessId: "1", customerId: "5", invoiceNumber: "KGH/2026-27/77", date: "2026-09-14", type: "OUTWARD" },
    items: [{ productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
    numberTyped: true, total: 61800, sentAt: null, savedAt: new Date().toISOString(), ...extra,
  }));
  const OFFER = "You have an unsaved draft. Would you like to restore it?";

  it("a second Restore of a copy another tab restored a moment before finds it gone, and doesn't restore it again (Restore's re-read)", async () => {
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
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Not restored", description: "That bill was saved or removed meanwhile, in another tab." })));
    expect(toast.mock.calls.filter(([t]) => t.title === "Draft Restored")).toHaveLength(1);
  }, 30000);

  it("a copy whose Save was sent is offered before a newer one never sent", async () => {
    left("seed-new", { intentKey: "seed-key-new1", savedAt: new Date().toISOString() });
    left("seed-sent", { intentKey: "seed-key-sent", sentAt: "2026-11-22T09:00:00.000Z", savedAt: "2026-11-22T09:00:00.000Z" });
    open();
    expect(await screen.findByText(/^A bill was being saved when this page closed, and it isn't on file yet\. Restore it to save it\? 1 more on this device, offered after this one\.$/)).toBeInTheDocument();
  }, 30000);

  it("one on file is said so and goes, and the next copy is offered after it (RF-4)", async () => {
    server.byKey["seed-key-sent"] = { id: 402, invoice_number: "KGH/2026-27/77", invoice_date: "2026-09-14", party_name: "LOCAL BUYER", customer_name: "LOCAL BUYER", total_amount: "61800.00", customer: 5 };
    left("seed-sent", { intentKey: "seed-key-sent", sentAt: "2026-11-22T09:00:00.000Z", savedAt: "2026-11-22T09:00:00.000Z" });
    left("seed-new", { intentKey: "seed-key-new1" });
    open();
    expect(await screen.findByText("Already saved: bill KGH/2026-27/77 of 14-09-2026 for LOCAL BUYER.")).toBeInTheDocument();
    expect(await screen.findByText(OFFER)).toBeInTheDocument();
    expect(deviceCopies().map((c) => c.intentKey)).toEqual(["seed-key-new1"]);
  }, 30000);

  it("a copy never sent, a month old, is let go; one sent that old is still asked about (RF-10)", async () => {
    const old = new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString();
    left("seed-old", { intentKey: "seed-key-old1", savedAt: old });
    left("seed-old-sent", { intentKey: "seed-key-old2", savedAt: old, sentAt: old });
    open();
    expect(await screen.findByText(/^A bill was being saved when this page closed/)).toBeInTheDocument();
    expect(deviceCopies().map((c) => c.intentKey)).toEqual(["seed-key-old2"]);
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
  it("without Web Locks (plain http): another tab's typing never sent isn't offered; this tab's own, after a reload, is, under a key of its own (DESIGN.md §2.5)", async () => {
    const locks = Object.getOwnPropertyDescriptor(navigator, "locks")!;
    Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
    try {
      const tab1 = open();
      await typeBill();
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      const k1 = copy().intentKey as string;
      tab1.unmount();
      // Written by another tab: not offered here.
      const slot = Object.keys({ ...localStorage }).find((k) => k.startsWith("gst_invoice_draft:"))!;
      const mine = localStorage.getItem(slot)!;
      localStorage.setItem(slot, JSON.stringify({ ...JSON.parse(mine), tab: "another-tab" }));
      const tab2 = open();
      await settle();
      expect(within(tab2.container).queryByRole("button", { name: /Restore/ })).toBeNull();
      tab2.unmount();
      // Written by this tab before a reload: offered, and restored under a key of its own (the design review's DR-16).
      localStorage.setItem(slot, mine);
      const tab3 = open();
      fireEvent.click(await within(tab3.container).findByRole("button", { name: /Restore/ }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Draft Restored" })));
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(copy().intentKey).not.toBe(k1);
    } finally {
      Object.defineProperty(navigator, "locks", locks);
    }
  }, 30000);

  it("without Web Locks: another tab's bill whose Save was sent is looked up, and offered under its key with a word about that tab (W-1's closed tab)", async () => {
    const locks = Object.getOwnPropertyDescriptor(navigator, "locks")!;
    Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
    try {
      server.answer = "lost before";
      const tab1 = open();
      await typeBill();
      await save();
      const k1 = sentKey(0);
      await ended(tab1);
      const slot = Object.keys({ ...localStorage }).find((k) => k.startsWith("gst_invoice_draft:"))!;
      localStorage.setItem(slot, JSON.stringify({ ...JSON.parse(localStorage.getItem(slot)!), tab: "another-tab" }));
      server.answer = "now";
      open();
      expect(await screen.findByText(/isn't on file yet\. Restore it to save it\? If the tab that sent it is still open, finish it there\./)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill restored" })));
      await save();
      expect(sentKey(1)).toBe(k1);
      expect(server.booked).toHaveLength(1);
    } finally {
      Object.defineProperty(navigator, "locks", locks);
    }
  }, 30000);

  it("storage full: the form says its bill isn't kept on the device", async () => {
    open();
    await typeBill();
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    try {
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(await screen.findByText("This device's storage is full: this bill isn't kept on it if the tab closes.")).toBeInTheDocument();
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
    expect(await screen.findByText("You have an unsaved draft. Would you like to restore it? It is from before the app was updated: if it is still open in another tab, finish it there.")).toBeInTheDocument();
  }, 30000);
});

// The one net kept (DESIGN.md §3): a bill under a key this form never sent that isn't what it holds. One form at a time
// holds a key, so no path is known to reach it (here, a key handed in the history entry, as a saved draft will hand its
// own). Nothing is booked, now or later under this key: the form stays, Save is off, and the words name the bill.
describe("the one net kept: a bill under this form's key that isn't what it holds", () => {
  const HANDED = "draft-9-0b6f3c1e-1111-4222";
  const rohit = (number = "KGH/2026-27/80") => ({ id: 390, invoice_number: number, invoice_date: "2026-09-14", party_name: "ROHIT VERMA",
    customer_name: "ROHIT VERMA", total_amount: "2997.00", customer: 13 });
  const NET = "Not saved: bill KGH/2026-27/80 of 14-09-2026 for ROHIT VERMA, ₹2,997.00, is on file under this bill's save key, and it isn't what this form holds. Nothing here was saved, and Save is off on this form. Open it to check it. If this is another sale, close this tab: Add bill then offers this typing back, to save as a new bill.";

  it("books nothing, names the bill with Open, keeps Save off on the form, the review reopened too; the typing is kept under a key of its own, offered back once the tab is closed (RF-1)", async () => {
    server.byKey[HANDED] = rohit();
    const page = open([{ pathname: ADD, state: { intentKey: HANDED } }]);
    await typeBill();
    await save();
    expect(sentKey(0)).toBe(HANDED);
    expect(await screen.findByText(NET)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open bill KGH/2026-27/80" })).toHaveAttribute("href", "/billing/invoice/390");
    expect(screen.getByRole("button", { name: /Confirm & Save/ })).toBeDisabled();
    expect(screen.queryByText(/Landed on/)).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    expect(await screen.findByText(NET)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Confirm & Save/ })).toBeDisabled();
    expect(create).toHaveBeenCalledTimes(1);
    expect(server.booked).toHaveLength(0);
    // The stopped sale's typing: under a key of its own, never sent; offered back once this tab is closed.
    expect(copy()).toEqual(expect.objectContaining({ sentAt: null }));
    expect(copy().intentKey).not.toBe(HANDED);
    page.unmount();
    open();
    expect(await screen.findByText("You have an unsaved draft. Would you like to restore it?")).toBeInTheDocument();
    expect(server.booked).toHaveLength(0);
  }, 30000);

  it("isn't met after a save that may have booked it, a refusal (a 429) between: the form's own bill opens, with the change said not to be on it (RV-4, the design review's DR-15)", async () => {
    open();
    await typeBill();
    server.answer = "late";
    server.lookupFails = true;
    await save();
    expect(await screen.findByText(/couldn't be checked just now/)).toBeInTheDocument();
    server.answer = "now";
    create.mockRejectedValueOnce({ response: { status: 429, data: { detail: "Request was throttled." } } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Confirm & Save" })).not.toBeDisabled());
    fireEvent.click(screen.getAllByRole("button", { name: "Go back" })[0]);
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } });
    await save();
    expect(await screen.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill KGH/2026-27/81 is on file", description: expect.stringMatching(/The change made since isn't on it/) }));
    expect(screen.queryByText(/^Not saved:/)).toBeNull();
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("a refusal (a 429) after an unheard save keeps the copy sent: closed, the next Add bill says the bill is on file as first saved, the change not on it (RF-2)", async () => {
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
    expect(await screen.findByText(/^Bill KGH\/2026-27\/81 is on file as first saved: ₹61,800\.00 of 14-09-2026 for LOCAL BUYER\. The change made since isn't on it/)).toBeInTheDocument();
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
    expect(await screen.findByText(/A bill was being saved when this page closed\. It couldn't be checked just now/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill restored" })));
    server.lookupFails = false;
    await save();
    expect(await screen.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(screen.queryByText(/^Not saved:/)).toBeNull();
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("answered after the form was left: the toast says so in the net's words, and nothing is booked", async () => {
    server.byKey[HANDED] = rohit();
    server.hold = true;
    const page = open(["/elsewhere", { pathname: ADD, state: { intentKey: HANDED } }], 1);
    await typeBill();
    await save();
    await act(() => page.router.navigate(-1));
    expect(screen.getByText("Landed on /elsewhere")).toBeInTheDocument();
    await act(async () => { server.held!(); });
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill not saved", description: `${NET} Add bill offers it back now.` })));
    expect(server.booked).toHaveLength(0);
    // Kept under a key of its own (RF-1), so the next Add bill offers it.
    expect(copy()).toEqual(expect.objectContaining({ sentAt: null }));
    expect(copy().intentKey).not.toBe(HANDED);
    page.unmount();
    open();
    expect(await screen.findByText("You have an unsaved draft. Would you like to restore it?")).toBeInTheDocument();
  }, 30000);
});
