/**
 * Add Inward Bill after a save whose answer was lost (the re-walk's RW-3), and its "Record anyway" (RW-5); the contract
 * is notes/pr2/walk-fixes/CONTRACT.md §7.
 *
 * RW-3: the purchase was booked, but the answer was a proxy's 502 page. The page said "Could not save · Please check the
 * fields.", and Save again gave "Possible duplicate" with only "Record anyway", which booked the purchase and its credit
 * twice (row 29). Each purchase being typed now carries one key, sent with every Save of it: the server answers a second
 * Save with the purchase on file (`already_booked`).
 *
 * RW-5: refused as a duplicate, the number corrected to another bill's on file, the button, still "Record anyway",
 * booked it with no check (row 47). A duplicate warning now belongs to the fields it was shown for.
 *
 * The re-check's RWC-1: after a lost answer, another bill's photo read onto the page went under the first's key, was
 * answered as the first, and was never booked; the words then said to edit the first into it. Another bill read is
 * another purchase. Another number or supplier typed or read over the first is kept, and asked about: most likely the
 * first corrected, which as its own purchase was one supplier bill booked twice (CHECK-3's C3-2). A photo read keeps the
 * key too (the review's C3R-1): its own bill's photo, read "P-15" where "15" was typed, booked it twice under a new one.
 *
 * CHECK-2's DR2-7: a change made since the lost answer (its date, total, firm or lines) was said not to be on the bill on
 * file, and the page left for that bill, the change gone with it. The page now stays with the change and names the bill,
 * and Save is off for that key: the same supplier bill is never another purchase (W-2), so it is corrected on the bill.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InwardBillAdd from "./InwardBillAdd";
import { renderRoutes } from "@/test/renderRoutes";
import { formatMoney } from "@/utils/money";

const { extract, save, toast } = vi.hoisted(() => ({
  extract: vi.fn(),
  toast: vi.fn(),
  save: vi.fn<(fd: FormData) => Promise<object>>(),
}));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [
    { id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" },
    { id: "2", name: "AARAV JEWELLERS", gst_number: "08AARAV1234A1ZM", state_name: "RAJASTHAN" },
  ] }),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));
vi.mock("@/hooks/useGstinLookup", () => ({ useGstinLookup: () => ({ status: "idle" }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/hooks/useInwardBills", () => ({
  extractInwardBill: extract, extractInwardCapture: vi.fn(), getCapture: vi.fn(), createInwardBill: save,
}));

// jsdom lays nothing out, so it has no scrollIntoView for the firm picker's option.
Element.prototype.scrollIntoView ??= () => {};

beforeEach(() => {
  extract.mockReset();
  // Answers queued by one test are never another's.
  save.mockReset().mockResolvedValue({ id: 9, invoice_number: "P-15" });
  toast.mockReset();
});

const MAY_BE_SAVED = "The purchase may already be saved. Save again is safe: if it was saved, the app says so and saves "
  + "nothing twice.";
const ALREADY = "Already saved: this is bill P-15 of 20-10-2026 for JAIPUR BULLION. Nothing was saved twice.";
/** A proxy's own page for a lost answer, as nginx gives it: no JSON, no words of the app's. */
const BAD_GATEWAY = { response: { status: 502, data: "<html><head><title>502 Bad Gateway</title></head><body><center>"
  + "<h1>502 Bad Gateway</h1></center><hr><center>nginx</center></body></html>" } };
/** A line as the server answers it: 10 g at ₹7,622 and 3%, its figures to 3 places, its rate a fraction to 4. */
const LINE = {
  id: 31, product_name: "", hsn_code: "", quantity: "10.000", rate: "7622.000", gst_tax_rate: "0.0300",
  cgst: "1143.300", sgst: "1143.300", igst: "0.000", amount: "78506.600", unit: "gms",
};
/** The purchase typed below, as on file with its line: 10 g at ₹7,622 and 3%, CGST and SGST, ₹78,506.60, its payment
 * not recorded (the server's blank: CHECK-3's C3-1 compares it). */
const ON_FILE = {
  id: 9, invoice_number: "P-15", invoice_date: "2026-10-20", total_amount: "78506.60", payment_mode: "", business: 1,
  supplier: { id: 4, name: "JAIPUR BULLION", gst_number: "08BBBBB0000B1Z5" }, already_booked: true, detail: ALREADY,
  line_items: [LINE],
};
const REFUSED = { response: { status: 409, data: {
  error: "duplicate", detail: "An inward bill #P-15 from JAIPUR BULLION already exists for KIRAN GOLD HOUSE.",
  existing: { id: 7, invoice_number: "P/15", invoice_date: "2026-10-02", supplier: "JAIPUR BULLION", total_amount: "78506.60" },
} } };

