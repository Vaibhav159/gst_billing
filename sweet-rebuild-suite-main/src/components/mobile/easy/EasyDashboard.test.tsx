/**
 * The Easy home had Excel import only, no way into AI import (A-07). One more tile, beside Import Excel (board 4).
 */
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import EasyDashboard from "./EasyDashboard";

vi.mock("@/hooks/useDataStore", () => ({
  useDashboardStats: () => ({ data: null, isLoading: false, error: null }),
  mapDjangoInvoice: (inv: unknown) => inv,
}));

// One who makes and imports bills: D-14 shows those tiles to an editor and an admin alone.
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true, canImport: true }) }));

describe("the Easy home's quick actions (A-07)", () => {
  it("the Easy home has a 'Read Bill Photos' tile beside 'Import Excel' (A-07)", () => {
    render(<MemoryRouter><EasyDashboard selectedFY="2026-27" /></MemoryRouter>);
    const tile = screen.getByRole("link", { name: "Read Bill Photos" });
    expect(tile).toHaveAttribute("href", "/billing/invoice/ai-import");
    // The grid in the board's order, the new tile first, beside Import Excel.
    const grid = tile.parentElement!;
    expect(within(grid).getAllByRole("link").map((l) => l.textContent)).toEqual(
      ["Read Bill Photos", "Import Excel", "Add Customer", "Add Product", "Reports"]);
    // Its edge gold where the others' is quiet.
    expect(tile).toHaveClass("border-primary/45");
    expect(within(grid).getByRole("link", { name: "Import Excel" })).toHaveClass("border-border/40");
  });
});
