/**
 * Many bills at once, board 3 (A-32, A-17, A-19): 24 bills read in 32 s ran to about 21 screens of cards, 14 with no
 * firm and 11 with rates to pick, and Create All said "Created 7, 17 failed — Review the failed entries above", each
 * reason inside its card. On a wider screen two or more bills are one table, each row saying what it needs; the reader
 * is mocked, its answers board 3's rows.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AIInvoiceImport from "./AIInvoiceImport";
import { openReads, resetKeptReads } from "@/utils/keptReads";
import { memoryReads } from "@/test/memoryReads";

const KIRAN = { id: 1, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" };
const AARAV = { id: 2, name: "AARAV JEWELLERS", gst_number: "08AARAV1234A1ZM" };

const { data, server, toast, phone } = vi.hoisted(() => ({
  toast: vi.fn(),
  phone: { on: false },
  data: {
    businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" },
      { id: "2", name: "AARAV JEWELLERS", gst_number: "08AARAV1234A1ZM" }] },
    customers: { items: [], refetch: () => {}, error: null },
    products: { items: [] },
  },
  server: {
    post: (() => Promise.resolve({})) as (url: string, body?: unknown) => Promise<unknown>,
    posts: [] as Array<{ url: string; body?: unknown }>,
  },
}));
vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => data.businesses, useCustomers: () => data.customers, useProducts: () => data.products,
}));
vi.mock("@/utils/api", () => ({ default: { post: (url: string, body?: unknown) => { server.posts.push({ url, body }); return server.post(url, body); } } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));

type Line = { product_name: string; quantity: number; rate: number; hsn_code: string; gst_tax_rate: number | null; amount: number };
const line = (rate: number, gst: number | null = 0.03): Line => ({ product_name: "Gold Ornaments 22K", quantity: 1, rate,
  hsn_code: "711319", gst_tax_rate: gst, amount: 0 });

/** A purchase by KIRAN GOLD HOUSE from `party`, as the reader answers it; `top` the answer's other fields. */
function bill(number: string, party: string, lines: Line[], over: Record<string, unknown> = {}, top: Record<string, unknown> = {}) {
  return {
    data: {
      buyer_gst_number: KIRAN.gst_number, buyer_name: KIRAN.name, seller_gst_number: "08BBBBB0000B1ZT", seller_name: party,
      invoice_number: number, invoice_date: "2026-09-11", invoice_date_as_read: "", customer_name: party,
      customer_address: "", customer_gst_number: "08BBBBB0000B1ZT", customer_pan_number: "", customer_mobile_number: "",
      line_items: lines, total_amount: 0, cgst_total: 0, sgst_total: 0, igst_total: 0, ...over,
    },
    matched_business: KIRAN, detected_type: "inward", key_index: null, key_total: null, already_on_file: null, ...top,
  };
}
const LOCKED = "09/2026 is filed and locked for AARAV JEWELLERS — this create would make the books disagree with the "
  + "filed return. Unlock the month on the GST page first (the unlock is audit-logged).";

