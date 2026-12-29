/**
 * IGST or CGST + SGST while editing a saved bill (B-18). The server works the heads out again on every save, from the
 * buyer's and firm's States, but the edit form kept the stored direction: a bill moved to a Kerala buyer showed
 * CGST + SGST in its review and was saved as IGST.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";

const { update, createCustomer, stored, data } = vi.hoisted(() => {
  const firms = [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }];
  const local = { id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" };
  const kerala = { id: "6", name: "KERALA BUYER", gst_number: "", state_name: "KERALA" };
  return {
    update: vi.fn().mockResolvedValue({}),
    createCustomer: vi.fn().mockResolvedValue({
      id: 8, name: "NEW KERALA BUYER", gst_number: "", pan_number: "", address: "Kochi", state_name: "KERALA", mobile_number: "",
    }),
    // 10 g at Rs 6,000 and 3%, to LOCAL BUYER: CGST and SGST Rs 900 each.
    stored: {
      id: 9, business: 1, customer: 5, invoice_number: "D-1", invoice_date: "2026-09-14", type_of_invoice: "outward",
      payment_mode: "", is_igst_applicable: false, financial_year: "2026-27", customer_name: "LOCAL BUYER",
      business_name: "KIRAN GOLD HOUSE",
      line_items: [{
        id: 7, product_name: "Gold Ornaments 22K", hsn_code: "711319", gst_tax_rate: "0.03", quantity: "10.000",
        rate: "6000.000", amount: "61800.000", cgst: "900.000", sgst: "900.000", igst: "0.000", unit: "gms",
      }],
    } as Record<string, unknown>,
    // What the page has loaded; a test may leave the bill's buyer out.
    data: { firms, customers: [local, kerala] as { id: string; name: string; gst_number: string; state_name: string }[], local, kerala },
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create: vi.fn(), update }),
  useBusinesses: () => ({ items: data.firms }),
  useCustomers: () => ({ items: data.customers, create: createCustomer }),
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
  update.mockClear();
  data.customers = [data.local, data.kerala];
  Object.assign(stored, { customer: 5, customer_name: "LOCAL BUYER", is_igst_applicable: false, type_of_invoice: "outward" });
  for (const field of ["party_name", "party_address", "party_gstin", "party_state"]) delete stored[field];
});

async function renderEdit() {
  renderAt("/billing/invoice/edit/:id", <InvoiceForm mode="edit" />, "/billing/invoice/edit/9");
  await waitFor(() => expect(screen.getByDisplayValue("D-1")).toBeInTheDocument());
}

const openReview = async () => {
  fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
  return screen.findByRole("dialog", { name: "Review invoice before saving" });
};
const heads = (sheet: HTMLElement) => ["IGST", "CGST", "SGST"].filter((h) => within(sheet).queryByText(h) !== null);

// Goods sent to a buyer in another State are IGST; a walk-in from there buys at the counter, CGST + SGST (B-05).
const sentToKerala = () => fireEvent.click(screen.getByRole("radio", { name: "Sent to the buyer · Kerala (32)" }));

describe("editing a saved bill's buyer", () => {
  it("switches to IGST for goods sent to a buyer in another State, and saves what the review shows", async () => {
    await renderEdit();
    fireEvent.click(screen.getByRole("button", { name: "Customer: LOCAL BUYER" }));
    fireEvent.click(screen.getByText("KERALA BUYER"));
    sentToKerala();
    const sheet = await openReview();
    expect(heads(sheet)).toEqual(["IGST"]);
    fireEvent.click(within(sheet).getByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1]).toEqual(expect.objectContaining({
      isIGST: true, placeOfSupply: "32", items: [expect.objectContaining({ igst: 1800, cgst: 0, sgst: 0 })],
    }));
  });

  it("starts a walk-in from another State at the counter, CGST + SGST", async () => {
    await renderEdit();
    fireEvent.click(screen.getByRole("button", { name: "Customer: LOCAL BUYER" }));
    fireEvent.click(screen.getByText("KERALA BUYER"));
    expect(heads(await openReview())).toEqual(["CGST", "SGST"]);
  });

  it("switches to IGST for goods sent to a buyer in another State added with New", async () => {
    await renderEdit();
    fireEvent.click(screen.getByRole("button", { name: /^New$/ }));
    fireEvent.change(await screen.findByPlaceholderText("Customer name"), { target: { value: "NEW KERALA BUYER" } });
    fireEvent.click(screen.getByRole("button", { name: /Create Customer/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Customer: NEW KERALA BUYER" })).toBeInTheDocument());
    sentToKerala();
    expect(heads(await openReview())).toEqual(["IGST"]);
  });

  it("switches back to CGST + SGST for a buyer in the firm's State", async () => {
    Object.assign(stored, { customer: 6, customer_name: "KERALA BUYER", is_igst_applicable: true });
    await renderEdit();
    fireEvent.click(screen.getByRole("button", { name: "Customer: KERALA BUYER" }));
    fireEvent.click(screen.getByText("LOCAL BUYER"));
    expect(heads(await openReview())).toEqual(["CGST", "SGST"]);
  });
});

describe("opening a saved bill", () => {
  // Since the place of supply (B-05) a save stores the place the form sends, so a bill saved before it opens on the
  // side its tax was filed: a change of payment mode no longer moves it to the other heads.
  it("keeps the heads it was filed with when its buyer's State says otherwise now", async () => {
    // Saved as local; the buyer's record now says Kerala.
    Object.assign(stored, { customer: 6, customer_name: "KERALA BUYER", is_igst_applicable: false });
    await renderEdit();
    await waitFor(() => expect(screen.getByRole("radio", { name: "At the counter · Rajasthan (08)" })).toBeChecked());
    expect(heads(await openReview())).toEqual(["CGST", "SGST"]);
  });

  it("doesn't count the place worked out on opening as an unsaved change", async () => {
    Object.assign(stored, { customer: 6, customer_name: "KERALA BUYER", is_igst_applicable: false });
    await renderEdit();
    await waitFor(() => expect(screen.getByRole("radio", { name: "At the counter · Rajasthan (08)" })).toBeChecked());
    fireEvent.click(screen.getAllByRole("button", { name: /^Cancel$/ })[0]);
    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).toBeNull();
  });

  it("keeps the stored direction when the page hasn't loaded the buyer, whose State it can't know", async () => {
    // Past the customers the page loads (B-08), the buyer is a stand-in with only a name.
    data.customers = [data.local];
    Object.assign(stored, { customer: 6, customer_name: "KERALA BUYER", is_igst_applicable: true });
    await renderEdit();
    expect(heads(await openReview())).toEqual(["IGST"]);
  });
});

describe("a saved bill's party as on the bill (B-27)", () => {
  // The server works a save's tax out from the bill's own copy of its party while the bill keeps its customer.
  it("works a purchase's tax out from the supplier as the bill was made, as the server does", async () => {
    // Bought from KERALA BUYER when they were in Rajasthan: CGST + SGST. Their record says Kerala now, from then on.
    Object.assign(stored, {
      type_of_invoice: "inward", customer: 6, customer_name: "KERALA BUYER", is_igst_applicable: false,
      party_name: "KERALA BUYER", party_address: "", party_gstin: "", party_state: "RAJASTHAN",
    });
    await renderEdit();
    expect(heads(await openReview())).toEqual(["CGST", "SGST"]);
  });

  it("knows where the party is from the copy when the page hasn't loaded them", async () => {
    // Past the customers the page loads (B-08). Stored as CGST + SGST, but the copy says Kerala: a save stores IGST.
    data.customers = [data.local];
    Object.assign(stored, {
      type_of_invoice: "inward", customer: 6, customer_name: "KERALA BUYER", is_igst_applicable: false,
      party_name: "KERALA BUYER", party_address: "", party_gstin: "", party_state: "KERALA",
    });
    await renderEdit();
    expect(heads(await openReview())).toEqual(["IGST"]);
  });

  it("takes another party's record when the bill moves to them, as the server copies it then", async () => {
    Object.assign(stored, {
      type_of_invoice: "inward", customer: 5, customer_name: "LOCAL BUYER", is_igst_applicable: false,
      party_name: "LOCAL BUYER", party_address: "", party_gstin: "", party_state: "RAJASTHAN",
    });
    await renderEdit();
    fireEvent.click(screen.getByRole("button", { name: "Customer: LOCAL BUYER" }));
    fireEvent.click(screen.getByText("KERALA BUYER"));
    expect(heads(await openReview())).toEqual(["IGST"]);
  });
});
