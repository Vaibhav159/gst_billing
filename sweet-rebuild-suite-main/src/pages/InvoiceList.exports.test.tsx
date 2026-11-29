/**
 * The invoice list's three exports say how many bills they hold, "1 invoice" and not "1 invoices" (B-37), and the
 * selection's counts the rows it holds once a sort has dropped some (review of B-14, M1). Each CSV heads the columns it
 * fills, in order. No test held any of this: "1 invoices", the selection's size, and a heading row without "Payment",
 * which puts every later value under the wrong heading, passed them all (review of B-37, F5; S-3).
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";

const { toast, csvs, shown, notesFor, excel } = vi.hoisted(() => {
  const bill = (n: number) => ({
    id: String(n), invoiceNumber: `KGH/2026-27/${n}`, invoice_date: "2026-10-05", customerName: "LOCAL BUYER",
    businessId: "14", businessName: "KIRAN GOLD HOUSE", type: "OUTWARD", paymentMode: "cash",
    subtotal: n * 100, totalTax: 0, roundedOff: 0, total: n * 100, items: [], lineItemCount: 1,
  });
  // Bills 1-3, two to a page: newest first 3 and 2, by amount low to high 1 and 2.
  return {
    toast: vi.fn(), csvs: [] as string[],
    notesFor: vi.fn(() => Promise.resolve([{ id: 7, note_number: "CN/2026-27/1" }])),
    excel: vi.fn(),
    shown: { newest: [bill(3), bill(2)], cheapest: [bill(1), bill(2)], one: [bill(1)] },
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: (filters: { ordering?: string }) => {
    const items = filters.ordering === "total_amount" ? shown.cheapest : shown.newest;
    return {
      items, remove: () => {}, isLoading: false, isLoadingMore: false, hasMore: true, loadMore: () => {},
      totalCount: 3, error: null, refetch: () => {},
    };
  },
  useBusinesses: () => ({ items: [] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: () => ({ data: null, isLoading: false, error: null }),
  // The filters the menu's exports are asked for match one bill.
  fetchAllInvoices: () => Promise.resolve(shown.one),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ role: "admin", isAdmin: true, canDelete: false }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/utils/creditNotesForExport", () => ({ creditNotesForExport: notesFor }));
vi.mock("@/utils/generateReportExcel", () => ({ downloadReportExcel: excel }));
vi.mock("@/utils/csv", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/csv")>()),
  downloadCSV: (text: string) => { csvs.push(text); },
}));

beforeEach(() => { toast.mockClear(); csvs.length = 0; notesFor.mockClear(); excel.mockClear(); });

function renderList() {
  render(
    <MemoryRouter initialEntries={["/billing/invoice/list"]}>
      <Routes>
        <Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
          <Route path="/billing/invoice/list" element={<InvoiceList />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

async function fromTheMenu(item: string) {
  fireEvent.keyDown(screen.getByTitle("Export the filtered list"), { key: "Enter" });
  fireEvent.click(await screen.findByText(item));
}

describe("InvoiceList's exports of one bill (review of B-37, F5; S-3)", () => {
  it("say 1 invoice in the CSV's toast, under the CSV's whole heading row", async () => {
    renderList();
    await fromTheMenu("Export to CSV");
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "Exported", description: "1 invoice exported to CSV" }));
    expect(csvs[0].split("\n")[0]).toBe("Invoice #,Date,Customer,Business,Type,Payment,Subtotal,Tax,Round off,Total,GST Type");
  });

  it("say 1 invoice in the Excel's toast", async () => {
    renderList();
    await fromTheMenu("Export to Excel");
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "Excel Exported", description: "1 invoice" }));
  });

  it("hand the Excel the period's credit notes, for the list's firm, party and year (C-30)", async () => {
    renderList();
    await fromTheMenu("Export to Excel");
    await waitFor(() => expect(excel).toHaveBeenCalled());
    expect(notesFor).toHaveBeenCalledWith(expect.objectContaining({ startDate: "2026-04-01", endDate: "2027-03-31" }));
    expect(excel.mock.calls[0][0].creditNotes).toEqual([{ id: 7, note_number: "CN/2026-27/1" }]);
  });
});

describe("InvoiceList's export of a selection a sort has cut (review of B-37, F5; S-3)", () => {
  it("counts and holds the bills still selected", async () => {
    renderList();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select every invoice shown" }));
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    // Amount, high to low and then low to high: bill 3 is no longer shown.
    fireEvent.click(screen.getByRole("button", { name: /^Amount/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Amount/ }));
    expect(await screen.findByText("1 selected")).toBeInTheDocument();
    // The selection bar's Export, not the menu's (titled "Export the filtered list").
    fireEvent.click(screen.getAllByRole("button", { name: /^Export$/ }).find((button) => !button.title) as HTMLElement);
    expect(toast).toHaveBeenCalledWith({ title: "Exported", description: "1 invoice exported" });
    expect(csvs[0].split("\n")).toEqual([
      "Invoice #,Date,Customer,Business,Type,Total",
      "KGH/2026-27/2,2026-10-05,LOCAL BUYER,KIRAN GOLD HOUSE,OUTWARD,200",
    ]);
  });
});
