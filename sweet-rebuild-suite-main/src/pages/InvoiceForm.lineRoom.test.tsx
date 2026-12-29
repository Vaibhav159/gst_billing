/**
 * Room for Qty and Rate on the bill form's lines (B-06, D-01).
 *
 * At 1280 px the Qty and Rate boxes were 64 px wide with 30 px for text:
 * 125.375 showed as "125.", 7512.50 as "7512" (8 px at 1024). Every cell was
 * padded 20 px a side and the box another 16. Qty and Rate now take room from
 * Unit and Tax, and their cells and boxes are padded 8 px: 86 and 94 px for
 * text at 1280. On a phone the Unit box narrows to 4.5 rem for Qty and Rate.
 * jsdom has no layout, so these check the widths and paddings the approved
 * board gives (canvas "PR 3 look changes", board 1).
 */
import { screen } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";

const { phone } = vi.hoisted(() => ({ phone: { on: false } }));

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ items: [], create: vi.fn(), update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));

vi.mock("@/utils/api", () => ({
  default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() },
}));

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));

afterEach(() => { phone.on = false; });

function renderNew() {
  return renderAt("/billing/invoice/add", <InvoiceForm mode="create" />);
}

const cellOf = (el: HTMLElement) => el.closest("td") as HTMLElement;

describe("the bill form's lines on a laptop or tablet (B-06, D-01)", () => {
  // The product picker stood 40 px beside 36 px boxes (review of B-06, M6); the board draws all four at 36.
  it("makes the line's product picker as tall as its Qty, Unit and Rate boxes", async () => {
    renderNew();
    const qty = await screen.findByLabelText("Quantity, line 1");
    const picker = cellOf(qty).closest("tr")!.querySelectorAll("td")[1].querySelector("button")!;
    expect(picker).toHaveClass("premium-select", "h-9");
    expect(qty).toHaveClass("h-9");
  });

  // Only the line's picker: the Business and Customer pickers sit beside the 40 px Invoice Number and Date boxes
  // (second review).
  it("leaves the Business and Customer pickers at their own height", async () => {
    renderNew();
    await screen.findByLabelText("Quantity, line 1");
    for (const placeholder of ["Search Business", "Search Customer"]) {
      const picker = screen.getByTitle(placeholder).closest("button");
      expect(picker).toHaveClass("premium-select");
      expect(picker).not.toHaveClass("h-9");
    }
  });
});

// Below 1280 px (a 1024 px laptop, a tablet) the product read "Gol…", the unit "g", a 150000.00 rate "150000.0", and a
// 6-lakh amount ran into its tax (audit rerun: B-06 + D-01, NEW 4). Board 1 (a), approved 21 Nov: each line two rows,
// #, the product, GST% and the bin on top, Qty, Unit, Rate, Amount and Tax under them, with their heads. One row cut the
// product at 1280 to 1920 px too (the card stops at 911 px), and the user answered "Yes, two rows" (21 Nov): so every
// width that shows the table has two rows, and the classes carry no width prefix.
describe("the bill form's lines on a laptop or tablet: two rows a line (B-06 + D-01, NEW 4)", () => {
  const GRID = "grid-cols-[20px_minmax(0,1fr)_76px_minmax(0,1.2fr)_minmax(0,1.4fr)_56px_28px]";

  it("lays the table out as blocks, and each line and the heads as one grid", async () => {
    renderNew();
    const qty = await screen.findByLabelText("Quantity, line 1");
    const table = qty.closest("table")!;
    expect(table).toHaveClass("block");
    // No one-row column widths are left to apply.
    expect(table.querySelector("colgroup")).toBeNull();
    expect(table.querySelector("thead")).toHaveClass("block");
    expect(table.querySelector("tbody")).toHaveClass("block");
    for (const tr of [table.querySelector("thead tr")!, cellOf(qty).closest("tr")!]) expect(tr).toHaveClass("grid", GRID, "gap-x-2", "px-5");
    // The heads sit at their boxes' left, as on the board (a th centres itself unless its row says otherwise); GST% stays
    // centred over its badge.
    expect(table.querySelector("thead tr")).toHaveClass("text-left");
  });

  it("puts #, the product (four columns wide), GST% and the bin on the first row; Qty, Unit, Rate, Amount and Tax on the second", async () => {
    renderNew();
    const qty = await screen.findByLabelText("Quantity, line 1");
    const cells = [...cellOf(qty).closest("tr")!.querySelectorAll("td")];
    const place = (el: Element) => el.className.split(" ").filter((c) => /^(col|row)-/.test(c)).sort().join(" ");
    expect(cells.map(place)).toEqual([
      "col-start-1 row-start-1",
      "col-span-4 col-start-2 row-start-1",
      "col-start-6 row-start-1",
      "col-start-2 row-start-2",
      "col-start-3 row-start-2",
      "col-start-4 row-start-2",
      "col-start-5 row-start-2",
      "col-span-2 col-start-6 row-start-2",
      "col-start-7 row-start-1",
    ]);
    // The grid spaces the boxes, so no cell is padded there; the product's picker takes its whole width.
    for (const cell of cells) expect(cell).toHaveClass("!p-0");
    expect(cells[2]).toHaveClass("text-center");
    // Each heading sits in its cell's place in the grid.
    const heads = [...qty.closest("table")!.querySelectorAll("th")];
    expect(heads.map(place)).toEqual(cells.map(place));
  });
});

describe("the bill form's line card on a phone (D-08)", () => {
  it("narrows the Unit box to 4.5 rem, so Qty and Rate share the rest", async () => {
    phone.on = true;
    renderNew();
    const qty = await screen.findByLabelText("Quantity, line 1");
    const grid = qty.closest(".grid")!;
    expect(grid).toHaveClass("grid-cols-[minmax(0,1fr)_4.5rem_minmax(0,1fr)]");
    expect(grid).not.toHaveClass("grid-cols-3");
    expect(screen.getByDisplayValue("gms")).toHaveClass("px-2.5");
  });

  it("leaves the card's product picker at its own height", async () => {
    phone.on = true;
    renderNew();
    await screen.findByLabelText("Quantity, line 1");
    expect(screen.getByTitle("Search Product").closest("button")).not.toHaveClass("h-9");
  });

  // At 320 px the boxes' 16 px padding left 49 px for text: 1234.567 showed as "1234.56" (review of D-08, M4).
  it("pads the Qty and Rate boxes 8 px", async () => {
    phone.on = true;
    renderNew();
    expect(await screen.findByLabelText("Quantity, line 1")).toHaveClass("px-2");
    expect(screen.getByLabelText("Rate, line 1")).toHaveClass("px-2");
  });
});
