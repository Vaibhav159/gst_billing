/**
 * Where an edit goes after Save or Cancel (C-24, review S-6). A purchase's own page has Edit now, to the bill form, and
 * both Save and Cancel landed on the Invoices list, not back on the purchase. An edit opened from there goes back
 * there; any other edit, a sale's included, lands on the list as before.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";
import { renderAt } from "@/test/renderRoutes";

const { update, stored, phone } = vi.hoisted(() => ({
  phone: { on: false },
  update: vi.fn().mockResolvedValue({}),
  stored: {
    id: 21, business: 1, customer: 5, invoice_number: "SUP-77", invoice_date: "2026-09-14", type_of_invoice: "inward",
    payment_mode: "", is_igst_applicable: false, financial_year: "2026-27", customer_name: "LOCAL SUPPLIER",
    business_name: "KIRAN GOLD HOUSE",
    line_items: [{
      id: 7, product_name: "Gold", hsn_code: "711319", gst_tax_rate: "0.0300", quantity: "10.000",
      rate: "6000.000", amount: "61800.000", cgst: "900.000", sgst: "900.000", igst: "0.000", unit: "gms",
    }],
  },
}));

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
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

afterEach(() => { update.mockClear(); stored.type_of_invoice = "inward"; phone.on = false; });

// The purchase page's Edit says where it was opened from; any other way in doesn't.
async function openEdit(fromPurchase: boolean) {
  const entry = { pathname: "/billing/invoice/edit/21", state: fromPurchase ? { fromPurchase: true } : undefined };
  renderAt("/billing/invoice/edit/:id", <InvoiceForm mode="edit" />, entry);
  await waitFor(() => expect(screen.getByDisplayValue("SUP-77")).toBeInTheDocument());
}

async function save() {
  fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
  fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
  await waitFor(() => expect(update).toHaveBeenCalled());
}

describe("an edit opened from a purchase's own page (C-24, review S-6)", () => {
  it("goes back to that page after a save", async () => {
    await openEdit(true);
    await save();
    expect(await screen.findByText("Landed on /billing/inward-bills/21")).toBeInTheDocument();
  });

  it("goes back to that page on Cancel", async () => {
    await openEdit(true);
    fireEvent.click(screen.getAllByRole("button", { name: /Cancel/ })[0]);
    expect(await screen.findByText("Landed on /billing/inward-bills/21")).toBeInTheDocument();
  });

  // A phone has its own bar, with its own Cancel: sent to the Invoices list, it passed every test (review of C-24, F4).
  it("goes back to that page on the phone's Cancel too", async () => {
    phone.on = true;
    await openEdit(true);
    fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
    expect(await screen.findByText("Landed on /billing/inward-bills/21")).toBeInTheDocument();
  });

  it("lands on the Invoices list once the save has made it a sale, which that page doesn't show", async () => {
    await openEdit(true);
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "OUTWARD" } });
    await save();
    expect(await screen.findByText("Landed on /billing/invoice/list")).toBeInTheDocument();
  });
});

describe("any other edit", () => {
  it("of a sale lands on the Invoices list after a save, as before", async () => {
    stored.type_of_invoice = "outward";
    await openEdit(false);
    await save();
    expect(await screen.findByText("Landed on /billing/invoice/list")).toBeInTheDocument();
  });

  it("of a purchase opened from the Invoices list goes back to the list on Cancel", async () => {
    await openEdit(false);
    fireEvent.click(screen.getAllByRole("button", { name: /Cancel/ })[0]);
    expect(await screen.findByText("Landed on /billing/invoice/list")).toBeInTheDocument();
  });
});
