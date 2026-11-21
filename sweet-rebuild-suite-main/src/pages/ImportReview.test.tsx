/**
 * The Excel import's review (P2-G3). An old bill re-imported showed "Ready": it was checked against the newest 50
 * bills only, and the server skipped it without a word (A-23). A date it couldn't read was "Ready" and ticked, and the
 * import a 500 (A-02). Two bills of one number, kept apart now (A-03), ticked together.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

// One object each, as the hooks keep their state: a new array every render re-ran the page's checks without end.
const { fetchAllInvoices, store, toast, apiPost } = vi.hoisted(() => ({
  toast: vi.fn(),
  apiPost: vi.fn(),
  // ANIL GUPTA's sale 1, as a server without the bill's own copy of its party lists it (B-27).
  fetchAllInvoices: vi.fn(async (): Promise<object[]> => [{ invoiceNumber: "1", businessId: "1", invoice_date: "2025-04-01",
                                                             type: "OUTWARD", customerName: "ANIL GUPTA" }]),
  store: {
    businesses: { items: [{ id: "1", name: "AARAV JEWELLERS", gst_number: "08AARAV1234A1ZM" }] },
    customers: { items: [{ id: "5", name: "ANIL GUPTA" }, { id: "6", name: "KAMLA DEVI" },
                         { id: "7", name: "SHREE JEWELLERS", gst_number: "08AAACS1234A1Z1" },
                         { id: "9", name: "MUMBAI GEMS", gst_number: "27AAACM1234A1Z8" }], refetch: () => {} },
    invoices: { items: [], refetch: () => {} },
  },
}));
vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useBusinesses: () => store.businesses,
  useCustomers: () => store.customers,
  useInvoices: () => store.invoices,
  fetchAllInvoices,
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/utils/api", () => ({ default: { post: apiPost } }));

import ImportReview from "./ImportReview";
import { todayLocal } from "@/utils/localDate";

const bill = (invoiceNumber: string, invoice_date: string, customerName = "ANIL GUPTA",
              more: { type?: "OUTWARD" | "INWARD"; customerGST?: string } = {}) => ({
  firmName: "AARAV JEWELLERS", firmGSTIN: "08AARAV1234A1ZM", invoiceNumber, invoice_date, customerName, customerGST: "",
  type: "OUTWARD" as "OUTWARD" | "INWARD",
  items: [{ productName: "Gold", hsn: "711319", gstRate: 3, qty: 1, rate: 10000, unit: "", amount: 10300, cgst: 150,
            sgst: 150, igst: 0 }],
  subtotal: 10000, totalCGST: 150, totalSGST: 150, totalIGST: 0, total: 10300, totalFromSheet: true, ...more,
});
// A bill on file, its party as the bill has it (B-27).
const onFile = (invoiceNumber: string, invoice_date: string, name: string, gst_number = "", type = "OUTWARD") =>
  ({ invoiceNumber, businessId: "1", invoice_date, type, customerName: name,
     party: { name, address: "", gst_number, state_name: "" } });

function review(...parsedInvoices: object[]) {
  render(<MemoryRouter initialEntries={[{ pathname: "/billing/import/review", state: { parsedInvoices } }]}>
    <ImportReview />
  </MemoryRouter>);
}

const rowOf = (text: string) => screen.getAllByRole("row").find((r) => within(r).queryByText(text))!;

/** A bill of two lines, gold and silver at 3%: ₹69,000 taxable, ₹71,070 in all. */
const twoLines = () => ({
  ...bill("30", "2026-05-12"),
  items: [
    { productName: "Gold Chain", hsn: "711319", gstRate: 3, qty: 10, rate: 6000, unit: "gms", amount: 61800, cgst: 900,
      sgst: 900, igst: 0 },
    { productName: "Silver Payal", hsn: "711311", gstRate: 3, qty: 100, rate: 90, unit: "gms", amount: 9270, cgst: 135,
      sgst: 135, igst: 0 },
  ],
  subtotal: 69000, totalCGST: 1035, totalSGST: 1035, totalIGST: 0, total: 71070,
});

