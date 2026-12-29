/**
 * Practice mode (brief A §4, board 6): the bill form with an amber band, a fixed PRACTICE-<n> number, Save practice
 * bill and Leave practice. A practice bill is kept on this device only (utils/practiceStore); "New" party makes one
 * kept only with it, and nothing is ever sent to the server: the practice path only reads.
 */
import { Suspense } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";
import { renderAt } from "@/test/renderRoutes";
import { listPracticeBills, savePracticeBill } from "@/utils/practiceStore";

const { get, post, put, patch, del, create, update, toast, phone } = vi.hoisted(() => ({
  phone: { on: false },
  toast: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
  get: vi.fn((url: string) => {
    if (url.split("?")[0] === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
    return Promise.resolve({ data: [] });
  }),
}));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN", signature_image_base64: "data:image/png;base64,AAAA" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post, put, patch, delete: del } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

beforeEach(() => localStorage.setItem("gst_last_user", "7"));
afterEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  phone.on = false;
});

const renderPractice = () => renderAt("/billing/practice", <InvoiceForm mode="create" kind="practice" />);
const numberBox = () => screen.getByLabelText("Bill no.") as HTMLInputElement;

async function fillAndSave({ newParty = false, confirm = true } = {}) {
  await waitFor(() => expect(screen.getByRole("button", { name: "Business: KIRAN GOLD HOUSE" })).toBeInTheDocument());
  if (newParty) {
    fireEvent.click(screen.getByRole("button", { name: /^New$/ }));
    fireEvent.change(await screen.findByPlaceholderText("Customer name"), { target: { value: "Walk-in (practice)" } });
    fireEvent.click(screen.getByRole("button", { name: /Add to practice bill/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Customer: Walk-in (practice)" })).toBeInTheDocument());
  } else {
    fireEvent.click(screen.getByRole("button", { name: "Customer: Search Customer" }));
    fireEvent.click(screen.getByText("LOCAL BUYER"));
  }
  fireEvent.click(screen.getByRole("button", { name: "Product, line 1: Search Product" }));
  fireEvent.click(screen.getByText("Gold Ornaments 22K"));
  fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "4.5" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "7400" } });
  fireEvent.click(screen.getAllByRole("button", { name: /Save practice bill/ })[0]);
  // The real review sheet.
  const button = await screen.findByRole("button", { name: /Confirm & Save/ });
  if (confirm) fireEvent.click(button);
}

describe("a practice bill on the form", () => {
  it("has the amber band, its title, a fixed number, and its own two buttons", async () => {
    renderPractice();
    expect(await screen.findByRole("note")).toHaveTextContent(
      "Practice. This bill stays on this computer. It never reaches the books, the returns or the CA's Excel.");
    expect(screen.getByRole("heading", { name: "Practice bill" })).toBeInTheDocument();
    expect(numberBox()).toHaveValue("PRACTICE-1");
    expect(numberBox()).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: /Save practice bill/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Leave practice/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Product$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
  });

  it("says phone on a phone", async () => {
    phone.on = true;
    renderPractice();
    expect(await screen.findByRole("note")).toHaveTextContent("This bill stays on this phone.");
  });

  it("asks for no number, checks none, and never reads or writes the bills' local autosave", async () => {
    const billsOwn = JSON.stringify({ form: { businessId: "1", customerId: "5" }, items: [] });
    localStorage.setItem("gst_invoice_draft", billsOwn);
    renderPractice();
    await waitFor(() => expect(screen.getByRole("button", { name: "Business: KIRAN GOLD HOUSE" })).toBeInTheDocument());
    expect(screen.queryByText(/You have an unsaved draft/)).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "7400" } });
    window.dispatchEvent(new Event("pagehide"));
    await new Promise((r) => setTimeout(r, 600));
    expect(localStorage.getItem("gst_invoice_draft")).toBe(billsOwn);
    const paths = get.mock.calls.map(([url]) => String(url).split("?")[0]);
    expect(paths.filter((p) => p.startsWith("invoices/") || p.startsWith("filed-periods"))).toEqual([]);
    expect(numberBox()).toHaveValue("PRACTICE-1");
  });

  it("saves to this device and opens its print, and the next is PRACTICE-2", async () => {
    const { unmount } = renderPractice();
    await fillAndSave();
    expect(await screen.findByText("Landed on /billing/practice/1/print")).toBeInTheDocument();
    const [kept] = listPracticeBills();
    expect(kept).toEqual(expect.objectContaining({ number: 1 }));
    expect(kept.invoice).toEqual(expect.objectContaining({ invoiceNumber: "PRACTICE-1", subtotal: 33300, totalTax: 999, total: 34299 }));
    expect(kept.customer).toEqual(expect.objectContaining({ name: "LOCAL BUYER" }));
    // The firm without its signature: a practice print carries none.
    expect(kept.business).toEqual(expect.objectContaining({ name: "KIRAN GOLD HOUSE", signature_image_base64: null }));
    unmount();
    renderPractice();
    await waitFor(() => expect(numberBox()).toHaveValue("PRACTICE-2"));
    expect(screen.getByRole("heading", { name: "Practice bills on this device (1)" })).toBeInTheDocument();
  });

  it("makes a New party kept only with the practice bill, with a negative id", async () => {
    renderPractice();
    await fillAndSave({ newParty: true });
    await screen.findByText("Landed on /billing/practice/1/print");
    const [kept] = listPracticeBills();
    expect(kept.customer.name).toBe("Walk-in (practice)");
    expect(Number(kept.customer.id)).toBeLessThan(0);
  });

  it("sends nothing to the server but GETs, through a save, a new party and a delete", async () => {
    const { unmount } = renderPractice();
    await fillAndSave({ newParty: true });
    await screen.findByText("Landed on /billing/practice/1/print");
    unmount();
    renderPractice();
    fireEvent.click(await screen.findByRole("button", { name: "Delete PRACTICE-1" }));
    await waitFor(() => expect(listPracticeBills()).toEqual([]));
    expect({ post: post.mock.calls, put: put.mock.calls, patch: patch.mock.calls, delete: del.mock.calls })
      .toEqual({ post: [], put: [], patch: [], delete: [] });
    expect([create.mock.calls.length, update.mock.calls.length]).toEqual([0, 0]);
  });
});

