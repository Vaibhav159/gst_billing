/**
 * Add Inward Bill after a lost answer, CHECK-3's C3-1 and C3-2 (notes/walkthrough/rewalk/CHECK-3.md).
 *
 * C3-1: "is the purchase on file what this form holds?" compared a hand-picked list. A correction to only a line's
 * product or HSN, its unit, or the payment was said to be "Already saved", and dropped (breaker B's P23, P24). It is
 * now taken from what the Save sends: each field is compared or left out on purpose, and the lines go through
 * billIntent's linesDiffer. A purchase saved again as typed is still "Already saved", whatever the server makes of it.
 *
 * C3-2: a supplier bill's number typo corrected after a lost answer was "another bill" as a fact, and its Save booked one
 * supplier bill twice (B P22). The page now names both and asks: Open that bill first, "Save as another purchase" a link.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InwardBillAdd from "./InwardBillAdd";
import { renderRoutes } from "@/test/renderRoutes";
import { LINE_FIELDS } from "@/utils/billIntent";
import { purchaseLine } from "@/utils/money";

const { extract, extractCapture, getCapture, phone, save, toast } = vi.hoisted(() => ({
  phone: { on: false },
  extract: vi.fn(),
  extractCapture: vi.fn(),
  getCapture: vi.fn(),
  toast: vi.fn(),
  save: vi.fn<(fd: FormData) => Promise<object>>(),
}));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [
    { id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" },
  ] }),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));
vi.mock("@/hooks/useGstinLookup", () => ({ useGstinLookup: () => ({ status: "idle" }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/hooks/useInwardBills", () => ({
  extractInwardBill: extract, extractInwardCapture: extractCapture, getCapture, createInwardBill: save,
}));

// jsdom lays nothing out, so it has no scrollIntoView for the firm picker's option.
Element.prototype.scrollIntoView ??= () => {};

beforeEach(() => {
  phone.on = false;
  extract.mockReset();
  extractCapture.mockReset();
  getCapture.mockReset();
  save.mockReset().mockResolvedValue({ id: 9, invoice_number: "P-15" });
  toast.mockReset();
});

const ALREADY = "Already saved: this is bill P-15 of 20-10-2026 for JAIPUR BULLION. Nothing was saved twice.";
/** A proxy's own page for a lost answer. */
const BAD_GATEWAY = { response: { status: 502, data: "<html><body><h1>502 Bad Gateway</h1></body></html>" } };
/** A line as the server answers it (LineItemSerializer, every column): 10 g at ₹7,622 and 3%, to 3 places. */
const LINE = {
  id: 31, item_name: "Gold Bar 24K", product_name: "Gold Bar 24K", hsn_code: "710813", quantity: "10.000", rate: "7622.000", gst_tax_rate: "0.0300",
  cgst: "1143.300", sgst: "1143.300", igst: "0.000", amount: "78506.600", unit: "gms", invoice: 9, customer: 4,
  workspace: 1, created_at: "2026-10-20T10:00:00Z", updated_at: "2026-10-20T10:00:00Z",
};
/** The purchase typed below, as the server answers it under its key: InwardBillSerializer's fields, already_booked. */
const ON_FILE = {
  id: 9, invoice_number: "P-15", invoice_date: "2026-10-20", total_amount: "78506.600", round_off: "0.000",
  payment_mode: "", business: 1, business_name: "KIRAN GOLD HOUSE", business_gstin: "08AAGPL3375F1ZO", customer: 4,
  supplier: { id: 4, name: "JAIPUR BULLION", gst_number: "08BBBBB0000B1Z5" }, is_igst_applicable: false,
  taxable: "76220.00", cgst: "1143.30", sgst: "1143.30", igst: "0.00", has_file: false, source_preview_url: null,
  source_file_url: null, created_at: "2026-10-20T10:00:00Z", updated_at: "2026-10-20T10:00:00Z",
  line_items: [LINE], already_booked: true, detail: ALREADY,
};
const REFUSED = { response: { status: 409, data: {
  error: "duplicate", detail: "An inward bill #P-15 from JAIPUR BULLION already exists for KIRAN GOLD HOUSE.",
  existing: { id: 7, invoice_number: "P/15", invoice_date: "2026-10-02", supplier: "JAIPUR BULLION", total_amount: "78506.60" },
} } };

