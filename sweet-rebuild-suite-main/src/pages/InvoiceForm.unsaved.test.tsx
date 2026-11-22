/**
 * A bill with unsaved changes can't be left by accident (B-03). Only the form's own Cancel asked: the menu, the
 * phone's tabs, Back and the shortcut keys left at once, and the typed bill was gone.
 */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { Link, Outlet } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";
import { renderRoutes } from "@/test/renderRoutes";
import { deviceCopies, deviceCopy } from "@/test/deviceCopies";

const { update, stored } = vi.hoisted(() => ({
  update: vi.fn().mockResolvedValue({}),
  stored: {
    id: 9, business: 1, customer: 5, invoice_number: "U-1", invoice_date: "2026-09-14", type_of_invoice: "outward",
    payment_mode: "", is_igst_applicable: false, financial_year: "2026-27", customer_name: "LOCAL BUYER",
    business_name: "KIRAN GOLD HOUSE",
    line_items: [{
      id: 7, product_name: "Gold Ornaments 22K", hsn_code: "711319", gst_tax_rate: "0.03", quantity: "10.000",
      rate: "6000.000", amount: "61800.000", cgst: "900.000", sgst: "900.000", igst: "0.000", unit: "gms",
    }],
  },
}));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create: vi.fn(), update }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [] }),
  generateId: (prefix: string) => `${prefix}1`,
}));

vi.mock("@/utils/api", () => ({
  default: {
    get: vi.fn((url: string) => Promise.resolve({ data: url.startsWith("invoices/9/") ? stored : url.startsWith("invoices/check_duplicate") ? { exists: false } : [] })),
    post: vi.fn(),
  },
}));

afterEach(() => {
  // The forms go first: a form going writes its copy (CHECK-2's fixes, DESIGN.md §3.2), which mustn't reach the next test.
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  update.mockClear();
});

// The app's menu, around the routed page.
function Menu() {
  return <><nav><Link to="/billing/invoice/list">Menu: Invoices</Link></nav><Outlet /></>;
}

async function openBill(entries = ["/billing/invoice/edit/9"], index?: number) {
  const r = renderRoutes([{
    element: <Menu />,
    children: [
      { path: "/billing/invoice/edit/:id", element: <InvoiceForm mode="edit" /> },
      { path: "/billing/invoice/list", element: <p>The invoice list</p> },
    ],
  }], entries, index);
  await waitFor(() => expect(screen.getByDisplayValue("U-1")).toBeInTheDocument());
  return r;
}
const numberBox = () => screen.getByDisplayValue(/^U-1/) as HTMLInputElement;
const typeChange = () => fireEvent.change(numberBox(), { target: { value: "U-1A" } });
const dialog = () => screen.queryByRole("dialog", { name: "Unsaved changes" });

