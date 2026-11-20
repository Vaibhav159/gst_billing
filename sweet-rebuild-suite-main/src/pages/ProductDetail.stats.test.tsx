/**
 * The product page shows the product's own figures for the year picked at the top (D-11). It added up line items from
 * invoice list rows, which carry none, so every product showed ₹0, 0, 0, ₹0, ₹0 while the product list showed Gold
 * Ornaments 22K at ₹1,25,89,283, 1236.003 sold, 51 uses. The tiles now come from the list's own figures for the
 * product; the chart, top buyers and recent bills from the product's sales on the server.
 */
import { screen, waitFor, within } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProductDetail from "./ProductDetail";
import { renderRoutes } from "@/test/renderRoutes";

const { phone } = vi.hoisted(() => ({ phone: { on: false } }));
const SALES = "products/9/sales/?start_date=2026-04-01&end_date=2027-03-31";
const { get, answers } = vi.hoisted(() => {
  const answers: Record<string, unknown> = {
    "products/9/": { id: 9, name: "Gold Ornaments 22K", hsn_code: "71131910", gst_tax_rate: "0.0300", description: "" },
    "products/9/hsn_usage/": { catalog_hsn: "71131910", variants: [] },
    // The tiles' figures with the rest, as the product list counts them (review S2).
    "products/9/sales/?start_date=2026-04-01&end_date=2027-03-31": {
      total_revenue: 12589283, qty_sold: 1236.003, usage_count: 51, tax: 366678.15,
      monthly: [{ year: 2026, month: 4, qty: 100.5, amount: 1000000, tax: 30000 }, { year: 2027, month: 2, qty: 7.25, amount: 72500, tax: 2175 }],
      top_customers: [{ id: 5, name: "RAMESH JEWELLERS", qty: 300.25, revenue: 3100000 }, { id: 6, name: "ASHA DEVI", qty: 12, revenue: 120000 }],
      recent_invoices: [
        { id: 71, invoice_number: "KGH/2026-27/108", invoice_date: "2026-10-30", customer_id: 6, customer_name: "ASHA DEVI",
          type_of_invoice: "outward", qty: 12, amount: 120000 },
        { id: 70, invoice_number: "SB-55", invoice_date: "2026-10-12", customer_id: 8, customer_name: "SURAT BULLION",
          type_of_invoice: "inward", qty: 50, amount: 350000 },
      ],
      // Its latest sales apart, which a phone lists (round-2 review M-2).
      recent_sales: [
        { id: 71, invoice_number: "KGH/2026-27/108", invoice_date: "2026-10-30", customer_id: 6, customer_name: "ASHA DEVI",
          type_of_invoice: "outward", qty: 12, amount: 120000 },
      ],
    },
  };
  return {
    answers,
    get: vi.fn((url: string) => (url in answers ? Promise.resolve({ data: answers[url] }) : Promise.reject(new Error(`no answer for ${url}`)))),
  };
});
const yearsSales = answers[SALES];

vi.mock("@/utils/api", () => ({ default: { get } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: false }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
// The chart's data, as the page hands it over (jsdom draws no chart).
vi.mock("recharts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("recharts")>()),
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  BarChart: ({ data }: { data: unknown }) => <pre data-testid="monthly-sales">{JSON.stringify(data)}</pre>,
}));

beforeEach(() => {
  localStorage.setItem("gst_access_token", "t");
  get.mockClear();
});
afterEach(() => {
  phone.on = false;
  answers[SALES] = yearsSales;
});

const Layout = () => <Outlet context={{ selectedFY: "2026-27", setSelectedFY: () => {} }} />;
const open = () => renderRoutes([{ element: <Layout />, children: [{ path: "/billing/product/:id", element: <ProductDetail /> }] }],
  ["/billing/product/9"]);
const tile = (label: string) => screen.getByText(label, { selector: "p" }).parentElement!;

