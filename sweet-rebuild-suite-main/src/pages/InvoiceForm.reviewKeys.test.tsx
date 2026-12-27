/**
 * The review sheet with the keyboard (B-23). Enter in Rate opened it, but the focus stayed on the form behind: a
 * second Enter opened it again without saving, Tab moved through the page behind, and Escape didn't close it.
 */
import { createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";
import { renderAt } from "@/test/renderRoutes";

const { update, stored } = vi.hoisted(() => ({
  update: vi.fn().mockResolvedValue({}),
  stored: {
    id: 9, business: 1, customer: 5, invoice_number: "K-1", invoice_date: "2026-09-14", type_of_invoice: "outward",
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

afterEach(() => update.mockClear());

async function openReview() {
  renderAt("/billing/invoice/edit/:id", <InvoiceForm mode="edit" />, "/billing/invoice/edit/9");
  await waitFor(() => expect(screen.getByDisplayValue("K-1")).toBeInTheDocument());
  const rate = screen.getByRole("textbox", { name: "Rate, line 1" });
  rate.focus();
  fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
  const sheet = await screen.findByRole("dialog", { name: "Review invoice before saving" });
  return { sheet, rate, confirm: within(sheet).getByRole("button", { name: /Confirm & Save/ }) };
}

describe("the review sheet", () => {
  it("opens with the focus on Confirm & Save", async () => {
    const { confirm } = await openReview();
    await waitFor(() => expect(confirm).toHaveFocus());
  });

  it("opens at its top: Confirm takes the focus without scrolling the sheet down", async () => {
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    const { confirm } = await openReview();
    await waitFor(() => expect(confirm).toHaveFocus());
    const onConfirm = focus.mock.calls.filter((_, i) => focus.mock.contexts[i] === confirm);
    expect(onConfirm.length).toBeGreaterThan(0);
    expect(onConfirm.every(([options]) => (options as FocusOptions | undefined)?.preventScroll === true)).toBe(true);
    focus.mockRestore();
  });

  it("keeps Tab inside it", async () => {
    const { sheet, confirm } = await openReview();
    await waitFor(() => expect(confirm).toHaveFocus());
    // The first stop: the sheet's X ("Go back"); its last is Confirm & Save.
    const [back] = within(sheet).getAllByRole("button", { name: "Go back" });
    fireEvent.keyDown(confirm, { key: "Tab" });
    expect(back).toHaveFocus();
    fireEvent.keyDown(back, { key: "Tab", shiftKey: true });
    expect(confirm).toHaveFocus();
  });

  it("goes back to the form on Escape, with the focus where it was", async () => {
    const { rate } = await openReview();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull());
    await waitFor(() => expect(rate).toHaveFocus());
    expect(update).not.toHaveBeenCalled();
  });

  it("won't save on a held Enter's repeats, only on a fresh press", async () => {
    const { confirm } = await openReview();
    const held = createEvent.keyDown(confirm, { key: "Enter", repeat: true });
    fireEvent(confirm, held);
    expect(held.defaultPrevented).toBe(true);
    const fresh = createEvent.keyDown(confirm, { key: "Enter" });
    fireEvent(confirm, fresh);
    expect(fresh.defaultPrevented).toBe(false);
  });
});
