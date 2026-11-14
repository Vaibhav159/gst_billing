/**
 * useInvoices keeps only what belongs to the list asked for last (review of B-14, M2). An earlier list's error, its
 * late answer ending the new list's loading, and a Load More error from before a sort all landed on the new list:
 * "Could not load invoices." over a list that had loaded, and Load More pressable while the new rows were on their way.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useInvoices } from "./useDataStore";

// Every request waits in `asked` until the test answers it or fails it.
const { asked } = vi.hoisted(() => ({
  asked: [] as Array<{ url: string; ok: (data: unknown) => void; fail: () => void }>,
}));
vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => new Promise((resolve, reject) => {
      asked.push({ url, ok: (data) => resolve({ data }), fail: () => reject(new Error("Network Error")) });
    }),
  },
}));

const page = (numbers: number[], next: string | null = null) => ({
  count: numbers.length, next,
  results: numbers.map((n) => ({ id: n, invoice_number: String(n), invoice_date: "2026-10-05", total_amount: String(n * 100) })),
});

beforeEach(() => { localStorage.setItem("gst_access_token", "test"); asked.length = 0; });
afterEach(() => { localStorage.removeItem("gst_access_token"); });

const renderList = () => renderHook(({ ordering }) => useInvoices({ ordering }), {
  initialProps: { ordering: undefined as string | undefined },
});

// Newest first, then by amount before the first answer has come: two lists on their way.
async function twoLists() {
  const hook = renderList();
  await waitFor(() => expect(asked).toHaveLength(1));
  hook.rerender({ ordering: "total_amount" });
  await waitFor(() => expect(asked).toHaveLength(2));
  return hook;
}

describe("useInvoices and the list before (review of B-14, M2)", () => {
  it("drops its error", async () => {
    const { result } = await twoLists();
    await act(async () => asked[1].ok(page([1, 2])));
    await act(async () => asked[0].fail());
    expect(result.current.error).toBeNull();
    expect(result.current.items.map((inv) => inv.invoiceNumber)).toEqual(["1", "2"]);
  });

  it("keeps loading until the list asked for last comes", async () => {
    const { result } = await twoLists();
    await act(async () => asked[0].ok(page([2, 1])));
    expect(result.current.isLoading).toBe(true);
    await act(async () => asked[1].ok(page([1, 2])));
    expect(result.current.isLoading).toBe(false);
    expect(result.current.items.map((inv) => inv.invoiceNumber)).toEqual(["1", "2"]);
  });

  it("drops the error of a Load More pressed before the list changed", async () => {
    const { result, rerender } = renderList();
    await waitFor(() => expect(asked).toHaveLength(1));
    await act(async () => asked[0].ok(page([3, 2], "http://x/api/invoices/?page=2&page_size=50")));
    act(() => { void result.current.loadMore(); });
    await waitFor(() => expect(asked).toHaveLength(2));
    rerender({ ordering: "total_amount" });
    await waitFor(() => expect(asked).toHaveLength(3));
    await act(async () => asked[2].ok(page([1, 2, 3])));
    await act(async () => asked[1].fail());
    expect(result.current.error).toBeNull();
    expect(result.current.items.map((inv) => inv.invoiceNumber)).toEqual(["1", "2", "3"]);
  });
});
