/**
 * The statement's firm (C-29), beyond CustomerStatement.test.tsx (review M-1, adopted from the reviewer's round-2
 * probe): the phone layout's print header and Reset, a customer with no bills, one firm's sales and purchases, two
 * firms in other years, and a firm picked while the bills are still coming. jsdom is 1024 px wide, so the phone
 * layout is asked for. The last block is the reviewer's round-3 probe of the year at the top (review S-4).
 */
import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import CustomerStatement from "@/pages/CustomerStatement";

const { data, firms, mobile } = vi.hoisted(() => ({
  firms: [] as unknown[],
  mobile: { on: false },
  data: {
    businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }, { id: "2", name: "AARAV JEWELLERS", gst_number: "" }] },
    bills: [] as Record<string, unknown>[],
    // When set, the bills come only once the test lets them.
    gate: null as null | Promise<void>,
  },
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => mobile.on }));
vi.mock("@/utils/generateStatementPDF", () => ({
  downloadStatementPDF: (opts: { firm?: unknown }) => { firms.push(opts.firm); },
}));
// The party's credit notes (C-30): none here.
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(async () => ({ data: { count: 0, next: null, results: [] } })) } }));

vi.mock("@/hooks/useDataStore", () => ({
  useCustomers: () => ({ items: [] }),
  useCustomer: () => ({ item: { id: "5", name: "MEHTA BULLION CO", gst_number: "", address: "" }, isLoading: false, error: null }),
  useBusinesses: () => data.businesses,
  fetchAllInvoices: async () => { if (data.gate) await data.gate; return data.bills; },
}));

const bill = (id: string, businessId: string, date: string, type = "OUTWARD") =>
  ({ id, invoiceNumber: id, invoice_date: date, customerId: "5", businessId, type, total: 1000, paymentMode: "" });

afterEach(() => { data.bills = []; data.gate = null; mobile.on = false; firms.length = 0; });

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
// The page under a top bar whose year can be changed, as AppLayout's is.
function renderWithYears(start: string) {
  function TopBar() {
    const [fy, setFy] = useState(start);
    return <>{["2023-24", "2024-25", "2025-26"].map((y) => <button key={y} onClick={() => setFy(y)}>{`FY ${y}`}</button>)}<Outlet context={{ selectedFY: fy }} /></>;
  }
  render(
    <MemoryRouter initialEntries={["/billing/customer/5/statement"]}>
      <Routes><Route element={<TopBar />}><Route path="/billing/customer/:id/statement" element={<CustomerStatement />} /></Route></Routes>
    </MemoryRouter>,
  );
}
const firmLine = async () => [...((await screen.findByText("Statement · MEHTA BULLION CO")).parentElement as HTMLElement).children][1].textContent;
// The bills show a moment before the page picks its firm, so both are waited for.
const opened = async (firm: string, count: number) => {
  expect(await screen.findByDisplayValue(firm)).toBeInTheDocument();
  expect(await screen.findByText(`Transactions (${count})`)).toBeInTheDocument();
};
const pick = (from: string, to: string) => fireEvent.change(screen.getByDisplayValue(from), { target: { value: to } });
// KIRAN GOLD HOUSE's sale this year (FY 2025-26), AARAV JEWELLERS' last year (review S-4).
const twoYears = () => [bill("1", "1", "2025-06-10"), bill("2", "2", "2024-06-10")];
const header = async () => (await screen.findByText("Statement · MEHTA BULLION CO")).parentElement as HTMLElement;
const lines = async () => [...(await header()).children].map((p) => p.textContent);

describe("C-29 on a phone (review M-1)", () => {
  it("prints the same header in the phone layout", async () => {
    mobile.on = true;
    data.bills = [bill("1", "1", "2025-06-10")];
    renderStatement();
    await opened("KIRAN GOLD HOUSE", 1);
    expect(await lines()).toEqual(["Statement · MEHTA BULLION CO", "From KIRAN GOLD HOUSE · GSTIN 08AAGPL3375F1ZO", "1 Apr 2025 to 31 Mar 2026"]);
    expect(await header()).toHaveClass("hidden", "print:block");
  });

  it("goes back to the year's firm when Reset filters is pressed on a phone", async () => {
    mobile.on = true;
    data.bills = twoYears();
    renderStatement("2025-26");
    await screen.findByDisplayValue("KIRAN GOLD HOUSE");
    fireEvent.change(screen.getByDisplayValue("KIRAN GOLD HOUSE"), { target: { value: "2" } });
    fireEvent.click((await screen.findAllByRole("button", { name: "Reset filters" }))[0]);
    expect(screen.getByDisplayValue("KIRAN GOLD HOUSE")).toBeInTheDocument();
    expect(screen.getByDisplayValue("2025-04-01")).toBeInTheDocument();
  });
});

