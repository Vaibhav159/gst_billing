/**
 * The invoice form itself, not just its helpers (review of H17 and M20).
 *
 * invoiceDraft and localDate are tested on their own; these check the form
 * uses them, so putting back the old wiring fails a test.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";
import QuickCustomerModal from "@/components/QuickCustomerModal";
import { toLocalDateString } from "@/utils/localDate";
import api from "@/utils/api";

const { update, stored, phone, toast } = vi.hoisted(() => ({
  phone: { on: false },
  toast: vi.fn(),
  update: vi.fn().mockResolvedValue({}),
  // A 0.25% ruby whose line id (7) is also a catalog product's id.
  stored: {
    id: 9, business: 1, customer: 5, invoice_number: "H17-1", invoice_date: "2026-03-31",
    // No financial_year: the API sends none (B-30).
    type_of_invoice: "outward", payment_mode: "cash", is_igst_applicable: false,
    customer_name: "LOCAL BUYER", business_name: "KIRAN GOLD HOUSE",
    line_items: [{
      id: 7, product_name: "Ruby (Cut)", hsn_code: "710391", gst_tax_rate: "0.0025", quantity: "2.000",
      rate: "20000.000", amount: "40100.000", cgst: "50.000", sgst: "50.000", igst: "0.000", unit: "ct",
    }],
  },
}));

vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  // The bill page's own mapping, which the lines of a bill duplicated from the list go through (B-13).
  mapDjangoInvoice: (await importOriginal<typeof import("@/hooks/useDataStore")>()).mapDjangoInvoice,
  useInvoices: () => ({ create: vi.fn(), update }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }] }),
  // The catalog product that shares the line's id.
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));

vi.mock("@/utils/api", () => ({
  default: {
    get: vi.fn((url: string) => Promise.resolve({ data: url.startsWith("invoices/9/") ? stored : url.startsWith("filed-periods") ? [] : {} })),
    post: vi.fn(),
  },
}));

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

function renderEdit() {
  return renderAt("/billing/invoice/edit/:id", <InvoiceForm mode="edit" />, "/billing/invoice/edit/9");
}

describe("InvoiceForm, editing a stored invoice", () => {
  it("saves each line's own name, HSN and rate, not the catalog product sharing its id (H17)", async () => {
    renderEdit();
    await waitFor(() => expect(screen.getByDisplayValue("H17-1")).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1].items).toEqual([
      expect.objectContaining({ productName: "Ruby (Cut)", hsn: "710391", gstRate: 0.25, amount: 40100, cgst: 50, sgst: 50 }),
    ]);
  });

  it("won't review or save a figure it can't read, such as a rate of 10,5 (M2)", async () => {
    renderEdit();
    await waitFor(() => expect(screen.getByDisplayValue("H17-1")).toBeInTheDocument());
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "10,5" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("button", { name: /Confirm & Save/ })).toBeNull();
    expect(update).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      items: [expect.objectContaining({ rate: 105 })],
    }));
  });

  it("won't review or save a weight with 4 digits after the point (B-12)", async () => {
    renderEdit();
    await waitFor(() => expect(screen.getByDisplayValue("H17-1")).toBeInTheDocument());
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "2.0005" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("button", { name: /Confirm & Save/ })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "2.001" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
    expect(await screen.findByRole("button", { name: /Confirm & Save/ })).toBeInTheDocument();
  });

  it("saves a changed payment mode with the lines (B-02)", async () => {
    renderEdit();
    await waitFor(() => expect(screen.getByDisplayValue("H17-1")).toBeInTheDocument());
    fireEvent.change(screen.getByDisplayValue("Cash"), { target: { value: "bank" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls.at(-1)![1]).toEqual(expect.objectContaining({ paymentMode: "bank", items: [expect.anything()] }));
  });

  it("doesn't call 31 March outside its FY (M20), nor a bill of an earlier year (B-30)", async () => {
    renderEdit();
    await waitFor(() => expect(screen.getByDisplayValue("H17-1")).toBeInTheDocument());
    expect(screen.queryByText(/outside FY/i)).toBeNull();
  });
});

describe("the bill form's names, for a screen reader (B-38)", () => {
  // The labels of Business, Customer, Invoice Number, Date, Type and Payment were tied to nothing, and the pickers,
  // the unit boxes and the remove buttons had no name.
  it("ties each label to its field, and reads a picker with what it holds", async () => {
    renderEdit();
    await waitFor(() => expect(screen.getByDisplayValue("H17-1")).toBeInTheDocument());
    expect(screen.getByLabelText("Invoice Number")).toHaveValue("H17-1");
    expect(screen.getByLabelText("Date")).toHaveValue("2026-03-31");
    expect(screen.getByLabelText("Type")).toHaveValue("OUTWARD");
    expect(screen.getByLabelText("Payment")).toHaveValue("cash");
    expect(screen.getByLabelText(/^Business/)).toBe(screen.getByRole("button", { name: "Business: KIRAN GOLD HOUSE" }));
    expect(screen.getByLabelText(/^Customer/)).toBe(screen.getByRole("button", { name: "Customer: LOCAL BUYER" }));
  });

  // Review of B-38: the picker's own name matched the label's text above, with or without the label tied to it.
  it("ties the Business and Customer labels to their pickers", async () => {
    renderEdit();
    await waitFor(() => expect(screen.getByDisplayValue("H17-1")).toBeInTheDocument());
    const label = (text: RegExp) => screen.getByText(text, { selector: "label" }) as HTMLLabelElement;
    expect(label(/^Business/).control).toBe(screen.getByRole("button", { name: "Business: KIRAN GOLD HOUSE" }));
    expect(label(/^Customer/).control).toBe(screen.getByRole("button", { name: "Customer: LOCAL BUYER" }));
  });

  it.each([["the lines table", false], ["the phone's line card", true]])("names each line's product, unit and remove button in %s", async (_where, onPhone) => {
    phone.on = onPhone;
    try {
      renderEdit();
      await waitFor(() => expect(screen.getByDisplayValue("H17-1")).toBeInTheDocument());
      expect(screen.getByRole("button", { name: "Product, line 1: Ruby (Cut)" })).toBeInTheDocument();
      expect(screen.getByRole("combobox", { name: "Unit, line 1" })).toHaveValue("ct");
      expect(screen.getByRole("button", { name: "Remove line 1" })).toBeDisabled();
      fireEvent.click(screen.getAllByRole("button", { name: /Item$/ })[0]);
      expect(screen.getByRole("button", { name: "Product, line 2: Search Product" })).toBeInTheDocument();
      expect(screen.getByRole("combobox", { name: "Unit, line 2" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Remove line 2" })).toBeEnabled();
    } finally {
      phone.on = false;
    }
  });
});

describe("the bill date's warning (B-30)", () => {
  // The API sends no FY, so every date was checked against today's: a paper bill of an earlier year, typed in later,
  // warned "Date is outside FY".
  const renderCreate = () => renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, "/billing/invoice/add");
  const dateBox = () => document.querySelector<HTMLInputElement>('input[type="date"]')!;
  const daysFromToday = (days: number) => toLocalDateString(new Date(Date.now() + days * 86_400_000));

  it("says nothing of a paper bill from an earlier year", () => {
    renderCreate();
    // 400 days back is always before this FY began.
    fireEvent.change(dateBox(), { target: { value: daysFromToday(-400) } });
    expect(screen.queryByText(/outside FY/i)).toBeNull();
  });

  it("still says a date after today is in the future", async () => {
    renderCreate();
    fireEvent.change(dateBox(), { target: { value: daysFromToday(1) } });
    expect(await screen.findByText("Date is in the future")).toBeInTheDocument();
  });
});

describe("Duplicate from the invoice list (B-13)", () => {
  // A list row carries no lines, only their count: the copy had the firm and buyer and one empty line, where the bill
  // page's Duplicate copied every line.
  const listRow = { id: "9", invoiceNumber: "H17-1", businessId: "1", customerId: "5", type: "OUTWARD", paymentMode: "cash",
    isIGST: false, placeOfSupply: "08", items: [], lineItemCount: 1 };
  const duplicate = (duplicateFrom: Record<string, unknown>) =>
    renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, { pathname: "/billing/invoice/add", state: { duplicateFrom } });
  beforeEach(() => { vi.mocked(api.get).mockClear(); });

  it("fetches the bill and copies its lines, as the bill page does", async () => {
    duplicate(listRow);
    expect(await screen.findByRole("textbox", { name: "Quantity, line 1" })).toHaveValue("2");
    expect(screen.getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("20000");
    expect(screen.getByDisplayValue("ct")).toBeInTheDocument();
    expect(screen.getAllByText("Ruby (Cut)").length).toBeGreaterThan(0);
    expect(api.get).toHaveBeenCalledWith("invoices/9/");
  });

  it("fetches nothing for a copy that has its lines, from the bill page", async () => {
    duplicate({ ...listRow, items: [{ productName: "Ruby (Cut)", hsn: "710391", gstRate: 0.25, qty: 2, rate: 20000, unit: "ct",
      amount: 40100, cgst: 50, sgst: 50, igst: 0 }] });
    expect(await screen.findByRole("textbox", { name: "Quantity, line 1" })).toHaveValue("2");
    expect(api.get).not.toHaveBeenCalledWith("invoices/9/");
  });

  it("still opens with the firm and buyer, on one empty line, when the bill can't be fetched, and says so", async () => {
    const answer = vi.mocked(api.get).getMockImplementation()!;
    vi.mocked(api.get).mockImplementation((url: string) => (url === "invoices/9/" ? Promise.reject(new Error("offline")) : answer(url)));
    try {
      duplicate(listRow);
      expect(await screen.findByRole("textbox", { name: "Quantity, line 1" })).toHaveValue("");
      expect(screen.getByText("KIRAN GOLD HOUSE")).toBeInTheDocument();
      expect(screen.getByText("LOCAL BUYER")).toBeInTheDocument();
      // The one sign a copy opened without its lines (review of B-13).
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Items not copied", description: "offline", variant: "destructive" }));
    } finally {
      vi.mocked(api.get).mockImplementation(answer);
    }
  });
});

describe("typing a line's quantity and rate (UX7)", () => {
  // The inputs held numbers and began at "1" and "0": typing "10.5" into a
  // fresh quantity came out "10.51", a rate "06543.21", and clearing a field
  // put the 0 back.
  function renderCreate() {
    return renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, "/billing/invoice/add");
  }
  const lineInputs = (container: HTMLElement) => [...container.querySelectorAll<HTMLInputElement>("tbody tr input")];
  // One change per keystroke, each adding to what the field holds, as typing does.
  const typeInto = (input: HTMLInputElement, text: string) => {
    for (const ch of text) fireEvent.change(input, { target: { value: input.value + ch } });
  };

  it("a fresh quantity is empty and takes 10.5 as typed", () => {
    const { container } = renderCreate();
    const [qty] = lineInputs(container);
    expect(qty.value).toBe("");
    typeInto(qty, "10.5");
    expect(qty.value).toBe("10.5");
  });

  it("a rate takes 6543.21 as typed, and stays empty once cleared", () => {
    const { container } = renderCreate();
    const [, rate] = lineInputs(container);
    typeInto(rate, "6543.21");
    expect(rate.value).toBe("6543.21");
    fireEvent.change(rate, { target: { value: "" } });
    expect(rate.value).toBe("");
  });

  it("works the line's amount out from the typed figures", () => {
    const { container } = renderCreate();
    const [qty, rate] = lineInputs(container);
    typeInto(qty, "10.5");
    typeInto(rate, "1000");
    expect(container.querySelector("tbody tr")).toHaveTextContent("₹10,500");
  });

  it("keeps 10,5 as typed and says to use a point, instead of reading 105 (M2)", () => {
    const { container } = renderCreate();
    const [, rate] = lineInputs(container);
    typeInto(rate, "10,5");
    expect(rate.value).toBe("10,5");
    expect(rate).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(/use a point for decimals/i)).toBeInTheDocument();
  });

  it("flags a weight with 4 digits after the point (B-12)", () => {
    const { container } = renderCreate();
    const [qty] = lineInputs(container);
    typeInto(qty, "10.1235");
    expect(qty).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(/at most 3 digits after the point/)).toBeInTheDocument();
  });

  it("takes 1,23,456 with its grouping commas (M2)", () => {
    const { container } = renderCreate();
    const [qty, rate] = lineInputs(container);
    typeInto(qty, "1");
    typeInto(rate, "1,23,456");
    expect(rate.value).toBe("1,23,456");
    expect(rate).not.toHaveAttribute("aria-invalid", "true");
    expect(container.querySelector("tbody tr")).toHaveTextContent("₹1,23,456");
  });

  it("asks for a number pad, not the text keyboard", () => {
    const { container } = renderCreate();
    for (const input of lineInputs(container)) expect(input).toHaveAttribute("inputmode", "decimal");
  });
});

describe("Quick Add Customer's mobile number (UX7)", () => {
  it("opens the phone's number pad", () => {
    render(<QuickCustomerModal open onClose={() => {}} businessIds={["1"]} onCreated={() => {}} />);
    const mobile = screen.getByPlaceholderText("10-digit (optional)");
    expect(mobile).toHaveAttribute("type", "tel");
    expect(mobile).toHaveAttribute("inputmode", "numeric");
  });

  it("takes a pasted number with +91 and spaces as its 10 digits (D-23)", () => {
    render(<QuickCustomerModal open onClose={() => {}} businessIds={["1"]} onCreated={() => {}} />);
    const mobile = screen.getByPlaceholderText("10-digit (optional)");
    expect(mobile).not.toHaveAttribute("maxlength");
    fireEvent.change(mobile, { target: { value: "+91 98765 43210" } });
    expect(mobile).toHaveValue("9876543210");
  });

  it("refuses a landline typed as a mobile (review of G8, S6)", async () => {
    render(<QuickCustomerModal open onClose={() => {}} businessIds={["1"]} onCreated={() => {}} />);
    const mobile = screen.getByPlaceholderText("10-digit (optional)");
    fireEvent.change(mobile, { target: { value: "0141 2345678" } });
    fireEvent.submit(mobile.closest("form")!);
    expect(await screen.findByText("Enter a 10-digit mobile number, starting with 6, 7, 8 or 9.")).toBeInTheDocument();
  });
});

describe("Quick Add Customer's names, for a screen reader (review of B-38)", () => {
  // The pop-up the bill form opens: no label was tied to its field, and the State box had no name at all.
  it("ties each label to its field, the State box's among them", () => {
    render(<QuickCustomerModal open onClose={() => {}} businessIds={["1"]} onCreated={() => {}} />);
    expect(screen.getByLabelText(/^Name/)).toBe(screen.getByPlaceholderText("Customer name"));
    expect(screen.getByLabelText("Mobile")).toBe(screen.getByPlaceholderText("10-digit (optional)"));
    expect(screen.getByLabelText("GST Number")).toBe(screen.getByPlaceholderText("e.g. 27AABCK5461H1ZO"));
    expect(screen.getByRole("combobox", { name: "State" })).toHaveValue("");
    expect(screen.getByLabelText("Email")).toBe(screen.getByPlaceholderText("email@example.com"));
    expect(screen.getByLabelText("PAN")).toBe(screen.getByPlaceholderText("AABCK5461H"));
    expect(screen.getByLabelText("Address")).toBe(screen.getByPlaceholderText("House, street, town (printed on the bill)"));
  });
});

describe("the bill form's round-off (B-42)", () => {
  // 10.125 g at Rs 6,153.50 and 3%: Rs 64,173.32 of lines.
  const gold = { id: 7, product_name: "Gold Chain", hsn_code: "711319", gst_tax_rate: "0.0300", quantity: "10.125",
    rate: "6153.500", amount: "64173.320", cgst: "934.570", sgst: "934.560", igst: "0.000", unit: "gms" };
  const was = { ...stored };
  afterEach(() => {
    for (const key of Object.keys(stored)) delete (stored as Record<string, unknown>)[key];
    Object.assign(stored, was);
  });
  const summary = () => screen.getByRole("heading", { name: "Summary" }).closest(".elevated-card")!;
  const opened = async (bill: Record<string, unknown>) => {
    Object.assign(stored, { line_items: [gold], ...bill });
    renderEdit();
    await waitFor(() => expect(screen.getByDisplayValue("H17-1")).toBeInTheDocument());
  };

  it("shows the round-off stored, and the rupee total, while the money is as stored", async () => {
    await opened({ total_amount: "64173.000", round_off: "-0.320" });
    expect(summary()).toHaveTextContent("Round off−₹0.32");
    expect(summary()).toHaveTextContent("Grand Total₹64,173.00");
    fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
    await screen.findByRole("button", { name: /Confirm & Save/ });
    const review = screen.getByRole("dialog");
    expect(review).toHaveTextContent("Round off−₹0.32");
    expect(review).toHaveTextContent("Grand Total₹64,173.00");
  });

  it("leaves a bill from before round-off at its total until its money changes, then rounds it", async () => {
    await opened({ total_amount: "64173.320" });
    expect(summary()).toHaveTextContent("Grand Total₹64,173.32");
    expect(summary()).not.toHaveTextContent("Round off");
    // 10.2 g: Rs 64,648.67 of lines, billed Rs 64,649.
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10.2" } });
    expect(summary()).toHaveTextContent("Round off+₹0.33");
    expect(summary()).toHaveTextContent("Grand Total₹64,649.00");
  });

  it("totals a kept line at its stored amount, as the server does (review of G8, M1)", async () => {
    // From before round-off, its line stored to a thousandth: Rs 64,163.817. Compared at 64,163.82, the form said
    // Round off +Rs 0.18 and Grand Total Rs 64,164.00 for a bill the server kept at Rs 64,163.817.
    await opened({ total_amount: "64163.817", line_items: [{ ...gold, quantity: "10.124", amount: "64163.817",
      cgst: "934.429", sgst: "934.428" }] });
    expect(summary()).not.toHaveTextContent("Round off");
    expect(summary()).toHaveTextContent("Grand Total₹64,163.82");
  });
});

describe("InvoiceForm on a phone (UX4)", () => {
  // The page root animates in with a transform, and a transformed ancestor
  // is the containing block for position: fixed: the "fixed" bar sat at the
  // foot of a 1,726 px page and the unsaved-changes card at top −108 px.
  // Both now render at <body>, outside the routed page.
  beforeEach(() => { phone.on = true; });
  afterEach(() => { phone.on = false; });

  it("puts its action bar outside the page, and the bar's Update still submits the form", async () => {
    const { container } = renderEdit();
    await waitFor(() => expect(screen.getByDisplayValue("H17-1")).toBeInTheDocument());
    const submit = screen.getByRole("button", { name: /^Update$/ });
    expect(container.contains(submit)).toBe(false);
    fireEvent.click(submit);
    expect(await screen.findByRole("button", { name: /Confirm & Save/ })).toBeInTheDocument();
  });

  it("opens the unsaved-changes dialog outside the page", async () => {
    const { container } = renderEdit();
    await waitFor(() => expect(screen.getByDisplayValue("H17-1")).toBeInTheDocument());
    fireEvent.change(screen.getByDisplayValue("H17-1"), { target: { value: "H17-1A" } });
    fireEvent.click(screen.getAllByRole("button", { name: /^Cancel$/ }).at(-1)!);
    const dialog = await screen.findByRole("dialog", { name: "Unsaved changes" });
    expect(container.contains(dialog)).toBe(false);
  });
});
