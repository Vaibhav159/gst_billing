/**
 * Load More after a delete asks for page 1 again, for every row shown and 50 more, but never more than the server's
 * 1,000-row page; the next link then pages on from bill 1,001 (review of B-37, S6). The two sides were never tested
 * together: a reload asking for more than the server sends, or a server sending fewer, skipped every bill between
 * (review of B-37, F3).
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useInvoices } from "./useDataStore";

const { server } = vi.hoisted(() => ({ server: { rows: [] as number[], asked: [] as string[] } }));

// Pages as DRF does with the server's max_page_size = 1000 (billing/api/views.py, StandardResultsSetPagination): a
// bigger page_size gets 1,000 rows, `next` while more remain, and a 404 for a page past the end.
vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => {
      server.asked.push(url);
      const q = new URL(url, "http://x/api/").searchParams;
      const size = Math.min(Number(q.get("page_size") || 15), 1000);
      const at = Number(q.get("page") || 1);
      const pages = Math.max(1, Math.ceil(server.rows.length / size));
      if (at > pages) return Promise.reject({ response: { status: 404, data: { detail: "Invalid page." } }, message: "404" });
      const next = at < pages ? `http://x/api/invoices/?${new URLSearchParams({ ...Object.fromEntries(q), page: String(at + 1) })}` : null;
      const results = server.rows.slice((at - 1) * size, at * size)
        .map((id) => ({ id, invoice_number: String(id), invoice_date: "2026-10-05", total_amount: String(id * 100) }));
      return Promise.resolve({ data: { count: server.rows.length, next, results } });
    },
    delete: (url: string) => {
      server.rows = server.rows.filter((id) => `invoices/${id}/` !== url);
      return Promise.resolve({ status: 204 });
    },
  },
}));

beforeEach(() => { localStorage.setItem("gst_access_token", "test"); server.asked = []; });
afterEach(() => { localStorage.removeItem("gst_access_token"); });

const lastAsk = () => {
  const q = new URL(server.asked.at(-1)!, "http://x/api/").searchParams;
  return [q.get("page"), q.get("page_size")];
};

describe("Load More after a delete, with more bills on screen than the server's page (review of B-37, F3)", () => {
  it("asks for 1,000, then pages on from bill 1,001, and shows every bill once", async () => {
    server.rows = Array.from({ length: 1200 }, (_, i) => 1200 - i); // newest first
    const { result } = renderHook(() => useInvoices());
    await waitFor(() => expect(result.current.items).toHaveLength(50));
    while (result.current.items.length < 1100) await act(async () => { await result.current.loadMore(); });
    expect(result.current.items).toHaveLength(1100);
    await act(async () => { await result.current.remove(1200); });
    // 1,099 on screen and 50 more is 1,150, past the server's 1,000.
    await act(async () => { await result.current.loadMore(); });
    expect(lastAsk()).toEqual([null, "1000"]);
    expect(result.current.items).toHaveLength(1000);
    await act(async () => { await result.current.loadMore(); });
    expect(lastAsk()).toEqual(["21", "50"]);
    expect(result.current.items).toHaveLength(1050);
    while (result.current.hasMore) await act(async () => { await result.current.loadMore(); });
    const ids = result.current.items.map((inv) => inv.id);
    expect(ids).toHaveLength(1199);
    expect(new Set(ids).size).toBe(1199);
    expect(ids).not.toContain("1200");
    expect(result.current.totalCount).toBe(1199);
  });
});
