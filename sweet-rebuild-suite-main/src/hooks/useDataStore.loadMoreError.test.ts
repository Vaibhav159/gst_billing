/**
 * A Load More that works ends an earlier press's error, as the invoices' does since review of B-37, F1 (review W8).
 * The customers', products' and firms' lists kept it: over 1,000 customers, one press failed, the next worked, and a
 * search matching nothing loaded said "Couldn't load this data · Try again" instead of "No customers found".
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBusinesses, useCustomers, useProducts } from "./useDataStore";

// Every list request waits in `asked` until the test answers it or fails it.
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

const page = (ids: number[], next: string | null) => ({
  count: 3, next, results: ids.map((id) => ({ id, name: `NAME ${id}`, hsn_code: "7113", gst_tax_rate: "0.03" })),
});

beforeEach(() => { localStorage.setItem("gst_access_token", "test"); asked.length = 0; });
afterEach(() => { localStorage.removeItem("gst_access_token"); });

// What the three share, and all this reads.
type List = { items: unknown[]; loadMore: () => Promise<void>; error: string | null };

describe.each([
  ["customers", () => useCustomers()],
  ["products", () => useProducts()],
  ["businesses", () => useBusinesses()],
] as [string, () => List][])("the %s list's Load More (review W8)", (list, useList) => {
  it("clears a failed press's error once a later press works", async () => {
    const { result } = renderHook(useList);
    await waitFor(() => expect(asked).toHaveLength(1));
    await act(async () => asked[0].ok(page([1], `http://x/api/${list}/?page=2`)));
    act(() => { void result.current.loadMore(); });
    await waitFor(() => expect(asked).toHaveLength(2));
    await act(async () => asked[1].fail());
    expect(result.current.error).not.toBeNull();
    act(() => { void result.current.loadMore(); });
    await waitFor(() => expect(asked).toHaveLength(3));
    await act(async () => asked[2].ok(page([2, 3], null)));
    expect(result.current.items).toHaveLength(3);
    expect(result.current.error).toBeNull();
  });
});