// Board 3's rows, by the photo's name, and two bills ready to create.
const READS: Record<string, unknown> = {
  "IMG_1187.jpg": bill("1187", "SURAT GOLD", [line(103000)], { total_amount: 106090, cgst_total: 1545, sgst_total: 1545 },
    { matched_business: null, detected_type: null }),
  // Its lines printed with no rate, its tax in the footer.
  "IMG_1188.jpg": bill("1188", "SURAT GOLD", [line(25000, null), line(29250, null)], { total_amount: 55877.5,
    cgst_total: 813.75, sgst_total: 813.75 }),
  "IMG_0412.jpg": bill("0412", "BIKANER SILVER", [line(200000)], { total_amount: 202485, cgst_total: 3000, sgst_total: 3000 }),
  "IMG_0207.jpg": bill("207", "MEHTA GEMS", [line(37791.26)], { invoice_date: "", invoice_date_as_read: "15th of Sept",
    total_amount: 38925 }),
  "IMG_0077.jpg": bill("77", "KAMAL GOLD", [line(10000)], { customer_gst_number: "08ABMCS4821K1ZX", total_amount: 10300 }),
  "IMG_0098.jpg": bill("0098", "RAM LAL SONI", [line(60000)], { seller_gst_number: AARAV.gst_number, seller_name: AARAV.name,
    buyer_gst_number: "", buyer_name: "RAM LAL SONI", customer_gst_number: "", total_amount: 61800 },
  { matched_business: AARAV, detected_type: "outward" }),
  "IMG_0500.jpg": bill("0500", "SURAT GOLD", [line(10000, null), line(5000)], { total_amount: 0 }),
  "IMG_TAX.jpg": bill("0600", "JAIPUR BULLION", [line(210000, 0.015)], { cgst_total: 3150, sgst_total: 3150 }),
  "IMG_J28.jpg": bill("J-28", "JAIPUR BULLION", [line(210000)], { invoice_date: "2026-09-14", total_amount: 216300,
    cgst_total: 3150, sgst_total: 3150 }),
  "IMG_J29.jpg": bill("J-29", "JAIPUR BULLION", [line(100000)], { total_amount: 103000 }),
  "IMG_KA.jpg": bill("KA-9", AARAV.name, [line(100000)], { seller_gst_number: KIRAN.gst_number, seller_name: KIRAN.name,
    buyer_gst_number: AARAV.gst_number, buyer_name: AARAV.name, customer_gst_number: AARAV.gst_number, total_amount: 103000,
    cgst_total: 1500, sgst_total: 1500 }, { detected_type: "outward", inter_firm: true, inter_firm_buyer_business: AARAV,
    firm_match: { seller: "gstin", buyer: "gstin" } }),
  "IMG_LONG.jpg": bill("88", "SHRI GANESH JEWELLERS AND BULLION TRADERS", [line(100000)], { total_amount: 103000 }),
  "IMG_0053.jpg": bill("53", "PATEL DIAMONDS", [line(100000)], { total_amount: 103000 },
    { already_on_file: { id: 454, message: "Bill 53 of 11-09-2026 is already on file." } }),
  // KIRAN's sales to a walk-in, one line's HSN 71131, the other's none: GSTR-1 takes neither (HSN review, HSN-2).
  ...Object.fromEntries([["IMG_H1.jpg", "H-1", "71131"], ["IMG_H2.jpg", "H-2", ""]].map(([photo, number, hsn_code]) => [photo,
    bill(number, "LOCAL BUYER", [{ ...line(10000), hsn_code }], { seller_gst_number: KIRAN.gst_number, seller_name: KIRAN.name,
      buyer_gst_number: "", buyer_name: "LOCAL BUYER", customer_gst_number: "", total_amount: 10300, cgst_total: 150,
      sgst_total: 150 }, { detected_type: "outward" })])),
};
/** The bill reader's answer to IMG_0331.heic: busy. */
const BUSY = { response: { status: 503, data: { error: "The bill reader is busy. Try again in a minute." } } };

let unreadable: Set<string>;
let refuse: (bill: { invoice_number: string }, sent: FormData) => unknown;
beforeEach(() => {
  toast.mockClear();
  phone.on = false;
  server.posts = [];
  unreadable = new Set(["IMG_0331.heic"]);
  refuse = (b) => (b.invoice_number === "0098" ? { response: { status: 400, data: { detail: LOCKED } } } : null);
  server.post = (url, body) => {
    const fd = body as FormData;
    if (url === "ai/invoice/process/") {
      const name = (fd.get("image") as File).name;
      return unreadable.has(name) ? Promise.reject(BUSY) : Promise.resolve({ data: READS[name] });
    }
    const sent = JSON.parse(String(fd.get("invoice_data")));
    const no = refuse(sent, fd);
    return no ? Promise.reject(no) : Promise.resolve({ data: { invoice_id: 77, invoice_number: sent.invoice_number } });
  };
  resetKeptReads();
  URL.createObjectURL = vi.fn(() => "blob:scan");
  URL.revokeObjectURL = vi.fn();
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});
afterEach(() => { localStorage.clear(); resetKeptReads(); });

function page() {
  const view = render(<MemoryRouter><AIInvoiceImport /></MemoryRouter>);
  const input = view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const drop = (...names: string[]) => fireEvent.change(input, { target: { files: names.map((name, i) =>
    new File([`jpeg ${name}`], name, { type: name.endsWith(".heic") ? "image/heic" : "image/jpeg", lastModified: i + 1 })) } });
  return { ...view, drop };
}
/** The bills dropped, each read (or not): the table shows every bill while any is being read. */
async function readAll(...names: string[]) {
  const view = page();
  view.drop(...names);
  await waitFor(() => {
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.queryByText("Reading…")).toBeNull();
  }, { timeout: 5000 });
  return view;
}
const table = () => screen.getByRole("table");
/** A bill's row, by its number (or, unread, its photo's name). */
const row = (text: string) => within(table()).getByText(text, { selector: "td, td *" }).closest("tr")!;
const cells = (tr: HTMLElement) => [...tr.querySelectorAll("td")].map((td) => td.textContent);
const shownBills = () => within(table()).getAllByRole("row").slice(1).filter((tr) => tr.querySelectorAll("td").length === 9)
  .map((tr) => tr.querySelector("td")!.textContent === "—" ? tr.querySelectorAll("td")[4].textContent : tr.querySelector("td")!.textContent);
