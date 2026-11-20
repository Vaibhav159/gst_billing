/**
 * The Captures inbox (A-42): a PDF capture showed a broken picture and the alt text "Captur".
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useDataStore", () => ({ useBusinesses: () => ({ items: [] }) }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: true }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/useInwardBills", () => ({
  listCaptures: async () => ({ results: [
    { id: 1, image_url: "/media/inward_captures/bill.pdf?sig=x", supplier_hint: "JAIPUR BULLION", note: "", business_name: "KIRAN",
      created_at: "2026-10-20T10:00:00Z" },
    { id: 2, image_url: "/media/inward_captures/bill.jpg?sig=y", supplier_hint: "SURAT GOLD", note: "", business_name: "KIRAN",
      created_at: "2026-10-20T10:00:00Z" },
    // "pdf" in its name, a photo all the same (review of P2-G4, M-8: W25).
    { id: 3, image_url: "/media/inward_captures/pdf-scan.jpg?sig=z", supplier_hint: "MUMBAI GOLD", note: "", business_name: "KIRAN",
      created_at: "2026-10-20T10:00:00Z" },
  ] }),
  deleteCapture: vi.fn(),
  useInwardBills: () => ({ items: [], count: 0, hasNext: false, hasPrevious: false, loading: false, error: null }),
}));

import InwardBills from "./InwardBills";

describe("the Captures inbox (A-42)", () => {
  it("shows a PDF capture as a PDF, a photo as its picture", async () => {
    render(<MemoryRouter><Routes><Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
      <Route path="*" element={<InwardBills />} />
    </Route></Routes></MemoryRouter>);
    expect(await screen.findByLabelText("A PDF")).toBeInTheDocument();
    expect(screen.getAllByLabelText("A PDF")).toHaveLength(1);
    expect(screen.getAllByRole("img", { name: "Captured bill" })).toHaveLength(2);
  });
});
