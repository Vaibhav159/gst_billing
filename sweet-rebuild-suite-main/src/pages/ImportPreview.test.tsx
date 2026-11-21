/**
 * The import's summary (A-24): after "0 imported, 1 skipped" it said "Import Successful", and added the skipped bill
 * to its totals and its list of imported invoices. It totals what the server says it created now, by row.
 */
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import ImportPreview from "./ImportPreview";

const bill = (invoiceNumber: string, total: number) => ({
  firmName: "AARAV JEWELLERS", firmGSTIN: "08AARAV1234A1ZM", invoiceNumber, invoice_date: "2026-05-10",
  customerName: "ANIL GUPTA", customerGST: "", type: "OUTWARD" as const,
  items: [{ productName: "Gold", hsn: "711319", gstRate: 3, qty: 1, rate: total / 1.03, unit: "", amount: total,
            cgst: 0, sgst: 0, igst: 0 }],
  subtotal: total / 1.03, totalCGST: 0, totalSGST: 0, totalIGST: 0, total, totalFromSheet: true,
});

function summary(created: number[], errors: string[] = [], more: object = {}) {
  const invoices = [bill("1", 10300), bill("2", 20600)];
  const result = { created: created.length, skipped: invoices.length - created.length, errors,
                   error_count: errors.length, already_on_file: [], already_on_file_count: 0,
                   created_bills: created.map((row) => ({ row })), ...more };
  return render(<MemoryRouter initialEntries={[{ pathname: "/billing/import/preview", state: { invoices, result } }]}>
    <ImportPreview />
  </MemoryRouter>);
}

const listed = () => within(screen.getByRole("table")).getAllByRole("row").slice(1, -1);

describe("the import's summary (A-24)", () => {
  it("totals and lists only the bills created, and says how many of the sheet's went in", () => {
    summary([1], ["Invoice 1 of 2026-05-10: skipped, already on file for AARAV JEWELLERS."]);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Imported 1 of 2");
    expect(listed()).toHaveLength(1);
    expect(listed()[0]).toHaveTextContent("2");
    expect(screen.getAllByText("20,600.00").length).toBeGreaterThan(0);
    expect(screen.queryByText("30,900.00")).not.toBeInTheDocument();
  });

  it("says nothing went in when nothing did", () => {
    summary([], ["Invoice 1 of 2026-05-10: skipped, already on file for AARAV JEWELLERS."]);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Nothing imported");
    expect(screen.getByText("No bills were imported: what's above says why.")).toBeInTheDocument();
    expect(screen.queryByText("10,300.00")).not.toBeInTheDocument();
  });

  it("lists the bills already on file apart from the errors (A-23; review of P2-G3a, I1)", () => {
    summary([], [], { already_on_file: ["Invoice 1 of 2026-05-10: skipped, already on file for AARAV JEWELLERS.",
                                        "Invoice 2 of 2026-05-10: skipped, already on file for AARAV JEWELLERS."],
                      already_on_file_count: 2 });
    expect(screen.getByText("Already on file (2)")).toBeInTheDocument();
    expect(screen.getByText("Invoice 2 of 2026-05-10: skipped, already on file for AARAV JEWELLERS.")).toBeInTheDocument();
    expect(screen.queryByText(/^Errors/)).not.toBeInTheDocument();
  });

  it("says how many more there were than the 20 messages the server sends", () => {
    summary([1], ["Invoice 1 of 2026-05-10: its amount isn't its lines'."], { error_count: 6 });
    expect(screen.getByText("Errors (6)")).toBeInTheDocument();
    expect(screen.getByText("…and 5 more.")).toBeInTheDocument();
  });

  it("the summary has the page padding the other import pages have (A-43)", () => {
    // Its content touched the screen's left edge: the review beside it has p-6 lg:p-8.
    const { container } = summary([0, 1]);
    expect(container.firstElementChild).toHaveClass("p-6", "lg:p-8");
  });

  it("on a phone its buttons go under the heading, not past the screen's edge (A-43)", () => {
    // At 390 px "View Invoices" ran off the screen: the heading, its line and both buttons kept to one row.
    summary([0, 1]);
    const row = screen.getByRole("heading", { level: 1 }).parentElement!.parentElement!;
    expect(row).toContainElement(screen.getByRole("link", { name: /View Invoices/ }));
    expect(row).toHaveClass("flex-wrap");
  });

  it("is a success when every bill went in", () => {
    summary([0, 1]);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Import Successful");
    expect(listed()).toHaveLength(2);
  });
});

