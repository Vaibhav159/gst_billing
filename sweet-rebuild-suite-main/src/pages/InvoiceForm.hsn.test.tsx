/**
 * The bill form names an item whose HSN code GSTR-1 won't take (C-19): a code that isn't 4, 6 or 8 digits went into
 * the portal file unremarked. A line keeps the code it was saved with, so the warning says to pick the product again
 * once its code is corrected in Products. Like the other tax warnings, it never stops the save.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";

const { update, stored } = vi.hoisted(() => ({
  update: vi.fn().mockResolvedValue({}),
  // Saved with Silver Chain's old code, 71131; Products holds the corrected 711311 now.
  stored: {
    id: 9, business: 1, customer: 5, invoice_number: "HS-1", invoice_date: "2026-10-12",
    type_of_invoice: "outward", payment_mode: "bank", is_igst_applicable: false, financial_year: "2026-27",
    customer_name: "LOCAL BUYER", business_name: "KIRAN GOLD HOUSE",
    line_items: [{
      id: 7, product_name: "Silver Chain", hsn_code: "71131", gst_tax_rate: "0.03", quantity: "100.000",
      rate: "100.000", amount: "10000.000", cgst: "150.000", sgst: "150.000", igst: "0.000", unit: "gms",
    }],
  },
}));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create: vi.fn(), update }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", address: "Udaipur", pan_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [{ id: "7", name: "Silver Chain", hsn: "711311", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));

vi.mock("@/utils/api", () => ({
  default: {
    get: vi.fn((url: string) => Promise.resolve({ data: url.startsWith("invoices/9/") ? stored : url.startsWith("filed-periods") ? [] : {} })),
    post: vi.fn(),
  },
}));

function renderEdit() {
  return renderAt("/billing/invoice/edit/:id", <InvoiceForm mode="edit" />, "/billing/invoice/edit/9");
}

describe("InvoiceForm's HSN warning (C-19)", () => {
  it("names the item, and says how to correct it", async () => {
    renderEdit();
    const panel = await screen.findByRole("note", { name: "Tax warnings" });
    expect(within(panel).getByText("The items' HSN codes")).toBeInTheDocument();
    expect(within(panel).getByText("GSTR-1 takes HSN codes of 4, 6 or 8 digits: Silver Chain has 71131. "
      + "Correct it in Products, then pick the product again on this bill.")).toBeInTheDocument();
  });

  it("goes once the product is picked again with its corrected code", async () => {
    renderEdit();
    await screen.findByRole("note", { name: "Tax warnings" });
    fireEvent.click(screen.getByRole("button", { name: "Product, line 1: Silver Chain" }));
    fireEvent.click(screen.getByText("711311"));
    await waitFor(() => expect(screen.queryByRole("note", { name: "Tax warnings" })).toBeNull());
  });

  it("never stops the save", async () => {
    renderEdit();
    await screen.findByRole("note", { name: "Tax warnings" });
    fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
    const sheet = await screen.findByRole("dialog", { name: "Review invoice before saving" });
    expect(within(sheet).getByText("The items' HSN codes")).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(update).toHaveBeenCalled());
  });
});
