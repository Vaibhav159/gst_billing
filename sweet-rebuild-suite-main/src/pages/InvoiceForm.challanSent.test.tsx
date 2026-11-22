/**
 * A challan saved during a refresh (the re-walk's RW-2, row 42): the form came back empty with no word, and typed again
 * the challan was saved a second time (DC/2026-27/2 and /3, one dispatch). A new challan's Create challan now keeps
 * its form, lines, note and key on the device from the send to its answer, in a slot of its form's own
 * (`gst_challan_sent:<copyId>`, CHECK-2's fixes DR2-6); New delivery challan looks that copy up by its key: on file, it
 * says so with Open; not on file, or not checked, it offers it back under the same key, named (F1-14). The server here
 * books a key once, as the contract has it, and answers a look-up by key exactly.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderAt } from "@/test/renderRoutes";
import InvoiceForm from "./InvoiceForm";

type Body = Record<string, unknown> & { intent_key?: string; challan_number: string; challan_date: string; note?: string };
type Challan = Body & { id: number; party_name: string };
// How a create's answer comes: at once; a 502 after the server saved; never, the server saved (the page is gone
// first); held until the test gives it; the server's work and its answer both held ("booking"); or the request never
// reaches the server at all.
type How = "now" | "502" | "never" | "held" | "booking" | "lost before";

const { get, post, patch, create, toast, server } = vi.hoisted(() => {
  const server = {
    challans: [] as Challan[],
    answers: [] as How[],
    lookups: [] as string[],
    lookupFails: false,
    // The requests a page left unanswered: a reload ends them, as it ends the page that sent them.
    hanging: [] as Array<() => void>,
    // Answers held until the test gives them.
    held: [] as Array<() => void>,
  };
  const unanswered = () => new Promise((_, reject) => {
    server.hanging.push(() => reject(Object.assign(new Error("Request aborted"), { code: "ECONNABORTED" })));
  });
  return {
    server,
    toast: vi.fn(),
    create: vi.fn(),
    get: vi.fn((url: string, _config?: { timeout?: number }) => {
      const [path, query = ""] = url.split("?");
      const q = new URLSearchParams(query);
      if (path === "delivery-challans/" && q.has("intent_key")) {
        const key = q.get("intent_key")!;
        server.lookups.push(key);
        if (server.lookupFails) return Promise.reject(Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" }));
        const found = server.challans.filter((c) => c.intent_key === key);
        return Promise.resolve({ data: { count: found.length, next: null, previous: null, results: found } });
      }
      if (path === "delivery-challans/next_number/") return Promise.resolve({ data: { next_number: `DC/2026-27/${15 + server.challans.length}` } });
      if (path === "delivery-challans/12/") {
        return Promise.resolve({ data: {
          id: 12, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, party_name: "LOCAL BUYER", party_address: "", party_gstin: "",
          party_state: "RAJASTHAN", place_of_supply: "08", challan_number: "DC/2026-27/14", challan_date: "2026-11-18", note: "",
          lines: [{ id: 101, product_name: "Gold Ornaments 22K", hsn_code: "711319", unit: "gms", gst_tax_rate: "0.0300", quantity: "10.000",
            rate: "6000.000", cgst: "900.000", sgst: "900.000", igst: "0.000", amount: "61800.000", taxable: "60000.00", position: 0,
            state: "with_buyer", invoice: null, invoice_number: "", invoice_date: null, returned_on: null }],
          pieces: 1, with_buyer: 1, value: "60000.00", value_with_buyer: "60000.00", status: "open", due_date: "2027-05-18",
          created_by_name: "Kiran", created_at: "", updated_at: "",
        } });
      }
      if (path === "invoices/next_invoice_number/") return Promise.resolve({ data: { next_invoice_number: "KGH/2026-27/22" } });
      if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
      return Promise.resolve({ data: [] });
    }),
    // delivery-challans/: a key on file is answered with its challan, whatever else is sent (contract §1.3).
    post: vi.fn((_url: string, body: Body, _config?: { timeout?: number }) => {
      const how = server.answers.shift() ?? "now";
      if (how === "lost before") return unanswered();
      if (how === "booking") {
        return new Promise((resolve) => server.held.push(() => { server.answers.unshift("now"); resolve(post(_url, body)); }));
      }
      const had = body.intent_key ? server.challans.find((c) => c.intent_key === body.intent_key) : undefined;
      let reply: unknown;
      if (had) {
        reply = { ...had, already_booked: true,
          detail: `Already saved: this is challan ${had.challan_number} of ${had.challan_date.split("-").reverse().join("-")} for LOCAL BUYER. Nothing was saved twice.` };
      } else {
        const made: Challan = { ...body, id: 31 + server.challans.length, business: Number(body.business), customer: Number(body.customer), party_name: "LOCAL BUYER" };
        server.challans.push(made);
        reply = made;
      }
      if (how === "502") return Promise.reject({ response: { status: 502, data: "<html><title>502 Bad Gateway</title></html>" } });
      if (how === "never") return unanswered();
      if (how === "held") return new Promise((resolve) => server.held.push(() => resolve({ data: reply })));
      return Promise.resolve({ data: reply });
    }),
    patch: vi.fn(() => new Promise(() => {})),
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

afterEach(() => {
  localStorage.clear();
  Object.assign(server, { challans: [], answers: [], lookups: [], lookupFails: false, hanging: [], held: [] });
  get.mockClear(); post.mockClear(); patch.mockClear(); create.mockReset(); toast.mockClear();
});

const SENT = "gst_challan_sent:";
const BILL_COPY = "gst_invoice_draft";
const NEW = "/billing/challan/new";
// Named (CHECK-2's fixes, F1-14): the party, the date, and when it was sent from here.
const SENT_HERE = "A challan for LOCAL BUYER, \\d\\d-\\d\\d-\\d{4}, sent from here at \\d{1,2}:\\d\\d [ap]m, \\d{1,2} [A-Z][a-z]{2}";
const NOT_ON_FILE = new RegExp(`^${SENT_HERE}, got no answer, and it isn't on file yet\\. Restore puts it back to send again: it won't be saved twice\\.$`);
const UNCHECKED = new RegExp(`^${SENT_HERE}, got no answer\\. It couldn't be checked just now\\. Create challan checks first, so it can't be saved twice\\.$`);
const renderNew = () => renderAt(NEW, <InvoiceForm mode="create" kind="challan" />);
const numberBox = () => screen.getByLabelText("Challan no.") as HTMLInputElement;
const review = () => screen.getByRole("dialog", { name: "Review challan before saving" });
const keys = () => post.mock.calls.map((c) => (c[1] as Body).intent_key);
/** Each challan form's sent copy on the device, by its slot. */
const sentCopies = () => {
  const found: Record<string, Record<string, unknown>> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const name = localStorage.key(i)!;
    if (name.startsWith(SENT)) found[name.slice(SENT.length)] = JSON.parse(localStorage.getItem(name)!);
  }
  return found;
};
/** The one sent copy on the device, or null. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sentCopy = (): any => {
  const all = Object.values(sentCopies());
  expect(all.length).toBeLessThanOrEqual(1);
  return all[0] ?? null;
};
/** The page's requests still on their way, ended with it: a refresh ends them all. */
const refresh = async (page: { unmount: () => void }) => { page.unmount(); await act(async () => { server.hanging.splice(0).forEach((end) => end()); }); };

