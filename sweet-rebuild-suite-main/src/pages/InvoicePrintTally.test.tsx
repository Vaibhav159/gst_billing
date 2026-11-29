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
const { copiesOf, data, phone, perm, qrTexts } = vi.hoisted(() => ({
  copiesOf: new WeakMap<Blob, unknown>(),
  phone: { on: false },
  // canCreate: may make bills (an editor's or an admin's right).
  perm: { canCreate: true },
  // What the bill's QR code holds.
  qrTexts: [] as string[],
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
vi.mock("qrcode", () => ({ default: { toDataURL: (text: string) => { qrTexts.push(text); return new Promise<string>(() => {}); } } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perm }));
vi.mock("@/hooks/useDataStore", () => ({
  useInvoice: () => data.invoice,
  useBusinesses: () => data.businesses,
  // The page finds the bill's customer by id (B-08).
  useCustomer: (id?: string) => ({ item: data.customers.items.find((c) => c.id === id) ?? null, isLoading: false }),
}));

const bill = (type: string) => ({
  id: "9", invoiceNumber: "31", invoice_date: "2026-10-12", type, businessId: "1", customerId: "5", total: 143149, items: [],
});

// Which copies each object URL holds, what Print opened, what the download link (PDF, WhatsApp, Share) saved, and
// every address opened.
const urls = new Map<string, unknown>();
let printed: unknown[] = [];
let sent: unknown[] = [];
let opened: string[] = [];

beforeEach(() => {
  urls.clear();
  printed = [];
  sent = [];
  opened = [];
  qrTexts.length = 0;
  data.invoice = { item: bill("OUTWARD"), isLoading: false };
  URL.createObjectURL = vi.fn((blob: Blob) => {
    const url = `blob:${urls.size + 1}`;
    urls.set(url, copiesOf.get(blob));
    return url;
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(window, "open").mockImplementation((url?: string | URL) => {
    opened.push(String(url));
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

  // The bill page's WhatsApp comes here now, to send the PDF (B-16); the words that go with it had whole rupees.
  it("downloads the PDF and opens the buyer's chat with the amount to the paisa and the date as dd-mm-yyyy", async () => {
    data.invoice = { item: { ...bill("OUTWARD"), total: 143149.5 }, isLoading: false };
    await renderPrint();
    click("WhatsApp");
    expect(sent).toEqual([["original"]]);
    const chat = vi.mocked(window.open).mock.calls.map(([url]) => String(url)).find((url) => url.startsWith("https://wa.me/"));
    expect(chat).toMatch(/^https:\/\/wa\.me\/919829012345\?text=/);
    const words = decodeURIComponent(chat!.split("?text=")[1]);
    expect(words).toContain("₹1,43,149.50");
    expect(words).toContain("12-10-2026");
  });

  // Named as in a ZIP (the user's pick, 29 Nov): Customer_Number_Firm_Year. This bill comes without a name of its own,
  // so the party is the customer's record, as printed on the PDF.
  it("downloads the PDF named for its party, number, firm and year", async () => {
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });
    await renderPrint();
    click("PDF");
    expect(names).toEqual(["LOCAL-BUYER_31_KIRAN-GOLD-HOUSE_2026-27.pdf"]);
  });

  // The one QR format, which every print holds and QR Verify reads (B-40).
  it("puts number|GSTIN|date|total in the bill's QR code", async () => {
    await renderPrint();
    expect(qrTexts).toContain("31|08AAGPL3375F1ZO|2026-10-12|143149");
  });

  it("gives a purchase record no copy picker", async () => {
    data.invoice = { item: bill("INWARD"), isLoading: false };
    await renderPrint();
    expect(screen.queryByLabelText("Print copy")).toBeNull();
  });
});

describe("the print page on a phone (B-22)", () => {
  // A back-dated paper bill lands here with no share sheet (B-22, part 1), and the next bill was 3-4 taps away.
  afterEach(() => { phone.on = false; perm.canCreate = true; });
  const renderWithNewBill = () => render(
    <MemoryRouter initialEntries={["/billing/invoice/9/print"]}>
      <Routes>
        <Route path="/billing/invoice/:id/print" element={<InvoicePrintTally />} />
        <Route path="/billing/invoice/add" element={<p>NEW BILL</p>} />
      </Routes>
    </MemoryRouter>,
  );

  it("has + New bill, in gold, beside PDF, Print and Share, opening a new bill", async () => {
    phone.on = true;
    renderWithNewBill();
    const next = await screen.findByRole("link", { name: "New bill" });
    expect(next).toHaveClass("premium-btn-primary");
    expect(next.parentElement).toContainElement(screen.getByRole("button", { name: /PDF/ }));
    expect(next.parentElement).toContainElement(screen.getByRole("button", { name: /Print/ }));
    fireEvent.click(next);
    expect(await screen.findByText("NEW BILL")).toBeInTheDocument();
  });

  it("hasn't it for one who can't make bills, nor on a desktop", async () => {
    phone.on = true;
    perm.canCreate = false;
    const { unmount } = renderWithNewBill();
    await screen.findByRole("button", { name: /PDF/ });
    expect(screen.queryByRole("link", { name: "New bill" })).toBeNull();
    unmount();
    phone.on = false;
    perm.canCreate = true;
    await renderPrint();
    expect(screen.queryByRole("link", { name: "New bill" })).toBeNull();
  });

  // From the round-3 review of B-22: the row a phone has of its own (board 6), where no test pressed a button.
  const phoneRow = async () => (await screen.findByRole("button", { name: "PDF" })).parentElement!;

  it("names each button by its word, the + left out, in the board's order, with no icon", async () => {
    phone.on = true;
    renderWithNewBill();
    const buttons = [...(await phoneRow()).children];
    expect(buttons).toHaveLength(5);
    ["PDF", "Print", "Share", "WhatsApp", "New bill"].forEach((name, i) => expect(buttons[i]).toHaveAccessibleName(name));
    expect(screen.getByRole("link", { name: "New bill" })).toHaveAttribute("href", "/billing/invoice/add");
    for (const button of buttons) expect(button.querySelector("svg")).toBeNull();
  });

  it("does what each does on a desktop: PDF saves the Original, Print the copies picked, Share shares, WhatsApp opens the buyer's chat", async () => {
    phone.on = true;
    const share = vi.fn((_data: { files: File[] }) => Promise.resolve());
    Object.defineProperty(navigator, "share", { configurable: true, value: share });
    try {
      renderWithNewBill();
      await phoneRow();
      fireEvent.change(screen.getByLabelText("Print copy"), { target: { value: "all" } });
      await waitFor(() => expect(screen.getByRole("button", { name: "Print" })).toBeEnabled());
      await waitFor(() => expect(screen.getByRole("button", { name: "PDF" })).toBeEnabled());
      click("PDF");
      expect(sent).toEqual([["original"]]);
      click("Print");
      expect(printed).toEqual([ALL_THREE]);
      click("Share");
      await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
      expect(await text(share.mock.calls[0][0].files[0])).toBe("%PDF original");
      click("WhatsApp");
      expect(opened).toContainEqual(expect.stringMatching(/^https:\/\/wa\.me\/919829012345\?text=/));
      expect(sent).toEqual([["original"], ["original"]]);
    } finally {
      delete (navigator as unknown as { share?: unknown }).share;
    }
  });

  it("keeps the other four for one who can't make bills", async () => {
    phone.on = true;
    perm.canCreate = false;
    renderWithNewBill();
    const buttons = [...(await phoneRow()).children];
    expect(buttons).toHaveLength(4);
    ["PDF", "Print", "Share", "WhatsApp"].forEach((name, i) => expect(buttons[i]).toHaveAccessibleName(name));
  });
});

describe("the words that go with a shared bill (W-18)", () => {
  // A phone's share sheet got the PDF with its title alone: shared to a WhatsApp chat, the bill arrived with no
  // message, while WhatsApp itself, and the credit note's Share, send words.
  const WORDS = "Invoice 31 of 12-10-2026 - ₹1,43,149.00 — Please find the PDF attached.";
  type Shared = { files: File[]; title: string; text?: string };
  const withShare = () => {
    const share = vi.fn((_data: Shared) => Promise.resolve());
    Object.defineProperty(navigator, "share", { configurable: true, value: share });
    return share;
  };
  afterEach(() => { delete (navigator as unknown as { share?: unknown }).share; });

  it("Share sends the words WhatsApp sends", async () => {
    const share = withShare();
    await renderPrint();
    await waitFor(() => expect(screen.getByRole("button", { name: "Share" })).toBeEnabled());
    click("Share");
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(share.mock.calls[0][0]).toEqual(expect.objectContaining({ title: "31", text: WORDS }));
  });

  it("so does the share sheet that opens after Confirm & Save", async () => {
    const share = withShare();
    window.history.pushState({}, "", "/billing/invoice/9/print?share=1");
    try {
      render(
        <BrowserRouter useTransitions={false}>
          <Routes><Route path="/billing/invoice/:id/print" element={<InvoicePrintTally />} /></Routes>
        </BrowserRouter>,
      );
      await waitFor(() => expect(share).toHaveBeenCalledTimes(1), { timeout: 3000 });
      expect(share.mock.calls[0][0]).toEqual(expect.objectContaining({ title: "31", text: WORDS }));
    } finally {
      window.history.pushState({}, "", "/");
    }
  });
});