describe("the Excel import's review", () => {
  it("finds an old bill among every invoice in the sheet's dates (A-23)", async () => {
    review(bill("1", "2025-04-01"), bill("2", "2026-05-10"));
    expect(await screen.findByText("Duplicate")).toBeInTheDocument();
    expect(fetchAllInvoices).toHaveBeenCalledWith(expect.objectContaining({ startDate: "2025-04-01", endDate: "2026-05-10" }));
  });

  it("marks a date it couldn't read, and leaves the bill unticked (A-02)", async () => {
    // 2026-02-31 is shaped as a date: the parser leaves a day the calendar hasn't as written.
    review(bill("3", "45184-01-01"), bill("3b", "2026-02-31"), bill("4", "2026-05-10"));
    expect(await screen.findAllByText("Fix date")).toHaveLength(2);
    expect(within(rowOf("45184-01-01")).getByRole("checkbox")).not.toBeChecked();
    expect(within(rowOf("2026-02-31")).getByRole("checkbox")).not.toBeChecked();
    expect(within(rowOf("2026-05-10")).getByRole("checkbox")).toBeChecked();
  });

  it("marks a date after today, or before GST began on 1 July 2017, and leaves the bill unticked (full review of PR 2, R3-S1)", async () => {
    // "06-02-2062", a typo for 2026, was Ready, and booked in 2062, missing from February 2026's returns.
    review(bill("3c", "2062-02-06"), bill("3d", "2017-06-30"), bill("3e", todayLocal()), bill("3f", "2017-07-01"));
    expect(await screen.findAllByText("Fix date")).toHaveLength(2);
    expect(within(rowOf("2062-02-06")).getByRole("checkbox")).not.toBeChecked();
    expect(within(rowOf("2062-02-06")).getAllByTitle("A bill's date is from 1 July 2017, when GST began, to today.")).toHaveLength(2);
    expect(within(rowOf("2017-06-30")).getByRole("checkbox")).not.toBeChecked();
    expect(within(rowOf("3e")).getByRole("checkbox")).toBeChecked();
    expect(within(rowOf("2017-07-01")).getByRole("checkbox")).toBeChecked();
  });

  it("ticks two bills of one number apart (A-03)", async () => {
    review(bill("X3", "2026-03-28"), bill("X3", "2026-04-05", "KAMLA DEVI"));
    await screen.findAllByText("Ready");
    fireEvent.click(within(rowOf("2026-03-28")).getByRole("checkbox"));
    expect(within(rowOf("2026-03-28")).getByRole("checkbox")).not.toBeChecked();
    expect(within(rowOf("2026-04-05")).getByRole("checkbox")).toBeChecked();
  });

  it("ticks a sale and a purchase of one number apart, and counts both (A-37)", async () => {
    // Both ticked, the page said "1 selected", "Import 1 Invoices" and "1 of 2 invoices selected": they shared one key.
    review(bill("21", "2026-05-10"), bill("21", "2026-05-10", "KAMLA DEVI", { type: "INWARD" }));
    await screen.findByRole("button", { name: "Import 2 Invoices" });
    expect([within(rowOf("ANIL GUPTA")).getByRole("checkbox"), within(rowOf("KAMLA DEVI")).getByRole("checkbox")])
      .toEqual([expect.objectContaining({ checked: true }), expect.objectContaining({ checked: true })]);
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    expect(screen.getByText(/of 2 invoices selected/).textContent).toMatch(/^2 of 2 invoices selected/);
    fireEvent.click(within(rowOf("KAMLA DEVI")).getByRole("checkbox"));
    expect(within(rowOf("KAMLA DEVI")).getByRole("checkbox")).not.toBeChecked();
    expect(within(rowOf("ANIL GUPTA")).getByRole("checkbox")).toBeChecked();
    expect(screen.getByText("1 selected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import 1 Invoice" })).toBeEnabled();
  });

  it("says 'Import 1 Invoice' for one bill ticked, and 'Import 2 Invoices' for two (rerun NEW 6)", async () => {
    review(bill("21", "2026-05-10"), bill("22", "2026-05-10"));
    expect(await screen.findByRole("button", { name: "Import 2 Invoices" })).toBeEnabled();
    fireEvent.click(within(rowOf("22")).getByRole("checkbox"));
    expect(screen.getByRole("button", { name: /^Import 1 Invoices?$/ })).toHaveTextContent(/^Import 1 Invoice$/);
  });

  it("waits for the duplicate check, and keeps what was unticked when it comes in", async () => {
    let arrive: (rows: never[]) => void = () => {};
    fetchAllInvoices.mockImplementationOnce(() => new Promise((resolve) => { arrive = resolve; }));
    review(bill("5", "2026-05-10"), bill("6", "2026-05-11"));
    expect(screen.getByRole("button", { name: /Checking for duplicates/ })).toBeDisabled();
    fireEvent.click(within(rowOf("2026-05-10")).getByRole("checkbox"));
    await act(async () => arrive([]));
    expect(within(rowOf("2026-05-10")).getByRole("checkbox")).not.toBeChecked();
    expect(within(rowOf("2026-05-11")).getByRole("checkbox")).toBeChecked();
    expect(screen.getByRole("button", { name: /Import 1 Invoice\b/ })).toBeEnabled();
  });

  it("says when it couldn't check for duplicates, and lets the import go ahead", async () => {
    fetchAllInvoices.mockRejectedValueOnce(new Error("offline"));
    review(bill("8", "2026-05-10"));
    expect(await screen.findByRole("button", { name: /Import 1 Invoice\b/ })).toBeEnabled();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't check for duplicates" }));
  });

  it("ticks a bill once its date is fixed (A-02)", async () => {
    // Bill 8 holds the sheet's dates where they are, so nothing but the edit can check the row again.
    review(bill("7", "31-02-2026"), bill("8", "2026-02-27"));
    await screen.findByText("Fix date");
    const row = rowOf("31-02-2026");
    fireEvent.click(within(row).getByRole("button"));
    fireEvent.change(row.querySelector('input[type="date"]')!, { target: { value: "2026-02-27" } });
    fireEvent.click(within(row).getAllByRole("button")[0]);
    expect(await within(row).findByText("Ready")).toBeInTheDocument();
    expect(within(row).getByRole("checkbox")).toBeChecked();
  });

  it("the pencil opens every line of a bill, and a saved second line changes that line (A-38)", async () => {
    review(twoLines());
    await screen.findByRole("button", { name: "Import 1 Invoice" });
    const row = rowOf("2026-05-12");
    fireEvent.click(within(row).getByRole("button"));
    // Each line's quantity and rate, named for a screen reader, its product in the title.
    expect([1, 2].map((n) => [within(row).getByLabelText(`Line ${n} quantity`), within(row).getByLabelText(`Line ${n} rate`)]
      .map((input) => (input as HTMLInputElement).value))).toEqual([["10", "6000"], ["100", "90"]]);
    expect(within(row).getByLabelText("Line 2 rate").parentElement).toHaveAttribute("title", "Silver Payal");
    fireEvent.change(within(row).getByLabelText("Line 2 rate"), { target: { value: "95" } });
    // The Rate cell shows the rates being typed, as it shows them read-only.
    expect(within(row).getByTitle("₹6,000.00, ₹95.00")).toHaveTextContent("₹95.00–6,000.00");
    fireEvent.click(within(row).getAllByRole("button")[0]);
    // ₹9,500 of silver now at 3%: the bill ₹71,585.00, its gold as the sheet has it.
    expect(within(row).getByText("₹71,585.00")).toBeInTheDocument();
    apiPost.mockResolvedValueOnce({ data: { created: 1, skipped: 0, errors: [], error_count: 0, already_on_file: [],
      already_on_file_count: 0, created_bills: [{ row: 0 }] } });
    fireEvent.click(screen.getByRole("button", { name: "Import 1 Invoice" }));
    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    const sent = apiPost.mock.calls.at(-1)![1].invoices[0];
    expect(sent.items[0]).toEqual(twoLines().items[0]);
    expect(sent.items[1]).toMatchObject({ qty: 100, rate: 95, taxable: 9500, cgst: 142.5, sgst: 142.5, amount: 9785 });
    expect([sent.subtotal, sent.total, sent.totalFromSheet]).toEqual([69500, 71585, false]);
  });

  it("the pencil's boxes show a whole GSTIN, 1234.567 and 21567.89 (D-08)", async () => {
    // They showed "08ABCDE1234F1", "1234." and "…567.89". jsdom lays nothing out, so this checks the widths' classes.
    review(twoLines());
    await screen.findByRole("button", { name: "Import 1 Invoices" });
    const row = rowOf("2026-05-12");
    fireEvent.click(within(row).getByRole("button"));
    expect(within(row).getByLabelText("Line 1 quantity")).toHaveClass("w-[80px]");
    expect(within(row).getByLabelText("Line 1 rate")).toHaveClass("w-[92px]");
    expect(row.querySelectorAll('input[type="text"]')[1]).toHaveClass("min-w-[8rem]");
    // The party's box too: a full-width box in a table that scrolls sideways took no room, 28 px at every width
    // (measured in a browser, stage B), and showed "SA" of the name being edited.
    expect(row.querySelectorAll('input[type="text"]')[0]).toHaveClass("min-w-[10rem]");
  });

  it("a bill of two lines is '2 lines', not their grams added together", async () => {
    review(twoLines(), bill("31", "2026-05-13"));
    await screen.findAllByText("Ready");
    // Each line's weight and rate in its title, one a line (the title's line break reads as a space here).
    const items = within(rowOf("2026-05-12")).getByTitle("10 gms @ ₹6,000.00 100 gms @ ₹90.00");
    expect(items).toHaveTextContent(/^2 lines$/);
    expect(within(rowOf("2026-05-12")).queryByText(/110\.00/)).toBeNull();
    // One line as it was.
    expect(within(rowOf("2026-05-13")).getByTitle("1 gms @ ₹10,000.00")).toHaveTextContent(/^1 · 1\.00 gms$/);
  });

  it("says a bill already on file was skipped, not failed (review of P2-G3a, I1)", async () => {
    apiPost.mockResolvedValueOnce({ data: { created: 1, skipped: 1, errors: [], error_count: 0, already_on_file_count: 1,
      already_on_file: ["Invoice 9 of 2026-05-09: skipped, already on file for AARAV JEWELLERS."],
      created_bills: [{ row: 1 }] } });
    review(bill("9", "2026-05-09"), bill("10", "2026-05-10"));
    fireEvent.click(await screen.findByRole("button", { name: /Import 2 Invoices/ }));
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Import Complete", description: "1 imported, 1 already on file." })));
  });

  it("an import that booked nothing says 'Nothing imported', as its page does, in the toast and the bell (rerun NEW 5)", async () => {
    // The only bill booked elsewhere before Import was pressed: "Import Complete — 0 imported, 1 already on file".
    const bell: Array<{ type: string; title: string; message: string }> = [];
    const heard = (e: Event) => bell.push((e as CustomEvent).detail);
    window.addEventListener("app-notification", heard);
    toast.mockClear();
    apiPost.mockResolvedValueOnce({ data: { created: 0, skipped: 1, errors: [], error_count: 0, already_on_file_count: 1,
      already_on_file: ["Invoice 9 of 2026-05-09: skipped, already on file for AARAV JEWELLERS."], created_bills: [] } });
    review(bill("9", "2026-05-09"));
    fireEvent.click(await screen.findByRole("button", { name: /^Import 1 Invoice/ }));
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Nothing imported", description: "1 already on file." })));
    window.removeEventListener("app-notification", heard);
    expect(bell).toEqual([expect.objectContaining({ title: "Nothing imported", message: "1 invoice already on file." })]);
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Import Complete" }));
  });

  it("counts every refusal, past the 20 messages the server sends", async () => {
    apiPost.mockResolvedValueOnce({ data: { created: 0, skipped: 25, errors: ["Invoice 11: bad"], error_count: 25,
      already_on_file: [], already_on_file_count: 0, created_bills: [] } });
    review(bill("11", "2026-05-11"));
    fireEvent.click(await screen.findByRole("button", { name: /Import 1 Invoice\b/ }));
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Imported 0, 25 failed" })));
  });
});