/** The page under the app's routes, opened from the register, its firm picked. */
function opened() {
  const view = renderRoutes([
    { path: "/billing/inward-bills", element: <p>The register</p> },
    { path: "/billing/inward-bills/add", element: <InwardBillAdd /> },
    { path: "/billing/inward-bills/:id", element: <p>The bill on file</p> },
  ], ["/billing/inward-bills", "/billing/inward-bills/add"], 1);
  pickFirm("KIRAN GOLD HOUSE");
  return view;
}
/** The firm picker is the page's first box. */
function pickFirm(name: string) {
  fireEvent.keyDown(screen.getAllByRole("combobox")[0], { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name }));
}
const field = (label: string) => screen.getByText(label).parentElement!.querySelector("input")!;
const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } });
const dateBox = () => document.querySelector('input[type="date"]')!;
/** A purchase typed in full. */
function typed() {
  fireEvent.click(screen.getByRole("button", { name: /Enter details manually/ }));
  type(field("Supplier name"), "JAIPUR BULLION");
  type(field("Supplier GSTIN"), "08BBBBB0000B1Z5");
  type(field("Invoice #"), "P-15");
  type(dateBox(), "2026-10-20");
  type(screen.getByPlaceholderText("Qty"), "10");
  type(screen.getByPlaceholderText("Rate"), "7622");
  type(screen.getByLabelText("GST rate"), "3");
}
const saveButton = () => screen.getByRole("button", { name: /Save inward bill|Record anyway/ });
/** The form the nth Save sent (from 0). */
const sent = (n: number) => save.mock.calls[n][0];
const toasted = (title: string) => toast.mock.calls.map(([t]) => t).find((t) => t.title === title);
const said = () => JSON.stringify(toast.mock.calls);

