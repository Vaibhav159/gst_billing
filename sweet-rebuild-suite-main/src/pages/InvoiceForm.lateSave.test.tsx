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

const { get, create, toast, held } = vi.hoisted(() => {
  const held = { answers: [] as Array<() => void> };
  const answer = (url: string) => {
    const [path] = url.split("?");
    if (path === "invoices/next_invoice_number/") return Promise.resolve({ data: { next_invoice_number: "KGH/2026-27/81" } });
    if (path === "invoices/check_duplicate/") return Promise.resolve({ data: { exists: false, message: "" } });
    if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
    // The lookup of the first bill's key: not on file yet, its save still on its way.
    return Promise.resolve({ data: [] });
  };
  return {
    held,
    toast: vi.fn(),
    get: vi.fn(answer),
    create: vi.fn((sent: { invoiceNumber: string }) => new Promise((resolve) => {
      held.answers.push(() => resolve({ id: 117, invoice_number: sent.invoiceNumber, invoice_date: "2026-09-14" }));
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

afterEach(() => { localStorage.clear(); create.mockClear(); get.mockClear(); toast.mockClear(); held.answers = []; });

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
const answerFirst = () => act(async () => { held.answers.splice(0).forEach((go) => go()); await new Promise((r) => setTimeout(r, 50)); });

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
});
