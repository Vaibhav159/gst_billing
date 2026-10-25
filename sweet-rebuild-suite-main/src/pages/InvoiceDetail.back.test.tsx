/**
 * The invoice page rewrites the address bar to its firm/FY/number form. It did so with an empty history state, which
 * wiped the router's own record of the entry: from then on Back couldn't be held, so leaving a bill opened for editing
 * from this page lost the edit without asking (review of B-03).
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import UnsavedChangesDialog from "@/components/UnsavedChangesDialog";
import { useUnsavedChanges } from "@/hooks/useUnsavedChanges";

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

vi.mock("@/hooks/useDataStore", () => ({
  useInvoice: () => ({ item: invoice, isLoading: false, candidates: [], refetch: vi.fn() }),
  useInvoices: () => ({ items: [], remove: vi.fn() }),
  useBusiness: () => ({ item: { id: "14", name: "KIRAN GOLD HOUSE (SANDBOX)" } }),
  useCustomer: () => ({ item: { id: "7", name: "Kavita Joshi", mobile_number: "" } }),
  businessSlug: (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: { results: [] } })), post: vi.fn() } }));

import InvoiceDetail from "./InvoiceDetail";

// A page holding unsaved changes, as the bill form does once something is typed.
function Typed() {
  const { blocker } = useUnsavedChanges(true);
  return <><p>Typed but not saved</p><UnsavedChangesDialog blocker={blocker} /></>;
}

let dispose = () => {};
afterEach(() => dispose());

describe("Back after the invoice page rewrote the address", () => {
  it("still asks before leaving a page with unsaved changes", async () => {
    window.history.replaceState(null, "", "/billing/invoice/1734");
    const router = createBrowserRouter([
      { path: "/billing/invoice/:id", element: <InvoiceDetail /> },
      { path: "/billing/invoice/:bizSlug/:fy/:slug", element: <InvoiceDetail /> },
      { path: "/typed", element: <Typed /> },
    ]);
    dispose = () => router.dispose();
    render(<RouterProvider router={router} useTransitions={false} />);
    // "30" looks like a database id, so the page moves to the firm/FY/number address.
    await waitFor(() => expect(window.location.pathname).toBe("/billing/invoice/kiran-gold-house-sandbox/2026-27/30"));
    expect(typeof window.history.state?.idx).toBe("number");

    await act(() => router.navigate("/typed"));
    expect(screen.getByText("Typed but not saved")).toBeInTheDocument();
    await act(async () => { window.history.back(); await new Promise((r) => setTimeout(r, 100)); });
    expect(await screen.findByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByText("Typed but not saved")).toBeInTheDocument();
  });
});
