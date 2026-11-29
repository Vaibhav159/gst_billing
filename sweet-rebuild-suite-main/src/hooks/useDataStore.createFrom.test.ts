/**
 * A bill made from a saved draft or a challan's kept pieces says so in its one create call: the server removes the
 * draft and marks the pieces billed in the bill's own transaction (billing/api/documents.py consume_for_bill).
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useInvoices } from "./useDataStore";

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(), post, patch: vi.fn(), delete: vi.fn() } }));

const line = { productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: 10, rate: 6000, unit: "gms", cgst: 900, sgst: 900, igst: 0, amount: 61800 };
const bill = { businessId: "1", customerId: "5", invoiceNumber: "214", invoice_date: "2026-11-20", type: "OUTWARD" as const, items: [line] as never };
const saved = { data: { id: 10, invoice_number: "214", invoice_date: "2026-11-20", total_amount: "61800", line_items: [] } };

afterEach(() => post.mockReset());

describe("useInvoices().create, from a draft or a challan", () => {
  it("sends the draft it was made from", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices(undefined, false));
    await act(() => result.current.create({ ...bill, draftId: 3 }));
    // The body; PR 3's create also hands its time limit (W-7).
    expect(post.mock.calls[0][0]).toBe("invoices/");
    expect(post.mock.calls[0][1]).toEqual(expect.objectContaining({ draft_id: 3, invoice_number: "214" }));
  });

  // The root fix's S3: the version the form holds, so a draft saved since is a 409 draft_changed, nothing booked.
  it("sends the draft's version with it, and no version without a draft", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices(undefined, false));
    await act(() => result.current.create({ ...bill, draftId: 3, draftVersion: 2 }));
    expect(post.mock.calls[0][1]).toEqual(expect.objectContaining({ draft_id: 3, draft_version: 2 }));
    await act(() => result.current.create({ ...bill, draftVersion: 2 }));
    expect(post.mock.calls[1][1]).not.toHaveProperty("draft_version");
  });

  // CHECK-2's fixes, 10.3 (S1): whether a draft under the bill's key may be the form's own lost Save draft. Only without
  // the draft it is made from, which names its draft itself.
  it("sends draft_own as the form says it, false too, and none with the draft it is made from", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices(undefined, false));
    await act(() => result.current.create({ ...bill, draftOwn: false }));
    expect(post.mock.calls[0][1]).toEqual(expect.objectContaining({ draft_own: false }));
    await act(() => result.current.create({ ...bill, draftOwn: true }));
    expect(post.mock.calls[1][1]).toEqual(expect.objectContaining({ draft_own: true }));
    await act(() => result.current.create({ ...bill, draftId: 3, draftVersion: 2, draftOwn: false }));
    expect(post.mock.calls[2][1]).not.toHaveProperty("draft_own");
    await act(() => result.current.create({ ...bill }));
    expect(post.mock.calls[3][1]).not.toHaveProperty("draft_own");
  });

  it("sends the challan pieces it bills, at the quantity kept", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices(undefined, false));
    await act(() => result.current.create({ ...bill, challanLines: [{ id: 101, quantity: "10.4" }] }));
    expect(post.mock.calls[0][1]).toEqual(expect.objectContaining({ challan_lines: [{ id: 101, quantity: "10.4" }] }));
  });

  it("sends neither for an ordinary bill", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices(undefined, false));
    await act(() => result.current.create({ ...bill, challanLines: [] }));
    expect(post.mock.calls[0][1]).not.toHaveProperty("draft_id");
    expect(post.mock.calls[0][1]).not.toHaveProperty("challan_lines");
  });
});
