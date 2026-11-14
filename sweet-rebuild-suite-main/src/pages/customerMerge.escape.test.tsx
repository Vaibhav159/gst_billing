/**
 * Escape closes the Merge Customers pop-up (D-20), on the customer list and on the customer form, as it closes the
 * app's other pop-ups.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import CustomerList from "./CustomerList";
import CustomerForm from "./CustomerForm";
import { renderRoutes } from "@/test/renderRoutes";

vi.mock("@/hooks/useDataStore", () => {
  const customers = [
    { id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN", mobile_number: "", businesses: [] },
    { id: "6", name: "LOCAL BUYER 2", gst_number: "", state_name: "RAJASTHAN", mobile_number: "", businesses: [] },
  ];
  return {
    useCustomers: () => ({ items: customers, totalCount: customers.length, hasMore: false, loadMore: vi.fn(), isLoadingMore: false, create: vi.fn(), update: vi.fn(), remove: vi.fn(), isLoading: false, error: null, refetch: vi.fn() }),
    useCustomer: (id?: string) => ({ item: customers.find((c) => c.id === id) }),
    useBusinesses: () => ({ items: [], isLoading: false }),
    useInvoices: () => ({ items: [] }),
    generateId: (prefix: string) => `${prefix}1`,
  };
});
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: true, canEdit: true, isAdmin: true, role: "admin" }) }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));

// The app layout hands its pages the FY through the outlet.
const Layout = () => <Outlet context={{ selectedFY: "2026-27", setSelectedFY: () => {} }} />;
const open = (path: string, element: React.ReactNode, entry = path) => renderRoutes([{ element: <Layout />, children: [{ path, element }] }], [entry]);
const mergeTitle = () => screen.queryByRole("heading", { name: "Merge Customers" });

describe("Escape on the Merge Customers pop-up", () => {
  it("closes it on the customer list", async () => {
    open("/billing/customer/list", <CustomerList />);
    fireEvent.click(await screen.findByRole("button", { name: /^Merge$/ }));
    expect(mergeTitle()).not.toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(mergeTitle()).toBeNull());
  });

  it("closes it on the customer form", async () => {
    open("/billing/customer/edit/:id", <CustomerForm />, "/billing/customer/edit/5");
    fireEvent.click(screen.getByRole("button", { name: /Merge Customer$/ }));
    expect(mergeTitle()).not.toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(mergeTitle()).toBeNull());
  });
});
