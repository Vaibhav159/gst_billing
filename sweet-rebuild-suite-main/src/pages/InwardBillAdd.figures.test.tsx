/**
 * Add Inward Bill's figures as typed (breaker walkthrough): a quantity of -1 was booked with negative tax, cutting the
 * purchase's credit, and a 0 as a ₹0 line, with nothing said (W-12).
 */
import { fireEvent, screen } from "@testing-library/react";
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

  it("saves the smallest weight a line keeps", async () => {
    typed(["0.001", "6000"]);
    saveBill();
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    expect(JSON.parse(String(save.mock.calls[0][0].get("lines")))[0]).toMatchObject({ quantity: "0.001", rate: "6000" });
  });
});
