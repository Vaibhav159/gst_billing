/**
 * The customer page's phone bar (Edit, PDFs, Statement, Delete), D-37's twin (review 2, Minor 4). It ran off the
 * screen: Delete ended 20-29 px past it at 360 px and 5-14 at 375, and 6-15 px into the bar's padding at 390 (its px-3
 * lost to premium-btn-outline's px-4, so it was 48 px wide). It now has the invoice bar's recipe: every button 12 px a
 * side, the gaps 4 px below 360 px and 6 from 360, so it fits at 360-390 px. At 320 Delete still ran 8 px past; once
 * the page clipped instead of sliding sideways (the sticky bars), it was cut off, so below 360 px the three named
 * buttons drop their icons. jsdom lays nothing out, so this checks the classes; notes/pr3/g2/lab2/tools/custbar.cjs
 * measures the bar, and notes/pr3/sticky/measure.js the page at 320 px.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useDataStore", () => ({
  useCustomer: () => ({ item: { id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }, isLoading: false }),
  useBusinesses: () => ({ items: [] }),
  useInvoices: () => ({ items: [{ id: "1", invoiceNumber: "1", invoice_date: "2026-05-10", customerId: "5", type: "OUTWARD", total: 1030, items: [] }], totalCount: 1 }),
}));
// An admin's bar, with Edit and Delete (D-14 shows Edit to an editor and an admin alone).
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: true, canEdit: true }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: { outward_total: "1030", inward_total: "0" } })) } }));
import CustomerDetail from "./CustomerDetail";

describe("the customer page's phone bar at 320-390 px (D-37, review 2, Minor 4)", () => {
  it("has the invoice bar's recipe: every button 12 px a side, 4 px gaps below 360 px and 6 from 360", async () => {
    render(
      <MemoryRouter initialEntries={["/billing/customer/5"]}>
        <Routes><Route path="/billing/customer/:id" element={<CustomerDetail />} /></Routes>
      </MemoryRouter>,
    );
    const statement = (await screen.findAllByRole("link", { name: /Statement/ })).find((l) => l.closest(".fixed")) as HTMLElement;
    const bar = statement.parentElement as HTMLElement;
    expect(bar).toHaveClass("flex", "gap-1", "min-[360px]:gap-1.5");
    expect(bar).not.toHaveClass("gap-2");
    const buttons = [...bar.children] as HTMLElement[];
    expect(buttons.map((b) => b.textContent?.trim() || b.getAttribute("aria-label"))).toEqual(["Edit", "PDFs", "Statement", "Delete customer"]);
    for (const b of buttons) {
      expect(b).toHaveClass("!px-3", "h-10");
      expect(b.className.split(/\s+/)).not.toContain("px-3");
    }
  });

  it("fits at 320 px too: below 360 px the named buttons drop their icons, Delete keeps its own", async () => {
    render(
      <MemoryRouter initialEntries={["/billing/customer/5"]}>
        <Routes><Route path="/billing/customer/:id" element={<CustomerDetail />} /></Routes>
      </MemoryRouter>,
    );
    const statement = (await screen.findAllByRole("link", { name: /Statement/ })).find((l) => l.closest(".fixed")) as HTMLElement;
    const [edit, pdfs, stmt, del] = [...(statement.parentElement as HTMLElement).children] as HTMLElement[];
    for (const b of [edit, pdfs, stmt]) expect(b.querySelector("svg")).toHaveClass("max-[359px]:hidden");
    expect(del.querySelector("svg")).not.toHaveClass("max-[359px]:hidden");
  });
});
