/**
 * Add Inward Bill's figures as typed (breaker walkthrough): a quantity of -1 was booked with negative tax, cutting the
 * purchase's credit, and a 0 as a ₹0 line, with nothing said (W-12). A pasted "1,23,456.50" was read as 1, the preview
 * saying ₹2.06 until Save refused it, where the bill form reads it rightly (W-15).
 */
import { fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InwardBillAdd from "./InwardBillAdd";
import { renderAt } from "@/test/renderRoutes";

const { save, toast } = vi.hoisted(() => ({
  toast: vi.fn(),
  save: vi.fn(async (_fd: FormData) => ({ id: 9, invoice_number: "P-15" })),
}));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));
vi.mock("@/hooks/useGstinLookup", () => ({ useGstinLookup: () => ({ status: "idle" }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/hooks/useInwardBills", () => ({
  extractInwardBill: vi.fn(), extractInwardCapture: vi.fn(), getCapture: vi.fn(), createInwardBill: save,
}));

// jsdom lays nothing out, so it has no scrollIntoView for the firm picker's option.
Element.prototype.scrollIntoView ??= () => {};

beforeEach(() => {
  save.mockClear();
  toast.mockClear();
});

const field = (label: string) => screen.getByText(label).parentElement!.querySelector("input")!;
const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } });

/** A purchase typed by hand, its lines' quantities and rates as given, each at 3%. */
function typed(...lines: Array<[string, string]>) {
  renderAt("/billing/inward-bills/add", <InwardBillAdd />);
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: "KIRAN GOLD HOUSE" }));
  fireEvent.click(screen.getByRole("button", { name: /Enter details manually/ }));
  type(field("Supplier GSTIN"), "08BBBBB0000B1Z5");
  type(field("Invoice #"), "P-15");
  type(document.querySelector('input[type="date"]')!, "2026-10-20");
  lines.forEach(([qty, rate], i) => {
    if (i) fireEvent.click(screen.getByRole("button", { name: /Add line/ }));
    type(screen.getAllByPlaceholderText("Qty")[i], qty);
    type(screen.getAllByPlaceholderText("Rate")[i], rate);
    type(screen.getAllByLabelText("GST rate")[i], "3");
  });
}
const saveBill = () => fireEvent.click(screen.getByRole("button", { name: /Save inward bill/ }));

describe("a quantity of 0 or less (W-12)", () => {
  it("refuses a negative quantity before Save, naming the line", async () => {
    typed(["2", "7622"], ["-1", "7622"]);
    saveBill();
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Check the quantity", description: "Line 2: the quantity must be more than 0.", variant: "destructive" })));
    expect(save).not.toHaveBeenCalled();
  });

  it("refuses a zero or blank quantity, each line named", async () => {
    typed(["0", "7622"], ["1", "7622"], ["", "100"]);
    saveBill();
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Check the quantity", description: "Line 1, 3: the quantity must be more than 0." })));
    expect(save).not.toHaveBeenCalled();
  });

  // The walkthrough re-check's WK-6: "0.0004", a slip for 0.4, was stored as 0.000 beside its ₹40. The line keeps 3
  // decimals, so a quantity that is 0 at three is refused as W-12's 0 is.
  it("refuses a quantity that is 0 at three decimals", async () => {
    typed(["0.0004", "100000"], ["1e-5", "100"], ["0.0005", "100"]);
    saveBill();
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Check the quantity", description: "Line 1, 2, 3: the quantity must be more than 0." })));
    expect(save).not.toHaveBeenCalled();
  });

  it("saves the smallest weight a line keeps", async () => {
    typed(["0.001", "6000"]);
    saveBill();
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    expect(JSON.parse(String(save.mock.calls[0][0].get("lines")))[0]).toMatchObject({ quantity: "0.001", rate: "6000" });
  });
});

// W-12's twin: a negative rate gave negative tax, as its quantity did; a rate of 0 is a free item, no tax.
describe("a rate below 0 (W-12's twin)", () => {
  it("refuses a negative rate before Save, naming the line", async () => {
    typed(["1", "7622"], ["2", "-100"]);
    saveBill();
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Check the rate", description: "Line 2: the rate can't be less than 0.", variant: "destructive" })));
    expect(save).not.toHaveBeenCalled();
  });

  it("saves a rate of 0, a free item", async () => {
    typed(["1", "7622"], ["2", "0"]);
    saveBill();
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    expect(JSON.parse(String(save.mock.calls[0][0].get("lines")))[1]).toMatchObject({ quantity: "2", rate: "0" });
  });
});

/** A row's figure, found by its label. */
const row = (label: string) => within(screen.getByText(label, { selector: "span" }).parentElement!).getAllByText(/₹|—/)[0].textContent;

describe("a figure pasted with its commas (W-15)", () => {
  it("is read as the bill form reads it: the Indian grouping, and the international", async () => {
    // ₹1,23,456.50 at 3%: ₹3,703.70 of tax, half up from 3,703.695.
    typed(["1", "1,23,456.50"], ["1,000", "1.5"]);
    expect(screen.getAllByText("Line total")[0].parentElement).toHaveTextContent("₹1,23,457");
    expect([row("Taxable value (2 lines)"), row("CGST"), row("SGST"), row("Worked out from the lines")])
      .toEqual(["₹1,24,956.50", "₹1,874.35", "₹1,874.35", "₹1,28,705.20"]);
    expect(row("Saved as the bill's total")).toBe("₹1,28,705.20");
    // Sent as figures, as the total as printed is: the server refused "1,23,456.50" as no number.
    saveBill();
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    expect(JSON.parse(String(save.mock.calls[0][0].get("lines"))).map((l: { quantity: string; rate: string }) => [l.quantity, l.rate]))
      .toEqual([["1", "123456.50"], ["1000", "1.5"]]);
  });

  it("a comma that groups nothing is no figure, as on the bill form, and goes to the server as typed", async () => {
    typed(["10,5", "100"]);
    expect(row("Worked out from the lines")).toBe("₹0.00");
    saveBill();
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    expect(JSON.parse(String(save.mock.calls[0][0].get("lines")))[0]).toMatchObject({ quantity: "10,5" });
  });
});