describe("the toast counts bills, not the server's messages (full review of PR 2, R3-M7)", () => {
  it("one bill refused for two of its lines, beside one imported, is one failed, and not all of them", async () => {
    // Bill 72's two lines are both products not in the list: two messages, one bill. It read "Imported 1, 2 failed",
    // in red, as if both bills sent had failed.
    toast.mockClear();
    apiPost.mockResolvedValueOnce({ data: { created: 1, skipped: 1, error_count: 2, already_on_file: [], already_on_file_count: 0,
      errors: ["Invoice 72 item 'Gold': not in the list.", "Invoice 72 item 'Silver': not in the list."], created_bills: [{ row: 0 }] } });
    review(bill("71", "2026-05-10"), bill("72", "2026-05-10", "KAMLA DEVI"));
    fireEvent.click(await screen.findByRole("button", { name: "Import 2 Invoices" }));
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Imported 1, 1 failed",
      variant: "default" })));
  });

  it("a bill on file is no failure", async () => {
    toast.mockClear();
    apiPost.mockResolvedValueOnce({ data: { created: 0, skipped: 2, error_count: 1, already_on_file_count: 1,
      already_on_file: ["Invoice 73: skipped, already on file."], errors: ["Invoice 74: bad"], created_bills: [] } });
    review(bill("73", "2026-05-10"), bill("74", "2026-05-10", "KAMLA DEVI"));
    fireEvent.click(await screen.findByRole("button", { name: "Import 2 Invoices" }));
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Imported 0, 1 failed",
      variant: "destructive" })));
  });
});

