/**
 * The dashboard's Recent Invoices offer Edit to those the server lets edit a bill (D-14): a viewer saw a pencil on
 * every row. View and Print read, and stay. The quick actions were gated before (9c9b955b).
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { who, stats } = vi.hoisted(() => ({
  who: { role: "viewer" },
  stats: {
    totals: { outward: 50000, inward: 0, count: 1, net: 50000, tax: 0, inward_tax: 0 },
    monthly: [],
    recent_invoices: [{ id: 2, invoice_number: "S-1", invoice_date: "2026-09-02", type_of_invoice: "outward", total_amount: "50000", line_items: [] }],
    top_customers: [], top_products: [],
  },
}));

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useDashboardStats: () => ({ data: stats, isLoading: false, error: null }),
  useBusinesses: () => ({ items: [] }),
}));
vi.mock("@/hooks/useAuditLog", () => ({ useAuditLog: () => ({ items: [] }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/contexts/MobileModeContext", () => ({ useMobileMode: () => ({ mobileMode: "expert" }) }));
vi.mock("@/components/OnboardingWizard", () => ({ default: () => null, shouldShowOnboarding: () => false }));
vi.mock("@/components/DataQualityBanner", () => ({ default: () => null }));

import Dashboard from "./Dashboard";

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;

afterEach(() => { who.role = "viewer"; });

const open = (role: string) => {
  who.role = role;
  render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes><Route element={<Outlet context={{ selectedFY: "2026-27" }} />}><Route path="/" element={<Dashboard />} /></Route></Routes>
    </MemoryRouter>,
  );
  screen.getAllByText("S-1");
  return {
    edit: document.querySelectorAll('a[href="/billing/invoice/edit/2"]').length,
    print: document.querySelectorAll('a[href="/billing/invoice/2/print"]').length,
  };
};

describe("the dashboard's Recent Invoices (D-14)", () => {
  it("offer a viewer no Edit; Print stays", () => expect(open("viewer")).toEqual({ edit: 0, print: 1 }));
  it("offer an editor Edit", () => expect(open("editor")).toEqual({ edit: 1, print: 1 }));
});
