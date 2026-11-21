/**
 * The audit rerun's O-1, on the Excel and CSV import's review: two firms on file share a sheet's GSTIN (a book doubled
 * by a restore before the fix, or a branch kept under one registration). The review ticked the first firm of it,
 * where the server booked the newest; now both take the one the sheet names, else neither, and the review says why.
 */
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const GSTIN = "08VRHFA2322D1ZI";
const { store } = vi.hoisted(() => ({
  store: {
    businesses: { items: [{ id: "6", name: "KIRAN GOLD HOUSE PVT LTD", gst_number: "08VRHFA2322D1ZI" },
                          { id: "10", name: "KIRAN GOLD HOUSE", gst_number: "08VRHFA2322D1ZI" }] },
    customers: { items: [{ id: "5", name: "ANIL GUPTA" }], refetch: () => {} },
    invoices: { items: [], refetch: () => {} },
  },
}));
vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useBusinesses: () => store.businesses,
  useCustomers: () => store.customers,
  useInvoices: () => store.invoices,
  fetchAllInvoices: vi.fn(async () => []),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }), toast: vi.fn() }));
vi.mock("@/utils/api", () => ({ default: { post: vi.fn() } }));

import ImportReview from "./ImportReview";

const bill = (invoiceNumber: string, firmName: string) => ({
  firmName, firmGSTIN: GSTIN, invoiceNumber, invoice_date: "2026-05-10", customerName: "ANIL GUPTA", customerGST: "",
  type: "OUTWARD",
  items: [{ productName: "Gold", hsn: "711319", gstRate: 3, qty: 1, rate: 10000, unit: "", amount: 10300, cgst: 150,
            sgst: 150, igst: 0 }],
  subtotal: 10000, totalCGST: 150, totalSGST: 150, totalIGST: 0, total: 10300, totalFromSheet: true,
});

const rowOf = (text: string) => screen.getAllByRole("row").find((r) => within(r).queryByText(text))!;

describe("a sheet whose GSTIN two firms share", () => {
  it("is the firm it names, else \"No Business\", saying why", async () => {
    render(<MemoryRouter initialEntries={[{ pathname: "/billing/import/review",
                                            state: { parsedInvoices: [bill("401", "KIRAN GOLD HOUSE"), bill("402", "KIRAN JEWELLERS")] } }]}>
      <ImportReview />
    </MemoryRouter>);
    expect(await within(await screen.findByRole("row", { name: /401/ })).findByLabelText("Firm matched")).toBeInTheDocument();
    const row = rowOf("402");
    expect(within(row).getByText("No Business")).toBeInTheDocument();
    expect(within(row).getAllByTitle(`Two firms have GSTIN ${GSTIN} (KIRAN GOLD HOUSE PVT LTD, KIRAN GOLD HOUSE), and this `
      + "sheet names neither: pick its firm before you upload it.").length).toBeGreaterThan(0);
  });
});