describe("the practice bills on this device", () => {
  async function withTwo() {
    const first = renderPractice();
    await fillAndSave();
    await screen.findByText("Landed on /billing/practice/1/print");
    first.unmount();
    const second = renderPractice();
    await fillAndSave({ newParty: true });
    await screen.findByText("Landed on /billing/practice/2/print");
    second.unmount();
    return renderPractice();
  }

  it("lists each, newest first, with Open, Print and Delete", async () => {
    await withTwo();
    const list = await screen.findByRole("region", { name: "Practice bills on this device (2)" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("PRACTICE-2Walk-in (practice)"), expect.stringContaining("PRACTICE-1LOCAL BUYER"),
    ]);
    fireEvent.click(within(list).getByRole("button", { name: "Print PRACTICE-1" }));
    expect(await screen.findByText("Landed on /billing/practice/1/print")).toBeInTheDocument();
  });

  it("opens one on the form under its own number, and saves it there", async () => {
    await withTwo();
    await waitFor(() => expect(numberBox()).toHaveValue("PRACTICE-3"));
    fireEvent.click(screen.getByRole("button", { name: "Open PRACTICE-2" }));
    expect(numberBox()).toHaveValue("PRACTICE-2");
    expect(screen.getByRole("button", { name: "Customer: Walk-in (practice)" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Quantity, line 1" })).toHaveValue("4.5");
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "7500" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Save practice bill/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    expect(await screen.findByText("Landed on /billing/practice/2/print")).toBeInTheDocument();
    expect(listPracticeBills().map((b) => [b.number, b.invoice.subtotal])).toEqual([[2, 33750], [1, 33300]]);
  });

  it("deletes all, after asking", async () => {
    await withTwo();
    fireEvent.click(await screen.findByRole("button", { name: "Delete all" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete all" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: /Practice bills on this device/ })).toBeNull());
    expect(listPracticeBills()).toEqual([]);
  });
});

// R2-F6: the print's page is lazy, so the route waits on its code. The review sheet, at <body>, stayed up and live
// meanwhile, and a second tap saved the bill again.
describe("the practice save, while the print's page loads", () => {
  // The print's page, its code still on the way, as React.lazy leaves it.
  function StillLoading(): never {
    throw new Promise(() => {});
  }

  it("closes the review sheet before it leaves, so it can't be saved twice", async () => {
    const router = createMemoryRouter([
      { path: "/billing/practice", element: <InvoiceForm mode="create" kind="practice" /> },
      { path: "/billing/practice/:n/print", element: <StillLoading /> },
    ], { initialEntries: ["/billing/practice"] });
    render(<Suspense fallback={<p>Loading the print…</p>}><RouterProvider router={router} useTransitions={false} /></Suspense>);
    await fillAndSave();
    expect(await screen.findByText("Loading the print…")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/billing/practice/1/print");
    expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Confirm & Save/ })).toBeNull();
    expect(listPracticeBills().map((b) => b.number)).toEqual([1]);
  });
});

// R2-F13: the number was read once, when the form opened: from two tabs both saved PRACTICE-1, the second over the first.
describe("practice numbers across two tabs", () => {
  it("takes the device's next number at save, so another tab's bill is kept", async () => {
    renderPractice();
    await waitFor(() => expect(numberBox()).toHaveValue("PRACTICE-1"));
    // Another tab saves PRACTICE-1 meanwhile.
    const other = { form: {}, items: [], invoice: { invoiceNumber: "PRACTICE-1" }, business: {}, customer: { name: "OTHER TAB" } };
    savePracticeBill({ number: 1, ...other } as unknown as Parameters<typeof savePracticeBill>[0], "7");
    await fillAndSave({ confirm: false });
    // The review names the number the save takes.
    expect(screen.getByRole("dialog", { name: "Review invoice before saving" })).toHaveTextContent("Sale · PRACTICE-2 · LOCAL BUYER");
    fireEvent.click(screen.getByRole("button", { name: /Confirm & Save/ }));
    expect(await screen.findByText("Landed on /billing/practice/2/print")).toBeInTheDocument();
    const kept = listPracticeBills();
    expect(kept.map((b) => [b.number, b.invoice.invoiceNumber, b.form.invoiceNumber ?? ""])).toEqual([
      [2, "PRACTICE-2", "PRACTICE-2"], [1, "PRACTICE-1", ""],
    ]);
    expect(kept[1].customer.name).toBe("OTHER TAB");
  });
});