describe("a bill with unsaved changes", () => {
  it("asks before the menu leaves it, and Stay keeps it as typed", async () => {
    await openBill();
    typeChange();
    fireEvent.click(screen.getByRole("link", { name: "Menu: Invoices" }));
    expect(await screen.findByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(numberBox()).toHaveValue("U-1A");
    expect(screen.queryByText("The invoice list")).toBeNull();
  });

  it("goes where the menu pointed on Leave", async () => {
    await openBill();
    typeChange();
    fireEvent.click(screen.getByRole("link", { name: "Menu: Invoices" }));
    fireEvent.click(await screen.findByRole("button", { name: "Leave Page" }));
    expect(await screen.findByText("The invoice list")).toBeInTheDocument();
  });

  it("asks before the browser's Back leaves it", async () => {
    const { router } = await openBill(["/billing/invoice/list", "/billing/invoice/edit/9"], 1);
    typeChange();
    await act(() => router.navigate(-1));
    expect(await screen.findByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(numberBox()).toHaveValue("U-1A");
  });

  it("stays on Escape", async () => {
    await openBill();
    typeChange();
    fireEvent.click(screen.getByRole("link", { name: "Menu: Invoices" }));
    await screen.findByRole("dialog", { name: "Unsaved changes" });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(dialog()).toBeNull());
    expect(numberBox()).toHaveValue("U-1A");
  });

  it("asks from the form's own Cancel too", async () => {
    await openBill();
    typeChange();
    fireEvent.click(screen.getAllByRole("button", { name: /^Cancel$/ })[0]);
    expect(await screen.findByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
  });

  it("leaves without asking once saved", async () => {
    await openBill();
    typeChange();
    fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    expect(await screen.findByText("The invoice list")).toBeInTheDocument();
    expect(dialog()).toBeNull();
  });
});

describe("the Unsaved Changes dialog and the keyboard (review of B-03)", () => {
  it("opens with the focus on Stay, keeps Tab inside, and Stay gives the focus back", async () => {
    await openBill();
    typeChange();
    numberBox().focus();
    fireEvent.click(screen.getByRole("link", { name: "Menu: Invoices" }));
    const box = await screen.findByRole("dialog", { name: "Unsaved changes" });
    const stay = screen.getByRole("button", { name: "Stay" });
    const leave = screen.getByRole("button", { name: "Leave Page" });
    await waitFor(() => expect(stay).toHaveFocus());
    leave.focus();
    fireEvent.keyDown(leave, { key: "Tab" });
    expect(stay).toHaveFocus();
    fireEvent.keyDown(stay, { key: "Tab", shiftKey: true });
    expect(leave).toHaveFocus();
    fireEvent.click(stay);
    await waitFor(() => expect(box).not.toBeInTheDocument());
    await waitFor(() => expect(numberBox()).toHaveFocus());
  });
});

describe("Back with the review sheet open (review of B-03)", () => {
  it("closes the review and stays on the bill, as Back closes a sheet on a phone", async () => {
    const { router } = await openBill(["/billing/invoice/list", "/billing/invoice/edit/9"], 1);
    typeChange();
    fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
    await screen.findByRole("dialog", { name: "Review invoice before saving" });
    await act(() => router.navigate(-1));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull());
    expect(dialog()).toBeNull();
    expect(numberBox()).toHaveValue("U-1A");
  });
});

describe("Back with Quick Add Customer open (re-review of B-03)", () => {
  it("closes the pop-up and stays on the bill, as it does for the review", async () => {
    const { router } = await openBill(["/billing/invoice/list", "/billing/invoice/edit/9"], 1);
    typeChange();
    fireEvent.click(screen.getByRole("button", { name: /^New$/ }));
    await screen.findByPlaceholderText("Customer name");
    await act(() => router.navigate(-1));
    await waitFor(() => expect(screen.queryByPlaceholderText("Customer name")).toBeNull());
    expect(dialog()).toBeNull();
    expect(numberBox()).toHaveValue("U-1A");
  });
});

describe("the draft of a new bill and a phone (re-review of B-03)", () => {
  it("is written when the tab is hidden, which a phone may kill without pagehide", async () => {
    renderRoutes([{ path: "/billing/invoice/add", element: <InvoiceForm mode="create" /> }], ["/billing/invoice/add"]);
    const number = await screen.findByText("Invoice Number");
    fireEvent.change(number.parentElement!.querySelector("input")!, { target: { value: "P-48" } });
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    expect(deviceCopy()?.form?.invoiceNumber).toBe("P-48");
    localStorage.clear();
  });
});

describe("the draft after someone else signs in from another tab (review of G7)", () => {
  // The one slot for the whole browser was written with the last person's typing over the next person's. Each form now
  // writes a slot of its own, and its copy carries its owner (CHECK-2's fixes, DESIGN.md §3.3, C2-6): it is written for
  // them after someone else signs in, kept for their return, and offered to no one else.
  const addBill = () => renderRoutes([{ path: "/billing/invoice/add", element: <InvoiceForm mode="create" /> }], ["/billing/invoice/add"]);
  const UNSENT = /wasn't saved\. Restore it\?/;

  it("isn't written over theirs", async () => {
    const theirs = JSON.stringify({ owner: "9", form: { invoiceNumber: "Q-7" }, items: [], savedAt: new Date().toISOString() });
    localStorage.setItem("gst_invoice_draft:theirs", theirs);
    localStorage.setItem("gst_last_user", "7");
    const first = addBill();
    const number = await screen.findByText("Invoice Number");
    fireEvent.click(screen.getByRole("button", { name: "Customer: Search Customer" }));
    fireEvent.click(screen.getByText("LOCAL BUYER"));
    fireEvent.change(number.parentElement!.querySelector("input")!, { target: { value: "P-49" } });
    localStorage.setItem("gst_last_user", "9");
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    // Theirs as it was; this form's in its own slot, for the person it was typed as.
    expect(localStorage.getItem("gst_invoice_draft:theirs")).toBe(theirs);
    const mine = deviceCopies().filter((c) => c.form?.invoiceNumber === "P-49");
    expect(mine).toEqual([expect.objectContaining({ owner: "7" })]);
    first.unmount();

    // The next Add bill, as the other person: 7's bill isn't offered to them, nor named.
    const second = addBill();
    await screen.findByText("Invoice Number");
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByText(/Restore it\?/)).toBeNull();
    expect(screen.queryByText(/LOCAL BUYER/)).toBeNull();
    second.unmount();
    expect(deviceCopies().filter((c) => c.form?.invoiceNumber === "P-49")).toEqual([expect.objectContaining({ owner: "7" })]);

    // Its owner back: offered to them.
    localStorage.setItem("gst_last_user", "7");
    addBill();
    expect(await screen.findByText(UNSENT)).toHaveTextContent(/^A bill for LOCAL BUYER/);
  });
});

describe("the shortcut keys", () => {
  it("know the bill has unsaved changes, so a letter leaves it alone (D-20)", async () => {
    const { container } = await openBill();
    const form = container.querySelector("form#invoice-form")!;
    expect(form).not.toHaveAttribute("data-unsaved");
    typeChange();
    expect(form).toHaveAttribute("data-unsaved");
  });
});

describe("a bill with no changes", () => {
  it("leaves at once", async () => {
    await openBill();
    fireEvent.click(screen.getByRole("link", { name: "Menu: Invoices" }));
    expect(await screen.findByText("The invoice list")).toBeInTheDocument();
    expect(dialog()).toBeNull();
  });
});
