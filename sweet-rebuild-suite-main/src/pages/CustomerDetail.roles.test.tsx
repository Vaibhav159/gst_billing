/**
 * The customer page offers no write the server refuses the role (D-14): a viewer saw Edit on the desktop and in the
 * phone bar, and the invoices card's New. An editor edits a customer and makes bills. Statement and the PDFs read,
 * and stay.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { who, phone } = vi.hoisted(() => ({ who: { role: "viewer" }, phone: { on: false } }));

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock("@/hooks/useDataStore", () => ({
  useCustomer: () => ({ item: { id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }, isLoading: false }),
  useBusinesses: () => ({ items: [] }),
  useInvoices: () => ({ items: [{ id: "1", invoiceNumber: "1", invoice_date: "2026-05-10", customerId: "5", type: "OUTWARD", total: 1030, items: [] }], totalCount: 1 }),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: { outward_total: "1030", inward_total: "0" } })) } }));
import CustomerDetail from "./CustomerDetail";

afterEach(() => { who.role = "viewer"; phone.on = false; });

async function open(role: string, onPhone = false) {
  who.role = role;
  phone.on = onPhone;
  render(
    <MemoryRouter initialEntries={["/billing/customer/5"]}>
      <Routes><Route path="/billing/customer/:id" element={<CustomerDetail />} /></Routes>
    </MemoryRouter>,
  );
  await screen.findAllByRole("link", { name: /Statement/ });
}
const edits = () => document.querySelectorAll('a[href="/billing/customer/edit/5"]').length;
const news = () => document.querySelectorAll('a[href="/billing/invoice/add"]').length;

describe("the customer page for a viewer (D-14)", () => {
  it("offers no Edit or New on a desktop; Statement and Download All PDFs stay", async () => {
    await open("viewer");
    expect(edits()).toBe(0);
    expect(news()).toBe(0);
    expect(screen.getByRole("button", { name: /Download All PDFs/ })).toBeInTheDocument();
  });

  it("offers no Edit in the phone bar; PDFs and Statement stay", async () => {
    await open("viewer", true);
    expect(edits()).toBe(0);
    expect(screen.getByRole("button", { name: /PDFs/ })).toBeInTheDocument();
  });
});

describe("the customer page for an editor (D-14)", () => {
  it("offers Edit and New on a desktop", async () => {
    await open("editor");
    expect(edits()).toBe(1);
    expect(news()).toBe(1);
  });

  it("offers Edit in the phone bar", async () => {
    await open("editor", true);
    expect(edits()).toBe(1);
  });
});
