/**
 * "Create All" leaves a bill whose booked tax isn't the tax it shows (A-01, Critical): read at half its rate, a gold
 * bill booked half its credit, and Create All booked it unseen. Its card shows the bill's heads; a person creates it.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
// On a phone many bills stay cards one under another, with the strip's Create All (board 2): these are its tests. A
// wider screen shows them in one table (board 3), its twins in AIInvoiceImport.batch.test.tsx.
const phone = vi.hoisted(() => ({ on: true }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));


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
  // Every bill read: the strip's Create All shows from two read, its count the bills it creates (review of P2-G5a, I-1),
  // and none is still being read.
  await screen.findByRole("button", { name: /^Create All \d+$/ }, { timeout: 5000 });
  await waitFor(() => expect(screen.queryByText(/^(Pending|Processing) \d+$/)).toBeNull(), { timeout: 5000 });
}

describe("Create All and a bill's own tax (A-01)", () => {
  it("leaves a bill whose tax differs from the bill's, creates the rest, and says so", async () => {
    serve([0.015, 0.03]);
    await dropBills(2);
    fireEvent.click(screen.getByRole("button", { name: /Create All/ }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(creates()).toBe(1);
    // It's left for more than its total, tax or GSTIN now (ruling 5): its card says what it needs.
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "1 invoice created",
      description: expect.stringMatching(/^1 bill left for you to check: it says what it needs\./) }));
  });

  it("creates none when every bill's tax differs, and says so", async () => {
    serve([0.015, 0.015]);
    await dropBills(2);
    fireEvent.click(screen.getByRole("button", { name: /Create All/ }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(creates()).toBe(0);
    // Whatever left them, not only the rates (review of P2-G1, S1).
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "2 bills left for you to check",
      description: "Check each bill, then create it from its card." }));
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

describe("A rate at half a slab, with nothing on the bill to check it (rerun NEW 2)", () => {
  const HELD = "GST 1.5% is half of 3%, and the bill shows no tax or total to check it: pick the rate";
  /** Bills read as `serve` reads them, the first `n` with their CGST, SGST and total not read. */
  function serveUnchecked(rates: number[], n: number) {
    serve(rates);
    const read = server.post;
    const sent: FormData[] = [];
    let k = 0;
    server.post = async (url: string, body?: unknown) => {
      if (url === "ai/invoice/create/") sent.push(body as FormData);
      const r = (await read(url, body)) as { data: { data: Record<string, unknown> } };
      if (url !== "ai/invoice/process/" || ++k > n) return r;
      return { data: { ...r.data, data: { ...r.data.data, cgst_total: 0, sgst_total: 0, total_amount: 0 } } };
    };
    return sent;
  }

  it("Create All leaves gold read at 1.5% with no tax or total read, its card saying why", async () => {
    // Its row was Ready and Create All booked it at 1.5%, half its credit.
    serveUnchecked([0.015, 0.03], 1);
    await dropBills(2);
    expect(screen.getByText(HELD)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Create All 1$/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Create All/ }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(creates()).toBe(1);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "1 invoice created",
      description: expect.stringMatching(/^1 bill left for you to check: it says what it needs\./) }));
  });

  it("its own card creates it as read, saying the rate was looked at", async () => {
    const sent = serveUnchecked([0.015], 1);
    const { container } = render(<MemoryRouter><AIInvoiceImport /></MemoryRouter>);
    fireEvent.change(container.querySelector<HTMLInputElement>('input[type="file"]')!,
      { target: { files: [new File(["jpeg"], "bill.jpg", { type: "image/jpeg" })] } });
    fireEvent.click(await screen.findByRole("button", { name: /^Create purchase/ }, { timeout: 5000 }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].get("confirm_rate")).toBe("true");
    expect(JSON.parse(String(sent[0].get("invoice_data"))).line_items[0].gst_tax_rate).toBe(0.015);
  });

  it("Create All sends no word that a rate was looked at", async () => {
    const sent = serveUnchecked([0.03, 0.03], 0);
    await dropBills(2);
    fireEvent.click(screen.getByRole("button", { name: /Create All/ }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map((fd) => fd.get("confirm_rate"))).toEqual([null, null]);
  });
});

describe("A bill whose firm wasn't found (review of P2-G2, R9)", () => {
  it("Create All leaves it, its card asking Sale or Purchase: it was booked a purchase unasked", async () => {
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
    await waitFor(() => expect(toast).toHaveBeenCalled());
    // Left, not sent and failed on its card (ruling 5).
    expect(creates()).toBe(1);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "1 invoice created",
      description: expect.stringMatching(/^1 bill left for you to check: it says what it needs\./) }));
    expect(screen.getByText("Pick Sale or Purchase: neither GSTIN on the bill is one of your firms.")).toBeInTheDocument();
    expect(screen.queryByText("Pick Sale or Purchase.")).toBeNull();
  });
});

