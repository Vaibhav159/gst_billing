/**
 * Load More after a delete asks for page 1 again (review of B-37, I1), and clears its "pages moved" mark as it asks.
 * When that request failed the mark stayed cleared, and the next press used the next link from before the delete,
 * which skips bills or is past the end (a 404).
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useInvoices } from "./useDataStore";

// Every list request waits in `asked` until the test answers it or fails it; a delete goes through at once.
const { asked } = vi.hoisted(() => ({
  asked: [] as Array<{ url: string; ok: (data: unknown) => void; fail: () => void }>,
}));
vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => new Promise((resolve, reject) => {
      asked.push({ url, ok: (data) => resolve({ data }), fail: () => reject(new Error("Network Error")) });
    }),
    delete: () => Promise.resolve({ status: 204 }),
  },
}));

const NEXT = "http://x/api/invoices/?page=2&page_size=50";
const page = (numbers: number[], next: string | null = null) => ({
  count: numbers.length + 50, next,
  results: numbers.map((n) => ({ id: n, invoice_number: String(n), invoice_date: "2026-10-05", total_amount: String(n * 100) })),
});

beforeEach(() => { localStorage.setItem("gst_access_token", "test"); asked.length = 0; });
afterEach(() => { localStorage.removeItem("gst_access_token"); });

async function listThenDelete(numbers: number[], id: number) {
  const hook = renderHook(() => useInvoices());
  await waitFor(() => expect(asked).toHaveLength(1));
  await act(async () => asked[0].ok(page(numbers, NEXT)));
  await act(async () => { await hook.result.current.remove(id); });
  return hook;
}

describe("a page-1 reload after a delete that fails (B-37, stack)", () => {
  it("is asked for again at the next press, not the next link from before the delete", async () => {
    const { result } = await listThenDelete([3, 2], 3);
    act(() => { void result.current.loadMore(); });
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1].url).not.toContain("page=2");
    await act(async () => asked[1].fail());
    expect(result.current.error).not.toBeNull();
    act(() => { void result.current.loadMore(); });
    await waitFor(() => expect(asked).toHaveLength(3));
    expect(asked[2].url).toBe(asked[1].url);
  });

  it("isn't asked for again by itself when it emptied the rows on screen, only at a press", async () => {
    const { result } = await listThenDelete([3], 3);
    // Every row on screen deleted: the next ones are asked for at once (review of B-37, S2).
    await waitFor(() => expect(asked).toHaveLength(2));
    await act(async () => asked[1].fail());
    expect(asked).toHaveLength(2);
    expect(result.current.error).not.toBeNull();
    act(() => { void result.current.loadMore(); });
    await waitFor(() => expect(asked).toHaveLength(3));
    expect(asked[2].url).toBe(asked[1].url);
  });
});
