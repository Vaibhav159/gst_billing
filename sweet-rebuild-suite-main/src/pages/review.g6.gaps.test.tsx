/**
 * The review's gap tests for P3-G6 part 1 (M4, S3), as the reviewer wrote them: each fails under a change the other
 * tests let through (the product chart's year from today rather than the pick; ₹0 instead of "—" while loading).
 */
import { screen, waitFor } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BusinessDetail from "./BusinessDetail";
import ProductDetail from "./ProductDetail";
import { renderRoutes } from "@/test/renderRoutes";

const { get, answers, hold } = vi.hoisted(() => ({ get: vi.fn(), answers: {} as Record<string, unknown>, hold: new Set<string>() }));
const PAST = "start_date=2025-04-01&end_date=2026-03-31";
Object.assign(answers, {
  "products/9/": { id: 9, name: "Gold Ornaments 22K", hsn_code: "71131910", gst_tax_rate: "0.0300", description: "" },
  "products/9/hsn_usage/": { catalog_hsn: "71131910", variants: [] },
  // The tiles' figures come with the product's sales (review S2): the page no longer asks the product list.
  [`products/9/sales/?${PAST}`]: {
    total_revenue: 35000, qty_sold: 5, usage_count: 2, tax: 1050, top_customers: [], recent_invoices: [], recent_sales: [],
    monthly: [{ year: 2025, month: 4, qty: 3, amount: 21000, tax: 630 }, { year: 2026, month: 1, qty: 2, amount: 14000, tax: 420 }],
  },
  "businesses/7/": { id: 7, name: "KIRAN GOLD HOUSE", gst_number: "08AAAAA0000A1Z5", state_name: "RAJASTHAN", address: "Udaipur" },
  "businesses/": { count: 1, results: [] },
  "customers/?page_size=1000": { count: 0, results: [] },
  [`invoices/?business_id=7&${PAST}&page_size=50`]: { count: 0, next: null, results: [] },
  [`invoices/totals/?business_id=7&${PAST}`]: { outward_total: "100.00", inward_total: "0.00", net_total: "100.00" },
  [`invoices/monthly_totals/?business_id=7&${PAST}`]: [],
  // The firm page's Top Customers (D-11's twin), which it asks for too.
  [`customers/top/?business=7&${PAST}&limit=6`]: [],
});

vi.mock("@/utils/api", () => ({ default: { get } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: false }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("recharts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("recharts")>()),
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  BarChart: ({ data }: { data: unknown }) => <pre data-testid="monthly-sales">{JSON.stringify(data)}</pre>,
  AreaChart: () => <pre />,
}));

beforeEach(() => {
  localStorage.setItem("gst_access_token", "t");
  hold.clear();
  get.mockReset();
  get.mockImplementation((url: string) => {
    if ([...hold].some((h) => url.startsWith(h))) return new Promise(() => {}); // never answers
    return url in answers ? Promise.resolve({ data: answers[url] }) : Promise.reject(new Error(`no answer for ${url}`));
  });
});

const Layout = () => <Outlet context={{ selectedFY: "2025-26", setSelectedFY: () => {} }} />;
const product = () => renderRoutes([{ element: <Layout />, children: [{ path: "/billing/product/:id", element: <ProductDetail /> }] }], ["/billing/product/9"]);
const firm = () => renderRoutes([{ element: <Layout />, children: [{ path: "/billing/business/:id", element: <BusinessDetail /> }] }], ["/billing/business/7"]);
const tile = (label: string) => screen.getByText(label, { selector: "p" }).parentElement!;

describe("reviewer's gap tests", () => {
  it("the product chart charts the year picked, not today's", async () => {
    product();
    await waitFor(() => expect(screen.getByTestId("monthly-sales").textContent).toContain('"qty":3'));
    const months = JSON.parse(screen.getByTestId("monthly-sales").textContent!);
    expect(months[0]).toMatchObject({ month: "Apr", qty: 3 });
    expect(months[9]).toMatchObject({ month: "Jan", qty: 2 });
  });

  it("the product tiles show — while their figures load, not ₹0", async () => {
    hold.add("products/9/sales/");
    product();
    await screen.findByText("Revenue", { selector: "p" });
    for (const label of ["Revenue", "Qty Sold", "Times Used", "Tax Collected", "Avg Rate"]) expect(tile(label)).toHaveTextContent(`${label}—`);
  });

  it("the firm tiles show — while their figures load, not ₹0", async () => {
    hold.add("invoices/");
    firm();
    await screen.findByText("Outward", { selector: "p" });
    for (const label of ["Outward", "Inward", "Net", "Invoices"]) expect(tile(label)).toHaveTextContent(`${label}—FY 2025-26`);
  });
});
