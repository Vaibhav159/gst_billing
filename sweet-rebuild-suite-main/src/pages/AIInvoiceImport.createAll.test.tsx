/**
 * "Create All" leaves a bill whose booked tax isn't the tax it shows (A-01, Critical): read at half its rate, a gold
 * bill booked half its credit, and Create All booked it unseen. Its card shows the bill's heads; a person creates it.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AIInvoiceImport from "./AIInvoiceImport";

// The customer list stands in for useCustomers as it behaves: it reads the server's list when enabled turns on and on
// refetch, clears its error as a read starts, and gets the answer (or "Could not load.") answerMs later, as a request
// does, holding it in state. Each read is counted.
const { data, server } = vi.hoisted(() => ({
  data: { businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }] } },
  server: {
    post: (() => Promise.resolve({})) as (url: string) => Promise<unknown>,
    customers: [] as Array<Record<string, unknown>>,
    reads: 0,
    failReads: 0,
    answerMs: 50,
  },
}));

vi.mock("@/hooks/useDataStore", async () => {
  const { useCallback, useEffect, useState } = await import("react");
  return {
    useBusinesses: () => data.businesses,
    useCustomers: (_fy?: string, _businessId?: string, enabled = true) => {
      const [items, setItems] = useState<Array<Record<string, unknown>>>([]);
      const [error, setError] = useState<string | null>(null);
      const refetch = useCallback(() => {
        if (!enabled) return;
        server.reads += 1;
        setError(null);
        const fail = server.failReads > 0;
        if (fail) server.failReads -= 1;
        const list = [...server.customers];
        setTimeout(() => (fail ? setError("Could not load.") : setItems(list)), server.answerMs);
      }, [enabled]);
      useEffect(() => { refetch(); }, [refetch]);
      return { items, refetch, error };
    },
  };
});
vi.mock("@/utils/api", () => ({ default: { post: (url: string) => server.post(url) } }));
const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));


// A purchase of Rs 2,10,000 of gold showing CGST 3,150 + SGST 3,150, its rate read as `rate`, its total `total`,
// its supplier's GSTIN `gstin` (one whose check digit holds, unless a test says otherwise).
const reading = (rate: number, total = 216300, gstin = "08BBBBB0000B1ZT") => ({
  data: {
    buyer_gst_number: "08AAGPL3375F1ZO", buyer_name: "KIRAN GOLD HOUSE", seller_gst_number: "08BBBBB0000B1ZT",
    seller_name: "JAIPUR BULLION", invoice_number: "J-28", invoice_date: "2026-09-14", customer_name: "JAIPUR BULLION",
    customer_address: "", customer_gst_number: gstin, customer_pan_number: "", customer_mobile_number: "",
    line_items: [{ product_name: "Gold Bar", quantity: 10, rate: 21000, hsn_code: "710813", gst_tax_rate: rate, amount: 216300 }],
    total_amount: total, cgst_total: 3150, sgst_total: 3150, igst_total: 0,
  },
  matched_business: { id: 1, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" },
  detected_type: "inward", key_index: null, key_total: null,
});

let posts: string[] = [];
/** Each bill read in turn, its rate the next of `rates` (its total and GSTIN the next of those, if given). */
function serve(rates: number[], totals: number[] = [], gstins: string[] = []) {
  posts = [];
  const left = [...rates];
  const shown = [...totals];
  const read_gstins = [...gstins];
  server.post = (url: string) => {
    posts.push(url);
    if (url !== "ai/invoice/process/") return Promise.resolve({ data: { invoice_id: 77, invoice_number: "J-28" } });
    // Two bills, two numbers: one number twice is a duplicate.
    const rate = left.shift()!;
    const read = reading(rate, shown.shift() ?? 216300, read_gstins.shift() ?? "08BBBBB0000B1ZT");
    return Promise.resolve({ data: { ...read, data: { ...read.data, invoice_number: `J-${rates.length - left.length}` } } });
  };
}
const creates = () => posts.filter((url) => url !== "ai/invoice/process/").length;

beforeEach(() => {
  server.customers = [];
  toast.mockClear();
  URL.createObjectURL = vi.fn(() => "blob:scan");
  URL.revokeObjectURL = vi.fn();
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});

async function dropBills(count: number) {
  const { container } = render(<MemoryRouter><AIInvoiceImport /></MemoryRouter>);
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  // Two photos, not the same one twice, which the page drops.
  const files = Array.from({ length: count }, (_, i) => new File([`jpeg ${i}`], `bill-${i}.jpg`, { type: "image/jpeg" }));
  fireEvent.change(input, { target: { files } });
  await screen.findByRole("button", { name: new RegExp(`Create All ${count}`) }, { timeout: 5000 });
}

describe("Create All and a bill's own tax (A-01)", () => {
  it("leaves a bill whose tax differs from the bill's, creates the rest, and says so", async () => {
    serve([0.015, 0.03]);
    await dropBills(2);
    fireEvent.click(screen.getByRole("button", { name: /Create All/ }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(creates()).toBe(1);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "1 invoice created",
      description: expect.stringMatching(/^1 bill left for you to check: its total, tax or GSTIN needs a look\./) }));
  });

  it("creates none when every bill's tax differs, and says so", async () => {
    serve([0.015, 0.015]);
    await dropBills(2);
    fireEvent.click(screen.getByRole("button", { name: /Create All/ }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(creates()).toBe(0);
    // Whatever left them, not only the rates (review of P2-G1, S1).
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "2 bills left for you to check",
      description: "Check each bill's total, tax and GSTIN, then create it from its card." }));
  });

  it("creates them all when every bill's tax is its own", async () => {
    serve([0.03, 0.03]);
    await dropBills(2);
    fireEvent.click(screen.getByRole("button", { name: /Create All/ }));
    await waitFor(() => expect(creates()).toBe(2));
  });

  it("leaves a bill whose GSTIN looks misread, and says so under it", async () => {
    // A-11: a purchase from 08ABMCS4821K1ZX, whose check digit fails, claimed credit on it.
    serve([0.03, 0.03], [], ["08AAGPL3375F1ZO", "08ABMCS4821K1ZX"]);
    await dropBills(2);
    expect(screen.getByText("Check digit doesn't match — likely a typo. Check it against the bill.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Create All/ }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(creates()).toBe(1);
  });

  it("leaves a bill whose total differs from the bill's, and shows the bill's total on its card", async () => {
    // A-06: bill #26's tax rows read as goods tripled it; nothing compared it with the total the bill shows.
    serve([0.03, 0.03], [216300, 72100]);
    await dropBills(2);
    expect(screen.getByText("(bill total ₹72,100.00)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Create All/ }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(creates()).toBe(1);
  });
});
