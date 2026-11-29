/**
 * The Merge pop-up's loose ends (D-26). "Merge Existing Customers" on a new customer did nothing: no request went and
 * the pop-up stayed open. Editors saw Merge, on the form and the list, though the server lets only an admin merge. And
 * the form's pop-up counted each customer's bills and sales from the shop's latest 50 bills, which it loaded on every
 * open.
 */
import { fireEvent, screen, within } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import CustomerForm from "./CustomerForm";
import CustomerList from "./CustomerList";
import { renderRoutes } from "@/test/renderRoutes";

const { perm, invoices, customers } = vi.hoisted(() => ({
  perm: { isAdmin: true },
  invoices: vi.fn(() => ({ items: [] })),
  customers: [
    { id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN", mobile_number: "", businesses: [],
      invoice_count: 12, total_revenue: 250000 },
    { id: "6", name: "LOCAL BUYER 2", gst_number: "", state_name: "RAJASTHAN", mobile_number: "", businesses: [],
      invoice_count: 63, total_revenue: 4330385 },
  ],
}));

vi.mock("@/hooks/useDataStore", () => ({
  useCustomers: () => ({ items: customers, totalCount: customers.length, hasMore: false, loadMore: vi.fn(), isLoadingMore: false,
    create: vi.fn(), update: vi.fn(), remove: vi.fn(), isLoading: false, error: null, refetch: vi.fn() }),
  useCustomer: (id?: string) => ({ item: customers.find((c) => c.id === id), isLoading: false }),
  useBusinesses: () => ({ items: [], isLoading: false }),
  useInvoices: invoices,
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ isAdmin: perm.isAdmin, canDelete: perm.isAdmin }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));

afterEach(() => {
  perm.isAdmin = true;
  invoices.mockClear();
});

const Layout = () => <Outlet context={{ selectedFY: "2026-27", setSelectedFY: () => {} }} />;
const open = (path: string) => renderRoutes([{ element: <Layout />, children: [
  { path: "/billing/customer/new", element: <CustomerForm /> },
  { path: "/billing/customer/edit/:id", element: <CustomerForm /> },
  { path: "/billing/customer/list", element: <CustomerList /> },
] }], [path]);
const mergeButtons = () => screen.queryAllByRole("button", { name: /Merge/ });

describe("Merge on the customer form (D-26)", () => {
  it("isn't offered on a new customer, where it did nothing", () => {
    open("/billing/customer/new");
    expect(mergeButtons()).toEqual([]);
  });

  it("is an admin's, with each customer's bills and sales as the server counts them", () => {
    open("/billing/customer/edit/5");
    fireEvent.click(screen.getByRole("button", { name: /Merge Customer$/ }));
    const other = within(screen.getByRole("dialog", { name: "Merge customers" })).getByText("LOCAL BUYER 2").closest("button")!;
    expect(other).toHaveTextContent("63 inv");
    expect(other).toHaveTextContent("₹43,30,385");
  });

  it("isn't offered to an editor, whom the server refuses", () => {
    perm.isAdmin = false;
    open("/billing/customer/edit/5");
    expect(screen.getByDisplayValue("LOCAL BUYER")).toBeInTheDocument();
    expect(mergeButtons()).toEqual([]);
  });

  it("loads no bills for it", () => {
    open("/billing/customer/edit/5");
    expect(invoices).not.toHaveBeenCalled();
  });
});

describe("the customer form's Merge tip (D-26, review S5)", () => {
  // It told everyone, on every form, to use a Merge that only an admin editing a customer has.
  const tip = () => screen.queryByText(/combine duplicate records/);

  it("shows where Merge is offered: an admin editing a customer", () => {
    open("/billing/customer/edit/5");
    expect(tip()).toBeInTheDocument();
  });

  it("doesn't on a new customer, nor for an editor", () => {
    open("/billing/customer/new");
    expect(tip()).toBeNull();
    document.body.innerHTML = "";
    perm.isAdmin = false;
    open("/billing/customer/edit/5");
    expect(tip()).toBeNull();
  });
});

describe("Merge on the Customers list (D-26)", () => {
  it("is offered to an admin", () => {
    open("/billing/customer/list");
    expect(screen.getByRole("button", { name: /^Merge$/ })).toBeInTheDocument();
  });

  it("isn't offered to an editor or a viewer", () => {
    perm.isAdmin = false;
    open("/billing/customer/list");
    expect(screen.getByRole("button", { name: /Export/ })).toBeInTheDocument();
    expect(mergeButtons()).toEqual([]);
  });
});
