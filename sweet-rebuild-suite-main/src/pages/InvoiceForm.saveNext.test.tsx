/**
 * "Save & next bill" (B-21), for paper bills typed in one after another: the next bill is fresh, and a run of bills
 * saves each with its own buyer, line and number (from the round-2 and round-3 reviews of P3-G3).
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderAt, renderRoutes } from "@/test/renderRoutes";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";
import { deviceCopies, deviceCopy } from "@/test/deviceCopies";

const { get, create, server } = vi.hoisted(() => {
  // hold: the next number's answers wait in `pending` until released, as on a slow line.
  const server = { next: 22, hold: false, pending: [] as Array<() => void> };
  const answer = (url: string) => {
    const [path] = url.split("?");
    if (path === "invoices/next_invoice_number/") {
      const reply = { data: { next_invoice_number: `KGH/2026-27/${server.next}` } };
      if (!server.hold) return Promise.resolve(reply);
      return new Promise((resolve) => server.pending.push(() => resolve(reply)));
    }
    if (path === "invoices/check_duplicate/") return Promise.resolve({ data: { exists: false, message: "" } });
    if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
    return Promise.resolve({ data: [] });
  };
  return { server, get: vi.fn(answer), create: vi.fn(async (_invoice: Record<string, unknown>) => { server.next += 1; return { id: 10 }; }) };
});
vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [
    { id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" },
    { id: "6", name: "SURAT DEALER", gst_number: "24AABCS1429B1Z5", state_name: "GUJARAT" },
  ] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn() } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

// The offer of a bill copy never sent, naming the bill (CHECK-2's fixes, DESIGN.md §7): no more "an unsaved draft".
const UNSENT = /wasn't saved\. Restore it\?/;

afterEach(() => {
  // The forms go first: a form going writes its copy (CHECK-2's fixes, DESIGN.md §3.2), which mustn't reach the next test.
  cleanup();
  localStorage.clear(); sessionStorage.clear(); create.mockClear(); get.mockClear(); server.next = 22; server.hold = false; server.pending = [];
});

const numberBox = () => screen.getByLabelText("Invoice Number") as HTMLInputElement;
const pick = (picker: string, text: string) => { fireEvent.click(screen.getByRole("button", { name: picker })); fireEvent.click(screen.getByText(text)); };
const line = (qty: string, rate: string) => {
  pick("Product, line 1: Search Product", "Gold Ornaments 22K");
  fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: qty } });
  fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: rate } });
};
const fillBill = (number: string) => {
  pick("Customer: Search Customer", "LOCAL BUYER");
  line("10", "6000");
  fireEvent.change(numberBox(), { target: { value: number } });
};
/** As a browser types into a box: keydown, then the text goes where the caret or selection is. */
const typeKeys = (box: HTMLInputElement, text: string) => {
  for (const ch of text) {
    fireEvent.keyDown(box, { key: ch });
    const start = box.selectionStart ?? box.value.length;
    const end = box.selectionEnd ?? box.value.length;
    fireEvent.change(box, { target: { value: box.value.slice(0, start) + ch + box.value.slice(end) } });
    box.setSelectionRange(start + 1, start + 1);
  }
};
/** Backspace as a browser does it: the keydown, then an erase only if there is something before the caret. */
const backspace = (box: HTMLInputElement) => {
  fireEvent.keyDown(box, { key: "Backspace" });
  const start = box.selectionStart ?? box.value.length;
  const end = box.selectionEnd ?? box.value.length;
  if (start === end && start === 0) return;
  const from = start === end ? start - 1 : start;
  fireEvent.change(box, { target: { value: box.value.slice(0, from) + box.value.slice(end) } });
  box.setSelectionRange(from, from);
};
/** The slow line's answers come in. */
const release = async () => {
  await act(async () => { server.pending.splice(0).forEach((go) => go()); await new Promise((r) => setTimeout(r, 30)); });
};
const selectedAll = (box: HTMLInputElement) => box.value.length > 0 && box.selectionStart === 0 && box.selectionEnd === box.value.length;
const saveAndNext = async (times: number) => {
  fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Save & next bill" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(times));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull());
};
type Entry = string | { pathname: string; state?: unknown };
/** The bill form at the last of `entries` (or at `index`), on 14 Sep, for cash. */
const startSeptember = async (entries: Entry[] = ["/billing/invoice/add"], index?: number) => {
  const page = renderRoutes([{ path: "/billing/invoice/add", element: <InvoiceForm mode="create" /> }], entries, index);
  await waitFor(() => expect(numberBox().value).not.toBe(""));
  fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-09-14" } });
  fireEvent.change(screen.getByLabelText("Payment"), { target: { value: "cash" } });
  return page;
};

