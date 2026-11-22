/**
 * CHECK-2's fixes, the features' step 1 on the challan's side (notes/walkthrough/check2fix/DESIGN.md §10.4, §10.8's
 * DR2-6, DR2-4 and DR2-2).
 * DR2-6: one sent copy for the whole device; another challan's send overwrote it, and a challan whose answer was lost
 * was never named. Each new challan form now has a slot of its own, `gst_challan_sent:<copyId>`, tagged with its owner,
 * kept at sign-out; New delivery challan reads every one of the person's, names a live form's, and looks each free one up.
 * 10.4: a challan on file under the key that isn't what was sent no longer drops the typing as "Already saved … the
 * change isn't on it": the form stays, Create challan is off for the key, both are named, and the way to another challan
 * is Save as a new challan (`derivedKey(key, "n")`), a button only when the party or the date isn't challan C's.
 * The server here books a key once, as the contract has it, and answers a look-up by key exactly.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderAt } from "@/test/renderRoutes";
import { clearUserStorage, LAST_USER_KEY } from "@/utils/userStorage";
import { heldCopies } from "@/utils/billCopies";
import InvoiceForm from "./InvoiceForm";

type Body = Record<string, unknown> & { intent_key?: string; challan_number: string; challan_date: string; note?: string; lines?: Array<Record<string, unknown>> };
type Challan = Body & { id: number; party_name: string };
// How a create's answer comes: at once; a 502 after the server saved; never, the server saved (the page is gone first);
// held until the test gives it, the server's work done; or the request never reaching the server at all.
type How = "now" | "502" | "never" | "held" | "lost before";

const { get, post, toast, server } = vi.hoisted(() => {
  const server = { challans: [] as Challan[], answers: [] as How[], lookups: [] as string[], hanging: [] as Array<() => void>, held: [] as Array<() => void> };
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
        const key = q.get("intent_key")!;
        server.lookups.push(key);
        const found = server.challans.filter((c) => c.intent_key === key);
        return Promise.resolve({ data: { count: found.length, next: null, previous: null, results: found } });
      }
      if (path === "delivery-challans/next_number/") return Promise.resolve({ data: { next_number: `DC/2026-27/${15 + server.challans.length}` } });
      if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
      return Promise.resolve({ data: [] });
    }),
    // delivery-challans/: a key on file is answered with its challan, whatever else is sent (contract §1.3); a new one is
    // kept as the server keeps it, its ids numbers and each piece in its place with its figures as stored decimals.
    post: vi.fn((_url: string, body: Body) => {
      const how = server.answers.shift() ?? "now";
      if (how === "lost before") return unanswered();
      const had = body.intent_key ? server.challans.find((c) => c.intent_key === body.intent_key) : undefined;
      let reply: unknown;
      if (had) {
        reply = { ...had, already_booked: true,
          detail: `Already saved: this is challan ${had.challan_number} of ${had.challan_date.split("-").reverse().join("-")} for LOCAL BUYER. Nothing was saved twice.` };
      } else {
        const lines = (body.lines ?? []).map((l, i) => ({ ...l, id: 301 + i, position: i, state: "with_buyer",
          quantity: Number(l.quantity).toFixed(3), rate: Number(l.rate).toFixed(3), gst_tax_rate: Number(l.gst_tax_rate).toFixed(4) }));
        const made: Challan = { ...JSON.parse(JSON.stringify(body)), id: 31 + server.challans.length, business: Number(body.business),
          customer: Number(body.customer), party_name: "LOCAL BUYER", lines };
        server.challans.push(made);
        reply = made;
      }
      if (how === "502") return Promise.reject({ response: { status: 502, data: "<html><title>502 Bad Gateway</title></html>" } });
      if (how === "never") return unanswered();
      if (how === "held") return new Promise((resolve) => server.held.push(() => resolve({ data: reply })));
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
  Object.assign(server, { challans: [], answers: [], lookups: [], hanging: [], held: [] });
  get.mockClear(); post.mockClear(); toast.mockClear();
});

const NEW = "/billing/challan/new";
const SLOT = "gst_challan_sent:";
const renderNew = () => renderAt(NEW, <InvoiceForm mode="create" kind="challan" />);
const keys = () => post.mock.calls.map((c) => (c[1] as Body).intent_key);
/** Every challan's sent copy on the device, by its slot. */
const sentCopies = () => {
  const found: Record<string, Record<string, unknown>> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const name = localStorage.key(i)!;
    if (name.startsWith(SLOT)) found[name.slice(SLOT.length)] = JSON.parse(localStorage.getItem(name)!);
  }
  return found;
};
const onlyCopy = () => {
  const all = Object.values(sentCopies());
  expect(all).toHaveLength(1);
  return all[0];
};
/** The page's requests still on their way, ended with it: a refresh ends them all. */
const refresh = async (page: { unmount: () => void }) => { page.unmount(); await act(async () => { server.hanging.splice(0).forEach((end) => end()); }); };
const give = () => act(async () => { server.held.splice(0).forEach((answer) => answer()); });
const day = (iso = server.challans[0].challan_date) => iso.split("-").reverse().join("-");
const a = (container: HTMLElement) => within(container);

