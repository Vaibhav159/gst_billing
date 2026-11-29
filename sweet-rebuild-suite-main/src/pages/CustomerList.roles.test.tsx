/**
 * The Customers list offers no write the server refuses the role (D-14): a viewer saw Import, Add Customer, the Edit
 * pencils, the phone + and "Add your first customer", and learned only at Save. The API takes a viewer's GETs alone;
 * an editor creates, edits and imports; Merge is an admin's (D-26).
 */
import { fireEvent, screen } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import CustomerList from "./CustomerList";
import { renderRoutes } from "@/test/renderRoutes";

const { who, phone, rows } = vi.hoisted(() => ({
  who: { role: "viewer" },
  phone: { on: false },
  rows: { list: [] as unknown[] },
}));

// The real usePermission, over the signed-in person's role.
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/hooks/useDataStore", () => ({
  useCustomers: () => ({ items: rows.list, totalCount: rows.list.length, hasMore: false, loadMore: vi.fn(), fetchAll: vi.fn(),
    isLoadingMore: false, remove: vi.fn(), isLoading: false, error: null, refetch: vi.fn() }),
  useBusinesses: () => ({ items: [], isLoading: false }),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));

const ASHA = { id: "1", name: "ASHA DEVI", state_name: "RAJASTHAN", businesses: [], total_revenue: 1000, invoice_count: 1 };

afterEach(() => { who.role = "viewer"; phone.on = false; rows.list = []; });

const Layout = () => <Outlet context={{ selectedFY: "2026-27", setSelectedFY: () => {} }} />;
const open = (role: string, { onPhone = false, list = [ASHA] as unknown[] } = {}) => {
  who.role = role;
  phone.on = onPhone;
  rows.list = list;
  return renderRoutes([{ element: <Layout />, children: [{ path: "/billing/customer/list", element: <CustomerList /> }] }],
    ["/billing/customer/list"]);
};
const link = (name: RegExp) => screen.queryByRole("link", { name });
const newLinks = (container: HTMLElement) => container.querySelectorAll('a[href="/billing/customer/new"]');
const editLinks = (container: HTMLElement) => container.querySelectorAll('a[href^="/billing/customer/edit/"]');

describe("the Customers list for a viewer (D-14)", () => {
  it("offers no Import, Add Customer, Edit or Merge on a desktop; Export stays", () => {
    const { container } = open("viewer");
    expect(link(/^Import$/)).toBeNull();
    expect(link(/Add Customer/)).toBeNull();
    expect(editLinks(container)).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /Merge/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Export/ })).toBeInTheDocument();
  });

  it("offers no 'Add your first customer' in the table or the cards", () => {
    const { container } = open("viewer", { list: [] });
    expect(screen.getByText("No customers found")).toBeInTheDocument();
    expect(newLinks(container)).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "cards" }));
    expect(screen.getByText("No customers found")).toBeInTheDocument();
    expect(newLinks(container)).toHaveLength(0);
  });

  it("offers no phone + and no 'Add your first customer' on a phone", () => {
    const { container } = open("viewer", { onPhone: true, list: [] });
    expect(screen.getByText("No customers found")).toBeInTheDocument();
    expect(newLinks(container)).toHaveLength(0);
  });
});

describe("the Customers list for an editor (D-14)", () => {
  it("offers Import, Add Customer and Edit, and no Merge (an admin's)", () => {
    const { container } = open("editor");
    expect(link(/^Import$/)).toHaveAttribute("href", "/billing/customer/import");
    expect(link(/Add Customer/)).toHaveAttribute("href", "/billing/customer/new");
    expect(editLinks(container)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Merge/ })).toBeNull();
  });

  it("offers 'Add your first customer' in the table and the cards, and the phone +", () => {
    const { container, unmount } = open("editor", { list: [] });
    expect(newLinks(container)).toHaveLength(2); // the header's Add Customer and the table's link
    fireEvent.click(screen.getByRole("button", { name: "cards" }));
    expect(newLinks(container)).toHaveLength(2);
    unmount();
    const phoneView = open("editor", { onPhone: true, list: [] });
    expect(newLinks(phoneView.container)).toHaveLength(2); // the + and the empty list's link
  });
});

describe("the Customers list for an admin (D-14)", () => {
  it("offers everything, Merge too", () => {
    const { container } = open("admin");
    expect(link(/^Import$/)).toBeInTheDocument();
    expect(link(/Add Customer/)).toBeInTheDocument();
    expect(editLinks(container)).toHaveLength(1);
    expect(screen.getByRole("button", { name: /Merge/ })).toBeInTheDocument();
  });
});