describe("Save & next bill (B-21)", () => {
  // From the round-2 review of B-21: the next bill starts on no place, no IGST and no place a duplicate came with, and
  // takes its saves again.
  it("saves a second bill in a row with the kept firm, date and payment, its own buyer, line and number", async () => {
    await startSeptember();
    pick("Customer: Search Customer", "SURAT DEALER");
    line("10", "6000");
    fireEvent.change(numberBox(), { target: { value: "110" } });
    await saveAndNext(1);
    pick("Customer: Search Customer", "LOCAL BUYER");
    line("2", "5000");
    fireEvent.change(numberBox(), { target: { value: "111" } });
    await saveAndNext(2);
    const second = create.mock.calls[1][0];
    expect(second).toEqual(expect.objectContaining({ invoiceNumber: "111", invoice_date: "2026-09-14", paymentMode: "cash",
      businessId: "1", customerId: "5", placeOfSupply: "08", isIGST: false }));
    expect((second.items as unknown[]).length).toBe(1);
  }, 60000);

  it("starts the next bill on no place of supply and no IGST until its buyer is picked", async () => {
    await startSeptember();
    pick("Customer: Search Customer", "SURAT DEALER");
    line("10", "6000");
    expect(screen.getByRole("radio", { name: /Sent to the buyer/ })).toBeChecked();
    await saveAndNext(1);
    expect(screen.queryByText("Gujarat (24)")).toBeNull();
    expect(screen.queryByText("Place of supply")).toBeNull();
    expect(screen.getAllByText("Local · CGST + SGST").length).toBeGreaterThan(0);
    expect(screen.queryByText("Inter-state · IGST")).toBeNull();
  }, 60000);

  it("gives the next bill its buyer's own default place, not the one a duplicated bill came with", async () => {
    // A counter sale to the Gujarat dealer, duplicated: its place, the shop's (08), came with it.
    const duplicateFrom = { businessId: "1", customerId: "6", type: "OUTWARD", paymentMode: "cash", isIGST: false, placeOfSupply: "08",
      items: [{ productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: 1, rate: 6000, amount: 6000, cgst: 90, sgst: 90, igst: 0, unit: "gms" }] };
    await startSeptember([{ pathname: "/billing/invoice/add", state: { duplicateFrom } }]);
    expect(screen.getByRole("radio", { name: /At the counter/ })).toBeChecked();
    await saveAndNext(1);
    pick("Customer: Search Customer", "SURAT DEALER");
    // A registered dealer from another State starts on having the goods sent (defaultPlaceOfSupply).
    expect(screen.getByRole("radio", { name: /Sent to the buyer/ })).toBeChecked();
  }, 60000);

  // Review of B-21: the suggestion lands in the box the cursor is already in, and a paper number typed after it was
  // added to its end: "KGH/2026-27/23111" saved for bill 111.
  it("lets the next paper number be typed straight over the suggestion, where the cursor is", async () => {
    await startSeptember();
    pick("Customer: Search Customer", "LOCAL BUYER");
    line("10", "6000");
    fireEvent.change(numberBox(), { target: { value: "110" } });
    await saveAndNext(1);
    // A firm with a prefix: a plain paper number isn't in its series, so the suggestion stays KGH/2026-27/n.
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/23"));
    expect(numberBox()).toHaveFocus();
    // Typing at the caret, as a browser does: it replaces what is selected, else goes in where the caret is.
    const box = numberBox();
    const typed = box.value.slice(0, box.selectionStart ?? 0) + "111" + box.value.slice(box.selectionEnd ?? 0);
    fireEvent.change(box, { target: { value: typed } });
    expect(numberBox().value).toBe("111");
  }, 60000);

  // Review of B-21: an old draft offered on opening, and ignored, still showed its banner over the next bill.
  it("hides the draft banner once the bill is saved: the next bill is fresh, with no draft to restore", async () => {
    localStorage.setItem("gst_invoice_draft", JSON.stringify({ form: { businessId: "1", customerId: "5", invoiceNumber: "99" }, items: [], numberTyped: true }));
    await startSeptember();
    expect(screen.getByText(UNSENT)).toBeInTheDocument();
    pick("Customer: Search Customer", "LOCAL BUYER");
    line("10", "6000");
    fireEvent.change(numberBox(), { target: { value: "110" } });
    await saveAndNext(1);
    // The saved bill's copy goes with it; the old copy, offered and passed over, stays on the device to be offered again,
    // as each bill has a copy of its own (the save key's root fix).
    expect(deviceCopies()).toEqual([expect.objectContaining({ form: expect.objectContaining({ invoiceNumber: "99" }) })]);
    expect(screen.queryByText(UNSENT)).toBeNull();
  }, 60000);
});

