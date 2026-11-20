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
    post: (() => Promise.resolve({})) as (url: string, body?: unknown) => Promise<unknown>,
    customers: [] as Array<Record<string, unknown>>,
    reads: 0,
    failReads: 0,
    answerMs: 50,
  },
}));

vi.mock("@/hooks/useDataStore", async () => {
  const { useCallback, useEffect, useState } = await import("react");
  const noProducts = { items: [] }; // one object, as the hook keeps its state
  return {
    useBusinesses: () => data.businesses,
    useProducts: () => noProducts,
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
vi.mock("@/utils/api", () => ({ default: { post: (url: string, body?: unknown) => server.post(url, body) } }));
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
    expect(screen.getByText("bill shows ₹72,100.00")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Create All/ }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(creates()).toBe(1);
  });
});

describe("A bill whose firm wasn't found (review of P2-G2, R9)", () => {
  it("Create All leaves it, asking Sale or Purchase: it was booked a purchase unasked", async () => {
    serve([0.03, 0.03]);
    const read = server.post;
    let n = 0;
    server.post = async (url: string, body?: unknown) => {
      const r = (await read(url, body)) as { data: Record<string, unknown> };
      // The second bill read with neither GSTIN one of ours.
      return url === "ai/invoice/process/" && ++n === 2 ? { data: { ...r.data, matched_business: null, detected_type: null } } : r;
    };
    await dropBills(2);
    // Its firm picked by hand, its type not.
    fireEvent.change(screen.getAllByLabelText("Firm").find((box) => (box as HTMLSelectElement).value === "")!,
      { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: /Create All/ }));
    expect(await screen.findByText("Pick Sale or Purchase.")).toBeInTheDocument();
    expect(creates()).toBe(1);
  });
});

describe("A bill on file when it was read (review of P2-G5a, I-1)", () => {
  // Its number may be misread (bill 58 read as 53, and sale 53 is on file): only its own Create can tell.
  function serveOnFile(which: number[]) {
    serve([0.03, 0.03]);
    const read = server.post;
    let n = 0;
    server.post = async (url: string, body?: unknown) => {
      const r = (await read(url, body)) as { data: Record<string, unknown> };
      if (url !== "ai/invoice/process/" || !which.includes(++n)) return r;
      return { data: { ...r.data, already_on_file: { id: 450 + n, message: `Bill J-${n} of 14-09-2026 is already on file.` } } };
    };
  }

  it("Create All leaves it to its card, creates the rest, and says so", async () => {
    serveOnFile([2]);
    await dropBills(2);
    fireEvent.click(screen.getByRole("button", { name: /Create All/ }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(creates()).toBe(1);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "1 invoice created",
      description: "1 bill left for you to check: it's on file already." }));
  });

  it("creates none when every bill is on file, and says how to go on", async () => {
    serveOnFile([1, 2]);
    await dropBills(2);
    fireEvent.click(screen.getByRole("button", { name: /Create All/ }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(creates()).toBe(0);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "2 bills left for you to check",
      description: "Create one on file already from its card only if it's another bill." }));
  });
});

describe("A bill for another of our firms (A-12)", () => {
  // The create endpoint refuses a bill addressed to another of our firms until told to record it anyway.
  function refusingUntilConfirmed(count: number) {
    serve(Array(count).fill(0.03));
    const read = server.post;
    const sent: FormData[] = [];
    server.post = (url: string, body?: unknown) => {
      if (url !== "ai/invoice/create/") return read(url);
      posts.push(url);
      sent.push(body as FormData);
      if ((body as FormData).get("confirm_firm") !== "true") {
        return Promise.reject({ response: { status: 400, data: { firm_mismatch: true, error:
          "This bill is addressed to MEERA GEMS (08MMMMM1111M1Z5), not KIRAN GOLD HOUSE. Record it under KIRAN GOLD HOUSE anyway?" } } });
      }
      return Promise.resolve({ data: { invoice_id: 77, invoice_number: "J-1" } });
    };
    return sent;
  }

  // One bill: its card, with no Create All.
  async function dropOne() {
    const { container } = render(<MemoryRouter><AIInvoiceImport /></MemoryRouter>);
    fireEvent.change(container.querySelector<HTMLInputElement>('input[type="file"]')!,
      { target: { files: [new File(["jpeg"], "bill.jpg", { type: "image/jpeg" })] } });
    return screen.findByRole("button", { name: /^Create purchase/ }, { timeout: 5000 });
  }

  it("its card asks first, as Add Inward Bill does, and records it when told to", async () => {
    const sent = refusingUntilConfirmed(1);
    const ask = vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(await dropOne());
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(ask).toHaveBeenCalledWith(expect.stringContaining("MEERA GEMS"));
    expect(sent[1].get("confirm_firm")).toBe("true");
    ask.mockRestore();
  });

  it("a no keeps it, saying why", async () => {
    const sent = refusingUntilConfirmed(1);
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(await dropOne());
    expect(await screen.findByText(/addressed to MEERA GEMS/)).toBeInTheDocument();
    expect(sent).toHaveLength(1);
    ask.mockRestore();
  });

  it("Create All leaves it to its card, without asking", async () => {
    const sent = refusingUntilConfirmed(2);
    const ask = vi.spyOn(window, "confirm");
    await dropBills(2);
    fireEvent.click(screen.getByRole("button", { name: /Create All/ }));
    expect(await screen.findAllByText(/addressed to MEERA GEMS/)).toHaveLength(2);
    expect([sent.length, ask.mock.calls.length]).toEqual([2, 0]);
    ask.mockRestore();
  });
});

describe("An inter-firm bill's firm (A-13)", () => {
  it("is locked on its card: switched to the buyer, a firm sold to and bought from itself", async () => {
    posts = [];
    server.post = (url: string) => {
      posts.push(url);
      const read = reading(0.03);
      return Promise.resolve({ data: { ...read, detected_type: "outward", inter_firm: true,
        inter_firm_buyer_business: { id: 2, name: "MEERA GEMS", gst_number: "08AAGPL3375F2ZN" } } });
    };
    const { container } = render(<MemoryRouter><AIInvoiceImport /></MemoryRouter>);
    fireEvent.change(container.querySelector<HTMLInputElement>('input[type="file"]')!,
      { target: { files: [new File(["jpeg"], "bill.jpg", { type: "image/jpeg" })] } });
    await screen.findByRole("button", { name: /^Create sale and purchase/ }, { timeout: 5000 });
    expect(screen.getByDisplayValue("KIRAN GOLD HOUSE")).toBeDisabled();
  });
});

