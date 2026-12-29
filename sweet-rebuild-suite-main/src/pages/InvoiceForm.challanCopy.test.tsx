/**
 * Two edges of a new challan's sent copy (the scoped review's FV-3 and FV-4, 22 Nov 2026).
 * FV-3: a challan changed after a lost answer and sent again, the page refreshed before that answer: New delivery
 * challan said "Already saved: challan …" of the challan as first sent, with no word that the change isn't on it
 * (`challanDiffers`). Since CHECK-2's fixes (10.4) such a copy isn't dropped: it is offered with both named.
 * FV-4: a resend refused before the view (a throttle's 429) dropped the copy, though the first send, whose answer was
 * lost, was on file: refreshed, nothing was offered, and the challan typed again was a second one of one dispatch.
 * The server here books a key once, as the contract has it, and answers a look-up by key exactly.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderAt } from "@/test/renderRoutes";
import InvoiceForm from "./InvoiceForm";

type Body = Record<string, unknown> & { intent_key?: string; challan_number: string; challan_date: string; note?: string; lines?: Array<{ quantity: string | number }> };
type Challan = Body & { id: number; party_name: string };
// How a create's answer comes: at once; a 502 after the server saved; never, the server saved (the page is gone first);
// the request never reaching the server; or a throttle's 429, refused before the view.
type How = "now" | "502" | "never" | "lost before" | "429";

const { get, post, toast, server } = vi.hoisted(() => {
  const server = { challans: [] as Challan[], answers: [] as How[], hanging: [] as Array<() => void> };
  const unanswered = () => new Promise((_, reject) => {
    server.hanging.push(() => reject(Object.assign(new Error("Request aborted"), { code: "ECONNABORTED" })));
  });
  return {
    server,
    toast: vi.fn(),
    get: vi.fn((url: string) => {
      const [path, query = ""] = url.split("?");
      const q = new URLSearchParams(query);
      if (path === "delivery-challans/" && q.has("intent_key")) {
        const found = server.challans.filter((c) => c.intent_key === q.get("intent_key"));
        return Promise.resolve({ data: { count: found.length, next: null, previous: null, results: found } });
      }
      if (path === "delivery-challans/next_number/") return Promise.resolve({ data: { next_number: `DC/2026-27/${15 + server.challans.length}` } });
      if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
      return Promise.resolve({ data: [] });
    }),
    post: vi.fn((_url: string, body: Body) => {
      const how = server.answers.shift() ?? "now";
      if (how === "lost before") return unanswered();
      if (how === "429") return Promise.reject({ response: { status: 429, data: { detail: "Request was throttled. Expected available in 3600 seconds." } } });
      const had = body.intent_key ? server.challans.find((c) => c.intent_key === body.intent_key) : undefined;
      let reply: unknown;
      if (had) {
        reply = { ...had, already_booked: true,
          detail: `Already saved: this is challan ${had.challan_number} of ${had.challan_date.split("-").reverse().join("-")} for LOCAL BUYER. Nothing was saved twice.` };
      } else {
        const made: Challan = { ...JSON.parse(JSON.stringify(body)), id: 31 + server.challans.length, business: Number(body.business), customer: Number(body.customer), party_name: "LOCAL BUYER" };
        server.challans.push(made);
        reply = made;
      }
      if (how === "502") return Promise.reject({ response: { status: 502, data: "<html><title>502 Bad Gateway</title></html>" } });
      if (how === "never") return unanswered();
      return Promise.resolve({ data: reply });
    }),
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create: vi.fn(), update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post, patch: vi.fn(), put: vi.fn(), delete: vi.fn() } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

afterEach(() => {
  localStorage.clear();
  Object.assign(server, { challans: [], answers: [], hanging: [] });
  get.mockClear(); post.mockClear(); toast.mockClear();
});

const NEW = "/billing/challan/new";
const renderNew = () => renderAt(NEW, <InvoiceForm mode="create" kind="challan" />);
const numberBox = () => screen.getByLabelText("Challan no.") as HTMLInputElement;
const review = () => screen.getByRole("dialog", { name: "Review challan before saving" });
/** The one challan's sent copy on the device (each form's slot, `gst_challan_sent:<copyId>`), or null. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sentCopy = (): any => {
  const all: unknown[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const name = localStorage.key(i)!;
    if (name.startsWith("gst_challan_sent:")) all.push(JSON.parse(localStorage.getItem(name)!));
  }
  expect(all.length).toBeLessThanOrEqual(1);
  return all[0] ?? null;
};
/** The page's requests still on their way, ended with it: a refresh ends them all. */
const refresh = async (page: { unmount: () => void }) => { page.unmount(); await act(async () => { server.hanging.splice(0).forEach((end) => end()); }); };
const onFileWords = () => `Already saved: challan DC/2026-27/15 of ${server.challans[0].challan_date.split("-").reverse().join("-")} for LOCAL BUYER.`;