describe("the next bill's paper number, when its suggestion is slow (B-21)", () => {
  // From the round-3 review of B-21: a key pressed before the suggestion came stopped it coming selected, though it
  // typed nothing, and the paper number typed next went on its end: "KGH/2026-27/23111" saved for bill 111.
  it("comes selected after a key that types nothing (Backspace on the empty box)", async () => {
    await startSeptember();
    fillBill("110");
    server.hold = true;
    await saveAndNext(1);
    backspace(numberBox());
    await release();
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/23"));
    typeKeys(numberBox(), "111");
    expect(numberBox().value).toBe("111");
  }, 60000);

  it("comes selected after a digit typed and erased, so the paper number typed next replaces it", async () => {
    await startSeptember();
    fillBill("110");
    server.hold = true;
    await saveAndNext(1);
    typeKeys(numberBox(), "2");
    backspace(numberBox());
    expect(numberBox().value).toBe("");
    await release();
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/23"));
    typeKeys(numberBox(), "111");
    expect(numberBox().value).toBe("111");
  }, 60000);

  // R20, as ruled: it is selected only in the box the cursor is in as it comes (round-3 review of B-21).
  it("isn't selected when the cursor was in another box as it came", async () => {
    await startSeptember();
    fillBill("110");
    server.hold = true;
    await saveAndNext(1);
    act(() => { (screen.getByLabelText("Date") as HTMLInputElement).focus(); });
    await release();
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/23"));
    expect(screen.getByLabelText("Date")).toHaveFocus();
    act(() => { numberBox().focus(); });
    expect(selectedAll(numberBox())).toBe(false);
  }, 60000);
});

describe("Save & next bill while it saves (B-21)", () => {
  // Review of B-21: pressing Save & next turned Confirm & Save into "Saving…".
  it("says Saving… on the button pressed, with both held", async () => {
    await startSeptember();
    pick("Customer: Search Customer", "LOCAL BUYER");
    line("10", "6000");
    fireEvent.change(numberBox(), { target: { value: "110" } });
    let saved!: (created: { id: number }) => void;
    create.mockImplementationOnce(() => new Promise((resolve) => { saved = resolve; }));
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Save & next bill" }));
    const sheet = screen.getByRole("dialog", { name: "Review invoice before saving" });
    expect(within(sheet).getByRole("button", { name: "Saving…" })).toBeDisabled();
    expect(within(sheet).getByRole("button", { name: "Confirm & Save" })).toBeDisabled();
    saved({ id: 10 });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull());
  }, 60000);

  // From the round-3 review of B-21: Confirm & Save's own "Saving…" was pinned by no test.
  it("says Saving… on Confirm & Save when it is the one pressed, with both held", async () => {
    await startSeptember();
    fillBill("110");
    let saved!: (created: { id: number }) => void;
    create.mockImplementationOnce(() => new Promise((resolve) => { saved = resolve; }));
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
    const sheet = screen.getByRole("dialog", { name: "Review invoice before saving" });
    expect(within(sheet).getByRole("button", { name: "Saving…" })).toBeDisabled();
    expect(within(sheet).getByRole("button", { name: "Save & next bill" })).toBeDisabled();
    saved({ id: 10 });
    expect(await screen.findByText("Landed on /billing/invoice/list")).toBeInTheDocument();
  }, 60000);
});

