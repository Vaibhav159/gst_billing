/**
 * A new bill's create carries the bill's key (walkthrough W-1; CONTRACT.md §1.2), a purchase recorded anyway says so
 * (W-2, §2), and the create has a time limit of its own (W-7): with none, a save never answered showed "Saving…" for
 * good.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useInvoices } from "./useDataStore";

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(), post, patch: vi.fn(), delete: vi.fn() } }));

const line = { productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: 10, rate: 6000, unit: "gms", cgst: 900, sgst: 900, igst: 0, amount: 61800 };
const saved = { data: { id: 81, invoice_number: "81", invoice_date: "2026-09-14", total_amount: "61800", line_items: [] } };
const bill = { businessId: "1", customerId: "5", invoiceNumber: "81", invoice_date: "2026-09-14", type: "OUTWARD" as const, items: [line] as never };

afterEach(() => post.mockReset());

describe("useInvoices().create", () => {
  it("sends the bill's key as intent_key, with a time limit of its own", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices(undefined, false));
    await act(() => result.current.create({ ...bill, intentKey: "0b6f3c1e-1111-4222-8333-444455556666" }));
    const [url, body, config] = post.mock.calls[0];
    expect(url).toBe("invoices/");
    expect(body).toEqual(expect.objectContaining({ intent_key: "0b6f3c1e-1111-4222-8333-444455556666", invoice_number: "81" }));
    expect(body).not.toHaveProperty("override_warnings");
    expect(config).toEqual(expect.objectContaining({ timeout: 45_000 }));
  });

  it("sends override_warnings for a purchase recorded anyway", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices(undefined, false));
    await act(() => result.current.create({ ...bill, type: "INWARD", intentKey: "0b6f3c1e-1111-4222-8333-444455556666", overrideWarnings: true }));
    expect(post.mock.calls[0][1]).toEqual(expect.objectContaining({ override_warnings: true, type_of_invoice: "inward" }));
  });

  it("sends no key when it is given none, as an old tab sends", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices(undefined, false));
    await act(() => result.current.create(bill));
    expect(post.mock.calls[0][1]).not.toHaveProperty("intent_key");
  });
});