/** The page under the app's routes, opened from the register at `add` (a capture's address, say). */
function opened(add = "/billing/inward-bills/add") {
  return renderRoutes([
    { path: "/billing/inward-bills", element: <p>The register</p> },
    { path: "/billing/inward-bills/add", element: <InwardBillAdd /> },
    { path: "/billing/inward-bills/:id", element: <p>The bill on file</p> },
  ], ["/billing/inward-bills", add], 1);
}
function pickFirm() {
  fireEvent.keyDown(screen.getAllByRole("combobox")[0], { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: "KIRAN GOLD HOUSE" }));
}
const field = (label: string) => screen.getByText(label).parentElement!.querySelector("input")!;
const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } });
const dateBox = () => document.querySelector('input[type="date"]')!;
const payment = () => screen.getByText("Payment").parentElement!.querySelector("select")!;
/** A purchase typed in full: Jaipur Bullion's P-15 of 20 Oct, Gold Bar 24K (710813) 10 g at ₹7,622 and 3%. */
function typed(as: Partial<Record<"name" | "gstin" | "number" | "date" | "product" | "hsn" | "qty" | "rate" | "gst" | "printed", string>> = {}) {
  const at = { name: "JAIPUR BULLION", gstin: "08BBBBB0000B1Z5", number: "P-15", date: "2026-10-20", product: "Gold Bar 24K",
    hsn: "710813", qty: "10", rate: "7622", gst: "3", ...as };
  const view = opened();
  pickFirm();
  fireEvent.click(screen.getByRole("button", { name: /Enter details manually/ }));
  type(field("Supplier name"), at.name);
  type(field("Supplier GSTIN"), at.gstin);
  type(field("Invoice #"), at.number);
  type(dateBox(), at.date);
  type(screen.getByPlaceholderText("Product"), at.product);
  type(screen.getByPlaceholderText("HSN"), at.hsn);
  type(screen.getByPlaceholderText("Qty"), at.qty);
  type(screen.getByPlaceholderText("Rate"), at.rate);
  type(screen.getByLabelText("GST rate"), at.gst);
  if (at.printed) type(screen.getByLabelText("Total as printed on the bill"), at.printed);
  return view;
}
/** The purchase saved, its answer lost (a proxy's 502 page after the server booked it), then `change`d and saved again:
 * answered with the purchase on file, as first sent. */
async function savedAgainAfterLost(change: () => void, onFile: object = ON_FILE, as: Parameters<typeof typed>[0] = {}) {
  save.mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce(onFile);
  const view = typed(as);
  fireEvent.click(saveButton());
  expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
  change();
  fireEvent.click(saveButton());
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  return view;
}
const WITHOUT_CHANGE = "Already saved, without the change";
const ON_FILE_WORDS = "Bill #P-15 of 20-10-2026 from JAIPUR BULLION is on file from this page's earlier Save: ₹78,506.60.";
const words = () => screen.getByRole("status");
const saveButton = () => screen.getByRole("button", { name: /Save inward bill|Record anyway/ });
/** The form the nth Save sent (from 0). */
const sent = (n: number) => save.mock.calls[n][0];
const toasted = (title: string) => toast.mock.calls.map(([t]) => t).find((t) => t.title === title);
/** What a FormData holds, in order, a file by its name. */
const entries = (fd: FormData) => [...fd.entries()].map(([k, v]) => [k, typeof v === "string" ? v : `file ${v.name}`]);

/** The bill on Jaipur Bullion's photo, as read: P-15 of 20 Oct, Gold Bar 999 10 g at ₹7,622 and 3%, ₹78,507 printed. */
const READ = {
  supplier: { name: "JAIPUR BULLION", gstin: "08BBBBB0000B1Z5", address: "MI Road, Jaipur", pan: "", mobile: "" },
  invoice_number: "P-15", invoice_date: "20-10-2026", tax_type: "cgst_sgst", total_amount: 78507, payment_mode: "credit",
  line_items: [{ product_name: "Gold Bar 999", hsn_code: "7108", quantity: 10, rate: 7622, gst_tax_rate: 0.03, unit: "gms", amount: 0 }],
  warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: false },
};
/** Another bill's photo: Shree Jewels' SJ-77. */
const SJ_77 = { ...READ, supplier: { ...READ.supplier, name: "SHREE JEWELS", gstin: "08CCCCC0000C1Z5", address: "" },
  invoice_number: "SJ-77", invoice_date: "21-10-2026", total_amount: null, payment_mode: "" };
function pickPhoto(container: HTMLElement, name = "bill.jpg") {
  fireEvent.change(container.querySelector('input[type="file"]')!,
    { target: { files: [new File(["jpeg"], name, { type: "image/jpeg" })] } });
}
const CAPTURE = { id: 5, status: "new", business: 1, business_name: "KIRAN GOLD HOUSE", supplier_hint: "JAIPUR BULLION",
  note: "", image_url: "/media/captures/5.jpg", invoice: null, created_at: "2026-10-20T10:00:00Z" };

/**
 * A Save with every field the page sends: a capture converted, its photo also picked, read with a printed total, a
 * payment and an address; refused as a duplicate, then Record anyway, whose answer is lost. Returns once it is lost.
 */
