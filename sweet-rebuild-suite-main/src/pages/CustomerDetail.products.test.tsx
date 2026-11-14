/**
 * The customer page's Top Products come from the server, for the customer and every year, as the page's totals do
 * (D-11): the card added up line items from invoice list rows, which carry none, so it never showed, and each row
 * linked to a line's own id ("Product not found").
 */
import { screen, within } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import CustomerDetail from "./CustomerDetail";
import { renderRoutes } from "@/test/renderRoutes";

const { get } = vi.hoisted(() => {
  const answers: Record<string, unknown> = {
    "invoices/totals/?customer_id=5": { outward_total: "84100", inward_total: "0" },
    "products/top/?customer=5&limit=5": [
      { id: 9, name: "Gold Ornaments 22K", total_amount: 84000, total_quantity: 12, invoice_count: 2, unit: "gms" },
      { id: null, name: "Loose Stones", total_amount: 100, total_quantity: 1, invoice_count: 1, unit: "ct" },
    ],
  };
  return { get: vi.fn((url: string) => (url in answers ? Promise.resolve({ data: answers[url] }) : Promise.reject(new Error(`no answer for ${url}`)))) };
});

vi.mock("@/hooks/useDataStore", () => ({
  useCustomer: () => ({ item: { id: "5", name: "ASHA DEVI", gst_number: "", state_name: "RAJASTHAN" }, isLoading: false }),
  useCustomers: () => ({ remove: vi.fn() }),
  useBusinesses: () => ({ items: [] }),
  // List rows, as the list sends them: no line items.
  useInvoices: () => ({ items: [{ id: "1", invoiceNumber: "1", invoice_date: "2026-06-01", customerId: "5", type: "OUTWARD",
    total: 84100, items: [] }], totalCount: 1 }),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: false }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/utils/api", () => ({ default: { get } }));

const Layout = () => <Outlet context={{ selectedFY: "2026-27", setSelectedFY: () => {} }} />;
const open = () => renderRoutes([{ element: <Layout />, children: [{ path: "/billing/customer/:id", element: <CustomerDetail /> }] }],
  ["/billing/customer/5"]);

describe("the customer page's Top Products (D-11)", () => {
  it("are the server's, for the customer, every year", async () => {
    open();
    const heading = await screen.findByText(/^Top Products/);
    expect(heading).toHaveTextContent(/^Top Products$/);
    const card = heading.parentElement!;
    expect(card).toHaveTextContent("Gold Ornaments 22K₹84,000");
    expect(card).toHaveTextContent("Loose Stones₹100");
  });

  it("open a product on file, and don't link one that isn't", async () => {
    open();
    const card = (await screen.findByText(/^Top Products/)).parentElement!;
    expect(within(card).getByText("Gold Ornaments 22K").closest("a")).toHaveAttribute("href", "/billing/product/9");
    expect(within(card).getByText("Loose Stones").closest("a")).toBeNull();
  });
});
