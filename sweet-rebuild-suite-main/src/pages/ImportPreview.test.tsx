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