async function everyFieldSent() {
  getCapture.mockResolvedValue(CAPTURE);
  extractCapture.mockResolvedValue(READ);
  extract.mockResolvedValue(READ);
  save.mockRejectedValueOnce(REFUSED).mockRejectedValueOnce(BAD_GATEWAY);
  const { container } = opened("/billing/inward-bills/add?capture=5");
  await screen.findByDisplayValue("P-15");
  fireEvent.change(container.querySelector('input[type="file"]')!,
    { target: { files: [new File(["jpeg"], "bill.jpg", { type: "image/jpeg" })] } });
  await waitFor(() => expect(extract).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByText("bill.jpg")).toBeInTheDocument());
  fireEvent.click(saveButton());
  await screen.findByText(/On file: bill P\/15/);
  fireEvent.click(saveButton());
  expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
}

describe("what a Save sends, and what it is compared on (C3-1)", () => {
  it("every field, as sent before the record it is built from", async () => {
    await everyFieldSent();
    expect(entries(sent(1))).toEqual([
      ["business_id", "1"],
      ["supplier_name", "JAIPUR BULLION"],
      ["supplier_gstin", "08BBBBB0000B1Z5"],
      ["supplier_address", "MI Road, Jaipur"],
      ["invoice_number", "P-15"],
      ["invoice_date", "2026-10-20"],
      ["payment_mode", "credit"],
      ["bill_total", "78507.00"],
      ["lines", JSON.stringify([{ product_name: "Gold Bar 999", hsn_code: "7108", quantity: "10", rate: "7622",
        gst_tax_rate: 0.03, unit: "gms" }])],
      ["override_warnings", "true"],
      ["intent_key", sent(0).get("intent_key")],
      ["file", "file bill.jpg"],
      ["capture_id", "5"],
    ]);
    // The first Save, before Record anyway, sent the same less the override.
    expect(entries(sent(0))).toEqual(entries(sent(1)).filter(([k]) => k !== "override_warnings"));
  });

  it("saved again with every field, as sent, it is Already saved: each field is compared or left out on purpose", async () => {
    // A field the Save gains that is neither is named as differing, so this purchase would stay on the page.
    await everyFieldSent();
    save.mockResolvedValueOnce({ ...ON_FILE, total_amount: "78507.000", round_off: "0.400", payment_mode: "credit",
      has_file: true, line_items: [{ ...LINE, product_name: "Gold Bar 999", item_name: "Gold Bar 999", hsn_code: "7108" }] });
    fireEvent.click(saveButton());
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(entries(sent(2))).toEqual(entries(sent(1)));
    expect(toasted("Already saved")).toEqual({ title: "Already saved", description: ALREADY });
  });

  it("each field of a line sent is one billIntent compares or leaves out (LINE_FIELDS)", async () => {
    await everyFieldSent();
    const lines = JSON.parse(String(sent(1).get("lines"))) as object[];
    for (const line of lines) for (const key of Object.keys(line)) expect(LINE_FIELDS).toHaveProperty([key]);
  });
});

describe("a correction after a lost answer is said, and kept on the page (C3-1)", () => {
  it.each([
    // B P23: Gold Bar 24K 710813 corrected to Gold Coin 24K 711890; "Already saved", and the bill kept the old line.
    ["P23: the product's name and HSN", () => {
      type(screen.getByPlaceholderText("Product"), "Gold Coin 24K");
      type(screen.getByPlaceholderText("HSN"), "711890");
    }, "This form's lines aren't on it: the line's product (Gold Bar 24K on file, Gold Coin 24K here); the line's HSN "
      + "(710813 on file, 711890 here)."],
    // B P24: Not recorded corrected to Credit; the bill's payment stayed not recorded.
    ["P24: the payment", () => type(payment(), "credit"), "This form's payment, Credit, isn't on it."],
    ["the unit", () => type(screen.getByLabelText("Unit"), "tola"),
      "This form's lines aren't on it: the line's unit (gms on file, tola here)."],
    ["the product's name in other letters", () => type(screen.getByPlaceholderText("Product"), "GOLD BAR 24K"),
      "This form's lines aren't on it: the line's product (Gold Bar 24K on file, GOLD BAR 24K here)."],
  ])("%s: named, the page stays with it, and Save is off", async (_what, change, differs) => {
    await savedAgainAfterLost(change);
    expect(await screen.findByText(WITHOUT_CHANGE)).toBeInTheDocument();
    expect(words()).toHaveTextContent(`${ON_FILE_WORDS} ${differs} Open the bill to make the change there.`);
    expect(screen.queryByText("The bill on file")).toBeNull();
    expect(toasted("Already saved")).toBeUndefined();
    expect(saveButton()).toBeDisabled();
  });

  it("a payment on file taken off the form is named too", async () => {
    await savedAgainAfterLost(() => {}, { ...ON_FILE, payment_mode: "cash" });
    expect(await screen.findByText(WITHOUT_CHANGE)).toBeInTheDocument();
    expect(words()).toHaveTextContent("This form's payment, not recorded, isn't on it.");
  });

  it("a payment the answer doesn't carry can't be compared, so it differs", async () => {
    const { payment_mode: _none, ...noPayment } = ON_FILE;
    await savedAgainAfterLost(() => {}, noPayment);
    expect(await screen.findByText(WITHOUT_CHANGE)).toBeInTheDocument();
    expect(words()).toHaveTextContent("This form's payment, not recorded, isn't on it.");
  });
});

