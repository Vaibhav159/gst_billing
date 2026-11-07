/**
 * The customer page itself, not just pdfInvoices (review of H18).
 *
 * It zipped page 1 of the invoice list (at most 50, no line items) and
 * summed the same page into its cards. These check the page asks for every
 * invoice with its lines, and shows the server's totals.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import CustomerDetail from "./CustomerDetail";
import { customerInvoicesForPdf } from "@/utils/pdfInvoices";

const { everyInvoice, firstPage, zip, toast, partLoads } = vi.hoisted(() => {
  const invoice = (n: number) => ({
    id: String(n), invoiceNumber: String(n), invoice_date: "2026-05-10", customerId: "5", type: "OUTWARD",
    total: 1030, items: [{ productId: "line:1", productName: "Silver", qty: 1, rate: 1000, amount: 1030 }],
  });
  return {
    everyInvoice: Array.from({ length: 55 }, (_, i) => invoice(i + 1)),
    firstPage: Array.from({ length: 50 }, (_, i) => ({ ...invoice(i + 1), items: [] })),
    zip: vi.fn(() => Promise.resolve({ blob: new Blob(["zip"]), written: 55, failed: [] as string[] })),
    toast: vi.fn(),
    partLoads: { fail: false },
  };
});
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
// The ZIP's part of the app loads when it's asked for: a test may make it one that can't load (review I-1).
vi.mock("@/utils/loadPart", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/utils/loadPart")>();
  return { ...real, loadPart: <T,>(load: () => Promise<T>) => (partLoads.fail ? Promise.reject(new real.PartLoadError()) : real.loadPart(load)) };
});

vi.mock("@/hooks/useDataStore", () => ({
  useCustomer: () => ({ item: { id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }, isLoading: false }),
  useCustomers: () => ({ remove: vi.fn() }),
  useBusinesses: () => ({ items: [] }),
  useInvoices: () => ({ items: firstPage, totalCount: 55 }),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: false }) }));
vi.mock("@/utils/api", () => ({
  default: { get: vi.fn(() => Promise.resolve({ data: { outward_total: "56650", inward_total: "0" } })) },
}));
vi.mock("@/utils/pdfInvoices", () => ({ customerInvoicesForPdf: vi.fn(() => Promise.resolve(everyInvoice)) }));
vi.mock("@/utils/generateBulkPDF", () => ({ generateBulkPDFZip: zip }));

describe("CustomerDetail (H18)", () => {
  it("shows the server's totals and zips every invoice with its lines", async () => {
    Object.assign(window.URL, { createObjectURL: vi.fn(() => "blob:zip"), revokeObjectURL: vi.fn() });
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });  // jsdom can't download
    render(
      <MemoryRouter initialEntries={["/billing/customer/5"]}>
        <Routes><Route path="/billing/customer/:id" element={<CustomerDetail />} /></Routes>
      </MemoryRouter>,
    );
    // 55 invoices of Rs 1,030; the first page's 50 would say Rs 51,500.
    await waitFor(() => expect(screen.getAllByTitle(/56,650/).length).toBeGreaterThan(0));
    expect(screen.getByTitle("55 invoices")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Download All PDFs/ }));
    await waitFor(() => expect(zip).toHaveBeenCalled());
    const zipped = (zip.mock.calls[0] as unknown[])[0] as typeof everyInvoice;
    expect(zipped).toHaveLength(55);
    expect(zipped.every((inv) => inv.items.length > 0)).toBe(true);
    // Named as the app's other downloads (P1-b, review S-2): it was "LOCAL_BUYER_invoices.zip".
    await waitFor(() => expect(saved).toEqual(["LOCAL-BUYER_All-years_invoice-PDFs.zip"]));
  });
});

// Review I-1: the customer page's ZIP loads its PDF part when it's asked for; one that couldn't load said only "Could
// not generate PDFs.", and pressing again failed the same way until the page was reloaded.
describe("CustomerDetail's Download All when its part can't load (review I-1)", () => {
  it("says to reload the page, and zips nothing", async () => {
    zip.mockClear();
    vi.mocked(customerInvoicesForPdf).mockClear();
    partLoads.fail = true;
    try {
      render(
        <MemoryRouter initialEntries={["/billing/customer/5"]}>
          <Routes><Route path="/billing/customer/:id" element={<CustomerDetail />} /></Routes>
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTitle("55 invoices")).toBeInTheDocument());
      fireEvent.click(screen.getByRole("button", { name: /Download All PDFs/ }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
        title: "Download Failed", variant: "destructive",
        description: "Couldn't load part of the app (no connection, or it was just updated). Reload the page, then try again.",
      })));
      expect(zip).not.toHaveBeenCalled();
      // The part loads before any work (review M-2): a failure didn't first read every bill with its lines.
      expect(customerInvoicesForPdf).not.toHaveBeenCalled();
    } finally {
      partLoads.fail = false;
    }
  });
});
