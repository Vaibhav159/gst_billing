/**
 * The customer statement (C-07, C-08, C-28). It called every bill "receivable", paid ones included: the app keeps no
 * payments, so it now says what was billed, not what is owed. It took its dates from today's year, not the year
 * picked at the top, and found its customer only among the first 1,000 loaded.
 */
import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import CustomerStatement from "./CustomerStatement";

const { asked, pdfs, firms, data } = vi.hoisted(() => ({
  asked: [] as string[], pdfs: [] as string[], firms: [] as unknown[],
  data: {
    // The data hooks hold what they fetched in state, so the stand-ins hand back the same objects on every render.
    businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }, { id: "2", name: "AARAV JEWELLERS", gst_number: "" }] },
    // Two sales paid by bank, in FY 2025-26, both from KIRAN GOLD HOUSE; a test may add another firm's.
    bills: [
      { id: "1", invoiceNumber: "5", invoice_date: "2025-06-10", customerId: "5", businessId: "1", type: "OUTWARD", total: 300000, paymentMode: "bank" },
      { id: "2", invoiceNumber: "49", invoice_date: "2025-09-10", customerId: "5", businessId: "1", type: "OUTWARD", total: 447606.71, paymentMode: "bank" },
    ] as Record<string, unknown>[],
  },
}));

vi.mock("@/utils/generateStatementPDF", () => ({
  downloadStatementPDF: (opts: { firm?: unknown }, name: string) => { pdfs.push(name); firms.push(opts.firm); },
}));

// The party's credit notes (C-30): none here.
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(async () => ({ data: { count: 0, next: null, results: [] } })) } }));

vi.mock("@/hooks/useDataStore", () => ({
  // Not among the customers loaded: the statement asks for it by id.
  useCustomers: () => ({ items: [] }),
  useCustomer: (id?: string) => {
    asked.push(String(id));
    return { item: { id: "5", name: "MEHTA BULLION CO", gst_number: "08AAAAA0000A1Z5", address: "Jaipur" }, isLoading: false, error: null };
  },
  useBusinesses: () => data.businesses,
  fetchAllInvoices: () => Promise.resolve(data.bills),
}));

const twoSales = data.bills;
afterEach(() => { data.bills = twoSales; pdfs.length = 0; firms.length = 0; });

