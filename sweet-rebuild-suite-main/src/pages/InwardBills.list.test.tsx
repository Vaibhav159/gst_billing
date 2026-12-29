/**
 * The Inward Bills register's loose ends (C-38): no totals for the bills shown, date boxes with no labels, Capture
 * floating mid-header, and an empty row spanning 8 of the 9 columns. The totals are the server's, over every filtered
 * bill, not the page of 15.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InwardBills from "./InwardBills";
import { renderRoutes } from "@/test/renderRoutes";

const { get, register, phone } = vi.hoisted(() => {
  const register = {
    data: {
      count: 12, next: "http://testserver/api/inward-bills/?page=2", previous: null,
      results: [{
        id: 447, invoice_number: "DSM/25-26/0418", invoice_date: "2026-09-12", total_amount: "741600.000", round_off: "0",
        payment_mode: "bank", business: 1, business_name: "KIRAN GOLD HOUSE", business_gstin: "08AAGPL3375F1ZO", customer: 3,
        supplier: { id: 3, name: "SHAH BULLION", gst_number: "08BBBBB0000B1Z5" }, is_igst_applicable: false,
        taxable: "720000.00", cgst: "10800.00", sgst: "10800.00", igst: "0.00", has_file: false, source_preview_url: null,
        created_at: "",
      }],
      totals: { count: 12, taxable: "1842300.00", cgst: "27634.50", sgst: "27634.50", igst: "0.00", total: "1897569.00" },
    } as Record<string, unknown>,
  };
  return {
    register,
    phone: { on: false },
    get: vi.fn((url: string) => Promise.resolve(url === "inward-captures/" ? { data: { results: [], count: 0 } } : register)),
  };
});

vi.mock("@/utils/api", () => ({ default: { get } }));
vi.mock("@/hooks/useDataStore", () => ({ useBusinesses: () => ({ items: [] }) }));
// An editor's register: Capture and Add are for those who record purchases (C-32).
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: false, canCreate: true }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));

const empty = { count: 0, next: null, previous: null, results: [],
  totals: { count: 0, taxable: "0.00", cgst: "0.00", sgst: "0.00", igst: "0.00", total: "0.00" } };
let filled: Record<string, unknown>;
beforeEach(() => { filled = register.data; });
afterEach(() => {
  register.data = filled;
  phone.on = false;
  get.mockClear();
});

const Layout = () => <Outlet context={{ selectedFY: "2026-27", setSelectedFY: () => {} }} />;
const open = () => renderRoutes([{ element: <Layout />, children: [{ path: "/billing/inward-bills", element: <InwardBills /> }] }],
  ["/billing/inward-bills"]);
const TOTALS = ["12 bills", "Taxable ₹18,42,300.00", "CGST ₹27,634.50", "SGST ₹27,634.50", "IGST ₹0.00", "Total ₹18,97,569.00"];

describe("the Inward Bills register (C-38)", () => {
  it("totals the filtered bills under the table, as the server counts every page of them", async () => {
    open();
    const line = await screen.findByLabelText("Totals of the bills shown");
    expect(within(line).getAllByText(/./).map((s) => s.textContent)).toEqual(TOTALS);
  });

  it("labels the date boxes From and To, and asks the server for those dates", async () => {
    open();
    const from = screen.getByLabelText("From");
    expect(from).toHaveAttribute("type", "date");
    fireEvent.change(from, { target: { value: "2026-09-01" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-09-30" } });
    await waitFor(() => expect(get).toHaveBeenCalledWith("inward-bills/",
      { params: expect.objectContaining({ date_from: "2026-09-01", date_to: "2026-09-30" }) }));
  });

  it("puts Capture beside Add Inward Bill, in one group apart from the title", () => {
    open();
    const group = screen.getByRole("button", { name: /Capture/ }).parentElement!;
    expect(group).toBe(screen.getByRole("button", { name: /Add Inward Bill/ }).parentElement);
    // The three spread across the header (justify-between) left Capture floating mid-way.
    expect(group).not.toContainElement(screen.getByRole("heading", { name: /Inward Bills/ }));
  });

  it("spans the empty row across all nine columns, with no totals line", async () => {
    register.data = empty;
    open();
    const cell = (await screen.findByText(/No inward bills yet/)).closest("td")!;
    expect(screen.getAllByRole("columnheader")).toHaveLength(9);
    expect(cell).toHaveAttribute("colspan", "9");
    expect(screen.queryByLabelText("Totals of the bills shown")).toBeNull();
  });

  it("shows no totals while the bills load, nor when they fail (round-2 review S-2, C15)", async () => {
    open();
    await screen.findByLabelText("Totals of the bills shown");
    // The next answer waits, then fails: the last filter's totals stay in the page's hands meanwhile.
    let fail!: (e: unknown) => void;
    get.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-09-01" } });
    await waitFor(() => expect(get).toHaveBeenLastCalledWith("inward-bills/",
      { params: expect.objectContaining({ date_from: "2026-09-01" }) }));
    expect(screen.queryByLabelText("Totals of the bills shown")).toBeNull();
    fail({ response: { data: { error: "Could not reach the server." } } });
    expect(await screen.findByText("Could not reach the server.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Totals of the bills shown")).toBeNull();
  });

  it("totals the bills on a phone too, under the cards", async () => {
    phone.on = true;
    open();
    const line = await screen.findByLabelText("Totals of the bills shown");
    expect(within(line).getAllByText(/./).map((s) => s.textContent)).toEqual(TOTALS);
  });

  it("starts the From and To boxes at one x on a phone, and draws the totals lighter, as board 7 (round-2 review S-4)", async () => {
    phone.on = true;
    open();
    // One width for both words: "From" and "To" put the boxes 15 px apart.
    const words = ["From", "To"].map((name) => screen.getByLabelText(name).previousElementSibling!);
    expect(words.map((w) => w.textContent)).toEqual(["From", "To"]);
    for (const w of words) expect(w).toHaveClass("w-9", "shrink-0", "sm:w-auto");
    // Board 7: the line's figures in #c9c7c2, not the labels' grey; the total in full white.
    const line = await screen.findByLabelText("Totals of the bills shown");
    expect(line).toHaveClass("text-foreground/80");
    expect(line).not.toHaveClass("text-muted-foreground");
    expect(within(line).getByText(/^Total /)).toHaveClass("font-semibold", "text-foreground");
  });
});

describe("the empty register's words (NEW 7 of the audit rerun)", () => {
  // A search that found nothing said "No inward bills yet. Click Add Inward Bill to record one."
  const emptyWords = () => screen.findByText(/^No inward bills/);
  const search = (q: string) => fireEvent.change(screen.getByPlaceholderText("Search supplier or invoice #…"), { target: { value: q } });

  it("says a search found nothing, not that there are no bills yet", async () => {
    open();
    await screen.findByLabelText("Totals of the bills shown");
    register.data = empty;
    search("ZAVERI");
    await waitFor(() => expect(get).toHaveBeenLastCalledWith("inward-bills/", { params: expect.objectContaining({ q: "ZAVERI" }) }));
    const words = await emptyWords();
    expect(words).toHaveTextContent(/^No inward bills match your search\.$/);
    expect(words.closest("td")).toHaveAttribute("colspan", "9");
  });

  it("says so on a phone too", async () => {
    phone.on = true;
    open();
    await screen.findByLabelText("Totals of the bills shown");
    register.data = empty;
    search("ZAVERI");
    await waitFor(() => expect(get).toHaveBeenLastCalledWith("inward-bills/", { params: expect.objectContaining({ q: "ZAVERI" }) }));
    expect(await emptyWords()).toHaveTextContent(/^No inward bills match your search\.$/);
  });

  it("says the dates found nothing when only From or To is set", async () => {
    open();
    await screen.findByLabelText("Totals of the bills shown");
    register.data = empty;
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-11-01" } });
    await waitFor(() => expect(get).toHaveBeenLastCalledWith("inward-bills/", { params: expect.objectContaining({ date_from: "2026-11-01" }) }));
    expect(await emptyWords()).toHaveTextContent(/^No inward bills match these filters\.$/);
  });

  it("keeps today's words for a register that is really empty", async () => {
    register.data = empty;
    open();
    expect(await emptyWords()).toHaveTextContent(/^No inward bills yet\. Click Add Inward Bill to record one\.$/);
  });

  it("keeps them on a phone too", async () => {
    phone.on = true;
    register.data = empty;
    open();
    expect(await emptyWords()).toHaveTextContent(/^No inward bills yet\. Tap Add Inward Bill to record one\.$/);
  });
});
