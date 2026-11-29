/**
 * Batch Print's Download gives one ZIP holding each bill as its own PDF, named as each bill's own download is (the
 * owner asked for separate bills, 19 Oct 2026). Print All still makes one document: a printer takes one job.
 */
import { StrictMode, type ReactElement, type ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BatchPrint from "./BatchPrint";
import { Toaster } from "@/components/ui/toaster";

// Each bill's PDF stands in as a blob naming its bill; joining them for Print All is pdf-lib's work, stood in too.
vi.mock("@react-pdf/renderer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@react-pdf/renderer")>()),
  BlobProvider: ({ document, children }: {
    document: ReactElement<{ invoice: { invoiceNumber: string }; customer: Record<string, unknown> }>;
    children: (pdf: { blob: Blob }) => ReactNode;
  }) => {
    printedTo.push(document.props.customer);
    return children({ blob: new Blob([`%PDF bill ${document.props.invoice.invoiceNumber}`], { type: "application/pdf" }) });
  },
}));
const { join, zipping, printedTo, kept, qrTexts, titles, bills } = vi.hoisted(() => ({
  // What each bill's QR code holds.
  qrTexts: [] as string[],
  // The joined print's title, and what a test changes on a bill (its firm, date or type) by its id.
  titles: [] as string[],
  bills: {} as Record<string, Record<string, unknown>>,
  // The buyer each bill's PDF was made out to, and the copy the API gives with each bill.
  printedTo: [] as Record<string, unknown>[],
  kept: { party: null as null | Record<string, string> },
  join: { fails: false },
  zipping: { wait: null as Promise<void> | null, fails: false },
}));
vi.mock("pdf-lib", () => ({
  PDFDocument: {
    create: async () => ({
      copyPages: async () => [], addPage: () => {}, setTitle: (title: string) => { titles.push(title); },
      save: async () => { if (join.fails) throw new Error("join failed"); return new Uint8Array([37, 80, 68, 70]); },
    }),
    load: async () => ({ getPageIndices: () => [] }),
  },
}));
// The ZIP is the real one, unless a test makes it slow or fail.
vi.mock("@/utils/zipPdfs", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/utils/zipPdfs")>();
  return {
    ...real,
    zipPdfs: async (files: Parameters<typeof real.zipPdfs>[0]) => {
      if (zipping.wait) await zipping.wait;
      if (zipping.fails) throw new Error("zip failed");
      return real.zipPdfs(files);
    },
  };
});
vi.mock("qrcode", () => ({
  default: { toDataURL: (text: string) => { qrTexts.push(text); return Promise.resolve("data:image/png;base64,AAAA"); } },
}));

// The data hooks hold what they fetched in state, so the stand-ins hand back the same objects on every render.
const { data } = vi.hoisted(() => ({
  data: {
    businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }, { id: "2", name: "AARAV JEWELLERS", gst_number: "" }], isLoading: false },
    customers: { items: [{ id: "5", name: "LOCAL BUYER" }], isLoading: false },
  },
}));
vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useBusinesses: () => data.businesses,
  useCustomers: () => data.customers,
}));
vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => {
      // A customer not among those loaded is fetched by itself.
      if (url.startsWith("customers/")) return Promise.resolve({ data: { id: 5, name: "LOCAL BUYER", address: "New Road, Surat" } });
      const id = url.match(/^invoices\/(\d+)\/$/)?.[1];
      return Promise.resolve({
        data: {
          id: Number(id), invoice_number: String(Number(id) + 27), invoice_date: "2026-09-14", business: 1, customer: 5,
          type_of_invoice: "outward", total_amount: "18900.00", line_items: [], ...(kept.party ?? {}), ...(bills[id ?? ""] ?? {}),
        },
      });
    },
  },
}));

// What the download link saved: its file name, and the blob behind its address.
const blobs = new Map<string, Blob>();
let saved: { name: string; blob: Blob | undefined } | null = null;

