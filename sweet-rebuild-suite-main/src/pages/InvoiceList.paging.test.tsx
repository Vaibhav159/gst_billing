/**
 * The invoice list's pages after a delete, a sort or a slow answer (review of B-14 and B-37). The data hooks are the
 * real ones, over a server that pages as DRF does: 50 a page, `next` while more remain, and a 404 for a page past the
 * end. A test can hold the server's answers to let them go in another order, or fail the next ones.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceList from "./InvoiceList";

const { server } = vi.hoisted(() => ({
  server: {
    rows: [] as Array<Record<string, unknown>>,
    asked: [] as string[],
    // While on, list answers wait in `held` until a test lets them go.
    hold: false,
    held: [] as Array<{ url: string; go: () => void }>,
    // How many list requests fail before one is answered.
    failNext: 0,
    // While on, a delete waits in `heldDeletes`, not yet made on the server, until a test lets it go.
    holdDeletes: false,
    heldDeletes: [] as Array<() => void>,
  },
}));

vi.mock("@/utils/api", () => {
  const sum = (rows: Array<Record<string, unknown>>) => rows.reduce((s, r) => s + Number(r.total_amount), 0);
  const page = (url: string) => {
    const q = new URL(url, "http://x/api/").searchParams;
    const size = Number(q.get("page_size") || 15);
    const at = Number(q.get("page") || 1);
    const rows = [...server.rows];
    const ordering = q.get("ordering");
    if (ordering === "-total_amount") rows.sort((a, b) => Number(b.total_amount) - Number(a.total_amount) || Number(b.id) - Number(a.id));
    if (ordering === "total_amount") rows.sort((a, b) => Number(a.total_amount) - Number(b.total_amount) || Number(a.id) - Number(b.id));
    if (ordering === "invoice_number") rows.sort((a, b) => Number(a.id) - Number(b.id));
    const pages = Math.max(1, Math.ceil(rows.length / size));
    if (at > pages) return Promise.reject({ response: { status: 404, data: { detail: "Invalid page." } }, message: "404" });
    const next = at < pages ? `http://x/api/invoices/?${new URLSearchParams({ ...Object.fromEntries(q), page: String(at + 1) })}` : null;
    return Promise.resolve({ data: { count: rows.length, next, results: rows.slice((at - 1) * size, at * size) } });
  };
  return {
    default: {
      get: (url: string) => {
        server.asked.push(url);
        if (url.startsWith("invoices/stats/")) {
          const sales = server.rows.filter((r) => r.type_of_invoice === "outward");
          return Promise.resolve({ data: {
            totals: { outward: sum(sales), inward: 0, net: sum(sales), tax: 0, inward_tax: 0,
              count: server.rows.length, outward_count: sales.length, inward_count: 0 },
            monthly: [], top_customers: [], top_products: [], recent_invoices: [],
          } });
        }
        if (url.startsWith("invoices/")) {
          if (server.failNext > 0) { server.failNext -= 1; return Promise.reject(new Error("Network Error")); }
          if (!server.hold) return page(url);
          // Cut when asked for, as a server answers, and delivered when the test lets it go.
          const answer = page(url);
          answer.catch(() => {});
          return new Promise((resolve, reject) => server.held.push({ url, go: () => answer.then(resolve, reject) }));
        }
        return Promise.resolve({ data: { count: 0, next: null, results: [] } });
      },
      delete: (url: string) => {
        const made = () => { server.rows = server.rows.filter((r) => `invoices/${r.id}/` !== url); return { status: 204 }; };
        if (!server.holdDeletes) return Promise.resolve(made());
        return new Promise((resolve) => server.heldDeletes.push(() => resolve(made())));
      },
    },
  };
});
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ role: "admin", isAdmin: true, canDelete: true }) }));

// Bill n is n hundred rupees; bills of one day are listed newest (highest id) first, as the server's own order.
const bill = (id: number, date = "2026-10-05") => ({
  id, invoice_number: `KGH/2026-27/${id}`, invoice_date: date, total_amount: String(id * 100), type_of_invoice: "outward",
  customer: 7, customer_name: "LOCAL BUYER", business: 14, business_name: "KIRAN GOLD HOUSE", line_item_count: 1, total_tax: "0",
});
const bills = (n: number) => Array.from({ length: n }, (_, i) => bill(i + 1));

beforeEach(() => {
  localStorage.setItem("gst_access_token", "test");
  server.asked = [];
  server.hold = false;
  server.held = [];
  server.failNext = 0;
  server.holdDeletes = false;
  server.heldDeletes = [];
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
// By text, not role: working out the names of 150 links at every look made each test take 10 seconds.
const row = (number: string) => screen.getByText(number).closest("tr") as HTMLElement;
const shown = () => screen.queryAllByText(/^KGH\/2026-27\/\d+$/).map((a) => a.textContent);
const loadMore = () => screen.queryByRole("button", { name: /Load More/ });

async function deleteFromItsRow(number: string) {
  fireEvent.keyDown(within(row(number)).getByRole("button", { name: "More actions" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: /Delete/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
}

describe("Load More after a delete (review of B-37, I1)", () => {
  // The next page was cut from the order before the delete: the bill that moved up onto page 1 was never shown.
  it("shows the bill that moved up a page, and every bill once", { timeout: 30000 }, async () => {
    server.rows = bills(52).reverse(); // newest first: 52 … 1, so page 1 is 52 … 3 and #2 is the 51st
    renderList();
    await heading("52 invoices");
    await deleteFromItsRow("KGH/2026-27/52");
    await heading("51 invoices");
    fireEvent.click(loadMore()!);
    await waitFor(() => expect(shown()).toContain("KGH/2026-27/2"));
    expect(shown()).toHaveLength(51);
    expect(new Set(shown()).size).toBe(51);
    expect(loadMore()).toBeNull();
  });

  // Page 2 no longer existed: every press got a 404 and did nothing, and two bills couldn't be reached.
  it("still loads the rest when the page it would have asked for no longer exists", { timeout: 30000 }, async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    server.rows = bills(52).reverse();
    renderList();
    await heading("52 invoices");
    for (const number of ["KGH/2026-27/52", "KGH/2026-27/51"]) fireEvent.click(within(row(number)).getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /^Delete$/ }));
    await heading("50 invoices");
    fireEvent.click(loadMore()!);
    await waitFor(() => expect(shown()).toHaveLength(50));
    expect(shown()).toContain("KGH/2026-27/1");
    expect(loadMore()).toBeNull();
  });
});

describe("A selection across a sort (review of B-14, M1)", () => {
  // A sort reloads the rows now: bill 52 left the first 50, still selected, and Export or Delete acted on it unseen.
  it("drops the bills the new order no longer shows", { timeout: 30000 }, async () => {
    server.rows = bills(52).reverse();
    renderList();
    await heading("52 invoices");
    for (const number of ["KGH/2026-27/52", "KGH/2026-27/40"]) fireEvent.click(within(row(number)).getByRole("checkbox"));
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Amount/ })); // high to low: both still among the first 50
    await waitFor(() => expect(server.asked.some((u) => u.includes("ordering=-total_amount"))).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: /^Amount/ })); // low to high: 52 is past the first 50
    await waitFor(() => expect(shown()[0]).toBe("KGH/2026-27/1"));
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });
});

describe("Answers that arrive out of order (review of B-14, M2)", () => {
  // Amount twice, high to low and then low to high: the older answer came last and its rows stayed.
  it("keeps the rows of the sort picked last", { timeout: 30000 }, async () => {
    server.rows = [bill(1), bill(3), bill(2)];
    renderList();
    await heading("3 invoices");
    server.hold = true;
    fireEvent.click(screen.getByRole("button", { name: /^Amount/ }));
    await waitFor(() => expect(server.held).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: /^Amount/ }));
    await waitFor(() => expect(server.held).toHaveLength(2));
    server.held[1].go();
    await waitFor(() => expect(shown()).toEqual(["KGH/2026-27/1", "KGH/2026-27/2", "KGH/2026-27/3"]));
    server.held[0].go();
    await new Promise((r) => setTimeout(r, 100));
    expect(shown()).toEqual(["KGH/2026-27/1", "KGH/2026-27/2", "KGH/2026-27/3"]);
  });

  // Load More, then a sort before its page came: the old order's page was added to the new rows, twice over.
  it("drops a Load More page asked for before the list changed", { timeout: 30000 }, async () => {
    server.rows = bills(52).reverse();
    renderList();
    await heading("52 invoices");
    server.hold = true;
    fireEvent.click(loadMore()!);
    await waitFor(() => expect(server.held).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: /^Invoice #/ }));
    await waitFor(() => expect(server.held).toHaveLength(2));
    server.held[1].go();
    await waitFor(() => expect(shown()[0]).toBe("KGH/2026-27/1"));
    server.held[0].go();
    await new Promise((r) => setTimeout(r, 100));
    expect(shown()).toHaveLength(50);
    expect(new Set(shown()).size).toBe(50);
  });
});

describe("A sort started while the page-1 reload is on its way (review of B-14, M2)", () => {
  // The reload's answer, come last, would put the old order's rows back over the sorted ones.
  it("keeps the sort's rows", { timeout: 30000 }, async () => {
    server.rows = bills(60).reverse();
    renderList();
    await heading("60 invoices");
    await deleteFromItsRow("KGH/2026-27/60");
    await heading("59 invoices");
    server.hold = true;
    fireEvent.click(loadMore()!); // the reload
    await waitFor(() => expect(server.held).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: /^Invoice #/ }));
    await waitFor(() => expect(server.held).toHaveLength(2));
    const [reload, sort] = server.held;
    sort.go();
    await waitFor(() => expect(shown()[0]).toBe("KGH/2026-27/1"));
    reload.go();
    await new Promise((r) => setTimeout(r, 100));
    expect(shown()).toHaveLength(50);
    expect(shown()[0]).toBe("KGH/2026-27/1");
    expect(loadMore()).toHaveTextContent("Load More (50 of 59)");
  });
});

describe("Day headers while a new order loads (review of B-14, S2)", () => {
  // Amount, then Date: a day header went between nearly every old row until the date-sorted page came.
  it("follow the order the rows on screen came in", { timeout: 30000 }, async () => {
    const headers = () => screen.queryAllByText(/^\d+ invoices?$/);
    // Newest day first, as the server's own order; by Amount the two days alternate.
    server.rows = [bill(4, "2026-10-02"), bill(2, "2026-10-02"), bill(3, "2026-10-01"), bill(1, "2026-10-01")];
    renderList();
    await heading("4 invoices");
    expect(headers().map((h) => h.textContent)).toEqual(["2 invoices", "2 invoices"]);
    fireEvent.click(screen.getByRole("button", { name: /^Amount/ }));
    await waitFor(() => expect(shown()).toEqual(["KGH/2026-27/4", "KGH/2026-27/3", "KGH/2026-27/2", "KGH/2026-27/1"]));
    expect(headers()).toHaveLength(0);
    server.hold = true;
    fireEvent.click(screen.getByRole("button", { name: /^Date/ }));
    await waitFor(() => expect(server.held).toHaveLength(1));
    expect(headers()).toHaveLength(0);
    server.held[0].go();
    await waitFor(() => expect(headers().map((h) => h.textContent)).toEqual(["2 invoices", "2 invoices"]));
  });
});

describe("Load More while a new list is loading (review of B-14, m1)", () => {
  // Pressed while a sort loaded, it added the old order's next page under the sorted rows, some bills twice, and the
  // new order's bills past 50 were out of reach until a reload.
  it("waits for the new list, which then pages on", { timeout: 30000 }, async () => {
    server.rows = bills(60).reverse();
    renderList();
    await heading("60 invoices");
    server.hold = true;
    fireEvent.click(screen.getByRole("button", { name: /^Invoice #/ }));
    await waitFor(() => expect(server.held).toHaveLength(1));
    fireEvent.click(loadMore()!);
    for (const answer of [...server.held]) answer.go();
    await waitFor(() => expect(shown()[0]).toBe("KGH/2026-27/1"));
    for (const answer of server.held.slice(2)) answer.go();
    await new Promise((r) => setTimeout(r, 100));
    expect(shown()).toHaveLength(50);
    expect(new Set(shown()).size).toBe(50);
    expect(loadMore()).toHaveTextContent("Load More (50 of 60)");
  });
});

describe("A delete while the page-1 reload is on its way (review of B-37, S1)", () => {
  // The reload's answer was cut before the second delete, and brought that bill back: the heading said 59 while the
  // server held 58.
  it("doesn't bring the deleted bill back", { timeout: 30000 }, async () => {
    server.rows = bills(60).reverse();
    renderList();
    await heading("60 invoices");
    await deleteFromItsRow("KGH/2026-27/60");
    await heading("59 invoices");
    server.hold = true;
    fireEvent.click(loadMore()!);
    await waitFor(() => expect(server.held).toHaveLength(1));
    await deleteFromItsRow("KGH/2026-27/59");
    await heading("58 invoices");
    server.held[0].go();
    await waitFor(() => expect(shown()).toHaveLength(58));
    expect(shown()).not.toContain("KGH/2026-27/59");
    expect(screen.getByText("58 invoices · FY 2026-27")).toBeInTheDocument();
  });
});

describe("A delete still on its way when the list is sorted (review of B-37, F6)", () => {
  // The sort's answer was cut before the delete reached the server: it counts the bill, and brings it, after the delete
  // is done. Without it counted out, the heading said 60 over 59 bills, and "Load More (49 of 60)".
  it("counts the bills without it, and pages on to every bill once", { timeout: 30000 }, async () => {
    server.rows = bills(60).reverse();
    renderList();
    await heading("60 invoices");
    server.holdDeletes = true;
    await deleteFromItsRow("KGH/2026-27/11");
    await waitFor(() => expect(server.heldDeletes).toHaveLength(1));
    server.hold = true;
    fireEvent.click(screen.getByRole("button", { name: /^Invoice #/ })); // bills 1 to 50, 11 among them
    await waitFor(() => expect(server.held).toHaveLength(1));
    server.heldDeletes[0]();
    await heading("59 invoices");
    server.held[0].go();
    await waitFor(() => expect(shown()[0]).toBe("KGH/2026-27/1"));
    expect(shown()).toHaveLength(49);
    expect(shown()).not.toContain("KGH/2026-27/11");
    expect(screen.getByText("59 invoices · FY 2026-27")).toBeInTheDocument();
    expect(loadMore()).toHaveTextContent("Load More (49 of 59)");
    server.hold = false;
    fireEvent.click(loadMore()!);
    await waitFor(() => expect(shown()).toHaveLength(59));
    expect(new Set(shown()).size).toBe(59);
    expect(loadMore()).toBeNull();
  });
});

describe("Deleting every bill on screen (review of B-37, S2)", () => {
  // It said "No invoices found · Create your first invoice" above "Load More (0 of 30)" while 30 bills remained.
  it("brings the next bills at once", { timeout: 60000 }, async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    server.rows = bills(80).reverse();
    renderList();
    await heading("80 invoices");
    fireEvent.click(within(screen.getAllByRole("columnheader")[0]).getByRole("checkbox")); // every row shown
    expect(screen.getByText("50 selected")).toBeInTheDocument();
    server.hold = true;
    fireEvent.click(screen.getByRole("button", { name: /^Delete$/ }));
    await heading("30 invoices");
    await waitFor(() => expect(server.held).toHaveLength(1)); // asked with no press
    expect(screen.queryByText("No invoices found")).toBeNull();
    expect(screen.getByText("Loading invoices...")).toBeInTheDocument();
    server.held[0].go();
    await waitFor(() => expect(shown()).toHaveLength(30));
    expect(shown()[0]).toBe("KGH/2026-27/30");
    expect(screen.queryByText("No invoices found")).toBeNull();
  });
});

describe("The pages after a page-1 reload (review of B-37, S6)", () => {
  // The reload asked for every row shown and 50 more, here 99, and every later press as many again: up to 1,000 rows
  // a press on a phone.
  it("are whole pages of 50", { timeout: 60000 }, async () => {
    const lastAsk = () => {
      const q = new URL(server.asked.filter((u) => u.startsWith("invoices/?")).at(-1)!, "http://x/api/").searchParams;
      return [q.get("page"), q.get("page_size")];
    };
    server.rows = bills(120).reverse();
    renderList();
    await heading("120 invoices");
    await deleteFromItsRow("KGH/2026-27/120");
    await heading("119 invoices");
    fireEvent.click(loadMore()!);
    await waitFor(() => expect(shown()).toHaveLength(100));
    expect(lastAsk()).toEqual([null, "100"]);
    expect(loadMore()).toHaveTextContent("Load More (100 of 119)");
    // The next press pages on from the reload, not page 1 again.
    fireEvent.click(loadMore()!);
    await waitFor(() => expect(shown()).toHaveLength(119));
    expect(lastAsk()).toEqual(["3", "50"]);
    expect(new Set(shown()).size).toBe(119);
    expect(loadMore()).toBeNull();
  });
});

describe("The grid view when the list didn't load (review of B-37, F1)", () => {
  // It said "No invoices found", with nothing to try again: the table says it couldn't load, with Try again.
  it("says so, with Try again, as the table does", { timeout: 30000 }, async () => {
    server.rows = bills(3).reverse();
    server.failNext = 1;
    renderList();
    fireEvent.click(document.querySelector("svg.lucide-layout-grid")?.closest("button") as HTMLElement);
    expect(await screen.findByText("Couldn't load this data")).toBeInTheDocument();
    expect(screen.queryByText("No invoices found")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(shown()).toEqual(["KGH/2026-27/3", "KGH/2026-27/2", "KGH/2026-27/1"]));
  });
});
