/**
 * On a phone there was no way into AI import (A-07): the desktop list has "AI Import" and "Import" beside its title,
 * the phone list had neither, in either phone mode. Under the title now, the two imports the desktop list has.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";

const phone = vi.hoisted(() => ({ on: true }));

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({
    items: [], remove: () => {}, isLoading: false, isLoadingMore: false, hasMore: false, loadMore: () => {},
    totalCount: 153, error: null, refetch: () => {},
  }),
  useBusinesses: () => ({ items: [] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: () => ({ data: null, isLoading: false, error: null }),
  fetchAllInvoices: () => Promise.resolve([]),
}));
// An admin, who imports (D-14 offers the imports to those the server lets import).
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ role: "admin", isAdmin: true, canDelete: false, canImport: true, canCreate: true }) }));

function list(onPhone: boolean) {
  phone.on = onPhone;
  render(
    <MemoryRouter initialEntries={["/billing/invoice/list"]}>
      <Routes>
        <Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
          <Route path="/billing/invoice/list" element={<InvoiceList />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

const follows = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe("the ways into the imports on a phone (A-07)", () => {
  it("a phone has 'Read bill photos' and 'Import Excel' under the title (A-07)", () => {
    list(true);
    const read = screen.getByRole("link", { name: "Read bill photos" });
    const excel = screen.getByRole("link", { name: "Import Excel" });
    expect(read).toHaveAttribute("href", "/billing/invoice/ai-import");
    expect(excel).toHaveAttribute("href", "/billing/invoice/import");
    // Under "Invoices" and its line, before the stats, the photos first: as board 4 draws them.
    const heading = screen.getByRole("heading", { name: "Invoices" });
    const line = screen.getByText("153 invoices · FY 2026-27");
    const stats = screen.getByText("Sales");
    expect([follows(heading, read), follows(line, read), follows(read, excel), follows(excel, stats)]).toEqual([true, true, true, true]);
    // The photos in the gold accent, the sheet quiet.
    expect(read).toHaveClass("border-primary/45", "bg-primary/10", "text-primary");
    expect(excel).toHaveClass("border-border", "bg-card", "text-foreground");
    // The rest of the phone list as it was: no desktop buttons came with them.
    expect(screen.queryByRole("link", { name: "AI Import" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Import" })).toBeNull();
  });

  it("the desktop keeps its own 'AI Import' and 'Import', once each", () => {
    list(false);
    expect(screen.getAllByRole("link", { name: "AI Import" })).toHaveLength(1);
    expect(screen.getAllByRole("link", { name: "Import" })).toHaveLength(1);
    expect(screen.getByRole("link", { name: "AI Import" })).toHaveAttribute("href", "/billing/invoice/ai-import");
    expect(screen.getByRole("link", { name: "Import" })).toHaveAttribute("href", "/billing/invoice/import");
    expect(screen.queryByRole("link", { name: "Read bill photos" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Import Excel" })).toBeNull();
  });
});
