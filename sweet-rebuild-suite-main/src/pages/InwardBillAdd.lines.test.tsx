/**
 * Typing a purchase's lines by hand on Inward Bills (C-43, D-08). A line had no Unit box: every line typed in went in
 * grams, a carat of diamonds too, while the bill form offers gms, ct, pcs and the rest. And on a tablet or laptop a
 * line was one row in a 896 px page: "Gold Ornaments 22K Hallmarked" needs 202 px and had 129 at 768 px, 158 at 1280.
 * jsdom lays nothing out, so the layout's test checks the classes; the session measures the page in a browser.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { itemUnits } from "@/utils/mockData";
import InwardBillAdd from "./InwardBillAdd";

const { created, extract } = vi.hoisted(() => ({ created: { form: null as FormData | null }, extract: vi.fn() }));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));
vi.mock("@/hooks/useGstinLookup", () => ({ useGstinLookup: () => ({ status: "idle" }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }), toast: vi.fn() }));
vi.mock("@/hooks/useInwardBills", () => ({
  extractInwardBill: extract, extractInwardCapture: vi.fn(), getCapture: vi.fn(),
  createInwardBill: vi.fn(async (fd: FormData) => { created.form = fd; return { id: 9, invoice_number: "J-7" }; }),
}));

// jsdom lays nothing out, so it has no scrollIntoView for the firm picker's option.
Element.prototype.scrollIntoView ??= () => {};

beforeEach(() => {
  extract.mockReset();
  created.form = null;
});

function open() {
  const view = renderAt("/billing/inward-bills/add", <InwardBillAdd />);
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: "KIRAN GOLD HOUSE" }));
  return view;
}

const units = () => screen.getAllByRole("combobox", { name: "Unit" }) as HTMLSelectElement[];
const offered = (select: HTMLSelectElement) => Array.from(select.options).map((o) => o.value);

async function save() {
  fireEvent.click(screen.getByRole("button", { name: /Save inward bill/ }));
  await waitFor(() => expect(created.form).not.toBeNull());
  return JSON.parse(String(created.form!.get("lines"))).map((l: { unit: string }) => l.unit);
}

describe("a purchase's lines typed by hand (C-43)", () => {
  it("each line has a Unit box offering the bill form's units, grams to start, and saves the one picked", async () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: /Enter details manually/ }));
    fireEvent.change(screen.getByText("Invoice #").parentElement!.querySelector("input")!, { target: { value: "J-7" } });
    fireEvent.change(screen.getByLabelText("Invoice date"), { target: { value: "2026-09-02" } });
    fireEvent.click(screen.getByRole("button", { name: /Add line/ }));
    expect(units()).toHaveLength(2);
    expect(offered(units()[0])).toEqual(itemUnits);
    expect(units().map((u) => u.value)).toEqual(["gms", "gms"]);
    fireEvent.change(units()[1], { target: { value: "ct" } });
    // Each line needs a quantity since PR 2's W-12 (a 0 is refused before Save).
    for (const qty of screen.getAllByPlaceholderText("Qty")) fireEvent.change(qty, { target: { value: "1" } });
    expect(await save()).toEqual(["gms", "ct"]);
  });

  it("a line read from a photo keeps the unit it was read with, one the list hasn't too", async () => {
    extract.mockResolvedValueOnce({
      supplier: { name: "JAIPUR BULLION", gstin: "08BBBBB0000B1ZT", address: "", pan: "", mobile: "" },
      invoice_number: "J-7", invoice_date: "2026-09-02", tax_type: "cgst_sgst",
      line_items: [
        { product_name: "Cut & Polished Diamonds", hsn_code: "710239", quantity: 1.5, rate: 50000, gst_tax_rate: 0.0025, unit: "ct" },
        { product_name: "Ruby", hsn_code: "710391", quantity: 12, rate: 900, gst_tax_rate: 0.03, unit: "ratti" },
      ],
      warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: false },
    });
    const { container } = open();
    fireEvent.change(container.querySelector('input[type="file"]')!,
      { target: { files: [new File(["jpeg"], "bill.jpg", { type: "image/jpeg" })] } });
    await screen.findByDisplayValue("J-7");
    expect(units().map((u) => u.value)).toEqual(["ct", "ratti"]);
    expect(offered(units()[1])).toEqual(["ratti", ...itemUnits]);
    expect(offered(units()[0])).toEqual(itemUnits);
    expect(await save()).toEqual(["ct", "ratti"]);
  });
});

describe("a purchase's lines on a tablet and a laptop (D-08)", () => {
  /** The tracks of a grid class at a breakpoint, e.g. "sm:" for sm:grid-cols-[a_b_c]. */
  const tracks = (el: Element, at: string) =>
    Array.from(el.classList).find((c) => c.startsWith(`${at}grid-cols-[`))?.slice(`${at}grid-cols-[`.length, -1).split("_");

  it("puts the product on its own row below lg, the numbers under it, and the whole line in one row from lg", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: /Enter details manually/ }));
    const product = screen.getByPlaceholderText("Product").parentElement!;
    const line = product.parentElement!;
    expect(product).toHaveClass("sm:col-span-full", "lg:col-span-1");
    // Below lg: HSN, Qty, Unit, Rate, GST, the line's total and its bin under the product; from lg the product first.
    expect(tracks(line, "sm:")).toHaveLength(7);
    expect(tracks(line, "lg:")).toHaveLength(8);
    expect(tracks(line, "lg:")![0]).toBe("minmax(0,1fr)");
  });

  // Below lg a line is two rows 8 px apart; with the next line 8 px under it, one line's numbers read as the next
  // product's (measured at 768 px, stage B). Lines sit 16 px apart there, 8 px again from lg, where a line is one row.
  it("keeps lines apart on a tablet, where each line is two rows", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: /Enter details manually/ }));
    const lines = screen.getByPlaceholderText("Product").parentElement!.parentElement!.parentElement!;
    expect(lines).toHaveClass("space-y-2", "sm:space-y-4", "lg:space-y-2");
  });

  it("is a wider page, so the product box has room on a laptop", () => {
    const { container } = open();
    const page = container.querySelector("[data-shortcuts]")!;
    expect(page).toHaveClass("max-w-6xl");
    expect(page).not.toHaveClass("max-w-4xl");
  });
});
