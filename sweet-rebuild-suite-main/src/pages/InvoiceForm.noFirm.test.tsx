/**
 * The bill form with no firm on file sends an admin to add one, and tells anyone else who can (D-16, review of G7):
 * the server refuses a firm from an editor. While the firms load it says neither (B-36).
 */
import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderAt } from "@/test/renderRoutes";

const { perm, firms } = vi.hoisted(() => ({ perm: { isAdmin: false, canCreate: true }, firms: { loading: false } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perm }));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create: vi.fn(), update: vi.fn() }),
  useBusinesses: () => ({ items: [], isLoading: firms.loading }),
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

  // On a slow line the empty state and its Create Business button showed until the firms came (B-36).
  it.each([["an admin", true], ["an editor", false]])("shows %s a loader while the firms load, not that there are none", (_who, admin) => {
    perm.isAdmin = admin;
    firms.loading = true;
    try {
      open();
      expect(screen.getByRole("status")).toHaveTextContent("Loading businesses…");
      expect(screen.queryByRole("heading", { name: /Create a Business First|No firm yet/ })).toBeNull();
      expect(screen.queryByRole("link", { name: /Create Business/ })).toBeNull();
    } finally {
      firms.loading = false;
    }
  });
});