let saves = 0;
beforeEach(() => {
  blobs.clear();
  saved = null;
  saves = 0;
  join.fails = false;
  printedTo.length = 0;
  qrTexts.length = 0;
  kept.party = null;
  titles.length = 0;
  for (const id of Object.keys(bills)) delete bills[id];
  zipping.wait = null;
  zipping.fails = false;
  sessionStorage.setItem("batch_print_ids", JSON.stringify(["1", "2"]));
  URL.createObjectURL = vi.fn((blob: Blob) => {
    const url = `blob:${blobs.size + 1}`;
    blobs.set(url, blob);
    return url;
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    saves += 1;
    saved = { name: this.download, blob: blobs.get(this.href) };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

const read = (blob: Blob) => new Promise<ArrayBuffer>((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as ArrayBuffer);
  reader.readAsArrayBuffer(blob);
});
// Browsers have Blob.arrayBuffer(), which joining the PDFs uses; jsdom doesn't.
if (!Blob.prototype.arrayBuffer) Blob.prototype.arrayBuffer = function (this: Blob) { return read(this); };

describe("BatchPrint's Download", () => {
  it("gives a ZIP with each bill as its own PDF, named for its party, number, firm and year (the user's pick, 29 Nov)", async () => {
    render(<MemoryRouter><BatchPrint /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: /Download/ }));
    await waitFor(() => expect(saved).not.toBeNull());

    expect(saved!.name).toBe("KIRAN-GOLD-HOUSE_14-Sep-2026_invoice-PDFs-sales.zip");
    const zip = await JSZip.loadAsync(await read(saved!.blob!));
    // The party the PDF is made out to: these bills come without a name of their own, so the customer's record.
    expect(Object.keys(zip.files).sort()).toEqual(["LOCAL-BUYER_28_KIRAN-GOLD-HOUSE_2026-27.pdf", "LOCAL-BUYER_29_KIRAN-GOLD-HOUSE_2026-27.pdf"]);
    expect(await zip.file("LOCAL-BUYER_29_KIRAN-GOLD-HOUSE_2026-27.pdf")!.async("string")).toBe("%PDF bill 29");
  });

  it("works under StrictMode, whose mount, unmount and mount again left the page thinking it had closed (review of G8, S5)", async () => {
    render(<StrictMode><MemoryRouter><BatchPrint /></MemoryRouter></StrictMode>);
    // The joined PDF is offered for Print All, and Download is ready again once its ZIP is saved.
    expect(await screen.findByRole("button", { name: /Print All/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Download/ }));
    await waitFor(() => expect(saved?.name).toBe("KIRAN-GOLD-HOUSE_14-Sep-2026_invoice-PDFs-sales.zip"));
    await waitFor(() => expect(screen.getByRole("button", { name: /Download/ })).toBeEnabled());
  });

  it("is offered once every bill's PDF is ready, even when joining them for Print All fails", async () => {
    join.fails = true;
    render(<MemoryRouter><BatchPrint /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: /Download/ }));
    await waitFor(() => expect(saved?.name).toBe("KIRAN-GOLD-HOUSE_14-Sep-2026_invoice-PDFs-sales.zip"));
    expect(screen.queryByRole("button", { name: /Print All/ })).toBeNull();
    expect(screen.getByText(/Download still gives each bill as its own PDF/)).toBeInTheDocument();
  });

  it("saves one ZIP however often it is pressed while one is being made", async () => {
    let finish = () => {};
    zipping.wait = new Promise<void>((resolve) => { finish = resolve; });
    render(<MemoryRouter><BatchPrint /></MemoryRouter>);
    const download = await screen.findByRole("button", { name: /Download/ });
    fireEvent.click(download);
    fireEvent.click(download);
    finish();
    await waitFor(() => expect(saves).toBe(1));
    await new Promise((r) => setTimeout(r, 100));
    expect(saves).toBe(1);
  });

  it("says so when the ZIP can't be made", async () => {
    zipping.fails = true;
    render(<MemoryRouter><BatchPrint /><Toaster /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: /Download/ }));
    expect(await screen.findByText(/Couldn't make the ZIP/)).toBeInTheDocument();
    expect(saves).toBe(0);
  });
});

describe("BatchPrint's buyer (B-27)", () => {
  it("prints each bill's buyer as on the bill", async () => {
    kept.party = { party_name: "LOCAL BUYER", party_address: "Old Bazaar, Jaipur", party_gstin: "", party_state: "RAJASTHAN" };
    render(<MemoryRouter><BatchPrint /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: /Download/ }));
    await waitFor(() => expect(printedTo.length).toBeGreaterThan(0));
    expect(printedTo[0]).toMatchObject({ name: "LOCAL BUYER", address: "Old Bazaar, Jaipur", state_name: "RAJASTHAN" });
    // The ZIP finished, not left running past the test.
    await waitFor(() => expect(saved).not.toBeNull());
  });
});

describe("BatchPrint's buyer when the record isn't loaded (B-27)", () => {
  it("prints the buyer as on the bill over the record it fetched", async () => {
    kept.party = { party_name: "LOCAL BUYER", party_address: "Old Bazaar, Jaipur", party_gstin: "", party_state: "RAJASTHAN" };
    const loaded = data.customers.items;
    data.customers.items = [];
    try {
      render(<MemoryRouter><BatchPrint /></MemoryRouter>);
      fireEvent.click(await screen.findByRole("button", { name: /Download/ }));
      await waitFor(() => expect(printedTo.length).toBeGreaterThan(0));
      expect(printedTo[0]).toMatchObject({ address: "Old Bazaar, Jaipur", state_name: "RAJASTHAN" });
      await waitFor(() => expect(saved).not.toBeNull());
    } finally {
      data.customers.items = loaded;
    }
  });
});

describe("BatchPrint's QR codes (B-40)", () => {
  it("hold what the print page's do: number|GSTIN|date|total", async () => {
    render(<MemoryRouter><BatchPrint /></MemoryRouter>);
    await screen.findByRole("button", { name: /Download/ });
    expect([...qrTexts].sort()).toEqual(["28|08AAGPL3375F1ZO|2026-09-14|18900", "29|08AAGPL3375F1ZO|2026-09-14|18900"]);
  });
});

// Review S-2: the ZIP was "invoices_batch_2.zip" and the joined print opened with no title; they're named as the app's
// other downloads (C-17, P1-b): the firm when the bills are one firm's, the days from the first bill to the last, the kind.
describe("BatchPrint's file names (P1-b, review S-2)", () => {
  it("titles the joined print as its ZIP is named", async () => {
    render(<MemoryRouter><BatchPrint /></MemoryRouter>);
    expect(await screen.findByRole("button", { name: /Print All/ })).toBeInTheDocument();
    // Distinct titles: the test before's join, of the same two bills, may finish once this one has begun.
    expect([...new Set(titles)]).toEqual(["KIRAN-GOLD-HOUSE_14-Sep-2026_invoices-sales.pdf"]);
  });

  it("names a batch of two firms' bills, a sale and a purchase, by all firms and the days they span", async () => {
    // The second bill is the earlier, as the list's newest-first selection hands them over (review S-2): the name still
    // runs from the first day to the last.
    bills["2"] = { business: 2, invoice_date: "2026-09-08", type_of_invoice: "inward" };
    render(<MemoryRouter><BatchPrint /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: /Download/ }));
    await waitFor(() => expect(saved?.name).toBe("ALL-FIRMS_08-Sep-2026_to_14-Sep-2026_invoice-PDFs.zip"));
  });
});
