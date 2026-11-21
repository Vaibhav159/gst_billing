/**
 * The Easy home offers no write the server refuses the role (D-14, A-41): a viewer saw Create Invoice, Read Bill
 * Photos, Import Excel, Add Customer and Add Product, and learned at Save. An editor makes and imports bills, customers
 * and products. Reports and the GST tile read, and stay.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import EasyDashboard from "./EasyDashboard";

const { who } = vi.hoisted(() => ({ who: { role: "viewer" } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/hooks/useDataStore", () => ({
  useDashboardStats: () => ({ data: null, isLoading: false, error: null }),
  mapDjangoInvoice: (inv: unknown) => inv,
}));

afterEach(() => { who.role = "viewer"; });

const open = (role: string) => { who.role = role; render(<MemoryRouter><EasyDashboard selectedFY="2026-27" /></MemoryRouter>); };
const writes = ["Create Invoice", "Read Bill Photos", "Import Excel", "Add Customer", "Add Product"];
const offered = () => writes.filter((name) => screen.queryByRole("link", { name: new RegExp(name) }));

describe("the Easy home (D-14, A-41)", () => {
  it("offers a viewer none of the writes; Reports and the GST tile stay", () => {
    open("viewer");
    expect(offered()).toEqual([]);
    expect(screen.getByRole("link", { name: "Reports" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /GST Summary/ })).toBeInTheDocument();
    // With no bills in the year, the empty list pointed a viewer to the Create Invoice card hidden from them (R-2).
    expect(screen.getByText("No invoices yet")).toBeInTheDocument();
    expect(screen.queryByText(/Create your first invoice/)).toBeNull();
  });

  it("offers an editor every one", () => {
    open("editor");
    expect(offered()).toEqual(writes);
    expect(screen.getByText("Create your first invoice above")).toBeInTheDocument();
  });
});