describe("a reply with no created_bills, from a server before it (review of P2-G3b, S-1)", () => {
  // The web and the server images roll out one after the other: every import read "Nothing imported", an empty table
  // beside "2 imported".
  it("lists every bill when the server created as many as were sent", () => {
    summary([0, 1], [], { created_bills: undefined });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Import Successful");
    expect(listed()).toHaveLength(2);
    expect(screen.getAllByText("30,900.00").length).toBeGreaterThan(0);
  });

  it("says it can't list them when it created only some, never \"Nothing imported\"", () => {
    summary([0], ["Invoice 2 of 10-05-2026: its amount isn't its lines'."], { created_bills: undefined });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Imported 1 of 2");
    expect(screen.getByText("The server didn't say which bills went in, so they can't be listed or totalled here: "
      + "the Invoices list has them.")).toBeInTheDocument();
  });

  it("says nothing went in when it created none", () => {
    summary([], ["Invoice 1 of 10-05-2026: bad"], { created_bills: undefined });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Nothing imported");
    expect(screen.getByText("No bills were imported: what's above says why.")).toBeInTheDocument();
  });
});

describe("the Imported Invoices table's bill of more lines (A-38's twin; full review of PR 2)", () => {
  // It showed the first line's commodity, rate and GST with every line's weight added: "Gold Bar 999, 110.000 at
  // 6000.00, 3%" for 10 g of gold and 100 g of silver.
  const twoLines = (silverRate: number) => ({ ...bill("30", 71070),
    items: [
      { productName: "Gold Bar 999", hsn: "711319", gstRate: 3, qty: 10, rate: 6000, unit: "gms", amount: 61800, cgst: 900,
        sgst: 900, igst: 0 },
      { productName: "Silver Payal", hsn: "711311", gstRate: silverRate, qty: 100, rate: 90, unit: "", amount: 9270,
        cgst: 135, sgst: 135, igst: 0 },
    ] });
  const shown = (inv: object) => {
    render(<MemoryRouter initialEntries={[{ pathname: "/billing/import/preview", state: { invoices: [inv], result: {
      created: 1, skipped: 0, errors: [], error_count: 0, already_on_file: [], already_on_file_count: 0,
      created_bills: [{ row: 0 }] } } }]}><ImportPreview /></MemoryRouter>);
    return listed()[0];
  };

  it("reads 'N lines', each line's commodity, weight with its unit and rate in the cell's title", () => {
    const row = shown(twoLines(3));
    const cell = within(row).getByText("2 lines");
    expect(cell).toHaveAttribute("title", "Gold Bar 999: 10 gms @ ₹6,000.00\nSilver Payal: 100 gms @ ₹90.00");
    expect(row).not.toHaveTextContent("110.000");
    expect(row).not.toHaveTextContent("Gold Bar 999");
    expect(within(row).getByText("3%")).toBeInTheDocument();
  });

  it("shows every rate in the GST cell", () => {
    expect(within(shown(twoLines(5))).getByText("3%/5%")).toBeInTheDocument();
  });

  it("keeps one line's commodity, weight and rate as they were", () => {
    const row = shown(bill("31", 10300));
    expect(row).toHaveTextContent("Gold");
    expect(row).toHaveTextContent("1.000");
    expect(within(row).getByText("3%")).toBeInTheDocument();
  });
});

describe("bulk import's notes (full review of PR 2, R1-M4)", () => {
  // A sheet's total far from its lines is booked at its lines and said in `notes`: a note, not an error.
  const note = "Invoice 1 of 10-05-2026: its total 10500.00 is Rs 199.59 from its lines (10300.41). Booked at its lines, "
    + "rounded to the rupee.";

  it("shows them apart from the errors, with how many more there are, and the import as successful", () => {
    summary([0, 1], [], { notes: [note], note_count: 23 });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Import Successful");
    expect(screen.getByRole("heading", { name: "Notes (23)" })).toBeInTheDocument();
    expect(screen.getByText(note)).toBeInTheDocument();
    expect(screen.getByText("…and 22 more.")).toBeInTheDocument();
    expect(screen.queryByText(/^Errors/)).toBeNull();
  });

  it("shows nothing from a server that sends none", () => {
    summary([0, 1]);
    expect(screen.queryByText(/^Notes/)).toBeNull();
  });
});
