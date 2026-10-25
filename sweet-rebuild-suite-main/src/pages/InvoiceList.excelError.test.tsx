/**
 * The bill list's Excel says when it can't be made (C-10): it made no file, said nothing, and still toasted
 * "Excel Exported".
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({
    items: [], remove: () => {}, isLoading: false, isLoadingMore: false, hasMore: false, loadMore: () => {},
    totalCount: 0, error: null, refetch: () => {},
  }),
  useBusinesses: () => ({ items: [] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: () => ({ data: null, isLoading: false, error: null }),
  fetchAllInvoices: () => Promise.resolve([]),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ role: "admin", isAdmin: true, canDelete: false }) }));
vi.mock("@/utils/generateReportExcel", () => ({
  downloadReportExcel: () => { throw new Error("Sheet name cannot contain : \\\\ / ? * [ ]"); },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));

describe("InvoiceList's Excel (C-10)", () => {
  it("says so when it can't be made, and not that it was", async () => {
    render(
      <MemoryRouter initialEntries={["/billing/invoice/list"]}>
        <Routes><Route element={<Outlet context={{ selectedFY: "2026-27" }} />}><Route path="/billing/invoice/list" element={<InvoiceList />} /></Route></Routes>
      </MemoryRouter>,
    );
    fireEvent.keyDown(screen.getByTitle("Export the filtered list"), { key: "Enter" });
    fireEvent.click(await screen.findByText("Export to Excel"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't make the Excel", variant: "destructive" })));
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Excel Exported" }));
  });
});
