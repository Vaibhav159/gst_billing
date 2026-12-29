/**
 * Export on the Businesses list downloads the firms it shows (D-10): it said "CSV Exported · 3 exported." and
 * downloaded nothing. The file goes through the formula-safe CSV helper (B-43) and is named for the year its figures
 * are for.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import BusinessList from "./BusinessList";
import { renderRoutes } from "@/test/renderRoutes";

const { csv, list, firms } = vi.hoisted(() => ({
  csv: { toCSV: vi.fn((rows: unknown[][]) => JSON.stringify(rows)), downloadCSV: vi.fn() },
  list: { hasMore: false, fetchAll: vi.fn() },
  firms: [
    { id: "7", name: "KIRAN GOLD HOUSE", gst_number: "08AAAAA0000A1Z5", pan_number: "AAAAA0000A", mobile_number: "9876543210",
      email: "kiran@example.com", state_name: "RAJASTHAN", address: "Bapu Bazaar, Udaipur",
      total_revenue: 4330385.25, total_purchases: 1200000, invoice_count: 63, customer_count: 21 },
    { id: "8", name: "LODHA JEWELLERS", gst_number: "24BBBBB0000B1Z5", pan_number: "", mobile_number: "9123456780", email: "",
      state_name: "GUJARAT", address: "Surat", total_revenue: 0, total_purchases: 0, invoice_count: 0, customer_count: 0 },
  ],
}));

vi.mock("@/utils/csv", () => csv);
vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: firms, totalCount: list.hasMore ? 16 : firms.length, hasMore: list.hasMore, fetchAll: list.fetchAll,
    loadMore: vi.fn(), isLoadingMore: false, remove: vi.fn(), isLoading: false, error: null, refetch: vi.fn() }),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: false, isAdmin: false }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

afterEach(() => {
  csv.toCSV.mockClear();
  csv.downloadCSV.mockClear();
  list.fetchAll.mockReset();
  list.hasMore = false;
});

const HEADER = ["Name", "GSTIN", "PAN", "Mobile", "Email", "State", "Address", "Revenue", "Purchases", "Invoices", "Customers"];
const KIRAN = ["KIRAN GOLD HOUSE", "08AAAAA0000A1Z5", "AAAAA0000A", "9876543210", "kiran@example.com", "RAJASTHAN",
  "Bapu Bazaar, Udaipur", 4330385.25, 1200000, 63, 21];
const LODHA = ["LODHA JEWELLERS", "24BBBBB0000B1Z5", "", "9123456780", "", "GUJARAT", "Surat", 0, 0, 0, 0];

const Layout = () => <Outlet context={{ selectedFY: "2026-27", setSelectedFY: () => {} }} />;
const open = () => renderRoutes([{ element: <Layout />, children: [{ path: "/billing/business/list", element: <BusinessList /> }] }],
  ["/billing/business/list"]);

async function exportIt() {
  fireEvent.click(screen.getByRole("button", { name: /Export/ }));
  await waitFor(() => expect(csv.downloadCSV).toHaveBeenCalledTimes(1));
  return { rows: csv.toCSV.mock.calls[0][0], name: csv.downloadCSV.mock.calls[0][1] };
}

describe("Export on the Businesses list (D-10)", () => {
  it("downloads the firms the search shows, with the year's figures", async () => {
    open();
    fireEvent.change(screen.getByPlaceholderText("Search..."), { target: { value: "kiran" } });
    const { rows, name } = await exportIt();
    expect(rows).toEqual([HEADER, KIRAN]);
    expect(name).toBe("ALL-FIRMS_FY2026-27_businesses.csv");
  });

  it("holds only the State picked's firms", async () => {
    open();
    fireEvent.change(screen.getByDisplayValue("All States"), { target: { value: "GUJARAT" } });
    const { rows } = await exportIt();
    expect(rows).toEqual([HEADER, LODHA]);
  });

  it("holds every firm past the first page the list loaded", async () => {
    list.hasMore = true;
    list.fetchAll.mockResolvedValue([...firms, { id: "9", name: "SHARMA GOLD", state_name: "RAJASTHAN" }]);
    open();
    const { rows } = await exportIt();
    expect(list.fetchAll).toHaveBeenCalledTimes(1);
    expect(rows.map((r: unknown[]) => r[0])).toEqual(["Name", "KIRAN GOLD HOUSE", "LODHA JEWELLERS", "SHARMA GOLD"]);
  });
});
