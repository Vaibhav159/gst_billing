// @vitest-environment jsdom
/**
 * The summary cards ask the server for exactly what the invoice list shows. The cards used to send FY dates plus a
 * "month" the server never reads, and no GST-rate, segment or payment filter: with a month chip they showed the
 * whole FY, and on a 3% slab drill-down every slab, beside a list of one month or one slab.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { get } = vi.hoisted(() => ({ get: vi.fn().mockResolvedValue({ data: {} }) }));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn() } }));

import { useDashboardStats, type InvoiceFilters } from "./useDataStore";

async function statsQuery(filters: InvoiceFilters) {
  renderHook(() => useDashboardStats(filters));
  await waitFor(() => expect(get).toHaveBeenCalled());
  const url: string = get.mock.calls[0][0];
  expect(url.startsWith("invoices/stats/")).toBe(true);
  return new URL(`http://x/${url}`).searchParams;
}

describe("useDashboardStats asks for what the invoice list shows", () => {
  // The hook asks only when signed in. A stub rather than localStorage itself: Node 25's own empty localStorage global
  // (no --localstorage-file) shadows jsdom's, while CI runs Node 20.
  beforeEach(() => {
    get.mockClear();
    vi.stubGlobal("localStorage", { getItem: (k: string) => (k === "gst_access_token" ? "test" : null), setItem: () => {}, removeItem: () => {} });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("a month chip: that month's dates, not the whole FY", async () => {
    const q = await statsQuery({ fyFilter: "2026-27", monthFilter: "9" });
    expect(q.get("start_date")).toBe("2026-09-01");
    expect(q.get("end_date")).toBe("2026-09-30");
    expect(q.has("month")).toBe(false);
  });

  it("a GST-page drill-down: its dates, slab, segment and payment, as the list sends them", async () => {
    const q = await statsQuery({
      fyFilter: "all", monthFilter: "all", startDate: "2026-09-01", endDate: "2026-09-30",
      gstRate: "3", segment: "b2c", paymentFilter: "cash", typeFilter: "OUTWARD",
    });
    expect(q.get("start_date")).toBe("2026-09-01");
    expect(q.get("end_date")).toBe("2026-09-30");
    expect(q.get("gst_rate")).toBe("3");
    expect(q.get("segment")).toBe("b2c");
    expect(q.get("payment_mode")).toBe("cash");
    expect(q.get("type_of_invoice")).toBe("outward");
  });

  it("the dashboard's FY and firm, as before", async () => {
    const q = await statsQuery({ fyFilter: "2026-27", businessId: "3" });
    expect(q.get("start_date")).toBe("2026-04-01");
    expect(q.get("end_date")).toBe("2027-03-31");
    expect(q.get("business_id")).toBe("3");
  });

  it("the Reports page's own dates win over its FY, as before", async () => {
    const q = await statsQuery({ fyFilter: "2026-27", startDate: "2026-07-01", endDate: "2026-07-31", businessId: "all", typeFilter: "all" });
    expect(q.get("start_date")).toBe("2026-07-01");
    expect(q.get("end_date")).toBe("2026-07-31");
    expect(q.has("business_id")).toBe(false);
  });
});

describe("useDashboardStats shows only the latest question's figures (NEW 3)", () => {
  // Pick a firm and at once "Last Month" on Reports: each answer was shown as it came, so the year's, arriving last,
  // stayed under October's dates.
  const YEAR: InvoiceFilters = { fyFilter: "2026-27", startDate: "2026-04-01", endDate: "2027-03-31", businessId: "3" };
  const MONTH: InvoiceFilters = { fyFilter: "2026-27", startDate: "2026-10-01", endDate: "2026-10-31", businessId: "3" };
  const figures = (count: number) => ({ data: { totals: { count } } });
  // Every question waits for its answer: `answer(n, …)` sends the nth question's, `fail(n)` fails it.
  let replies: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[];
  const answer = (n: number, count: number) => act(async () => { replies[n].resolve(figures(count)); });
  const fail = (n: number) => act(async () => { replies[n].reject(new Error("Network Error")); });

  beforeEach(() => {
    replies = [];
    get.mockReset();
    get.mockImplementation(() => new Promise((resolve, reject) => { replies.push({ resolve, reject }); }));
    vi.stubGlobal("localStorage", { getItem: (k: string) => (k === "gst_access_token" ? "test" : null), setItem: () => {}, removeItem: () => {} });
  });
  afterEach(() => {
    get.mockReset();
    get.mockResolvedValue({ data: {} });
    vi.unstubAllGlobals();
  });

  const askTwice = async () => {
    const hook = renderHook(({ f }) => useDashboardStats(f), { initialProps: { f: YEAR } });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    hook.rerender({ f: MONTH });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(get.mock.calls[1][0]).toContain("start_date=2026-10-01");
    return hook.result;
  };

  it("drops the year's answer when it arrives after the month's", async () => {
    const result = await askTwice();
    await answer(1, 12);
    await answer(0, 140);
    expect(result.current.data).toEqual(figures(12).data);
    expect(result.current.isLoading).toBe(false);
  });

  it("drops the year's answer arriving first too, and keeps loading until the month's comes", async () => {
    const result = await askTwice();
    await answer(0, 140);
    expect(result.current.data).toBeNull();
    expect(result.current.isLoading).toBe(true);
    await answer(1, 12);
    expect(result.current.data).toEqual(figures(12).data);
    expect(result.current.isLoading).toBe(false);
  });

  it("shows no error from the year's question failing after the month's answer", async () => {
    const result = await askTwice();
    await answer(1, 12);
    await fail(0);
    expect(result.current.error).toBeNull();
    expect(result.current.data).toEqual(figures(12).data);
  });

  it("still shows a single question's answer", async () => {
    const { result } = renderHook(() => useDashboardStats(MONTH));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    expect(result.current.isLoading).toBe(true);
    await answer(0, 12);
    expect(result.current.data).toEqual(figures(12).data);
    expect(result.current.isLoading).toBe(false);
  });

  it("still shows a refetch's own answer, as the invoice list's cards ask again after a delete", async () => {
    const { result } = renderHook(() => useDashboardStats(MONTH));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    await answer(0, 12);
    act(() => { void result.current.refetch(); });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(get.mock.calls[1][0]).toBe(get.mock.calls[0][0]);
    await answer(1, 11);
    expect(result.current.data).toEqual(figures(11).data);
    expect(result.current.isLoading).toBe(false);
  });
});
