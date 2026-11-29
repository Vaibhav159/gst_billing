/**
 * PR 3's "Save & next bill" (B-21) beside this branch's ways into the bill form. The next bill keeps the firm, date,
 * type and payment, and starts the rest fresh, so it must not carry what the bill just made was made from:
 * - from a saved draft: not the same draft_id (the server removed it with the bill: a 409 draft_gone), nor the draft's
 *   notices ("Draft saved by…", or "changed meanwhile" with a Reload of a draft that is gone);
 * - from a challan's kept pieces: no challan_lines, no "Billing n pieces from challan…", and no challan in the
 *   device's autosave of the next bill.
 * A challan and a practice bill have no Save & next bill: a challan opens its own page once saved, and a practice
 * bill its print (the simpler of the two rights; the challan's is in InvoiceForm.challan.test.tsx).
 */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderAt, renderRoutes } from "@/test/renderRoutes";

const { get, patch, create } = vi.hoisted(() => {
  const piece = (id: number, name: string, quantity: string) => ({
    id, product_name: name, hsn_code: "711319", unit: "gms", gst_tax_rate: "0.0300", quantity, rate: "7400.000",
    cgst: "0", sgst: "0", igst: "0", amount: "0", taxable: "0", position: id, state: "with_buyer", invoice: null,
    invoice_number: "", invoice_date: null, returned_on: null,
  });
  const challan = {
    id: 12, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, party_name: "LOCAL BUYER", party_address: "",
    party_gstin: "", party_state: "RAJASTHAN", place_of_supply: "08", challan_number: "DC/2026-27/14", challan_date: "2026-11-18",
    note: "", pieces: 2, with_buyer: 2, value: "0", value_with_buyer: "0", status: "open", due_date: "2027-05-18",
    created_by_name: "Kiran", created_at: "", updated_at: "",
    lines: [piece(101, "Gold necklace 22K", "24.180"), piece(102, "Gold bangles 22K (pair)", "20.800")],
  };
  const draft = {
    id: 3, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, label: "LOCAL BUYER", invoice_number: "",
    invoice_date: "2026-11-16", total: "61800.00", version: 2, intent_key: "0b6f3c1e-3333-4333-8333-333333333333",
    created_by_name: "Kiran", updated_by_name: "Kiran", created_at: "2026-11-18T10:10:00Z", updated_at: "2026-11-18T10:10:00Z",
    data: {
      form: { businessId: "1", customerId: "5", invoiceNumber: "", date: "2026-11-16", type: "OUTWARD", paymentMode: "cash", isIGST: false, placeOfSupply: "08" },
      items: [{ _key: "k1", productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
      numberTyped: false,
    },
  };
  let next = 22;
  return {
    patch: vi.fn(),
    create: vi.fn(async (_invoice: Record<string, unknown>) => { next += 1; return { id: 50 + next }; }),
    get: vi.fn((url: string) => {
      const path = url.split("?")[0];
      if (path === "invoices/next_invoice_number/") return Promise.resolve({ data: { next_invoice_number: `KGH/2026-27/${next}` } });
      if (path === "invoices/check_duplicate/") return Promise.resolve({ data: { exists: false } });
      if (path === "delivery-challans/12/") return Promise.resolve({ data: challan });
      if (path === "bill-drafts/3/") return Promise.resolve({ data: draft });
      if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
      return Promise.resolve({ data: [] });
    }),
  };
});
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: "editor" } }) }));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [
    { id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" },
    { id: "6", name: "KAVITA JOSHI", gst_number: "", state_name: "RAJASTHAN" },
  ] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn(), patch, put: vi.fn(), delete: vi.fn() } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import InvoiceForm from "./InvoiceForm";
import { deviceCopy } from "@/test/deviceCopies";

afterEach(() => { cleanup(); localStorage.clear(); create.mockClear(); get.mockClear(); patch.mockReset(); });

const numberBox = () => screen.getByLabelText("Invoice Number") as HTMLInputElement;
const pick = (picker: string, text: string) => { fireEvent.click(screen.getByRole("button", { name: picker })); fireEvent.click(screen.getByText(text)); };
async function saveAndNext(times: number) {
  await waitFor(() => expect(numberBox().value).toMatch(/^KGH\/2026-27\/\d+$/));
  fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Save & next bill" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(times));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull());
}
/** The next bill: another buyer and a line typed. */
function fillNext() {
  pick("Customer: Search Customer", "KAVITA JOSHI");
  pick("Product, line 1: Search Product", "Gold Ornaments 22K");
  fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "2" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "5000" } });
}

