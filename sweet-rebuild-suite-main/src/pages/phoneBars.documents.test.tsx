/**
 * The phone action bars of this branch's pages, after PR 3's sticky bars (the move onto PR 3's final head). The bars of
 * a challan's page, the bill form (a bill, a challan, a bill from a challan, practice) and a bill's page sat at
 * `fixed bottom-16`: 64 px up, under the 66 px tab bar, with `safe-area-bottom` replacing py-3's bottom padding, so the
 * buttons' lower edge was 2 px under the tab bar at 320 and 390 px (notes/features/move/runs). They sit just above it
 * now, at PR 3's `.above-tab-bar`, as its Settings, Profile and Import Review bars do. And a practice bill's print bar
 * ran 7 px past a 320 px screen (PDF cut off): on a phone it wraps, the number whole. jsdom lays nothing out, so this
 * checks the classes; notes/features/move/measure.js measures the pages in a browser.
 */
import type { ReactElement } from "react";
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderAt, renderRoutes } from "@/test/renderRoutes";
import { savePracticeBill, type PracticeBill } from "@/utils/practiceStore";

const { invoice } = vi.hoisted(() => ({
  invoice: {
    id: "304", invoiceNumber: "304", invoice_date: "2026-11-12", customerId: "5", customerName: "LOCAL BUYER",
    businessId: "1", businessName: "KIRAN GOLD HOUSE", type: "OUTWARD", isIGST: false,
    items: [{ productId: "line:1", productName: "Gold chain 22K", hsn: "711319", gstRate: 3, qty: 12.05, rate: 7400, unit: "gms",
      amount: 91845.1, cgst: 1337.55, sgst: 1337.55, igst: 0 }],
    subtotal: 89170, totalCGST: 1337.55, totalSGST: 1337.55, totalIGST: 0, totalTax: 2675.1, total: 91845,
    paymentMode: "cash", financialYear: "2026-27", createdAt: "", updatedAt: "", lineItemCount: 1,
    documents: { credit_notes: [], challans: [] },
  },
}));
const CHALLAN = {
  id: 14, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, party_name: "LOCAL BUYER", party_address: "", party_gstin: "",
  party_state: "RAJASTHAN", place_of_supply: "08", challan_number: "DC/2026-27/14", challan_date: "2026-11-18", note: "",
  lines: [{ id: 101, product_name: "Gold necklace 22K", hsn_code: "711319", unit: "gms", gst_tax_rate: "0.0300", quantity: "10.000",
    rate: "7400.000", cgst: "0", sgst: "0", igst: "0", amount: "0", taxable: "74000.00", position: 0, state: "with_buyer", invoice: null,
    invoice_number: "", invoice_date: null, returned_on: null }],
  pieces: 1, with_buyer: 1, value: "0", value_with_buyer: "0", status: "open", due_date: "2027-05-18", created_by_name: "", created_at: "", updated_at: "",
};
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: "editor" } }) }));
vi.mock("@/contexts/MobileModeContext", () => ({ useMobileMode: () => ({ mobileMode: "expert", setMobileMode: () => {} }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => {
      const path = url.split("?")[0];
      if (path === "delivery-challans/14/") return Promise.resolve({ data: CHALLAN });
      if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
      if (path.startsWith("credit-notes/")) return Promise.resolve({ data: { count: 0, next: null, previous: null, results: [] } });
      return Promise.resolve({ data: [] });
    },
    post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn(),
  },
}));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoice: () => ({ item: invoice, isLoading: false, candidates: [], refetch: vi.fn() }),
  useInvoices: () => ({ items: [], remove: vi.fn(), create: vi.fn(), update: vi.fn() }),
  useBusiness: () => ({ item: { id: "1", name: "KIRAN GOLD HOUSE" } }),
  useCustomer: () => ({ item: { id: "5", name: "LOCAL BUYER", mobile_number: "" } }),
  businessSlug: (name: string) => name.toLowerCase(),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
// A real PDF is slow to make: the print gets a stand-in blob.
vi.mock("@react-pdf/renderer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@react-pdf/renderer")>()),
  pdf: (_doc: ReactElement) => ({ toBlob: () => Promise.resolve(new Blob(["%PDF"], { type: "application/pdf" })) }),
}));