describe("the duplicate check's party (review of P2-G3b, I-1)", () => {
  // Every bill in the sheet's dates is checked since A-23, and by number, firm, date and type alone another supplier's
  // purchase and another party's sale of that number and date were "Duplicate", locked. A bill on file is the row's
  // as the server's _same_party reads it.
  it("lets another supplier's purchase of that number and date be ticked: the server books it", async () => {
    fetchAllInvoices.mockResolvedValueOnce([onFile("1", "2026-04-01", "SHREE GOLD", "", "INWARD")]);
    review(bill("1", "2026-04-01", "RAJ BULLION", { type: "INWARD" }));
    expect(await screen.findByRole("button", { name: /Import 1 Invoice\b/ })).toBeEnabled();
    expect(within(rowOf("RAJ BULLION")).getByText("New Customer")).toBeInTheDocument();
    expect(within(rowOf("RAJ BULLION")).getByRole("checkbox")).toBeChecked();
  });

  it("leaves another party's sale of that number to the server, which refuses it in its own words", async () => {
    // KAMLA DEVI's sale 54, typed as 53: ANIL GUPTA's 53 of that day is on file.
    fetchAllInvoices.mockResolvedValueOnce([onFile("53", "2026-04-01", "ANIL GUPTA")]);
    const refusal = "Invoice 53 of 01-04-2026: AARAV JEWELLERS has another bill 53 of that date on file, to ANIL GUPTA. "
      + "Renumber it in the sheet.";
    apiPost.mockResolvedValueOnce({ data: { created: 0, skipped: 1, errors: [refusal], error_count: 1,
      already_on_file: [], already_on_file_count: 0, created_bills: [] } });
    review(bill("53", "2026-04-01", "KAMLA DEVI"));
    const importButton = await screen.findByRole("button", { name: /Import 1 Invoice\b/ });
    expect(within(rowOf("KAMLA DEVI")).getByRole("checkbox")).toBeChecked();
    fireEvent.click(importButton);
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Imported 0, 1 failed", description: `• ${refusal}` })));
  });

  it("still finds the same party's bill: by the name the bill has, case and spaces aside", async () => {
    // Its customer was renamed since; the bill keeps the name it was made out to (B-27).
    fetchAllInvoices.mockResolvedValueOnce([{ ...onFile("53", "2026-04-01", "ANIL GUPTA"), customerName: "ANIL KUMAR GUPTA" }]);
    review(bill("53", "2026-04-01", "Anil  Gupta"));
    expect(await screen.findByText("Duplicate")).toBeInTheDocument();
    expect(within(rowOf("53")).getByRole("checkbox")).toBeDisabled();
  });

  it("takes a placeholder for no GSTIN: \"URP\" doesn't disagree with the GSTIN on file", async () => {
    fetchAllInvoices.mockResolvedValueOnce([onFile("4", "2026-04-01", "ASHA TRADERS", "08AAACA1234A1Z1")]);
    review(bill("4", "2026-04-01", "ASHA TRADERS", { customerGST: "URP" }));
    expect(await screen.findByText("Duplicate")).toBeInTheDocument();
  });

  it("finds it by its GSTIN under another name", async () => {
    fetchAllInvoices.mockResolvedValueOnce([onFile("8", "2026-04-01", "M/S RAJ BULLION", "08AAACR1234A1Z3", "INWARD")]);
    review(bill("8", "2026-04-01", "RAJ BULLION", { type: "INWARD", customerGST: "08aaacr1234a1z3" }));
    expect(await screen.findByText("Duplicate")).toBeInTheDocument();
  });

  it("tells one trade name's two registrations apart: the Mumbai branch's bill isn't the Jaipur branch's", async () => {
    fetchAllInvoices.mockResolvedValueOnce([onFile("7", "2026-04-01", "SHREE JEWELLERS", "08AAACS1234A1Z1", "INWARD")]);
    review(bill("7", "2026-04-01", "SHREE JEWELLERS", { type: "INWARD", customerGST: "27AAACS1234A1Z2" }));
    expect(await screen.findByRole("button", { name: /Import 1 Invoice\b/ })).toBeEnabled();
    expect(screen.queryByText("Duplicate")).not.toBeInTheDocument();
  });

  it("reads a row with no GSTIN by its customer's on file, as the bill will carry it", async () => {
    // The sheet's SHREE JEWELLERS is the customer on file, 08; the bill on file of that name is 27's.
    fetchAllInvoices.mockResolvedValueOnce([onFile("9", "2026-04-01", "SHREE JEWELLERS", "27AAACS1234A1Z5", "INWARD")]);
    review(bill("9", "2026-04-01", "SHREE JEWELLERS", { type: "INWARD" }));
    expect(await screen.findByRole("button", { name: /Import 1 Invoice\b/ })).toBeEnabled();
    expect(screen.queryByText("Duplicate")).not.toBeInTheDocument();
  });
});

