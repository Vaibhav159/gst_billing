/**
 * Reading a supplier's bill on Inward Bills (P2-G4): every failure, a busy reader or an unreadable photo alike, said
 * "Couldn't auto-read this file" (A-29); and every line read was put in grams (A-15).
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InwardBillAdd from "./InwardBillAdd";

const { created, extract, toast } = vi.hoisted(() => ({
  created: { form: null as FormData | null },
  extract: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));
vi.mock("@/hooks/useGstinLookup", () => ({ useGstinLookup: () => ({ status: "idle" }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/hooks/useInwardBills", () => ({
  extractInwardBill: extract, extractInwardCapture: vi.fn(), getCapture: vi.fn(),
  createInwardBill: vi.fn(async (fd: FormData) => { created.form = fd; return { id: 9, invoice_number: "J-7" }; }),
}));

// jsdom lays nothing out, so it has no scrollIntoView for the firm picker's option.
Element.prototype.scrollIntoView ??= () => {};

const read = (over: object = {}) => ({
  supplier: { name: "JAIPUR BULLION", gstin: "08BBBBB0000B1ZT", address: "", pan: "", mobile: "" },
  invoice_number: "J-7", invoice_date: "2026-09-02", tax_type: "cgst_sgst",
  line_items: [{ product_name: "Cut & Polished Diamonds", hsn_code: "710239", quantity: 1.5, rate: 50000,
                 gst_tax_rate: 0.0025, amount: 75187.5, unit: "ct" }],
  warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: false },
  ...over,
});

function upload() {
  const { container } = render(<MemoryRouter><InwardBillAdd /></MemoryRouter>);
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: "KIRAN GOLD HOUSE" }));
  fireEvent.change(container.querySelector('input[type="file"]')!,
    { target: { files: [new File(["jpeg"], "bill.jpg", { type: "image/jpeg" })] } });
}

beforeEach(() => {
  extract.mockReset();
  toast.mockClear();
  created.form = null;
});

describe("reading a supplier's bill on Inward Bills", () => {
  it("says why a read failed, and reads it again when asked (A-29)", async () => {
    extract.mockResolvedValueOnce(read({ warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: true },
                                         reason: "The bill reader is busy. Try again in a minute.", line_items: [] }))
      .mockResolvedValueOnce(read());
    upload();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Couldn't read this bill",
      description: "The bill reader is busy. Try again in a minute. Fill the details in by hand, or read it again." })));
    const { action } = toast.mock.calls.find(([t]) => t.title === "Couldn't read this bill")![0];
    render(action);
    fireEvent.click(screen.getByRole("button", { name: "Read again" }));
    await waitFor(() => expect(extract).toHaveBeenCalledTimes(2));
    expect(await screen.findByDisplayValue("J-7")).toBeInTheDocument();
  });

  it("keeps a line's unit as read, not grams (A-15)", async () => {
    extract.mockResolvedValueOnce(read());
    upload();
    await screen.findByDisplayValue("J-7");
    fireEvent.click(screen.getByRole("button", { name: /Save inward bill/ }));
    await waitFor(() => expect(created.form).not.toBeNull());
    expect(JSON.parse(String(created.form!.get("lines")))[0].unit).toBe("ct");
  });
});

describe("a capture's read and the file box (review of P2-G4, M-8: W20, W23)", () => {
  it("reads a capture again from its 'Read again' after a read that failed (A-29)", async () => {
    // Its twin, the upload's, is tested above; a capture has no file box to pick it from again.
    const hooks = await import("@/hooks/useInwardBills");
    vi.mocked(hooks.getCapture).mockResolvedValue({ id: 5, status: "new", business: 1, business_name: "KIRAN GOLD HOUSE",
      supplier_hint: "", note: "", image_url: "/media/captures/5.jpg", invoice: null, created_at: "2026-10-02T10:00:00Z" });
    const failed = read({ warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: true },
                          reason: "The bill reader is busy. Try again in a minute.", line_items: [] });
    vi.mocked(hooks.extractInwardCapture)
      .mockResolvedValueOnce(failed as Awaited<ReturnType<typeof hooks.extractInwardCapture>>)
      .mockResolvedValueOnce(read() as Awaited<ReturnType<typeof hooks.extractInwardCapture>>);
    render(<MemoryRouter initialEntries={["/billing/inward-bills/add?capture=5"]}><InwardBillAdd /></MemoryRouter>);
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't read this bill" })));
    const { action } = toast.mock.calls.find(([t]) => t.title === "Couldn't read this bill")![0];
    render(action);
    fireEvent.click(screen.getByRole("button", { name: "Read again" }));
    await waitFor(() => expect(hooks.extractInwardCapture).toHaveBeenCalledTimes(2));
    expect(await screen.findByDisplayValue("J-7")).toBeInTheDocument();
  });

  it("offers WebP photos in its file box, as the server reads them (A-33)", () => {
    const { container } = render(<MemoryRouter><InwardBillAdd /></MemoryRouter>);
    expect(container.querySelector('input[type="file"]')!.getAttribute("accept")).toContain("image/webp");
  });
});
