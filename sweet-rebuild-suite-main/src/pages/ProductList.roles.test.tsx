/**
 * The Products list offers no write the server refuses the role (D-14): a viewer saw Import, Add Product, the Edit
 * pencils, the phone + and "Add your first product". The API takes a viewer's GETs alone; an editor creates, edits and
 * imports.
 */
import { fireEvent, screen } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProductList from "./ProductList";
import { renderRoutes } from "@/test/renderRoutes";

const { who, phone, rows } = vi.hoisted(() => ({
  who: { role: "viewer" },
  phone: { on: false },
  rows: { list: [] as unknown[] },
}));

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/hooks/useDataStore", () => ({
  useProducts: () => ({ items: rows.list, totalCount: rows.list.length, hasMore: false, loadMore: vi.fn(), isLoadingMore: false,
    remove: vi.fn(), isLoading: false, error: null, refetch: vi.fn() }),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));

const RING = { id: "1", name: "GOLD RING", hsn: "7113", gstRate: 3, unit: "gms", total_revenue: 1000, qty_sold: 2, usage_count: 1 };

afterEach(() => { who.role = "viewer"; phone.on = false; rows.list = []; });

const Layout = () => <Outlet context={{ selectedFY: "2026-27", setSelectedFY: () => {} }} />;
const open = (role: string, { onPhone = false, list = [RING] as unknown[] } = {}) => {
  who.role = role;
  phone.on = onPhone;
  rows.list = list;
  return renderRoutes([{ element: <Layout />, children: [{ path: "/billing/product/list", element: <ProductList /> }] }],
    ["/billing/product/list"]);
};
const link = (name: RegExp) => screen.queryByRole("link", { name });
const newLinks = (container: HTMLElement) => container.querySelectorAll('a[href="/billing/product/new"]');
const editLinks = (container: HTMLElement) => container.querySelectorAll('a[href^="/billing/product/edit/"]');

describe("the Products list for a viewer (D-14)", () => {
  it("offers no Import, Add Product or Edit on a desktop; Export stays", () => {
    const { container } = open("viewer");
    expect(link(/^Import$/)).toBeNull();
    expect(link(/Add Product/)).toBeNull();
    expect(editLinks(container)).toHaveLength(0);
    expect(screen.getByRole("button", { name: /Export/ })).toBeInTheDocument();
  });

  it("offers no 'Add your first product' in the table or the cards", () => {
    const { container } = open("viewer", { list: [] });
    expect(newLinks(container)).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: /cards/ }));
    expect(screen.getByText("No products found")).toBeInTheDocument();
    expect(newLinks(container)).toHaveLength(0);
  });

  it("offers no phone +", () => {
    const { container } = open("viewer", { onPhone: true });
    expect(newLinks(container)).toHaveLength(0);
  });
});

describe("the Products list for an editor (D-14)", () => {
  it("offers Import, Add Product and Edit", () => {
    const { container } = open("editor");
    expect(link(/^Import$/)).toHaveAttribute("href", "/billing/product/import");
    expect(link(/Add Product/)).toHaveAttribute("href", "/billing/product/new");
    expect(editLinks(container)).toHaveLength(1);
  });

  it("offers 'Add your first product' in the table and the cards, and the phone +", () => {
    const { container, unmount } = open("editor", { list: [] });
    expect(newLinks(container)).toHaveLength(2); // the header's Add Product and the table's link
    fireEvent.click(screen.getByRole("button", { name: /cards/ }));
    expect(newLinks(container)).toHaveLength(2);
    unmount();
    expect(newLinks(open("editor", { onPhone: true }).container)).toHaveLength(1);
  });
});
