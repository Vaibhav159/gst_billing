/**
 * The bill list's Excel says when it can't be made (C-10): it made no file, said nothing, and still toasted
 * "Excel Exported".
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";

const { toast, excel } = vi.hoisted(() => ({ toast: vi.fn(), excel: { fails: true, customers: [] as unknown[] } }));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({
    items: [], remove: () => {}, isLoading: false, isLoadingMore: false, hasMore: false, loadMore: () => {},
    totalCount: 0, error: null, refetch: () => {},
  }),
  useBusinesses: () => ({ items: [] }),
  // The first 1,000 customers loaded, and more on the server.
  useCustomers: () => ({ items: [{ id: "1", name: "FIRST BUYER" }], hasMore: true }),
  useDashboardStats: () => ({ data: null, isLoading: false, error: null }),
  fetchAllInvoices: () => Promise.resolve([]),
  fetchAllPages: () => Promise.resolve([{ id: "1", name: "FIRST BUYER" }, { id: "1001", name: "LATE BUYER", pan_number: "ABCDE1234F" }]),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ role: "admin", isAdmin: true, canDelete: false }) }));
vi.mock("@/utils/creditNotesForExport", () => ({ creditNotesForExport: () => Promise.resolve([]) }));
vi.mock("@/utils/generateReportExcel", () => ({
  downloadReportExcel: (data: { customers: unknown[] }) => {
    if (excel.fails) throw new Error("Sheet name cannot contain : \\\\ / ? * [ ]");
    excel.customers = data.customers;
  },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));

const exportExcel = async () => {
  render(
    <MemoryRouter initialEntries={["/billing/invoice/list"]}>
      <Routes><Route element={<Outlet context={{ selectedFY: "2026-27" }} />}><Route path="/billing/invoice/list" element={<InvoiceList />} /></Route></Routes>
    </MemoryRouter>,
  );
  fireEvent.keyDown(screen.getByTitle("Export the filtered list"), { key: "Enter" });
  fireEvent.click(await screen.findByText("Export to Excel"));
};

beforeEach(() => toast.mockClear());

describe("InvoiceList's Excel (C-10)", () => {
  // Review of G6: a buyer past the first 1,000 lost their PAN in it.
  it("names every buyer, past the first 1,000 too", async () => {
    excel.fails = false;
    try {
      await exportExcel();
      await waitFor(() => expect(excel.customers).toEqual(expect.arrayContaining([expect.objectContaining({ id: "1001", pan_number: "ABCDE1234F" })])));
    } finally {
      excel.fails = true;
    }
  });

  it("says so when it can't be made, and not that it was", async () => {
    await exportExcel();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't make the Excel", variant: "destructive" })));
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Excel Exported" }));
  });
});
