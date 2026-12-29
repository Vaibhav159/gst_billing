/**
 * The bill number box (B-01). The form suggests the next number, and the suggestion follows the firm and date while
 * the box still shows it. A number typed from the paper book is never replaced: not when the date or firm is picked
 * after it, and not when a draft is restored.
 *
 * Editing a saved bill's number (B-35) warns about another bill's number as a new bill does, and no bill goes to
 * the review without a number. Numbers are saved trimmed.
 */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";
import { deviceCopy } from "@/test/deviceCopies";

const { get, create, update, server, firms, customers, products, phone, toast } = vi.hoisted(() => {
  // The next number for KIRAN, and how long the server takes to answer for each firm.
  const server = { kiranNext: 22, delayMs: {} as Record<string, number> };
  // KIRAN's saved sales this year, by number: bill 9 is the one being edited.
  const saved: Record<string, number> = { "108": 8, "109": 9 };
  const bill9 = {
    id: 9, business: 1, customer: 5, invoice_number: "109", invoice_date: "2026-08-01", type_of_invoice: "outward",
    payment_mode: "", is_igst_applicable: false, financial_year: "2026-27", customer_name: "LOCAL BUYER",
    business_name: "KIRAN GOLD HOUSE",
    line_items: [{
      id: 7, product_name: "Gold Ornaments 22K", hsn_code: "711319", gst_tax_rate: "0.03", quantity: "10.000",
      rate: "6000.000", amount: "61800.000", cgst: "900.000", sgst: "900.000", igst: "0.000", unit: "gms",
    }],
  };
  const answer = (url: string) => {
    const [path, query = ""] = url.split("?");
    const q = new URLSearchParams(query);
    if (path === "invoices/next_invoice_number/") {
      const firm = q.get("business_id") ?? "";
      // 15 March is in the year before, which has its own prefix and count.
      const number = firm === "2" ? "SJ/2026-27/33"
        : q.get("invoice_date") === "2026-03-15" ? "KGH/2025-26/108" : `KGH/2026-27/${server.kiranNext}`;
      return new Promise((resolve) => setTimeout(() => resolve({ data: { next_invoice_number: number } }), server.delayMs[firm] ?? 0));
    }
    if (path === "invoices/9/") return Promise.resolve({ data: bill9 });
    // A purchase from LOCAL BUYER's firm-mate supplier, bill "1".
    if (path === "invoices/11/") return Promise.resolve({ data: { ...bill9, id: 11, invoice_number: "1", type_of_invoice: "inward" } });
    if (path === "invoices/check_duplicate/") {
      const number = q.get("invoice_number") ?? "";
      const exists = number in saved && String(saved[number]) !== q.get("exclude_id");
      return Promise.resolve({ data: { exists, message: exists ? `Invoice #${number} already exists for this business in FY 2026-27 (outward)` : "" } });
    }
    // Settings' Default Business is KIRAN, so a new bill starts on it.
    if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
    return Promise.resolve({ data: [] });
  };
  return {
    server,
    phone: { on: false },
    toast: vi.fn(),
    get: vi.fn(answer),
    create: vi.fn().mockResolvedValue({ id: 10 }),
    update: vi.fn().mockResolvedValue({}),
    firms: [
      { id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" },
      { id: "2", name: "SHREE JEWELLERS", gst_number: "08ABCDE1234F1Z5", state_name: "RAJASTHAN" },
    ],
    customers: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }],
    products: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }],
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update }),
  useBusinesses: () => ({ items: firms }),
  useCustomers: () => ({ items: customers }),
  useProducts: () => ({ items: products }),
  generateId: (prefix: string) => `${prefix}1`,
}));

vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn() } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const DRAFT_KEY = "gst_invoice_draft";

afterEach(() => {
  // The forms go first: a form going writes its copy (CHECK-2's fixes, DESIGN.md §3.2), which mustn't reach the next test.
  cleanup();
  phone.on = false;
  localStorage.clear();
  sessionStorage.clear();
  get.mockClear();
  create.mockReset();
  create.mockResolvedValue({ id: 10 });
  update.mockClear();
  toast.mockClear();
  server.kiranNext = 22;
  server.delayMs = {};
});

