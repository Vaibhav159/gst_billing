/**
 * A failed read's "Read again" vanished with its toast after the toasts' 5 seconds, while the reason it gave said "Try
 * again in a minute" (A-29; review of P2-G4, I-2). With the real toasts: it stays until it is used or closed.
 */
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import InwardBillAdd from "./InwardBillAdd";
import { Toaster } from "@/components/ui/toaster";
import { useToast } from "@/hooks/use-toast";
import { renderAt, renderRoutes } from "@/test/renderRoutes";

const { extract, extractCapture, getCapture } = vi.hoisted(() => ({ extract: vi.fn(), extractCapture: vi.fn(), getCapture: vi.fn() }));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));
vi.mock("@/hooks/useGstinLookup", () => ({ useGstinLookup: () => ({ status: "idle" }) }));
vi.mock("@/hooks/useInwardBills", () => ({
  extractInwardBill: extract, extractInwardCapture: extractCapture, getCapture, createInwardBill: vi.fn(),
}));

// jsdom lays nothing out, so it has no scrollIntoView for the firm picker's option.
Element.prototype.scrollIntoView ??= () => {};

afterEach(() => {
  vi.useRealTimers();
  extract.mockReset();
  extractCapture.mockReset();
  getCapture.mockReset();
  // The app's toasts are one store for the whole app: one left open would show in the next test.
  const { result } = renderHook(() => useToast());
  act(() => result.current.dismiss());
});

const busy = {
  supplier: { name: "", gstin: "", address: "", pan: "", mobile: "" }, invoice_number: "", invoice_date: "",
  line_items: [], total_amount: null, tax_type: "cgst_sgst", reason: "The bill reader is busy. Try again in a minute.",
  retry: true, warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: true },
};
const good = {
  ...busy, supplier: { name: "JAIPUR BULLION", gstin: "08BBBBB0000B1ZT", address: "", pan: "", mobile: "" },
  invoice_number: "J-7", invoice_date: "2026-09-02", reason: undefined,
  line_items: [{ product_name: "Gold Bar", hsn_code: "710813", quantity: 10, rate: 21000, gst_tax_rate: 0.03, amount: 216300, unit: "gms" }],
  warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: false },
};

/** Add Inward Bill and the register it goes back to, with the app's real toasts; the firm picked. */
function opened(at = "/billing/inward-bills/add") {
  const view = renderRoutes([{ element: <><Outlet /><Toaster /></>, children: [
    { path: "/billing/inward-bills/add", element: <InwardBillAdd /> },
    { path: "/billing/inward-bills", element: <p>The register</p> },
  ] }], [at]);
  const pick = (name: string) => fireEvent.change(view.container.querySelector('input[type="file"]')!,
    { target: { files: [new File(["jpeg"], name, { type: "image/jpeg" })] } });
  return { ...view, pick };
}
const pickFirm = () => {
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: "KIRAN GOLD HOUSE" }));
};

describe("a failed read's toast goes with what it was for (R2-M2)", () => {
  it("goes when its page goes: back on the register there is no 'Read again' to spend a read for a page that's gone", async () => {
    extract.mockResolvedValue(busy);
    const { pick } = opened();
    pickFirm();
    pick("bill.jpg");
    expect(await screen.findByRole("button", { name: "Read again" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("The register")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Read again" })).toBeNull());
    expect(screen.queryByText("Couldn't read this bill")).toBeNull();
    expect(extract).toHaveBeenCalledTimes(1);
  });

  it("goes once another photo is read, so its 'Read again' can't put the first photo back over the form", async () => {
    extract.mockResolvedValueOnce(busy).mockResolvedValueOnce(good);
    const { pick } = opened();
    pickFirm();
    pick("first.jpg");
    expect(await screen.findByRole("button", { name: "Read again" })).toBeInTheDocument();
    pick("second.jpg");
    await screen.findByDisplayValue("J-7");
    await waitFor(() => expect(screen.queryByText("Couldn't read this bill")).toBeNull());
  });

  it("a capture's read that fails once its page is left says nothing (G5c's concern 3)", async () => {
    let fail = () => {};
    getCapture.mockResolvedValue({ id: 4, status: "pending", business: 1, business_name: "KIRAN GOLD HOUSE", supplier_hint: "",
      note: "", image_url: "/media/c.jpg", invoice: null });
    extractCapture.mockReturnValue(new Promise((_, reject) => { fail = () => reject({ response: { status: 500, data: {} } }); }));
    const view = opened("/billing/inward-bills/add?capture=4");
    await waitFor(() => expect(extractCapture).toHaveBeenCalled());
    view.unmount();
    render(<MemoryRouter><Toaster /></MemoryRouter>);
    await act(async () => fail());
    expect(screen.queryByText("Couldn't read this bill")).toBeNull();
  });
});

describe("a failed read's toast (A-29)", () => {
  it("keeps 'Read again' until it is used: a minute on, as the reader says, it is still there", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
    extract.mockResolvedValueOnce({
      supplier: { name: "", gstin: "", address: "", pan: "", mobile: "" }, invoice_number: "", invoice_date: "",
      line_items: [], total_amount: null, tax_type: "cgst_sgst", reason: "The bill reader is busy. Try again in a minute.",
      warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: true },
    });
    const { container } = renderAt("/billing/inward-bills/add", <><InwardBillAdd /><Toaster /></>);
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
