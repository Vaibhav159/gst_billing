/**
 * The print page's copy picker (CGST Rule 48): Print makes the copies picked, while PDF, WhatsApp and Share always
 * send the Original, since those go to the customer. A purchase record is not ours to mark, so it has no picker.
 */
import type { ReactElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BrowserRouter, MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InvoicePrintTally from "./InvoicePrintTally";

// Rendering a real PDF is slow, so pdf() stands in: each document becomes a blob that remembers the copies it asked
// for. TallyInvoicePDF's own test checks the pages those copies make, and the .render test runs the real renderer.
// The data hooks hold what they fetched in state, so their stand-ins hand back the same objects on every render.
const { copiesOf, data } = vi.hoisted(() => ({
  copiesOf: new WeakMap<Blob, unknown>(),
  data: {
    invoice: { item: {} as Record<string, unknown>, isLoading: false },
    businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }], isLoading: false },
    customers: { items: [{ id: "5", name: "LOCAL BUYER", mobile_number: "9829012345" }], isLoading: false },
  },
}));

vi.mock("@react-pdf/renderer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@react-pdf/renderer")>()),
  pdf: (doc: ReactElement<{ copies?: string[] }>) => ({
    toBlob: () => {
      const blob = new Blob([`%PDF ${(doc.props.copies || []).join("+")}`], { type: "application/pdf" });
      copiesOf.set(blob, doc.props.copies);
      return Promise.resolve(blob);
    },
  }),
}));
vi.mock("qrcode", () => ({ default: { toDataURL: () => new Promise<string>(() => {}) } }));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoice: () => data.invoice,
  useBusinesses: () => data.businesses,
  // The page finds the bill's customer by id (B-08).
  useCustomer: (id?: string) => ({ item: data.customers.items.find((c) => c.id === id) ?? null, isLoading: false }),
}));

const bill = (type: string) => ({
  id: "9", invoiceNumber: "31", invoice_date: "2026-10-12", type, businessId: "1", customerId: "5", total: 143149, items: [],
});

// Which copies each object URL holds, what Print opened, and what the download link (PDF, WhatsApp, Share) saved.
const urls = new Map<string, unknown>();
let printed: unknown[] = [];
let sent: unknown[] = [];

beforeEach(() => {
  urls.clear();
  printed = [];
  sent = [];
  data.invoice = { item: bill("OUTWARD"), isLoading: false };
  URL.createObjectURL = vi.fn((blob: Blob) => {
    const url = `blob:${urls.size + 1}`;
    urls.set(url, copiesOf.get(blob));
    return url;
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(window, "open").mockImplementation((url?: string | URL) => {
    if (String(url).startsWith("blob:")) printed.push(urls.get(String(url)));
    return { addEventListener: vi.fn() } as unknown as Window;
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    sent.push(urls.get(this.href));
  });
});

afterEach(() => vi.restoreAllMocks());

async function renderPrint() {
  render(
    <MemoryRouter initialEntries={["/billing/invoice/9/print"]}>
      <Routes><Route path="/billing/invoice/:id/print" element={<InvoicePrintTally />} /></Routes>
    </MemoryRouter>,
  );
  return screen.findByTitle("Invoice PDF Preview");
}

/** Picks a copy, then waits until the preview shows what Print will now make. */
async function pick(value: string, copies: string[]) {
  fireEvent.change(screen.getByLabelText("Print copy"), { target: { value } });
  await waitFor(() => expect(urls.get(screen.getByTitle("Invoice PDF Preview").getAttribute("src")!.split("#")[0])).toEqual(copies));
}

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const text = (file: Blob) => new Promise<string>((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.readAsText(file);
});
const ALL_THREE = ["original", "duplicate", "triplicate"];

describe("InvoicePrintTally's copies", () => {
  it("prints the Original until another copy is picked", async () => {
    await renderPrint();
    expect(screen.getByLabelText("Print copy")).toHaveValue("original");
    click("Print");
    expect(printed).toEqual([["original"]]);
    expect(screen.queryByText(/always send the Original/)).toBeNull();
  });

  it("prints the copies picked, and previews them", async () => {
    await renderPrint();
    await pick("all", ALL_THREE);
    click("Print");
    expect(printed).toEqual([ALL_THREE]);
  });

  it("sends the Original on PDF, WhatsApp and Share whatever is picked, and says so", async () => {
    await renderPrint();
    await pick("triplicate", ["triplicate"]);
    expect(screen.getByText(/PDF, WhatsApp and Share always send the Original/)).toBeInTheDocument();
    click("PDF");
    click("WhatsApp");
    click("Share");
    expect(sent).toEqual([["original"], ["original"], ["original"]]);
  });

  // "Confirm & Save" on a phone and the "Share PDF" links arrive with ?share=1. Dropping it re-rendered the page with no
  // blob, and that cancelled the share before it fired, ever since the router stopped using transitions (5 Oct).
  it("opens the share sheet with the Original once, when it arrives from Confirm & Save", async () => {
    const share = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "share", { configurable: true, value: share });
    window.history.pushState({}, "", "/billing/invoice/9/print?share=1");
    render(
      <BrowserRouter useTransitions={false}>
        <Routes><Route path="/billing/invoice/:id/print" element={<InvoicePrintTally />} /></Routes>
      </BrowserRouter>,
    );
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1), { timeout: 3000 });
    const shared = (share.mock.calls[0] as unknown as [{ files: File[] }])[0].files[0];
    expect(await text(shared)).toBe("%PDF original");
    await waitFor(() => expect(window.location.search).toBe(""));
    await new Promise((r) => setTimeout(r, 500));
    expect(share).toHaveBeenCalledTimes(1);
    delete (navigator as unknown as { share?: unknown }).share;
    window.history.pushState({}, "", "/");
  });

  it("gives a purchase record no copy picker", async () => {
    data.invoice = { item: bill("INWARD"), isLoading: false };
    await renderPrint();
    expect(screen.queryByLabelText("Print copy")).toBeNull();
  });
});
