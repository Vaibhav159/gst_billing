/**
 * The bill form with no firm on file sends an admin to add one, and tells anyone else who can (D-16, review of G7):
 * the server refuses a firm from an editor.
 */
import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderAt } from "@/test/renderRoutes";

const { perm } = vi.hoisted(() => ({ perm: { isAdmin: false, canCreate: true } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perm }));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create: vi.fn(), update: vi.fn() }),
  useBusinesses: () => ({ items: [] }),
  useCustomers: () => ({ items: [] }),
  useProducts: () => ({ items: [] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));

import InvoiceForm from "./InvoiceForm";

const open = () => renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, "/billing/invoice/add");

describe("the bill form with no firm (D-16)", () => {
  it("tells an editor an admin adds the firm", () => {
    perm.isAdmin = false;
    open();
    expect(screen.getByRole("heading", { name: "No firm yet" })).toBeInTheDocument();
    expect(screen.getByText("Ask an admin to add the firm, with its GSTIN: then you can make bills.")).toBeInTheDocument();
    expect(screen.queryByText(/Set up your business/)).toBeNull();
    expect(screen.queryByRole("link", { name: /Create Business/ })).toBeNull();
  });

  it("tells a viewer only who adds it", () => {
    perm.isAdmin = false;
    perm.canCreate = false;
    try {
      open();
      expect(screen.getByText("An admin adds the firm, with its GSTIN.")).toBeInTheDocument();
      expect(screen.queryByText(/then you can make bills/)).toBeNull();
    } finally {
      perm.canCreate = true;
    }
  });

  it("sends an admin to add it", () => {
    perm.isAdmin = true;
    open();
    expect(screen.getByRole("heading", { name: "Create a Business First" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Create Business/ })).toHaveAttribute("href", "/billing/business/new");
  });
});
