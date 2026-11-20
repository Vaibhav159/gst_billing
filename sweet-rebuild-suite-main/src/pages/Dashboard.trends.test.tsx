/**
 * The dashboard's trend badges, chart clicks and Top Products (B-32). The badges compared the last two months with
 * any bills, so a part month met a whole one ("↓60%"), and Net divided by a negative net ("↓2946%"). A bar or a pie
 * slice opened the whole list; a Top Products row opened "/billing/product/p-0", which is "Product not found".
 */
import { fireEvent, screen, within } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";

const { stats } = vi.hoisted(() => {
  const month = (month: number, year: number, outward: number, inward: number) => (
    { month, year, outward_total: outward, inward_total: inward, outward_count: 1, inward_count: 1 });
  return {
    stats: {
      data: {
        totals: { outward: 1246000, inward: 150000, count: 6, net: 1096000, tax: 0, inward_tax: 0 },
        // November is a part month on 7 Nov.
        monthly: [month(9, 2026, 570000, 100000), month(10, 2026, 616000, 50000), month(11, 2026, 60000, 0)],
        recent_invoices: [], top_customers: [],
        top_products: [
          { id: 9, name: "Gold Ornaments 22K", total: 900000, qty: 120.5, hsn: "71131910", unit: "gms", hsn_variants: 1 },
          { id: null, name: "Loose Stones", total: 40000, qty: 3, hsn: "7103", unit: "ct", hsn_variants: 1 },
          // Sold as 12.5 gms and as 1 pcs (review of C-36, M-2).
          { id: null, name: "Gold Ring", total: 30000, qty: 13.5, hsn: "711319", unit: "pcs", hsn_variants: 1, unit_variants: 2 },
        ],
      } as Record<string, unknown>,
    },
  };
});

vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useDashboardStats: (filters: Record<string, unknown> = {}) =>
    ({ data: filters.startDate ? null : stats.data, isLoading: false, error: null }),
  useBusinesses: () => ({ items: [{ id: "7", name: "KIRAN GOLD HOUSE" }] }),
}));
vi.mock("@/hooks/useAuditLog", () => ({ useAuditLog: () => ({ items: [] }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/contexts/MobileModeContext", () => ({ useMobileMode: () => ({ mobileMode: "expert" }) }));
vi.mock("@/components/OnboardingWizard", () => ({ default: () => null, shouldShowOnboarding: () => false }));
vi.mock("@/components/DataQualityBanner", () => ({ default: () => null }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ isAdmin: true, canCreate: true }) }));
// The bar chart and the pie as buttons, as a click on them reaches the page.
vi.mock("recharts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("recharts")>()),
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  BarChart: ({ onClick }: { onClick?: (e: { activeLabel: string }) => void }) =>
    onClick ? <>{["Sep", "Jan"].map((m) => <button key={m} onClick={() => onClick({ activeLabel: m })}>{m} bar</button>)}</> : null,
  PieChart: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  Pie: ({ data, onClick }: { data: { name: string }[]; onClick?: (entry: unknown, index: number) => void }) =>
    <>{data.map((d, i) => <button key={d.name} onClick={() => onClick?.(d, i)}>{d.name} slice</button>)}</>,
}));

import Dashboard from "./Dashboard";

const Layout = ({ fy }: { fy: string }) => <Outlet context={{ selectedFY: fy, setSelectedFY: () => {} }} />;
const open = (fy = "2026-27") => renderRoutes([{ element: <Layout fy={fy} />, children: [{ path: "/", element: <Dashboard /> }] }], ["/"]);
const card = (label: string) => screen.getByText(label, { selector: "p" }).closest(".stat-card") as HTMLElement;

let monthly: unknown;
beforeEach(() => {
  monthly = stats.data.monthly;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 7, 10, 0));
});
afterEach(() => {
  vi.useRealTimers();
  stats.data.monthly = monthly;
});

