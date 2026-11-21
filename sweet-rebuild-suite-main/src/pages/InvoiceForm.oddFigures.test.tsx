/**
 * Odd figures typed on the bill form (the breaker walkthrough). A zero quantity reached the review as a ₹0.00 line,
 * and the server refused it in words about figures nobody typed, as the page sent 1 for the 0 (W-13).
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";

const { update, toast, stored } = vi.hoisted(() => ({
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
  useInvoices: () => ({ create: vi.fn(), update }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", address: "Udaipur", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({
  default: {
    get: vi.fn((url: string) => Promise.resolve({ data: url.startsWith("invoices/9/") ? stored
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

beforeEach(() => { update.mockClear(); toast.mockClear(); });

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

describe("a minus typed in the bill form's quantity (W-14)", () => {
  // "-2" became 2 without a word: a line meant to take goods off added them.
  it("is still refused, and says so: goods that came back go on a credit note", async () => {
    await renderEdit();
    fireEvent.change(qtyBox(), { target: { value: "-2" } });
    expect(qtyBox()).toHaveValue("10");
    expect(screen.getByText("Line 1 quantity: A quantity can't be below 0. Goods that came back go on a credit note."))
      .toHaveAttribute("role", "alert");
    // The next figure typed there ends the word.
    fireEvent.change(qtyBox(), { target: { value: "2" } });
    expect(qtyBox()).toHaveValue("2");
    expect(screen.queryByText(/can't be below 0/)).toBeNull();
  });

  it("in a rate, too", async () => {
    await renderEdit();
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "-6500" } });
    expect(screen.getByText("Line 1 rate: A rate can't be below 0.")).toHaveAttribute("role", "alert");
  });
});
