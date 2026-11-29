/**
 * A bill something is filed against is locked (C1, I1): with credit notes, or once it billed challan pieces. Its Edit,
 * on a desktop and on a phone, says why and names them with links, instead of opening the form. The bill also says
 * which challan's pieces it billed (R2-F20).
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { invoice, phone } = vi.hoisted(() => ({
  invoice: {
    id: "304", invoiceNumber: "304", invoice_date: "2026-11-12", customerId: "8", customerName: "Mehta Jewels",
    businessId: "1", businessName: "KIRAN JEWELLERS", type: "OUTWARD", isIGST: false,
    items: [{ productId: "line:1", productName: "Gold chain 22K", hsn: "711319", gstRate: 3, qty: 12.05, rate: 7400, unit: "gms",
      amount: 91845.1, cgst: 1337.55, sgst: 1337.55, igst: 0 }],
    subtotal: 89170, totalCGST: 1337.55, totalSGST: 1337.55, totalIGST: 0, totalTax: 2675.1, total: 91845,
    paymentMode: "cash", financialYear: "2026-27", createdAt: "", updatedAt: "", lineItemCount: 1,
    documents: { credit_notes: [], challans: [] },
  } as Record<string, unknown>,
  phone: { on: false },
}));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoice: () => ({ item: invoice, isLoading: false, candidates: [], refetch: vi.fn() }),
  useInvoices: () => ({ items: [], remove: vi.fn() }),
  useBusiness: () => ({ item: { id: "1", name: "KIRAN JEWELLERS" } }),
  useCustomer: () => ({ item: { id: "8", name: "Mehta Jewels", mobile_number: "" } }),
  businessSlug: (name: string) => name.toLowerCase(),
}));
vi.mock("@/utils/api", () => ({ default: { get: () => Promise.resolve({ data: { count: 0, next: null, previous: null, results: [] } }) } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
// An editor: PR 3 shows Edit to canEdit alone (D-14), and the lock is inside it.
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true, canEdit: true, canDelete: false }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import InvoiceDetail from "./InvoiceDetail";

const NOTES = { credit_notes: [{ id: 1, note_number: "CN/2026-27/1" }, { id: 2, note_number: "CN/2026-27/2" }], challans: [] };
const CHALLAN = { credit_notes: [], challans: [{ id: 14, challan_number: "DC/2026-27/14" }] };

beforeEach(() => {
  localStorage.setItem("gst_access_token", "token");
  invoice.documents = { credit_notes: [], challans: [] };
  phone.on = false;
});

const renderBill = () => render(
  <MemoryRouter initialEntries={["/billing/invoice/304"]}>
    <Routes>
      <Route path="/billing/invoice/edit/:id" element={<p>THE BILL FORM</p>} />
      <Route path="/billing/invoice/:id" element={<InvoiceDetail />} />
    </Routes>
  </MemoryRouter>,
);

describe("a locked bill's Edit (C1, I1)", () => {
  it("opens the form for a bill nothing is filed against", () => {
    renderBill();
    expect(screen.getByRole("link", { name: /Edit/ })).toHaveAttribute("href", "/billing/invoice/edit/304");
  });

  it("names the credit notes, with links, and opens no form", async () => {
    invoice.documents = NOTES;
    renderBill();
    expect(screen.queryByRole("link", { name: /^ ?Edit$/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^ ?Edit$/ }));
    const why = await screen.findByRole("alertdialog", { name: "Bill 304 can't be edited" });
    expect(why).toHaveTextContent("Credit notes CN/2026-27/1, CN/2026-27/2 are filed against this bill, so its lines, party, firm, type and date can't change. Delete its credit notes first, or make another credit note for goods that came back.");
    expect(within(why).getByRole("link", { name: "CN/2026-27/2" })).toHaveAttribute("href", "/billing/credit-note/2");
    expect(screen.queryByText("THE BILL FORM")).toBeNull();
    fireEvent.click(within(why).getByRole("button", { name: "OK" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("names the challan whose pieces it billed, and how to go on", async () => {
    invoice.documents = CHALLAN;
    renderBill();
    fireEvent.click(screen.getByRole("button", { name: /^ ?Edit$/ }));
    const why = await screen.findByRole("alertdialog");
    expect(why).toHaveTextContent("This bill billed pieces of challan DC/2026-27/14. To change it, delete the bill (its pieces go back with the buyer) and bill them again from the challan.");
    expect(within(why).getByRole("link", { name: "DC/2026-27/14" })).toHaveAttribute("href", "/billing/challan/14");
  });

  it("says why on a phone too, from the bottom bar", async () => {
    phone.on = true;
    invoice.documents = NOTES;
    renderBill();
    fireEvent.click(screen.getByRole("button", { name: /^ ?Edit$/ }));
    expect(await screen.findByRole("alertdialog", { name: "Bill 304 can't be edited" })).toBeInTheDocument();
    expect(screen.queryByText("THE BILL FORM")).toBeNull();
  });
});

describe("a bill made from a challan's pieces (R2-F20)", () => {
  it("says so, with a link to the challan", () => {
    invoice.documents = CHALLAN;
    renderBill();
    const line = screen.getByText("Billed pieces of challan").parentElement as HTMLElement;
    expect(line).toHaveTextContent("Billed pieces of challan DC/2026-27/14");
    expect(within(line).getByRole("link", { name: "DC/2026-27/14" })).toHaveAttribute("href", "/billing/challan/14");
  });

  it("says nothing of challans on a bill typed in", () => {
    renderBill();
    expect(screen.queryByText(/Billed pieces of challan/)).toBeNull();
  });
});
