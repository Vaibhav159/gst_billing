/**
 * Saving an edited bill sends its own fields with the lines, in one call (B-02). The server used to drop the payment
 * mode there; these check the app sends it, a mode set back to "not recorded" included.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useInvoices } from "./useDataStore";

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(), post, patch: vi.fn(), delete: vi.fn() } }));

const line = { productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: 10, rate: 6000, unit: "gms", cgst: 900, sgst: 900, igst: 0, amount: 61800 };
const saved = { data: { id: 9, invoice_number: "21", invoice_date: "2026-10-01", total_amount: "61800", line_items: [] } };

afterEach(() => post.mockReset());

describe("useInvoices().update", () => {
  it("sends the payment mode with the lines", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices());
    await act(() => result.current.update(9, { paymentMode: "bank", items: [line] as never }));
    expect(post).toHaveBeenCalledWith("invoices/9/update_line_items/", expect.objectContaining({
      invoice: expect.objectContaining({ payment_mode: "bank" }),
    }), expect.anything());
  });

  it("sends a mode set back to not recorded as blank", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices());
    await act(() => result.current.update(9, { paymentMode: "", items: [line] as never }));
    expect(post.mock.calls[0][1].invoice).toHaveProperty("payment_mode", "");
  });
});

describe("useInvoices().update and a stored line left as it was (review of B-12)", () => {
  it("names the stored line, so the server can keep its money", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices());
    await act(() => result.current.update(9, { items: [{ ...line, storedLineId: "7" }] as never }));
    expect(post.mock.calls[0][1].line_items[0]).toHaveProperty("stored_line_id", "7");
  });

  it("names nothing for a line that was changed", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices());
    await act(() => result.current.update(9, { items: [line] as never }));
    expect(post.mock.calls[0][1].line_items[0]).not.toHaveProperty("stored_line_id");
  });
});

describe("useInvoices() and a sale's place of supply (B-05)", () => {
  it("sends the place with a new bill", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices());
    await act(() => result.current.create({ placeOfSupply: "08", items: [line] as never }));
    expect(post.mock.calls[0][1]).toHaveProperty("place_of_supply", "08");
  });

  it("sends the place with an edited bill's own fields", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices());
    await act(() => result.current.update(9, { placeOfSupply: "32", items: [line] as never }));
    expect(post.mock.calls[0][1].invoice).toHaveProperty("place_of_supply", "32");
  });
});

describe("useInvoices().update and the version the form opened (W-5)", () => {
  it("sends the version with the lines, so a bill changed since is refused, not overwritten", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices());
    await act(() => result.current.update(9, { items: [line] as never }, "2026-11-21T10:15:02.123456+05:30"));
    expect(post.mock.calls[0][1]).toHaveProperty("version", "2026-11-21T10:15:02.123456+05:30");
  });

  it("sends none when it has none, as before", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices());
    await act(() => result.current.update(9, { items: [line] as never }));
    expect(post.mock.calls[0][1]).not.toHaveProperty("version");
  });
});

describe("useInvoices().update's time limit (review R1-4, W-7)", () => {
  // The create's 45 s: an edit never answered showed "Saving…" for good, Go back and Escape off.
  it("gives the edit's save the create's time limit", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices());
    await act(() => result.current.update(9, { items: [line] as never }, "2026-11-21T10:15:02.123456+05:30"));
    const [url, , config] = post.mock.calls[0];
    expect(url).toBe("invoices/9/update_line_items/");
    expect(config).toEqual(expect.objectContaining({ timeout: 45_000 }));
  });
});

describe("useInvoices() sends the quantity typed (W-13)", () => {
  // A 0 went as 1, and the server refused "amount 0 is not quantity x rate (6500)" about a figure nobody typed.
  it("with an edited bill", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices());
    await act(() => result.current.update(9, { items: [{ ...line, qty: 0, amount: 0, cgst: 0, sgst: 0 }] as never }));
    expect(post.mock.calls[0][1].line_items[0]).toHaveProperty("quantity", 0);
  });

  it("with a new bill", async () => {
    post.mockResolvedValue(saved);
    const { result } = renderHook(() => useInvoices());
    await act(() => result.current.create({ items: [{ ...line, qty: 0, amount: 0, cgst: 0, sgst: 0 }] as never }));
    expect(post.mock.calls[0][1].line_items[0]).toHaveProperty("quantity", 0);
  });
});