describe("a bill's heads against the GSTIN it will carry (full review of PR 2, R3-I1)", () => {
  // AARAV JEWELLERS is 08. MUMBAI GEMS is on file with a 27 GSTIN; the sheet's row leaves it blank, so the parser worked
  // out CGST + SGST from the row alone. The server copies the GSTIN on file onto the bill and books the place of supply
  // from the heads: a B2B sale to Maharashtra booked at 08, its credit lost to the buyer.
  const worked = (customerName: string, headsFromSheet = false) => ({ ...bill("51", "2026-05-10", customerName),
    headsFromSheet, totalFromSheet: false });
  const sentHeads = async () => {
    apiPost.mockClear();
    apiPost.mockResolvedValueOnce({ data: { created: 1, skipped: 0, errors: [], error_count: 0, already_on_file: [],
      already_on_file_count: 0, created_bills: [{ row: 0 }] } });
    fireEvent.click(await screen.findByRole("button", { name: "Import 1 Invoice" }));
    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    const sent = apiPost.mock.calls.at(-1)![1].invoices[0];
    return { bill: [sent.totalCGST, sent.totalSGST, sent.totalIGST], line: [sent.items[0].cgst, sent.items[0].sgst, sent.items[0].igst],
             total: sent.total, gst: sent.customerGST };
  };

  it("files the parser's heads by the GSTIN on file once the party is matched, and shows it", async () => {
    review(worked("MUMBAI GEMS"));
    await screen.findByRole("button", { name: "Import 1 Invoice" });
    const row = rowOf("51");
    expect(within(row).getByText("27AAACM1234A1Z8")).toHaveAttribute("title", "On file for MUMBAI GEMS");
    expect(within(row).getByText("₹300.00")).toBeInTheDocument();
    expect(await sentHeads()).toEqual({ bill: [0, 0, 300], line: [0, 0, 300], total: 10300, gst: "" });
  });

  it("files them again when a GSTIN is typed in with the pencil", async () => {
    review(worked("RAJ BULLION"));
    await screen.findByRole("button", { name: "Import 1 Invoice" });
    const row = rowOf("51");
    fireEvent.click(within(row).getByRole("button"));
    fireEvent.change(row.querySelectorAll('input[type="text"]')[1], { target: { value: "27AAACM1234A1Z8" } });
    fireEvent.click(within(row).getAllByRole("button")[0]);
    expect(within(row).getByText("₹300.00")).toBeInTheDocument();
    expect(await sentHeads()).toEqual({ bill: [0, 0, 300], line: [0, 0, 300], total: 10300, gst: "27AAACM1234A1Z8" });
  });

  it("keeps a sheet's own CGST + SGST: the bill as issued (B-05)", async () => {
    review(worked("MUMBAI GEMS", true));
    expect(await sentHeads()).toEqual({ bill: [150, 150, 0], line: [150, 150, 0], total: 10300, gst: "" });
  });
});

