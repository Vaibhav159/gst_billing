/**
 * The firms' customers counted once (D-27) are asked for by the firms page alone (round-2 review S-7): the server
 * counted them, one query more, for each of the ~25 screens that list the firms, the bill form twice.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useBusinesses } from "./useDataStore";

const { get } = vi.hoisted(() => ({
  get: vi.fn((url: string) => {
    const [path, query = ""] = url.split("?");
    const params = new URLSearchParams(query);
    const page = Number(params.get("page") || 1);
    params.set("page", String(page + 1));
    return Promise.resolve({ data: {
      count: 20, results: [{ id: page, name: `FIRM ${page}` }], previous: null,
      // As DRF writes it: the request's own address, a page on.
      next: page === 1 ? `http://testserver/api/${path}?${params.toString()}` : null,
      ...(url.includes("unique_customers=1") ? { unique_customers: 7 } : {}),
    } });
  }),
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));

beforeEach(() => {
  localStorage.setItem("gst_access_token", "t");
  get.mockClear();
});
const asked = () => get.mock.calls.map(([url]) => url as string);

describe("useBusinesses and the customers counted once (round-2 review S-7)", () => {
  it("doesn't ask for them unless told to", async () => {
    const { result } = renderHook(() => useBusinesses("2026-27"));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(asked()).toEqual(["businesses/?start_date=2026-04-01&end_date=2027-03-31"]);
    expect(result.current.uniqueCustomers).toBeNull();
  });

  it("asks for them when told to, and reads the server's count", async () => {
    const { result } = renderHook(() => useBusinesses("2026-27", true, { uniqueCustomers: true }));
    await waitFor(() => expect(result.current.uniqueCustomers).toBe(7));
    expect(asked()).toEqual(["businesses/?start_date=2026-04-01&end_date=2027-03-31&unique_customers=1"]);
  });

  it("doesn't ask again for the next page, nor for an export's every page", async () => {
    const { result } = renderHook(() => useBusinesses("2026-27", true, { uniqueCustomers: true }));
    await waitFor(() => expect(result.current.hasMore).toBe(true));
    await act(() => result.current.loadMore());
    expect(result.current.items).toHaveLength(2);
    // The next page's own address, the count left out: the calls were cleared before anything looked (review S3).
    const next = asked()[asked().length - 1];
    expect(next).toContain("page=2");
    expect(next).not.toContain("unique_customers");
    get.mockClear();
    await act(async () => { await result.current.fetchAll(); });
    expect(asked().some((url) => url.includes("unique_customers"))).toBe(false);
    expect(asked()[0]).toBe("businesses/?start_date=2026-04-01&end_date=2027-03-31");
    expect(result.current.uniqueCustomers).toBe(7);
  });
});
