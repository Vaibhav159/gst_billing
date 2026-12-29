/**
 * The firms page's Customers tile counts each customer once, as the server counts them (D-27), and this page alone
 * asks the server for that count (round-2 review S-7).
 */
import { screen, waitFor } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BusinessList from "./BusinessList";
import { renderRoutes } from "@/test/renderRoutes";

const { get } = vi.hoisted(() => ({
  get: vi.fn((url: string) => Promise.resolve({ data: {
    count: 2, next: null, previous: null,
    results: [
      { id: 7, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN", customer_count: 21,
        total_revenue: 0, total_purchases: 0, invoice_count: 0 },
      { id: 8, name: "LODHA JEWELLERS", gst_number: "08BBBBB0000B1Z5", state_name: "RAJASTHAN", customer_count: 4,
        total_revenue: 0, total_purchases: 0, invoice_count: 0 },
    ],
    ...(url.includes("unique_customers=1") ? { unique_customers: 23 } : {}),
  } })),
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: false, isAdmin: false }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

beforeEach(() => {
  localStorage.setItem("gst_access_token", "t");
  get.mockClear();
});

const Layout = () => <Outlet context={{ selectedFY: "2026-27", setSelectedFY: () => {} }} />;
const tile = (label: string) =>
  [...document.querySelectorAll(".stat-card")].find((t) => t.querySelector("p")!.textContent === label) as HTMLElement;

describe("the Businesses page's Customers tile (D-27)", () => {
  it("asks for the customers counted once, and shows the server's count", async () => {
    renderRoutes([{ element: <Layout />, children: [{ path: "/billing/business/list", element: <BusinessList /> }] }],
      ["/billing/business/list"]);
    await screen.findByText("KIRAN GOLD HOUSE");
    // 21 and 4 linked, two of them to both firms.
    await waitFor(() => expect(tile("Customers")).toHaveTextContent("Customers23"));
    expect(tile("Customers")).toHaveAttribute("title", "23 unique customers");
    expect(get).toHaveBeenCalledWith("businesses/?start_date=2026-04-01&end_date=2027-03-31&unique_customers=1");
  });
});
