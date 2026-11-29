/**
 * A new delivery challan, once per intent (walkthrough W-8's challan part; notes/pr2/walk-fixes/CONTRACT.md §4). After a
 * lost answer, Create challan again said "Challan not saved (409) …" over a challan that was on file, and the natural
 * fix, another number, made a copy. The form now makes one key per opening and sends it with every create of the
 * challan; the server answers a second send with the challan on file (`already_booked`), which opens. An edit sends no
 * key. The server here books a key once, as the contract has it.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderAt } from "@/test/renderRoutes";
import InvoiceForm from "./InvoiceForm";

type How = "now" | "502" | "never";
type Body = Record<string, unknown> & { intent_key?: string; challan_number: string; challan_date: string };

const { get, post, patch, create, toast, server } = vi.hoisted(() => {
  const server = { challans: [] as Array<Body & { id: number }>, answers: [] as How[] };
  return {
    server,
    toast: vi.fn(),
    create: vi.fn(),
    get: vi.fn((url: string) => {
      const path = url.split("?")[0];
      if (path === "delivery-challans/next_number/") return Promise.resolve({ data: { next_number: "DC/2026-27/15" } });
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
      if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
      return Promise.resolve({ data: [] });
    }),
    // delivery-challans/: a key on file is answered with its challan, whatever else is sent (contract §1.3).
    post: vi.fn((_url: string, body: Body, _config?: { timeout?: number }) => {
      const had = body.intent_key ? server.challans.find((c) => c.intent_key === body.intent_key) : undefined;
      let reply: unknown;
      if (had) {
        reply = { ...had, already_booked: true,
          detail: `Already saved: this is challan ${had.challan_number} of ${had.challan_date.split("-").reverse().join("-")} for LOCAL BUYER. Nothing was saved twice.` };
      } else {
        // As the server keeps it: its ids as numbers, and each piece in its place with its figures as stored decimals.
        const lines = (body.lines as Array<Record<string, unknown>>).map((l, i) => ({ ...l, id: 301 + i, position: i, state: "with_buyer",
          quantity: Number(l.quantity).toFixed(3), rate: Number(l.rate).toFixed(3), gst_tax_rate: Number(l.gst_tax_rate).toFixed(4) }));
        const made = { ...body, id: 31 + server.challans.length, business: Number(body.business), customer: Number(body.customer), party_name: "LOCAL BUYER", lines };
        server.challans.push(made);
        reply = made;
      }
      // The server saved it; only the answer may be lost.
      const how = server.answers.shift();
      if (how === "502") return Promise.reject({ response: { status: 502, data: "<html><title>502 Bad Gateway</title></html>" } });
      if (how === "never") return Promise.reject(Object.assign(new Error("timeout of 45000ms exceeded"), { code: "ECONNABORTED" }));
      return Promise.resolve({ data: reply });
    }),
    // An edit: saved, its answer lost as the next of `answers` says (review RW-5).
    patch: vi.fn((_url: string, body: Body, _config?: { timeout?: number }) => {
      const how = server.answers.shift();
      if (how === "502") return Promise.reject({ response: { status: 502, data: "<html><title>502 Bad Gateway</title></html>" } });
      if (how === "never") return Promise.reject(Object.assign(new Error("timeout of 45000ms exceeded"), { code: "ECONNABORTED" }));
      return Promise.resolve({ data: { ...body, id: 12 } });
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

afterEach(() => {
  localStorage.clear();
  Object.assign(server, { challans: [], answers: [] });
  get.mockClear(); post.mockClear(); patch.mockClear(); create.mockReset(); toast.mockClear();
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UNHEARD = "The answer didn't come back, so the challan may be saved. Create challan again: it won't be saved twice.";
const renderNew = () => renderAt("/billing/challan/new", <InvoiceForm mode="create" kind="challan" />);
const numberBox = () => screen.getByLabelText("Challan no.") as HTMLInputElement;
const review = () => screen.getByRole("dialog", { name: "Review challan before saving" });
const keys = () => post.mock.calls.map((c) => (c[1] as Body).intent_key);

/** A challan of 10 g at ₹6,000 to LOCAL BUYER, its review open. */
async function reviewChallan() {
  await waitFor(() => expect(numberBox()).toHaveValue("DC/2026-27/15"));
  fireEvent.click(screen.getByRole("button", { name: "Customer: Search Customer" }));
  fireEvent.click(screen.getByText("LOCAL BUYER"));
  fireEvent.click(screen.getByRole("button", { name: "Product, line 1: Search Product" }));
  fireEvent.click(screen.getByText("Gold Ornaments 22K"));
  fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
  fireEvent.click(screen.getByRole("button", { name: /Create challan/ }));
  return screen.findByRole("dialog", { name: "Review challan before saving" });
}
/** Confirm & Save on the review, and its send ended: `times` sends in all. */
async function confirm(times: number) {
  fireEvent.click(within(review()).getByRole("button", { name: /Confirm & Save/ }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(times));
  await waitFor(() => expect(within(review()).getByRole("button", { name: /Confirm & Save/ })).toBeEnabled());
}

describe("a new challan's create, once per intent (W-8)", () => {
  it("sends one key, the same after a 502 and after no answer, in words that say it may be saved; then the challan on file opens", async () => {
    renderNew();
    await reviewChallan();
    server.answers = ["502", "never"];
    await confirm(1);
    expect(toast).toHaveBeenLastCalledWith({ title: "Challan may be saved", description: UNHEARD, duration: 12000 });
    await confirm(2);
    expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ description: UNHEARD }));
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringMatching(/^Challan not saved/) }));
    fireEvent.click(within(review()).getByRole("button", { name: /Confirm & Save/ }));
    expect(await screen.findByText("Landed on /billing/challan/31")).toBeInTheDocument();
    expect(toast).toHaveBeenLastCalledWith({
      title: "Challan already saved",
      description: "Already saved: this is challan DC/2026-27/15 of " + server.challans[0].challan_date.split("-").reverse().join("-")
        + " for LOCAL BUYER. Nothing was saved twice.",
    });
    expect(keys()).toHaveLength(3);
    expect(keys()[0]).toMatch(UUID);
    expect(new Set(keys()).size).toBe(1);
    // The bills' time limit, on every send (W-7).
    expect(post.mock.calls.map((c) => c[2])).toEqual([{ timeout: 45000 }, { timeout: 45000 }, { timeout: 45000 }]);
    expect(server.challans).toHaveLength(1);
  }, 30000);

  it("keeps its key after a refusal; a number on file is named in the server's words, as they are", async () => {
    const detail = "A challan with this number already exists for this firm in the same financial year: challan DC/2026-27/15 of 18-11-2026 for Mehta Jewels.";
    post.mockRejectedValueOnce({ response: { status: 409, data: { error: "duplicate_challan_number", detail } } });
    renderNew();
    await reviewChallan();
    await confirm(1);
    expect(toast).toHaveBeenLastCalledWith({ title: "Challan not saved (409)", description: detail, variant: "destructive", duration: 12000 });
    fireEvent.click(within(review()).getAllByRole("button", { name: "Go back" })[0]);
    fireEvent.change(numberBox(), { target: { value: "DC/2026-27/16" } });
    fireEvent.click(screen.getByRole("button", { name: /Create challan/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    expect(await screen.findByText("Landed on /billing/challan/31")).toBeInTheDocument();
    expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Challan saved" }));
    expect(keys()[0]).toMatch(UUID);
    expect(keys()[1]).toBe(keys()[0]);
  }, 30000);

  it("is a new intent on each opening of the form", async () => {
    const first = renderNew();
    await reviewChallan();
    fireEvent.click(within(review()).getByRole("button", { name: /Confirm & Save/ }));
    expect(await screen.findByText("Landed on /billing/challan/31")).toBeInTheDocument();
    first.unmount();
    renderNew();
    await reviewChallan();
    fireEvent.click(within(review()).getByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(keys()[1]).toMatch(UUID);
    expect(keys()[1]).not.toBe(keys()[0]);
  }, 30000);

  it("isn't sent with an edit", async () => {
    renderAt("/billing/challan/edit/:id", <InvoiceForm mode="edit" kind="challan" />, "/billing/challan/edit/12");
    await waitFor(() => expect(numberBox()).toHaveValue("DC/2026-27/14"));
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: /Update challan/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    expect(await screen.findByText("Landed on /billing/challan/12")).toBeInTheDocument();
    expect(patch.mock.calls[0][1]).not.toHaveProperty("intent_key");
    expect(post).not.toHaveBeenCalled();
  }, 30000);
});

// W-20: a double-click on Create challan opened the review, and its second click, on the backdrop, closed it.
describe("a double-click on Create challan", () => {
  it("opens the review, and it stays open; a click of its own on the backdrop still closes it", async () => {
    renderNew();
    await reviewChallan();
    fireEvent.click(review(), { detail: 2 });
    expect(review()).toBeInTheDocument();
    fireEvent.click(review(), { detail: 1 });
    expect(screen.queryByRole("dialog", { name: "Review challan before saving" })).toBeNull();
  }, 30000);
});

// The scoped review's RW-4: a challan changed after a lost answer, then sent again, opened as first sent, in silence.
// Since CHECK-2's fixes (10.4) the change isn't dropped: the form stays as typed, both are named, Create challan is off.
const NOT_SAVED = /^Not saved: challan DC\/2026-27\/15 of \d\d-\d\d-\d{4} for LOCAL BUYER is on file under this challan's save key\. This form holds /;
describe("a challan sent again after a lost answer (review RW-4)", () => {
  it("names the challan on file, which isn't what the form holds; the form stays as typed, and nothing is saved twice", async () => {
    renderNew();
    await reviewChallan();
    server.answers = ["502"];
    await confirm(1);
    // A piece weighed again before Create challan again.
    fireEvent.click(within(review()).getAllByRole("button", { name: "Go back" })[0]);
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: /Create challan/ }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Review challan before saving" })).getByRole("button", { name: /Confirm & Save/ }));
    expect(await within(review()).findByText(NOT_SAVED)).toBeInTheDocument();
    expect(screen.queryByText(/^Landed on/)).toBeNull();
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Challan already saved" }));
    expect(screen.getByRole("textbox", { name: "Quantity, line 1" })).toHaveValue("12");
    expect(server.challans).toHaveLength(1);
    expect(server.challans[0].lines).toEqual([expect.objectContaining({ quantity: "10.000" })]);
  }, 30000);

  it.each([
    ["its number", () => fireEvent.change(numberBox(), { target: { value: "DC/2026-27/16" } })],
    ["its note", () => fireEvent.change(screen.getByLabelText(/Note/), { target: { value: "By hand" } })],
    ["a piece's rate", () => fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6100" } })],
  ])("names it for a change of %s too", async (_what, change) => {
    renderNew();
    await reviewChallan();
    server.answers = ["never"];
    await confirm(1);
    fireEvent.click(within(review()).getAllByRole("button", { name: "Go back" })[0]);
    change();
    fireEvent.click(screen.getByRole("button", { name: /Create challan/ }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Review challan before saving" })).getByRole("button", { name: /Confirm & Save/ }));
    expect(await within(review()).findByText(NOT_SAVED)).toBeInTheDocument();
    expect(screen.queryByText(/^Landed on/)).toBeNull();
    expect(server.challans).toHaveLength(1);
  }, 30000);
});

// The scoped review's RW-5: a challan's edit had no time limit, and a lost answer said "Challan not saved".
describe("a challan's edit, its answer lost (review RW-5)", () => {
  const EDIT_UNHEARD = "The answer didn't come back, so the change may already be saved. Update challan again: it is the same change.";
  async function reviewEdit() {
    renderAt("/billing/challan/edit/:id", <InvoiceForm mode="edit" kind="challan" />, "/billing/challan/edit/12");
    await waitFor(() => expect(numberBox()).toHaveValue("DC/2026-27/14"));
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: /Update challan/ }));
    return screen.findByRole("dialog", { name: "Review challan before saving" });
  }
  const update = async (times: number) => {
    fireEvent.click(within(review()).getByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(times));
    await waitFor(() => expect(within(review()).getByRole("button", { name: /Confirm & Save/ })).toBeEnabled());
  };

  it("waits as a create does; a 502 or no answer says the change may be saved, and Update challan again sends the same change", async () => {
    await reviewEdit();
    server.answers = ["502", "never"];
    await update(1);
    expect(toast).toHaveBeenLastCalledWith({ title: "Challan may be updated", description: EDIT_UNHEARD, duration: 12000 });
    await update(2);
    expect(toast).toHaveBeenLastCalledWith({ title: "Challan may be updated", description: EDIT_UNHEARD, duration: 12000 });
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringMatching(/^Challan not saved/) }));
    fireEvent.click(within(review()).getByRole("button", { name: /Confirm & Save/ }));
    expect(await screen.findByText("Landed on /billing/challan/12")).toBeInTheDocument();
    expect(patch.mock.calls.map((c) => c[0])).toEqual(["delivery-challans/12/", "delivery-challans/12/", "delivery-challans/12/"]);
    expect(patch.mock.calls[1][1]).toEqual(patch.mock.calls[0][1]);
    expect(patch.mock.calls[2][1]).toEqual(patch.mock.calls[0][1]);
    expect(patch.mock.calls.map((c) => c[2])).toEqual([{ timeout: 45000 }, { timeout: 45000 }, { timeout: 45000 }]);
  }, 30000);

  it("keeps today's words for a refusal", async () => {
    await reviewEdit();
    const detail = "A piece on this challan is billed or came back, so it can't be changed. Make a new challan for anything else.";
    patch.mockRejectedValueOnce({ response: { status: 409, data: { error: "challan_settled", detail } } });
    await update(1);
    expect(toast).toHaveBeenLastCalledWith({ title: "Challan not saved (409)", description: detail, variant: "destructive", duration: 12000 });
  }, 30000);
});
