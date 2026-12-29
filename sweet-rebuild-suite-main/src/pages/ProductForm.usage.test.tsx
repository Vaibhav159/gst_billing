/**
 * Editing a product says how many invoice lines name it, in every year (D-11, review M2): the form edits the product
 * for every year. It counted the line items of invoice list rows, which carry none, so it never showed; then one
 * year's, so in May a product with 140 lines last year showed nothing.
 */
import { screen } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import ProductForm from "./ProductForm";
import { renderRoutes } from "@/test/renderRoutes";

const { listedFor, invoices } = vi.hoisted(() => ({ listedFor: [] as (string | undefined)[], invoices: vi.fn(() => ({ items: [] })) }));
const gold = { id: "9", name: "Gold Ornaments 22K", hsn: "71131910", gstRate: 3, description: "", createdAt: "", defaultUnit: "gms" };

vi.mock("@/hooks/useDataStore", () => ({
  useProducts: (fy?: string) => {
    listedFor.push(fy);
    // Every year's lines, or only the year picked's.
    return { items: [{ ...gold, usage_count: fy ? 0 : 140 }, { ...gold, id: "12", name: "Silver Payal", usage_count: 7 }],
      create: vi.fn(), update: vi.fn() };
  },
  useProduct: () => ({ item: gold, isLoading: false }),
  useInvoices: invoices,
  generateId: (prefix: string) => `${prefix}1`,
}));

const Layout = () => <Outlet context={{ selectedFY: "2026-27", setSelectedFY: () => {} }} />;

describe("the product form's usage count (D-11)", () => {
  it("is the product's lines in every year, as the product list counts them", async () => {
    renderRoutes([{ element: <Layout />, children: [{ path: "/billing/product/edit/:id", element: <ProductForm /> }] }],
      ["/billing/product/edit/9"]);
    expect(await screen.findByText(/Used in/)).toHaveTextContent("Used in 140 invoice line items");
    expect(listedFor.every((fy) => fy === undefined)).toBe(true);
    // No bills loaded for it.
    expect(invoices).not.toHaveBeenCalled();
  });
});