describe("the dashboard's trend badges (B-32)", () => {
  it("compare the last two whole months, never the part month, and say which", () => {
    open();
    // October against September: 6,16,000 against 5,70,000. November's part month isn't one of them.
    expect(card("Total Outward")).toHaveTextContent("↑8%Oct vs Sep");
    expect(card("Total Inward")).toHaveTextContent("↓50%Oct vs Sep");
    expect(card("Net Amount")).toHaveTextContent("↑20%Oct vs Sep");
  });

  it("give Net none when either month's net is zero or below", () => {
    stats.data.monthly = [
      { month: 9, year: 2026, outward_total: 570000, inward_total: 100000, outward_count: 1, inward_count: 1 },
      { month: 10, year: 2026, outward_total: 616000, inward_total: 700000, outward_count: 1, inward_count: 1 },
    ];
    open();
    expect(card("Total Outward")).toHaveTextContent("↑8%Oct vs Sep");
    expect(card("Net Amount")).not.toHaveTextContent("vs");
  });

  it("give Net none after a month at a loss, though sales and purchases have theirs (round-2 review S-2, C5)", () => {
    stats.data.monthly = [
      { month: 9, year: 2026, outward_total: 570000, inward_total: 700000, outward_count: 1, inward_count: 1 },
      { month: 10, year: 2026, outward_total: 616000, inward_total: 50000, outward_count: 1, inward_count: 1 },
    ];
    open();
    expect(card("Total Outward")).toHaveTextContent("↑8%Oct vs Sep");
    expect(card("Total Inward")).toHaveTextContent("↓93%Oct vs Sep");
    // 5,66,000 against a loss of 1,30,000 is no percentage.
    expect(card("Net Amount")).not.toHaveTextContent("vs");
    expect(card("Net Amount")).not.toHaveTextContent("%");
  });

  it("compare a past year's March with its February (round-2 review S-2, C7)", () => {
    // On 7 Nov 2026 the year 2025-26 has twelve whole months; counting nineteen ran past its March.
    stats.data.monthly = [
      { month: 2, year: 2026, outward_total: 100000, inward_total: 20000, outward_count: 1, inward_count: 1 },
      { month: 3, year: 2026, outward_total: 300000, inward_total: 40000, outward_count: 1, inward_count: 1 },
    ];
    open("2025-26");
    expect(card("Total Outward")).toHaveTextContent("↑200%Mar vs Feb");
    expect(card("Total Inward")).toHaveTextContent("↑100%Mar vs Feb");
    expect(card("Net Amount")).toHaveTextContent("↑225%Mar vs Feb");
  });

  it("show none before two whole months of the year have passed", () => {
    vi.setSystemTime(new Date(2026, 4, 10, 10, 0));
    stats.data.monthly = [
      { month: 4, year: 2026, outward_total: 570000, inward_total: 100000, outward_count: 1, inward_count: 1 },
      { month: 5, year: 2026, outward_total: 60000, inward_total: 0, outward_count: 1, inward_count: 0 },
    ];
    open();
    expect(card("Total Outward")).not.toHaveTextContent("vs");
  });
});

describe("the dashboard's chart clicks (B-32)", () => {
  it("open a month's bills from its bar, for the firm picked", () => {
    open();
    fireEvent.change(screen.getByDisplayValue("All Businesses"), { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: "Sep bar" }));
    expect(screen.getByText(/^Landed on/)).toHaveTextContent(
      "Landed on /billing/invoice/list?start_date=2026-09-01&end_date=2026-09-30&business_id=7");
  });

  it("open a January bar in the year's second calendar year (round-2 review S-2, C8)", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: "Jan bar" }));
    expect(screen.getByText(/^Landed on/)).toHaveTextContent(
      "Landed on /billing/invoice/list?start_date=2027-01-01&end_date=2027-01-31");
  });

  it("open the year's sales or purchases from the pie", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: "Inward slice" }));
    expect(screen.getByText(/^Landed on/)).toHaveTextContent(
      "Landed on /billing/invoice/list?start_date=2026-04-01&end_date=2027-03-31&type=inward");
  });

  it("open the year's sales from the Outward slice (round-2 review S-2, C9)", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: "Outward slice" }));
    expect(screen.getByText(/^Landed on/)).toHaveTextContent(
      "Landed on /billing/invoice/list?start_date=2026-04-01&end_date=2027-03-31&type=outward");
  });
});

describe("the dashboard's Top Products (B-32)", () => {
  it("open a product on file, and don't link one that isn't", () => {
    open();
    const card = screen.getByText("Top Products").closest(".elevated-card") as HTMLElement;
    expect(within(card).getByText("Gold Ornaments 22K").closest("a")).toHaveAttribute("href", "/billing/product/9");
    expect(within(card).getByText("Loose Stones").closest("a")).toBeNull();
  });

  it("say units for a product sold in more than one unit, as Reports does, and each other's own (review of C-36, M-2)", () => {
    open();
    const card = screen.getByText("Top Products").closest(".elevated-card") as HTMLElement;
    expect(within(card).getByText("120.5 gms")).toBeInTheDocument();
    expect(within(card).getByText("3 ct")).toBeInTheDocument();
    expect(within(card).getByText("13.5 units")).toBeInTheDocument();
  });
});
