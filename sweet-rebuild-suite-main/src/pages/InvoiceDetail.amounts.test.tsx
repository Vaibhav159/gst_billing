/**
 * The bill page's line Amount includes the tax; the PDF's is the taxable value (B-28). It said only "Amount", beside
 * a weight with no unit, so the two read as one figure that disagreed.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const { invoice, phone } = vi.hoisted(() => ({
  phone: { on: false },
  invoice: {
    id: "1734", invoiceNumber: "30", invoice_date: "2026-04-01", customerId: "7", customerName: "Kavita Joshi",
    businessId: "14", businessName: "KIRAN GOLD HOUSE", type: "OUTWARD", isIGST: false,
    items: [{ productId: "line:1", productName: "Gold Chain", hsn: "711319", gstRate: 3, qty: 10.125, rate: 6153.5, unit: "gms",
      amount: 64173.32, cgst: 934.57, sgst: 934.56, igst: 0 }],
    subtotal: 62304.19, totalCGST: 934.57, totalSGST: 934.56, totalIGST: 0, totalTax: 1869.13, total: 64173.32,
    paymentMode: "cash", financialYear: "2026-27", createdAt: "", updatedAt: "", lineItemCount: 1,
  },
}));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoice: () => ({ item: invoice, isLoading: false, candidates: [], refetch: vi.fn() }),
  useInvoices: () => ({ items: [], remove: vi.fn() }),
  useBusiness: () => ({ item: { id: "14", name: "KIRAN GOLD HOUSE" } }),
  useCustomer: () => ({ item: { id: "7", name: "Kavita Joshi", mobile_number: "" } }),
  businessSlug: (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import InvoiceDetail from "./InvoiceDetail";

const open = () => render(
  <MemoryRouter initialEntries={["/billing/invoice/1734"]}>
    <Routes><Route path="/billing/invoice/:id" element={<InvoiceDetail />} /></Routes>
  </MemoryRouter>,
);

describe("InvoiceDetail's line amounts (B-28)", () => {
  it("says the line Amount includes GST, and gives the weight its unit", () => {
    phone.on = false;
    open();
    expect(screen.getByRole("columnheader", { name: "Amount (incl. GST)" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "10.125 gms" })).toBeInTheDocument();
  });

  it("says so on a phone too", () => {
    phone.on = true;
    open();
    expect(screen.getByText("10.125 gms × ₹6,153.50")).toBeInTheDocument();
    expect(screen.getByText("incl. GST")).toBeInTheDocument();
  });
});

describe("InvoiceDetail's round-off (B-42)", () => {
  it("shows it between the tax and the rupee total, so the summary adds up", () => {
    phone.on = false;
    Object.assign(invoice, { roundedOff: -0.32, total: 64173 });
    try {
      open();
      const summary = screen.getByRole("heading", { name: "Financial Summary" }).parentElement!;
      expect(summary).toHaveTextContent("Total Tax₹1,869.13Round off−₹0.32Grand Total₹64,173.00");
    } finally {
      Object.assign(invoice, { roundedOff: undefined, total: 64173.32 });
    }
  });

  it("shows none on a bill without one", () => {
    phone.on = false;
    open();
    expect(screen.getByRole("heading", { name: "Financial Summary" }).parentElement!).not.toHaveTextContent("Round off");
    expect(screen.getByText("Grand Total", { selector: "p" }).closest(".stat-card")).not.toHaveTextContent("incl.");
  });

  it("says on the Grand Total card what it holds past the subtotal and tax (review of G8, S4)", () => {
    // Subtotal Rs 62,304.19 + tax Rs 1,869.13 is Rs 64,173.32 beside a Grand Total of Rs 64,173.
    phone.on = false;
    Object.assign(invoice, { roundedOff: -0.32, total: 64173 });
    try {
      open();
      const card = screen.getByText("Grand Total", { selector: "p" }).closest(".stat-card") as HTMLElement;
      expect(card).toHaveTextContent("₹64,173.00incl. round off −₹0.32");
    } finally {
      Object.assign(invoice, { roundedOff: undefined, total: 64173.32 });
    }
  });
});