describe("the statement's default firm (C-29, P2-1, review M-1)", () => {
  it("stays on All for a customer with no bills, and prints All firms", async () => {
    renderStatement();
    await screen.findAllByText("No invoices in this period");
    expect(screen.getByDisplayValue("All")).toBeInTheDocument();
    expect((await lines())[1]).toBe("All firms");
  });

  it("opens on the firm for one firm's sales and purchases alike", async () => {
    data.bills = [bill("1", "1", "2025-06-10"), bill("2", "1", "2025-07-10", "INWARD")];
    renderStatement();
    await opened("KIRAN GOLD HOUSE", 2);
  });

  // Review S-4: the default read every year's bills, so this year's statement, every bill on it KIRAN's, opened on All
  // and printed "All firms".
  it("opens this year's statement on the firm of this year's bills, whatever another year holds", async () => {
    data.bills = twoYears();
    renderStatement("2025-26");
    await opened("KIRAN GOLD HOUSE", 1);
    expect((await lines())[1]).toBe("From KIRAN GOLD HOUSE · GSTIN 08AAGPL3375F1ZO");
  });

  it("checks the firm again when the year at the top changes", async () => {
    data.bills = twoYears();
    renderWithYears("2025-26");
    await screen.findByDisplayValue("KIRAN GOLD HOUSE");
    fireEvent.click(screen.getByRole("button", { name: "FY 2024-25" }));
    expect(await screen.findByDisplayValue("AARAV JEWELLERS")).toBeInTheDocument();
    expect((await lines())[1]).toBe("From AARAV JEWELLERS");
  });

  it("keeps a firm picked by hand when the year at the top changes", async () => {
    data.bills = twoYears();
    renderWithYears("2025-26");
    await screen.findByDisplayValue("KIRAN GOLD HOUSE");
    fireEvent.change(screen.getByDisplayValue("KIRAN GOLD HOUSE"), { target: { value: "all" } });
    fireEvent.click(screen.getByRole("button", { name: "FY 2024-25" }));
    await screen.findByDisplayValue("2024-04-01");
    expect(screen.getByDisplayValue("All")).toBeInTheDocument();
  });

  it("keeps a firm picked while the bills were still coming", async () => {
    let open = () => {};
    data.gate = new Promise<void>((resolve) => { open = resolve; });
    data.bills = [bill("1", "1", "2025-06-10")];
    renderStatement();
    await screen.findByDisplayValue("All");
    fireEvent.change(screen.getByDisplayValue("All"), { target: { value: "2" } });
    await act(async () => { open(); await data.gate; });
    await screen.findAllByText("No invoices in this period");
    expect(screen.getByDisplayValue("AARAV JEWELLERS")).toBeInTheDocument();
  });

  it("gives the PDF the firm without a GSTIN as a name only", async () => {
    data.bills = [bill("1", "2", "2025-06-10")];
    renderStatement();
    await opened("AARAV JEWELLERS", 1);
    fireEvent.click(screen.getByRole("button", { name: /PDF/ }));
    expect(firms).toEqual([{ name: "AARAV JEWELLERS", gstin: undefined }]);
  });
});

// Reviewer's round-3 probe (review S-4): Reset re-arms the year's check, the year's first and last days, and dates
// edited by hand.
describe("the opening firm and the year at the top (C-29, review S-4, round 3)", () => {
  it("checks again on a year change after Reset undid a pick made by hand", async () => {
    data.bills = twoYears();
    renderWithYears("2025-26");
    await screen.findByDisplayValue("KIRAN GOLD HOUSE");
    pick("KIRAN GOLD HOUSE", "2");
    fireEvent.click((await screen.findAllByRole("button", { name: "Reset filters" }))[0]);
    expect(screen.getByDisplayValue("KIRAN GOLD HOUSE")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "FY 2024-25" }));
    expect(await screen.findByDisplayValue("AARAV JEWELLERS")).toBeInTheDocument();
  });

  it("counts a bill on the year's first day and one on its last", async () => {
    data.bills = [bill("1", "1", "2025-04-01"), bill("2", "2", "2026-03-31"), bill("3", "2", "2025-03-31"), bill("4", "2", "2026-04-01")];
    renderWithYears("2025-26");
    await screen.findByText("Transactions (2)");
    // KIRAN on 1 Apr 2025 and AARAV on 31 Mar 2026: two firms, so All.
    expect(screen.getByDisplayValue("All")).toBeInTheDocument();
  });

  it("opens on the firm when its only bill of the year is on 31 March", async () => {
    data.bills = [bill("1", "1", "2026-03-31"), bill("2", "2", "2025-03-31")];
    renderWithYears("2025-26");
    await opened("KIRAN GOLD HOUSE", 1);
  });

  it("keeps the firm when the dates are edited by hand, and the header and the PDF say the firm whose bills show", async () => {
    data.bills = twoYears();
    renderWithYears("2025-26");
    await screen.findByDisplayValue("KIRAN GOLD HOUSE");
    fireEvent.change(screen.getByDisplayValue("2025-04-01"), { target: { value: "2024-04-01" } });
    await screen.findByDisplayValue("2024-04-01");
    expect(screen.getByDisplayValue("KIRAN GOLD HOUSE")).toBeInTheDocument();
    expect(screen.getByText("Transactions (1)")).toBeInTheDocument();
    expect(await firmLine()).toBe("From KIRAN GOLD HOUSE · GSTIN 08AAGPL3375F1ZO");
    fireEvent.click(screen.getByRole("button", { name: /PDF/ }));
    expect(firms).toEqual([{ name: "KIRAN GOLD HOUSE", gstin: "08AAGPL3375F1ZO" }]);
  });
});