// A form's own boxes: two forms on one page share their boxes' ids, so a label finds the first one's.
const numberIn = (container: HTMLElement = document.body) => container.querySelector<HTMLInputElement>("#invoice-number")!;
const noteIn = (container: HTMLElement = document.body) => container.querySelector<HTMLInputElement>("#challan-note")!;
/** A challan of 10 g at ₹6,000 to LOCAL BUYER with `note`, typed on the form in `container`. */
async function typeChallan(container: HTMLElement = document.body, note = "REWALK hand delivery", number?: string) {
  const scope = within(container);
  await waitFor(() => expect(numberIn(container)?.value).toMatch(/^DC\/2026-27\/\d+$/));
  if (number) fireEvent.change(numberIn(container), { target: { value: number } });
  fireEvent.click(scope.getByRole("button", { name: "Customer: Search Customer" }));
  fireEvent.click(scope.getByText("LOCAL BUYER"));
  fireEvent.click(scope.getByRole("button", { name: "Product, line 1: Search Product" }));
  fireEvent.click(scope.getByText("Gold Ornaments 22K"));
  fireEvent.change(scope.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
  fireEvent.change(scope.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
  fireEvent.change(noteIn(container), { target: { value: note } });
}
const review = () => screen.getByRole("dialog", { name: "Review challan before saving" });
/** Create challan and Confirm & Save on the form in `scope`, its answer as `how` says. */
async function send(how: How = "now", container: HTMLElement = document.body) {
  server.answers.push(how);
  const calls = post.mock.calls.length;
  fireEvent.click(within(container).getByRole("button", { name: /Create challan/ }));
  // The newest review: another form's may still be open, its send on its way.
  const sheet = (await screen.findAllByRole("dialog", { name: "Review challan before saving" })).at(-1)!;
  fireEvent.click(within(sheet).getByRole("button", { name: /Confirm & Save/ }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(calls + 1));
}
/** A challan sent, its answer lost (a 502: the server saved it), and the review closed again. */
async function lostAnswer() {
  const page = renderNew();
  await typeChallan();
  await send("502");
  await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Challan may be saved" })));
  fireEvent.click(within(review()).getAllByRole("button", { name: "Go back" })[0]);
  return page;
}
const pause = (ms = 5) => act(() => new Promise((r) => setTimeout(r, ms)));
const NOT_ON_FILE = /^A challan for LOCAL BUYER, \d\d-\d\d-\d{4}, sent from here at \d{1,2}:\d\d [ap]m, \d{1,2} [A-Z][a-z]{2}, got no answer, and it isn't on file yet\. Restore puts it back to send again: it won't be saved twice\./;
const notSaved = (holds: string) => `Not saved: challan DC/2026-27/15 of ${day()} for LOCAL BUYER is on file under this challan's save key. This form holds ${holds}.`;
const SAME_FIRST = "If it is the same challan, open challan DC/2026-27/15 and make the change there. If it is another challan, save it as a new challan.";
const ANOTHER_FIRST = "If it is another challan, save it as a new challan. If it is the same challan, open challan DC/2026-27/15 and make the change there.";
const THE_LINK = "Not challan DC/2026-27/15's goods? Save this as a new challan";

describe("DR2-6: one sent copy per challan form", () => {
  it("two forms: the first's answer lost, the second saved; the first's challan is offered after, named, and comes back", async () => {
    const first = renderNew();
    await typeChallan(first.container, "FIRST by hand");
    await send("lost before", first.container);
    // The second form, the first still open: another challan, saved.
    const second = renderNew();
    await typeChallan(second.container, "SECOND by courier", "DC/2026-27/16");
    await send("now", second.container);
    expect(await a(second.container).findByText("Landed on /billing/challan/31")).toBeInTheDocument();
    expect(Object.values(sentCopies()).map((c) => c.note)).toEqual(["FIRST by hand"]);
    second.unmount();
    await refresh(first);
    renderNew();
    expect(await screen.findByText(NOT_ON_FILE)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(noteIn()).toHaveValue("FIRST by hand"));
    expect(numberIn()).toHaveValue("DC/2026-27/15");
  }, 30000);

  it("a slot a live form holds is named, not offered or looked up", async () => {
    const first = renderNew();
    await typeChallan(first.container);
    // Saved, its answer lost (a 502): the form that sent it is still open.
    await send("502", first.container);
    const second = renderNew();
    expect(await a(second.container).findByText("A challan for LOCAL BUYER is being sent in another tab.")).toBeInTheDocument();
    expect(a(second.container).queryByRole("button", { name: /Restore/ })).toBeNull();
    expect(server.lookups).toEqual([]);
  }, 30000);

  it("each free slot in turn, newest first: one on file that holds it is said and goes, the next offered, with how many more", async () => {
    // Three challans sent from three forms, oldest first; the newest got to the server, the two others didn't.
    for (const [note, how] of [["ONE", "lost before"], ["TWO", "lost before"], ["THREE", "never"]] as const) {
      const page = renderNew();
      await typeChallan(page.container, note);
      await send(how, page.container);
      await refresh(page);
      await pause();
    }
    renderNew();
    expect(await screen.findByText(`Already saved: challan DC/2026-27/15 of ${day()} for LOCAL BUYER.`)).toBeInTheDocument();
    const offer = await screen.findByText(NOT_ON_FILE);
    expect(offer).toHaveTextContent(/ 1 more on this device, offered after this one\.$/);
    expect(Object.values(sentCopies()).map((c) => c.note).sort()).toEqual(["ONE", "TWO"]);
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(noteIn()).toHaveValue("TWO"));
  }, 30000);

  it("sign-out keeps the slots: the same person signed in again is offered it; another person is not", async () => {
    localStorage.setItem(LAST_USER_KEY, "7");
    const page = renderNew();
    await typeChallan();
    await send("lost before");
    await refresh(page);
    // Logout, as AuthContext does it; then another person signs in, as AuthContext does it.
    clearUserStorage();
    localStorage.removeItem(LAST_USER_KEY);
    clearUserStorage();
    localStorage.setItem(LAST_USER_KEY, "8");
    const other = renderNew();
    await waitFor(() => expect(numberIn(other.container)).toHaveValue("DC/2026-27/15"));
    await pause(50);
    expect(a(other.container).queryByText(/^A challan for/)).toBeNull();
    expect(server.lookups).toEqual([]);
    other.unmount();
    // The first person back.
    clearUserStorage();
    localStorage.setItem(LAST_USER_KEY, "7");
    renderNew();
    expect(await screen.findByText(NOT_ON_FILE)).toBeInTheDocument();
  }, 30000);
});

describe("10.4: the challan on file under the key isn't what was sent", () => {
  it("heard: the form stays as typed, both named, Open challan C the only button with the link; Create challan off; the copy kept with onFile", async () => {
    await lostAnswer();
    // A piece weighed again, and sent again.
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "12" } });
    await send("now");
    const words = await within(review()).findByText(notSaved(`LOCAL BUYER, ${day()}, 1 line`), { exact: false });
    expect(words).toHaveTextContent(SAME_FIRST);
    const notice = words.closest("[role=alert]") as HTMLElement;
    const openIt = within(notice).getByRole("link", { name: "Open challan DC/2026-27/15" });
    expect(openIt).toHaveAttribute("href", "/billing/challan/31");
    expect(openIt).toHaveAttribute("target", "_blank");
    expect(within(notice).getByRole("button", { name: THE_LINK })).toBeInTheDocument();
    expect(within(notice).queryByRole("button", { name: "Save as a new challan" })).toBeNull();
    expect(within(review()).getByRole("button", { name: /Confirm & Save/ })).toBeDisabled();
    expect(screen.queryByText(/^Landed on/)).toBeNull();
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Challan already saved" }));
    expect(onlyCopy()).toEqual(expect.objectContaining({
      intentKey: keys()[0], onFile: expect.objectContaining({ id: 31, number: "DC/2026-27/15" }),
      items: [expect.objectContaining({ qty: "12" })],
    }));
    fireEvent.click(within(review()).getAllByRole("button", { name: "Go back" })[0]);
    expect(screen.getByRole("textbox", { name: "Quantity, line 1" })).toHaveValue("12");
    expect(screen.getByRole("button", { name: /Create challan/ })).toBeDisabled();
    expect(server.challans).toHaveLength(1);
  }, 30000);

  it("the link gives the key and -n and closes the review; challan C's number is asked for afresh; Create challan books another", async () => {
    await lostAnswer();
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "12" } });
    await send("now");
    fireEvent.click(await within(review()).findByRole("button", { name: THE_LINK }));
    expect(screen.queryByRole("dialog", { name: "Review challan before saving" })).toBeNull();
    expect(screen.queryByText(/^Not saved: challan/)).toBeNull();
    await waitFor(() => expect(numberIn()).toHaveValue("DC/2026-27/16"));
    expect(screen.getByRole("textbox", { name: "Quantity, line 1" })).toHaveValue("12");
    await send("now");
    expect(await screen.findByText("Landed on /billing/challan/32")).toBeInTheDocument();
    expect(keys()[2]).toBe(`${keys()[0]}-n`);
    expect(post.mock.calls[2][1]).toEqual(expect.objectContaining({ challan_number: "DC/2026-27/16" }));
    expect(server.challans).toHaveLength(2);
    expect(sentCopies()).toEqual({});
  }, 30000);

  it("another date than challan C's: Save as a new challan is a button beside Open, and 'another challan' is said first", async () => {
    await lostAnswer();
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-11-20" } });
    await send("now");
    const words = await within(review()).findByText(/^Not saved: challan DC\/2026-27\/15 of /);
    expect(words).toHaveTextContent(`This form holds LOCAL BUYER, 20-11-2026, 1 line. ${ANOTHER_FIRST}`);
    const notice = words.closest("[role=alert]") as HTMLElement;
    expect(within(notice).getByRole("link", { name: "Open challan DC/2026-27/15" })).toBeInTheDocument();
    expect(within(notice).queryByRole("button", { name: THE_LINK })).toBeNull();
    fireEvent.click(within(notice).getByRole("button", { name: "Save as a new challan" }));
    expect(screen.queryByRole("dialog", { name: "Review challan before saving" })).toBeNull();
    expect(screen.getByRole("button", { name: /Create challan/ })).toBeEnabled();
  }, 30000);

  it("heard after the form was left: its copy is kept with onFile, and a toast says so", async () => {
    const page = await lostAnswer();
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "12" } });
    await send("held");
    page.unmount();
    await give();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Challan not saved",
      description: expect.stringMatching(/^Not saved: challan DC\/2026-27\/15 of .+ is on file under the save key of a challan sent from here, and isn't it: LOCAL BUYER, .+, 1 line\. New delivery challan offers that typing back\.$/) })));
    await waitFor(() => expect(onlyCopy()).toEqual(expect.objectContaining({ onFile: expect.objectContaining({ id: 31 }) })));
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Challan already saved" }));
  }, 30000);

  it("New delivery challan offers a copy that differs with both named; Restore brings the notice up and Create challan stays off", async () => {
    const page = await lostAnswer();
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "12" } });
    // Sent again, and refreshed before that answer.
    await send("never");
    await refresh(page);
    renderNew();
    const words = await screen.findByText(new RegExp(`^A challan for LOCAL BUYER, ${day()}, sent from here at .+, isn't saved: challan DC/2026-27/15 of ${day()} for LOCAL BUYER is on file under its save key, and doesn't hold it\\.$`));
    const offer = words.closest("[role=alert]") as HTMLElement;
    expect(within(offer).getByRole("link", { name: "Open challan DC/2026-27/15" })).toHaveAttribute("target", "_blank");
    expect(within(offer).getByRole("button", { name: "Discard" })).toBeInTheDocument();
    expect(screen.queryByText(/^Already saved/)).toBeNull();
    expect(onlyCopy()).toEqual(expect.objectContaining({ items: [expect.objectContaining({ qty: "12" })] }));
    fireEvent.click(within(offer).getByRole("button", { name: /Restore/ }));
    expect(await screen.findByText(notSaved(`LOCAL BUYER, ${day()}, 1 line`), { exact: false })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Quantity, line 1" })).toHaveValue("12");
    expect(screen.getByRole("button", { name: /Create challan/ })).toBeDisabled();
    expect(onlyCopy()).toEqual(expect.objectContaining({ onFile: expect.objectContaining({ id: 31 }) }));
    expect(server.challans).toHaveLength(1);
  }, 30000);
});

// DR2-11 (the features' 10.8): the challan's create goes through the bill form's in-flight hold. Back while it was sent
// let its slot go at once, so another tab's New delivery challan could restore it while the create was still on its way.
describe("DR2-11: a new challan's create holds its copy until it ends", () => {
  it("the form gone while its create is on its way: its slot stays held until the answer, which then drops it", async () => {
    const first = renderNew();
    await typeChallan(first.container);
    await send("held", first.container);
    const [slot] = Object.keys(sentCopies());
    first.unmount();
    // Still held: another tab's New delivery challan names it, not offers it (P4).
    expect(await heldCopies()).toContain(slot);
    await give();
    await waitFor(() => expect(sentCopies()).toEqual({}));
    await waitFor(async () => expect(await heldCopies()).not.toContain(slot));
    expect(server.challans).toHaveLength(1);
  }, 30000);
});