import ChallanDetail from "./ChallanDetail";
import InvoiceDetail from "./InvoiceDetail";
import InvoiceForm from "./InvoiceForm";
import PracticePrint from "./PracticePrint";

/** The bar a button sits in: the nearest fixed ancestor. */
const barOf = (el: HTMLElement) => el.closest(".fixed") as HTMLElement;
function expectAboveTabBar(bar: HTMLElement) {
  expect(bar).toHaveClass("fixed", "above-tab-bar", "py-3");
  expect(bar).not.toHaveClass("bottom-16");
  expect(bar).not.toHaveClass("safe-area-bottom");
}

describe("this branch's phone action bars sit just above the tab bar", () => {
  it("on a challan's page", async () => {
    renderAt("/billing/challan/:id", <ChallanDetail />, "/billing/challan/14");
    expectAboveTabBar(barOf(await screen.findByRole("button", { name: /^Make bill/ })));
  });

  for (const [what, entry, kind] of [
    ["the bill form", "/billing/invoice/add", "bill"],
    ["a challan's form", "/billing/challan/new", "challan"],
    ["a practice bill's form", "/billing/practice", "practice"],
  ] as const) {
    it(`on ${what}`, async () => {
      localStorage.setItem("gst_last_user", "7");
      renderAt(entry, <InvoiceForm mode="create" kind={kind} />);
      const save = await screen.findByRole("button", { name: /^ ?(Create|Save practice bill)$/ });
      expectAboveTabBar(barOf(save));
      localStorage.clear();
    });
  }

  it("on a bill made from a challan's pieces", async () => {
    renderRoutes([{ path: "/billing/invoice/add", element: <InvoiceForm mode="create" /> }],
      [{ pathname: "/billing/invoice/add", state: { fromChallan: { challanId: 14, challanNumber: "DC/2026-27/14", lines: [{ id: 101, quantity: "10.000" }] } } }]);
    await screen.findByText(/Billing 1 piece from challan/);
    expectAboveTabBar(barOf(screen.getByRole("button", { name: /^ ?Create$/ })));
  });

  it("on a bill's page", async () => {
    localStorage.setItem("gst_access_token", "token");
    renderAt("/billing/invoice/:id", <InvoiceDetail />, "/billing/invoice/304");
    expectAboveTabBar(barOf(await screen.findByRole("link", { name: /Print/ })));
    localStorage.clear();
  });
});

describe("a practice bill's print bar on a phone", () => {
  it("wraps, so Print and PDF take a line of their own on a narrow screen, and keeps the number whole", async () => {
    localStorage.setItem("gst_last_user", "7");
    savePracticeBill({
      number: 2,
      form: { businessId: "1", customerId: "5", invoiceNumber: "PRACTICE-2", date: "2026-11-20", type: "OUTWARD", paymentMode: "", isIGST: false, placeOfSupply: "08" },
      items: [],
      invoice: { id: "practice-2", invoiceNumber: "PRACTICE-2", invoice_date: "2026-11-20", type: "OUTWARD", businessId: "1", customerId: "5",
        items: [], subtotal: 0, totalCGST: 0, totalSGST: 0, totalIGST: 0, totalTax: 0, total: 0 } as unknown as PracticeBill["invoice"],
      business: { id: "1", name: "KIRAN GOLD HOUSE" } as PracticeBill["business"],
      customer: { id: "5", name: "LOCAL BUYER" },
    }, "7");
    URL.createObjectURL = vi.fn(() => "blob:1");
    URL.revokeObjectURL = vi.fn();
    renderAt("/billing/practice/:number/print", <PracticePrint />, "/billing/practice/2/print");
    const pdfButton = await screen.findByRole("button", { name: /PDF/ });
    await waitFor(() => expect(pdfButton).toBeEnabled());
    const row = screen.getByRole("link", { name: /Back/ }).parentElement as HTMLElement;
    expect(row).toHaveClass("flex-wrap");
    expect(row).toContainElement(pdfButton);
    expect(screen.getAllByText("PRACTICE-2").find((el) => row.contains(el))).toHaveClass("whitespace-nowrap");
    localStorage.clear();
  });
});