function renderStatement(selectedFY = "2025-26") {
  render(
    <MemoryRouter initialEntries={["/billing/customer/5/statement"]}>
      <Routes>
        <Route element={<Outlet context={{ selectedFY }} />}>
          <Route path="/billing/customer/:id/statement" element={<CustomerStatement />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe("CustomerStatement", () => {
  it("finds its customer by id, beyond the first 1,000 loaded (C-28)", async () => {
    renderStatement();
    expect((await screen.findAllByText("MEHTA BULLION CO")).length).toBeGreaterThan(0);
    expect(asked).toContain("5");
  });

  it("covers the year picked at the top (C-07)", async () => {
    renderStatement("2025-26");
    expect(await screen.findByDisplayValue("2025-04-01")).toBeInTheDocument();
    expect(screen.getByDisplayValue("2026-03-31")).toBeInTheDocument();
    expect(await screen.findByText("Transactions (2)")).toBeInTheDocument();
  });

  it("says what was billed, not that paid bills are owed (C-08)", async () => {
    renderStatement();
    await screen.findByText("Transactions (2)");
    expect(screen.queryByText(/receivable|payable/)).toBeNull();
    expect(screen.queryByText(/ Dr$| Cr$|^Dr$|^Cr$/)).toBeNull();
    const tile = screen.getByText("Net billed").closest("div") as HTMLElement;
    expect(within(tile).getByText("₹7.48L")).toBeInTheDocument();
    expect(screen.getByText(/The app keeps no payments/)).toBeInTheDocument();
  });
});

describe("CustomerStatement and the year at the top (C-07)", () => {
  it("starts again on the year picked", async () => {
    function Layout() {
      const [fy, setFy] = useState("2026-27");
      return <><button onClick={() => setFy("2025-26")}>FY 2025-26</button><Outlet context={{ selectedFY: fy }} /></>;
    }
    render(
      <MemoryRouter initialEntries={["/billing/customer/5/statement"]}>
        <Routes><Route element={<Layout />}><Route path="/billing/customer/:id/statement" element={<CustomerStatement />} /></Route></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByDisplayValue("2026-04-01")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "FY 2025-26" }));
    expect(await screen.findByDisplayValue("2025-04-01")).toBeInTheDocument();
  });
});

describe("CustomerStatement's PDF (C-17)", () => {
  it("names the customer, the period and what it is", async () => {
    renderStatement("2025-26");
    await screen.findByText("Transactions (2)");
    fireEvent.click(screen.getByRole("button", { name: /PDF/ }));
    expect(pdfs).toEqual(["MEHTA-BULLION-CO_FY2025-26_statement.pdf"]);
  });

  it("shows each bill and the running total to the paisa, as the PDF does (B-28)", async () => {
    renderStatement();
    await screen.findByText("Transactions (2)");
    const row = screen.getAllByRole("row").find((r) => within(r).queryByText("49"))!;
    expect(within(row).getByText("₹4,47,606.71")).toBeInTheDocument();
    expect(within(row).getByText("₹7,47,606.71")).toBeInTheDocument();
    // Sale or Purchase, as the PDF says (review of G6), not OUTWARD.
    expect(within(row).getByText("Sale")).toBeInTheDocument();
    expect(within(row).queryByText("OUTWARD")).toBeNull();
  });
});

// C-29: the screen's heading is app chrome, hidden in print, so the page printed with no title, customer or firm; the
// PDF named no firm; and a customer of one firm opened on "All".
describe("CustomerStatement's firm (C-29)", () => {
  // A sale from another firm, AARAV JEWELLERS, which has no GSTIN on file.
  const twoFirms = () => { data.bills = [...twoSales, { ...twoSales[0], id: "3", invoiceNumber: "A-1", businessId: "2", total: 1000 }]; };
  const printedHeader = async () => (await screen.findByText("Statement · MEHTA BULLION CO")).parentElement as HTMLElement;

  it("opens on the one firm whose bills the customer has", async () => {
    renderStatement();
    await screen.findByText("Transactions (2)");
    // The bills show a moment before the page picks its firm.
    expect(await screen.findByDisplayValue("KIRAN GOLD HOUSE")).toBeInTheDocument();
  });

  it("opens on all firms for a customer with bills from two", async () => {
    twoFirms();
    renderStatement();
    await screen.findByText("Transactions (3)");
    expect(screen.getByDisplayValue("All")).toBeInTheDocument();
  });

  it("prints a header with the customer, the firm and its GSTIN, and the period, and only in print", async () => {
    renderStatement("2025-26");
    await screen.findByText("Transactions (2)");
    await screen.findByDisplayValue("KIRAN GOLD HOUSE");
    const header = await printedHeader();
    expect(header).toHaveClass("hidden", "print:block");
    expect([...header.children].map((line) => line.textContent)).toEqual([
      "Statement · MEHTA BULLION CO", "From KIRAN GOLD HOUSE · GSTIN 08AAGPL3375F1ZO", "1 Apr 2025 to 31 Mar 2026"]);
    // The screen's heading is as it was, and stays out of the printout.
    expect(screen.getByRole("heading", { name: "Statement" }).closest(".print\\:hidden")).not.toBeNull();
  });

  it("prints All firms when the statement holds every firm's bills, and a firm's name without a GSTIN it hasn't got", async () => {
    twoFirms();
    renderStatement("2025-26");
    await screen.findByText("Transactions (3)");
    expect((await printedHeader()).children[1]).toHaveTextContent(/^All firms$/);
    fireEvent.change(screen.getByDisplayValue("All"), { target: { value: "2" } });
    expect((await printedHeader()).children[1]).toHaveTextContent(/^From AARAV JEWELLERS$/);
  });

  it("goes back to the year's firm when the filters are reset", async () => {
    // KIRAN's two sales this year, and an AARAV bill last year: this year's statement opens on KIRAN (review S-4).
    data.bills = [...twoSales, { ...twoSales[0], id: "3", invoiceNumber: "A-1", businessId: "2", invoice_date: "2024-06-10", total: 1000 }];
    renderStatement("2025-26");
    await screen.findByDisplayValue("KIRAN GOLD HOUSE");
    // AARAV has no bills this year, so the page offers to reset.
    fireEvent.change(screen.getByDisplayValue("KIRAN GOLD HOUSE"), { target: { value: "2" } });
    fireEvent.click((await screen.findAllByRole("button", { name: "Reset filters" }))[0]);
    expect(screen.getByDisplayValue("KIRAN GOLD HOUSE")).toBeInTheDocument();
    expect(screen.getByDisplayValue("2025-04-01")).toBeInTheDocument();
  });

  it("gives the PDF the firm it is from, or none for every firm's bills", async () => {
    twoFirms();
    renderStatement("2025-26");
    await screen.findByText("Transactions (3)");
    fireEvent.click(screen.getByRole("button", { name: /PDF/ }));
    fireEvent.change(screen.getByDisplayValue("All"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: /PDF/ }));
    expect(firms).toEqual([null, { name: "KIRAN GOLD HOUSE", gstin: "08AAGPL3375F1ZO" }]);
  });
});
