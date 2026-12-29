/**
 * Adding a firm is the admin's (D-16, decided 25 Oct): a new firm brings a GSTIN and a bank account to every bill it
 * makes. The list offers it to an admin only; the server refuses anyone else.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import BusinessList from "./BusinessList";

const { perm } = vi.hoisted(() => ({ perm: { isAdmin: false } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ ...perm, canDelete: perm.isAdmin }) }));
vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [], isLoading: false, error: null, refetch: vi.fn(), remove: vi.fn(), totalCount: 0 }),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

afterEach(() => { perm.isAdmin = false; });

const open = () => render(
  <MemoryRouter initialEntries={["/billing/business/list"]}>
    <Routes><Route element={<Outlet context={{ selectedFY: "2026-27" }} />}><Route path="/billing/business/list" element={<BusinessList />} /></Route></Routes>
  </MemoryRouter>,
);

describe("the firm list's Add Business (D-16)", () => {
  it("isn't offered to an editor", () => {
    open();
    expect(screen.queryByRole("link", { name: /Add Business|Add your first business/ })).toBeNull();
  });

  it("is offered to an admin", () => {
    perm.isAdmin = true;
    open();
    expect(screen.getAllByRole("link", { name: /Add Business|Add your first business/ }).length).toBeGreaterThan(0);
  });
});

describe("the firm list's Import (A-09)", () => {
  it("is gone: the page never worked, and the user chose to remove it (26 Oct)", () => {
    perm.isAdmin = true;
    open();
    expect(screen.queryByRole("link", { name: /Import/ })).toBeNull();
  });
});