describe("Save & next after a Duplicate (B-21)", () => {
  const duplicateFrom = { businessId: "1", customerId: "6", type: "OUTWARD", paymentMode: "cash", isIGST: true, placeOfSupply: "24",
    items: [{ productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: 1, rate: 6000, amount: 6000, cgst: 0, sgst: 0, igst: 180, unit: "gms" }] };
  // Duplicate, pressed on the bills list, opens the copy.
  const fromList: Entry[] = ["/billing/invoice/list", { pathname: "/billing/invoice/add", state: { duplicateFrom } }];

  // From the round-3 review of B-21: the history entry is replaced, not pushed (a push left the copy one Back away).
  it("replaces the history entry: no question, no reload, nothing asked again but the next number", async () => {
    const { router } = await startSeptember(fromList, 1);
    expect(screen.getByRole("button", { name: "Customer: SURAT DEALER" })).toBeInTheDocument();
    get.mockClear();
    await saveAndNext(1);
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/23"));
    await new Promise((r) => setTimeout(r, 700));
    expect(router.state.historyAction).toBe("REPLACE");
    expect(router.state.location.pathname).toBe("/billing/invoice/add");
    expect(router.state.location.state).toBeNull();
    expect(screen.queryByText("Leave Page")).toBeNull();
    // Nothing reloaded: the kept firm, date and payment, no buyer, and only the next number asked for.
    expect(screen.getByRole("button", { name: "Business: KIRAN GOLD HOUSE" })).toBeInTheDocument();
    expect(screen.getByLabelText("Date")).toHaveValue("2026-09-14");
    expect(screen.getByLabelText("Payment")).toHaveValue("cash");
    expect(screen.getByRole("button", { name: "Customer: Search Customer" })).toBeInTheDocument();
    const asked = get.mock.calls.map(([url]) => String(url).split("?")[0]);
    expect(asked.filter((path) => path === "invoices/next_invoice_number/")).toHaveLength(1);
    expect(asked.filter((path) => path === "preferences/" || /^invoices\/\d+\/$/.test(path))).toEqual([]);
    expect(numberBox()).toHaveFocus();
  }, 60000);

  // Review of B-21: the copied bill stayed in the history entry, so a reload opened it again and hid the next bill's
  // draft; the first keystroke then wrote over that draft.
  it("offers the half-typed next bill's draft after a reload, not the duplicated bill again, and Restore brings it back", async () => {
    const first = await startSeptember(fromList, 1);
    await saveAndNext(1);
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/23"));
    // The next paper bill, half typed, then the page is reloaded: the browser keeps the history entry's state.
    pick("Customer: Search Customer", "LOCAL BUYER");
    typeKeys(numberBox(), "111");
    fireEvent(window, new Event("pagehide"));
    expect(deviceCopy().form).toEqual(expect.objectContaining({ customerId: "5", invoiceNumber: "111" }));
    const state = first.router.state.location.state;
    first.unmount();
    renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, { pathname: "/billing/invoice/add", state });
    await waitFor(() => expect(numberBox().value).not.toBe(""));
    const customer = screen.getByRole("button", { name: /^Customer: / });
    expect(within(customer).queryByText("SURAT DEALER")).toBeNull();
    expect(screen.getByText(UNSENT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(numberBox().value).toBe("111"));
    expect(screen.getByRole("button", { name: "Customer: LOCAL BUYER" })).toBeInTheDocument();
    expect(screen.getByLabelText("Date")).toHaveValue("2026-09-14");
  }, 60000);

  // From the round-3 review of B-21: with a push, Back went to the copy's entry, at the same address, so the guard
  // wasn't asked and the copy filled in over the half-typed next bill.
  it("asks to leave on Back from the half-typed next bill, and never brings the duplicated bill back", async () => {
    const { router } = await startSeptember(fromList, 1);
    await saveAndNext(1);
    await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/23"));
    pick("Customer: Search Customer", "LOCAL BUYER");
    typeKeys(numberBox(), "111");
    await act(async () => { await router.navigate(-1); });
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByRole("button", { name: "Customer: SURAT DEALER" })).toBeNull();
    expect(screen.getByText("Leave Page")).toBeInTheDocument();
  }, 60000);
});
