/**
 * The bill number box (B-01). The form suggests the next number, and the suggestion follows the firm and date while
 * the box still shows it. A number typed from the paper book is never replaced: not when the date or firm is picked
 * after it, and not when a draft is restored.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";

const { get, server, firms, customers, products } = vi.hoisted(() => {
  // The next number for KIRAN, and how long the server takes to answer for each firm.
  const server = { kiranNext: 22, delayMs: {} as Record<string, number> };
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
    if (path === "invoices/check_duplicate/") return Promise.resolve({ data: { exists: false } });
    // Settings' Default Business is KIRAN, so a new bill starts on it.
    if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
    return Promise.resolve({ data: [] });
  };
  return {
    server,
    get: vi.fn(answer),
    firms: [
      { id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" },
      { id: "2", name: "SHREE JEWELLERS", gst_number: "08ABCDE1234F1Z5", state_name: "RAJASTHAN" },
    ],
    customers: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }],
    products: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }],
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create: vi.fn(), update: vi.fn() }),
  useBusinesses: () => ({ items: firms }),
  useCustomers: () => ({ items: customers }),
  useProducts: () => ({ items: products }),
  generateId: (prefix: string) => `${prefix}1`,
}));

vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn() } }));

const DRAFT_KEY = "gst_invoice_draft";

afterEach(() => {
  localStorage.clear();
  get.mockClear();
  server.kiranNext = 22;
  server.delayMs = {};
});

function renderCreate() {
  return render(
    <MemoryRouter initialEntries={["/billing/invoice/add"]}>
      <Routes><Route path="/billing/invoice/add" element={<InvoiceForm mode="create" />} /></Routes>
    </MemoryRouter>,
  );
}

const numberBox = () => screen.getByText("Invoice Number").parentElement!.querySelector("input")!;
const dateBox = () => document.querySelector<HTMLInputElement>('input[type="date"]')!;
const pickFirm = (from: string, to: string) => {
  fireEvent.click(screen.getByRole("button", { name: from }));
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
  // The form writes a draft 2 seconds after the last change.
  const draftWritten = () => waitFor(() => expect(localStorage.getItem(DRAFT_KEY)).not.toBeNull(), { timeout: 3000 });

  it("keeps a typed number, in a draft saved before the form recorded where the number came from", async () => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ form: draftForm, items: [draftLine], savedAt: "2026-10-20T10:00:00.000Z" }));
    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    await restore();
    await answered("invoice_date=2026-09-14");
    expect(numberBox()).toHaveValue("P-45");
  });

  it("keeps a typed number", async () => {
    const first = renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    fireEvent.change(numberBox(), { target: { value: "P-46" } });
    await draftWritten();
    first.unmount();

    renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    await restore();
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(numberBox()).toHaveValue("P-46");
  });

  it("gives a fresh suggestion in place of a suggested number another bill has since taken", { timeout: 8000 }, async () => {
    const first = renderCreate();
    await waitFor(() => expect(numberBox()).toHaveValue(SUGGESTED));
    // A change that leaves the number alone, so the form writes a draft.
    fireEvent.change(screen.getByDisplayValue("— Not recorded"), { target: { value: "cash" } });
    await draftWritten();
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
