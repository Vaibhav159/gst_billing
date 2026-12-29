/**
 * The Easy home's GST tile names the month being filed (B-33, C-40, D-36). On 19 Oct it read "October · Tax ₹30,157 ·
 * 14 invoices", while the GSTR-3B due on the 20th is September's; the tax was sales' but the count added purchases;
 * and it opened the whole year. The Invoices card counted purchases too, and purchases showed red, like an error.
 */
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EasyDashboard from "./EasyDashboard";
import { renderAt } from "@/test/renderRoutes";

const { asked, YEAR, MARCH } = vi.hoisted(() => {
  const month = (month: number, year: number, outwardTax: number, outwardCount: number, inwardCount: number) => ({
    month, year, outward_total: 0, inward_total: 0, outward_tax: outwardTax, inward_tax: 0, outward_count: outwardCount,
    inward_count: inwardCount });
  const YEAR = {
    totals: { outward: 24800000, inward: 9000000, net: 15800000, count: 170, outward_count: 127, inward_count: 43, tax: 482000, inward_tax: 0 },
    monthly: [month(10, 2026, 30157, 12, 2), month(11, 2026, 4812, 4, 2)],
    recent_invoices: [
      { id: 1, invoice_number: "DSM/0418", invoice_date: "2026-11-05", type_of_invoice: "inward", customer_name: "SHAH BULLION",
        total_amount: "741600", line_items: [] },
      { id: 2, invoice_number: "KGH/2026-27/108", invoice_date: "2026-11-04", type_of_invoice: "outward", customer_name: "ASHA DEVI",
        total_amount: "120000", line_items: [] },
    ],
    top_customers: [], top_products: [],
  };
  return {
    asked: [] as { filters: Record<string, unknown>; enabled: boolean }[],
    YEAR,
    // March 2027, asked for by its dates: last year's month in April.
    MARCH: { ...YEAR, totals: { ...YEAR.totals, tax: 41000, outward_count: 9 }, monthly: [], recent_invoices: [] },
  };
});

vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useDashboardStats: (filters: Record<string, unknown> = {}, enabled = true) => {
    asked.push({ filters, enabled });
    if (filters.startDate) return { data: enabled ? MARCH : null, isLoading: false, error: null };
    return { data: { ...YEAR, monthly: filters.fyFilter === "2027-28" ? [] : YEAR.monthly }, isLoading: false, error: null };
  },
}));

// One who makes and imports bills: D-14 shows those tiles to an editor and an admin alone.
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true, canImport: true }) }));

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => {
  vi.useRealTimers();
  asked.length = 0;
});

const open = (fy = "2026-27") => renderAt("/", <EasyDashboard selectedFY={fy} />);
const tile = () => screen.getByText("GST Summary").closest("a")!;

describe("the Easy home's GST tile (B-33)", () => {
  it("names last month until the 20th, when its return is due, with its sales tax and sales, and opens that month", () => {
    vi.setSystemTime(new Date(2026, 10, 7, 10, 0));
    open();
    expect(tile()).toHaveTextContent("Oct · due 20 Nov");
    expect(tile()).toHaveTextContent("GST on sales ₹30,157 · 12 sales");
    expect(tile()).toHaveAttribute("href", "/billing/gst-summary?month=October");
  });

  it("still names last month on the 20th, the day its return is due (round-2 review S-2, C1)", () => {
    vi.setSystemTime(new Date(2026, 10, 20, 18, 0));
    open();
    expect(tile()).toHaveTextContent("Oct · due 20 Nov");
    expect(tile()).toHaveAttribute("href", "/billing/gst-summary?month=October");
  });

  it("names this month after the 20th", () => {
    vi.setSystemTime(new Date(2026, 10, 21, 10, 0));
    open();
    expect(tile()).toHaveTextContent("Nov · due 20 Dec");
    expect(tile()).toHaveTextContent("GST on sales ₹4,812 · 4 sales");
    expect(tile()).toHaveAttribute("href", "/billing/gst-summary?month=November");
  });

  it("from 1 to 20 April, names March, last year's, asked for by its dates", () => {
    vi.setSystemTime(new Date(2027, 3, 10, 10, 0));
    open("2027-28");
    expect(asked).toContainEqual({ filters: { startDate: "2027-03-01", endDate: "2027-03-31" }, enabled: true });
    expect(tile()).toHaveTextContent("Mar · due 20 Apr");
    expect(tile()).toHaveTextContent("GST on sales ₹41,000 · 9 sales");
    // The GST page shows the year picked at the top, which March isn't in.
    expect(tile()).toHaveAttribute("href", "/billing/gst-summary");
  });

  it("asks for no month by its dates when the year picked holds it", () => {
    vi.setSystemTime(new Date(2026, 10, 7, 10, 0));
    open();
    expect(asked.filter((a) => a.enabled && a.filters.startDate)).toEqual([]);
  });

  it("names the month short, so its badge keeps to one line beside the title (review 2, M-1)", () => {
    // "September · due 20 Oct" broke the title and the badge onto two lines each at 360 px; board 8 draws one line.
    vi.setSystemTime(new Date(2026, 9, 7, 10, 0));
    open();
    const badge = screen.getByText("Sep · due 20 Oct");
    expect(tile()).not.toHaveTextContent("September");
    // Where even that doesn't fit (360 px and less, by 2-8 px), the badge drops whole under the title.
    expect(badge).toHaveClass("whitespace-nowrap");
    expect(badge.parentElement).toHaveClass("flex-wrap", "gap-x-2", "gap-y-1");
  });
});

describe("the Easy home's figures (D-36)", () => {
  it("count sales only on the bills card, labelled so", () => {
    vi.setSystemTime(new Date(2026, 10, 7, 10, 0));
    open();
    const card = screen.getByText("Sales bills").closest(".stat-card")!;
    expect(card).toHaveTextContent("127");
    expect(screen.queryByText("Invoices", { selector: "p" })).toBeNull();
  });

  it("show a purchase in amber, not red", () => {
    vi.setSystemTime(new Date(2026, 10, 7, 10, 0));
    open();
    const purchase = screen.getByText("INWARD");
    expect(purchase).toHaveClass("bg-warning/12", "text-warning");
    expect(purchase).not.toHaveClass("text-destructive");
    expect(screen.getByText("OUTWARD")).toHaveClass("text-primary");
  });
});
