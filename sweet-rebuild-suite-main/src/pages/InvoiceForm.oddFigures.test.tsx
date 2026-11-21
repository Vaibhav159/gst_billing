/**
 * Odd figures typed on the bill form (the breaker walkthrough). A zero quantity reached the review as a ₹0.00 line,
 * and the server refused it in words about figures nobody typed, as the page sent 1 for the 0 (W-13). A minus typed
 * in Qty or Rate was dropped without a word (W-14).
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";

const { create, update, toast, stored } = vi.hoisted(() => ({
  create: vi.fn().mockResolvedValue({ id: 50 }),
  update: vi.fn().mockResolvedValue({}),
  toast: vi.fn(),
  stored: {
    id: 9, business: 1, customer: 5, invoice_number: "OF-1", invoice_date: "2026-11-21", type_of_invoice: "outward",
    payment_mode: "bank", is_igst_applicable: false, customer_name: "LOCAL BUYER", business_name: "KIRAN GOLD HOUSE",
    line_items: [{
      id: 7, product_name: "Gold Ornaments 22K", hsn_code: "711319", gst_tax_rate: "0.03", quantity: "10.000",
      rate: "6500.000", amount: "66950.000", cgst: "975.000", sgst: "975.000", igst: "0.000", unit: "gms",
    }],
  },
}));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", address: "Udaipur", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({
  default: {
    get: vi.fn((url: string) => Promise.resolve({ data: url.startsWith("invoices/9/") ? stored
      : url.startsWith("invoices/next_invoice_number") ? { next_invoice_number: "21" }
      : url.startsWith("invoices/check_duplicate") ? { exists: false } : [] })),
    post: vi.fn(),
  },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const qtyBox = () => screen.getByRole("textbox", { name: "Quantity, line 1" });
async function renderEdit() {
  renderAt("/billing/invoice/edit/:id", <InvoiceForm mode="edit" />, "/billing/invoice/edit/9");
  await waitFor(() => expect(screen.getByDisplayValue("OF-1")).toBeInTheDocument());
}
const pressUpdate = () => fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);

beforeEach(() => { create.mockClear(); update.mockClear(); toast.mockClear(); localStorage.clear(); });

describe("a zero quantity on the bill form (W-13)", () => {
  it("is refused before the review, in words naming the line", async () => {
    await renderEdit();
    for (const zero of ["0", "0.000", "."]) {
      toast.mockClear();
      fireEvent.change(qtyBox(), { target: { value: zero } });
      pressUpdate();
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
        title: "Check the figures",
        description: "Line 1 (Gold Ornaments 22K): the quantity is 0. Type the weight or count, or remove the line.",
      })));
      expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull();
    }
    expect(update).not.toHaveBeenCalled();
  });

  it("goes on to the review once a quantity is typed", async () => {
    await renderEdit();
    fireEvent.change(qtyBox(), { target: { value: "0" } });
    fireEvent.change(qtyBox(), { target: { value: "0.5" } });
    pressUpdate();
    expect(await screen.findByRole("dialog", { name: "Review invoice before saving" })).toBeInTheDocument();
  });

  it("takes a blank quantity as the 1 it shows, as before", async () => {
    await renderEdit();
    fireEvent.change(qtyBox(), { target: { value: "" } });
    pressUpdate();
    expect(await screen.findByRole("dialog", { name: "Review invoice before saving" })).toBeInTheDocument();
  });
});

describe("a minus typed in the bill form's Qty or Rate (W-14, review R2-1)", () => {
  // "-2" became 2 without a word: a line meant to take goods off added them. Refused at the "-" with words that went at
  // the very next key, "-2" typed key by key still ended as 2, or 102 on an edit's 10. What was typed now stays in the
  // box, flagged as a comma-decimal is, and Create is refused naming the line.
  const QTY_WORDS = "A quantity can't be below 0. Goods that came back go on a credit note.";
  const RATE_WORDS = "A rate can't be below 0.";
  const rateBox = () => screen.getByRole("textbox", { name: "Rate, line 1" });
  /** Types `keys` one key at a time, each a change of the box's value plus that key; `over`: all of it selected first. */
  const typeKeys = (box: () => HTMLElement, keys: string, over = false) => [...keys].forEach((key, i) => {
    fireEvent.change(box(), { target: { value: (over && i === 0 ? "" : (box() as HTMLInputElement).value) + key } });
  });
  const flagged = (box: () => HTMLElement, value: string, words: string) => {
    expect(box()).toHaveValue(value);
    expect(box()).toHaveAttribute("aria-invalid", "true");
    expect(box()).toHaveClass("border-destructive/60");
    expect(screen.getByText(words)).toHaveAttribute("role", "alert");
  };
  const renderNew = async (duplicateFrom?: Record<string, unknown>) => {
    renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, { pathname: "/billing/invoice/add", state: duplicateFrom && { duplicateFrom } });
    await screen.findByRole("textbox", { name: "Quantity, line 1" });
  };
  // The same 10 g of gold, copied from an earlier bill: a new bill with everything Create asks for.
  const copied = {
    businessId: "1", customerId: "5", type: "OUTWARD", paymentMode: "",
    items: [{ productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: 10, rate: 6500, amount: 66950, cgst: 975, sgst: 975, unit: "gms" }],
  };

  it("stays in a new bill's empty box as typed, red, with the words under the lines", async () => {
    await renderNew();
    expect(qtyBox()).toHaveValue("");
    typeKeys(qtyBox, "-2");
    flagged(qtyBox, "-2", `Line 1 quantity "-2": ${QTY_WORDS}`);
    typeKeys(rateBox, "-6500");
    flagged(rateBox, "-6500", `Line 1 rate "-6500": ${RATE_WORDS}`);
    // Both still said, the quantity's no longer gone at the next key.
    expect(screen.getByText(`Line 1 quantity "-2": ${QTY_WORDS}`)).toBeInTheDocument();
  });

  it("stays in an edit's box holding 10, typed over or on its end", async () => {
    await renderEdit();
    expect(qtyBox()).toHaveValue("10");
    typeKeys(qtyBox, "-2", true);
    flagged(qtyBox, "-2", `Line 1 quantity "-2": ${QTY_WORDS}`);
    fireEvent.change(qtyBox(), { target: { value: "10" } });
    expect(screen.queryByText(/can't be below 0/)).toBeNull();
    // Typed on the end of the 10, it was 102: ten times the weight.
    typeKeys(qtyBox, "-2");
    flagged(qtyBox, "10-2", `Line 1 quantity "10-2": ${QTY_WORDS}`);

    expect(rateBox()).toHaveValue("6500");
    typeKeys(rateBox, "-6500", true);
    flagged(rateBox, "-6500", `Line 1 rate "-6500": ${RATE_WORDS}`);
  });

  it("is refused at Create, naming the line, and nothing reaches the review or the server", async () => {
    await renderEdit();
    typeKeys(qtyBox, "-2", true);
    pressUpdate();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Check the figures", description: `Line 1 quantity "-2": ${QTY_WORDS}`,
    })));
    expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull();

    fireEvent.change(qtyBox(), { target: { value: "10" } });
    toast.mockClear();
    typeKeys(rateBox, "-6500", true);
    pressUpdate();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Check the figures", description: `Line 1 rate "-6500": ${RATE_WORDS}`,
    })));
    expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull();
    expect(update).not.toHaveBeenCalled();
  });

  it("is refused at Create on a new bill too, its box emptied and typed again", async () => {
    await renderNew(copied);
    await waitFor(() => expect(qtyBox()).toHaveValue("10"));
    fireEvent.change(qtyBox(), { target: { value: "" } });
    typeKeys(qtyBox, "-2");
    flagged(qtyBox, "-2", `Line 1 quantity "-2": ${QTY_WORDS}`);
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Check the figures", description: `Line 1 quantity "-2": ${QTY_WORDS}`,
    })));
    expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("goes on to the review once the minus is taken out", async () => {
    await renderEdit();
    typeKeys(qtyBox, "-2", true);
    fireEvent.change(qtyBox(), { target: { value: "2" } });
    expect(qtyBox()).not.toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByText(/can't be below 0/)).toBeNull();
    pressUpdate();
    expect(await screen.findByRole("dialog", { name: "Review invoice before saving" })).toBeInTheDocument();
  });
});
