/**
 * The Inward Bills form shows a purchase's total as the server will store it (review of G8, I5): its float sum went in
 * as the supplier's printed total, and the difference was stored as a round-off. The total as printed on the bill is
 * its own box now (board 5): read from the bill or typed, its rounding the bill's round-off; blank, the lines' total.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InwardBillAdd from "./InwardBillAdd";

const { created, extract, save, toast } = vi.hoisted(() => {
  const created = { form: null as FormData | null };
  return {
    created,
    extract: vi.fn(),
    toast: vi.fn(),
    save: vi.fn(async (fd: FormData) => { created.form = fd; return { id: 9, invoice_number: "P-15" }; }),
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));
vi.mock("@/hooks/useGstinLookup", () => ({ useGstinLookup: () => ({ status: "idle" }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/hooks/useInwardBills", () => ({
  extractInwardBill: extract, extractInwardCapture: vi.fn(), getCapture: vi.fn(), createInwardBill: save,
}));

// jsdom lays nothing out, so it has no scrollIntoView for the firm picker's option.
Element.prototype.scrollIntoView ??= () => {};

beforeEach(() => {
  created.form = null;
  extract.mockReset();
  save.mockClear();
  toast.mockClear();
});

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

/** Board 5's bill: two lines of ₹2,10,000 at 3%, ₹2,16,300.00 from its lines, the total as read. */
const boardBill = (total_amount: number | null) => ({
  supplier: { name: "JAIPUR BULLION", gstin: "08BBBBB0000B1Z5", address: "", pan: "", mobile: "" },
  invoice_number: "J-9", invoice_date: "2026-10-02", tax_type: "cgst_sgst",
  line_items: [
    { product_name: "Gold Bar 999", hsn_code: "7108", quantity: 10, rate: 15000, gst_tax_rate: 0.03, amount: 154500, unit: "gms" },
    { product_name: "Gold Coin", hsn_code: "7118", quantity: 4, rate: 15000, gst_tax_rate: 0.03, amount: 61800, unit: "gms" },
  ],
  total_amount,
  warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: false },
});

async function aRead(total: number | null) {
  extract.mockResolvedValueOnce(boardBill(total));
  const { container } = render(<MemoryRouter><InwardBillAdd /></MemoryRouter>);
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: "KIRAN GOLD HOUSE" }));
  fireEvent.change(container.querySelector('input[type="file"]')!,
    { target: { files: [new File(["jpeg"], "bill.jpg", { type: "image/jpeg" })] } });
  await screen.findByDisplayValue("J-9");
}

/** A row's figure, found by its label: each label and its figure sit in one row. */
function row(label: string) {
  return within(screen.getByText(label, { selector: "span" }).parentElement!).getAllByText(/₹|—/)[0].textContent;
}

const printed = () => screen.getByLabelText("Total as printed on the bill") as HTMLInputElement;
const pill = () => screen.queryByText("read from the bill");
const saveBill = () => fireEvent.click(screen.getByRole("button", { name: /Save inward bill/ }));

describe("the purchase's total as the server stores it (review of G8, I5)", () => {
  it("works each head to the paisa as the server does", () => {
    // Rs 15 at 3% is Rs 0.45 of tax: CGST its half, 0.225, rounded up, which a float preview made 0.22, and SGST the
    // rest, as every door splits a line's tax (full review of PR 2, R1-S2).
    aLine("1", "15");
    expect([row("CGST"), row("SGST"), row("Worked out from the lines"), row("Saved as the bill's total")])
      .toEqual(["₹0.23", "₹0.22", "₹15.45", "₹15.45"]);
  });

  it("works a 4-decimal weight as typed, as the server books it (re-review of G8, N1)", () => {
    // 85.9255 g at Rs 8,968.66: rounded to the milligram first, the preview said Rs 7,93,760.32 for a line stored at 7,93,755.69.
    aLine("85.9255", "8968.66");
    expect([row("CGST"), row("SGST"), row("Worked out from the lines"), row("Saved as the bill's total")])
      .toEqual(["₹11,559.55", "₹11,559.55", "₹7,93,755.69", "₹7,93,755.69"]);
  });

  it("sends no total of its own, so the server keeps no round-off the supplier didn't print", async () => {
    // A blank box saves the lines' total and sends no total.
    aLine("1", "1000.30");
    expect(printed().value).toBe("");
    expect(screen.queryByText("Round-off, the printed total less the lines")).toBeNull();
    expect(row("Saved as the bill's total")).toBe("₹1,030.31");
    saveBill();
    await vi.waitFor(() => expect(created.form).not.toBeNull());
    expect(created.form!.has("bill_total")).toBe(false);
    expect(JSON.parse(String(created.form!.get("lines")))[0]).toMatchObject({ quantity: "1", rate: "1000.30", gst_tax_rate: 0.03 });
  });
});

