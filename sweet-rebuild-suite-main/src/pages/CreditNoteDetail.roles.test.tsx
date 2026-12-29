/**
 * A credit note's page offers Delete to an admin alone (PR 3's D-14, for this branch's pages): the notes API is
 * RoleBasedPermission, so an editor's DELETE is refused, and a viewer only reads. Print reads, and stays for everyone.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { who, phone } = vi.hoisted(() => ({ who: { role: "viewer" }, phone: { on: false } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const NOTE = {
  id: 3, business: 1, business_name: "KIRAN JEWELLERS", customer: 8, invoice: 208, invoice_number: "208", invoice_date: "2026-11-12",
  note_number: "CN/2026-27/3", note_date: "2026-11-20", reason: "returned", party_name: "Sona Ornaments", party_address: "",
  party_gstin: "", party_state: "Rajasthan", place_of_supply: "08", round_off: "0.000", total_amount: "76220.00", taxable: "74000.00",
  cgst: "1110.000", sgst: "1110.000", igst: "0.000",
  lines: [{ id: 9, source_line_id: 501, product_name: "Gold necklace 22K", hsn_code: "711319", unit: "gms", gst_tax_rate: "0.0300",
    quantity: "10.000", rate: "7400.000", cgst: "1110.000", sgst: "1110.000", igst: "0.000", amount: "76220.000", taxable: "74000.00", position: 0 }],
  created_by_name: "Kiran", created_at: "",
};
vi.mock("@/utils/api", () => ({ default: { get: (url: string) => Promise.resolve({ data: url === "credit-notes/3/" ? NOTE : {} }), delete: vi.fn() } }));

import CreditNoteDetail from "./CreditNoteDetail";

afterEach(() => { who.role = "viewer"; phone.on = false; });

async function open(role: string, onPhone = false) {
  who.role = role;
  phone.on = onPhone;
  render(
    <MemoryRouter initialEntries={["/billing/credit-note/3"]}>
      <Routes><Route path="/billing/credit-note/:id" element={<CreditNoteDetail />} /></Routes>
    </MemoryRouter>,
  );
  await screen.findByText("Gold necklace 22K");
}

describe("a credit note's Delete (D-14)", () => {
  for (const onPhone of [false, true]) {
    const where = onPhone ? "a phone" : "a desktop";
    it(`isn't offered to a viewer on ${where}; Print is`, async () => {
      await open("viewer", onPhone);
      expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
      expect(screen.getByRole("link", { name: /Print/ })).toHaveAttribute("href", "/billing/credit-note/3/print");
    });

    it(`isn't offered to an editor on ${where}`, async () => {
      await open("editor", onPhone);
      expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
    });

    it(`is offered to an admin on ${where}`, async () => {
      await open("admin", onPhone);
      expect(screen.getByRole("button", { name: /Delete/ })).toBeInTheDocument();
    });
  }
});