function renderCreate() {
  return renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, "/billing/invoice/add");
}

const numberBox = () => screen.getByText("Invoice Number").parentElement!.querySelector("input")!;
const dateBox = () => document.querySelector<HTMLInputElement>('input[type="date"]')!;
const pickFirm = (from: string, to: string) => {
  fireEvent.click(screen.getByRole("button", { name: `Business: ${from}` }));
  fireEvent.click(screen.getByText(to));
};
// Waits until the form has asked for the next number with these query parts, and that answer has landed.
async function answered(...parts: string[]) {
  await waitFor(() => expect(get.mock.calls.some(([url]) => url.startsWith("invoices/next_invoice_number/")
    && parts.every((p) => url.includes(p)))).toBe(true));
  await act(() => new Promise((r) => setTimeout(r, 20)));
}
const SUGGESTED = "KGH/2026-27/22";

describe("the suggested number", () => {
  it("fills the empty box, and follows the date while the box still shows it", async () => {
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    fireEvent.change(dateBox(), { target: { value: "2026-03-15" } });
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2025-26/108"));
    fireEvent.change(dateBox(), { target: { value: "2026-09-14" } });
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
  });

  it("follows the firm while the box still shows it", async () => {
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    pickFirm("KIRAN GOLD HOUSE", "SHREE JEWELLERS");
    await waitFor(() => expect(numberBox()).toHaveValue("SJ/2026-27/33"));
  });

  it("comes back once the box is cleared and the date changes", async () => {
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    fireEvent.change(numberBox(), { target: { value: "P-45" } });
    fireEvent.change(numberBox(), { target: { value: "" } });
    fireEvent.change(dateBox(), { target: { value: "2026-03-15" } });
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2025-26/108"));
  });

  it("isn't replaced by a slow answer for a firm picked before", async () => {
    server.delayMs = { "2": 150 };
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    pickFirm("KIRAN GOLD HOUSE", "SHREE JEWELLERS");
    pickFirm("SHREE JEWELLERS", "KIRAN GOLD HOUSE");
    await act(() => new Promise((r) => setTimeout(r, 250)));
    expect(numberBox()).toHaveValue(SUGGESTED);
  });
});

describe("a number typed from the paper book (B-01)", () => {
  it("stays when the date is picked after it", async () => {
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    fireEvent.change(numberBox(), { target: { value: "P-45" } });
    fireEvent.change(dateBox(), { target: { value: "2026-03-15" } });
    await answered("invoice_date=2026-03-15");
    expect(numberBox()).toHaveValue("P-45");
  });

  it("stays when the date is typed in key by key", async () => {
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    fireEvent.change(numberBox(), { target: { value: "P-45" } });
    for (const date of ["2026-01-01", "2026-03-01", "2026-03-15"]) fireEvent.change(dateBox(), { target: { value: date } });
    await answered("invoice_date=2026-03-15");
    expect(numberBox()).toHaveValue("P-45");
  });

  it("stays when the firm is picked after it", async () => {
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    fireEvent.change(numberBox(), { target: { value: "P-45" } });
    pickFirm("KIRAN GOLD HOUSE", "SHREE JEWELLERS");
    await answered("business_id=2");
    expect(numberBox()).toHaveValue("P-45");
  });

  it("stays when the suggestion is edited", async () => {
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    fireEvent.change(numberBox(), { target: { value: "KGH/2026-27/21" } });
    fireEvent.change(dateBox(), { target: { value: "2026-09-14" } });
    await answered("invoice_date=2026-09-14");
    expect(numberBox()).toHaveValue("KGH/2026-27/21");
  });
});

