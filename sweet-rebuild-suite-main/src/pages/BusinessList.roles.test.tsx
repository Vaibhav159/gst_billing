/**
 * The firms list's Edit pencil is for those the server lets edit a firm (D-14): an editor edits it, its GSTIN, bank and
 * the other admin fields locked (D-16); a viewer edits nothing and saw the pencil on every row.
 */
import { render } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import BusinessList from "./BusinessList";

const { who } = vi.hoisted(() => ({ who: { role: "viewer" } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({
    items: [{ id: "14", name: "KIRAN GOLD HOUSE", state_name: "RAJASTHAN", gst_number: "08AAGPL3375F1ZO", customer_count: 2 }],
    isLoading: false, error: null, refetch: vi.fn(), remove: vi.fn(), totalCount: 1,
  }),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

afterEach(() => { who.role = "viewer"; });

const edits = (role: string) => {
  who.role = role;
  const { container } = render(
    <MemoryRouter initialEntries={["/billing/business/list"]}>
      <Routes><Route element={<Outlet context={{ selectedFY: "2026-27" }} />}><Route path="/billing/business/list" element={<BusinessList />} /></Route></Routes>
    </MemoryRouter>,
  );
  return container.querySelectorAll('a[href="/billing/business/edit/14"]').length;
};

describe("the firms list's Edit (D-14)", () => {
  it("isn't offered to a viewer", () => expect(edits("viewer")).toBe(0));
  it("is offered to an editor", () => expect(edits("editor")).toBe(1));
  it("is offered to an admin", () => expect(edits("admin")).toBe(1));
});
