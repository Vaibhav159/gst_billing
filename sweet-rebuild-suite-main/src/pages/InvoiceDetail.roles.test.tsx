/**
 * A bill's page offers no write the server refuses the role (D-14, B-34): a viewer saw Edit, Duplicate, New and the
 * E-way Bill form, whose Save the server refuses (a POST). The API takes a viewer's GETs alone; an editor edits, makes
 * bills and saves an e-way bill. View Bill, Print, WhatsApp and Copy link read, and stay.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { who, phone, invoice } = vi.hoisted(() => ({
  who: { role: "viewer" },
  phone: { on: false },
  // A sale of goods outside Chapter 71 over ₹50,000 with no e-way bill yet: the page asks for one (B-31).
  invoice: {
    id: "1734", invoiceNumber: "30", invoice_date: "2026-04-01", customerId: "7", customerName: "Kavita Joshi",
    businessId: "14", businessName: "KIRAN GOLD HOUSE (SANDBOX)", type: "OUTWARD", isIGST: false,
    items: [{ productId: "line:1", productName: "Silver Tray", hsn: "8306", gstRate: 18, qty: 1, rate: 60000, unit: "pcs",
      amount: 70800, cgst: 5400, sgst: 5400, igst: 0 }],
    subtotal: 60000, totalCGST: 5400, totalSGST: 5400, totalIGST: 0, totalTax: 10800, total: 70800,
    paymentMode: "cash", financialYear: "2026-27", createdAt: "", updatedAt: "", lineItemCount: 1,
  },
}));

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoice: () => ({ item: invoice, isLoading: false, candidates: [], refetch: vi.fn() }),
  useInvoices: () => ({ items: [], remove: vi.fn() }),
  useBusiness: () => ({ item: { id: "14", name: "KIRAN GOLD HOUSE (SANDBOX)" } }),
  useCustomer: () => ({ item: { id: "7", name: "Kavita Joshi", mobile_number: "" } }),
  businessSlug: (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(async () => ({ data: { eway_bill_number: "123456789012",
  transporter_name: "RAJ ROADWAYS", transport_mode: "Road", vehicle_type: "Regular", vehicle_number: "RJ14AB1234" } })),
  post: vi.fn() } }));

import api from "@/utils/api";
import InvoiceDetail from "./InvoiceDetail";

afterEach(() => {
  who.role = "viewer";
  phone.on = false;
  for (const key of ["eway_bill_number", "transporter_name", "vehicle_number"]) delete (invoice as Record<string, unknown>)[key];
});

function open(role: string, onPhone = false) {
  who.role = role;
  phone.on = onPhone;
  return render(
    <MemoryRouter initialEntries={["/billing/invoice/1734"]}>
      <Routes><Route path="/billing/invoice/:id" element={<InvoiceDetail />} /></Routes>
    </MemoryRouter>,
  );
}
const edits = () => document.querySelectorAll('a[href="/billing/invoice/edit/1734"]').length;
const news = () => document.querySelectorAll('a[href="/billing/invoice/add"]').length;

describe("a bill's page for a viewer (D-14, B-34)", () => {
  it("offers no Edit, Duplicate, E-way Bill or New on a desktop; View Bill and Copy link stay", () => {
    open("viewer");
    expect(edits()).toBe(0);
    expect(screen.queryByRole("button", { name: /Duplicate/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /E-way Bill/ })).toBeNull();
    expect(news()).toBe(0);
    expect(screen.getByRole("link", { name: /View Bill/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Copy link/ })).toBeInTheDocument();
  });

  it("says an e-way bill may be needed, with no Generate", () => {
    open("viewer");
    expect(screen.getByText(/E-way bill may be required/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Generate/ })).toBeNull();
  });

  it("offers no Edit or E-way Bill in the phone bar; Print and WhatsApp stay", () => {
    open("viewer", true);
    expect(edits()).toBe(0);
    expect(screen.queryByTitle("E-way Bill")).toBeNull();
    expect(screen.getByRole("link", { name: /Print/ })).toBeInTheDocument();
    expect(screen.getByTitle("WhatsApp")).toBeInTheDocument();
  });
});

// The e-way form is the one place a bill's saved e-way bill shows. Hidden from a viewer outright, its number and vehicle
// went with it; a viewer opens it read-only once one is saved, with nothing to save.
describe("a bill's saved e-way bill for a viewer (D-14)", () => {
  for (const onPhone of [false, true]) {
    it(`opens read-only on ${onPhone ? "a phone" : "a desktop"}: the details shown, every box locked, no Save`, async () => {
      Object.assign(invoice, { eway_bill_number: "123456789012" });
      open("viewer", onPhone);
      fireEvent.click(onPhone ? screen.getByTitle("E-way Bill") : screen.getByRole("button", { name: /E-way Bill/ }));
      expect(await screen.findByDisplayValue("123456789012")).toBeDisabled();
      expect(screen.getByDisplayValue("RAJ ROADWAYS")).toBeDisabled();
      expect(screen.queryByRole("button", { name: /Save E-way Bill/ })).toBeNull();
      expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
    });
  }
});

// The form saves an e-way bill "pending", with its transporter, vehicle and distance and no number yet ("Details
// saved"). The button showed a viewer only once there was a number, so those details stayed out of a viewer's sight
// (review R-3).
describe("a bill's e-way details saved without a number, for a viewer (D-14)", () => {
  for (const onPhone of [false, true]) {
    it(`open read-only on ${onPhone ? "a phone" : "a desktop"}, with nothing to save`, async () => {
      Object.assign(invoice, { transporter_name: "RAJ ROADWAYS", vehicle_number: "RJ14AB1234" });
      vi.mocked(api.get).mockResolvedValueOnce({ data: { eway_bill_number: "", transporter_name: "RAJ ROADWAYS",
        transport_mode: "Road", vehicle_type: "Regular", vehicle_number: "RJ14AB1234", distance_km: 240 } });
      open("viewer", onPhone);
      fireEvent.click(onPhone ? screen.getByTitle("E-way Bill") : screen.getByRole("button", { name: /E-way Bill/ }));
      expect(await screen.findByDisplayValue("RJ14AB1234")).toBeDisabled();
      expect(screen.getByDisplayValue("RAJ ROADWAYS")).toBeDisabled();
      expect(screen.queryByRole("button", { name: /Save E-way Bill/ })).toBeNull();
    });
  }
});

describe("a bill's page for an editor (D-14)", () => {
  it("offers Edit, Duplicate, E-way Bill and New on a desktop", () => {
    open("editor");
    expect(edits()).toBe(1);
    expect(screen.getByRole("button", { name: /Duplicate/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /E-way Bill/ })).toBeInTheDocument();
    expect(news()).toBe(1);
    expect(screen.getByRole("button", { name: /Generate/ })).toBeInTheDocument();
  });

  it("offers Edit and E-way Bill in the phone bar", () => {
    open("editor", true);
    expect(edits()).toBe(1);
    expect(screen.getByTitle("E-way Bill")).toBeInTheDocument();
  });
});