describe("restoring a draft", () => {
  const draftForm = {
    businessId: "1", customerId: "5", invoiceNumber: "P-45", date: "2026-09-14", type: "OUTWARD",
    paymentMode: "", isIGST: false, financialYear: "",
  };
  const draftLine = { productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" };
  const restore = async () => fireEvent.click(await screen.findByRole("button", { name: /Restore/ }));

  it("is written at once when the tab is closed or reloaded, not 2 seconds later (review of B-03)", async () => {
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    fireEvent.change(numberBox(), { target: { value: "P-47" } });
    expect(deviceCopy()).toBeNull();
    window.dispatchEvent(new Event("pagehide"));
    const draft = deviceCopy();
    expect(draft?.form?.invoiceNumber).toBe("P-47");
    expect(draft?.numberTyped).toBe(true);
  });

  it("keeps a typed number, in a draft saved before the form recorded where the number came from", async () => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ form: draftForm, items: [draftLine], savedAt: "2026-10-20T10:00:00.000Z" }));
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    await restore();
    await answered("invoice_date=2026-09-14");
    expect(numberBox()).toHaveValue("P-45");
  });

  it("keeps a typed number, through the new suggestion its back date brings", async () => {
    const first = renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    fireEvent.change(dateBox(), { target: { value: "2026-09-14" } });
    fireEvent.change(numberBox(), { target: { value: "P-46" } });
    window.dispatchEvent(new Event("pagehide"));
    first.unmount();

    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    get.mockClear();
    await restore();
    await answered("invoice_date=2026-09-14");
    expect(numberBox()).toHaveValue("P-46");
  });

  it("gives a fresh suggestion in place of a suggested number another bill has since taken", async () => {
    const first = renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    // A change that leaves the number alone, so the form writes a draft.
    fireEvent.change(screen.getByDisplayValue("— Not recorded"), { target: { value: "cash" } });
    window.dispatchEvent(new Event("pagehide"));
    first.unmount();

    // Bill 22 was saved meanwhile. The new form starts on the same firm, date and type as the draft.
    server.kiranNext = 23;
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/23"));
    await restore();
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/23"));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(numberBox()).toHaveValue("KGH/2026-27/23");
  });
});