describe("Save & next bill after a bill from a saved draft", () => {
  const openDraft = () => renderRoutes([{ path: "/billing/invoice/add", element: <InvoiceForm mode="create" /> }], ["/billing/invoice/add?draft=3"]);

  it("sends the draft with the first bill only, and the next shows no draft's notice nor keeps ?draft= in the address", async () => {
    const { router } = openDraft();
    expect(await screen.findByText(/Draft saved by/)).toBeInTheDocument();
    await saveAndNext(1);
    expect(create.mock.calls[0][0]).toEqual(expect.objectContaining({ draftId: 3 }));
    expect(screen.queryByText(/Draft saved by/)).toBeNull();
    expect(router.state.location.search).toBe("");
    fillNext();
    await saveAndNext(2);
    expect(create.mock.calls[1][0]).toEqual(expect.objectContaining({ customerId: "6", paymentMode: "cash" }));
    expect(create.mock.calls[1][0].draftId).toBeUndefined();
    // The first bill under the draft's key (contract §4); the next under a key of its own.
    expect(create.mock.calls[0][0].intentKey).toBe("0b6f3c1e-3333-4333-8333-333333333333");
    expect(create.mock.calls[1][0].intentKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(create.mock.calls[1][0].intentKey).not.toBe("0b6f3c1e-3333-4333-8333-333333333333");
  });

  it("drops a 'changed meanwhile' notice with the bill, so the next bill offers no Reload of a draft that is gone", async () => {
    // As the server says it since the root fix (S5): who, and the draft as it is now.
    patch.mockRejectedValueOnce({ response: { status: 409, data: { error: "draft_changed", detail: "Raju saved this draft at 3:52 pm, 18 Nov, after it was opened here.", version: 3,
      draft: { id: 3, version: 3, label: "LOCAL BUYER", customer: 5, invoice_date: "2026-11-16", total: "61800.00", updated_by_name: "Raju", updated_at: "2026-11-18T10:22:00Z" } } } });
    openDraft();
    await screen.findByText(/Draft saved by/);
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText(/Raju saved this draft/)).toBeInTheDocument();
    await saveAndNext(1);
    expect(screen.queryByText(/Raju saved this draft/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Reload it" })).toBeNull();
  });
});

describe("Save & next bill after a bill from a challan's kept pieces", () => {
  const fromChallan = { challanId: 12, challanNumber: "DC/2026-27/14", lines: [{ id: 101, quantity: "24.180" }, { id: 102, quantity: "10.400" }] };
  const openFromChallan = () => renderRoutes([{ path: "/billing/invoice/add", element: <InvoiceForm mode="create" /> }],
    [{ pathname: "/billing/invoice/add", state: { fromChallan } }]);

  it("sends the pieces with the first bill only; the next has no challan's notice, pieces or history entry", async () => {
    const { router } = openFromChallan();
    expect(await screen.findByText(/Billing 2 pieces from challan/)).toBeInTheDocument();
    await saveAndNext(1);
    expect(create.mock.calls[0][0]).toEqual(expect.objectContaining({ challanLines: [{ id: 101, quantity: "24.18" }, { id: 102, quantity: "10.4" }] }));
    expect(screen.queryByText(/from challan/)).toBeNull();
    expect(router.state.location.state).toBeNull();
    fillNext();
    await saveAndNext(2);
    expect(create.mock.calls[1][0]).toEqual(expect.objectContaining({ customerId: "6", challanLines: [] }));
    // A key of its own, not the bill just made's.
    expect(create.mock.calls[1][0].intentKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(create.mock.calls[1][0].intentKey).not.toBe(create.mock.calls[0][0].intentKey);
  });

  it("keeps no challan in the device's autosave of the next bill", async () => {
    openFromChallan();
    await screen.findByText(/Billing 2 pieces from challan/);
    await saveAndNext(1);
    fillNext();
    window.dispatchEvent(new Event("pagehide"));
    const kept = deviceCopy();
    expect(kept?.form).toEqual(expect.objectContaining({ customerId: "6" }));
    expect(kept.fromChallan).toBeUndefined();
  });
});

describe("Save & next bill on a practice bill", () => {
  it("isn't offered: a practice bill opens its print", async () => {
    localStorage.setItem("gst_last_user", "7");
    renderAt("/billing/practice", <InvoiceForm mode="create" kind="practice" />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Business: KIRAN GOLD HOUSE" })).toBeInTheDocument());
    pick("Customer: Search Customer", "LOCAL BUYER");
    pick("Product, line 1: Search Product", "Gold Ornaments 22K");
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Save practice bill/ })[0]);
    expect(await screen.findByRole("button", { name: /Confirm & Save/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save & next bill" })).toBeNull();
  });
});
