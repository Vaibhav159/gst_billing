/**
 * The firm page's figures are the year picked at the top, and say so (D-11). The tiles added up the latest 50 bills of
 * every year (KIRAN showed Outward ₹65.46L, Inward ₹2.02Cr and "Invoices 50" against ₹43,30,385 on the firm list for
 * FY 2026-27), and the chart's year came from a field the firm doesn't have, so it charted the calendar year's FY.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BusinessDetail from "./BusinessDetail";
import { renderRoutes } from "@/test/renderRoutes";

const YEAR = "business_id=7&start_date=2025-04-01&end_date=2026-03-31";
const { get, del, answers, can } = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  get: vi.fn(),
  del: vi.fn(),
  can: { delete: false },
}));
const bill = (n: number, date: string, type: string, total: string) => ({
  id: n, invoice_number: String(n), invoice_date: date, customer: 5, customer_name: "ASHA DEVI", business: 7,
  business_name: "KIRAN GOLD HOUSE", type_of_invoice: type, total_amount: total, line_items: [],
});
Object.assign(answers, {
  // Its customers counted in its own record, as the server annotates it.
  "businesses/7/": { id: 7, name: "KIRAN GOLD HOUSE", gst_number: "08AAAAA0000A1Z5", state_name: "RAJASTHAN", address: "Udaipur",
    customer_count: 3 },
  [`invoices/?${YEAR}&page_size=50`]: { count: 312, next: null, results: [bill(1, "2026-03-30", "outward", "1030.00"), bill(2, "2026-03-29", "inward", "500.00")] },
  [`invoices/totals/?${YEAR}`]: { outward_total: "4330385.25", inward_total: "1200000.00", net_total: "3130385.25" },
  // The year's buyers from this firm, by sales, linked to it or not.
  "customers/top/?business=7&start_date=2025-04-01&end_date=2026-03-31&limit=6": [
    { id: 5, name: "ASHA DEVI", total_amount: 250000, invoice_count: 12, type_of_invoice: "outward" },
    { id: 9, name: "WALK-IN BUYER", total_amount: 1030, invoice_count: 1, type_of_invoice: "outward" },
  ],
  [`invoices/monthly_totals/?${YEAR}`]: [
    { year: 2025, month: 4, outward_total: "100000.00", inward_total: "0.00", outward_count: 3, inward_count: 0 },
    { year: 2026, month: 1, outward_total: "50000.00", inward_total: "20000.00", outward_count: 2, inward_count: 1 },
  ],
});

vi.mock("@/utils/api", () => ({ default: { get, delete: del } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: can.delete }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
// The chart's data, as the page hands it over (jsdom draws no chart).
vi.mock("recharts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("recharts")>()),
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  AreaChart: ({ data }: { data: unknown }) => <pre data-testid="revenue-trend">{JSON.stringify(data)}</pre>,
}));

beforeEach(() => {
  localStorage.setItem("gst_access_token", "t");
  can.delete = false;
  del.mockReset();
  get.mockReset();
  get.mockImplementation((url: string) => (url in answers ? Promise.resolve({ data: answers[url] }) : Promise.reject(new Error(`no answer for ${url}`))));
});

const Layout = () => <Outlet context={{ selectedFY: "2025-26", setSelectedFY: () => {} }} />;
const open = () => renderRoutes([{ element: <Layout />, children: [{ path: "/billing/business/:id", element: <BusinessDetail /> }] }],
  ["/billing/business/7"]);
const tile = (label: string) => screen.getByText(label, { selector: "p" }).parentElement!;

describe("the firm page's figures (D-11)", () => {
  it("total the year picked, through the server's totals and the year's bill count, and name it", async () => {
    open();
    await waitFor(() => expect(tile("Outward")).toHaveTextContent("₹43.30L"));
    expect(tile("Outward")).toHaveTextContent("FY 2025-26");
    expect(tile("Inward")).toHaveTextContent("₹12.00LFY 2025-26");
    expect(tile("Net")).toHaveTextContent("₹31.30LFY 2025-26");
    await waitFor(() => expect(tile("Invoices")).toHaveTextContent("312FY 2025-26"));
    expect(tile("Outward")).toHaveAttribute("title", "₹43,30,385 in FY 2025-26");
    // The customers on file for the firm are no year's.
    expect(tile("Customers")).not.toHaveTextContent("FY");
    expect(tile("Customers")).toHaveTextContent("Customers3");
    expect(tile("Customers")).toHaveAttribute("title", "3 unique customers");
  });

  it("chart the year picked, April to March, from the year's monthly totals", async () => {
    open();
    await waitFor(() => expect(screen.getByTestId("revenue-trend").textContent).toContain("100000"));
    const months = JSON.parse(screen.getByTestId("revenue-trend").textContent!);
    expect(months[0]).toEqual({ month: "Apr", outward: 100000, inward: 0 });
    // January is the year's second calendar year's.
    expect(months[9]).toEqual({ month: "Jan", outward: 50000, inward: 20000 });
    expect(months.filter((m: { outward: number }) => m.outward > 0)).toHaveLength(2);
  });

  it("count the year's bills in the list's heading too", async () => {
    open();
    expect(await screen.findByText("Recent Invoices (312)")).toBeInTheDocument();
  });
});

describe("the firm page's bill count while the list loads or fails (review S4)", () => {
  // It showed 0: "Invoices 0 FY 2025-26" and "Recent Invoices (0)", as if the firm had no bills that year.
  const list = `invoices/?${YEAR}&page_size=50`;

  it("shows — when the bill list fails, in the tile and the heading", async () => {
    const was = answers[list];
    delete answers[list];
    try {
      open();
      await waitFor(() => expect(tile("Outward")).toHaveTextContent("₹43.30L"));
      await waitFor(() => expect(get.mock.calls.some(([url]) => url === list)).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(tile("Invoices")).toHaveTextContent("Invoices—FY 2025-26");
      expect(screen.getByText(/^Recent Invoices/)).toHaveTextContent("Recent Invoices (—)");
    } finally {
      answers[list] = was;
    }
  });

  it("shows — while it loads, in the heading too", async () => {
    get.mockImplementation((url: string) => (url === list ? new Promise(() => {})
      : url in answers ? Promise.resolve({ data: answers[url] }) : Promise.reject(new Error(`no answer for ${url}`))));
    open();
    await waitFor(() => expect(tile("Outward")).toHaveTextContent("₹43.30L"));
    expect(tile("Invoices")).toHaveTextContent("Invoices—FY 2025-26");
    expect(screen.getByText(/^Recent Invoices/)).toHaveTextContent("Recent Invoices (—)");
  });
});

describe("the firm page's Top Customers (D-11)", () => {
  // They added up the loaded bills (the latest 50), and listed only customers linked to the firm.
  it("are the server's: the year's buyers from this firm by sales, with their sales bills", async () => {
    open();
    const heading = await screen.findByText(/^Top Customers/);
    // Not the count of customers linked to the firm: the buyers listed needn't be (review M5).
    expect(heading).toHaveTextContent(/^Top Customers$/);
    const card = heading.parentElement!;
    await waitFor(() => expect(card).toHaveTextContent("ASHA DEVI12 inv₹2,50,000"));
    expect(card).toHaveTextContent("WALK-IN BUYER1 inv₹1,030");
    expect([...card.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/billing/customer/5", "/billing/customer/9"]);
    expect(card).not.toHaveTextContent("No sales");
  });

  // The heading stood over nothing while they loaded, and in a year without sales (round-2 review S-5).
  const top = "customers/top/?business=7&start_date=2025-04-01&end_date=2026-03-31&limit=6";
  const answering = (buyers: (url: string) => Promise<unknown> | undefined) => get.mockImplementation((url: string) =>
    buyers(url) ?? (url in answers ? Promise.resolve({ data: answers[url] }) : Promise.reject(new Error(`no answer for ${url}`))));
  const card = async () => (await screen.findByText(/^Top Customers/)).parentElement!;

  it("say they're loading while they load", async () => {
    answering((url) => (url === top ? new Promise(() => {}) : undefined));
    open();
    expect(await card()).toHaveTextContent("Top CustomersLoading…");
  });

  it("say the year had no sales when it had none", async () => {
    answering((url) => (url === top ? Promise.resolve({ data: [] }) : undefined));
    open();
    const shown = await card();
    await waitFor(() => expect(shown).toHaveTextContent("Top CustomersNo sales in FY 2025-26"));
    expect(shown.querySelectorAll("a")).toHaveLength(0);
  });

  it("say they couldn't be loaded, not that there were no sales", async () => {
    answering((url) => (url === top ? Promise.reject(new Error("offline")) : undefined));
    open();
    const shown = await card();
    await waitFor(() => expect(shown).toHaveTextContent("Top CustomersCouldn't load the top customers."));
    expect(shown).not.toHaveTextContent("No sales");
  });
});

// Every firm, and up to 1,000 customers with their figures, were loaded for the Delete button and the Customers tile
// alone: 7 requests where 5 do (review of D-11, S4).
describe("the firm page's requests (review of D-11, S4)", () => {
  it("count its customers from its own record, and load no list of firms or customers", async () => {
    open();
    await waitFor(() => expect(tile("Customers")).toHaveTextContent("Customers3"));
    await waitFor(() => expect(tile("Invoices")).toHaveTextContent("312"));
    expect(get.mock.calls.map(([url]) => url as string).sort()).toEqual([
      "businesses/7/",
      "customers/top/?business=7&start_date=2025-04-01&end_date=2026-03-31&limit=6",
      `invoices/?${YEAR}&page_size=50`,
      `invoices/monthly_totals/?${YEAR}`,
      `invoices/totals/?${YEAR}`,
    ]);
  });

  it("delete the firm through the server, then open the firms list", async () => {
    can.delete = true;
    del.mockResolvedValue({});
    renderRoutes([{ element: <Layout />, children: [
      { path: "/billing/business/list", element: <p>The firms list</p> },
      { path: "/billing/business/:id", element: <BusinessDetail /> },
    ] }], ["/billing/business/7"]);
    fireEvent.click(await screen.findByRole("button", { name: /Delete/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(del).toHaveBeenCalledWith("businesses/7/"));
    expect(await screen.findByText("The firms list")).toBeInTheDocument();
  });
});
