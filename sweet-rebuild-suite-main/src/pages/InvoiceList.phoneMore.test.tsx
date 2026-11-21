/**
 * The phone invoice list had no QR Verify, Bulk PDF or export, and no month or sort (B-20): the desktop's buttons
 * beside its title, its month pills and its sorting headers had no phone twin. Board "InvoiceList" (B-20, P1-g): a ⋯ at
 * the title row's right opens QR Verify, Bulk PDF, Export to CSV and Export to Excel, each doing what the desktop's
 * does; the filter sheet gains Month and Sort under FY · Type · Payment · Business · Customer. Easy mode shows the same
 * list. Every role reads and exports (D-14), so the ⋯ is everyone's.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";
import type { InvoiceFilters } from "@/hooks/useDataStore";

const { asked, exported, toast, csvs, excels, who } = vi.hoisted(() => ({
  asked: [] as (InvoiceFilters & { ordering?: string })[],
  exported: [] as { filters: InvoiceFilters; opts: unknown }[],
  toast: vi.fn(),
  csvs: [] as { text: string; name: string }[],
  excels: [] as { data: { invoices: unknown[]; period: string; creditNotes?: unknown[] }; name: string; opts: unknown }[],
  who: { role: "admin" },
}));
const BILL = {
  id: "9", invoiceNumber: "KGH/2026-27/9", invoice_date: "2026-09-05", customerName: "LOCAL BUYER", businessId: "14",
  businessName: "KIRAN GOLD HOUSE", type: "OUTWARD", paymentMode: "cash", subtotal: 900, totalTax: 27, roundedOff: 0,
  total: 927, items: [], lineItemCount: 1,
};

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: (f: InvoiceFilters & { ordering?: string }) => {
    asked.push(f);
    return {
      items: [], remove: vi.fn(), isLoading: false, isLoadingMore: false, hasMore: false, loadMore: vi.fn(),
      totalCount: 3, error: null, refetch: vi.fn(),
    };
  },
  useBusinesses: () => ({ items: [] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: () => ({ data: null, isLoading: false, error: null, refetch: vi.fn() }),
  fetchAllInvoices: (filters: InvoiceFilters, opts: unknown) => { exported.push({ filters, opts }); return Promise.resolve([BILL]); },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/utils/csv", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/csv")>()),
  downloadCSV: (text: string, name: string) => { csvs.push({ text, name }); },
}));
// The period's credit notes go into the Excel with the bills (the features lane's F13, moved into the export the
// desktop and the phone's ⋯ share when the lane moved onto this PR).
vi.mock("@/utils/creditNotesForExport", () => ({ creditNotesForExport: () => Promise.resolve([{ id: 7, note_number: "CN/2026-27/1" }]) }));
vi.mock("@/utils/generateReportExcel", () => ({
  downloadReportExcel: (data: { invoices: unknown[]; period: string }, name: string, opts: unknown) => { excels.push({ data, name, opts }); },
}));

afterEach(() => {
  asked.length = 0; exported.length = 0; csvs.length = 0; excels.length = 0;
  toast.mockClear();
  who.role = "admin";
});

function renderList() {
  render(
    <MemoryRouter initialEntries={["/billing/invoice/list"]}>
      <Routes>
        <Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
          <Route path="/billing/invoice/list" element={<InvoiceList />} />
          <Route path="/billing/qr-scanner" element={<p>QR SCANNER</p>} />
          <Route path="/billing/bulk-pdf" element={<p>BULK PDF</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}
const follows = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const more = () => screen.getByRole("button", { name: "More actions" });
async function openMore() {
  // Radix opens a menu from the keyboard as well as the pointer; jsdom has no pointer events.
  fireEvent.keyDown(more(), { key: "Enter" });
  return screen.findByRole("menu");
}
const openFilters = () => fireEvent.click(screen.getByRole("button", { name: "Filter invoices" }));
const last = () => asked[asked.length - 1];

describe("the phone invoice list's ⋯ (B-20)", () => {
  it("sits at the right of the title row, before the imports", () => {
    renderList();
    const title = screen.getByRole("heading", { name: "Invoices" });
    const row = title.parentElement!.parentElement!;
    expect(row).toContainElement(more());
    expect(row).toContainElement(screen.getByText("3 invoices · FY 2026-27"));
    expect(follows(title, more())).toBe(true);
    expect(follows(more(), screen.getByRole("link", { name: "Read bill photos" }))).toBe(true);
    // 44 px to tap, drawn as the filter button beside the search is.
    expect(more()).toHaveClass("w-11", "h-11", "rounded-xl", "border-border");
  });

  it("opens QR Verify, Bulk PDF, Export to CSV and Export to Excel, in the board's order", async () => {
    renderList();
    const menu = await openMore();
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent?.trim()))
      .toEqual(["QR Verify", "Bulk PDF", "Export to CSV", "Export to Excel"]);
    expect(within(menu).getByRole("menuitem", { name: "QR Verify" })).toHaveAttribute("href", "/billing/qr-scanner");
    expect(within(menu).getByRole("menuitem", { name: "Bulk PDF" })).toHaveAttribute("href", "/billing/bulk-pdf");
  });

  it("goes to QR Verify, as the desktop's link does", async () => {
    renderList();
    fireEvent.click(within(await openMore()).getByRole("menuitem", { name: "QR Verify" }));
    expect(await screen.findByText("QR SCANNER")).toBeInTheDocument();
  });

  it("goes to Bulk PDF", async () => {
    renderList();
    fireEvent.click(within(await openMore()).getByRole("menuitem", { name: "Bulk PDF" }));
    expect(await screen.findByText("BULK PDF")).toBeInTheDocument();
  });

  it("exports every bill the filters match to CSV, as the desktop's Export to CSV does", async () => {
    renderList();
    fireEvent.click(within(await openMore()).getByRole("menuitem", { name: "Export to CSV" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "Exported", description: "1 invoice exported to CSV" }));
    expect(exported[0].opts).toEqual({ withItems: true });
    expect(exported[0].filters.fyFilter).toBe("2026-27");
    expect(csvs[0].text.split("\n")[0]).toBe("Invoice #,Date,Customer,Business,Type,Payment,Subtotal,Tax,Round off,Total,GST Type");
    expect(csvs[0].name).toMatch(/\.csv$/);
  });

  it("exports them to Excel, as the desktop's Export to Excel does", async () => {
    renderList();
    fireEvent.click(within(await openMore()).getByRole("menuitem", { name: "Export to Excel" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "Excel Exported", description: "1 invoice" }));
    expect(excels[0].data.invoices).toEqual([BILL]);
    expect(excels[0].data.creditNotes).toEqual([{ id: 7, note_number: "CN/2026-27/1" }]);
    expect(excels[0].data.period).toBe("FY 2026-27");
    expect(excels[0].name).toMatch(/GST-invoices.*\.xlsx$/);
    expect(excels[0].opts).toEqual({ includePayment: false });
  });

  it("is a viewer's too, all four items: they read and export (D-14)", async () => {
    who.role = "viewer";
    renderList();
    expect((await openMore()).querySelectorAll('[role="menuitem"]')).toHaveLength(4);
  });
});

describe("the phone filter sheet's Month and Sort (B-20)", () => {
  it("come after Customer, with All months and Newest first", () => {
    renderList();
    openFilters();
    const customer = screen.getByDisplayValue("All Customers");
    const month = screen.getByDisplayValue("All months");
    const sort = screen.getByDisplayValue("Newest first");
    expect([follows(customer, month), follows(month, sort)]).toEqual([true, true]);
    expect(within(month.parentElement!).getByText("Month")).toBeInTheDocument();
    expect(within(sort.parentElement!).getByText("Sort")).toBeInTheDocument();
  });

  it("offers the year's twelve months, April first, and picks one as a month pill does", () => {
    renderList();
    openFilters();
    const month = screen.getByDisplayValue("All months") as HTMLSelectElement;
    expect([...month.options].map((o) => o.text)).toEqual(["All months", "Apr 2026", "May 2026", "Jun 2026", "Jul 2026",
      "Aug 2026", "Sep 2026", "Oct 2026", "Nov 2026", "Dec 2026", "Jan 2027", "Feb 2027", "Mar 2027"]);
    fireEvent.change(month, { target: { value: "9" } });
    expect(last().monthFilter).toBe("9");
    expect(screen.getByText("3 invoices · Sep 2026")).toBeInTheDocument();
  });

  it("asks a year first under All FY, as the greyed pills do, and drops a month picked before", () => {
    renderList();
    openFilters();
    fireEvent.change(screen.getByDisplayValue("All months"), { target: { value: "9" } });
    fireEvent.change(screen.getByDisplayValue("FY 2026-27"), { target: { value: "all" } });
    const month = screen.getByDisplayValue("Pick a year first") as HTMLSelectElement;
    expect([...month.options].map((o) => o.text)).toEqual(["Pick a year first"]);
    expect(last().monthFilter).toBe("all");
  });

  it("sorts as the desktop's headers do, on the server", () => {
    renderList();
    openFilters();
    const sort = screen.getByDisplayValue("Newest first") as HTMLSelectElement;
    expect([...sort.options].map((o) => o.text)).toEqual(["Newest first", "Oldest first", "Amount, high to low",
      "Amount, low to high", "Invoice #, A to Z", "Invoice #, Z to A"]);
    expect(last().ordering).toBeUndefined();
    const orderings = [...sort.options].map((o) => {
      fireEvent.change(sort, { target: { value: o.value } });
      return last().ordering;
    });
    expect(orderings).toEqual([undefined, "invoice_date,created_at", "-total_amount", "total_amount", "invoice_number", "-invoice_number"]);
  });
});
