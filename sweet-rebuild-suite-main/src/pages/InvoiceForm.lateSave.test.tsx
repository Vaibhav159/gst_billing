/**
 * A save that finishes after the person moved on (walkthrough W-11, AARAV's runs/g10-back-then-next): Confirm & Save,
 * a slow answer, Back to the list, New Invoice, and the next sale typed. The first answer then came in over the new
 * form, raised "Unsaved Changes" with nothing pressed, and had already wiped the new sale's device copy. Now its
 * clean-up touches only its own form: its toast says the bill was saved, with its number, and that is all.
 */
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { Link } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import InvoiceForm from "./InvoiceForm";

type Row = { id: number; invoice_number: string; invoice_date: string; party_name: string; customer_name: string };

const { get, create, toast, held, server } = vi.hoisted(() => {
  // Each create's answer, held until the test gives it: the bill booked (201), or a 502 from the proxy, which booked
  // nothing.
  const held = { answers: [] as Array<(how: "201" | "502") => void> };
  const server = { byKey: {} as Record<string, Row>, lookups: [] as string[] };
  const answer = (url: string) => {
    const [path, query = ""] = url.split("?");
    const q = new URLSearchParams(query);
    if (path === "invoices/next_invoice_number/") return Promise.resolve({ data: { next_invoice_number: "KGH/2026-27/81" } });
    if (path === "invoices/check_duplicate/") return Promise.resolve({ data: { exists: false, message: "" } });
    if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
    // The lookup of a bill's key: not on file while its save is still on its way.
    if (path === "invoices/" && q.has("intent_key")) {
      server.lookups.push(q.get("intent_key")!);
      const row = server.byKey[q.get("intent_key")!];
      return Promise.resolve({ data: { count: row ? 1 : 0, results: row ? [row] : [] } });
    }
    return Promise.resolve({ data: [] });
  };
  return {
    held,
    server,
    toast: vi.fn(),
    get: vi.fn(answer),
    create: vi.fn((sent: { invoiceNumber: string; invoice_date: string; intentKey: string }) => new Promise((resolve, reject) => {
      held.answers.push((how) => {
        if (how === "502") { reject({ response: { status: 502, data: "<html><title>502 Bad Gateway</title></html>" } }); return; }
        const row = { id: 117, invoice_number: sent.invoiceNumber, invoice_date: sent.invoice_date, party_name: "LOCAL BUYER", customer_name: "LOCAL BUYER" };
        server.byKey[sent.intentKey] = row;
        resolve(row);
      });
    })),
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn() } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

afterEach(() => {
  localStorage.clear(); create.mockClear(); get.mockClear(); toast.mockClear(); held.answers = [];
  Object.assign(server, { byKey: {}, lookups: [] });
});

const LIST = "/billing/invoice/list";
const ADD = "/billing/invoice/add";
const numberBox = () => screen.getByLabelText("Invoice Number") as HTMLInputElement;
const pick = (picker: string, text: string) => { fireEvent.click(screen.getByRole("button", { name: picker })); fireEvent.click(screen.getByText(text)); };
const copy = () => JSON.parse(localStorage.getItem("gst_invoice_draft") ?? "null");

/** Bill 1 saved, its answer held; Back to the list; New Invoice. */
async function moveOnMidSave() {
  const page = renderRoutes([
    { path: LIST, element: <><p>The invoice list</p><Link to={ADD}>New Invoice</Link></> },
    { path: ADD, element: <InvoiceForm mode="create" /> },
  ], [LIST, ADD], 1);
  await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/81"));
  pick("Customer: Search Customer", "LOCAL BUYER");
  pick("Product, line 1: Search Product", "Gold Ornaments 22K");
  fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
  fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  const firstKey = copy().intentKey;
  await act(() => page.router.navigate(-1));
  expect(screen.getByText("The invoice list")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("link", { name: "New Invoice" }));
  await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/81"));
  return { page, firstKey };
}
const answerFirst = (how: "201" | "502" = "201") =>
  act(async () => { held.answers.splice(0).forEach((go) => go(how)); await new Promise((r) => setTimeout(r, 50)); });

describe("a save answered after the person moved on (W-11)", () => {
  it("leaves the next bill where it is, asks nothing, and keeps the next bill's device copy", async () => {
    const { page, firstKey } = await moveOnMidSave();
    // The next sale, typed; the tab writes its copy.
    pick("Customer: Search Customer", "LOCAL BUYER");
    fireEvent.change(numberBox(), { target: { value: "P-82" } });
    fireEvent(window, new Event("pagehide"));
    expect(copy()).toEqual(expect.objectContaining({ form: expect.objectContaining({ invoiceNumber: "P-82" }) }));
    expect(copy().intentKey).not.toBe(firstKey);
    await answerFirst();
    expect(page.router.state.location.pathname).toBe(ADD);
    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).toBeNull();
    expect(numberBox().value).toBe("P-82");
    expect(copy()).toEqual(expect.objectContaining({ form: expect.objectContaining({ invoiceNumber: "P-82" }) }));
    // The first bill's toast, with its number, is right.
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Invoice Created", description: expect.stringContaining("KGH/2026-27/81") }));
  }, 30000);

  it("takes its own bill's device copy with it, when the next bill has written none yet", async () => {
    const { page, firstKey } = await moveOnMidSave();
    expect(copy().intentKey).toBe(firstKey);
    await answerFirst();
    expect(localStorage.getItem("gst_invoice_draft")).toBeNull();
    expect(page.router.state.location.pathname).toBe(ADD);
    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).toBeNull();
  }, 30000);

  it("ends with no answer in words naming the bill and where to look, not a check no Add bill will make (review R1-3)", async () => {
    await moveOnMidSave();
    // The next sale, typed: its copy takes the device's one slot, so no Add bill will find the first bill's.
    pick("Customer: Search Customer", "LOCAL BUYER");
    fireEvent.change(numberBox(), { target: { value: "P-82" } });
    fireEvent(window, new Event("pagehide"));
    await answerFirst("502");
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "No answer from the server yet",
      description: "Bill KGH/2026-27/81 may already be saved: look for it in Invoices before typing it again.",
    }));
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringMatching(/Add bill checks it/) }));
    expect(numberBox().value).toBe("P-82");
  }, 30000);

  // Review R1-2: the next Add bill looked the first bill up while it was still being saved, said "it isn't on file",
  // and offered it back after its toast; Restore put it over the next sale.
  it("is waited for by the next Add bill, which looks it up once it ends: shown as saved, never \"isn't on file\"", async () => {
    const { firstKey } = await moveOnMidSave();
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(server.lookups).toEqual([]);
    expect(screen.queryByText(/isn't on file/)).toBeNull();
    await answerFirst();
    expect(await screen.findByText(/^Already saved: bill KGH\/2026-27\/81 of \d\d-\d\d-\d{4} for LOCAL BUYER\.$/)).toBeInTheDocument();
    expect(server.lookups).toEqual([firstKey]);
    expect(screen.queryByRole("button", { name: /Restore/ })).toBeNull();
  }, 30000);

  it("ended with a 502 that booked nothing, is offered back by the next Add bill as not on file yet", async () => {
    await moveOnMidSave();
    await answerFirst("502");
    expect(await screen.findByText("A bill was being saved when this page closed, and it isn't on file yet. Restore it to save it?")).toBeInTheDocument();
  }, 30000);
});
