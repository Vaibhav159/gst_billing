/**
 * Export on the Customers list downloads the customers it shows (D-10): it said "CSV Exported · 51 exported." and
 * downloaded nothing. The file goes through the formula-safe CSV helper (B-43) and is named for the firm picked and
 * the year its figures are for.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import CustomerList from "./CustomerList";
import { renderRoutes } from "@/test/renderRoutes";

const { csv, list, customers } = vi.hoisted(() => ({
  csv: { toCSV: vi.fn((rows: unknown[][]) => JSON.stringify(rows)), downloadCSV: vi.fn() },
  list: { hasMore: false, fetchAll: vi.fn() },
  customers: [
    { id: "1", name: "RAMESH JEWELLERS", mobile_number: "9876543210", gst_number: "08AAAAA0000A1Z5", pan_number: "AAAAA0000A",
      email: "ramesh@example.com", state_name: "RAJASTHAN", address: "Johari Bazaar, Jaipur", businesses: ["7", "8"],
      total_revenue: 125000.5, invoice_count: 4 },
    { id: "2", name: "ASHA DEVI", mobile_number: "9123456780", gst_number: "", pan_number: "", email: "", state_name: "RAJASTHAN",
      address: "", businesses: ["8"], total_revenue: 0, invoice_count: 0 },
  ],
}));

vi.mock("@/utils/csv", () => csv);
vi.mock("@/hooks/useDataStore", () => ({
  useCustomers: () => ({ items: customers, totalCount: list.hasMore ? 1001 : customers.length, hasMore: list.hasMore, fetchAll: list.fetchAll,
    loadMore: vi.fn(), isLoadingMore: false, remove: vi.fn(), isLoading: false, error: null, refetch: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "7", name: "KIRAN GOLD HOUSE" }, { id: "8", name: "LODHA JEWELLERS" }], isLoading: false }),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: false, isAdmin: false }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

afterEach(() => {
  csv.toCSV.mockClear();
  csv.downloadCSV.mockClear();
  list.fetchAll.mockReset();
  list.hasMore = false;
});

// The figures are each customer's across all firms, whatever firm the file is named for (review of D-10, M1).
const HEADER = ["Name", "Mobile", "GSTIN", "PAN", "Email", "State", "Address", "Firms", "Sales FY2026-27, all firms (₹)",
  "Bills (sales + purchases), all firms"];
const RAMESH = ["RAMESH JEWELLERS", "9876543210", "08AAAAA0000A1Z5", "AAAAA0000A", "ramesh@example.com", "RAJASTHAN",
  "Johari Bazaar, Jaipur", "KIRAN GOLD HOUSE; LODHA JEWELLERS", 125000.5, 4];
const ASHA = ["ASHA DEVI", "9123456780", "", "", "", "RAJASTHAN", "", "LODHA JEWELLERS", 0, 0];

const Layout = () => <Outlet context={{ selectedFY: "2026-27", setSelectedFY: () => {} }} />;
const open = () => renderRoutes([{ element: <Layout />, children: [{ path: "/billing/customer/list", element: <CustomerList /> }] }],
  ["/billing/customer/list"]);

async function exportIt() {
  fireEvent.click(screen.getByRole("button", { name: /Export/ }));
  await waitFor(() => expect(csv.downloadCSV).toHaveBeenCalledTimes(1));
  return { rows: csv.toCSV.mock.calls[0][0], name: csv.downloadCSV.mock.calls[0][1] };
}

describe("Export on the Customers list (D-10)", () => {
  it("downloads the customers the search shows, with their firms and the year's figures", async () => {
    open();
    fireEvent.change(screen.getByPlaceholderText("Search name, GST, phone, email..."), { target: { value: "ramesh" } });
    const { rows, name } = await exportIt();
    expect(rows).toEqual([HEADER, RAMESH]);
    expect(name).toBe("ALL-FIRMS_FY2026-27_customers.csv");
  });

  it("holds only the firm picked's customers, and names that firm", async () => {
    open();
    fireEvent.change(screen.getByDisplayValue("All Businesses"), { target: { value: "8" } });
    fireEvent.change(screen.getByPlaceholderText("Search name, GST, phone, email..."), { target: { value: "asha" } });
    const { rows, name } = await exportIt();
    expect(rows).toEqual([HEADER, ASHA]);
    expect(name).toBe("LODHA-JEWELLERS_FY2026-27_customers.csv");
  });

  it("holds every customer past the first 1,000 the list loaded, in the list's order", async () => {
    list.hasMore = true;
    list.fetchAll.mockResolvedValue([...customers, { id: "1001", name: "ZAVERI BROTHERS", businesses: [], total_revenue: 900, invoice_count: 1 }]);
    open();
    const { rows } = await exportIt();
    expect(list.fetchAll).toHaveBeenCalledTimes(1);
    expect(rows.map((r: unknown[]) => r[0])).toEqual(["Name", "ASHA DEVI", "RAMESH JEWELLERS", "ZAVERI BROTHERS"]);
  });
});
