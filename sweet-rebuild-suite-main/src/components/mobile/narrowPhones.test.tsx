/**
 * 320-360 px phones (D-37). Both bottom bars' five tabs had fixed minimum widths (64 px, and 60 px for Expert's More)
 * and 12 px of padding a side: 332 px or more in a 320 px bar, so "More" stuck out. They now share the bar's width
 * (flex-1 min-w-0) with 4 px a side. The invoice page's phone bar (Edit, Print, E-way, WhatsApp, ⋯) stuck out 3 px at
 * 360 px, and 51 px at 320: every button now has 12 px a side (the icon buttons' px-3 lost to premium-btn-outline's
 * px-4, so they were 48 px wide) and the gaps are 4 px below 360 px, 6 from 360 (review, m8). jsdom lays nothing out,
 * so this checks the classes; notes/pr3/g2/measure.js measures the bars at 320, 360, 375 and 390 px.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import MobileBottomNav from "./MobileBottomNav";
import EasyBottomNav from "./easy/EasyBottomNav";

const { invoice } = vi.hoisted(() => ({
  invoice: {
    id: "1734", invoiceNumber: "30", invoice_date: "2026-04-01", customerId: "7", customerName: "Kavita Joshi",
    businessId: "14", businessName: "KIRAN GOLD HOUSE (SANDBOX)", type: "OUTWARD", isIGST: false,
    items: [{ productId: "line:1", productName: "Gold Chain", hsn: "711319", gstRate: 3, qty: 10, rate: 6000, unit: "gms",
      amount: 61800, cgst: 900, sgst: 900, igst: 0 }],
    subtotal: 60000, totalCGST: 900, totalSGST: 900, totalIGST: 0, totalTax: 1800, total: 61800,
    paymentMode: "cash", financialYear: "2026-27", createdAt: "", updatedAt: "", lineItemCount: 1,
  },
}));

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ logout: vi.fn() }) }));
vi.mock("@/contexts/MobileModeContext", () => ({ useMobileMode: () => ({ setMobileMode: vi.fn() }) }));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoice: () => ({ item: invoice, isLoading: false, candidates: [], refetch: vi.fn() }),
  useInvoices: () => ({ items: [], remove: vi.fn() }),
  useBusiness: () => ({ item: { id: "14", name: "KIRAN GOLD HOUSE (SANDBOX)" } }),
  useCustomer: () => ({ item: { id: "7", name: "Kavita Joshi", mobile_number: "" } }),
  businessSlug: (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));
// An admin's bars, with Edit and E-way (D-14 shows them to an editor and an admin alone).
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: true, canEdit: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import InvoiceDetail from "@/pages/InvoiceDetail";

describe("the bottom bars at 320 px (D-37)", () => {
  it.each([["Expert", MobileBottomNav], ["Easy", EasyBottomNav]])("%s: the five tabs share the bar's width", (_mode, Bar) => {
    render(<MemoryRouter><Bar /></MemoryRouter>);
    const tabs = [...screen.getAllByRole("link"), screen.getByRole("button", { name: "More" })];
    expect(tabs.map((t) => t.textContent)).toEqual(["Home", "Invoices", "Customers", "Products", "More"]);
    for (const tab of tabs) {
      expect(tab).toHaveClass("flex-1", "min-w-0", "px-1");
      expect(tab.className).not.toMatch(/min-w-\[\d+px\]|\bpx-3\b/);
    }
  });
});

describe("the invoice page's phone bar at 320-390 px (D-37, review m8)", () => {
  it("fits: every button 12 px a side (premium-btn-outline's px-4 beat the icon buttons' px-3), 4 px gaps below 360", () => {
    render(
      <MemoryRouter initialEntries={["/billing/invoice/1734"]}>
        <Routes><Route path="/billing/invoice/:id" element={<InvoiceDetail />} /></Routes>
      </MemoryRouter>,
    );
    const bar = screen.getByRole("link", { name: /Edit/ }).parentElement as HTMLElement;
    expect(bar).toHaveClass("flex", "gap-1", "min-[360px]:gap-1.5");
    expect(bar).not.toHaveClass("gap-2");
    const buttons = [...bar.children] as HTMLElement[];
    expect(buttons.map((b) => b.textContent?.trim() || b.getAttribute("title"))).toEqual(["Edit", "Print", "E-way Bill", "WhatsApp", "More actions"]);
    for (const b of buttons) expect(b).toHaveClass("!px-3");
  });
});