describe("saved again as typed is Already saved, whatever the server keeps of it (C3-1)", () => {
  /** The purchase typed `as`, saved, its answer lost, and saved again unchanged: the bill on file opens. */
  async function asTyped(onFile: object, as: Parameters<typeof typed>[0] = {}, more: () => void = () => {}) {
    await savedAgainAfterLost(() => {}, onFile, as);
    expect(sent(1).get("intent_key")).toBe(sent(0).get("intent_key"));
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(toasted("Already saved")).toEqual({ title: "Already saved", description: ALREADY });
    more();
  }
  /** On file as 0%: a purchase with no supplier GSTIN carries no credit (C1b). */
  const AT_0 = { ...ON_FILE, total_amount: "76220.000", cgst: "0.00", sgst: "0.00",
    line_items: [{ ...LINE, gst_tax_rate: "0.0000", cgst: "0.000", sgst: "0.000", amount: "76220.000" }] };

  it("the supplier's name beside its GSTIN: the server books the supplier found by GSTIN, under that record's name", async () => {
    await asTyped({ ...ON_FILE, supplier: { id: 4, name: "JAIPUR BULLION PVT LTD", gst_number: "08BBBBB0000B1Z5" } },
      { name: "Jaipur Bullion" });
  });

  it("blank against null: no GSTIN typed and none on file, the payment kept as null", async () => {
    await asTyped({ ...AT_0, payment_mode: null, supplier: { id: 4, name: "JAIPUR BULLION", gst_number: null } },
      { gstin: "", gst: "0" });
  });

  it.each([
    // The server strips the number, the product and the HSN, and upper-cases and strips the GSTIN (inward_bills.py's
    // post); it keeps each one's case.
    ["the number, product, HSN and GSTIN", ON_FILE,
      { number: " P-15 ", product: "Gold Bar 24K ", hsn: " 710813", gstin: " 08bbbbb0000b1z5 " }],
    // With no GSTIN the supplier is found, or added, by its name as stripped.
    ["the supplier's name, with no GSTIN", { ...AT_0, supplier: { id: 4, name: "JAIPUR BULLION", gst_number: "" } },
      { name: " JAIPUR BULLION ", gstin: "", gst: "0" }],
  ])("case and spaces: %s, as the server strips them", async (_what, onFile, as) => {
    await asTyped(onFile, as);
  });

  it("the unit as the form sends it: untouched, grams, as on file (the server's own pcs is for a line sent with none)", async () => {
    await asTyped(ON_FILE, {}, () => expect(JSON.parse(String(sent(1).get("lines")))[0].unit).toBe("gms"));
  });

  it("a unit read with a space after it, as the server strips it", async () => {
    extract.mockResolvedValueOnce({ ...READ, total_amount: null, payment_mode: "",
      line_items: [{ ...READ.line_items[0], product_name: "Gold Bar 24K", hsn_code: "710813", unit: "tola " }] });
    save.mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce({ ...ON_FILE, line_items: [{ ...LINE, unit: "tola" }] });
    const { container } = opened();
    pickFirm();
    fireEvent.change(container.querySelector('input[type="file"]')!,
      { target: { files: [new File(["jpeg"], "bill.jpg", { type: "image/jpeg" })] } });
    await screen.findByDisplayValue("P-15");
    fireEvent.click(saveButton());
    expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
    fireEvent.click(saveButton());
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(JSON.parse(String(sent(1).get("lines")))[0].unit).toBe("tola ");
  });

  it("the printed total, its rounding kept as the bill's round-off: the total on file is the one printed", async () => {
    await asTyped({ ...ON_FILE, total_amount: "78507.000", round_off: "0.400" }, { printed: "78,507" },
      () => expect(sent(1).get("bill_total")).toBe("78507"));
  });

  it("a printed total typed to 4 places, kept to its column's 3, a half away from zero", async () => {
    // As floats 78506.6049 is 7850660 paise, and the 78506.605 kept 7850661.
    await asTyped({ ...ON_FILE, total_amount: "78506.605", round_off: "0.005" }, { printed: "78506.6049" });
  });

  it("a quantity and rate typed to 4 places, kept to their columns' 3, a half away from zero", async () => {
    // As floats 2.0035 × 1000 rounds to 2003; the server's numeric(10,3) keeps 2.004.
    const { amount } = purchaseLine("2.0035", "7622.0005", 0.03, true);
    await asTyped({ ...ON_FILE, total_amount: amount.toFixed(3),
      line_items: [{ ...LINE, quantity: "2.004", rate: "7622.001", amount: amount.toFixed(3) }] },
    { qty: "2.0035", rate: "7622.0005" });
  });
});

