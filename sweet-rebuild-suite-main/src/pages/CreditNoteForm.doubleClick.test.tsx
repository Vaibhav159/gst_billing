/**
 * PR 3's W-20 on the credit note form: a double-click on Review & save opened the review, and its second click, landing
 * on the review's backdrop, closed it at once. The backdrop now ignores a double-click's second click, as the bill
 * form's does.
 */
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import CreditNoteForm from "./CreditNoteForm";

vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => {
      if (url === "invoices/208/") return Promise.resolve({ data: bill });
      if (url === "businesses/1/") return Promise.resolve({ data: { id: 1, name: "KIRAN JEWELLERS", gst_number: "08AAAPK1234L1Z5", state_name: "Rajasthan" } });
      if (url.startsWith("credit-notes/next_number/")) return Promise.resolve({ data: { next_number: "CN/2026-27/3" } });
      if (url.startsWith("credit-notes/?")) return Promise.resolve({ data: { count: 0, next: null, previous: null, results: [] } });
      return Promise.resolve({ data: {} });
    },
    post: vi.fn(),
  },
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const bill = {
  id: 208, invoice_number: "208", invoice_date: "2026-11-12", business: 1, customer: 8, customer_name: "Sona Ornaments",
  type_of_invoice: "outward", total_amount: "179879.00", round_off: "-0.200", party_name: "Sona Ornaments",
  party_address: "Manek Chowk, Ahmedabad", party_gstin: "24AACFS5512M1Z8", party_state: "Gujarat", place_of_supply: "24",
  line_items: [
    { id: 501, invoice: 208, product_name: "Gold necklace 22K", hsn_code: "711319", gst_tax_rate: "0.0300", quantity: "18.400",
      rate: "7400.000", amount: "140244.800", cgst: "0.000", sgst: "0.000", igst: "4084.800", unit: "gms" },
  ],
};

const REVIEW = "Review credit note before saving";
async function openReview() {
  renderRoutes([{ path: "/billing/invoice/:id/credit-note", element: <CreditNoteForm /> }], ["/billing/invoice/208/credit-note"]);
  fireEvent.change(await screen.findByRole("textbox", { name: "Came back, Gold necklace 22K" }), { target: { value: "18.4" } });
  fireEvent.click(screen.getByRole("button", { name: "Review & save" }));
  return screen.findByRole("dialog", { name: REVIEW });
}

describe("a double-click on the credit note's Review & save (W-20)", () => {
  it("opens the review, and it stays open", async () => {
    fireEvent.click(await openReview(), { detail: 2 });
    expect(screen.getByRole("dialog", { name: REVIEW })).toBeInTheDocument();
  });

  it("still closes it on a click of its own on the backdrop", async () => {
    fireEvent.click(await openReview(), { detail: 1 });
    expect(screen.queryByRole("dialog", { name: REVIEW })).toBeNull();
  });
});