/** A challan of 10 g at ₹6,000 to LOCAL BUYER, typed. */
async function typeChallan(number = "DC/2026-27/15") {
  await waitFor(() => expect(numberBox()).toHaveValue(number));
  fireEvent.click(screen.getByRole("button", { name: "Customer: Search Customer" }));
  fireEvent.click(screen.getByText("LOCAL BUYER"));
  fireEvent.click(screen.getByRole("button", { name: "Product, line 1: Search Product" }));
  fireEvent.click(screen.getByText("Gold Ornaments 22K"));
  fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
}
/** Create challan and Confirm & Save, its answer as `how` says. */
async function createChallan(how: How = "now") {
  server.answers.push(how);
  const calls = post.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: /Create challan/ }));
  fireEvent.click(within(await screen.findByRole("dialog", { name: "Review challan before saving" })).getByRole("button", { name: /Confirm & Save/ }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(calls + 1));
}
/** A challan sent, its answer lost (a 502: the server saved it), and the review closed. */
async function lostAnswer() {
  const page = renderNew();
  await typeChallan();
  await createChallan("502");
  await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Challan may be saved" })));
  fireEvent.click(within(review()).getAllByRole("button", { name: "Go back" })[0]);
  return page;
}

describe("FV-3: after a refresh, a copy that holds a change that isn't on the challan isn't said to be saved", () => {
  it("(a) changed after a lost answer, sent again and refreshed: offered with both named, and kept (10.4)", async () => {
    const page = await lostAnswer();
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "12" } });
    await createChallan("never");
    expect(sentCopy().items[0].qty).toBe("12");
    await refresh(page);
    renderNew();
    const day = server.challans[0].challan_date.split("-").reverse().join("-");
    expect(await screen.findByText(new RegExp(`isn't saved: challan DC/2026-27/15 of ${day} for LOCAL BUYER is on file under its save key, and doesn't hold it\\. What differs: the line's quantity \\(10 on file, 12 here\\)\\.$`))).toBeInTheDocument();
    expect(screen.queryByText(onFileWords())).toBeNull();
    expect(server.challans).toHaveLength(1);
    expect(Number(server.challans[0].lines?.[0].quantity)).toBe(10);
    expect(sentCopy().items[0].qty).toBe("12");
  }, 30000);

  it("(control) the copy as the challan on file: the plain words", async () => {
    const page = renderNew();
    await typeChallan();
    await createChallan("never");
    await refresh(page);
    renderNew();
    expect(await screen.findByText(onFileWords())).toBeInTheDocument();
    expect(screen.queryByText(/isn't on it/)).toBeNull();
  }, 30000);
});

describe("FV-4: a refusal keeps the challan's sent copy while a send of its key went unanswered", () => {
  it("(b) a 429 on the resend after a lost answer keeps the copy; refreshed, the challan on file is said, and none is typed twice", async () => {
    const page = await lostAnswer();
    await createChallan("429");
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Challan not saved (429)" })));
    expect(sentCopy()).toEqual(expect.objectContaining({ intentKey: post.mock.calls[0][1].intent_key }));
    await refresh(page);
    renderNew();
    expect(await screen.findByText(onFileWords())).toBeInTheDocument();
    await waitFor(() => expect(numberBox()).toHaveValue("DC/2026-27/16"));
    expect(server.challans).toHaveLength(1);
  }, 30000);

  it("restored after a refresh mid-send, then a 429: the copy stays", async () => {
    const page = renderNew();
    await typeChallan();
    await createChallan("lost before");
    await refresh(page);
    renderNew();
    fireEvent.click(await screen.findByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Customer: LOCAL BUYER" })).toBeInTheDocument());
    const key = sentCopy().intentKey;
    await createChallan("429");
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Challan not saved (429)" })));
    expect(post.mock.calls[1][1].intent_key).toBe(key);
    expect(sentCopy()).toEqual(expect.objectContaining({ intentKey: key }));
  }, 30000);

  it("(control) a 429 on a first send, nothing unanswered before it: the copy goes, as it saved nothing", async () => {
    renderNew();
    await typeChallan();
    await createChallan("429");
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Challan not saved (429)" })));
    expect(sentCopy()).toBeNull();
  }, 30000);
});
