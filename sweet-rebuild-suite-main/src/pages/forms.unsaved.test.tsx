/**
 * The customer, firm and product forms can't be left by accident either (B-03, D-20). Each asked only from its own
 * Cancel: a typed New Customer form was gone after a click on the menu or a press of "i".
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { Link, Outlet } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import CustomerForm from "./CustomerForm";
import BusinessForm from "./BusinessForm";
import ProductForm from "./ProductForm";
import { renderRoutes } from "@/test/renderRoutes";

const { createCustomer, createBusiness, createProduct } = vi.hoisted(() => ({
  createCustomer: vi.fn().mockResolvedValue({ id: 31 }),
  createBusiness: vi.fn().mockResolvedValue({ id: 32 }),
  createProduct: vi.fn().mockResolvedValue({ id: 33 }),
}));

vi.mock("@/hooks/useDataStore", () => ({
  useCustomers: () => ({ items: [], create: createCustomer, update: vi.fn() }),
  useCustomer: () => ({ item: undefined }),
  useBusinesses: () => ({ items: [], create: createBusiness, update: vi.fn() }),
  useBusiness: () => ({ item: undefined }),
  useProducts: () => ({ items: [], create: createProduct, update: vi.fn() }),
  useProduct: () => ({ item: undefined }),
  useInvoices: () => ({ items: [] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));
// The firm form reads who may change its GSTIN and bank (D-16).
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ isAdmin: true, canDelete: true }) }));

const FORMS = [
  { name: "customer", path: "/billing/customer/new", list: "/billing/customer/list", element: <CustomerForm />,
    fill: () => fireEvent.change(screen.getByPlaceholderText("e.g. Rajesh Kumar"), { target: { value: "RAMESH KUMAR" } }),
    save: "Create Customer", created: createCustomer },
  { name: "firm", path: "/billing/business/new", list: "/billing/business/list", element: <BusinessForm />,
    fill: () => {
      fireEvent.change(screen.getByPlaceholderText("e.g. Sharma Gold Pvt Ltd"), { target: { value: "SHARMA GOLD" } });
      // A firm needs these too before it's saved, as the server does (D-28).
      fireEvent.change(screen.getByPlaceholderText("10-digit number"), { target: { value: "9876543210" } });
      fireEvent.change(screen.getByPlaceholderText("Full address with pin code..."), { target: { value: "Bapu Bazaar, Udaipur" } });
      fireEvent.change(screen.getByPlaceholderText("e.g. 27AABCS1429B1Z1"), { target: { value: "08AAGPL3375F1ZO" } });
    },
    save: "Create Business", created: createBusiness },
  { name: "product", path: "/billing/product/new", list: "/billing/product/list", element: <ProductForm />,
    fill: () => {
      fireEvent.change(screen.getByPlaceholderText("e.g. DIAMOND RING 22K"), { target: { value: "SILVER PAYAL" } });
      fireEvent.change(screen.getByPlaceholderText("e.g. 71131910"), { target: { value: "711311" } });
    },
    save: "Create Product", created: createProduct },
];

function open(form: (typeof FORMS)[number]) {
  const Menu = () => <><nav><Link to={form.list}>Menu: list</Link></nav><Outlet /></>;
  renderRoutes([{ element: <Menu />, children: [
    { path: form.path, element: form.element },
    { path: form.list, element: <p>The list</p> },
  ] }], [form.path]);
}

describe.each(FORMS)("the $name form", (form) => {
  it("asks before the menu leaves it with unsaved changes", async () => {
    open(form);
    form.fill();
    fireEvent.click(screen.getByRole("link", { name: "Menu: list" }));
    expect(await screen.findByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).toBeNull());
    expect(screen.queryByText("The list")).toBeNull();
  });

  it("tells the shortcut keys it has unsaved changes (D-20)", () => {
    open(form);
    expect(document.querySelector("form[data-unsaved]")).toBeNull();
    form.fill();
    expect(document.querySelector("form[data-unsaved]")).not.toBeNull();
  });

  it("leaves without asking once saved", async () => {
    open(form);
    form.fill();
    fireEvent.click(screen.getByRole("button", { name: form.save }));
    await waitFor(() => expect(form.created).toHaveBeenCalled());
    expect(await screen.findByText("The list")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).toBeNull();
  });
});