describe("One rule for creating many (P2-G5b's ruling 5)", () => {
  /** Bills J-1 to J-n as `serve` reads them, the k-th (from 1) changed by `change[k]`. */
  function serveChanged(n: number, change: Record<number, (data: Record<string, unknown>) => Record<string, unknown>>) {
    serve(Array(n).fill(0.03));
    const read = server.post;
    let k = 0;
    server.post = async (url: string, body?: unknown) => {
      const r = (await read(url, body)) as { data: { data: Record<string, unknown> } };
      if (url !== "ai/invoice/process/") return r;
      k += 1;
      return change[k] ? { data: { ...r.data, data: change[k](r.data.data) } } : r;
    };
  }

  it("leaves a bill with no date or a line with no rate, sending neither: it used to fail them on their cards", async () => {
    serveChanged(3, {
      2: (d) => ({ ...d, invoice_date: "", invoice_date_as_read: "15th of Sept" }),
      3: (d) => ({ ...d, line_items: [{ ...(d.line_items as object[])[0], gst_tax_rate: null }] }),
    });
    await dropBills(3);
    fireEvent.click(screen.getByRole("button", { name: /Create All/ }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(creates()).toBe(1);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "1 invoice created",
      description: expect.stringMatching(/^2 bills left for you to check: each says what it needs\./) }));
    expect(screen.queryByText("Type the bill's date.")).toBeNull();
  });

  it("sends a refused bill again only once it's changed, and its error goes with the change, not with a fold", async () => {
    // A month filed and locked for J-2 and J-3, until J-2's date is put right.
    const LOCKED = "09/2026 is filed and locked for KIRAN GOLD HOUSE — this create would make the books disagree with the filed return.";
    serve([0.03, 0.03, 0.03]);
    const read = server.post;
    const sent: string[] = [];
    server.post = (url: string, body?: unknown) => {
      if (url !== "ai/invoice/create/") return read(url, body);
      posts.push(url);
      const bill = JSON.parse(String((body as FormData).get("invoice_data")));
      sent.push(bill.invoice_number);
      return bill.invoice_number !== "J-1" && bill.invoice_date === "2026-09-14"
        ? Promise.reject({ response: { status: 400, data: { detail: LOCKED } } })
        : Promise.resolve({ data: { invoice_id: 77, invoice_number: bill.invoice_number } });
    };
    await dropBills(3);
    fireEvent.click(screen.getByRole("button", { name: /Create All 3/ }));
    expect(await screen.findAllByText(LOCKED)).toHaveLength(2);
    expect(sent.sort()).toEqual(["J-1", "J-2", "J-3"]);
    // Again: neither refused bill is sent as it stands, nor counted.
    toast.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /^Create All 0$/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "2 bills left for you to check",
      description: "Check each bill, then create it from its card." })));
    expect(sent).toHaveLength(3);
    // Folding J-2's card and opening it again isn't a change.
    const j2 = () => screen.getByDisplayValue("J-2").closest(".elevated-card") as HTMLElement;
    fireEvent.click(within(j2()).getByRole("button", { name: "Collapse" }));
    fireEvent.click(within(j2()).getByRole("button", { name: "Review" }));
    expect(within(j2()).getByText(LOCKED)).toBeInTheDocument();
    // Its date put right: its error goes, and it's sent with the ready ones.
    fireEvent.change(within(j2()).getByLabelText("Bill date"), { target: { value: "2026-10-02" } });
    expect(within(j2()).queryByText(LOCKED)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Create All 1$/ }));
    await waitFor(() => expect(sent).toHaveLength(4));
    expect(sent[3]).toBe("J-2");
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

  it("counts it in neither the strip's Ready nor Create All's number, which are the bills Create All creates", async () => {
    // "Ready 2" and "Create All 2" beside a Create All that created one: a phone's count is the bills it creates.
    serveOnFile([2]);
    await dropBills(2);
    expect(screen.getByRole("button", { name: /^Create All 1$/ })).toBeInTheDocument();
    for (const chip of ["Ready 1", "On file already 1"]) expect(screen.getByText(chip)).toBeInTheDocument();
    expect(screen.getByText("Bill J-2 of 14-09-2026 is already on file.")).toBeInTheDocument();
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

