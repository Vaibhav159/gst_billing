/**
 * Bulk PDF starts from the year picked at the top and follows it, as Reports does (C-07): it opened on the current
 * year whatever was picked. Its ZIP and its merged print are named as the app's other downloads (C-17): the firm, the
 * period and what they hold. The ZIP was "invoices_FY2026-27_September.zip"; the print opened with no name (P1-b).
 */
import { useState, type ReactNode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BulkPDF from "./BulkPDF";

const { data, saved } = vi.hoisted(() => ({
  // The data hooks hold what they fetched in state, so the stand-ins hand back the same objects on every render.
  data: {
    bills: [{
      id: "9", invoiceNumber: "31", invoice_date: "2025-09-15", type: "OUTWARD", businessId: "14", businessName: "KIRAN GOLD HOUSE",
      customerId: "5", customerName: "LOCAL BUYER", total: 10300, items: [], financialYear: "2025-26",
    }],
    businesses: { items: [{ id: "14", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }] },
    customers: { items: [{ id: "5", name: "LOCAL BUYER" }] },
  },
  saved: { years: [] as string[], downloads: [] as string[], titles: [] as string[], files: [] as string[] },
}));
// The ZIP is the real one; what it was given to hold is kept.
vi.mock("@/utils/zipPdfs", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/utils/zipPdfs")>();
  return { ...real, zipPdfs: (files: Parameters<typeof real.zipPdfs>[0]) => { saved.files.push(...files.map((f) => f.name)); return real.zipPdfs(files); } };
});

vi.mock("@react-pdf/renderer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@react-pdf/renderer")>()),
  // Each bill's PDF, made at once.
  BlobProvider: ({ children }: { children: (state: { blob: Blob }) => ReactNode }) =>
    children({ blob: Object.assign(new Blob(["%PDF-1.4"]), { arrayBuffer: async () => new ArrayBuffer(8) }) }),
}));
vi.mock("pdf-lib", () => ({
  PDFDocument: {
    create: async () => ({
      copyPages: async () => [], addPage: () => {}, save: async () => new Uint8Array(),
      setTitle: (title: string) => { saved.titles.push(title); },
    }),
    load: async () => ({ getPageIndices: () => [0] }),
  },
}));
vi.mock("qrcode", () => ({ default: { toDataURL: () => Promise.resolve("data:image/png;base64,AAAA") } }));
vi.mock("@/utils/pdfInvoices", () => ({ fyInvoicesForPdf: (fy: string) => { saved.years.push(fy); return Promise.resolve(data.bills); } }));
vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useBusinesses: () => data.businesses,
  useCustomers: () => data.customers,
}));
vi.mock("@/utils/api", () => ({ default: { post: () => Promise.resolve({}) } }));

beforeEach(() => {
  saved.years = []; saved.downloads = []; saved.titles = []; saved.files = [];
  localStorage.setItem("gst_access_token", "token");
  URL.createObjectURL = vi.fn(() => "blob:bulk");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { saved.downloads.push(this.download); });
  vi.spyOn(window, "open").mockImplementation(() => null);
});
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

/** The page under a top bar whose year can be changed, as AppLayout's is. */
function TopBar() {
  const [selectedFY, setSelectedFY] = useState("2025-26");
  return (
    <>
      <button onClick={() => setSelectedFY("2024-25")}>Pick FY 2024-25 at the top</button>
      <Outlet context={{ selectedFY, setSelectedFY }} />
    </>
  );
}

function renderBulkPDF() {
  render(
    <MemoryRouter initialEntries={["/billing/bulk-pdf"]}>
      <Routes><Route element={<TopBar />}><Route path="/billing/bulk-pdf" element={<BulkPDF />} /></Route></Routes>
    </MemoryRouter>,
  );
}

const pick = (label: string, value: string) => {
  const select = screen.getAllByRole("combobox").find((box) => within(box).queryByText(label)) as HTMLElement;
  fireEvent.change(select, { target: { value } });
};

describe("Bulk PDF's year (P1-b)", () => {
  it("starts from the year picked at the top, and follows it", async () => {
    renderBulkPDF();
    expect(screen.getByDisplayValue("FY 2025-26")).toBeInTheDocument();
    // That year's bills only: starting from today's year and then following fetched a whole other year first (review M-2).
    await waitFor(() => expect(saved.years).toEqual(["2025-26"]));
    fireEvent.click(screen.getByRole("button", { name: "Pick FY 2024-25 at the top" }));
    expect(screen.getByDisplayValue("FY 2024-25")).toBeInTheDocument();
    await waitFor(() => expect(saved.years).toContain("2024-25"));
  });
});

describe("Bulk PDF's file names (P1-b)", () => {
  async function ready() {
    renderBulkPDF();
    pick("KIRAN GOLD HOUSE", "14");
    pick("September", "September");
    await screen.findByText("31");
  }

  it("names the ZIP by the firm, the month and what it holds", async () => {
    await ready();
    fireEvent.click(screen.getByRole("button", { name: /Download 1 PDFs/ }));
    await waitFor(() => expect(saved.downloads).toEqual(["KIRAN-GOLD-HOUSE_Sep-2025_invoice-PDFs.zip"]));
  });

  // As the bill's own download is (the user's pick, 29 Nov): Customer_Number_Firm_Year.
  it("names each PDF in the ZIP for its party, number, firm and year", async () => {
    await ready();
    fireEvent.click(screen.getByRole("button", { name: /Download 1 PDFs/ }));
    await waitFor(() => expect(saved.downloads).toHaveLength(1));
    expect(saved.files).toEqual(["LOCAL-BUYER_31_KIRAN-GOLD-HOUSE_2025-26.pdf"]);
  });

  it("says when the ZIP holds only sales, and names a whole year by its FY", async () => {
    renderBulkPDF();
    pick("Outward (Sales)", "OUTWARD");
    await screen.findByText("31");
    fireEvent.click(screen.getByRole("button", { name: /Download 1 PDFs/ }));
    await waitFor(() => expect(saved.downloads).toEqual(["ALL-FIRMS_FY2025-26_invoice-PDFs-sales.zip"]));
  });

  it("gives the merged print a title", async () => {
    await ready();
    fireEvent.click(screen.getByRole("button", { name: /^Print$/ }));
    await waitFor(() => expect(saved.titles).toEqual(["KIRAN-GOLD-HOUSE_Sep-2025_invoices.pdf"]));
  });
});