describe("the duplicate check's firm and type, which no test held (full review of PR 2, R3-M8)", () => {
  it("leaves a bill Ready when the bill on file of its number, day and party is another firm's", async () => {
    // Two of the owner's firms each number their own bills: KIRAN's sale 15 to ANIL GUPTA isn't AARAV's.
    fetchAllInvoices.mockResolvedValueOnce([{ ...onFile("15", "2026-05-10", "ANIL GUPTA"), businessId: "2" }]);
    review(bill("15", "2026-05-10"));
    expect(await within(rowOf("15")).findByText("Ready")).toBeInTheDocument();
    expect(screen.queryByText("Duplicate")).toBeNull();
  });

  it("leaves a sale Ready when the bill on file of its number, day and party is a purchase", async () => {
    // An old-gold exchange: SHREE JEWELLERS' purchase 1 of the day and the sale 1 to them are two documents.
    fetchAllInvoices.mockResolvedValueOnce([onFile("16", "2026-05-10", "SHREE JEWELLERS", "", "INWARD")]);
    review(bill("16", "2026-05-10", "SHREE JEWELLERS"));
    expect(await within(rowOf("16")).findByText("Ready")).toBeInTheDocument();
    expect(screen.queryByText("Duplicate")).toBeNull();
  });
});

describe("a sheet that names a GSTIN no firm has (full review of PR 2, R3-M4)", () => {
  it("is \"No Business\", saying so, under the firm its title names", async () => {
    review({ ...bill("300", "2026-02-06", "MUMBAI GEMS"), firmGSTIN: "27ABCDE1234F1Z0" }, bill("301", "2026-02-06"));
    await screen.findByRole("button", { name: "Import 1 Invoice" });
    const row = rowOf("300");
    expect(within(row).getByText("No Business")).toBeInTheDocument();
    expect(within(row).queryByLabelText("Firm matched")).toBeNull();
    expect(within(row).getAllByTitle("No firm on file has GSTIN 27ABCDE1234F1Z0.").length).toBeGreaterThan(0);
  });
});

describe("a purchase on file by the server's one inward rule (M28; full review of PR 2, R3-M3)", () => {
  // SHREE SUPPLIERS' SJ-101 of 2026-05-01 is on file, typed on the inward form. A register lists it as "SJ/101", or
  // under the day it reached the shop: "Ready", ticked, and then the server skipped it as on file.
  const supplier = "08AAACS1234A1Z2";
  const purchase = (number: string, day: string, customerGST = supplier) =>
    bill(number, day, "SHREE SUPPLIERS", { type: "INWARD", customerGST });
  const onFileOnly = (...rows: object[]) => fetchAllInvoices.mockImplementation(async (filters?: { typeFilter?: string }) =>
    (filters?.typeFilter === "INWARD" ? rows : []));
  const restore = () => fetchAllInvoices.mockImplementation(async () => [{ invoiceNumber: "1", businessId: "1",
    invoice_date: "2025-04-01", type: "OUTWARD", customerName: "ANIL GUPTA" }]);
  afterEach(restore);

  it("finds it under another spelling of its number", async () => {
    onFileOnly(onFile("SJ-101", "2026-05-01", "SHREE SUPPLIERS", supplier, "INWARD"));
    review(purchase("SJ/101", "2026-05-01"));
    expect(await within(rowOf("SJ/101")).findByText("Duplicate")).toBeInTheDocument();
  });

  it("finds it under another day of its financial year, fetching the purchases of that year", async () => {
    onFileOnly(onFile("SJ-101", "2026-05-01", "SHREE SUPPLIERS", supplier, "INWARD"));
    review(purchase("SJ-101", "2026-05-10"));
    expect(await within(rowOf("SJ-101")).findByText("Duplicate")).toBeInTheDocument();
    expect(fetchAllInvoices).toHaveBeenCalledWith(expect.objectContaining({ typeFilter: "INWARD", startDate: "2026-04-01",
                                                                            endDate: "2027-03-31" }));
  });

  it("leaves the same number of another year, or of another supplier, Ready", async () => {
    onFileOnly(onFile("SJ-101", "2025-05-01", "SHREE SUPPLIERS", supplier, "INWARD"),
               onFile("SJ-102", "2026-05-01", "RAJ BULLION", "08AAACR1234A1Z3", "INWARD"));
    review(purchase("SJ-101", "2026-05-10"), purchase("SJ/102", "2026-05-10"));
    expect(await screen.findByRole("button", { name: "Import 2 Invoices" })).toBeEnabled();
    expect(screen.queryByText("Duplicate")).toBeNull();
  });
});