describe("a Save whose answer was lost (RW-3)", () => {
  it("row 29: a 502 page says the purchase may be saved, and Save again opens it, saved once", async () => {
    save.mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce(ON_FILE);
    opened();
    typed();
    fireEvent.click(saveButton());
    // Until it is closed (RWC-1): the person moving on to the next bill still has it.
    // On the page, just above the Save button it names, not in a toast over it (the final check's CK-3).
    expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(MAY_BE_SAVED);
    expect(toasted("The server's answer was lost (502)")).toBeFalsy();
    expect(said()).not.toMatch(/check the fields|Could not save/);
    // Nothing to record anyway: the same Save, ready.
    expect(saveButton()).toHaveTextContent("Save inward bill");
    expect(screen.queryByText(/already exists/)).toBeNull();
    const key = sent(0).get("intent_key");
    expect(key).toMatch(/^[A-Za-z0-9-]{8,64}$/);

    fireEvent.click(saveButton());
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(sent(1).get("intent_key")).toBe(key);
    expect(sent(1).get("override_warnings")).toBeNull();
    expect(toasted("Already saved")).toEqual({ title: "Already saved", description: ALREADY });
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("its words sit on the page just above the Save button they name, never over it, until closed or the next Save (the final check's CK-3)", async () => {
    save.mockRejectedValueOnce(BAD_GATEWAY).mockRejectedValueOnce(BAD_GATEWAY);
    opened();
    typed();
    fireEvent.click(saveButton());
    const words = (await screen.findByText("The server's answer was lost (502)")).closest("[role=status]") as HTMLElement;
    // In the page, before the Save button: a toast (bottom right on a laptop) sat over the button it named.
    expect(words.compareDocumentPosition(saveButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(toasted("The server's answer was lost (502)")).toBeFalsy();
    fireEvent.click(within(words).getByRole("button", { name: "Close" }));
    expect(screen.queryByText("The server's answer was lost (502)")).toBeNull();
    fireEvent.click(saveButton());
    expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("no answer at all says the same", async () => {
    save.mockRejectedValueOnce(Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" }))
      .mockResolvedValueOnce(ON_FILE);
    opened();
    typed();
    fireEvent.click(saveButton());
    // On the page, just above the Save button it names, not in a toast over it (the final check's CK-3).
    expect(await screen.findByText("No answer from the server")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(MAY_BE_SAVED);
    expect(toasted("No answer from the server")).toBeFalsy();
    expect(said()).not.toMatch(/check the fields/);
    fireEvent.click(saveButton());
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(sent(1).get("intent_key")).toBe(sent(0).get("intent_key"));
    expect(toasted("Already saved")).toEqual({ title: "Already saved", description: ALREADY });
  });

  it("only the date changed since: the page stays with the change, names the bill on file, and Save is off (DR2-7)", async () => {
    save.mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce(ON_FILE);
    opened();
    typed();
    fireEvent.click(saveButton());
    expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
    type(dateBox(), "2026-10-21");
    fireEvent.click(saveButton());
    expect(await screen.findByText(WITHOUT_CHANGE)).toBeInTheDocument();
    expect(sent(1).get("intent_key")).toBe(sent(0).get("intent_key"));
    // The date, which decides the credit's month, named: not "This form holds ₹78,506.60", the same total (CF-4).
    expect(screen.getByRole("status")).toHaveTextContent(withoutChange("This form's date, 21-10-2026, isn't on it."));
    // Kept: nothing left the page, the change is still on it, and no toast said otherwise.
    expect(screen.queryByText("The bill on file")).toBeNull();
    expect(dateBox()).toHaveValue("2026-10-21");
    expect(toasted("Already saved")).toBeUndefined();
    // Saving it again under this key would only be answered with that bill again.
    expect(saveButton()).toBeDisabled();
    fireEvent.click(saveButton());
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("the total and the firm are such a change too, and a form as on file isn't", async () => {
    for (const [change, differs] of [
      [() => type(screen.getByPlaceholderText("Rate"), "7623"),
        "This form's total, ₹78,516.90, and its lines aren't on it: the line's rate (₹7,622.00 on file, ₹7,623.00 here)."],
      [() => pickFirm("AARAV JEWELLERS"), "This form's firm, AARAV JEWELLERS, isn't on it."],
      [() => type(field("Supplier name"), "Jaipur Bullion"), null],
    ] as const) {
      toast.mockClear();
      save.mockClear().mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce(ON_FILE);
      const { unmount } = opened();
      typed();
      fireEvent.click(saveButton());
      expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
      change();
      fireEvent.click(saveButton());
      if (differs) {
        expect(await screen.findByText(WITHOUT_CHANGE)).toBeInTheDocument();
        expect(screen.getByRole("status")).toHaveTextContent(withoutChange(differs));
        expect(saveButton()).toBeDisabled();
        expect(toasted("Already saved")).toBeUndefined();
      } else {
        expect(await screen.findByText("The bill on file")).toBeInTheDocument();
        expect(toasted("Already saved")).toEqual({ title: "Already saved", description: ALREADY });
      }
      unmount();
    }
  });

  it("a refusal with words keeps them, and the key", async () => {
    save.mockRejectedValueOnce({ response: { status: 400, data: { error: "Line 1: the rate can't be less than 0." } } });
    opened();
    typed();
    fireEvent.click(saveButton());
    await waitFor(() => expect(toasted("Could not save")).toEqual(
      { title: "Could not save", description: "Line 1: the rate can't be less than 0.", variant: "destructive" }));
    fireEvent.click(saveButton());
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(sent(0).get("intent_key")).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    expect(sent(1).get("intent_key")).toBe(sent(0).get("intent_key"));
  });

  it("a page opened again is another purchase, with another key", async () => {
    const first = opened();
    typed();
    fireEvent.click(saveButton());
    await screen.findByText("The bill on file");
    first.unmount();
    opened();
    typed();
    fireEvent.click(saveButton());
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(sent(1).get("intent_key")).not.toBe(sent(0).get("intent_key"));
  });
});

/** Another bill on its photo: another supplier, another number. */
const OTHER_READ = {
  supplier: { name: "SHREE JEWELS", gstin: "08CCCCC0000C1Z5", address: "", pan: "", mobile: "" },
  invoice_number: "SJ-77", invoice_date: "21-10-2026", tax_type: "cgst_sgst", total_amount: null,
  line_items: [{ product_name: "Ruby", hsn_code: "7103", quantity: 2, rate: 5000, gst_tax_rate: 0.03, unit: "ct" }],
  warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: false },
};
/** The typed purchase's own photo, read. */
const SAME_READ = { ...OTHER_READ, supplier: { ...OTHER_READ.supplier, name: "JAIPUR BULLION", gstin: "08BBBBB0000B1Z5" },
  invoice_number: "P-15", invoice_date: "20-10-2026",
  line_items: [{ product_name: "Gold Bar 999", hsn_code: "7108", quantity: 10, rate: 7622, gst_tax_rate: 0.03, unit: "gms" }] };
function pickPhoto(container: HTMLElement) {
  fireEvent.change(container.querySelector('input[type="file"]')!,
    { target: { files: [new File(["jpeg"], "bill.jpg", { type: "image/jpeg" })] } });
}
/** C3-2's words for P-16 typed over P-15 after a lost answer: both named, what differs, that bill the main way. */
const CORRECTED = "Is this the bill on file, corrected?";
const ASKED = "Bill #P-15 of 20-10-2026 from JAIPUR BULLION is on file from this page's earlier Save: ₹78,506.60. This form "
  + "holds bill #P-16 of 20-10-2026 from JAIPUR BULLION, ₹78,506.60, which isn't saved. This form's number, P-16, isn't "
  + "on it. If it is that purchase corrected, open that bill and make the change there.";
const anotherPurchase = () => screen.getByRole("button", { name: /Save as another purchase/ });

describe("another bill on the page after a lost answer (RWC-1)", () => {
  /** A purchase typed and saved, its answer a proxy's 502 page. */
  async function savedUnheard() {
    const view = opened();
    typed();
    fireEvent.click(saveButton());
    expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
    return view;
  }

  it("another bill's photo read keeps the key: its Save meets the bill on file, which asks, and another purchase books it",
    async () => {
      save.mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce(ON_FILE).mockResolvedValueOnce({ id: 12, invoice_number: "SJ-77" });
      extract.mockResolvedValueOnce(OTHER_READ);
      const { container } = await savedUnheard();
      pickPhoto(container);
      await screen.findByDisplayValue("SJ-77");
      fireEvent.click(saveButton());
      expect(await screen.findByText(CORRECTED)).toBeInTheDocument();
      expect(sent(1).get("intent_key")).toBe(sent(0).get("intent_key"));
      fireEvent.click(anotherPurchase());
      fireEvent.click(saveButton());
      expect(await screen.findByText("The bill on file")).toBeInTheDocument();
      expect(sent(2).get("invoice_number")).toBe("SJ-77");
      expect(sent(2).get("intent_key")).toBe(`${sent(0).get("intent_key")}-n`);
      expect(toasted("Inward bill saved")).toBeTruthy();
    });

  it("the same bill's photo read again keeps the key", async () => {
    // On file as the photo reads it: its product and HSN are compared (CHECK-3's C3-1).
    save.mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce(
      { ...ON_FILE, line_items: [{ ...LINE, product_name: "Gold Bar 999", hsn_code: "7108" }] });
    extract.mockResolvedValueOnce(SAME_READ);
    const { container } = await savedUnheard();
    pickPhoto(container);
    await waitFor(() => expect(extract).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByPlaceholderText("Rate")).toHaveValue("7622"));
    fireEvent.click(saveButton());
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(sent(1).get("intent_key")).toBe(sent(0).get("intent_key"));
    expect(toasted("Already saved")).toEqual({ title: "Already saved", description: ALREADY });
  });

  it("Read again keeps the key, whatever it reads", async () => {
    // Read again reads the photo picked, which the form held before its read failed; a misread number is met by the
    // words below, with the bill on file named, not booked as another.
    save.mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce(ON_FILE);
    extract.mockRejectedValueOnce({ response: { status: 503, data: { error: "The bill reader is busy. Try again in a minute." } } })
      .mockResolvedValueOnce({ ...SAME_READ, invoice_number: "P-16" });
    const { container } = await savedUnheard();
    pickPhoto(container);
    await waitFor(() => expect(toasted("Couldn't read this bill")).toBeTruthy());
    render(toasted("Couldn't read this bill")!.action);
    fireEvent.click(screen.getByRole("button", { name: "Read again" }));
    await screen.findByDisplayValue("P-16");
    fireEvent.click(saveButton());
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(sent(1).get("intent_key")).toBe(sent(0).get("intent_key"));
  });

  it("another number typed over it: the page stays with the typing, asks (C3-2), and Save as another purchase is its own",
    async () => {
      save.mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce(ON_FILE).mockResolvedValueOnce({ id: 13, invoice_number: "P-16" });
      await savedUnheard();
      type(field("Invoice #"), "P-16");
      fireEvent.click(saveButton());
      expect(await screen.findByText(CORRECTED)).toBeInTheDocument();
      expect(screen.getByText(ASKED)).toBeInTheDocument();
      expect(toasted(CORRECTED)).toBeUndefined();
      expect(toasted("Already saved")).toBeUndefined();
      // Kept: nothing left the page, nothing typed went.
      expect(screen.queryByText("The bill on file")).toBeNull();
      expect(field("Invoice #")).toHaveValue("P-16");
      expect(screen.getByPlaceholderText("Rate")).toHaveValue("7622");
      // Not booked on the page's own guess: Save is off under that key until another purchase is chosen.
      expect(saveButton()).toBeDisabled();
      fireEvent.click(anotherPurchase());
      expect(saveButton()).toBeEnabled();
      expect(saveButton()).toHaveTextContent("Save inward bill");
      fireEvent.click(saveButton());
      expect(await screen.findByText("The bill on file")).toBeInTheDocument();
      expect(sent(1).get("intent_key")).toBe(sent(0).get("intent_key"));
      // The key beside the first (billIntent's keyBeside), so the same choice made twice meets again.
      expect(sent(2).get("intent_key")).toBe(`${sent(0).get("intent_key")}-n`);
      expect(sent(2).get("override_warnings")).toBeNull();
    });

  it("its Open that bill opens the bill in a new tab, the typing kept here", async () => {
    save.mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce(ON_FILE);
    await savedUnheard();
    type(field("Invoice #"), "P-16");
    fireEvent.click(saveButton());
    const words = (await screen.findByText(CORRECTED)).closest("[role=status]") as HTMLElement;
    const open = within(words).getByRole("link", { name: /^Open that bill/ });
    expect(open).toHaveAttribute("href", "/billing/inward-bills/9");
    expect(open).toHaveAttribute("target", "_blank");
    expect(within(words).queryByRole("button", { name: /^Open/ })).toBeNull();
  });

  it.each([
    ["another supplier's GSTIN", () => type(field("Supplier GSTIN"), "08CCCCC0000C1Z5")],
    ["another supplier by name, with no GSTIN", () => {
      type(field("Supplier GSTIN"), "");
      type(screen.getByLabelText("GST rate"), "0");
      type(field("Supplier name"), "SHREE JEWELS");
    }],
  ])("%s typed over it is asked about too (C3-2)", async (_what, change) => {
    save.mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce(ON_FILE);
    await savedUnheard();
    change();
    fireEvent.click(saveButton());
    expect(await screen.findByText(CORRECTED)).toBeInTheDocument();
    expect(screen.queryByText("The bill on file")).toBeNull();
    expect(saveButton()).toBeDisabled();
    expect(anotherPurchase()).toBeInTheDocument();
  });

  it("a refusal as a duplicate is said in the page's own box, headed Possible duplicate, not in a toast over Save (RF-6)", async () => {
    save.mockRejectedValueOnce(REFUSED);
    opened();
    typed();
    fireEvent.click(saveButton());
    expect(await screen.findByText("Possible duplicate")).toBeInTheDocument();
    expect(saveButton()).toHaveTextContent("Record anyway");
    expect(toasted("Possible duplicate")).toBeUndefined();
  });

  it("a lost answer that comes after the page was left is said in a toast, as no button is left to sit over (RF-6)", async () => {
    let fail: (e: unknown) => void = () => {};
    save.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    const { unmount } = opened();
    typed();
    fireEvent.click(saveButton());
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    unmount();
    fail(BAD_GATEWAY);
    await waitFor(() => expect(toasted("The server's answer was lost (502)")).toEqual(
      { title: "The server's answer was lost (502)", description: MAY_BE_SAVED, duration: Infinity }));
  });

  it("the lost answer's words stay until the next Save, or until the page is left", async () => {
    // The next Save's own answer is held, so its saving can be seen.
    save.mockRejectedValueOnce(BAD_GATEWAY).mockReturnValueOnce(new Promise(() => {}));
    const { unmount } = await savedUnheard();
    // On the page (CK-3), not a toast: still there as the person goes on.
    expect(screen.getByText("The server's answer was lost (502)")).toBeInTheDocument();
    fireEvent.click(saveButton());
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("The server's answer was lost (502)")).toBeNull();
    unmount();
    expect(screen.queryByText("The server's answer was lost (502)")).toBeNull();
  });
});

const WITHOUT_CHANGE = "Already saved, without the change";
/** DR2-7's words, naming what isn't on the bill on file (the review's CF-4): "This form's date, 21-10-2026, isn't on it." */
const withoutChange = (differs: string, total = "₹78,506.60") => "Bill #P-15 of 20-10-2026 from JAIPUR BULLION is on file "
  + `from this page's earlier Save: ${total}. ${differs} Open the bill to make the change there.`;
const qtyBox = (n: number) => screen.getAllByPlaceholderText("Qty")[n];
const rateBox = (n: number) => screen.getAllByPlaceholderText("Rate")[n];
const gstBox = (n: number) => screen.getAllByLabelText("GST rate")[n];

describe("a change made since the lost answer, met by the bill on file (CHECK-2's DR2-7)", () => {
  /** The purchase typed, saved with no answer, then `change`d, and saved again: answered with the bill as first sent. */
  async function changedAndSavedAgain(change: () => void, onFile: object = ON_FILE) {
    save.mockRejectedValueOnce(BAD_GATEWAY).mockResolvedValueOnce(onFile);
    const view = opened();
    typed();
    fireEvent.click(saveButton());
    expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
    change();
    fireEvent.click(saveButton());
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    return view;
  }

  it("its words have no Close: they say why Save is off, until another bill is on the form", async () => {
    await changedAndSavedAgain(() => type(dateBox(), "2026-10-21"));
    const words = (await screen.findByText(WITHOUT_CHANGE)).closest("[role=status]") as HTMLElement;
    expect(within(words).queryByRole("button", { name: "Close" })).toBeNull();
    // Just above the Save button it turns off (CK-3).
    expect(words.compareDocumentPosition(saveButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("its Open opens the bill in a new tab: the page keeps no copy, so the typing it keeps stays here", async () => {
    await changedAndSavedAgain(() => type(dateBox(), "2026-10-21"));
    const words = (await screen.findByText(WITHOUT_CHANGE)).closest("[role=status]") as HTMLElement;
    const open = within(words).getByRole("link", { name: /^Open/ });
    expect(open).toHaveAttribute("href", "/billing/inward-bills/9");
    expect(open).toHaveAttribute("target", "_blank");
    expect(open).toHaveAttribute("rel", expect.stringContaining("noopener"));
    // Not the in-app way, which asks and then leaves the typing behind.
    expect(within(words).queryByRole("button", { name: "Open" })).toBeNull();
  });

  it("the same bill's photo read again keeps the key, and Save stays off", async () => {
    extract.mockResolvedValueOnce({ ...SAME_READ, invoice_date: "21-10-2026" });
    const { container } = await changedAndSavedAgain(() => type(dateBox(), "2026-10-21"));
    await screen.findByText(WITHOUT_CHANGE);
    pickPhoto(container);
    await waitFor(() => expect(extract).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getAllByPlaceholderText("Product")[0]).toHaveValue("Gold Bar 999"));
    expect(screen.getByText(WITHOUT_CHANGE)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it("another bill's photo read keeps the key: the words become C3-2's, and another purchase books it", async () => {
    extract.mockResolvedValueOnce(OTHER_READ);
    const { container } = await changedAndSavedAgain(() => type(dateBox(), "2026-10-21"));
    await screen.findByText(WITHOUT_CHANGE);
    pickPhoto(container);
    await screen.findByDisplayValue("SJ-77");
    // At once, from the form as it stands (C3R-3): another supplier and number than the bill on file's, so asked.
    expect(screen.queryByText(WITHOUT_CHANGE)).toBeNull();
    expect(screen.getByText(CORRECTED)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    fireEvent.click(anotherPurchase());
    save.mockResolvedValueOnce({ id: 12, invoice_number: "SJ-77" });
    fireEvent.click(saveButton());
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(sent(2).get("invoice_number")).toBe("SJ-77");
    expect(sent(2).get("intent_key")).toBe(`${sent(0).get("intent_key")}-n`);
    expect(toasted("Inward bill saved")).toBeTruthy();
  });

  it("another bill typed by hand over it: the words become C3-2's at once, Save stays off, and are DR2-7's typed back",
    async () => {
      await changedAndSavedAgain(() => type(dateBox(), "2026-10-21"));
      await screen.findByText(WITHOUT_CHANGE);
      type(field("Invoice #"), "P-16");
      // The words follow the form (C3R-3): another number than the bill on file's, so asked, with no Save between.
      expect(screen.queryByText(WITHOUT_CHANGE)).toBeNull();
      expect(screen.getByText(CORRECTED)).toBeInTheDocument();
      expect(saveButton()).toBeDisabled();
      // Typed back, it is P-15 again, still not on file as typed.
      type(field("Invoice #"), "P-15");
      expect(screen.getByText(WITHOUT_CHANGE)).toBeInTheDocument();
      expect(saveButton()).toBeDisabled();
      type(field("Invoice #"), "P-16");
      save.mockResolvedValueOnce({ id: 13, invoice_number: "P-16" });
      fireEvent.click(anotherPurchase());
      fireEvent.click(saveButton());
      expect(await screen.findByText("The bill on file")).toBeInTheDocument();
      expect(sent(2).get("invoice_number")).toBe("P-16");
      expect(sent(2).get("intent_key")).toBe(`${sent(0).get("intent_key")}-n`);
      expect(toasted("Inward bill saved")).toBeTruthy();
    });

  it("an answer that comes after the page was left is said in a toast, as before: the change isn't on it", async () => {
    let answer: (bill: object) => void = () => {};
    save.mockRejectedValueOnce(BAD_GATEWAY).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const { unmount } = opened();
    typed();
    fireEvent.click(saveButton());
    expect(await screen.findByText("The server's answer was lost (502)")).toBeInTheDocument();
    type(dateBox(), "2026-10-21");
    fireEvent.click(saveButton());
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    unmount();
    answer(ON_FILE);
    await waitFor(() => expect(toasted("Already saved")).toEqual({ title: "Already saved", duration: Infinity,
      description: `${ALREADY} The change made since isn't on it: open the bill and edit it.` }));
    expect(screen.queryByText(WITHOUT_CHANGE)).toBeNull();
  });

  // The review's CF-4: each field that isn't on the bill is named, so a change that keeps the total reads as one.
  it.each([
    ["several at once, in one sentence", () => {
      type(dateBox(), "2026-10-21");
      type(rateBox(0), "7623");
    }, ON_FILE, "This form's date, 21-10-2026, its total, ₹78,516.90, and its lines aren't on it: the line's rate "
      + "(₹7,622.00 on file, ₹7,623.00 here)."],
    // The same bill to the RWC-1 check (case aside), but not as the server keeps it.
    ["the number in other letters", () => type(field("Invoice #"), "p-15"), ON_FILE, "This form's number, p-15, isn't on it."],
    // Saved first with no GSTIN, which was added since: the same supplier by name, but its credit needs the GSTIN.
    ["the supplier's GSTIN, added since", () => {}, { ...ON_FILE, supplier: { ...ON_FILE.supplier, gst_number: null } },
      "This form's supplier's GSTIN, 08BBBBB0000B1Z5, isn't on it."],
    // More than the server's rupee from the lines, it saves as no total: the figure typed is what the form holds.
    ["a printed total past the rupee", () => type(screen.getByLabelText("Total as printed on the bill"), "80000"), ON_FILE,
      "This form's total as printed, ₹80,000.00, isn't on it."],
  ])("names what isn't on the bill: %s", async (_what, change, onFile, differs) => {
    await changedAndSavedAgain(change, onFile);
    expect(await screen.findByText(WITHOUT_CHANGE)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(withoutChange(differs));
    expect(saveButton()).toBeDisabled();
  });

  // The bill form's DR2-2, its twin here: the bill holds the typing only when its lines do, as a set (holdsTyping's way),
  // and what of them differs is said in linesDiffer's words (CHECK-3's C3-1).
  it.each([
    ["another quantity and rate at the same total", () => {
      type(qtyBox(0), "20");
      type(rateBox(0), "3811");
    }, ON_FILE, "the line's quantity (10 on file, 20 here); the line's rate (₹7,622.00 on file, ₹3,811.00 here)"],
    ["another line count at the same total", () => {
      type(qtyBox(0), "5");
      fireEvent.click(screen.getByRole("button", { name: /Add line/ }));
      type(qtyBox(1), "5");
      type(rateBox(1), "7622");
      type(gstBox(1), "3");
    }, ON_FILE, "the lines (1 on file, 2 here)"],
    // 10 x 3811 at 3% and 5 x 7622 at 0% typed; on file, the 3% on the other line: the same total, other credit.
    ["the GST rate on another line, at the same total", () => {
      type(rateBox(0), "3811");
      fireEvent.click(screen.getByRole("button", { name: /Add line/ }));
      type(qtyBox(1), "5");
      type(rateBox(1), "7622");
      type(gstBox(1), "0");
    }, { ...ON_FILE, total_amount: "77363.30", line_items: [
      { ...LINE, rate: "3811.000", gst_tax_rate: "0.0000" },
      { ...LINE, id: 32, quantity: "5.000", gst_tax_rate: "0.0300" },
    ] }, "the lines' figures (the same figures, on other lines)"],
    ["a line's rate missing from the answer", () => {}, { ...ON_FILE, line_items: [{ ...LINE, rate: null }] },
      "a line's figures (not known)"],
    ["a line's GST rate missing from the answer", () => {}, { ...ON_FILE, line_items: [{ ...LINE, gst_tax_rate: undefined }] },
      "a line's figures (not known)"],
    ["a line's quantity missing from the answer", () => {}, { ...ON_FILE, line_items: [{ ...LINE, quantity: "" }] },
      "a line's figures (not known)"],
    // Can't be compared counts as different (CHECK-3's brief): before C3-1 an answer without lines was let pass.
    ["an answer without lines", () => {}, { ...ON_FILE, line_items: undefined }, "the lines (not known)"],
  ])("%s: the lines aren't the form's, so the page stays", async (_what, change, onFile, differ) => {
    await changedAndSavedAgain(change, onFile);
    expect(await screen.findByText(WITHOUT_CHANGE)).toBeInTheDocument();
    // At the same total, the lines are what is named, and only they (CF-4).
    const total = formatMoney(Number((onFile as typeof ON_FILE).total_amount));
    expect(screen.getByRole("status")).toHaveTextContent(withoutChange(`This form's lines aren't on it: ${differ}.`, total));
    expect(screen.queryByText("The bill on file")).toBeNull();
    expect(saveButton()).toBeDisabled();
    expect(toasted("Already saved")).toBeUndefined();
  });

  it.each([
    ["the lines as on file, the quantity and rate as stored, to 3 places", () => {
      type(qtyBox(0), "10.000");
      type(rateBox(0), "7622.00");
    }, ON_FILE],
    // The server's lines come in no set order (LineItem has none): the same lines another way round are the same bill.
    ["the same lines in another order", () => {
      type(qtyBox(0), "5");
      fireEvent.click(screen.getByRole("button", { name: /Add line/ }));
      type(qtyBox(1), "5");
      type(rateBox(1), "7622");
      type(gstBox(1), "0");
    }, { ...ON_FILE, total_amount: "77363.30", line_items: [
      { ...LINE, quantity: "5.000", gst_tax_rate: "0.0000" },
      { ...LINE, id: 32, quantity: "5.000", gst_tax_rate: "0.0300" },
    ] }],
  ])("%s: the bill holds the typing, and opens", async (_what, change, onFile) => {
    await changedAndSavedAgain(change, onFile);
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(toasted("Already saved")).toEqual({ title: "Already saved", description: ALREADY });
  });
});

describe("the duplicate's refusal names the bill on file", () => {
  it("row 44: its number, date, supplier and total, the firm, Open and Record anyway", async () => {
    save.mockRejectedValueOnce(REFUSED);
    opened();
    typed();
    fireEvent.click(saveButton());
    const panel = (await screen.findByText(/already exists for KIRAN GOLD HOUSE/)).closest("div.rounded-lg") as HTMLElement;
    expect(panel).toHaveTextContent("An inward bill #P-15 from JAIPUR BULLION already exists for KIRAN GOLD HOUSE. "
      + "Saving will record a second copy.");
    expect(panel).toHaveTextContent("On file: bill P/15 of 02-10-2026 from JAIPUR BULLION, ₹78,506.60. Open");
    expect(saveButton()).toHaveTextContent("Record anyway");
    // Inside the app, so the typing isn't dropped without a word (W-6).
    fireEvent.click(within(panel).getByRole("link", { name: "Open" }));
    expect(await screen.findByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Leave Page" }));
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(screen.queryByText("The register")).toBeNull();
  });

  it("Record anyway for the same purchase sends override_warnings, and the same key", async () => {
    save.mockRejectedValueOnce(REFUSED);
    opened();
    typed();
    fireEvent.click(saveButton());
    await screen.findByText(/On file: bill P\/15/);
    fireEvent.click(screen.getByRole("button", { name: /Record anyway/ }));
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(sent(0).get("override_warnings")).toBeNull();
    expect(sent(1).get("override_warnings")).toBe("true");
    expect(sent(1).get("intent_key")).toBe(sent(0).get("intent_key"));
  });
});

describe("Record anyway belongs to what it was about (RW-5)", () => {
  const changes: [string, () => void][] = [
    ["the number", () => type(field("Invoice #"), "P-16")],
    ["the supplier's name", () => type(field("Supplier name"), "SHREE JEWELS")],
    ["the supplier's GSTIN", () => type(field("Supplier GSTIN"), "08CCCCC0000C1Z5")],
    ["the date", () => type(dateBox(), "2026-10-21")],
    ["the firm", () => pickFirm("AARAV JEWELLERS")],
  ];
  it.each(changes)("row 47: %s changed after a refusal is checked again", async (_what, change) => {
    save.mockRejectedValueOnce(REFUSED);
    opened();
    typed();
    fireEvent.click(saveButton());
    await screen.findByText(/On file: bill P\/15/);
    change();
    expect(saveButton()).toHaveTextContent("Save inward bill");
    expect(screen.queryByText(/already exists/)).toBeNull();
    fireEvent.click(saveButton());
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(sent(1).get("override_warnings")).toBeNull();
  });

  it("changed back, it is the purchase refused again", async () => {
    save.mockRejectedValueOnce(REFUSED);
    opened();
    typed();
    fireEvent.click(saveButton());
    await screen.findByText(/On file: bill P\/15/);
    type(field("Invoice #"), "P-16");
    type(field("Invoice #"), "P-15");
    expect(saveButton()).toHaveTextContent("Record anyway");
  });
});

/** A photo's read: the purchase typed above, as read. */
const read = (warnings: object) => ({
  supplier: { name: "JAIPUR BULLION", gstin: "08BBBBB0000B1Z5", address: "", pan: "", mobile: "" },
  invoice_number: "P-15", invoice_date: "20-10-2026", tax_type: "cgst_sgst", total_amount: null,
  line_items: [{ product_name: "Gold Bar 999", hsn_code: "7108", quantity: 10, rate: 7622, gst_tax_rate: 0.03, unit: "gms" }],
  warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: false, ...warnings },
});
async function readPhoto(warnings: object) {
  extract.mockResolvedValueOnce(read(warnings));
  const { container } = opened();
  fireEvent.change(container.querySelector('input[type="file"]')!,
    { target: { files: [new File(["jpeg"], "bill.jpg", { type: "image/jpeg" })] } });
  await screen.findByDisplayValue("P-15");
}

describe("a read's own warnings", () => {
  it("a read's duplicate keeps today's words, and its Record anyway sends override_warnings", async () => {
    await readPhoto({ duplicate: true });
    expect(screen.getByText("An inward bill with this number already exists for this firm. Saving will record a second copy."))
      .toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Record anyway/ }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(sent(0).get("override_warnings")).toBe("true");
  });

  it("a read's duplicate goes with a change of what it was for", async () => {
    await readPhoto({ duplicate: true });
    type(field("Invoice #"), "P-16");
    expect(screen.queryByText(/already exists/)).toBeNull();
    fireEvent.click(saveButton());
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(sent(0).get("override_warnings")).toBeNull();
  });

  it("a GSTIN mismatch ticked and saved sends no override_warnings: the tick is the page's", async () => {
    await readPhoto({ gstin_mismatch: true });
    fireEvent.click(screen.getByRole("checkbox", { name: "Record anyway" }));
    fireEvent.click(saveButton());
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(sent(0).get("override_warnings")).toBeNull();
    expect(sent(0).get("intent_key")).toMatch(/^[A-Za-z0-9-]{8,64}$/);
  });
});