describe("editing a saved bill's number (B-35)", () => {
  function renderEdit() {
    return renderAt("/billing/invoice/edit/:id", <InvoiceForm mode="edit" />, "/billing/invoice/edit/9");
  }
  const loaded = () => waitFor(() => expect(numberBox()).toHaveValue("109"));
  const submit = () => fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
  const reviewOpen = () => screen.queryByRole("dialog", { name: "Review invoice before saving" }) !== null;

  it("warns when the number is another bill's", async () => {
    renderEdit();
    await loaded();
    fireEvent.change(numberBox(), { target: { value: "108" } });
    expect(await screen.findByText(/Invoice #108 already exists/)).toBeInTheDocument();
  });

  it("doesn't warn about the bill's own number", async () => {
    renderEdit();
    await loaded();
    fireEvent.change(numberBox(), { target: { value: "110" } });
    fireEvent.change(numberBox(), { target: { value: "109" } });
    await waitFor(() => expect(get.mock.calls.some(([url]) => url.startsWith("invoices/check_duplicate/") && url.includes("invoice_number=109"))).toBe(true));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByText(/already exists/)).toBeNull();
  });

  it("checks a number with spaces around it as trimmed", async () => {
    renderEdit();
    await loaded();
    fireEvent.change(numberBox(), { target: { value: " 108 " } });
    expect(await screen.findByText(/Invoice #108 already exists/)).toBeInTheDocument();
  });

  it("won't open the review without a number", async () => {
    renderEdit();
    await loaded();
    fireEvent.change(numberBox(), { target: { value: "  " } });
    submit();
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(reviewOpen()).toBe(false);
    fireEvent.change(numberBox(), { target: { value: "110" } });
    submit();
    await waitFor(() => expect(reviewOpen()).toBe(true));
  });

  it("saves the number trimmed", async () => {
    renderEdit();
    await loaded();
    fireEvent.change(numberBox(), { target: { value: " 110 " } });
    submit();
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1]).toEqual(expect.objectContaining({ invoiceNumber: "110" }));
  });
});

describe("editing a purchase's number (review of B-35)", () => {
  it("checks for a repeat from the same supplier only, as two suppliers may both number a bill 1", async () => {
    renderAt("/billing/invoice/edit/:id", <InvoiceForm mode="edit" />, "/billing/invoice/edit/11");
    await waitFor(() => expect(numberBox()).toHaveValue("1"));
    fireEvent.change(numberBox(), { target: { value: "2" } });
    await waitFor(() => expect(get.mock.calls.some(([url]) => url.startsWith("invoices/check_duplicate/") && url.includes("invoice_number=2"))).toBe(true));
    const check = get.mock.calls.map(([url]) => url as string).filter((url) => url.startsWith("invoices/check_duplicate/") && url.includes("invoice_number=2")).at(-1)!;
    expect(check).toContain("type_of_invoice=inward");
    expect(check).toContain("customer_id=5");
  });
});

describe("a new bill's number", () => {
  it("is saved trimmed", async () => {
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    fireEvent.click(screen.getByRole("button", { name: "Customer: Search Customer" }));
    fireEvent.click(screen.getByText("LOCAL BUYER"));
    fireEvent.click(screen.getByRole("button", { name: "Product, line 1: Search Product" }));
    fireEvent.click(screen.getByText("Gold Ornaments 22K"));
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
    fireEvent.change(numberBox(), { target: { value: " P-45 " } });
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toEqual(expect.objectContaining({ invoiceNumber: "P-45" }));
    expect(await screen.findByText("Landed on /billing/invoice/list")).toBeInTheDocument();
  });

  it("on a phone, opens the saved bill's print page to share, without asking about unsaved changes", async () => {
    phone.on = true;
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    fireEvent.click(screen.getByRole("button", { name: "Customer: Search Customer" }));
    fireEvent.click(screen.getByText("LOCAL BUYER"));
    fireEvent.click(screen.getByRole("button", { name: "Product, line 1: Search Product" }));
    fireEvent.click(screen.getByText("Gold Ornaments 22K"));
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
    fireEvent.click(screen.getByRole("button", { name: /^Create$/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    expect(await screen.findByText("Landed on /billing/invoice/10/print?share=1")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).toBeNull();
  });

  // B-22: a paper bill typed in later opened the share sheet too, pushing it to WhatsApp.
  it("on a phone, opens a back-dated bill's print page without the share sheet", async () => {
    phone.on = true;
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    fireEvent.change(dateBox(), { target: { value: "2026-09-21" } });
    fireEvent.click(screen.getByRole("button", { name: "Customer: Search Customer" }));
    fireEvent.click(screen.getByText("LOCAL BUYER"));
    fireEvent.click(screen.getByRole("button", { name: "Product, line 1: Search Product" }));
    fireEvent.click(screen.getByText("Gold Ornaments 22K"));
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
    fireEvent.click(screen.getByRole("button", { name: /^Create$/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toEqual(expect.objectContaining({ invoice_date: "2026-09-21" }));
    expect(await screen.findByText("Landed on /billing/invoice/10/print")).toBeInTheDocument();
  });
});

describe("Save & next bill (B-21)", () => {
  // Paper bills typed in one after another: a desktop save landed on the list, and the next bill started with no firm,
  // today's date and no payment, about 16 clicks a bill.
  const fillSeptemberBill = async () => {
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    fireEvent.change(dateBox(), { target: { value: "2026-09-14" } });
    fireEvent.change(screen.getByLabelText("Payment"), { target: { value: "cash" } });
    fireEvent.click(screen.getByRole("button", { name: "Customer: Search Customer" }));
    fireEvent.click(screen.getByText("LOCAL BUYER"));
    fireEvent.click(screen.getByRole("button", { name: "Product, line 1: Search Product" }));
    fireEvent.click(screen.getByText("Gold Ornaments 22K"));
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
    fireEvent.change(numberBox(), { target: { value: "110" } });
  };
  const saveAndNext = async () => {
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Save & next bill" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  };

  it("saves the bill, says so, and opens the next on the same firm, date, type and payment, the cursor in its number", async () => {
    await fillSeptemberBill();
    // The draft the tab keeps of the bill being typed.
    fireEvent(window, new Event("pagehide"));
    expect(deviceCopy()).not.toBeNull();
    // The next number on file once 110 is saved.
    create.mockImplementationOnce(async () => { server.kiranNext = 23; return { id: 10 }; });
    await saveAndNext();
    expect(create.mock.calls[0][0]).toEqual(expect.objectContaining({ invoiceNumber: "110", invoice_date: "2026-09-14", paymentMode: "cash" }));
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill 110 saved" }));
    await waitFor(() => expect(numberBox()).toHaveValue("KGH/2026-27/23"));
    expect(numberBox()).toHaveFocus();
    expect(screen.queryByRole("dialog", { name: "Review invoice before saving" })).toBeNull();
    expect(screen.queryByText(/^Landed on/)).toBeNull();
    expect(screen.getByRole("button", { name: "Business: KIRAN GOLD HOUSE" })).toBeInTheDocument();
    expect(dateBox()).toHaveValue("2026-09-14");
    expect(screen.getByLabelText("Type")).toHaveValue("OUTWARD");
    expect(screen.getByLabelText("Payment")).toHaveValue("cash");
    expect(screen.getByRole("button", { name: "Customer: Search Customer" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Product, line 1: Search Product" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Quantity, line 1" })).toHaveValue("");
    expect(screen.queryByRole("textbox", { name: "Quantity, line 2" })).toBeNull();
    expect(deviceCopy()).toBeNull();
  });

  it("keeps a paper number typed for the next bill before the suggestion comes (B-01)", async () => {
    await fillSeptemberBill();
    server.delayMs["1"] = 300;
    await saveAndNext();
    fireEvent.change(numberBox(), { target: { value: "109" } });
    await act(() => new Promise((r) => setTimeout(r, 400)));
    expect(numberBox()).toHaveValue("109");
  });

  it("isn't offered when editing a bill, nor on a phone", async () => {
    renderAt("/billing/invoice/edit/:id", <InvoiceForm mode="edit" />, "/billing/invoice/edit/9");
    await waitFor(() => expect(numberBox()).toHaveValue("109"));
    fireEvent.click(screen.getAllByRole("button", { name: /Update Invoice/ })[0]);
    expect(await screen.findByRole("button", { name: /Confirm & Save/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save & next bill" })).toBeNull();
  });

  it("isn't offered on a phone, where the print page has New bill", async () => {
    phone.on = true;
    await fillSeptemberBill();
    fireEvent.click(screen.getByRole("button", { name: /^Create$/ }));
    expect(await screen.findByRole("button", { name: /Confirm & Save/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save & next bill" })).toBeNull();
  });
});

describe("a phone save just after midnight IST (review of B-22)", () => {
  // Between 00:00 and 05:30 IST the UTC date is still yesterday's: a bill dated today read against it would lose the
  // share sheet, as a back-dated one does.
  it("opens the share sheet for a bill saved at 00:30 IST on its own date", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-07T19:00:00Z")); // 00:30 on 8 Nov in IST; UTC is still 7 Nov
    try {
      phone.on = true;
      renderCreate();
      await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
      expect(dateBox()).toHaveValue("2026-11-08");
      fireEvent.click(screen.getByRole("button", { name: "Customer: Search Customer" }));
      fireEvent.click(screen.getByText("LOCAL BUYER"));
      fireEvent.click(screen.getByRole("button", { name: "Product, line 1: Search Product" }));
      fireEvent.click(screen.getByText("Gold Ornaments 22K"));
      fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
      fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
      fireEvent.click(screen.getByRole("button", { name: /^Create$/ }));
      fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
      expect(await screen.findByText("Landed on /billing/invoice/10/print?share=1")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a purchase's number is the supplier's, typed (NEW 11 of the audit rerun)", () => {
  // With Type "Inward (Purchase)" the box filled with a "next" number counted from the firm's other purchases, and it
  // was saved as the supplier's bill number unless typed over.
  const typeBox = () => screen.getByLabelText("Type");
  const toPurchase = () => fireEvent.change(typeBox(), { target: { value: "INWARD" } });
  const toSale = () => fireEvent.change(typeBox(), { target: { value: "OUTWARD" } });
  const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
  const askedForPurchase = () => get.mock.calls.some(([url]) => url.startsWith("invoices/next_invoice_number/")
    && url.includes("type_of_invoice=inward"));
  const PLACEHOLDER = "The supplier's bill number";
  const reviewOpen = () => screen.queryByRole("dialog", { name: "Review invoice before saving" }) !== null;
  const fillLines = () => {
    fireEvent.click(screen.getByRole("button", { name: "Customer: Search Customer" }));
    fireEvent.click(screen.getByText("LOCAL BUYER"));
    fireEvent.click(screen.getByRole("button", { name: "Product, line 1: Search Product" }));
    fireEvent.click(screen.getByText("Gold Ornaments 22K"));
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
  };

  it("leaves the box blank for a purchase, saying whose number goes in it, and asks the server for none", async () => {
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    expect(numberBox()).not.toHaveAttribute("placeholder");
    toPurchase();
    await settle();
    expect(numberBox()).toHaveValue("");
    expect(numberBox()).toHaveAttribute("placeholder", PLACEHOLDER);
    // Nor once the date or the firm changes.
    fireEvent.change(dateBox(), { target: { value: "2026-09-14" } });
    pickFirm("KIRAN GOLD HOUSE", "SHREE JEWELLERS");
    await settle();
    expect(numberBox()).toHaveValue("");
    expect(askedForPurchase()).toBe(false);
  });

  it("clears a suggested sales number at the switch to Inward, and suggests again back on Outward", async () => {
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    toPurchase();
    await waitFor(() => expect(numberBox()).toHaveValue(""));
    toSale();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    expect(numberBox()).not.toHaveAttribute("placeholder");
  });

  it("keeps a number typed before the switch to Inward", async () => {
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    fireEvent.change(numberBox(), { target: { value: "DSM/0418" } });
    toPurchase();
    await settle();
    expect(numberBox()).toHaveValue("DSM/0418");
  });

  it("drops a sales suggestion still on its way at the switch to Inward", async () => {
    server.delayMs = { "1": 100 };
    renderCreate();
    await waitFor(() => expect(get.mock.calls.some(([url]) => url.startsWith("invoices/next_invoice_number/"))).toBe(true));
    toPurchase();
    await act(() => new Promise((r) => setTimeout(r, 150)));
    expect(numberBox()).toHaveValue("");
  });

  it("refuses a purchase with the box empty before the review, in plain words", async () => {
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    toPurchase();
    fillLines();
    await settle();
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    await settle();
    expect(reviewOpen()).toBe(false);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Missing bill number", description: "Type the supplier's bill number, as printed on their bill.", variant: "destructive",
    }));
    fireEvent.change(numberBox(), { target: { value: "DSM/0418" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toEqual(expect.objectContaining({ invoiceNumber: "DSM/0418" }));
  });

  it("still says \"Enter the invoice number.\" for a sale with the box emptied", async () => {
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    fillLines();
    fireEvent.change(numberBox(), { target: { value: "" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    await settle();
    expect(reviewOpen()).toBe(false);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Missing invoice number", description: "Enter the invoice number." }));
  });

  describe("a purchase's draft", () => {
    const purchaseDraft = (invoiceNumber: string, numberTyped: boolean) => localStorage.setItem(DRAFT_KEY, JSON.stringify({
      form: { businessId: "1", customerId: "5", invoiceNumber, date: "2026-09-14", type: "INWARD", paymentMode: "", isIGST: false },
      items: [{ productId: "7", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "6000", unit: "gms" }],
      numberTyped, savedAt: "2026-11-20T10:00:00.000Z",
    }));
    const restore = async () => fireEvent.click(await screen.findByRole("button", { name: /Restore/ }));

    it("comes back with the box blank when its number was a suggestion", async () => {
      purchaseDraft("KGH/2026-27/9", false);
      renderCreate();
      await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
      await restore();
      await settle();
      expect(typeBox()).toHaveValue("INWARD");
      expect(numberBox()).toHaveValue("");
      expect(askedForPurchase()).toBe(false);
    });

    it("keeps the supplier's number typed in it", async () => {
      purchaseDraft("DSM/0418", true);
      renderCreate();
      await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
      await restore();
      await settle();
      expect(numberBox()).toHaveValue("DSM/0418");
    });
  });

  it("Save & next bill after a purchase leaves the next purchase's box blank, the cursor in it", async () => {
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    toPurchase();
    fillLines();
    fireEvent.change(numberBox(), { target: { value: "DSM/0418" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Save & next bill" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(numberBox()).toHaveFocus());
    await settle();
    expect(typeBox()).toHaveValue("INWARD");
    expect(numberBox()).toHaveValue("");
    expect(numberBox()).toHaveAttribute("placeholder", PLACEHOLDER);
    expect(askedForPurchase()).toBe(false);
  });
});
