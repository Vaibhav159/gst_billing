/**
 * A product's rate goes to the server through the slab list (A-28): a backup's "0.0300", mapped onto the import's
 * "GST Rate (%)" column, was divided by 100 and saved as 0.03%.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProducts } from "./useDataStore";

const { get, post, patch } = vi.hoisted(() => ({
  get: vi.fn(() => Promise.resolve({ data: { results: [], next: null } })),
  post: vi.fn((_url: string, body: Record<string, unknown>) => Promise.resolve({ data: { id: 1, ...body } })),
  patch: vi.fn((_url: string, body: Record<string, unknown>) => Promise.resolve({ data: { id: 1, ...body } })),
}));
vi.mock("@/utils/api", () => ({ default: { get, post, patch, delete: vi.fn() } }));

// The store asks the API only when someone is logged in.
beforeEach(() => localStorage.setItem("gst_access_token", "token"));
afterEach(() => { post.mockClear(); patch.mockClear(); localStorage.clear(); });

async function store() {
  const hook = renderHook(() => useProducts());
  await waitFor(() => expect(get).toHaveBeenCalled());
  return hook.result;
}

describe("useProducts and a product's GST rate (A-28)", () => {
  it("sends a percent or a fraction as the slab's fraction", async () => {
    const result = await store();
    for (const [given, sent] of [[3, 0.03], [0.03, 0.03], [0.25, 0.0025], [18, 0.18], [0, 0]] as const) {
      await act(() => result.current.create({ name: "Ring", hsn: "711311", gstRate: given }));
      expect(post.mock.calls.at(-1)![1]).toEqual(expect.objectContaining({ gst_tax_rate: sent }));
    }
  });

  it("sends a rate off the slabs unrounded, for the server to refuse (review of P2-G1, M6)", async () => {
    // A damaged backup's 3% product reads 0.0003: rounded to 4 places it went in at 0% GST.
    const result = await store();
    await act(() => result.current.create({ name: "Ring", hsn: "711311", gstRate: 0.0003 }));
    expect(Number(post.mock.calls.at(-1)![1].gst_tax_rate)).toBeCloseTo(0.000003, 12);
    await act(() => result.current.update(1, { gstRate: 0.0003 }));
    expect(Number(patch.mock.calls.at(-1)![1].gst_tax_rate)).toBeCloseTo(0.000003, 12);
  });

  it("does so on an edit too", async () => {
    const result = await store();
    await act(() => result.current.update(1, { gstRate: 0.03 }));
    expect(patch.mock.calls[0][1]).toEqual(expect.objectContaining({ gst_tax_rate: 0.03 }));
  });
});
