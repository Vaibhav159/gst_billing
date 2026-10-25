/**
 * The customer statement (C-07, C-08, C-28). It called every bill "receivable", paid ones included: the app keeps no
 * payments, so it now says what was billed, not what is owed. It took its dates from today's year, not the year
 * picked at the top, and found its customer only among the first 1,000 loaded.
 */
import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import CustomerStatement from "./CustomerStatement";

const { asked, pdfs } = vi.hoisted(() => ({ asked: [] as string[], pdfs: [] as string[] }));

vi.mock("@/utils/generateStatementPDF", () => ({
  downloadStatementPDF: (_opts: unknown, name: string) => { pdfs.push(name); },
}));

vi.mock("@/hooks/useDataStore", () => ({
  // Not among the customers loaded: the statement asks for it by id.
  useCustomers: () => ({ items: [] }),
  useCustomer: (id?: string) => {
    asked.push(String(id));
    return { item: { id: "5", name: "MEHTA BULLION CO", gst_number: "08AAAAA0000A1Z5", address: "Jaipur" }, isLoading: false, error: null };
  },
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE" }] }),
  // Two sales paid by bank, in FY 2025-26.
  fetchAllInvoices: () => Promise.resolve([
    { id: "1", invoiceNumber: "5", invoice_date: "2025-06-10", customerId: "5", businessId: "1", type: "OUTWARD", total: 300000, paymentMode: "bank" },
    { id: "2", invoiceNumber: "49", invoice_date: "2025-09-10", customerId: "5", businessId: "1", type: "OUTWARD", total: 447606.71, paymentMode: "bank" },
  ]),
}));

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