const CORRECTED = "Is this the bill on file, corrected?";
const asked = (holds: string, differs: string) => `${ON_FILE_WORDS} This form holds ${holds}, which isn't saved. `
  + `${differs} If it is that purchase corrected, open that bill and make the change there.`;
const anotherPurchase = () => screen.getByRole("button", { name: /Save as another purchase/ });

describe("a corrected number or GSTIN after a lost answer is asked about, not booked again (C3-2)", () => {

  it("B P22: the number's typo corrected: both named and what differs, Open that bill first, Save off, no new key", async () => {
    await savedAgainAfterLost(() => type(field("Invoice #"), "P-15A"));
    expect(await screen.findByText(CORRECTED)).toBeInTheDocument();
    expect(words()).toHaveTextContent(asked("bill #P-15A of 20-10-2026 from JAIPUR BULLION, ₹78,506.60",
      "This form's number, P-15A, isn't on it."));
    // Not "another bill" as a fact, and not booked by the main button: Save is off under the key that bill is under.
    expect(screen.queryByText(/This form now holds another bill/)).toBeNull();
    expect(saveButton()).toBeDisabled();
    fireEvent.click(saveButton());
    expect(save).toHaveBeenCalledTimes(2);
    // No Close while it says why Save is off, and nothing left the page or went to a toast.
    expect(within(words()).queryByRole("button", { name: "Close" })).toBeNull();
    expect(screen.queryByText("The bill on file")).toBeNull();
    expect(toast).not.toHaveBeenCalled();
    expect(field("Invoice #")).toHaveValue("P-15A");
    // That bill is the main way, in a new tab, as DR2-7's Open: the page keeps no copy of the typing.
    const open = within(words()).getByRole("link", { name: /^Open that bill/ });
    expect(open).toHaveAttribute("href", "/billing/inward-bills/9");
    expect(open).toHaveAttribute("target", "_blank");
    expect(open).toHaveClass("font-semibold");
    // Another purchase is the lesser way: after it, and not bold.
    const another = anotherPurchase();
    expect(another).toHaveTextContent("Not bill #P-15 corrected? Save as another purchase");
    expect(another).not.toHaveClass("font-semibold");
    expect(open.compareDocumentPosition(another) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("Save as another purchase gives the key beside this one and keeps the typing: Save is on, and books it", async () => {
    await savedAgainAfterLost(() => type(field("Invoice #"), "P-15A"));
    await screen.findByText(CORRECTED);
    fireEvent.click(anotherPurchase());
    expect(screen.queryByText(CORRECTED)).toBeNull();
    expect(field("Invoice #")).toHaveValue("P-15A");
    expect(screen.getByPlaceholderText("Rate")).toHaveValue("7622");
    expect(saveButton()).toBeEnabled();
    save.mockResolvedValueOnce({ id: 13, invoice_number: "P-15A" });
    fireEvent.click(saveButton());
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(sent(2).get("invoice_number")).toBe("P-15A");
    expect(sent(2).get("intent_key")).toBe(`${sent(0).get("intent_key")}-n`);
    expect(toasted("Inward bill saved")).toBeTruthy();
  });

  it("a GSTIN's typo corrected is asked about the same way", async () => {
    await savedAgainAfterLost(() => type(field("Supplier GSTIN"), "08BBBBB0000B1Z6"));
    expect(await screen.findByText(CORRECTED)).toBeInTheDocument();
    expect(words()).toHaveTextContent(asked("bill #P-15 of 20-10-2026 from JAIPUR BULLION, ₹78,506.60",
      "This form's supplier's GSTIN, 08BBBBB0000B1Z6, isn't on it."));
    expect(saveButton()).toBeDisabled();
  });

  it("with more corrected beside the number, each is named", async () => {
    await savedAgainAfterLost(() => {
      type(field("Invoice #"), "P-15A");
      type(screen.getByPlaceholderText("Rate"), "7623");
    });
    expect(await screen.findByText(CORRECTED)).toBeInTheDocument();
    expect(words()).toHaveTextContent(asked("bill #P-15A of 20-10-2026 from JAIPUR BULLION, ₹78,516.90",
      "This form's number, P-15A, its total, ₹78,516.90, and its lines aren't on it: the line's rate (₹7,622.00 on "
      + "file, ₹7,623.00 here)."));
  });

  it("typed back to the bill on file's number, the words go and Save is on: its answer is met afresh", async () => {
    await savedAgainAfterLost(() => type(field("Invoice #"), "P-15A"));
    await screen.findByText(CORRECTED);
    type(field("Invoice #"), "P-15");
    expect(screen.queryByText(CORRECTED)).toBeNull();
    expect(saveButton()).toBeEnabled();
    // Typed off it again, they are back: the form holds what they are about.
    type(field("Invoice #"), "P-15A");
    expect(screen.getByText(CORRECTED)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    type(field("Invoice #"), "P-15");
    save.mockResolvedValueOnce(ON_FILE);
    fireEvent.click(saveButton());
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(sent(2).get("intent_key")).toBe(sent(0).get("intent_key"));
    expect(toasted("Already saved")).toEqual({ title: "Already saved", description: ALREADY });
  });

  it("RWC-1's case: another bill's photo read over the form after a lost answer keeps the key, is asked about, and another purchase books it",
    async () => {
      // Told apart only by asking: the read keeps the key (the review's C3R-1), so its Save meets the bill on file.
      extract.mockResolvedValueOnce(SJ_77);
      save.mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce(ON_FILE).mockResolvedValueOnce({ id: 12, invoice_number: "SJ-77" });
      const { container } = typed();
      fireEvent.click(saveButton());
      expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
      pickPhoto(container, "sj-77.jpg");
      await screen.findByDisplayValue("SJ-77");
      fireEvent.click(saveButton());
      expect(await screen.findByText(CORRECTED)).toBeInTheDocument();
      expect(sent(1).get("intent_key")).toBe(sent(0).get("intent_key"));
      fireEvent.click(anotherPurchase());
      fireEvent.click(saveButton());
      expect(await screen.findByText("The bill on file")).toBeInTheDocument();
      expect(sent(2).get("intent_key")).toBe(`${sent(0).get("intent_key")}-n`);
      expect(toasted("Inward bill saved")).toBeTruthy();
    });

  it("asked, then another bill's photo read: the key kept, the words are of the bill read", async () => {
    extract.mockResolvedValueOnce(SJ_77);
    const { container } = await savedAgainAfterLost(() => type(field("Invoice #"), "P-15A"));
    await screen.findByText(CORRECTED);
    pickPhoto(container, "sj-77.jpg");
    await screen.findByDisplayValue("SJ-77");
    expect(words()).toHaveTextContent("This form holds bill #SJ-77 of 21-10-2026 from SHREE JEWELS");
    expect(saveButton()).toBeDisabled();
  });

  it("an answer that comes after the page was left is said in a toast: the correction isn't on the bill", async () => {
    let answer: (bill: object) => void = () => {};
    save.mockRejectedValueOnce(BAD_GATEWAY).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const { unmount } = typed();
    fireEvent.click(saveButton());
    expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
    type(field("Invoice #"), "P-15A");
    fireEvent.click(saveButton());
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    unmount();
    answer(ON_FILE);
    await waitFor(() => expect(toasted("Already saved")).toEqual({ title: "Already saved", duration: Infinity,
      description: `${ALREADY} The change made since isn't on it: open the bill and edit it.` }));
  });
});

describe("the review's fixes on Add Inward Bill (notes/pr3/check3fix/REVIEW.md)", () => {
  /** The bill's own photo, read as typed but for what `as` says. */
  const own = (as: object = {}) => ({ ...READ, total_amount: null, payment_mode: "",
    supplier: { ...READ.supplier, address: "" },
    line_items: [{ ...READ.line_items[0], product_name: "Gold Bar 24K", hsn_code: "710813" }], ...as });

  it("C3R-1: the bill's own photo after a lost answer, read P-15 where 15 was typed, keeps the key: its Save meets bill 15 and asks", async () => {
    extract.mockResolvedValueOnce(own());
    save.mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce({ ...ON_FILE, invoice_number: "15" });
    const { container } = typed({ number: "15" });
    fireEvent.click(saveButton());
    expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
    pickPhoto(container);
    await screen.findByDisplayValue("P-15");
    // The lost answer's words stand, and are true: the next Save goes under the same key.
    expect(words()).toHaveTextContent("Save again is safe");
    fireEvent.click(saveButton());
    expect(await screen.findByText(CORRECTED)).toBeInTheDocument();
    expect(sent(1).get("intent_key")).toBe(sent(0).get("intent_key"));
    expect(words()).toHaveTextContent("Bill #15 of 20-10-2026 from JAIPUR BULLION is on file from this page's earlier Save: "
      + "₹78,506.60. This form holds bill #P-15 of 20-10-2026 from JAIPUR BULLION, ₹78,506.60, which isn't saved. This "
      + "form's number, P-15, isn't on it.");
    expect(saveButton()).toBeDisabled();
    expect(toasted("Inward bill saved")).toBeUndefined();
  });

  it("C3R-1: no GSTIN typed, and the photo names the supplier otherwise, with its GSTIN: the key kept, and asked", async () => {
    extract.mockResolvedValueOnce(own({ supplier: { ...READ.supplier, name: "JAIPUR BULLION PVT LTD", address: "" } }));
    save.mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce({ ...ON_FILE, total_amount: "76220.000",
      supplier: { id: 4, name: "Jaipur Bullion", gst_number: "" },
      line_items: [{ ...LINE, gst_tax_rate: "0.0000", cgst: "0.000", sgst: "0.000", amount: "76220.000" }] });
    const { container } = typed({ name: "Jaipur Bullion", gstin: "", gst: "0" });
    fireEvent.click(saveButton());
    expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
    pickPhoto(container);
    await screen.findByDisplayValue("JAIPUR BULLION PVT LTD");
    fireEvent.click(saveButton());
    expect(await screen.findByText(CORRECTED)).toBeInTheDocument();
    expect(sent(1).get("intent_key")).toBe(sent(0).get("intent_key"));
    expect(saveButton()).toBeDisabled();
  });

  it("C3R-3: DR2-7's words follow the form, and typed back, they go, Save is on, and its answer is Already saved", async () => {
    await savedAgainAfterLost(() => type(screen.getByPlaceholderText("Product"), "Gold Coin 24K"));
    expect(await screen.findByText(WITHOUT_CHANGE)).toBeInTheDocument();
    expect(words()).toHaveTextContent("This form's lines aren't on it: the line's product (Gold Bar 24K on file, Gold Coin 24K here).");
    // A change more is said at once, with no Save between.
    type(screen.getByPlaceholderText("Rate"), "7623");
    expect(words()).toHaveTextContent("This form's total, ₹78,516.90, and its lines aren't on it: the line's product (Gold Bar "
      + "24K on file, Gold Coin 24K here); the line's rate (₹7,622.00 on file, ₹7,623.00 here).");
    type(screen.getByPlaceholderText("Rate"), "7622");
    type(screen.getByPlaceholderText("Product"), "Gold Bar 24K");
    expect(screen.queryByText(WITHOUT_CHANGE)).toBeNull();
    expect(saveButton()).toBeEnabled();
    save.mockResolvedValueOnce(ON_FILE);
    fireEvent.click(saveButton());
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(sent(2).get("intent_key")).toBe(sent(0).get("intent_key"));
    expect(toasted("Already saved")).toEqual({ title: "Already saved", description: ALREADY });
  });

  it("C3R-3: C3-2's words follow the form too, and become DR2-7's once the number is the bill's again", async () => {
    await savedAgainAfterLost(() => {
      type(field("Invoice #"), "P-15A");
      type(screen.getByPlaceholderText("Rate"), "7623");
    });
    expect(await screen.findByText(CORRECTED)).toBeInTheDocument();
    type(screen.getByPlaceholderText("Rate"), "7622");
    expect(words()).toHaveTextContent(asked("bill #P-15A of 20-10-2026 from JAIPUR BULLION, ₹78,506.60",
      "This form's number, P-15A, isn't on it."));
    type(field("Invoice #"), "P-15B");
    expect(words()).toHaveTextContent("This form holds bill #P-15B of 20-10-2026");
    expect(words()).toHaveTextContent("This form's number, P-15B, isn't on it.");
    type(field("Invoice #"), "P-15");
    type(screen.getByPlaceholderText("Rate"), "7623");
    expect(screen.queryByText(CORRECTED)).toBeNull();
    expect(screen.getByText(WITHOUT_CHANGE)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Save as another purchase/ })).toBeNull();
  });

  it("C3R-4: a printed total that no longer fits the lines is set against the bill's total, named only when it differs", async () => {
    await savedAgainAfterLost(() => type(screen.getByPlaceholderText("Rate"), "7700"),
      { ...ON_FILE, total_amount: "78507.000", round_off: "0.400" }, { printed: "78,507" });
    expect(await screen.findByText(WITHOUT_CHANGE)).toBeInTheDocument();
    expect(words()).toHaveTextContent("earlier Save: ₹78,507.00. This form's lines aren't on it: the line's rate (₹7,622.00 on "
      + "file, ₹7,700.00 here). Open the bill");
    type(screen.getByLabelText("Total as printed on the bill"), "80,000");
    expect(words()).toHaveTextContent("This form's total as printed, ₹80,000.00, and its lines aren't on it:");
  });

  it("C3R-5: a photo picked since, the bill having none: Already saved says it isn't kept with it, and the page goes", async () => {
    extract.mockResolvedValueOnce(own());
    save.mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce(ON_FILE);
    const { container } = typed();
    fireEvent.click(saveButton());
    expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
    pickPhoto(container);
    await waitFor(() => expect(screen.getByText("bill.jpg")).toBeInTheDocument());
    fireEvent.click(saveButton());
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(sent(1).get("file")).toBeTruthy();
    expect(toasted("Already saved")).toEqual({ title: "Already saved", duration: Infinity,
      description: `${ALREADY} The photo picked since isn't kept with it.` });
  });

  it("C3R-5: a supplier's address filled in since: Already saved says it isn't kept, and where it is changed", async () => {
    extract.mockResolvedValueOnce(own({ supplier: { ...READ.supplier, address: "MI Road, Jaipur" } }));
    save.mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce({ ...ON_FILE, has_file: true });
    const { container } = typed();
    fireEvent.click(saveButton());
    expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
    pickPhoto(container);
    await waitFor(() => expect(screen.getByText("bill.jpg")).toBeInTheDocument());
    fireEvent.click(saveButton());
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(sent(1).get("supplier_address")).toBe("MI Road, Jaipur");
    expect(toasted("Already saved")).toEqual({ title: "Already saved", duration: Infinity, description: `${ALREADY} `
      + "The supplier's address filled in since isn't kept with it: a supplier's address is changed in Customers." });
  });

  it("C3R-5: with a change that holds the page, DR2-7's words say the photo isn't kept too", async () => {
    extract.mockResolvedValueOnce(own({ invoice_date: "21-10-2026" }));
    save.mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce(ON_FILE);
    const { container } = typed();
    fireEvent.click(saveButton());
    expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
    pickPhoto(container);
    await waitFor(() => expect(screen.getByText("bill.jpg")).toBeInTheDocument());
    fireEvent.click(saveButton());
    expect(await screen.findByText(WITHOUT_CHANGE)).toBeInTheDocument();
    expect(words()).toHaveTextContent("This form's date, 21-10-2026, isn't on it. Open the bill to make the change there. "
      + "The photo picked since isn't kept with it.");
  });

  it("C3R-6: on a phone the lesser link has the bill form's tap height; on a laptop it doesn't", async () => {
    phone.on = true;
    await savedAgainAfterLost(() => type(field("Invoice #"), "P-15A"));
    await screen.findByText(CORRECTED);
    expect(anotherPurchase()).toHaveClass("min-h-11");
  });

  it("C3R-6: on a laptop the lesser link keeps its size", async () => {
    await savedAgainAfterLost(() => type(field("Invoice #"), "P-15A"));
    await screen.findByText(CORRECTED);
    expect(anotherPurchase()).not.toHaveClass("min-h-11");
  });

  it("C3R-6: after Save as another purchase, a line above Save says what it books, until the next Save", async () => {
    await savedAgainAfterLost(() => type(field("Invoice #"), "P-15A"));
    await screen.findByText(CORRECTED);
    fireEvent.click(anotherPurchase());
    const line = screen.getByText("Save books this as its own purchase, beside bill #P-15.");
    expect(line.compareDocumentPosition(saveButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    save.mockRejectedValueOnce(BAD_GATEWAY);
    fireEvent.click(saveButton());
    expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
    expect(screen.queryByText(/Save books this as its own purchase/)).toBeNull();
  });

  it("C3R-8: the same supplier and number in another financial year is another bill: asked, not DR2-7's", async () => {
    await savedAgainAfterLost(() => type(dateBox(), "2027-04-05"));
    expect(await screen.findByText(CORRECTED)).toBeInTheDocument();
    expect(words()).toHaveTextContent("This form holds bill #P-15 of 05-04-2027 from JAIPUR BULLION, ₹78,506.60, which isn't "
      + "saved. This form's date, 05-04-2027, isn't on it.");
    expect(anotherPurchase()).toBeInTheDocument();
  });

  it("C3R-8: a date in the same financial year stays DR2-7's, the same supplier bill", async () => {
    await savedAgainAfterLost(() => type(dateBox(), "2027-03-31"));
    expect(await screen.findByText(WITHOUT_CHANGE)).toBeInTheDocument();
  });
});

describe("what the bill on file was sent, for C3R-5's words", () => {
  it("a refused Save books nothing: the address is set against the Save after it, which may have booked", async () => {
    // Typed with no address and refused as a duplicate; the photo then fills the address in; Record anyway's answer is
    // lost, and its Save again meets the bill that Save booked, address and all: nothing is said not kept.
    extract.mockResolvedValueOnce({ ...READ, total_amount: null, payment_mode: "",
      line_items: [{ ...READ.line_items[0], product_name: "Gold Bar 24K", hsn_code: "710813" }] });
    save.mockRejectedValueOnce(REFUSED).mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce({ ...ON_FILE, has_file: true });
    const { container } = typed();
    fireEvent.click(saveButton());
    await screen.findByText(/On file: bill P\/15/);
    pickPhoto(container);
    await waitFor(() => expect(screen.getByText("bill.jpg")).toBeInTheDocument());
    fireEvent.click(saveButton());
    expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
    fireEvent.click(saveButton());
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(sent(1).get("supplier_address")).toBe("MI Road, Jaipur");
    expect(sent(2).get("intent_key")).toBe(sent(0).get("intent_key"));
    expect(toasted("Already saved")).toEqual({ title: "Already saved", description: ALREADY });
  });
});
