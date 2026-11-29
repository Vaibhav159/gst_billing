/**
 * AI import shows the bill form's tax warnings (utils/aiImportWarnings) on a bill read as a sale, in its review and as
 * a tag on its card, so "Create All" can't hide them. They only warn: creating stays available.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

const buyer = { id: "5", name: "LOCAL BUYER", gst_number: "", address: "", pan_number: "", state_name: "RAJASTHAN", businesses: ["1"] };

// Gemini's reading of a paper sales bill: ₹2,16,300 of gold to a buyer with no GSTIN, address or PAN on the bill.
const reading = {
  data: {
    buyer_gst_number: "", buyer_name: "LOCAL BUYER", seller_gst_number: "08AAGPL3375F1ZO", seller_name: "KIRAN GOLD HOUSE",
    invoice_number: "28", invoice_date: "2026-09-14", customer_name: "LOCAL BUYER", customer_address: "",
    customer_gst_number: "", customer_pan_number: "", customer_mobile_number: "",
    line_items: [{ product_name: "Gold Ornaments 22K", quantity: 10, rate: 21000, hsn_code: "711319", gst_tax_rate: 0.03, amount: 216300 }],
    total_amount: 216300, cgst_total: 3150, sgst_total: 3150, igst_total: 0,
  },
  matched_business: { id: 1, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" },
  detected_type: "outward", key_index: null, key_total: null,
};

beforeEach(() => {
  server.reads = 0;
  server.failReads = 0;
  server.answerMs = 50;
  server.customers = [buyer];
  server.post = (url: string) => Promise.resolve({ data: url === "ai/invoice/process/" ? reading : { invoice_id: 77, invoice_number: "28" } });
  URL.createObjectURL = vi.fn(() => "blob:scan");
  URL.revokeObjectURL = vi.fn();
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
});

afterEach(() => {
  vi.useRealTimers();
  delete (document as unknown as { visibilityState?: string }).visibilityState;
});

/** Gemini answers only when the test says so: the bill stays "being read" until then. */
function readingWaits() {
  let finish = () => {};
  server.post = (url: string) => url === "ai/invoice/process/"
    ? new Promise((resolve) => { finish = () => resolve({ data: reading }); })
    : Promise.resolve({ data: {} });
  return () => act(async () => finish());
}

function dropBill() {
  const { container } = render(<MemoryRouter><AIInvoiceImport /></MemoryRouter>);
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  fireEvent.change(input, { target: { files: [new File(["jpeg"], "bill-28.jpg", { type: "image/jpeg" })] } });
}

async function importOneBill() {
  dropBill();
  await screen.findByRole("button", { name: /Create Invoice/ });
}

const note = () => screen.queryByRole("note", { name: "Tax warnings" });
const later = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
const TITLES = ["The buyer's name and address", "The buyer's PAN"];

describe("AIInvoiceImport's tax warnings", () => {
  it("lists them in a sale's review and tags its card, open or closed", async () => {
    await importOneBill();
    const shown = await screen.findByRole("note", { name: "Tax warnings" });
    for (const t of TITLES) expect(within(shown).getByText(t)).toBeInTheDocument();
    expect(within(shown).queryByText("Cash of ₹2,00,000 or more")).toBeNull();
    expect(screen.getByText("Tax warnings")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Collapse/ }));
    await waitFor(() => expect(note()).toBeNull());
    expect(screen.getByText("Tax warnings")).toBeInTheDocument();
  });

  it("drops them when the bill is marked a purchase", async () => {
    await importOneBill();
    await screen.findByRole("note", { name: "Tax warnings" });
    fireEvent.click(screen.getByRole("button", { name: "Purchase" }));
    await waitFor(() => expect(note()).toBeNull());
    expect(screen.queryByText("Tax warnings")).toBeNull();
  });

  it("never stops the bill being created", async () => {
    await importOneBill();
    await screen.findByRole("note", { name: "Tax warnings" });
    expect(screen.getByRole("button", { name: /Create Invoice/ })).toBeEnabled();
  });

  // Create All still creates under the detected firm when the Business box is cleared, so the warnings check there.
  it("look for the buyer under the firm the bill will be created for", async () => {
    server.customers = [{ ...buyer, businesses: ["2"] }];
    await importOneBill();
    fireEvent.change(screen.getByDisplayValue("KIRAN GOLD HOUSE"), { target: { value: "" } });
    await act(async () => {});
    expect(note()).toBeNull();
  });
});

describe("AIInvoiceImport's customer list, which the warnings read", () => {
  it("is read once the first bill is ready to review, not before", async () => {
    const finish = readingWaits();
    dropBill();
    await screen.findByText(/Extracting/);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(server.reads).toBe(0);
    await finish();
    await screen.findByRole("note", { name: "Tax warnings" });
    expect(server.reads).toBe(1);
  });

  it("sees a buyer added while the bill was still being read", async () => {
    server.customers = [];
    const finish = readingWaits();
    dropBill();
    await screen.findByText(/Extracting/);
    server.customers = [buyer];
    await finish();
    expect(await screen.findByRole("note", { name: "Tax warnings" })).toBeInTheDocument();
  });

  // The server refuses a sale to a buyer who isn't a customer yet, so the owner adds them, usually in another tab.
  it("is read again when the tab is looked at again, so a buyer added there gets the warnings", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
    server.customers = [];
    await importOneBill();
    await later(100);
    expect(note()).toBeNull();

    server.customers = [{ ...buyer, id: "6" }];
    await later(5_000);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(await screen.findByRole("note", { name: "Tax warnings" })).toBeInTheDocument();
    expect(screen.getByText("Tax warnings")).toBeInTheDocument();
    expect(server.reads).toBe(2);
  });

  it("is read again when the window is clicked back into, at most every 30 seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
    await importOneBill();
    await screen.findByRole("note", { name: "Tax warnings" });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(server.reads).toBe(1);
    await later(31_000);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(server.reads).toBe(2);
  });

  it("is tried again 10 seconds after a read fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
    server.failReads = 1;
    await importOneBill();
    await later(100);
    expect(note()).toBeNull();
    await later(10_000);
    expect(await screen.findByRole("note", { name: "Tax warnings" })).toBeInTheDocument();
    expect(server.reads).toBe(2);
  });

  // Every request touches the database, so a lasting outage must not become a timer on it (the free plan's hours).
  it("gives up after two tries while the reads keep failing, until the page is looked at again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
    server.failReads = 1000;
    // A slow answer, stepped in quarter seconds: each read and its failure render apart, as they do in a browser. One
    // big step would batch "error cleared" and "error again" into no change at all, and hide a retry loop.
    server.answerMs = 300;
    const run = async (ms: number) => { for (let t = 0; t < ms; t += 250) await later(250); };
    await importOneBill();
    await run(90_000);
    expect(server.reads).toBe(3);

    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await run(90_000);
    expect(server.reads).toBe(6);
  });

  it("never reads while the page is hidden", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
    server.failReads = 1;
    await importOneBill();
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    await later(100);
    await later(31_000);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(server.reads).toBe(1);
  });
});
