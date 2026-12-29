/**
 * The invoice page's CSV goes to the review, as an .xlsx does (review of P2-G3a, R0): the server's CSV route read 8 of
 * the page's 14 columns, checked no total and showed nothing before booking. A CSV names no firm, so it asks for one.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx-js-style";
import type { ImportReadyInvoice } from "@/utils/parseInvoiceExcel";

const { fetchAllInvoices, store, toast, useCustomers } = vi.hoisted(() => ({
  toast: vi.fn(),
  fetchAllInvoices: vi.fn(async () => []),
  useCustomers: vi.fn(),
  store: {
    businesses: { items: [{ id: "1", name: "AARAV JEWELLERS", gst_number: "08AARAV1234A1ZM" },
                          { id: "2", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }] },
    customers: { items: [], refetch: () => {} },
    products: { items: [] as { name: string; hsn: string; gstRate: number; defaultUnit: string }[], isLoading: false },
  },
}));
vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useBusinesses: () => store.businesses,
  useCustomers: () => useCustomers() ?? store.customers,
  useProducts: () => store.products,
  fetchAllInvoices,
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));

import ImportPage from "./ImportPage";

function Review() {
  const { parsedInvoices } = useLocation().state as { parsedInvoices: ImportReadyInvoice[] };
  return <>
    <p>review: {parsedInvoices.map((i) => `${i.invoiceNumber} ${i.invoice_date} ${i.firmName} ${i.firmGSTIN}`).join("; ")}</p>
    <p>heads: {parsedInvoices.map((i) => `CGST ${i.totalCGST} SGST ${i.totalSGST} IGST ${i.totalIGST}`).join("; ")}</p>
    <p>units: {parsedInvoices.flatMap((i) => i.items.map((line) => line.unit)).join(", ")}</p>
    <p>hsn: {parsedInvoices.flatMap((i) => i.items.map((line) => `${line.hsn} at ${line.gstRate}%`)).join(", ")}</p>
  </>;
}

const tree = () => <MemoryRouter initialEntries={["/billing/invoice/import"]}>
  <Routes>
    <Route path="/billing/invoice/import" element={<ImportPage type="invoice" />} />
    <Route path="/billing/import/review" element={<Review />} />
  </Routes>
</MemoryRouter>;

function page() {
  return render(tree());
}

const upload = (csv: string, name = "bills.csv") => fireEvent.change(document.getElementById("file-input")!,
  { target: { files: [new File([csv], name, { type: "text/csv" })] } });
const csv = "Bill No.,Invoice Date,Party Name,GST Number,Commodity,Qty (gm),Rate (₹/gm)\n"
  + "100,06-02-2026,Rajesh Kumar,,Gold Ornaments,1,5000\n";

describe("the invoice import page on opening (review of P2-G3b)", () => {
  it("opening the invoice import page loads no invoices and no customer list", async () => {
    // Every sheet opens the review, which checks its own duplicates: the page's own preview never ran, yet it fetched
    // every invoice on file each time it opened.
    page();
    expect(await screen.findByText("Drag & drop your file")).toBeInTheDocument();
    await act(async () => {});
    expect(fetchAllInvoices).not.toHaveBeenCalled();
    expect(useCustomers).not.toHaveBeenCalled();
  });
});

describe("the invoice page's CSV (review of P2-G3a, R0)", () => {
  it("opens the review with its bills, under the firm picked", async () => {
    page();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
    upload(csv);
    expect(await screen.findByText("review: 100 2026-02-06 AARAV JEWELLERS 08AARAV1234A1ZM")).toBeInTheDocument();
  });

  it("takes a file whose extension is in capitals", async () => {
    page();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
    upload(csv, "BILLS.CSV");
    expect(await screen.findByText(/^review: 100 2026-02-06/)).toBeInTheDocument();
  });

  it("asks for the firm first: a CSV names none", () => {
    page();
    upload(csv);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Pick the firm these invoices are for" }));
    expect(screen.queryByText(/^review:/)).not.toBeInTheDocument();
  });

  it("clears the box after each pick, so the same file picked again is read (review of P2-G3b, M-1)", async () => {
    // A browser sends no change for the file the box still holds, so "pick the firm, then upload the file again" did
    // nothing with the same file. jsdom always sends one: the clearing itself is what's checked.
    page();
    const cleared = vi.fn();
    Object.defineProperty(document.getElementById("file-input")!, "value", { configurable: true, get: () => "", set: cleared });
    upload(csv);
    expect(cleared).toHaveBeenCalledWith("");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
    upload(csv);
    expect(await screen.findByText(/^review: 100 2026-02-06/)).toBeInTheDocument();
  });

  it("never sends one to the server's CSV route: a sheet with no bills can't be imported from here", async () => {
    page();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
    upload("Bill No.,Invoice Date,Party Name,GST Number,Commodity,Qty (gm),Rate (₹/gm)\n");
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "No Invoices Found" })));
    expect(screen.getByRole("button", { name: /Import Records/ })).toBeDisabled();
  });
});

// One sheet's rows as an .xlsx file, `top` above its headings (a firm's name, its "GSTIN:" row).
function workbook(rows: unknown[][], top: string[][] = [], name = "bills.xlsx") {
  return tabs([["Sheet1", [...top, ...rows]]], name);
}
// A workbook of named tabs, each its rows.
function tabs(sheets: [string, unknown[][]][], name = "register.xlsx") {
  const wb = XLSX.utils.book_new();
  for (const [tab, rows] of sheets) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), tab);
  return new File([XLSX.write(wb, { type: "array", bookType: "xlsx" })], name);
}
const pick = (file: File) => fireEvent.change(document.getElementById("file-input")!, { target: { files: [file] } });
// The refusal of a file whose sheet names another GSTIN than the firm picked's, AARAV JEWELLERS's (M-a).
const anotherFirm = (sheet: string, gstin: string) => expect.objectContaining({
  title: "This file is for another firm", variant: "destructive",
  description: `Its sheet ${sheet} is for GSTIN ${gstin}, not AARAV JEWELLERS (08AARAV1234A1ZM). Pick that firm, or `
    + `"Auto-detect (match GSTIN)" to import each sheet under its own firm, then upload the file again.` });
const headings = ["Bill No.", "Invoice Date", "Party Name", "GST Number", "Commodity", "Qty", "Rate", "GST Rate"];
// MUMBAI GEMS is a 27 (Maharashtra) buyer; both firms are 08 (Rajasthan).
const billRow = (bill: string) => [bill, "06-02-2026", "MUMBAI GEMS", "27ABCDE1234F1Z0", "Gold Ornaments", 1, 10000, 3];
const row = billRow("200");

describe("a sale to a buyer in another State, under the firm picked (review of P2-G3b, C-1)", () => {
  // AARAV JEWELLERS is 08, Rajasthan; MUMBAI GEMS 27, Maharashtra. A CSV names no firm GSTIN, so its heads were worked
  // out as an intra-state sale's, the firm put on after; the server reads the place of supply off them (B-05) and
  // booked CGST 150 + SGST 150 where IGST 300 was due.
  const sale = "Bill No.,Invoice Date,Party Name,GST Number,Commodity,Qty,Rate,GST Rate\n"
    + "200,06-02-2026,MUMBAI GEMS,27ABCDE1234F1Z0,Gold Ornaments,1,10000,3%\n";

  it("works out a CSV's heads against the firm's State: IGST, no CGST or SGST", async () => {
    page();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
    upload(sale);
    expect(await screen.findByText("heads: CGST 0 SGST 0 IGST 300")).toBeInTheDocument();
  });

  it("does so for a sheet that names no GSTIN", async () => {
    page();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
    pick(workbook([headings, row]));
    expect(await screen.findByText("review: 200 2026-02-06 AARAV JEWELLERS 08AARAV1234A1ZM")).toBeInTheDocument();
    expect(screen.getByText("heads: CGST 0 SGST 0 IGST 300")).toBeInTheDocument();
  });

  // The app's Excel report saved as CSV keeps its "GSTIN:" row (review of P2-G3b's fix round, M-b; M-a's CSV half).
  const report = (title: string, gstin: string) =>
    [title, `GSTIN: ${gstin}`, headings.join(","), billRow("204").join(",")].join("\n") + "\n";

  it("puts the firm picked on a CSV whose GSTIN row names that firm's own GSTIN", async () => {
    page();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
    upload(report("MAIN BRANCH", "08AARAV1234A1ZM"), "report.csv");
    expect(await screen.findByText("review: 204 2026-02-06 AARAV JEWELLERS 08AARAV1234A1ZM")).toBeInTheDocument();
    expect(screen.getByText("heads: CGST 0 SGST 0 IGST 300")).toBeInTheDocument();
  });

  it("refuses a CSV whose GSTIN row names another GSTIN, as it refuses a workbook's sheet: a bill is its seller's", async () => {
    toast.mockClear();
    page();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
    upload(report("MUMBAI BRANCH", "27AARAV1234A1ZK"), "report.csv");
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(anotherFirm("MUMBAI BRANCH", "27AARAV1234A1ZK")));
    expect(screen.queryByText(/^review:/)).not.toBeInTheDocument();
  });

  it("keeps the heads a file gives: the bill as issued (B-05)", async () => {
    page();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
    upload("Bill No.,Invoice Date,Party Name,GST Number,Commodity,Qty,Rate,GST Rate,CGST (₹),SGST (₹)\n"
      + "200,06-02-2026,MUMBAI GEMS,27ABCDE1234F1Z0,Gold Ornaments,1,10000,3%,150,150\n");
    expect(await screen.findByText("heads: CGST 150 SGST 150 IGST 0")).toBeInTheDocument();
  });
});

describe("the page's rules no test held (review of P2-G3b, M-6)", () => {
  it("gives each line its product's unit, which the review shows and the server stores (A-15)", async () => {
    store.products.items = [{ name: "Gold Ornaments", hsn: "711319", gstRate: 3, defaultUnit: "ct" }];
    try {
      page();
      fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
      upload(csv);
      expect(await screen.findByText("units: ct")).toBeInTheDocument();
    } finally {
      store.products.items = [];
    }
  });

  it("reads a file dropped before the product list is in once it is, as the server books it (HSN review, HSN-4)", async () => {
    // Read at once with no list, a blank HSN the server books as its product's was "none" in the review ("Check HSN"),
    // and the line had no rate ("No GST rate") and no unit.
    store.products = { items: [], isLoading: true };
    try {
      const view = page();
      fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
      upload(csv);
      expect(await screen.findByText(/Reading your product list first/)).toBeInTheDocument();
      expect(screen.queryByText(/^review:/)).toBeNull();
      store.products = { items: [{ name: "Gold Ornaments", hsn: "711319", gstRate: 3, defaultUnit: "ct" }], isLoading: false };
      view.rerender(tree());
      expect(await screen.findByText("hsn: 711319 at 3%")).toBeInTheDocument();
      expect(screen.getByText("units: ct")).toBeInTheDocument();
    } finally {
      store.products = { items: [], isLoading: false };
    }
  });

  it("takes BILLS.XLSX for a workbook, which names its firm: no firm is asked for", async () => {
    page();
    pick(workbook([headings, row], [["KIRAN GOLD HOUSE"], ["GSTIN: 08AAGPL3375F1ZO"]], "BILLS.XLSX"));
    expect(await screen.findByText("review: 200 2026-02-06 KIRAN GOLD HOUSE 08AAGPL3375F1ZO")).toBeInTheDocument();
  });
});

const NOTHING_READ = "Couldn't read any invoices from this file. Save it from Excel as .xlsx or CSV, with the template's "
  + "headings.";

describe("the page's words for a file (review of P2-G3b, S-3)", () => {
  // A CSV comes this way too, so "Excel Parsed" and "this Excel file" were wrong for one.
  it("says the file was read", async () => {
    toast.mockClear();
    page();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
    upload(csv);
    expect(await screen.findByText(/^review: 100/)).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "File Read", description: "Found 1 invoices from 1 firm(s)" }));
  });

  it("says no invoices were found in the file", async () => {
    toast.mockClear();
    page();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
    upload("Bill No.,Invoice Date,Party Name\n");
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "No Invoices Found", description: NOTHING_READ })));
  });

  it("says a file that reads as nothing couldn't be read: UTF-16 with no byte-order mark (review of P2-G3b, S-4)", async () => {
    toast.mockClear();
    page();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
    const text = csv.replace(/\n/g, "\r\n");
    pick(new File([Uint8Array.from([...text].flatMap((ch) => [ch.charCodeAt(0) & 255, ch.charCodeAt(0) >> 8]))], "bills.txt.csv"));
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "No Invoices Found", description: NOTHING_READ })));
  });

  it("says the file couldn't be read", async () => {
    toast.mockClear();
    page();
    // A workbook's opening bytes, and then none of one.
    pick(new File([Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...Array(600).fill(7)])], "bills.xls"));
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Parse Error", description: "Could not read this file. Check the format." })));
  });

  it("says a workbook locked with a password is locked, and what to do, as the server says it (full review of PR 2, R3-M1)", async () => {
    // An .xlsx saved with a password is a container of its encrypted package: "Could not read this file. Check the
    // format." said nothing of the password.
    toast.mockClear();
    const cfb = XLSX.CFB.utils.cfb_new();
    XLSX.CFB.utils.cfb_add(cfb, "/EncryptionInfo", new Uint8Array([4, 0, 4, 0, 0x40, 0, 0, 0]));
    XLSX.CFB.utils.cfb_add(cfb, "/EncryptedPackage", new Uint8Array(64));
    page();
    pick(new File([new Uint8Array(XLSX.CFB.write(cfb, { type: "array" }) as number[])], "bills.xlsx"));
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Parse Error",
      description: "This workbook is locked with a password. Remove its password, or save it as .xlsx or CSV, then upload it." })));
  });
});

describe("the page's column help (A-15's Excel half)", () => {
  it("says Qty and Rate are in each line's own unit, its product's, not grams", () => {
    page();
    expect(screen.getByText("Qty")).toBeInTheDocument();
    expect(screen.getByText("Rate (₹ per unit)")).toBeInTheDocument();
    expect(screen.queryByText(/\(gm\)|₹\/gm/)).not.toBeInTheDocument();
    expect(screen.getByText(/Qty and Rate are in each line's own unit/)).toBeInTheDocument();
  });
});

describe("a workbook that names its firms by name only, nothing picked (review of P2-G3b's fix round, I-a)", () => {
  // C-1's twin: under "Auto-detect" a sheet with no "GSTIN:" row carried no firm GSTIN, so a sale to another State was
  // worked out as CGST + SGST. The review and the server find the firm by the sheet's name, and the server books the
  // place of supply from those heads.
  it("gives each sheet named by its tab its firm, and works out its heads against that firm's State", async () => {
    page();
    pick(tabs([["AARAV JEWELLERS", [headings, billRow("200")]], ["KIRAN GOLD HOUSE", [headings, billRow("300")]]]));
    expect(await screen.findByText("review: 200 2026-02-06 AARAV JEWELLERS 08AARAV1234A1ZM; "
      + "300 2026-02-06 KIRAN GOLD HOUSE 08AAGPL3375F1ZO")).toBeInTheDocument();
    expect(screen.getByText("heads: CGST 0 SGST 0 IGST 300; CGST 0 SGST 0 IGST 300")).toBeInTheDocument();
  });

  it("does so for a sheet named by its title row, and for the template's \"GSTIN: (blank)\", which is no GSTIN", async () => {
    page();
    pick(tabs([["Sheet1", [["AARAV JEWELLERS"], headings, billRow("201")]],
               ["Sheet2", [["KIRAN GOLD HOUSE"], ["GSTIN: (blank)"], headings, billRow("301")]]]));
    expect(await screen.findByText("review: 201 2026-02-06 AARAV JEWELLERS 08AARAV1234A1ZM; "
      + "301 2026-02-06 KIRAN GOLD HOUSE 08AAGPL3375F1ZO")).toBeInTheDocument();
    expect(screen.getByText("heads: CGST 0 SGST 0 IGST 300; CGST 0 SGST 0 IGST 300")).toBeInTheDocument();
  });

  it("keeps a sheet's own heads (B-05)", async () => {
    page();
    pick(tabs([["AARAV JEWELLERS", [[...headings, "CGST", "SGST"], [...billRow("202"), 150, 150]]]]));
    expect(await screen.findByText("review: 202 2026-02-06 AARAV JEWELLERS 08AARAV1234A1ZM")).toBeInTheDocument();
    expect(screen.getByText("heads: CGST 150 SGST 150 IGST 0")).toBeInTheDocument();
  });

  it("leaves a sheet named for no firm as it is, for the review's \"No Business\"", async () => {
    page();
    pick(tabs([["SOME OTHER SHOP", [headings, billRow("203")]]]));
    expect(await screen.findByText("review: 203 2026-02-06 SOME OTHER SHOP")).toBeInTheDocument();
    expect(screen.getByText("heads: CGST 150 SGST 150 IGST 0")).toBeInTheDocument();
  });
});

describe("a firm picked over a sheet that names another GSTIN (review of P2-G3b's fix round, M-a)", () => {
  // The server books every bill under the firm picked; the review showed the sheet's firm, ticked, with its State's
  // heads, and the Mumbai branch's sale was booked as a Jaipur bill carrying Mumbai's tax. Which firm a bill is the
  // seller's is the user's to say.
  const mumbai = () => workbook([headings, row], [["MUMBAI BRANCH"], ["GSTIN: 27AARAV1234A1ZK"]]);

  it("refuses the file, naming the sheet, its GSTIN and the firm picked: nothing reaches the review", async () => {
    toast.mockClear();
    page();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
    pick(mumbai());
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(anotherFirm("MUMBAI BRANCH", "27AARAV1234A1ZK")));
    expect(screen.queryByText(/^review:/)).not.toBeInTheDocument();
  });

  it("takes that sheet under its own GSTIN when nothing is picked", async () => {
    page();
    pick(mumbai());
    expect(await screen.findByText("review: 200 2026-02-06 MUMBAI BRANCH 27AARAV1234A1ZK")).toBeInTheDocument();
    expect(screen.getByText("heads: CGST 150 SGST 150 IGST 0")).toBeInTheDocument();
  });

  it("imports a sheet that names the firm picked's own GSTIN as before", async () => {
    page();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
    pick(workbook([headings, row], [["AARAV JEWELLERS"], ["GSTIN: 08aarav1234a1zm"]]));
    expect(await screen.findByText("review: 200 2026-02-06 AARAV JEWELLERS 08aarav1234a1zm")).toBeInTheDocument();
    expect(screen.getByText("heads: CGST 0 SGST 0 IGST 300")).toBeInTheDocument();
  });
});