const filter = (name: RegExp) => within(screen.getByRole("group", { name: "Show" })).getByRole("button", { name });
const creates = () => server.posts.filter((p) => p.url === "ai/invoice/create/");
const footer = () => screen.getByRole("button", { name: /^Create the \d+ ready bills?$/ });

describe("many bills in one table (board 3)", () => {
  it("shows two or more bills in one table, with the board's columns", async () => {
    await readAll("IMG_J28.jpg", "IMG_1187.jpg");
    expect(within(table()).getAllByRole("columnheader").map((th) => th.textContent))
      .toEqual(["Bill", "Date", "Firm", "Type", "Party", "Worked out", "Bill shows", "What to check", ""]);
    fireEvent.click(filter(/^All · 2$/));
    expect(cells(row("J-28"))).toEqual(["J-28", "14-09-2026", "KIRAN GOLD HOUSE", "Purchase", "JAIPUR BULLION",
      "₹2,16,300.00", "₹2,16,300", "", "Review"]);
    // Board 3's row 1187, its firm not found: no type until one is picked (R9; board 3 drew the card's default,
    // "Purchase").
    expect(cells(row("1187"))).toEqual(["1187", "11-09-2026", "Pick a firm", "—", "SURAT GOLD", "₹1,06,090.00",
      "₹1,06,090", "No firm: neither GSTIN is one of ours", "Review"]);
    // The table takes the page: no side cards (board 3 has none); the drop zone stays above it.
    expect(screen.queryByText("How it works")).toBeNull();
    expect(screen.getByText("Drop more or click to add")).toBeInTheDocument();
    // The footer's button in place of the strip's Create All.
    expect(screen.queryByRole("button", { name: /Create All/ })).toBeNull();
    expect(footer()).toHaveTextContent("Create the 1 ready bill");
  });

  it("says 'Type it' for a date the reader couldn't take, and 'Inter-firm' with the selling firm for a bill between ours", async () => {
    await readAll("IMG_0207.jpg", "IMG_KA.jpg");
    fireEvent.click(filter(/^All · 2$/));
    expect(cells(row("207")).slice(0, 4)).toEqual(["207", "Type it", "KIRAN GOLD HOUSE", "Purchase"]);
    expect(cells(row("KA-9")).slice(2, 5)).toEqual(["KIRAN GOLD HOUSE", "Inter-firm", "AARAV JEWELLERS"]);
  });

  it("keeps a bill's number, date, firm and party to one line, a long name cut short with all of it in its title", async () => {
    // A long refusal widened "What to check" until KIRAN GOLD HOUSE took three lines and 11-09-2026 two (the browser
    // check, 1024 and 900 px).
    await readAll("IMG_LONG.jpg", "IMG_J28.jpg");
    fireEvent.click(filter(/^All · 2$/));
    const td = row("88").querySelectorAll("td");
    const [firm, party] = [2, 4].map((i) => td[i].firstElementChild as HTMLElement);
    expect([firm.title, party.title]).toEqual(["KIRAN GOLD HOUSE", "SHRI GANESH JEWELLERS AND BULLION TRADERS"]);
    expect(party).toHaveClass("truncate");
    for (const i of [0, 1, 2, 4]) expect(td[i], `cell ${i}`).toHaveClass("whitespace-nowrap");
  });

  it("cuts a long bill number short with all of it in its title, in board 3's widths (review R4-8)", async () => {
    // At 1024 px "STRESS-2026-27-0001" and a long trade name made the table 1165 px in a 958 px box: "What to check" cut
    // mid-word and Review off to the right.
    await readAll("IMG_LONG.jpg", "IMG_J28.jpg");
    fireEvent.click(filter(/^All · 2$/));
    const number = row("88").querySelector("td")!.firstElementChild as HTMLElement;
    expect(number).toHaveAttribute("title", "88");
    expect(number).toHaveClass("truncate");
    expect(screen.getByRole("table")).toHaveClass("table-fixed");
  });

  it("shows no type for a bill whose type isn't picked, nor counts it ready, until one is picked (R9)", async () => {
    await readAll("IMG_1187.jpg", "IMG_J28.jpg");
    expect(cells(row("1187"))[3]).toBe("—");
    fireEvent.click(within(row("1187")).getByRole("button", { name: "Review" }));
    const card = row("1187").nextElementSibling as HTMLElement;
    fireEvent.change(within(card).getByLabelText("Firm"), { target: { value: "1" } });
    // A firm picked, the type still not: no type, not ready.
    expect([cells(row("1187"))[3], cells(row("1187"))[7]]).toEqual(["—", "Pick Sale or Purchase"]);
    expect(footer()).toHaveTextContent("Create the 1 ready bill");
    fireEvent.click(within(card).getByRole("button", { name: "Sale" }));
    expect(cells(row("1187"))[3]).toBe("Sale");
    expect(footer()).toHaveTextContent("Create the 2 ready bills");
  });

  it("starts the bar's Firm on the firm when there is only one", async () => {
    data.businesses.items = [data.businesses.items[0]];
    try {
      await readAll("IMG_1187.jpg", "IMG_J28.jpg");
      expect(screen.getByLabelText("Firm")).toHaveValue("1");
      // Pressed on Pick, the firm alone: S-3's own case, the button on from the first render (review S3-2).
      fireEvent.click(screen.getByRole("button", { name: "Set for all" }));
      expect(cells(row("1187")).slice(2, 4)).toEqual(["KIRAN GOLD HOUSE", "—"]);
      // The type is still picked by hand (R4's S-3): one more tap when the bills are purchases.
      fireEvent.change(screen.getByLabelText("Type"), { target: { value: "inward" } });
      fireEvent.click(screen.getByRole("button", { name: "Set for all" }));
      expect(screen.getByText("Ready 2")).toBeInTheDocument();
      // Pressed, the Type is back on Pick: a bill read later isn't made a purchase by a press for its firm (S3-3).
      expect(screen.getByLabelText("Type")).toHaveValue("");
    } finally {
      data.businesses.items = [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" },
        { id: "2", name: "AARAV JEWELLERS", gst_number: "08AARAV1234A1ZM" }];
    }
  });

  it("one bill is still its card (board 1)", async () => {
    const view = page();
    view.drop("IMG_J28.jpg");
    expect(await screen.findByRole("button", { name: /^Create purchase/ })).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("on a phone many bills stay cards (board 2)", async () => {
    phone.on = true;
    const view = page();
    view.drop("IMG_J28.jpg", "IMG_J29.jpg");
    expect(await screen.findAllByRole("button", { name: /^Create purchase/ }, { timeout: 5000 })).toHaveLength(2);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("button", { name: /Create All 2/ })).toBeInTheDocument();
  });

  it("starts on 'Needs a look', showing only those and the unread; 'All · N' shows every bill", async () => {
    await readAll("IMG_1187.jpg", "IMG_1188.jpg", "IMG_J28.jpg", "IMG_0331.heic", "IMG_0053.jpg");
    expect(filter(/^Needs a look · 3$/)).toHaveAttribute("aria-pressed", "true");
    expect(shownBills()).toEqual(["1187", "1188", "IMG_0331.heic"]);
    expect(cells(row("IMG_0331.heic"))).toEqual(["—", "—", "—", "—", "IMG_0331.heic", "—", "—",
      "Not read: the bill reader is busy. Try again in a minute.", "Retry"]);
    expect(screen.getByText("For the 3 shown:")).toBeInTheDocument();
    fireEvent.click(filter(/^All · 5$/));
    expect(shownBills()).toEqual(["1187", "1188", "J-28", "IMG_0331.heic", "53"]);
    expect(filter(/^All · 5$/)).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(filter(/^Ready · 1$/));
    expect(shownBills()).toEqual(["J-28"]);
    fireEvent.click(filter(/^On file · 1$/));
    expect(shownBills()).toEqual(["53"]);
    expect(within(row("53")).getByText("Bill 53 of 11-09-2026 is already on file.")).toBeInTheDocument();
  });

  it("the chips say Ready, Needs a look, On file already and Not read: Ready, Needs a look and On file add up to the bills", async () => {
    await readAll("IMG_1187.jpg", "IMG_1188.jpg", "IMG_J28.jpg", "IMG_0331.heic", "IMG_0053.jpg");
    // The bill not read needs a look too, as the filter shows it (Not read is its own chip as well).
    const chips = ["Ready 1", "Needs a look 3", "On file already 1", "Not read 1"];
    for (const chip of chips) expect(screen.getByText(chip)).toBeInTheDocument();
    expect(chips.slice(0, 3).reduce((n, chip) => n + Number(chip.split(" ").pop()), 0)).toBe(5);
    expect(screen.queryByText(/^(Duplicates|Errors|Pending|Processing|Created)/)).toBeNull();
  });

  it("'Needs a look' is one number in the strip and the filter, as board 3 has it (review R4's S-5)", async () => {
    // The strip said "Needs a look 2" beside the filter's "Needs a look · 3" for the same bills.
    await readAll("IMG_1187.jpg", "IMG_1188.jpg", "IMG_J28.jpg", "IMG_0331.heic", "IMG_0053.jpg");
    const strip = Number(screen.getByText(/^Needs a look \d+$/).textContent!.split(" ").pop());
    const shown = Number(filter(/^Needs a look · \d+$/).textContent!.split(" ").pop());
    expect([strip, shown]).toEqual([3, 3]);
    expect(screen.getByText("For the 3 shown:")).toBeInTheDocument();
  });

  it("a bill being fixed stays in view until its card is closed, though it no longer needs a look", async () => {
    await readAll("IMG_1187.jpg", "IMG_1188.jpg", "IMG_J28.jpg");
    expect(shownBills()).toEqual(["1187", "1188"]);
    fireEvent.click(within(row("1188")).getByRole("button", { name: "Review" }));
    // Its card, under its row.
    const card = row("1188").nextElementSibling as HTMLElement;
    for (const rate of within(card).getAllByLabelText("GST rate")) fireEvent.change(rate, { target: { value: "3" } });
    expect(within(row("1188")).queryByText("2 lines have no GST rate")).toBeNull();
    expect(filter(/^Needs a look · 1$/)).toHaveAttribute("aria-pressed", "true");
    expect(shownBills()).toEqual(["1187", "1188"]);
    fireEvent.click(within(card).getByRole("button", { name: "Collapse" }));
    expect(shownBills()).toEqual(["1187"]);
  });

  it("Set for all gives the bills shown the firm and type they lacked, and leaves one found on the bill", async () => {
    // Board 3's rows 1187 (no firm) and 0098 (AARAV JEWELLERS' sale, its month locked) under "Needs a look".
    await readAll("IMG_1187.jpg", "IMG_0098.jpg", "IMG_J28.jpg");
    fireEvent.click(footer());
    await waitFor(() => expect(within(row("0098")).getByText(`Not created: ${LOCKED}`)).toBeInTheDocument());
    expect(shownBills()).toEqual(["1187", "0098"]);
    expect(screen.getByText("For the 2 shown:")).toBeInTheDocument();
    const set = screen.getByRole("button", { name: "Set for all" });
    // Off until a firm or a type is picked: there are two firms.
    expect(screen.getByLabelText("Firm")).toHaveValue("");
    expect(set).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Firm"), { target: { value: "1" } });
    // The Type starts on Pick, not on board 3's Purchase (R4's S-3, the user's choice): the firm only, the type still
    // to pick, and nothing more for Set for all to fill until one is.
    expect(screen.getByLabelText("Type")).toHaveValue("");
    fireEvent.click(set);
    expect(shownBills()).toEqual(["1187", "0098"]);
    expect(cells(row("1187")).slice(2, 4)).toEqual(["KIRAN GOLD HOUSE", "—"]);
    expect(cells(row("1187"))[7]).toBe("Pick Sale or Purchase");
    expect(set).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "inward" } });
    expect(set).toBeEnabled();
    // Back on Pick, the type is left alone again: nothing for Set for all to fill (review S3-2).
    expect(within(screen.getByLabelText("Type")).getByRole("option", { name: "Pick" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "" } });
    expect(set).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "inward" } });
    fireEvent.click(set);
    // Pressed, the Type is back on Pick, so a type picked for one pile is never one a later pile didn't pick (S3-3).
    expect(screen.getByLabelText("Type")).toHaveValue("");
    // 1187 needs nothing more, so it leaves "Needs a look"; 0098 keeps its firm and type, and why it wasn't created.
    expect(shownBills()).toEqual(["0098"]);
    expect(cells(row("0098")).slice(2, 4)).toEqual(["AARAV JEWELLERS", "Sale"]);
    expect(within(row("0098")).getByText(`Not created: ${LOCKED}`)).toBeInTheDocument();
    fireEvent.click(filter(/^Ready · 1$/));
    expect(cells(row("1187")).slice(2, 4)).toEqual(["KIRAN GOLD HOUSE", "Purchase"]);
    // Nothing left to fill.
    expect(set).toBeDisabled();
  });

  it("Set for all gives a type alone to the bills shown that have their firm (review S3-1)", async () => {
    // 1187's firm picked on its card; the bar's Firm left on "Pick a firm", its Type on Purchase.
    await readAll("IMG_1187.jpg", "IMG_J28.jpg");
    fireEvent.click(within(row("1187")).getByRole("button", { name: "Review" }));
    const card = row("1187").nextElementSibling as HTMLElement;
    fireEvent.change(within(card).getByLabelText("Firm"), { target: { value: "1" } });
    const bar = screen.getByText(/^For the \d+ shown:$/).parentElement as HTMLElement;
    expect(within(bar).getByLabelText("Firm")).toHaveValue("");
    fireEvent.change(within(bar).getByLabelText("Type"), { target: { value: "inward" } });
    const set = screen.getByRole("button", { name: "Set for all" });
    expect(set).toBeEnabled();
    fireEvent.click(set);
    expect(cells(row("1187")).slice(2, 4)).toEqual(["KIRAN GOLD HOUSE", "Purchase"]);
  });

  it("'3 lines with no rate' and Apply set 3% on those lines only (board 3's '11 lines with no rate')", async () => {
    await readAll("IMG_1188.jpg", "IMG_0500.jpg", "IMG_J28.jpg");
    const slab = screen.getByLabelText("3 lines with no rate");
    expect(slab).toHaveValue("3");
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    // The rate group goes with the last line it counted; the bills are ready, and "Needs a look", emptied, gives way
    // to "All".
    expect(screen.queryByText(/lines? with no rate/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
    expect(filter(/^All · 3$/)).toHaveAttribute("aria-pressed", "true");
    expect(filter(/^Needs a look · 0$/)).toBeDisabled();
    fireEvent.click(within(row("0500")).getByRole("button", { name: "Review" }));
    const card = row("0500").nextElementSibling as HTMLElement;
    expect(within(card).getAllByLabelText("GST rate").map((s) => (s as HTMLSelectElement).value)).toEqual(["3", "3"]);
    expect(footer()).toHaveTextContent("Create the 3 ready bills");
  });

  it("Apply sets the slab picked", async () => {
    await readAll("IMG_0500.jpg", "IMG_J28.jpg");
    fireEvent.change(screen.getByLabelText("1 line with no rate"), { target: { value: "0.25" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    fireEvent.click(within(row("0500")).getByRole("button", { name: "Review" }));
    const card = row("0500").nextElementSibling as HTMLElement;
    expect(within(card).getAllByLabelText("GST rate").map((s) => (s as HTMLSelectElement).value)).toEqual(["0.25", "3"]);
  });

  it("Create the N ready bills creates only the Ready ones", async () => {
    // A-06's total, A-01's tax, A-11's GSTIN and a bill with no firm are left; J-28 and J-29 go.
    await readAll("IMG_J28.jpg", "IMG_J29.jpg", "IMG_0412.jpg", "IMG_TAX.jpg", "IMG_0077.jpg", "IMG_1187.jpg");
    fireEvent.click(footer());
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(creates().map((p) => JSON.parse(String((p.body as FormData).get("invoice_data"))).invoice_number).sort())
      .toEqual(["J-28", "J-29"]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "2 invoices created",
      description: "4 bills left for you to check: each says what it needs." }));
    expect(within(row("0412")).getByText("Total differs from the bill by ₹3,515")).toBeInTheDocument();
    expect(within(row("0600")).getByText("Tax differs from the bill by ₹3,150")).toBeInTheDocument();
    expect(within(row("77")).getByText("Supplier GSTIN fails its check digit")).toBeInTheDocument();
  });

  it("a create the server refuses says why in its row, and the table shows Needs a look (A-17)", async () => {
    await readAll("IMG_0098.jpg", "IMG_J28.jpg", "IMG_J29.jpg");
    // Nothing needs a look yet: it starts on All.
    expect(filter(/^All · 3$/)).toHaveAttribute("aria-pressed", "true");
    expect(filter(/^Needs a look · 0$/)).toBeDisabled();
    fireEvent.click(footer());
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Created 2, 1 failed", description: "Each says why in its row." }));
    expect(filter(/^Needs a look · 1$/)).toHaveAttribute("aria-pressed", "true");
    expect(shownBills()).toEqual(["0098"]);
    const words = within(row("0098")).getByText(`Not created: ${LOCKED}`);
    expect(words.closest("[title]")).toHaveAttribute("title", `Not created: ${LOCKED}`);
  });

  it("a fixed bill is Ready again: its create error goes when it is changed", async () => {
    await readAll("IMG_0098.jpg", "IMG_J28.jpg");
    fireEvent.click(footer());
    await waitFor(() => expect(within(row("0098")).getByText(`Not created: ${LOCKED}`)).toBeInTheDocument());
    fireEvent.click(within(row("0098")).getByRole("button", { name: "Review" }));
    const card = row("0098").nextElementSibling as HTMLElement;
    fireEvent.change(within(card).getByLabelText("Bill date"), { target: { value: "2026-10-02" } });
    expect(within(row("0098")).queryByText(/^Not created/)).toBeNull();
    expect(screen.getByText("Ready 1")).toBeInTheDocument();
    expect(footer()).toHaveTextContent("Create the 1 ready bill");
    expect(footer()).toBeEnabled();
  });

  it("every card's Create waits while the ready bills are created (A-14)", async () => {
    let finish = () => {};
    refuse = () => null;
    const answer = server.post;
    server.post = (url, body) => url === "ai/invoice/create/"
      ? new Promise((resolve) => { finish = () => resolve({ data: { invoice_id: 77, invoice_number: "J-28" } }); })
      : answer(url, body);
    await readAll("IMG_J28.jpg", "IMG_J29.jpg", "IMG_0412.jpg", "IMG_1187.jpg", "IMG_1188.jpg");
    fireEvent.click(within(row("0412")).getByRole("button", { name: "Review" }));
    const card = row("0412").nextElementSibling as HTMLElement;
    expect(within(card).getByRole("button", { name: /^Create purchase/ })).toBeEnabled();
    // A firm picked for 1187, and 1188's lines to rate: Set for all and Apply could run.
    fireEvent.change(within(screen.getByRole("table").closest(".elevated-card") as HTMLElement).getAllByLabelText("Firm")[0],
      { target: { value: "1" } });
    expect(screen.getByRole("button", { name: "Set for all" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled();
    fireEvent.click(footer());
    await waitFor(() => expect(within(card).getByRole("button", { name: /^Create purchase/ })).toBeDisabled());
    // Spinning and off, its count as it began.
    expect(footer()).toBeDisabled();
    expect(footer()).toHaveTextContent("Create the 2 ready bills");
    expect(screen.getByRole("button", { name: "Set for all" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    await act(async () => finish());
  });

  it("the footer says reads are kept on this device, or, when some aren't, that closing the tab loses them", async () => {
    localStorage.setItem("gst_last_user", "7");
    resetKeptReads(memoryReads());
    const kept = await readAll("IMG_J28.jpg", "IMG_J29.jpg");
    await act(() => openReads("7").settled());
    expect(screen.getByText("Reads are kept on this device until you create or remove them: leaving the page loses none."))
      .toBeInTheDocument();
    kept.unmount();
    // Nowhere to keep them: no IndexedDB, or a private window refusing it.
    resetKeptReads(null);
    await readAll("IMG_J28.jpg", "IMG_J29.jpg");
    expect(screen.getByText("Some reads aren't kept on this device: closing this tab loses them.")).toBeInTheDocument();
  });

  it("Review opens the bill's card under its row; Retry reads a failed one again; View opens a bill on file", async () => {
    await readAll("IMG_1187.jpg", "IMG_0331.heic", "IMG_0053.jpg");
    fireEvent.click(within(row("1187")).getByRole("button", { name: "Review" }));
    const card = row("1187").nextElementSibling as HTMLElement;
    expect(within(card).getByLabelText("Bill number")).toHaveValue("1187");
    expect(within(row("1187")).getByRole("button", { name: "Review" })).toHaveAttribute("aria-expanded", "true");
    // The reader answers this time.
    unreadable.clear();
    READS["IMG_0331.heic"] = bill("0331", "JAIPUR BULLION", [line(100000)], { invoice_date: "", total_amount: 103000 });
    fireEvent.click(within(row("IMG_0331.heic")).getByRole("button", { name: "Retry" }));
    expect(await within(table()).findByText("0331")).toBeInTheDocument();
    expect(server.posts.filter((p) => p.url === "ai/invoice/process/")).toHaveLength(4);
    // Read as one on file, it is still to review (review of P2-G5a, I-1): Review opens its card, whose View goes to
    // the bill on file.
    fireEvent.click(filter(/^On file · 1$/));
    expect(within(row("53")).queryByRole("link", { name: "View" })).toBeNull();
    fireEvent.click(within(row("53")).getByRole("button", { name: "Review" }));
    const onFile = row("53").nextElementSibling as HTMLElement;
    expect(within(onFile).getByLabelText("Bill number")).toHaveValue("53");
    expect(within(onFile).getByRole("link", { name: "View →" })).toHaveAttribute("href", "/billing/invoice/454");
  });

  it("counts a bill read as one on file in no Ready, and leaves it to its card's own Create (review of P2-G5a, I-1)", async () => {
    // Bill 58 read as 53, and sale 53 on file: only its card can tell. It said "Ready 2" and "Create the 2 ready bills",
    // and the footer then created one.
    await readAll("IMG_J28.jpg", "IMG_0053.jpg");
    for (const chip of ["Ready 1", "On file already 1"]) expect(screen.getByText(chip)).toBeInTheDocument();
    expect(footer()).toHaveTextContent("Create the 1 ready bill");
    expect(within(row("53")).getByText("Bill 53 of 11-09-2026 is already on file.")).toBeInTheDocument();
    fireEvent.click(footer());
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(creates().map((p) => JSON.parse(String((p.body as FormData).get("invoice_data"))).invoice_number)).toEqual(["J-28"]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "1 invoice created",
      description: "1 bill left for you to check: it's on file already." }));
    // Its number put right on its card, its own Create sends it.
    fireEvent.click(filter(/^On file · 1$/));
    fireEvent.click(within(row("53")).getByRole("button", { name: "Review" }));
    const card = row("53").nextElementSibling as HTMLElement;
    fireEvent.change(within(card).getByLabelText("Bill number"), { target: { value: "58" } });
    fireEvent.click(within(card).getByRole("button", { name: /^Create purchase/ }));
    await waitFor(() => expect(creates()).toHaveLength(2));
    expect(JSON.parse(String((creates()[1].body as FormData).get("invoice_data"))).invoice_number).toBe("58");
  });

  it("a sale whose HSN GSTR-1 won't take says so in its row, and is Ready and created with the rest (HSN review, HSN-2)", async () => {
    // A tax warning, not a hold: it needs no look, and Create sends the line's code as the card has it.
    await readAll("IMG_H1.jpg", "IMG_H2.jpg", "IMG_J29.jpg");
    for (const number of ["H-1", "H-2"]) expect(within(row(number)).getByText("The items' HSN codes")).toBeInTheDocument();
    expect(filter(/^Ready · 3$/)).toBeEnabled();
    expect(filter(/^Needs a look · 0$/)).toBeDisabled();
    // The strip's chips: Ready 3, and no Needs a look (a chip of none isn't shown).
    expect(screen.getByText("Ready 3")).toBeInTheDocument();
    expect(screen.queryByText(/^Needs a look \d+$/)).toBeNull();
    fireEvent.click(footer());
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const sent = creates().map((p) => JSON.parse(String((p.body as FormData).get("invoice_data"))));
    expect(sent.map((b) => [b.invoice_number, b.line_items.map((li: { hsn_code: string }) => li.hsn_code)]).sort())
      .toEqual([["H-1", ["71131"]], ["H-2", [""]], ["J-29", ["711319"]]]);
  });

  it("a bill addressed to another of our firms is left to its card, which asks (A-12)", async () => {
    refuse = (_b, sent) => (sent.get("confirm_firm") === "true" ? null : { response: { status: 400, data: { firm_mismatch: true,
      error: "This bill is addressed to MEERA GEMS (08MMMMM1111M1Z5), not KIRAN GOLD HOUSE. Record it under KIRAN GOLD HOUSE anyway?" } } });
    const ask = vi.spyOn(window, "confirm").mockReturnValue(true);
    await readAll("IMG_J28.jpg", "IMG_J29.jpg");
    fireEvent.click(footer());
    await waitFor(() => expect(within(row("J-28")).getByText(/^Not created: This bill is addressed to MEERA GEMS/)).toBeInTheDocument());
    expect([creates().length, ask.mock.calls.length]).toEqual([2, 0]);
    fireEvent.click(within(row("J-28")).getByRole("button", { name: "Review" }));
    const card = row("J-28").nextElementSibling as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: /^Create purchase/ }));
    await waitFor(() => expect(creates()).toHaveLength(4));
    expect(ask).toHaveBeenCalledWith(expect.stringContaining("MEERA GEMS"));
    expect((creates()[3].body as FormData).get("confirm_firm")).toBe("true");
    fireEvent.click(filter(/^All · 2$/));
    await waitFor(() => expect(within(row("J-28")).getByText("Created")).toBeInTheDocument());
    ask.mockRestore();
  });
});
