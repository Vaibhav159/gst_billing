/**
 * The bill list's CSV names the tax each bill stores (B-39). It read the prediction from the party: the list gives
 * no lines, so it fetches them for the export, as the Excel does.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";

const { asked, csvs } = vi.hoisted(() => ({ asked: [] as unknown[], csvs: [] as string[] }));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({
    items: [], remove: () => {}, isLoading: false, isLoadingMore: false, hasMore: false, loadMore: () => {},
    totalCount: 0, error: null, refetch: () => {},
  }),
  useBusinesses: () => ({ items: [] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: () => ({ data: null, isLoading: false, error: null }),
  fetchAllInvoices: (_filters: unknown, opts: unknown) => {
    asked.push(opts);
    // IGST stored; the party now predicts a local supply.
    return Promise.resolve([{
      id: "9", invoiceNumber: "31", invoice_date: "2026-07-15", customerName: "LOCAL BUYER", businessName: "KIRAN", type: "OUTWARD",
      // Rs 10,000.39 + 300.01 of lines, billed Rs 10,300.
      paymentMode: "bank", subtotal: 10000.39, totalTax: 300.01, roundedOff: -0.4, total: 10300, isIGST: false,
      items: [{ cgst: 0, sgst: 0, igst: 300 }],
    }]);
  },
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ role: "admin", isAdmin: true, canDelete: false }) }));
vi.mock("@/utils/csv", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/csv")>()),
  downloadCSV: (text: string) => { csvs.push(text); },
}));

describe("InvoiceList's CSV (B-39)", () => {
  it("says the GST type each bill stores", async () => {
    render(
      <MemoryRouter initialEntries={["/billing/invoice/list"]}>
        <Routes>
          <Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
            <Route path="/billing/invoice/list" element={<InvoiceList />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.keyDown(screen.getByTitle("Export the filtered list"), { key: "Enter" });
    fireEvent.click(await screen.findByText("Export to CSV"));
    await waitFor(() => expect(csvs).toHaveLength(1));
    expect(asked).toEqual([{ withItems: true }]);
    expect(csvs[0].trim().split("\n")[1]).toMatch(/,IGST$/);
    // A total is its subtotal, tax and round-off: without the round-off no row added up (review of G8, M3).
    expect(csvs[0]).toContain("Subtotal,Tax,Round off,Total,GST Type");
    expect(csvs[0].trim().split("\n")[1]).toContain("10000.39,300.01,-0.4,10300,IGST");
  });

  // Review S-1: the Excel and the PDF say "Bank"; the CSV said "bank".
  it("names each bill's payment as the Excel and the PDF name it (B-29)", async () => {
    csvs.length = 0;
    render(
      <MemoryRouter initialEntries={["/billing/invoice/list"]}>
        <Routes>
          <Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
            <Route path="/billing/invoice/list" element={<InvoiceList />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.keyDown(screen.getByTitle("Export the filtered list"), { key: "Enter" });
    fireEvent.click(await screen.findByText("Export to CSV"));
    await waitFor(() => expect(csvs).toHaveLength(1));
    expect(csvs[0].trim().split("\n")[1]).toContain(",OUTWARD,Bank,10000.39,");
  });
});
