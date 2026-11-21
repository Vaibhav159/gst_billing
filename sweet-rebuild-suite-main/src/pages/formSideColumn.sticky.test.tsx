/**
 * The firm, customer and product forms' side column on a laptop (PR 3's last part, the sticky bars). Its first card
 * (Create or Update, Cancel, the completion meter) was the `sticky` one: once bars could stick, the Tips card under it
 * slid up beneath the stuck card after about 160 px of scrolling. The whole column sticks now, held to its own height
 * (`self-start`; a grid item stretches to its row and would have nowhere to stick). jsdom lays nothing out, so this
 * checks the classes; notes/pr3/sticky/measure.js measures the forms in a browser.
 */
import { screen } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { describe, expect, it, vi } from "vitest";
import BusinessForm from "./BusinessForm";
import CustomerForm from "./CustomerForm";
import ProductForm from "./ProductForm";

const { perm, none } = vi.hoisted(() => ({ perm: { isAdmin: true, canDelete: true }, none: { item: undefined, isLoading: false } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perm }));
vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [], create: vi.fn(), update: vi.fn() }),
  useBusiness: () => none,
  useCustomers: () => ({ items: [], create: vi.fn(), update: vi.fn() }),
  useCustomer: () => none,
  useProducts: () => ({ items: [], create: vi.fn(), update: vi.fn() }),
  useProduct: () => none,
  useInvoices: () => ({ items: [] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));

const forms = [
  ["firm", "/billing/business/new", <BusinessForm />, /Create Business/],
  ["customer", "/billing/customer/new", <CustomerForm />, /Create Customer/],
  ["product", "/billing/product/new", <ProductForm />, /Create Product/],
] as const;

describe("the forms' side column on a laptop", () => {
  for (const [name, path, form, save] of forms) {
    it(`keeps the ${name} form's save card and Tips together in view`, () => {
      renderAt(path, form);
      const column = screen.getByText("Tips").closest('[class*="lg:col-span-4"]') as HTMLElement;
      expect(column).toContainElement(screen.getByRole("button", { name: save }));
      expect(column).toHaveClass("lg:sticky", "lg:top-24", "lg:self-start");
      expect(column.querySelectorAll('[class*="sticky"]')).toHaveLength(0);
    });

    // Stuck 6 rem down, the column (646-664 px) ran past a 1366 x 768 laptop's window (about 657 px) and a 1280 x 800
    // one's: the end of Tips showed only at the page's end (review SA-2). It ends as far above the window's bottom as
    // it starts below the 65 px top bar (31 px, about 2 rem), and scrolls inside when it is taller.
    it(`ends inside the window, scrolling within when taller: the ${name} form`, () => {
      renderAt(path, form);
      const column = screen.getByText("Tips").closest('[class*="lg:col-span-4"]') as HTMLElement;
      expect(column).toHaveClass("lg:top-24", "lg:max-h-[calc(100vh-8rem)]", "lg:overflow-y-auto");
    });
  }
});