describe("the product page's figures (D-11)", () => {
  it("shows the product list's figures for the product, for the year picked", async () => {
    open();
    await waitFor(() => expect(tile("Revenue")).toHaveTextContent("₹1.26Cr"));
    // Each tooltip names the year (review S7).
    expect(tile("Revenue")).toHaveAttribute("title", "₹1,25,89,283 in FY 2026-27");
    expect(tile("Qty Sold")).toHaveAttribute("title", "1236.003 units sold in FY 2026-27");
    expect(tile("Times Used")).toHaveAttribute("title", "51 invoice lines name this product in FY 2026-27");
    expect(tile("Qty Sold")).toHaveTextContent("1,236.003");
    expect(tile("Times Used")).toHaveTextContent("51");
    await waitFor(() => expect(tile("Tax Collected")).toHaveTextContent("₹3.67L"));
    expect(tile("Tax Collected")).toHaveAttribute("title", "₹3,66,678 in FY 2026-27");
    // ₹1,25,89,283 over 1236.003.
    expect(tile("Avg Rate")).toHaveAttribute("title", "₹10,185 per unit in FY 2026-27");
  });

  it("charts the year's sales month by month, April to March", async () => {
    open();
    await waitFor(() => expect(screen.getByTestId("monthly-sales").textContent).toContain("100.5"));
    const months = JSON.parse(screen.getByTestId("monthly-sales").textContent!);
    expect(months.map((m: { qty: number }) => m.qty)).toEqual([100.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 7.25, 0]);
    expect(months[0].month).toBe("Apr");
    expect(months[10].month).toBe("Feb");
  });

  it("lists the top buyers and the latest bills from the product's sales", async () => {
    open();
    const buyers = (await screen.findByText("Top Buyers")).parentElement!;
    expect(within(buyers).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/billing/customer/5", "/billing/customer/6"]);
    expect(buyers).toHaveTextContent("RAMESH JEWELLERS300.25 qty₹31,00,000");
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^KGH\/2026-27\/108.*ASHA DEVI12₹1,20,000OUTWARD$/),
      expect.stringMatching(/^SB-55.*SURAT BULLION50₹3,50,000INWARD$/),
    ]);
  });

  it("asks for no bills or customers of its own, nor the product list", async () => {
    open();
    await waitFor(() => expect(tile("Revenue")).toHaveTextContent("₹1.26Cr"));
    const asked = get.mock.calls.map(([url]) => url as string);
    expect(asked.filter((url) => url.startsWith("invoices/") || url.startsWith("customers/") || url.startsWith("products/?"))).toEqual([]);
  });

  it("on a phone, lists the latest sales only, each row as it was (review M3)", async () => {
    // A phone row shows no Type, so a purchase there looked like a sale; the desktop's table keeps both.
    phone.on = true;
    open();
    const sale = (await screen.findByText("KGH/2026-27/108")).closest("a")!;
    expect(sale).toHaveAttribute("href", "/billing/invoice/71");
    expect(screen.queryByText("SB-55")).toBeNull();
    expect(screen.getByText(/^Recent Invoices/)).toHaveTextContent("Recent Invoices (1)");
  });

  it("on a phone, lists the latest sales when the latest bills are all purchases (round-2 review M-2)", async () => {
    // Filtered from the latest 8 bills of both kinds, eight restocks left "No invoices yet" under the product's sales.
    const restock = (i: number) => ({ id: 80 + i, invoice_number: `SB-${60 + i}`, invoice_date: `2026-10-${20 - i}`,
      customer_id: 8, customer_name: "SURAT BULLION", type_of_invoice: "inward", qty: 50, amount: 350000 });
    const septemberSale = { id: 64, invoice_number: "KGH/2026-27/091", invoice_date: "2026-09-18", customer_id: 6,
      customer_name: "ASHA DEVI", type_of_invoice: "outward", qty: 2, amount: 14000 };
    answers[SALES] = { ...(yearsSales as object), recent_invoices: Array.from({ length: 8 }, (_, i) => restock(i)),
      recent_sales: [septemberSale] };
    phone.on = true;
    open();
    const sale = (await screen.findByText("KGH/2026-27/091")).closest("a")!;
    expect(sale).toHaveAttribute("href", "/billing/invoice/64");
    expect(sale).toHaveTextContent("ASHA DEVI");
    expect(screen.queryByText(/^No sales in FY/)).toBeNull();
    expect(screen.queryByText("SB-60")).toBeNull();
    expect(screen.getByText(/^Recent Invoices/)).toHaveTextContent("Recent Invoices (1)");
  });

  it("on a desktop, keeps the latest bills of both kinds in its table", async () => {
    answers[SALES] = { ...(yearsSales as object), recent_sales: [] };
    open();
    await waitFor(() => expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(3));
    expect(screen.getByText("SB-55")).toBeInTheDocument();
  });
});

// They said "Recent Invoices (0)" and, on a phone, "No invoices yet" while the figures loaded, when they didn't come, and
// in a year without sales, under tiles saying "—"; the desktop's table said nothing (review of D-11, M1).
describe.each([["on a phone", true], ["on a desktop", false]])("the product page's Recent Invoices, %s", (_where, on) => {
  const answer = get.getMockImplementation()!;
  const salesAnswer = (sales: () => Promise<{ data: unknown }>) =>
    get.mockImplementation((url: string) => (url === SALES ? sales() : answer(url)));
  afterEach(() => { get.mockImplementation(answer); });
  const heading = () => screen.getByText(/^Recent Invoices/);
  const card = () => heading().closest(".elevated-card") as HTMLElement;

  it("say they're loading while they load, with no count", async () => {
    phone.on = on;
    salesAnswer(() => new Promise(() => {}));
    open();
    await screen.findByText("Gold Ornaments 22K", { selector: "h1" });
    expect(heading()).toHaveTextContent("Recent Invoices (—)");
    expect(card()).toHaveTextContent("Loading…");
  });

  it("say they couldn't be loaded, not that there were none", async () => {
    phone.on = on;
    salesAnswer(() => Promise.reject(new Error("offline")));
    open();
    await waitFor(() => expect(card()).toHaveTextContent("Couldn't load this product's bills."));
    expect(heading()).toHaveTextContent("Recent Invoices (—)");
    expect(card()).not.toHaveTextContent(/No sales|No invoices|Loading/);
  });

  it("say the year had no sales, for a product sold in others", async () => {
    phone.on = on;
    answers[SALES] = { total_revenue: 0, qty_sold: 0, usage_count: 0, tax: 0, monthly: [], top_customers: [],
      recent_invoices: [], recent_sales: [] };
    open();
    await waitFor(() => expect(card()).toHaveTextContent("No sales in FY 2026-27"));
    expect(heading()).toHaveTextContent("Recent Invoices (0)");
  });
});
