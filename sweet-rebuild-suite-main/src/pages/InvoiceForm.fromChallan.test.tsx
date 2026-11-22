/**
 * A bill for a challan's kept pieces (brief A §2): the challan's page opens the bill form with
 * state.fromChallan = { challanId, challanNumber, lines: [{ id, quantity }] }. The form holds the challan's firm, party
 * and place of supply and a line per kept piece; Create sends the pieces still on the form, at their quantity then,
 * so the server marks them billed in the bill's own transaction.
 */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";
import { renderAt } from "@/test/renderRoutes";
import { todayLocal } from "@/utils/localDate";

const { get, create, toast } = vi.hoisted(() => {
  const piece = (id: number, name: string, quantity: string, rate: string) => ({
    id, product_name: name, hsn_code: "711319", unit: "gms", gst_tax_rate: "0.0300", quantity, rate,
    cgst: "0", sgst: "0", igst: "0", amount: "0", taxable: "0", position: id, state: "with_buyer", invoice: null,
    invoice_number: "", invoice_date: null, returned_on: null,
  });
  const challan = {
    id: 12, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 6, party_name: "MEHTA JEWELS", party_address: "Jaipur",
    party_gstin: "27AAACM1234A1Z5", party_state: "MAHARASHTRA", place_of_supply: "27", challan_number: "DC/2026-27/14",
    challan_date: "2026-11-18", note: "", pieces: 3, with_buyer: 3, value: "0", value_with_buyer: "0", status: "open",
    due_date: "2027-05-18", created_by_name: "Kiran", created_at: "", updated_at: "",
    lines: [
      piece(101, "Gold necklace 22K", "24.180", "7400.000"),
      piece(102, "Gold bangles 22K (pair)", "20.800", "7400.000"),
      piece(103, "Diamond ring 18K", "4.020", "15525.000"),
    ],
  };
  return {
    toast: vi.fn(),
    create: vi.fn(),
    get: vi.fn((url: string) => {
      const path = url.split("?")[0];
      if (path === "delivery-challans/12/") return Promise.resolve({ data: challan });
      if (path === "invoices/next_invoice_number/") return Promise.resolve({ data: { next_invoice_number: "KGH/2026-27/22" } });
      if (path === "invoices/check_duplicate/") return Promise.resolve({ data: { exists: false } });
      return Promise.resolve({ data: [] });
    }),
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "6", name: "MEHTA JEWELS", gst_number: "27AAACM1234A1Z5", state_name: "MAHARASHTRA" }] }),
  useProducts: () => ({ items: [] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

afterEach(() => {
  // The forms go first: a form going writes its copy (CHECK-2's fixes, DESIGN.md §3.2), which mustn't reach the next test.
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  get.mockClear();
  create.mockReset();
  toast.mockClear();
});

const fromChallan = {
  challanId: 12, challanNumber: "DC/2026-27/14",
  // The whole necklace, and half of the bangles; the ring stays with the buyer.
  lines: [{ id: 101, quantity: "24.180" }, { id: 102, quantity: "10.400" }],
};
function renderFromChallan() {
  return renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, { pathname: "/billing/invoice/add", state: { fromChallan } });
}
const qty = (line: number) => screen.getByRole("textbox", { name: `Quantity, line ${line}` }) as HTMLInputElement;
async function confirm() {
  await waitFor(() => expect(screen.getByLabelText("Invoice Number")).toHaveValue("KGH/2026-27/22"));
  fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
  fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
}

describe("a bill made from a challan's kept pieces", () => {
  it("holds the challan's firm, party and place, and a line per kept piece at the weight kept", async () => {
    renderFromChallan();
    expect(await screen.findByText(/Billing 2 pieces from challan/)).toHaveTextContent("Billing 2 pieces from challan DC/2026-27/14");
    expect(screen.getByRole("link", { name: "DC/2026-27/14" })).toHaveAttribute("href", "/billing/challan/12");
    expect(screen.getByRole("button", { name: "Business: KIRAN GOLD HOUSE" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Customer: MEHTA JEWELS" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Product, line 1: Gold necklace 22K" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Product, line 2: Gold bangles 22K (pair)" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Quantity, line 3" })).toBeNull();
    expect([qty(1).value, qty(2).value]).toEqual(["24.18", "10.4"]);
    expect(screen.getByRole("textbox", { name: "Rate, line 2" })).toHaveValue("7400");
    // Sent to Maharashtra from Rajasthan: IGST, as the challan's place of supply says.
    // Waited for: the badge follows the place once the firm's State is read, which a loaded machine reaches later.
    await waitFor(() => expect(screen.getAllByText("Inter-state · IGST").length).toBeGreaterThan(0));
    // Today's date and the bill's own number, as for any bill.
    await waitFor(() => expect(screen.getByLabelText("Invoice Number")).toHaveValue("KGH/2026-27/22"));
    expect(screen.getByLabelText("Date")).toHaveValue(todayLocal());
  });

  it("works its money out as for a typed line", async () => {
    renderFromChallan();
    await screen.findByText(/Billing 2 pieces/);
    await waitFor(() => expect(screen.getByLabelText("Invoice Number")).toHaveValue("KGH/2026-27/22"));
    // 10.4 g x 7,400 = 76,960 taxable; 3% IGST 2,308.80.
    const review = async () => {
      fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
      return screen.findByRole("dialog", { name: "Review invoice before saving" });
    };
    expect(within(await review()).getByText(/10\.4 gms × /)).toHaveTextContent("= ₹76,960.00 · +3% GST ₹2,308.80");
  });

  it("sends the pieces still on the form, at their quantity now", async () => {
    create.mockResolvedValue({ id: 50 });
    renderFromChallan();
    await screen.findByText(/Billing 2 pieces/);
    await waitFor(() => expect(screen.getByLabelText("Invoice Number")).toHaveValue("KGH/2026-27/22"));
    fireEvent.click(screen.getByRole("button", { name: "Remove line 2" }));
    fireEvent.change(qty(1), { target: { value: "20" } });
    expect(screen.getByText(/Billing 1 piece from challan/)).toBeInTheDocument();
    await confirm();
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toEqual(expect.objectContaining({ challanLines: [{ id: 101, quantity: "20" }], type: "OUTWARD" }));
    expect(await screen.findByText("Landed on /billing/invoice/list")).toBeInTheDocument();
  });

  it("shows a piece taken meanwhile in the server's words, and keeps the form", async () => {
    const detail = '"Gold necklace 22K" on challan DC/2026-27/14 is already billed or came back. Reload the challan.';
    create.mockRejectedValue({ response: { status: 409, data: { error: "challan_piece_taken", detail } } });
    renderFromChallan();
    await screen.findByText(/Billing 2 pieces/);
    await confirm();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: detail, variant: "destructive" })));
    expect(screen.queryByText(/Landed on/)).toBeNull();
    expect(qty(1)).toHaveValue("24.18");
  });

  it("shows a refused piece's reason without the field's name", async () => {
    const said = "The bill can't be dated before challan DC/2026-27/14 (18 Nov 2026).";
    create.mockRejectedValue({ response: { status: 400, data: { challan_lines: [said] } } });
    renderFromChallan();
    await screen.findByText(/Billing 2 pieces/);
    await confirm();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: said })));
    expect(screen.queryByText(/Landed on/)).toBeNull();
  });

  it("isn't put aside for an older unsaved bill on this device", async () => {
    localStorage.setItem("gst_invoice_draft", JSON.stringify({ form: { businessId: "1", customerId: "6" }, items: [] }));
    renderFromChallan();
    await screen.findByText(/Billing 2 pieces/);
    expect(screen.queryByText(/You have an unsaved draft/)).toBeNull();
  });
});
