/**
 * The customer form's own ways out don't ask about unsaved changes (review of B-03). A merge deletes the customer
 * being edited, and "Existing found" opens the customer that already has the typed name: in both, staying on the form
 * is no choice at all, and the dialog left you editing a deleted customer (its save then failed with a 404).
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import CustomerForm from "./CustomerForm";
import { renderRoutes } from "@/test/renderRoutes";

const { post, data } = vi.hoisted(() => {
  const customers = [
    { id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN", mobile_number: "", businesses: [] },
    { id: "6", name: "RAMESH KUMAR", gst_number: "", state_name: "RAJASTHAN", mobile_number: "", businesses: [] },
  ];
  return { post: vi.fn(() => Promise.resolve({ data: { message: "merged" } })), data: { customers } };
});
vi.mock("@/hooks/useDataStore", () => ({
  useCustomers: () => ({ items: data.customers, create: vi.fn(), update: vi.fn() }),
  useCustomer: (id?: string) => ({ item: data.customers.find((c) => c.id === String(id)), isLoading: false }),
  useBusinesses: () => ({ items: [] }),
  useInvoices: () => ({ items: [] }),
}));
// The form reads who may merge (D-26).
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ isAdmin: true }) }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post } }));

afterEach(() => post.mockClear());

const Layout = () => <Outlet context={{ selectedFY: "2026-27", setSelectedFY: () => {} }} />;
function open(path: string) {
  renderRoutes([{ element: <Layout />, children: [
    { path: "/billing/customer/new", element: <CustomerForm /> },
    { path: "/billing/customer/edit/:id", element: <CustomerForm /> },
    { path: "/billing/customer/:id", element: <p>The customer's page</p> },
  ] }], [path]);
}
const dialog = () => screen.queryByRole("dialog", { name: "Unsaved changes" });

describe("the customer form's own ways out", () => {
  it("a merge goes to the customer it was merged into, without asking", async () => {
    open("/billing/customer/edit/5");
    await waitFor(() => expect(screen.getByDisplayValue("LOCAL BUYER")).toBeInTheDocument());
    fireEvent.change(screen.getByDisplayValue("LOCAL BUYER"), { target: { value: "LOCAL BUYER X" } });
    fireEvent.click(screen.getByRole("button", { name: /Merge Customer$/ }));
    fireEvent.click(await screen.findByText("RAMESH KUMAR"));
    fireEvent.click(screen.getByRole("button", { name: /Merge Customers/ }));
    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(await screen.findByText("The customer's page")).toBeInTheDocument();
    expect(dialog()).toBeNull();
  });

  it('"Existing found" opens that customer without asking', async () => {
    open("/billing/customer/new");
    fireEvent.change(screen.getByPlaceholderText("e.g. Rajesh Kumar"), { target: { value: "RAMESH" } });
    fireEvent.click(await screen.findByRole("button", { name: /RAMESH KUMAR/ }));
    await waitFor(() => expect(screen.getByDisplayValue("RAMESH KUMAR")).toBeInTheDocument());
    expect(dialog()).toBeNull();
  });
});