describe("the total as printed on the bill (board 5, I5)", () => {
  it("fills the total as printed from the read, marked 'read from the bill'", async () => {
    await aRead(216299.6);
    expect(row("Taxable value (2 lines)")).toBe("₹2,10,000.00");
    expect([row("CGST"), row("SGST")]).toEqual(["₹3,150.00", "₹3,150.00"]);
    expect(printed().value).toBe("2,16,299.60");
    expect(pill()).toBeInTheDocument();
    expect(printed()).toHaveClass("border-primary/55");
  });

  it("shows the round-off as the printed total less the lines, and saves the printed total", async () => {
    await aRead(216299.6);
    expect(row("Worked out from the lines")).toBe("₹2,16,300.00");
    expect(row("Round-off, the printed total less the lines")).toBe("−₹0.40");
    expect(row("Saved as the bill's total")).toBe("₹2,16,299.60");
    saveBill();
    await vi.waitFor(() => expect(created.form).not.toBeNull());
    expect(created.form!.get("bill_total")).toBe("216299.60");
  });

  it("a total typed with commas, spaces or ₹ is sent as digits", async () => {
    aLine("1", "1000.30");
    fireEvent.change(printed(), { target: { value: " ₹ 1, 030.00 " } });
    expect(row("Round-off, the printed total less the lines")).toBe("−₹0.31");
    expect(row("Saved as the bill's total")).toBe("₹1,030.00");
    saveBill();
    await vi.waitFor(() => expect(created.form).not.toBeNull());
    expect(created.form!.get("bill_total")).toBe("1030.00");
  });

  it("typing in the box takes away 'read from the bill'", async () => {
    await aRead(216299.6);
    fireEvent.change(printed(), { target: { value: "2,16,299.50" } });
    expect(pill()).toBeNull();
    expect(printed()).not.toHaveClass("border-primary/55");
    expect(row("Round-off, the printed total less the lines")).toBe("−₹0.50");
    expect(row("Saved as the bill's total")).toBe("₹2,16,299.50");
  });

  it("a read with no total leaves the box blank and the lines' total saved", async () => {
    await aRead(null);
    expect(printed().value).toBe("");
    expect(pill()).toBeNull();
    expect(screen.getByText("Read from the bill; type it if it wasn't. Blank: the lines' total.")).toBeInTheDocument();
    expect(row("Saved as the bill's total")).toBe("₹2,16,300.00");
  });

  it("a read total more than ₹1 from the lines isn't put in the box: the bill's figure and the gap are said, and the lines' total is saved", async () => {
    // As AI import keeps it (A-40): often a TCS line, or a misread weight.
    await aRead(216799.6);
    expect(printed().value).toBe("");
    expect(pill()).toBeNull();
    const note = screen.getByText("The bill shows ₹2,16,799.60, ₹499.60 more than its lines: a TCS line, or a weight or rate misread?");
    expect(note).toHaveClass("text-warning");
    expect(printed()).toHaveAttribute("aria-describedby", note.id);
    expect(screen.queryByText("Round-off, the printed total less the lines")).toBeNull();
    expect(row("Saved as the bill's total")).toBe("₹2,16,300.00");
    saveBill();
    await vi.waitFor(() => expect(created.form).not.toBeNull());
    expect(created.form!.has("bill_total")).toBe(false);
  });

  it("a read total under its lines by more than ₹1 says so too", async () => {
    await aRead(215000);
    expect(printed().value).toBe("");
    expect(screen.getByText("The bill shows ₹2,15,000.00, ₹1,300.00 less than its lines: a weight or rate misread?"))
      .toBeInTheDocument();
  });

  it("a typed total past ₹1 is refused with the server's words", async () => {
    aLine("1", "1000.30");
    fireEvent.change(printed(), { target: { value: "1,040" } });
    // The gap is shown, nothing is claimed as saved: the server refuses it (C-34's ₹1 limit).
    expect(row("Round-off, the printed total less the lines")).toBe("+₹9.69");
    expect(row("Saved as the bill's total")).toBe("—");
    const words = "The bill's total Rs 1040.00 is more than Rs 1 from its lines' Rs 1030.31. Check the lines or the total.";
    save.mockRejectedValueOnce({ response: { status: 400, data: { error: words } } });
    saveBill();
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not save", description: words })));
    expect(save.mock.calls[0][0].get("bill_total")).toBe("1040");
  });

  it("a typed total that isn't a figure saves nothing as the bill's total, and goes to the server as typed", async () => {
    aLine("1", "1000.30");
    fireEvent.change(printed(), { target: { value: "1030.3o" } });
    expect(row("Saved as the bill's total")).toBe("—");
    saveBill();
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0][0].get("bill_total")).toBe("1030.3o");
  });

  it("names a line count of one as one line", () => {
    aLine("1", "15");
    expect(row("Taxable value (1 line)")).toBe("₹15.00");
  });
});
