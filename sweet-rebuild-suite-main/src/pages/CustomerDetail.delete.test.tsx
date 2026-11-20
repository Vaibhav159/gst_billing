/**
 * The customer page deletes the customer through the server itself (review of D-11, S4): it loaded up to 1,000
 * customers with their figures for its Delete button alone. Its data-store mock has no customer list, so the page
 * can't ask for one.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import CustomerDetail from "./CustomerDetail";
import { renderRoutes } from "@/test/renderRoutes";

const { del } = vi.hoisted(() => ({ del: vi.fn(() => Promise.resolve({})) }));

vi.mock("@/hooks/useDataStore", () => ({
  useCustomer: () => ({ item: { id: "5", name: "ASHA DEVI", gst_number: "", state_name: "RAJASTHAN" }, isLoading: false }),
  useBusinesses: () => ({ items: [] }),
  useInvoices: () => ({ items: [], totalCount: 0 }),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: true }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), delete: del } }));

const Layout = () => <Outlet context={{ selectedFY: "2026-27", setSelectedFY: () => {} }} />;

describe("the customer page's Delete (review of D-11, S4)", () => {
  it("deletes through the server, with no customer list loaded, then opens the customers list", async () => {
    renderRoutes([{ element: <Layout />, children: [
      { path: "/billing/customer/list", element: <p>The customers list</p> },
      { path: "/billing/customer/:id", element: <CustomerDetail /> },
    ] }], ["/billing/customer/5"]);
    fireEvent.click((await screen.findAllByRole("button", { name: /Delete/ }))[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(del).toHaveBeenCalledWith("customers/5/"));
    expect(await screen.findByText("The customers list")).toBeInTheDocument();
  });
});
