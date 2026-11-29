/**
 * The bill form refuses a bill something is filed against (C1, I1), as it refuses a settled challan: one with credit
 * notes, or one that billed challan pieces. The server refuses the same edits with a 409 `bill_locked`, whose words
 * the form shows when it comes anyway (a note made while the form was open).
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";
import { renderAt } from "@/test/renderRoutes";

const { bill, update, toast } = vi.hoisted(() => ({
  bill: { documents: { credit_notes: [], challans: [] } as Record<string, unknown[]> },
  update: vi.fn(),
  toast: vi.fn(),
}));
const stored = () => ({
  id: 304, business: 1, customer: 5, business_name: "KIRAN GOLD HOUSE", customer_name: "LOCAL BUYER", invoice_number: "304",
  invoice_date: "2026-11-12", type_of_invoice: "outward", payment_mode: "cash", place_of_supply: "08", round_off: "0.000",
  party_name: "LOCAL BUYER", party_address: "", party_gstin: "", party_state: "RAJASTHAN",
  line_items: [{ id: 41, product_name: "Gold Ornaments 22K", hsn_code: "711319", gst_tax_rate: "0.0300", quantity: "10.000",
    rate: "6000.000", amount: "61800.000", cgst: "900.000", sgst: "900.000", igst: "0.000", unit: "gms" }],
  documents: bill.documents,
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create: vi.fn(), update }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => Promise.resolve({
      data: url === "invoices/304/" ? stored() : url.startsWith("invoices/check_duplicate/") ? { exists: false } : [],
    }),
    post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn(),
  },
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true }) }));

afterEach(() => {
  bill.documents = { credit_notes: [], challans: [] };
  update.mockReset();
  toast.mockClear();
});

const renderEdit = () => renderAt("/billing/invoice/edit/:id", <InvoiceForm mode="edit" />, "/billing/invoice/edit/304");

describe("the bill form on a locked bill (C1, I1)", () => {
  it("refuses a bill with credit notes, naming them, and opens no form", async () => {
    bill.documents = { credit_notes: [{ id: 1, note_number: "CN/2026-27/1" }], challans: [] };
    renderEdit();
    const card = await screen.findByRole("alert");
    expect(card).toHaveTextContent("This bill can't be changed.");
    expect(card).toHaveTextContent("Credit note CN/2026-27/1 is filed against this bill, so its lines, party, firm, type and date can't change.");
    expect(within(card).getByRole("link", { name: "CN/2026-27/1" })).toHaveAttribute("href", "/billing/credit-note/1");
    expect(within(card).getByRole("link", { name: "Back to the bill" })).toHaveAttribute("href", "/billing/invoice/304");
    expect(screen.queryByLabelText("Invoice Number")).toBeNull();
    expect(screen.queryByRole("button", { name: /Update Invoice/ })).toBeNull();
  });

  it("refuses a bill that billed challan pieces, naming the challan", async () => {
    bill.documents = { credit_notes: [], challans: [{ id: 14, challan_number: "DC/2026-27/14" }] };
    renderEdit();
    const card = await screen.findByRole("alert");
    expect(card).toHaveTextContent("This bill billed pieces of challan DC/2026-27/14. To change it, delete the bill (its pieces go back with the buyer) and bill them again from the challan.");
    expect(within(card).getByRole("link", { name: "DC/2026-27/14" })).toHaveAttribute("href", "/billing/challan/14");
  });

  it("opens a bill nothing is filed against", async () => {
    renderEdit();
    await waitFor(() => expect(screen.getByLabelText("Invoice Number")).toHaveValue("304"));
    expect(screen.queryByText("This bill can't be changed.")).toBeNull();
  });

  it("shows the server's words when its save is refused as locked", async () => {
    const detail = "Bill 304 has credit note CN/2026-27/1 against it: delete its credit notes first.";
    update.mockRejectedValue({ response: { status: 409, data: { error: "bill_locked", detail, credit_notes: [{ id: 1, note_number: "CN/2026-27/1" }], challans: [] } } });
    renderEdit();
    await waitFor(() => expect(screen.getByLabelText("Invoice Number")).toHaveValue("304"));
    fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: detail, variant: "destructive" })));
  });
});
