/**
 * Editing a bill keeps the money of the lines the edit leaves alone (review of B-12). A supplier's bill read with a
 * 4-decimal weight is stored at the bill's taxable, Rs 62,294.96, with its weight rounded to 10.124; the form worked
 * it out again as Rs 62,298.03, so changing only the payment mode moved the bill off the supplier's GSTR-1.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";
import { renderAt } from "@/test/renderRoutes";

const { update, stored } = vi.hoisted(() => ({
  update: vi.fn().mockResolvedValue({}),
  stored: {
    id: 21, business: 1, customer: 5, invoice_number: "SUP-77", invoice_date: "2026-09-14", type_of_invoice: "inward",
    payment_mode: "", is_igst_applicable: false, financial_year: "2026-27", customer_name: "LOCAL SUPPLIER",
    business_name: "KIRAN GOLD HOUSE",
    line_items: [{
      id: 7, product_name: "Gold", hsn_code: "711319", gst_tax_rate: "0.0300", quantity: "10.124",
      rate: "6153.500", amount: "64163.800", cgst: "934.420", sgst: "934.420", igst: "0.000", unit: "gms",
    }, {
      // Read from a file whose heads were kept: an odd paisa split.
      id: 8, product_name: "Silver", hsn_code: "711311", gst_tax_rate: "0.0300", quantity: "100.000",
      rate: "80.000", amount: "8240.000", cgst: "119.990", sgst: "120.010", igst: "0.000", unit: "gms",
    }],
  },
}));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create: vi.fn(), update }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL SUPPLIER", gst_number: "08AABCS1429B1Z5", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({
  default: {
    get: vi.fn((url: string) => Promise.resolve({ data: url.startsWith("invoices/21/") ? stored : url.startsWith("invoices/check_duplicate") ? { exists: false } : [] })),
    post: vi.fn(),
  },
}));

afterEach(() => update.mockClear());

async function openPurchase() {
  renderAt("/billing/invoice/edit/:id", <InvoiceForm mode="edit" />, "/billing/invoice/edit/21");
  await waitFor(() => expect(screen.getByDisplayValue("SUP-77")).toBeInTheDocument());
}

describe("editing a bill whose stored line came from a document", () => {
  it("reviews and saves the stored money when only the payment changes", async () => {
    await openPurchase();
    fireEvent.change(screen.getByDisplayValue("— Not recorded"), { target: { value: "bank" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
    const sheet = await screen.findByRole("dialog", { name: "Review invoice before saving" });
    expect(within(sheet).getByText("Grand Total").nextSibling).toHaveTextContent("₹72,403.80");
    // The review's heads are the ones saved: the odd split, to the paisa.
    expect(within(sheet).getByText("CGST").nextSibling).toHaveTextContent("₹1,054.41");
    expect(within(sheet).getByText("SGST").nextSibling).toHaveTextContent("₹1,054.43");
    fireEvent.click(within(sheet).getByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1].items[0]).toEqual(expect.objectContaining({
      amount: 64163.8, cgst: 934.42, sgst: 934.42, storedLineId: "7",
    }));
  });

  it("works a line out again once its weight is changed", async () => {
    await openPurchase();
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10.125" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    const line = update.mock.calls[0][1].items[0];
    expect(line.amount).toBe(64173.32);
    expect(line).not.toHaveProperty("storedLineId");
  });
});
