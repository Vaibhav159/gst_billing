/**
 * A failed read's "Read again" vanished with its toast after the toasts' 5 seconds, while the reason it gave said "Try
 * again in a minute" (A-29; review of P2-G4, I-2). With the real toasts: it stays until it is used or closed.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import InwardBillAdd from "./InwardBillAdd";
import { Toaster } from "@/components/ui/toaster";

const { extract } = vi.hoisted(() => ({ extract: vi.fn() }));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));
vi.mock("@/hooks/useGstinLookup", () => ({ useGstinLookup: () => ({ status: "idle" }) }));
vi.mock("@/hooks/useInwardBills", () => ({
  extractInwardBill: extract, extractInwardCapture: vi.fn(), getCapture: vi.fn(), createInwardBill: vi.fn(),
}));

// jsdom lays nothing out, so it has no scrollIntoView for the firm picker's option.
Element.prototype.scrollIntoView ??= () => {};

afterEach(() => vi.useRealTimers());

describe("a failed read's toast (A-29)", () => {
  it("keeps 'Read again' until it is used: a minute on, as the reader says, it is still there", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
    extract.mockResolvedValueOnce({
      supplier: { name: "", gstin: "", address: "", pan: "", mobile: "" }, invoice_number: "", invoice_date: "",
      line_items: [], total_amount: null, tax_type: "cgst_sgst", reason: "The bill reader is busy. Try again in a minute.",
      warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: true },
    });
    const { container } = render(<MemoryRouter><InwardBillAdd /><Toaster /></MemoryRouter>);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    fireEvent.click(screen.getByRole("option", { name: "KIRAN GOLD HOUSE" }));
    fireEvent.change(container.querySelector('input[type="file"]')!,
      { target: { files: [new File(["jpeg"], "bill.jpg", { type: "image/jpeg" })] } });
    expect(await screen.findByRole("button", { name: "Read again" })).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(65_000); });
    expect(screen.getByRole("button", { name: "Read again" })).toBeInTheDocument();
    expect(screen.getByText("Couldn't read this bill")).toBeInTheDocument();
  });
});
