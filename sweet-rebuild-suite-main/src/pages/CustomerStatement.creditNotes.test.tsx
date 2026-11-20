/**
 * A credit note on the customer statement (C-30): goods that came back after a sale lower the party's running total,
 * the opposite way a sale moves it, on the note's own date, named against its bill.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import CustomerStatement from "./CustomerStatement";

const { get, pdfs, mobile, data } = vi.hoisted(() => ({
  get: vi.fn(),
  pdfs: [] as { invoices: { invoiceNumber: string; type: string; amount: number; balance: number }[]; totals: Record<string, number> }[],
  mobile: { on: false },
  data: {
    businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE" }, { id: "2", name: "AARAV JEWELLERS" }] },
    // FY 2025-26: a sale, the note against it five days on, and a purchase.
    bills: [
      { id: "1", invoiceNumber: "208", invoice_date: "2025-06-10", customerId: "5", businessId: "1", businessName: "KIRAN GOLD HOUSE", type: "OUTWARD", total: 10000 },
      { id: "2", invoiceNumber: "P-1", invoice_date: "2025-07-01", customerId: "5", businessId: "1", businessName: "KIRAN GOLD HOUSE", type: "INWARD", total: 1000 },
    ],
  },
}));

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => mobile.on }));
vi.mock("@/utils/generateStatementPDF", () => ({ downloadStatementPDF: (opts: (typeof pdfs)[number]) => { pdfs.push(opts); } }));
vi.mock("@/utils/api", () => ({ default: { get } }));
vi.mock("@/hooks/useDataStore", () => ({
  useCustomers: () => ({ items: [] }),
  useCustomer: () => ({ item: { id: "5", name: "MEHTA BULLION CO", gst_number: "", address: "" }, isLoading: false, error: null }),
  useBusinesses: () => data.businesses,
  fetchAllInvoices: () => Promise.resolve(data.bills),
}));

const note = (over: Record<string, unknown> = {}) => ({
  id: 7, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, invoice: 1, invoice_number: "208", invoice_date: "2025-06-10",
  note_number: "CN/2025-26/1", note_date: "2025-06-15", total_amount: "4120.00", lines: [], ...over,
});
const answer = (notes: unknown[]) => get.mockImplementation(async (url: string) => ({
  data: url.startsWith("credit-notes/") ? { count: notes.length, next: null, results: notes } : {},
}));

afterEach(() => { get.mockReset(); pdfs.length = 0; mobile.on = false; });

function renderStatement() {
  render(
    <MemoryRouter initialEntries={["/billing/customer/5/statement"]}>
      <Routes>
        <Route element={<Outlet context={{ selectedFY: "2025-26" }} />}>
          <Route path="/billing/customer/:id/statement" element={<CustomerStatement />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}
const rowOf = (text: string) => screen.getByRole("link", { name: text }).closest("tr") as HTMLElement;

describe("a credit note on the customer statement (C-30)", () => {
  it("asks for the party's notes, every page", async () => {
    answer([note()]);
    renderStatement();
    await screen.findByText("Transactions (3)");
    const asked = get.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("credit-notes/"));
    expect(asked).toEqual(["credit-notes/?customer=5&page_size=200&page=1"]);
  });

  it("is a row on its date, against its bill, that lowers the running total", async () => {
    answer([note()]);
    renderStatement();
    await screen.findByText("Transactions (3)");
    const link = screen.getByRole("link", { name: "Credit note CN/2025-26/1 against bill 208" });
    expect(link).toHaveAttribute("href", "/billing/credit-note/7");
    const rows = [...document.querySelectorAll("tbody tr")].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent));
    // The sale, then the note five days on, then the purchase.
    expect(rows.map((r) => [r[1], r[4], r[5], r[6]])).toEqual([
      ["208", "Sale", "₹10,000.00", "₹10,000.00"],
      ["Credit note CN/2025-26/1 against bill 208", "Credit note", "₹4,120.00", "₹5,880.00"],
      ["P-1", "Purchase", "₹1,000.00", "₹4,880.00"],
    ]);
    expect(within(rowOf("Credit note CN/2025-26/1 against bill 208")).getByText("KIRAN GOLD HOUSE")).toBeInTheDocument();
  });

  it("takes the notes off the net, and says so", async () => {
    answer([note()]);
    renderStatement();
    await screen.findByText("Transactions (3)");
    expect(screen.getByText("Net billed").closest("div")).toHaveAttribute("title", "Sales less credit notes and purchases: ₹4,880.00");
    expect(screen.getByText(/1 credit note for goods that came back take ₹4,120\.00 off\./)).toBeInTheDocument();
  });

  it("keeps to the period and the firm picked", async () => {
    answer([note(), note({ id: 8, note_number: "CN/2024-25/9", note_date: "2025-03-20" }),
      note({ id: 9, business: 2, business_name: "AARAV JEWELLERS", note_number: "AJ/CN/1", note_date: "2025-08-01" })]);
    renderStatement();
    // It opens on the bills' one firm: AARAV's note is another firm's, and the other note is last year's.
    await waitFor(() => expect(screen.getByDisplayValue("KIRAN GOLD HOUSE")).toBeInTheDocument());
    await screen.findByText("Transactions (3)");
    expect(screen.queryByText(/AJ\/CN\/1/)).toBeNull();
    expect(screen.queryByText(/CN\/2024-25\/9/)).toBeNull();
    fireEvent.change(screen.getByDisplayValue("KIRAN GOLD HOUSE"), { target: { value: "all" } });
    await screen.findByText("Transactions (4)");
    expect(screen.getByRole("link", { name: "Credit note AJ/CN/1 against bill 208" })).toBeInTheDocument();
    expect(screen.queryByText(/CN\/2024-25\/9/)).toBeNull();
  });

  it("is on the phone's list too", async () => {
    mobile.on = true;
    answer([note()]);
    renderStatement();
    const link = await screen.findByRole("link", { name: /Credit note CN\/2025-26\/1 against bill 208/ });
    expect(link).toHaveAttribute("href", "/billing/credit-note/7");
    expect(within(link).getByText("₹5,880.00")).toBeInTheDocument();
  });

  it("goes into the PDF with the same running total", async () => {
    answer([note()]);
    renderStatement();
    await screen.findByText("Transactions (3)");
    fireEvent.click(screen.getByRole("button", { name: /PDF/ }));
    await waitFor(() => expect(pdfs).toHaveLength(1));
    expect(pdfs[0].invoices.map((r) => [r.invoiceNumber, r.amount, r.balance])).toEqual([["208", 10000, 10000], ["CN/2025-26/1", 4120, 5880], ["P-1", 1000, 4880]]);
    // Sales, less the notes and the purchases, is the screen's net; the notes have their own total.
    expect(pdfs[0].totals).toEqual({ outward: 10000, inward: 1000, notes: 4120, net: 4880 });
  });
});
