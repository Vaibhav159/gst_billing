/**
 * Tiles and filters that say what they count (D-27). The Customers page's "VIP Customers" tile read customers' tags,
 * which the server doesn't send, so it was always 0, and the phone's Tag filter always showed "No customers found".
 * The Businesses page's "Customers" tile added up each firm's own count under "unique customers", so a customer who
 * buys from two firms counted twice; it now shows the server's count of each customer once.
 */
import { fireEvent, screen, within } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import CustomerList from "./CustomerList";
import BusinessList from "./BusinessList";
import { renderRoutes } from "@/test/renderRoutes";

const { phone, customers, firms } = vi.hoisted(() => ({
  phone: { on: false },
  customers: [
    { id: "1", name: "ASHA DEVI", state_name: "RAJASTHAN", businesses: ["7"], total_revenue: 1000, invoice_count: 1 },
    { id: "2", name: "RAMESH JEWELLERS", state_name: "GUJARAT", businesses: ["7", "8"], total_revenue: 3000, invoice_count: 2 },
  ],
  firms: [
    { id: "7", name: "KIRAN GOLD HOUSE", state_name: "RAJASTHAN", gst_number: "08AAGPL3375F1ZO", customer_count: 2 },
    { id: "8", name: "LODHA JEWELLERS", state_name: "RAJASTHAN", gst_number: "08BBBBB0000B1Z5", customer_count: 1 },
  ],
}));

vi.mock("@/hooks/useDataStore", () => ({
  useCustomers: () => ({ items: customers, totalCount: customers.length, hasMore: false, loadMore: vi.fn(), fetchAll: vi.fn(),
    isLoadingMore: false, remove: vi.fn(), isLoading: false, error: null, refetch: vi.fn() }),
  useBusinesses: () => ({ items: firms, totalCount: firms.length, uniqueCustomers: 2, hasMore: false, loadMore: vi.fn(),
    fetchAll: vi.fn(), isLoadingMore: false, remove: vi.fn(), isLoading: false, error: null, refetch: vi.fn() }),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: false, isAdmin: true }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));

afterEach(() => { phone.on = false; });

const Layout = () => <Outlet context={{ selectedFY: "2026-27", setSelectedFY: () => {} }} />;
const open = (path: string, element: React.ReactNode) => renderRoutes([{ element: <Layout />, children: [{ path, element }] }], [path]);
const tileLabels = (container: HTMLElement) =>
  [...container.querySelectorAll(".stat-card")].map((tile) => tile.querySelector("p")!.textContent);

describe("the Customers page's tiles and filters (D-27)", () => {
  it("are four on a desktop, with no VIP tile, in one row of four", () => {
    const { container } = open("/billing/customer/list", <CustomerList />);
    expect(tileLabels(container)).toEqual(["Total Customers", "Total Revenue", "Avg Revenue", "States Covered"]);
    expect(container.querySelector(".stat-card")!.parentElement!.className).toContain("md:grid-cols-4");
  });

  it("have no VIP tile on a phone, and no Tag filter", () => {
    phone.on = true;
    const { container } = open("/billing/customer/list", <CustomerList />);
    expect(tileLabels(container)).toEqual(["Total", "Revenue", "States"]);
    fireEvent.click(container.querySelector("button:has(svg.lucide-sliders-horizontal)")!);
    const sheet = screen.getByRole("dialog", { name: "Filters" });
    expect(within(sheet).getByText("Business")).toBeInTheDocument();
    expect(within(sheet).queryByText("Tag")).toBeNull();
  });
});

describe("the Businesses page's Customers tile (D-27)", () => {
  it("counts each customer once, as the server counts them", () => {
    const { container } = open("/billing/business/list", <BusinessList />);
    const tile = [...container.querySelectorAll(".stat-card")].find((t) => t.querySelector("p")!.textContent === "Customers")!;
    // The firms' own counts add up to 3: RAMESH buys from both.
    expect(tile).toHaveTextContent("Customers2");
    expect(tile).toHaveAttribute("title", "2 unique customers");
  });
});
