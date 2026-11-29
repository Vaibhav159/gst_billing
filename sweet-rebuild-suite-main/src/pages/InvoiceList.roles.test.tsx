/**
 * The invoice list offers no write the server refuses the role (D-14, B-34, A-41): a viewer saw New Invoice, AI Import,
 * Import, fifty Edit pencils and Duplicate, typed a whole bill and learned at Confirm & Save ("Create Failed (403)").
 * The API takes a viewer's GETs alone; an editor creates, edits and imports. Bulk PDF, QR Verify, Print, Share and the
 * exports read, and stay for everyone.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";

const { who, phone, rows } = vi.hoisted(() => ({
  who: { role: "viewer" },
  phone: { on: false },
  rows: { list: [] as unknown[] },
}));

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({
    items: rows.list, remove: () => {}, isLoading: false, isLoadingMore: false, hasMore: false, loadMore: () => {},
    totalCount: rows.list.length, error: null, refetch: () => {},
  }),
  useBusinesses: () => ({ items: [] }),
  useCustomers: () => ({ items: [] }),
  useDashboardStats: () => ({ data: null, isLoading: false, error: null, refetch: () => {} }),
  fetchAllInvoices: () => Promise.resolve([]),
}));

const BILL = {
  id: "9", invoiceNumber: "KGH/2026-27/9", invoice_date: "2026-10-05", customerName: "LOCAL BUYER", businessId: "14",
  businessName: "KIRAN GOLD HOUSE", type: "OUTWARD", paymentMode: "cash", subtotal: 900, totalTax: 27, roundedOff: 0,
  total: 927, items: [], lineItemCount: 1,
};

afterEach(() => { who.role = "viewer"; phone.on = false; rows.list = []; });

function open(role: string, { onPhone = false, list = [BILL] as unknown[] } = {}) {
  who.role = role;
  phone.on = onPhone;
  rows.list = list;
  return render(
    <MemoryRouter initialEntries={["/billing/invoice/list"]}>
      <Routes>
        <Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
          <Route path="/billing/invoice/list" element={<InvoiceList />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}
const link = (name: string | RegExp) => screen.queryByRole("link", { name });
const addLinks = (container: HTMLElement) => container.querySelectorAll('a[href="/billing/invoice/add"]');
async function rowMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: "More actions" }), { key: "Enter" });
  return screen.findByRole("menu");
}

describe("the invoice list for a viewer (D-14, B-34, A-41)", () => {
  it("offers no AI Import, Import, New Invoice or Edit on a desktop; Bulk PDF, QR Verify and Export stay", () => {
    open("viewer");
    expect(link("AI Import")).toBeNull();
    expect(link("Import")).toBeNull();
    expect(link(/New Invoice/)).toBeNull();
    expect(link("Edit invoice")).toBeNull();
    expect(link("Bulk PDF")).toHaveAttribute("href", "/billing/bulk-pdf");
    expect(link("QR Verify")).toHaveAttribute("href", "/billing/qr-scanner");
    expect(screen.getByTitle("Export the filtered list")).toBeInTheDocument();
  });

  it("offers no Duplicate in a row's menu; Print and Share PDF stay", async () => {
    open("viewer");
    const menu = await rowMenu();
    expect(within(menu).queryByRole("menuitem", { name: /Duplicate/ })).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: /Print/ })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /Share PDF/ })).toBeInTheDocument();
  });

  it("offers no Edit or Duplicate on a card of the grid", () => {
    open("viewer");
    fireEvent.click(screen.getAllByRole("button").find((b) => b.querySelector(".lucide-layout-grid"))!);
    expect(link("View invoice")).toBeInTheDocument();
    expect(link("Edit invoice")).toBeNull();
    expect(screen.queryByRole("button", { name: "Duplicate invoice" })).toBeNull();
    expect(link("Print invoice")).toBeInTheDocument();
  });

  it("offers no 'Create your first invoice' on an empty list", () => {
    const { container } = open("viewer", { list: [] });
    expect(screen.getByText("No invoices found")).toBeInTheDocument();
    expect(addLinks(container)).toHaveLength(0);
  });

  it("offers no 'Read bill photos', 'Import Excel' or + on a phone", () => {
    const { container } = open("viewer", { onPhone: true });
    expect(link("Read bill photos")).toBeNull();
    expect(link("Import Excel")).toBeNull();
    expect(addLinks(container)).toHaveLength(0);
  });
});

describe("the invoice list for an editor (D-14)", () => {
  it("offers AI Import, Import, New Invoice, Edit and Duplicate on a desktop", async () => {
    open("editor");
    expect(link("AI Import")).toHaveAttribute("href", "/billing/invoice/ai-import");
    expect(link("Import")).toHaveAttribute("href", "/billing/invoice/import");
    expect(link(/New Invoice/)).toHaveAttribute("href", "/billing/invoice/add");
    expect(link("Edit invoice")).toHaveAttribute("href", "/billing/invoice/edit/9");
    const menu = await rowMenu();
    expect(within(menu).getByRole("menuitem", { name: /Duplicate/ })).toBeInTheDocument();
  });

  it("offers Edit and Duplicate on a card of the grid", () => {
    open("editor");
    fireEvent.click(screen.getAllByRole("button").find((b) => b.querySelector(".lucide-layout-grid"))!);
    expect(link("Edit invoice")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Duplicate invoice" })).toBeInTheDocument();
  });

  it("offers 'Create your first invoice' on an empty list", () => {
    open("editor", { list: [] });
    expect(link(/Create your first invoice/)).toHaveAttribute("href", "/billing/invoice/add");
  });

  it("offers 'Read bill photos', 'Import Excel' and + on a phone", () => {
    const { container } = open("editor", { onPhone: true });
    expect(link("Read bill photos")).toBeInTheDocument();
    expect(link("Import Excel")).toBeInTheDocument();
    expect(addLinks(container)).toHaveLength(1);
  });
});
