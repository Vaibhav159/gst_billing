/**
 * Bulk PDF's bill range has room for its numbers (D-08).
 *
 * The From and To boxes shared one of the filter row's six cells: 49 px of text each at 1280, 29 on a phone. The range
 * now takes two cells at every width, a phone's whole row (review of D-08). Seven cells in one row cut the selects'
 * labels at 1024-1272 px ("All businesse"), so the one row starts at xl, two full rows from lg, and Find takes a row of
 * its own below lg (second review). jsdom has no layout, so this works the rows out from the grid's classes.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BulkPDF from "./BulkPDF";

const { data } = vi.hoisted(() => ({
  // The data hooks hold what they fetched in state, so the stand-ins hand back the same objects on every render.
  data: {
    businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }] },
    customers: { items: [] },
  },
}));

vi.mock("qrcode", () => ({ default: { toDataURL: () => Promise.resolve("data:image/png;base64,AAAA") } }));
vi.mock("@/utils/pdfInvoices", () => ({ fyInvoicesForPdf: () => Promise.resolve([]) }));
vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useBusinesses: () => data.businesses,
  useCustomers: () => data.customers,
}));

beforeEach(() => localStorage.setItem("gst_access_token", "token"));
afterEach(() => localStorage.clear());

// Tailwind's breakpoints the row uses: md (768) has no classes of its own, so it is sm's.
const WIDTHS = ["", "sm:", "lg:", "xl:"];

/** A cell's span (or the grid's columns) at a width: its class there, or at the nearest smaller width that has one. */
function at(el: Element, name: "col-span-" | "grid-cols-", width: string): number {
  let value = name === "col-span-" ? 1 : NaN;
  for (const w of WIDTHS.slice(0, WIDTHS.indexOf(width) + 1)) {
    const cls = [...el.classList].find((c) => new RegExp(`^${w}${name}\\d+$`).test(c));
    if (cls) value = Number(cls.slice(w.length + name.length));
  }
  return value;
}

/** How the grid places its cells at a width, row by row as CSS does: how many columns each row fills. */
function rowsAt(grid: Element, width: string) {
  const cols = at(grid, "grid-cols-", width);
  const rows: number[] = [];
  for (const cell of grid.children) {
    const span = Math.min(at(cell, "col-span-", width), cols);
    if (!rows.length || rows[rows.length - 1] + span > cols) rows.push(0);
    rows[rows.length - 1] += span;
  }
  return { rows: rows.length, full: rows.every((n) => n === cols) };
}

describe("Bulk PDF's bill range (D-08)", () => {
  it("takes two filter cells at every width, in full rows: one from xl, two from lg, Find a row of its own below", async () => {
    render(<MemoryRouter><BulkPDF /></MemoryRouter>);
    const from = await screen.findByPlaceholderText("From");
    const range = from.closest(".grid > div") as HTMLElement;
    expect(range).toContainElement(screen.getByPlaceholderText("To"));
    const grid = range.parentElement as HTMLElement;
    expect(grid.children).toHaveLength(6);
    expect(WIDTHS.map((w) => at(range, "col-span-", w))).toEqual([2, 2, 2, 2]);
    expect(Object.fromEntries(WIDTHS.map((w) => [w || "phone", rowsAt(grid, w)]))).toEqual({
      phone: { rows: 4, full: true }, "sm:": { rows: 3, full: true }, "lg:": { rows: 2, full: true }, "xl:": { rows: 1, full: true },
    });
  });
});
