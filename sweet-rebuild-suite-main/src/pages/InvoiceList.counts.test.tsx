/**
 * The invoice list's counts and words (B-37): after deleting 2 of 7 bills the heading and the cards still said 7; the
 * Export menu counted the 50 bills loaded; bulk delete said "cannot be undone" while a single delete said the bill can
 * be restored from the Audit log (it can, by an admin, and only an admin deletes); "1 invoices"; and Avg Invoice
 * divided sales and purchases together by every bill.
 *
 * The data hooks are the real ones, over a server whose rows a delete removes.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";

const { server } = vi.hoisted(() => ({
  server: {
    rows: [] as Array<Record<string, unknown>>, count: null as number | null, statsAsked: 0,
    // The cards' requests, and the bills whose delete the server refuses (a filed month).
    stats: [] as string[], refused: new Set<string>(), deletes: [] as string[],
  },
}));

vi.mock("@/utils/api", () => {
  const sum = (rows: Array<Record<string, unknown>>) => rows.reduce((s, r) => s + Number(r.total_amount), 0);
  return {
    default: {
      get: (url: string) => {
        if (url.startsWith("invoices/stats/")) {
          server.statsAsked += 1;
          server.stats.push(url);
          const sales = server.rows.filter((r) => r.type_of_invoice === "outward");
          const buys = server.rows.filter((r) => r.type_of_invoice === "inward");
          return Promise.resolve({ data: {
            totals: { outward: sum(sales), inward: sum(buys), net: sum(sales) - sum(buys), tax: 0, inward_tax: 0,
              count: server.rows.length, outward_count: sales.length, inward_count: buys.length },
            monthly: [], top_customers: [], top_products: [], recent_invoices: [],
          } });
        }
        if (url.startsWith("invoices/")) {
          return Promise.resolve({ data: { count: server.count ?? server.rows.length, next: null, results: server.rows } });
        }
        return Promise.resolve({ data: { count: 0, next: null, results: [] } });
      },
      delete: (url: string) => {
        server.deletes.push(url);
        if (server.refused.has(url)) {
          return Promise.reject({ response: { status: 400, data: { detail: "10/2026 is filed and locked." } } });
        }
        server.rows = server.rows.filter((r) => `invoices/${r.id}/` !== url);
        return Promise.resolve({ status: 204 });
      },
    },
  };
});
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ role: "admin", isAdmin: true, canDelete: true }) }));

const bill = (id: number, total: number, type = "outward") => ({
  id, invoice_number: `KGH/2026-27/${id}`, invoice_date: "2026-10-05", total_amount: String(total), type_of_invoice: type,
  customer: 7, customer_name: "LOCAL BUYER", business: 14, business_name: "KIRAN GOLD HOUSE", line_item_count: 1,
  total_tax: "0",
});

beforeEach(() => {
  localStorage.setItem("gst_access_token", "test");
  server.rows = [bill(1, 1000), bill(2, 2000), bill(3, 3000), bill(4, 10000, "inward")];
  server.count = null;
  server.statsAsked = 0;
  server.stats = [];
  server.refused = new Set();
  server.deletes = [];
});
afterEach(() => { vi.restoreAllMocks(); localStorage.removeItem("gst_access_token"); });

function renderList() {
  render(
    <MemoryRouter initialEntries={["/billing/invoice/list"]}>
      <Routes>
        <Route element={<Outlet context={{ selectedFY: "2026-27" }} />}>
          <Route path="/billing/invoice/list" element={<InvoiceList />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

const heading = (text: string) => screen.findByText(`${text} · FY 2026-27`);
const card = (label: string) => screen.getByText(label).closest(".stat-card") as HTMLElement;
const row = (number: string) => screen.getByRole("link", { name: number }).closest("tr") as HTMLElement;

describe("InvoiceList's counts (B-37)", () => {
  it("gives the average sale: sales over the number of sales", async () => {
    renderList();
    await heading("4 invoices");
    await waitFor(() => expect(card("Avg Invoice")).toHaveAttribute("title", "₹2,000"));
    expect(card("Avg Invoice")).toHaveTextContent("Across 3 sales");
  });

  it("after a delete, the heading and the cards count one bill fewer", async () => {
    renderList();
    await heading("4 invoices");
    const asked = server.statsAsked;
    fireEvent.keyDown(within(row("KGH/2026-27/1")).getByRole("button", { name: "More actions" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Delete/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await heading("3 invoices");
    await waitFor(() => expect(server.statsAsked).toBeGreaterThan(asked));
    await waitFor(() => expect(card("Avg Invoice")).toHaveAttribute("title", "₹2,500"));
    expect(card("Sales")).toHaveTextContent("2 outward inv.");
  });

  it("after a bulk delete too, which says the bills can be restored, as a single delete does", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderList();
    await heading("4 invoices");
    for (const number of ["KGH/2026-27/1", "KGH/2026-27/2"]) fireEvent.click(within(row(number)).getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /^Delete$/ }));
    expect(confirm).toHaveBeenCalledWith("Delete 2 selected invoices? You can restore them from the Audit log.");
    await heading("2 invoices");
    await waitFor(() => expect(card("Avg Invoice")).toHaveAttribute("title", "₹3,000"));
  });

  it("says 1 invoice, and the Export menu counts every bill the filters match, not the page loaded", async () => {
    server.rows = [bill(1, 1000)];
    renderList();
    await heading("1 invoice");
    server.rows = [bill(1, 1000), bill(2, 2000)];
    server.count = 120;
    fireEvent.change(screen.getByPlaceholderText("Search invoices..."), { target: { value: "KGH" } });
    await heading("120 invoices");
    fireEvent.keyDown(screen.getByTitle("Export the filtered list"), { key: "Enter" });
    expect(await screen.findByText("Export (120 invoices)")).toBeInTheDocument();
  });
});

describe("InvoiceList's counts after a delete (review of B-37, S3)", () => {
  async function deleteFromItsRow(number: string) {
    fireEvent.keyDown(within(row(number)).getByRole("button", { name: "More actions" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Delete/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  }

  it("keeps the count when the server refuses the delete", async () => {
    server.refused.add("invoices/1/");
    renderList();
    await heading("4 invoices");
    await deleteFromItsRow("KGH/2026-27/1");
    await waitFor(() => expect(server.deletes).toEqual(["invoices/1/"]));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText("4 invoices · FY 2026-27")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "KGH/2026-27/1" })).toBeInTheDocument();
  });

  it("asks again for the month dots, which cover the whole year while a month is picked", async () => {
    renderList();
    await heading("4 invoices");
    fireEvent.click(screen.getByRole("button", { name: "Oct" }));
    const wholeYear = () => server.stats.filter((u) => u.includes("start_date=2026-04-01") && u.includes("end_date=2027-03-31")).length;
    await waitFor(() => expect(wholeYear()).toBeGreaterThan(0));
    const before = wholeYear();
    await deleteFromItsRow("KGH/2026-27/1");
    await waitFor(() => expect(wholeYear()).toBeGreaterThan(before));
  });
});
