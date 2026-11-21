/**
 * The bill form shows money to the paisa, as the bill is saved and printed, and its review shows the bill's date and
 * payment (B-09). Whole rupees hid the paise on the review's grand total and tax heads, and a back-dated bill's
 * date was nowhere on the sheet that asks for every figure to be checked.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";

const { stored, firms, customers, products } = vi.hoisted(() => ({
  // 10.124 g at Rs 6,153.50 and 3%: taxable 62,298.03, CGST and SGST 934.47 each, total 64,166.97.
  stored: {
    id: 9, business: 1, customer: 5, invoice_number: "R-1", invoice_date: "2026-09-14", type_of_invoice: "outward",
    payment_mode: "", is_igst_applicable: false, financial_year: "2026-27", customer_name: "LOCAL BUYER",
    business_name: "KIRAN GOLD HOUSE",
    line_items: [{
      id: 7, product_name: "Gold Ornaments 22K", hsn_code: "711319", gst_tax_rate: "0.03", quantity: "10.124",
      rate: "6153.500", amount: "64166.970", cgst: "934.470", sgst: "934.470", igst: "0.000", unit: "gms",
    }],
  },
  firms: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }],
  customers: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }],
  products: [{ id: "3", name: "Silver Ornaments", hsn: "711311", gstRate: 3, defaultUnit: "gms" }],
}));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create: vi.fn(), update: vi.fn() }),
  useBusinesses: () => ({ items: firms }),
  useCustomers: () => ({ items: customers }),
  useProducts: () => ({ items: products }),
  generateId: (prefix: string) => `${prefix}1`,
}));

vi.mock("@/utils/api", () => ({
  default: {
    get: vi.fn((url: string) => Promise.resolve({ data: url.startsWith("invoices/9/") ? stored : url.startsWith("invoices/check_duplicate") ? { exists: false } : [] })),
    post: vi.fn(),
  },
}));

async function renderEdit() {
  renderAt("/billing/invoice/edit/:id", <InvoiceForm mode="edit" />, "/billing/invoice/edit/9");
  await waitFor(() => expect(screen.getByDisplayValue("R-1")).toBeInTheDocument());
}

const openReview = async () => {
  fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
  return screen.findByRole("dialog", { name: "Review invoice before saving" });
};

describe("money on the bill form", () => {
  it("shows each line's amount and tax to the paisa", async () => {
    await renderEdit();
    const row = document.querySelector("tbody tr") as HTMLElement;
    expect(row).toHaveTextContent("₹62,298.03");
    expect(row).toHaveTextContent("₹1,868.94");
  });

  it("shows the summary to the paisa, and the rate as typed", async () => {
    await renderEdit();
    const summary = screen.getByRole("heading", { name: "Summary" }).closest("div.elevated-card") as HTMLElement;
    for (const figure of ["₹6,153.50/gms", "₹62,298.03", "₹934.47", "₹64,166.97"]) {
      expect(within(summary).getAllByText(figure).length).toBeGreaterThan(0);
    }
  });
});

describe("the review sheet", () => {
  it("shows every figure to the paisa", async () => {
    await renderEdit();
    const sheet = await openReview();
    expect(within(sheet).getByText(/10.124 gms × ₹6,153.50 = ₹62,298.03/)).toBeInTheDocument();
    expect(within(sheet).getAllByText("₹934.47")).toHaveLength(2);
    expect(within(sheet).getByText("Grand Total").nextSibling).toHaveTextContent("₹64,166.97");
  });

  it("shows the bill's date, and the payment even when it isn't recorded", async () => {
    await renderEdit();
    const sheet = await openReview();
    expect(within(sheet).getByText("Date").nextSibling).toHaveTextContent(/^14 Sept? 2026$/);
    expect(within(sheet).getByText("Payment").nextSibling).toHaveTextContent("Not recorded");
  });

  it("shows a recorded payment by its name", async () => {
    await renderEdit();
    fireEvent.change(screen.getByDisplayValue("— Not recorded"), { target: { value: "cash" } });
    const sheet = await openReview();
    expect(within(sheet).getByText("Payment").nextSibling).toHaveTextContent("Cash");
  });

  // The form names the modes from the PDF's and the Excel's list (B-29), credit still with the shop's word for it.
  it("offers the four payment modes, credit as udhaar", async () => {
    await renderEdit();
    const options = within(screen.getByDisplayValue("— Not recorded")).getAllByRole("option").map((o) => o.textContent);
    expect(options).toEqual(["— Not recorded", "Bank", "Cash", "Credit (udhaar)", "Mixed"]);
  });
});

describe("a double-click on Update or Create Invoice (W-20)", () => {
  // The first click opened the review and the second, landing on its backdrop, closed it at once.
  const backdrop = () => screen.getByRole("dialog", { name: "Review invoice before saving" });

  it("opens the review, and it stays open", async () => {
    await renderEdit();
    await openReview();
    fireEvent.click(backdrop(), { detail: 2 });
    expect(screen.getByRole("dialog", { name: "Review invoice before saving" })).toBeInTheDocument();
  });

  it("still closes it on a click of its own on the backdrop", async () => {
    await renderEdit();
    await openReview();
    fireEvent.click(backdrop(), { detail: 1 });
    expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull();
  });
});