/** A challan of 10 g at ₹6,000 to LOCAL BUYER with a note, its review open. */
async function reviewChallan(number = "DC/2026-27/15") {
  await waitFor(() => expect(numberBox()).toHaveValue(number));
  fireEvent.click(screen.getByRole("button", { name: "Customer: Search Customer" }));
  fireEvent.click(screen.getByText("LOCAL BUYER"));
  fireEvent.click(screen.getByRole("button", { name: "Product, line 1: Search Product" }));
  fireEvent.click(screen.getByText("Gold Ornaments 22K"));
  fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
  fireEvent.change(screen.getByLabelText(/Note/), { target: { value: "REWALK hand delivery" } });
  fireEvent.click(screen.getByRole("button", { name: /Create challan/ }));
  return screen.findByRole("dialog", { name: "Review challan before saving" });
}
/** Create challan pressed and sent, its answer as `how` says. */
async function send(how: How = "now") {
  server.answers.push(how);
  const calls = post.mock.calls.length;
  fireEvent.click(within(review()).getByRole("button", { name: /Confirm & Save/ }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(calls + 1));
}
/** The answers held, given. */
const give = () => act(async () => { server.held.splice(0).forEach((answer) => answer()); });
/** A challan sent, the page refreshed before its answer; then New delivery challan. */
async function refreshedMidSave(how: How) {
  const page = renderNew();
  await reviewChallan();
  await send(how);
  await refresh(page);
  return renderNew();
}
/** The form as a new challan opens: the next number, no party, an empty line, no note. */
async function expectEmpty() {
  await waitFor(() => expect(numberBox()).toHaveValue(`DC/2026-27/${15 + server.challans.length}`));
  expect(screen.getByRole("button", { name: "Customer: Search Customer" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Product, line 1: Search Product" })).toBeInTheDocument();
  expect(screen.getByLabelText(/Note/)).toHaveValue("");
}

describe("a challan saved during a refresh (the re-walk's RW-2, row 42)", () => {
  it("on file: New delivery challan says it is saved, with Open, and the form is empty, a new challan; the copy goes", async () => {
    await refreshedMidSave("never");
    const day = server.challans[0].challan_date.split("-").reverse().join("-");
    const words = await screen.findByText(`Already saved: challan DC/2026-27/15 of ${day} for LOCAL BUYER.`);
    const notice = words.closest("[role=status]") as HTMLElement;
    expect(within(notice).getByRole("link", { name: "Open" })).toHaveAttribute("href", "/billing/challan/31");
    expect(screen.queryByRole("button", { name: /Restore/ })).toBeNull();
    await expectEmpty();
    expect(server.lookups).toEqual([keys()[0]]);
    expect(sentCopy()).toBeNull();
    // Another challan typed here is one of its own, under a key of its own.
    await reviewChallan("DC/2026-27/16");
    await send("now");
    expect(await screen.findByText("Landed on /billing/challan/32")).toBeInTheDocument();
    expect(keys()[1]).not.toBe(keys()[0]);
  }, 30000);

  it("not on file: a banner offers it back; Restore brings the typing back, and Create challan sends the same key", async () => {
    await refreshedMidSave("lost before");
    expect(await screen.findByText(NOT_ON_FILE)).toBeInTheDocument();
    await expectEmpty();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Customer: LOCAL BUYER" })).toBeInTheDocument());
    expect(numberBox()).toHaveValue("DC/2026-27/15");
    expect(screen.getByRole("button", { name: "Product, line 1: Gold Ornaments 22K" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Quantity, line 1" })).toHaveValue("10");
    expect(screen.getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("6000");
    expect(screen.getByLabelText(/Note/)).toHaveValue("REWALK hand delivery");
    expect(screen.queryByText(NOT_ON_FILE)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Create challan/ }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Review challan before saving" })).getByRole("button", { name: /Confirm & Save/ }));
    expect(await screen.findByText("Landed on /billing/challan/31")).toBeInTheDocument();
    expect(keys()).toHaveLength(2);
    expect(keys()[1]).toBe(keys()[0]);
    expect(post.mock.calls[1][1]).toEqual(expect.objectContaining({ challan_number: "DC/2026-27/15", note: "REWALK hand delivery" }));
    expect(server.challans).toHaveLength(1);
    expect(sentCopy()).toBeNull();
  }, 30000);

  it("restored after it got there after all, Create challan is answered with the challan on file, not a second", async () => {
    await refreshedMidSave("lost before");
    expect(await screen.findByText(NOT_ON_FILE)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Customer: LOCAL BUYER" })).toBeInTheDocument());
    // The first send reached the server meanwhile, under its key.
    server.challans.push({ ...(post.mock.calls[0][1] as Body), id: 31, business: 1, customer: 5, party_name: "LOCAL BUYER" });
    fireEvent.click(screen.getByRole("button", { name: /Create challan/ }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Review challan before saving" })).getByRole("button", { name: /Confirm & Save/ }));
    expect(await screen.findByText("Landed on /billing/challan/31")).toBeInTheDocument();
    expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Challan already saved" }));
    expect(server.challans).toHaveLength(1);
  }, 30000);

  it("opened while this tab's own send is on its way (Back, then New challan): waits for it, then finds it on file", async () => {
    const page = renderNew();
    await reviewChallan();
    await send("booking");
    // Back to the Challans tab and New challan: the send goes on, and the server books it only now.
    page.unmount();
    renderNew();
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(server.lookups).toEqual([]);
    await give();
    const day = server.challans[0].challan_date.split("-").reverse().join("-");
    expect(await screen.findByText(`Already saved: challan DC/2026-27/15 of ${day} for LOCAL BUYER.`)).toBeInTheDocument();
    expect(screen.queryByText(NOT_ON_FILE)).toBeNull();
    expect(server.lookups).toEqual([keys()[0]]);
  }, 30000);

  it("not on file: Discard drops the copy, and the form stays empty", async () => {
    await refreshedMidSave("lost before");
    expect(await screen.findByText(NOT_ON_FILE)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByText(NOT_ON_FILE)).toBeNull();
    // After the sender's lock (the review's RF-5), a moment later.
    await waitFor(() => expect(sentCopy()).toBeNull());
    await expectEmpty();
  }, 30000);

  // The root fix's P4: the copy is its sender's while that tab is open (PR 3's owner lock, gst-bill-copy:<copyId>). It is
  // named, not offered (CHECK-2's fixes, DR2-6).
  it("isn't offered in a second tab while the tab that sent it is still open, only named; once that tab is closed, it is", async () => {
    const first = renderNew();
    await reviewChallan();
    // Saved, its answer lost (a 502): the copy stays, and the tab that sent it is still open. Its send got no answer, so
    // it isn't "being sent" (CHECK-2's review, FC-13).
    await send("502");
    await waitFor(() => expect(sentCopy()).toEqual(expect.objectContaining({ unheardAt: expect.any(String) })));
    const second = renderNew();
    expect(await within(second.container).findByText("A challan for LOCAL BUYER is open in another tab, where its send got no answer: finish it there.")).toBeInTheDocument();
    await act(() => new Promise((r) => setTimeout(r, 150)));
    expect(server.lookups).toEqual([]);
    expect(within(second.container).queryByText(/^Already saved: challan/)).toBeNull();
    expect(within(second.container).queryByRole("button", { name: /Restore/ })).toBeNull();
    expect(sentCopy()).toEqual(expect.objectContaining({ intentKey: keys()[0], owner: null, party: "LOCAL BUYER" }));
    second.unmount();
    await refresh(first);
    renderNew();
    expect(await screen.findByText(/^Already saved: challan DC\/2026-27\/15 of /)).toBeInTheDocument();
  }, 30000);

  // The scoped review's RF-3: two tabs offered one copy; the second's Restore, on its stale offer, would put one key
  // on two forms. It reads the copy again after the lock, and finds the first tab's name on it.
  it("offered in two tabs: the second Restore finds it taken by the first, and says so; one form holds the key", async () => {
    const page = renderNew();
    await reviewChallan();
    await send("lost before");
    await refresh(page);
    const b = renderNew();
    const c = renderNew();
    await waitFor(() => expect(screen.getAllByText(NOT_ON_FILE)).toHaveLength(2));
    fireEvent.click(within(b.container).getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(within(b.container).queryByText(NOT_ON_FILE)).toBeNull());
    // Moved into the first one's own slot.
    const named = Object.keys(sentCopies());
    expect(named).toHaveLength(1);
    fireEvent.click(within(c.container).getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Not restored" })));
    expect(within(c.container).getByRole("button", { name: "Customer: Search Customer" })).toBeInTheDocument();
    expect(Object.keys(sentCopies())).toEqual(named);
  }, 30000);

  // RF-5: the second tab's Discard, on its stale offer, removed the copy the first tab had restored.
  it("offered in two tabs, restored in one: the other's Discard leaves that tab's copy", async () => {
    const page = renderNew();
    await reviewChallan();
    await send("lost before");
    await refresh(page);
    const b = renderNew();
    const c = renderNew();
    await waitFor(() => expect(screen.getAllByText(NOT_ON_FILE)).toHaveLength(2));
    fireEvent.click(within(b.container).getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(within(b.container).queryByText(NOT_ON_FILE)).toBeNull());
    fireEvent.click(within(c.container).getByRole("button", { name: "Discard" }));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(sentCopy()).toEqual(expect.objectContaining({ intentKey: keys()[0] }));
  }, 30000);

  it("not checked (offline, a 5xx): the same banner, in words that say so; Restore brings it back under its key", async () => {
    const page = renderNew();
    await reviewChallan();
    await send("lost before");
    await refresh(page);
    server.lookupFails = true;
    renderNew();
    expect(await screen.findByText(UNCHECKED)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Customer: LOCAL BUYER" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Create challan/ }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Review challan before saving" })).getByRole("button", { name: /Confirm & Save/ }));
    expect(await screen.findByText("Landed on /billing/challan/31")).toBeInTheDocument();
    expect(keys()[1]).toBe(keys()[0]);
  }, 30000);
});

describe("the challan's sent copy, from its send to its answer (RW-2)", () => {
  it("is written at the send: the form, the lines, the note and the key, with when it was sent", async () => {
    renderNew();
    await reviewChallan();
    await send("never");
    expect(sentCopy()).toEqual(expect.objectContaining({
      intentKey: keys()[0], note: "REWALK hand delivery", sentAt: expect.any(String),
      form: expect.objectContaining({ businessId: "1", customerId: "5", invoiceNumber: "DC/2026-27/15" }),
      items: [expect.objectContaining({ productId: "7", qty: "10", rate: "6000" })],
    }));
  }, 30000);

  it("goes with a saved answer", async () => {
    renderNew();
    await reviewChallan();
    await send("held");
    expect(sentCopy()).toEqual(expect.objectContaining({ intentKey: keys()[0] }));
    await give();
    expect(await screen.findByText("Landed on /billing/challan/31")).toBeInTheDocument();
    expect(sentCopy()).toBeNull();
  }, 30000);

  it("goes with an already_booked answer", async () => {
    renderNew();
    await reviewChallan();
    await send("502");
    expect(sentCopy()).toEqual(expect.objectContaining({ intentKey: keys()[0] }));
    await waitFor(() => expect(within(review()).getByRole("button", { name: /Confirm & Save/ })).toBeEnabled());
    await send("now");
    expect(await screen.findByText("Landed on /billing/challan/31")).toBeInTheDocument();
    expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Challan already saved" }));
    expect(sentCopy()).toBeNull();
  }, 30000);

  it("goes with a refusal, which saved nothing", async () => {
    const detail = "A challan with this number already exists for this firm in the same financial year: challan DC/2026-27/15 of 18-11-2026 for Mehta Jewels.";
    post.mockImplementationOnce(() => new Promise((_, reject) => server.held.push(() =>
      reject({ response: { status: 409, data: { error: "duplicate_challan_number", detail } } }))));
    renderNew();
    await reviewChallan();
    await send();
    expect(sentCopy()).toEqual(expect.objectContaining({ intentKey: keys()[0] }));
    await give();
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Challan not saved (409)" })));
    expect(sentCopy()).toBeNull();
  }, 30000);

  it("stays with a lost answer (a 502 after the server saved)", async () => {
    renderNew();
    await reviewChallan();
    await send("502");
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Challan may be saved" })));
    expect(sentCopy()).toEqual(expect.objectContaining({ intentKey: keys()[0] }));
  }, 30000);

  it("isn't written by an edit", async () => {
    renderAt("/billing/challan/edit/:id", <InvoiceForm mode="edit" kind="challan" />, "/billing/challan/edit/12");
    await waitFor(() => expect(numberBox()).toHaveValue("DC/2026-27/14"));
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: /Update challan/ }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Review challan before saving" })).getByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(sentCopy()).toBeNull();
  }, 30000);

  it("leaves the bill's device copy as it is", async () => {
    const billCopy = JSON.stringify({ form: { businessId: "1", customerId: "5" }, items: [{ rate: "6000" }], intentKey: "0b6f3c1e-1111-4111-8111-111111111111" });
    localStorage.setItem(BILL_COPY, billCopy);
    renderNew();
    await reviewChallan();
    await send("502");
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Challan may be saved" })));
    expect(localStorage.getItem(BILL_COPY)).toBe(billCopy);
  }, 30000);

  it("isn't offered on a new bill, which leaves it as it is", async () => {
    const page = renderNew();
    await reviewChallan();
    await send("lost before");
    await refresh(page);
    const kept = JSON.stringify(sentCopies());
    expect(Object.keys(sentCopies())).toHaveLength(1);
    renderAt("/billing/invoice/add", <InvoiceForm mode="create" />);
    await waitFor(() => expect(screen.getByLabelText("Invoice Number")).toHaveValue("KGH/2026-27/22"));
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(screen.queryByRole("button", { name: /Restore/ })).toBeNull();
    expect(server.lookups).toEqual([]);
    expect(JSON.stringify(sentCopies())).toBe(kept);
  }, 30000);
});
