/**
 * A bill's page and this branch's documents, for each role (PR 3's D-14): a credit note is a POST the server takes from
 * an editor or an admin, so a viewer gets no Credit note button, on a desktop or in the phone's ⋯. A bill with credit
 * notes is locked: Edit shows to canEdit alone (PR 3), and says why there; a viewer gets neither. The notes on the bill
 * and the challan it billed are read, and listed for everyone.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { who, phone, invoice } = vi.hoisted(() => ({
  who: { role: "viewer" },
  phone: { on: false },
  invoice: {
    id: "304", invoiceNumber: "304", invoice_date: "2026-11-12", customerId: "8", customerName: "Mehta Jewels",
    businessId: "1", businessName: "KIRAN JEWELLERS", type: "OUTWARD", isIGST: false,
    items: [{ productId: "line:1", productName: "Gold chain 22K", hsn: "711319", gstRate: 3, qty: 12.05, rate: 7400, unit: "gms",
      amount: 91845.1, cgst: 1337.55, sgst: 1337.55, igst: 0 }],
    subtotal: 89170, totalCGST: 1337.55, totalSGST: 1337.55, totalIGST: 0, totalTax: 2675.1, total: 91845,
    paymentMode: "cash", financialYear: "2026-27", createdAt: "", updatedAt: "", lineItemCount: 1,
    documents: { credit_notes: [{ id: 1, note_number: "CN/2026-27/1" }], challans: [{ id: 14, challan_number: "DC/2026-27/14" }] },
  } as Record<string, unknown>,
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoice: () => ({ item: invoice, isLoading: false, candidates: [], refetch: vi.fn() }),
  useInvoices: () => ({ items: [], remove: vi.fn() }),
  useBusiness: () => ({ item: { id: "1", name: "KIRAN JEWELLERS" } }),
  useCustomer: () => ({ item: { id: "8", name: "Mehta Jewels", mobile_number: "" } }),
  businessSlug: (name: string) => name.toLowerCase(),
}));
vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => Promise.resolve({ data: url.startsWith("credit-notes/") ? {
      count: 1, next: null, previous: null,
      results: [{ id: 1, note_number: "CN/2026-27/1", note_date: "2026-11-14", total_amount: "30900.00" }],
    } : {} }),
    post: vi.fn(),
  },
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import InvoiceDetail from "./InvoiceDetail";

afterEach(() => { who.role = "viewer"; phone.on = false; localStorage.clear(); });

function open(role: string, onPhone = false) {
  who.role = role;
  phone.on = onPhone;
  localStorage.setItem("gst_access_token", "token");
  render(
    <MemoryRouter initialEntries={["/billing/invoice/304"]}>
      <Routes><Route path="/billing/invoice/:id" element={<InvoiceDetail />} /></Routes>
    </MemoryRouter>,
  );
}
const creditNoteLinks = () => document.querySelectorAll('a[href="/billing/invoice/304/credit-note"]').length;
const openMenu = async () => {
  fireEvent.keyDown(screen.getByRole("button", { name: "More actions" }), { key: "Enter" });
  await screen.findByRole("menu");
  return screen.getAllByRole("menuitem").map((item) => item.textContent?.trim());
};

describe("a bill's page and its documents, for a viewer (D-14)", () => {
  it("offers no Credit note and no Edit on a desktop; the notes and the challan billed are listed", async () => {
    open("viewer");
    expect(await screen.findByText("Credit notes on this bill")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^CN\/2026-27\/1/ })).toHaveAttribute("href", "/billing/credit-note/1");
    expect(screen.getByRole("link", { name: "DC/2026-27/14" })).toHaveAttribute("href", "/billing/challan/14");
    expect(creditNoteLinks()).toBe(0);
    expect(screen.queryByRole("button", { name: /^ ?Edit$/ })).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("offers no Edit, and no ⋯ with a Credit note, on a phone", async () => {
    open("viewer", true);
    await screen.findByText("Credit notes on this bill");
    expect(screen.queryByRole("button", { name: /^ ?Edit$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  });
});

describe("a bill's page and its documents, for an editor (D-14)", () => {
  it("offers Credit note on a desktop, and Edit says why the bill is locked", async () => {
    open("editor");
    expect(creditNoteLinks()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: /^ ?Edit$/ }));
    const lock = await screen.findByRole("alertdialog");
    expect(within(lock).getByRole("link", { name: "CN/2026-27/1" })).toHaveAttribute("href", "/billing/credit-note/1");
  });

  it("offers Credit note in the phone's ⋯, and Edit says why there too", async () => {
    open("editor", true);
    expect(await openMenu()).toEqual(["New bill", "Duplicate", "Credit note"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: /^ ?Edit$/ }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("Bill 304 can't be edited");
  });
});

describe("a bill's page and its documents, for an admin (D-14)", () => {
  it("offers Credit note beside Delete in the phone's ⋯", async () => {
    open("admin", true);
    expect(await openMenu()).toEqual(["New bill", "Duplicate", "Credit note", "Delete invoice"]);
  });
});