describe("a GSTIN whose check digit fails (full review of PR 2, R3-I4)", () => {
  // One character of a supplier's GSTIN mistyped: 08ABCDE1234F1Z9 (its check digit is 0). Ready and ticked, the
  // purchase was booked with its input credit under a GSTIN no supplier's return will match. AI import leaves such a
  // bill out of Create All (A-11).
  it("is a row to fix, unticked, in AI import's words, and the pencil corrects it", async () => {
    review(bill("SJ-9", "2026-05-10", "SHREE SUPPLIERS", { type: "INWARD", customerGST: "08ABCDE1234F1Z9" }),
           bill("43", "2026-05-10"));
    await screen.findByRole("button", { name: "Import 1 Invoice" });
    const row = rowOf("SJ-9");
    expect(within(row).getByText("Check GSTIN")).toBeInTheDocument();
    expect(within(row).getByRole("checkbox")).not.toBeChecked();
    expect(within(row).getByTitle(/^This GSTIN looks misread: Check digit doesn't match/)).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button"));
    fireEvent.change(row.querySelectorAll('input[type="text"]')[1], { target: { value: "08ABCDE1234F1Z0" } });
    fireEvent.click(within(row).getAllByRole("button")[0]);
    expect(await within(row).findByText("New Customer")).toBeInTheDocument();
    expect(within(row).getByRole("checkbox")).toBeChecked();
  });

  it("leaves a placeholder alone: \"URP\" is no GSTIN, not a misread one", async () => {
    review(bill("44", "2026-05-10", "KAMLA DEVI", { customerGST: "URP" }));
    expect(await within(rowOf("44")).findByText("Ready")).toBeInTheDocument();
  });
});

describe("a line no one gave a GST rate (full review of PR 2, R3-C1)", () => {
  // No GST Rate column (the Smart Template has none) and a commodity not in the product list: the parser sends the line
  // with no rate, and the server refuses it. An edit of its weight made it 0%, and it was booked at 0% GST, no HSN.
  const noRate = () => ({ ...bill("41", "2026-05-10"),
    items: [{ productName: "Gold Ornament", hsn: "", gstRate: null as number | null, qty: 10, rate: 6000, unit: "",
              taxable: 60000, amount: 60000, cgst: 0, sgst: 0, igst: 0 }],
    subtotal: 60000, totalCGST: 0, totalSGST: 0, totalIGST: 0, total: 60000, totalFromSheet: false });

  it("is a row to fix, unticked, saying why", async () => {
    review(noRate(), bill("42", "2026-05-10"));
    await screen.findByRole("button", { name: "Import 1 Invoice" });
    const row = rowOf("41");
    expect(within(row).getByText("No GST rate")).toBeInTheDocument();
    expect(within(row).getByRole("checkbox")).not.toBeChecked();
    expect(within(row).getByRole("checkbox")).toBeDisabled();
    expect(within(row).getByTitle(/Gold Ornament has no GST rate/)).toBeInTheDocument();
  });

  it("stays so after an edit of its weight, and the post never carries it at 0%", async () => {
    review(noRate(), bill("42", "2026-05-10"));
    await screen.findByRole("button", { name: "Import 1 Invoice" });
    const row = rowOf("41");
    fireEvent.click(within(row).getByRole("button"));
    fireEvent.change(within(row).getByLabelText("Line 1 quantity"), { target: { value: "10.5" } });
    fireEvent.click(within(row).getAllByRole("button")[0]);
    expect(within(row).getByText("?")).toBeInTheDocument();
    expect(within(row).getByText("No GST rate")).toBeInTheDocument();
    expect(within(row).getByRole("checkbox")).not.toBeChecked();
    apiPost.mockClear();
    apiPost.mockResolvedValueOnce({ data: { created: 1, skipped: 0, errors: [], error_count: 0, already_on_file: [],
      already_on_file_count: 0, created_bills: [{ row: 0 }] } });
    fireEvent.click(screen.getByRole("button", { name: "Import 1 Invoice" }));
    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    const sent = apiPost.mock.calls.at(-1)![1].invoices;
    expect(sent.map((inv: { invoiceNumber: string }) => inv.invoiceNumber)).toEqual(["42"]);
    expect(sent.flatMap((inv: { items: { gstRate: number | null }[] }) => inv.items.map((i) => i.gstRate))).not.toContain(0);
  });
});

describe("the review's ticks, totals and dates (review of P2-G3b, M-6)", () => {
  it("posts exactly the rows ticked, by their place in the sheet", async () => {
    apiPost.mockResolvedValueOnce({ data: { created: 2, skipped: 0, errors: [], error_count: 0, already_on_file: [],
      already_on_file_count: 0, created_bills: [{ row: 0 }, { row: 1 }] } });
    review(bill("21", "2026-05-10"), bill("21", "2026-05-11", "KAMLA DEVI"), bill("23", "2026-05-12"));
    await screen.findByRole("button", { name: /Import 3 Invoices/ });
    fireEvent.click(within(rowOf("2026-05-11")).getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /Import 2 Invoices/ }));
    await vi.waitFor(() => expect(apiPost).toHaveBeenCalledWith("invoices/bulk-import/", expect.objectContaining({
      invoices: [expect.objectContaining({ invoiceNumber: "21", invoice_date: "2026-05-10" }),
                 expect.objectContaining({ invoiceNumber: "23", invoice_date: "2026-05-12" })] })));
  });

  it("unticks and ticks every row at once, and totals only the rows ticked", async () => {
    review(bill("24", "2026-05-10"), bill("25", "2026-05-11"));
    await screen.findByRole("button", { name: /Import 2 Invoices/ });
    fireEvent.click(screen.getByRole("button", { name: "Deselect All" }));
    expect(screen.getAllByRole("checkbox").filter((box) => (box as HTMLInputElement).checked)).toHaveLength(0);
    expect(screen.getByRole("button", { name: /Import 0 Invoices/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Select All" }));
    expect(screen.getByRole("button", { name: /Import 2 Invoices/ })).toBeEnabled();
    fireEvent.click(within(rowOf("2026-05-11")).getByRole("checkbox"));
    expect(screen.getByText("Selected Total (1 invoices)")).toBeInTheDocument();
    expect(screen.getByText(/of 2 invoices selected/)).toHaveTextContent("1 of 2 invoices selected (₹10,300.00)");
  });

  it("takes the same number on another date for another bill: April's bill 1 isn't last April's", async () => {
    // ANIL GUPTA's bill 1 of 2025-04-01 is on file.
    review(bill("1", "2026-04-01"));
    expect(await screen.findByRole("button", { name: /Import 1 Invoice\b/ })).toBeEnabled();
    expect(screen.queryByText("Duplicate")).not.toBeInTheDocument();
  });

  it("leaves a date it couldn't read out of the dates it checks", async () => {
    review(bill("26", "31-02-2026"), bill("27", "2026-05-10"), bill("28", "2026-05-12"));
    expect(await screen.findByText("Fix date")).toBeInTheDocument();
    expect(fetchAllInvoices).toHaveBeenLastCalledWith(expect.objectContaining({ startDate: "2026-05-10", endDate: "2026-05-12" }));
  });
});

describe("a sale's HSN code GSTR-1 won't take (PR 1's hand-on to PR 2, C-19)", () => {
  // GSTR-1's HSN summary takes codes of 4, 6 or 8 digits, and "71131" went into the portal file unremarked. The bill
  // form and AI import warn of it; the Excel review didn't. Each line's HSN is the one bulk import books: the sheet's,
  // or for a blank one its product's, which the parser fills from the product list as the server does.
  const withHsn = (number: string, type: "OUTWARD" | "INWARD", ...hsns: string[]) => ({
    ...bill(number, "2026-05-12", "KAMLA DEVI", { type }),
    items: hsns.map((hsn, i) => ({ ...bill(number, "2026-05-12").items[0], productName: ["Gold Ornaments", "Gold Chain"][i], hsn })),
  });
  const warningOf = (number: string) => within(rowOf(number)).queryByTitle(/^GSTR-1 takes HSN codes/);

  it("warns on a sale's row, which stays Ready, ticked and imported", async () => {
    apiPost.mockClear();
    apiPost.mockResolvedValueOnce({ data: { created: 3, skipped: 0, errors: [], error_count: 0, already_on_file: [],
      already_on_file_count: 0, created_bills: [{ row: 0 }, { row: 1 }, { row: 2 }] } });
    review(withHsn("H1", "OUTWARD", "71131", "711319"), withHsn("H2", "OUTWARD", ""), withHsn("H3", "OUTWARD", "711319", "7113"));
    await screen.findByRole("button", { name: "Import 3 Invoices" });
    const row = rowOf("H1");
    expect(within(row).getByText("Check HSN")).toBeInTheDocument();
    expect(warningOf("H1")).toHaveAttribute("title", "GSTR-1 takes HSN codes of 4, 6 or 8 digits: Gold Ornaments has 71131. "
      + "Correct it in the sheet, or in Products if the sheet gives none, then upload the file again.");
    expect(within(row).getByText("Ready")).toBeInTheDocument();
    expect(within(row).getByRole("checkbox")).toBeChecked();
    // A blank one too.
    expect(warningOf("H2")).toHaveAttribute("title", expect.stringContaining("Gold Ornaments has none."));
    // Codes of 4, 6 or 8 digits: none.
    expect(warningOf("H3")).toBeNull();
    expect(within(rowOf("H3")).queryByText("Check HSN")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Import 3 Invoices" }));
    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(apiPost.mock.calls.at(-1)![1].invoices.map((inv: { invoiceNumber: string }) => inv.invoiceNumber))
      .toEqual(["H1", "H2", "H3"]);
  });

  it("gives a duplicate's row none: struck through, it isn't imported (HSN review, HSN-5)", async () => {
    // ANIL GUPTA's bill 1 of 2025-04-01 is on file.
    review({ ...withHsn("1", "OUTWARD", "71131"), invoice_date: "2025-04-01", customerName: "ANIL GUPTA" },
           withHsn("H5", "OUTWARD", "71131"));
    // Its row by its status: the ledger's count cell says "1" too.
    const duplicate = (await screen.findByText("Duplicate")).closest("tr")!;
    expect(within(duplicate).getByText("2025-04-01")).toBeInTheDocument();
    expect(within(duplicate).queryByText("Check HSN")).toBeNull();
    // A row held to fix keeps it: its file goes again anyway.
    expect(within(rowOf("H5")).getByText("Check HSN")).toBeInTheDocument();
  });

  it("leaves a warned row's tick for the person to take off (the review's probe D2, HSN-6)", async () => {
    review(withHsn("H6", "OUTWARD", "71131"));
    await screen.findByRole("button", { name: "Import 1 Invoice" });
    const box = within(rowOf("H6")).getByRole("checkbox");
    expect(box).toBeEnabled();
    fireEvent.click(box);
    expect(box).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Import 0 Invoices" })).toBeDisabled();
  });

  it("gives a purchase none: a supplier's code blocks no filing of the firm's", async () => {
    review(withHsn("H4", "INWARD", "71131", ""));
    expect(await within(rowOf("H4")).findByText("Ready")).toBeInTheDocument();
    expect(warningOf("H4")).toBeNull();
    expect(within(rowOf("H4")).queryByText("Check HSN")).toBeNull();
  });
});
