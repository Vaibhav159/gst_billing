/**
 * The Inward Bills form shows a purchase's total as the server will store it, and sends no total of its own (review
 * of G8, I5): its float sum went in as the supplier's printed total, and the difference was stored as a round-off.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import InwardBillAdd from "./InwardBillAdd";

const created = vi.hoisted(() => ({ form: null as FormData | null }));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));
vi.mock("@/hooks/useGstinLookup", () => ({ useGstinLookup: () => ({ status: "idle" }) }));
vi.mock("@/hooks/useInwardBills", () => ({
  extractInwardBill: vi.fn(), extractInwardCapture: vi.fn(), getCapture: vi.fn(),
  createInwardBill: vi.fn(async (fd: FormData) => { created.form = fd; return { id: 9, invoice_number: "P-15" }; }),
}));

// jsdom lays nothing out, so it has no scrollIntoView for the firm picker's option.
Element.prototype.scrollIntoView ??= () => {};

function field(label: string) {
  return screen.getByText(label).parentElement!.querySelector("input")!;
}

function aLine(qty: string, rate: string) {
  render(<MemoryRouter><InwardBillAdd /></MemoryRouter>);
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: "KIRAN GOLD HOUSE" }));
  fireEvent.click(screen.getByRole("button", { name: /Enter details manually/ }));
  fireEvent.change(field("Supplier GSTIN"), { target: { value: "08BBBBB0000B1Z5" } });
  fireEvent.change(field("Invoice #"), { target: { value: "P-15" } });
  fireEvent.change(document.querySelector('input[type="date"]')!, { target: { value: "2026-10-20" } });
  fireEvent.change(screen.getByPlaceholderText("Qty"), { target: { value: qty } });
  fireEvent.change(screen.getByPlaceholderText("Rate"), { target: { value: rate } });
  fireEvent.change(screen.getByLabelText("GST rate"), { target: { value: "3" } });
}

function row(label: string) {
  return within(screen.getByText(label, { selector: "span" }).parentElement!).getAllByText(/₹/)[0].textContent;
}

describe("the purchase's total as the server stores it (review of G8, I5)", () => {
  it("works each head to the paisa as the server does", () => {
    // Rs 15 at 3% is Rs 0.225 a head: the server books 0.23 each, a float preview said 0.22.
    aLine("1", "15");
    expect([row("CGST"), row("SGST"), row("Total")]).toEqual(["₹0.23", "₹0.23", "₹15.46"]);
  });

  it("works a 4-decimal weight as typed, as the server books it (re-review of G8, N1)", () => {
    // 85.9255 g at Rs 8,968.66: rounded to the milligram first, the preview said Rs 7,93,760.32 for a line stored at 7,93,755.69.
    aLine("85.9255", "8968.66");
    expect([row("CGST"), row("SGST"), row("Total")]).toEqual(["₹11,559.55", "₹11,559.55", "₹7,93,755.69"]);
  });

  it("sends no total of its own, so the server keeps no round-off the supplier didn't print", async () => {
    aLine("1", "1000.30");
    fireEvent.click(screen.getByRole("button", { name: /Save inward bill/ }));
    await vi.waitFor(() => expect(created.form).not.toBeNull());
    expect(created.form!.has("bill_total")).toBe(false);
    expect(JSON.parse(String(created.form!.get("lines")))[0]).toMatchObject({ quantity: "1", rate: "1000.30", gst_tax_rate: 0.03 });
  });
});
