/**
 * A purchase's page adds up to its total (B-42, review of G6's M-b): a GSTR-2A purchase's value holds the supplier's
 * rounding, which the page left out, and it showed whole rupees, so the figures couldn't add up anyway.
 */
import { render } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const { bill } = vi.hoisted(() => ({
  // The acceptance case: 6,23,456.78 + 18,703.70 - 0.48 = 6,42,160.00.
  bill: {
    id: 7, invoice_number: "J-9", invoice_date: "2026-05-12", total_amount: "642160.000", round_off: "-0.480",
    business: 1, business_name: "LODHA JEWELLERS", business_gstin: "08ABCDE1234A1Z5", customer: 3,
    supplier: { id: 3, name: "JAIPUR BULLION", gst_number: "08BBBBB0000B1Z5", state_name: "RAJASTHAN" },
    taxable: "623456.78", cgst: "9351.85", sgst: "9351.85", igst: "0.00", is_igst_applicable: false,
    has_file: false, source_preview_url: null, source_file_url: null, created_at: "", line_items: [],
  },
}));
vi.mock("@/hooks/useInwardBills", () => ({ useInwardBill: () => ({ bill, loading: false, error: null }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
// The page reads who may edit and delete (C-24).
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canEdit: false, canDelete: false }) }));

import InwardBillDetail from "./InwardBillDetail";

function pageText() {
  const { container } = render(
    <MemoryRouter initialEntries={["/billing/inward-bills/7"]}>
      <Routes><Route path="/billing/inward-bills/:id" element={<InwardBillDetail />} /></Routes>
    </MemoryRouter>,
  );
  return (container.textContent || "").replace(/\s+/g, " ");
}

describe("InwardBillDetail's sums (B-42)", () => {
  it("show the round-off, to the paisa, so they add up to the total", () => {
    expect(pageText()).toContain("Taxable₹6,23,456.78CGST₹9,351.85SGST₹9,351.85Round off−₹0.48Total₹6,42,160.00");
  });

  it("call the supplier's TCS in the portal's value other charges, not a round-off (review of G8, S2)", () => {
    const was = { ...bill };
    Object.assign(bill, { round_off: "641.680", total_amount: "642802.160" });
    try {
      expect(pageText()).toContain("SGST₹9,351.85Other charges+₹641.68Total₹6,42,802.16");
    } finally {
      Object.assign(bill, was);
    }
  });
});
