/**
 * A save whose answer never comes, or comes lost (walkthrough W-7, W-8; CONTRACT.md §1.3, §3, §6).
 * - W-7: a save the server got but never answered showed "Saving…" for good, every button off; the only way out (a
 *   refresh) led into W-1. The create now has a time limit of its own, and then the review says what is true, checks
 *   by the bill's key, and ends in the bill on file or the form back, ready to save.
 * - W-8: after a lost answer (a 502 once the server had saved) the form said "Create Failed", and Confirm again said
 *   the number already exists; typing the next number booked the sale twice (583/585). Now the words say the bill is
 *   on file, with its number, and open it; a number another bill took shows the server's words, which name that bill,
 *   with a way to open it.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderAt } from "@/test/renderRoutes";
import InvoiceForm from "./InvoiceForm";
import { deviceCopy } from "@/test/deviceCopies";

type Line = { quantity: string; rate: string; gst_tax_rate: string; product_name?: string; hsn_code?: string; unit?: string };
type Row = { id: number; invoice_number: string; invoice_date: string; party_name: string; customer_name: string; total_amount?: string; customer?: number;
  business?: number; type_of_invoice?: string; payment_mode?: string; place_of_supply?: string; is_igst_applicable?: boolean; line_items?: Line[] };
type Sent = { intentKey?: string; invoiceNumber: string; invoice_date: string; total: number; customerId: string;
  businessId?: string; type?: string; paymentMode?: string; placeOfSupply?: string; isIGST?: boolean; items?: { qty: number; rate: number; gstRate: number; productName?: string; hsn?: string; unit?: string }[] };

const { get, create, server, toast, device } = vi.hoisted(() => {
  const server = {
    booked: [] as Row[],
    byKey: {} as Record<string, Row>,
    // How the next create's answer comes, once the server has (or hasn't) booked it.
    answer: "now" as "now" | "timeout" | "502" | "unreached" | "number taken",
    lookups: [] as string[],
    lookupFails: 0,
    // A slow lookup: held until the test lets it answer.
    lookupHeld: false,
    heldLookups: [] as Array<() => void>,
    numberLookups: [] as string[],
  };
  const words = (row: Row) => `bill ${row.invoice_number} of ${row.invoice_date.split("-").reverse().join("-")} for ${row.party_name}`;
  const answer = (url: string) => {
    const [path, query = ""] = url.split("?");
    const q = new URLSearchParams(query);
    if (path === "invoices/" && q.has("intent_key")) {
      server.lookups.push(q.get("intent_key")!);
      if (server.lookupFails > 0) {
        server.lookupFails -= 1;
        return Promise.reject(Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" }));
      }
      // The list's row: no lines (the bill's own page has them).
      const found = () => {
        const row = server.byKey[q.get("intent_key")!];
        const listed = row ? (({ line_items: _lines, ...rest }) => rest)(row) : undefined;
        return { data: { count: row ? 1 : 0, results: listed ? [listed] : [] } };
      };
      if (server.lookupHeld) return new Promise((resolve) => { server.heldLookups.push(() => resolve(found())); });
      return Promise.resolve(found());
    }
    if (path === "invoices/" && q.has("invoice_number")) {
      server.numberLookups.push(query);
      const row = server.booked.find((r) => r.invoice_number === q.get("invoice_number"));
      return Promise.resolve({ data: { count: row ? 1 : 0, results: row ? [row] : [] } });
    }
    // The bill's own page, with its lines, read before a bill on file is said to hold the typing (CHECK-2's DR2-2).
    const own = /^invoices\/(\d+)\/$/.exec(path);
    if (own) {
      const row = server.booked.find((b) => String(b.id) === own[1]);
      return row ? Promise.resolve({ data: row }) : Promise.reject(Object.assign(new Error("Not found"), { response: { status: 404 } }));
    }
    if (path === "invoices/next_invoice_number/") return Promise.resolve({ data: { next_invoice_number: "KGH/2026-27/81" } });
    if (path === "invoices/check_duplicate/") return Promise.resolve({ data: { exists: false, message: "" } });
    if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
    return Promise.resolve({ data: [] });
  };
  return {
    server,
    device: { phone: false },
    toast: vi.fn(),
    get: vi.fn(answer),
    create: vi.fn(async (sent: Sent): Promise<unknown> => {
      const how = server.answer;
      server.answer = "now";
      if (how === "unreached") throw Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" });
      if (how === "number taken") {
        const other = server.booked.find((r) => r.invoice_number === sent.invoiceNumber)!;
        throw { response: { status: 409, data: { error: "duplicate_invoice_number",
          detail: `An outward invoice with this number already exists for this business in the same financial year: ${words(other)}.` } } };
      }
      const had = sent.intentKey ? server.byKey[sent.intentKey] : undefined;
      if (had) return { ...had, already_booked: true, detail: `Already saved: this is ${words(had)}. Nothing was saved twice.` };
      // As the server stores it: the total to the paisa, and the firm, kind, payment, place, heads and lines too (CHECK-2's
      // fixes, DR2-2).
      const row: Row = { id: 401 + server.booked.length, invoice_number: sent.invoiceNumber, invoice_date: sent.invoice_date,
        party_name: "LOCAL BUYER", customer_name: "LOCAL BUYER", total_amount: sent.total.toFixed(2), customer: Number(sent.customerId),
        business: Number(sent.businessId), type_of_invoice: String(sent.type ?? "OUTWARD").toLowerCase(), payment_mode: sent.paymentMode ?? "",
        place_of_supply: sent.placeOfSupply ?? "", is_igst_applicable: !!sent.isIGST,
        line_items: (sent.items ?? []).map((it) => ({ product_name: it.productName || "Item", hsn_code: it.hsn || "", unit: it.unit,
          quantity: Number(it.qty).toFixed(3), rate: Number(it.rate).toFixed(3), gst_tax_rate: (it.gstRate / 100).toFixed(4) })) };
      server.booked.push(row);
      if (sent.intentKey) server.byKey[sent.intentKey] = row;
      if (how === "timeout") throw Object.assign(new Error("timeout of 45000ms exceeded"), { code: "ECONNABORTED" });
      if (how === "502") throw { response: { status: 502, data: "<html><title>502 Bad Gateway</title></html>" } };
      return row;
    }),
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn() } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => device.phone }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

afterEach(() => {
  // The forms go first: a form going writes its copy (CHECK-2's fixes, DESIGN.md §3.2), which mustn't reach the next test.
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  Object.assign(server, { booked: [], byKey: {}, answer: "now", lookups: [], lookupFails: 0, lookupHeld: false, heldLookups: [], numberLookups: [] });
  device.phone = false;
  create.mockClear(); get.mockClear(); toast.mockClear();
});

const numberBox = () => screen.getByLabelText("Invoice Number") as HTMLInputElement;
const pick = (picker: string, text: string) => { fireEvent.click(screen.getByRole("button", { name: picker })); fireEvent.click(screen.getByText(text)); };
const review = () => screen.getByRole("dialog", { name: "Review invoice before saving" });
const reviewGone = () => screen.queryByRole("dialog", { name: "Review invoice before saving" }) === null;
const sentKey = (call: number) => (create.mock.calls[call][0] as Sent).intentKey;
const failedToast = () => toast.mock.calls.some(([t]) => String(t?.title ?? "").startsWith("Create Failed"));
async function saveBill(answer: typeof server.answer) {
  renderAt("/billing/invoice/add", <InvoiceForm mode="create" />);
  await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/81"));
  fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-09-14" } });
  pick("Customer: Search Customer", "LOCAL BUYER");
  pick("Product, line 1: Search Product", "Gold Ornaments 22K");
  fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
  server.answer = answer;
  fireEvent.click(screen.getAllByRole("button", { name: device.phone ? /^Create$/ : /Create Invoice/ })[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Confirm & Save" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
}
const ON_FILE = "Already saved: bill KGH/2026-27/81 of 14-09-2026 for LOCAL BUYER.";

describe("a save with no answer within its time limit (W-7)", () => {
  it("says what is true, not an error, checks by the bill's key, and opens the bill on file", async () => {
    await saveBill("timeout");
    expect(await screen.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(server.lookups).toEqual([sentKey(0)]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: ON_FILE }));
    expect(failedToast()).toBe(false);
    expect(server.booked).toHaveLength(1);
    expect(deviceCopy()).toBeNull();
  }, 30000);

  it("says the bill may already be saved while it can't check, and checks again on asking", async () => {
    server.lookupFails = 1;
    await saveBill("timeout");
    const sheet = review();
    expect(await within(sheet).findByText("No answer from the server yet. The bill may already be saved.")).toBeInTheDocument();
    expect(await within(sheet).findByText(/couldn't be checked just now/)).toBeInTheDocument();
    expect(failedToast()).toBe(false);
    fireEvent.click(within(sheet).getByRole("button", { name: "Check if saved" }));
    expect(await screen.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(server.lookups).toHaveLength(2);
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("puts the form back, ready to save, when the bill isn't on file, and saves it once with its key", async () => {
    await saveBill("unreached");
    const sheet = review();
    // What the page knows: not on file yet, as the server may still be booking it (review R1-2).
    expect(await within(sheet).findByText("It isn't on file yet. Save it again when ready: it can't be saved twice.")).toBeInTheDocument();
    const confirm = within(sheet).getByRole("button", { name: "Confirm & Save" });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(sentKey(1)).toBe(sentKey(0));
    expect(await screen.findByText("Landed on /billing/invoice/list")).toBeInTheDocument();
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("lets Go back and Escape work again once the time limit has passed", async () => {
    server.lookupFails = 1;
    await saveBill("timeout");
    await within(review()).findByText(/couldn't be checked just now/);
    for (const button of within(review()).getAllByRole("button", { name: "Go back" })) expect(button).toBeEnabled();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(reviewGone()).toBe(true));
    expect(numberBox().value).toBe("KGH/2026-27/81");
  }, 30000);
});

describe("the no-answer box's Check if saved (review R1-9)", () => {
  // 32 px tall, where the review's other buttons are 44 px, and the GST pills got a 44 px tap (D-25).
  it("is a 44 px tap on a phone", async () => {
    device.phone = true;
    server.lookupFails = 1;
    await saveBill("timeout");
    const check = await within(review()).findByRole("button", { name: "Check if saved" });
    expect(check).toHaveClass("h-11");
    expect(check).not.toHaveClass("h-8");
  }, 30000);

  it("keeps its size on a laptop", async () => {
    server.lookupFails = 1;
    await saveBill("timeout");
    expect(await within(review()).findByRole("button", { name: "Check if saved" })).toHaveClass("h-8");
  }, 30000);
});

describe("a lost answer (W-8)", () => {
  it("says the bill is on file, with its number, and opens it: no \"Create Failed\"", async () => {
    await saveBill("502");
    expect(await screen.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bill KGH/2026-27/81 is on file", description: ON_FILE }));
    expect(failedToast()).toBe(false);
    expect(server.booked).toHaveLength(1);
  }, 30000);

  it("when it can't check, says the bill may already be saved; Confirm again gets the bill on file, opens it, and makes nothing", async () => {
    server.lookupFails = 1;
    await saveBill("502");
    const sheet = review();
    expect(await within(sheet).findByText(/The bill may already be saved/)).toBeInTheDocument();
    await within(sheet).findByText(/couldn't be checked just now/);
    fireEvent.click(within(sheet).getByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(sentKey(1)).toBe(sentKey(0));
    expect(await screen.findByText("Landed on /billing/invoice/401")).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      description: "Already saved: this is bill KGH/2026-27/81 of 14-09-2026 for LOCAL BUYER. Nothing was saved twice.",
    }));
    expect(failedToast()).toBe(false);
    expect(server.booked).toHaveLength(1);
  }, 30000);
});

// Review R1-1: the server keeps the bill as first sent (contract §1.3), and the page said only "Already saved". Then it
// said the change wasn't on it and left for the bill, and the change went with the page (CHECK-2's fixes, DESIGN.md §1,
// §9b DR2-3, DR2-4): now the page stays with the change, names both, and Save is off under that key. Its own first send
// may be bill N, as a send of it went unanswered here, so the words say so, not "another bill".
describe("a change made after a lost answer", () => {
  const BOTH_NAMED = "Bill KGH/2026-27/81 is on file under this bill's save key: LOCAL BUYER, 14-09-2026, ₹61,800.00. "
    + "This form holds LOCAL BUYER, 14-09-2026, ₹62,830.00, which isn't on bill KGH/2026-27/81.";
  // The notice for a bill under the form's key that isn't this one.
  const notice = () => screen.findByText((_, el) => el?.getAttribute("role") === "alert" && /under this bill's save key/.test(el.textContent ?? ""));
  const changeRate = (rate: string) => {
    fireEvent.click(within(review()).getAllByRole("button", { name: "Go back" })[0]);
    fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: rate } });
  };
  /** The bill on file and the form both named, the change kept on the page and in its copy, nothing dropped or booked. */
  async function keptWithBothNamed(key: string | undefined) {
    const said = await notice();
    expect(said).toHaveTextContent(BOTH_NAMED);
    expect(within(said).getByRole("link", { name: "Open bill KGH/2026-27/81" })).toHaveAttribute("href", "/billing/invoice/401");
    expect(screen.queryByText(/Landed on/)).toBeNull();
    expect(screen.getByRole("textbox", { name: "Rate, line 1" })).toHaveValue("6100");
    expect(deviceCopy()).toEqual(expect.objectContaining({ intentKey: key, total: 62830, onFile: expect.objectContaining({ number: "KGH/2026-27/81" }) }));
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Bill KGH/2026-27/81 is on file" }));
    expect(server.booked).toHaveLength(1);
  }

  it("then Confirm again, answered with the bill as first saved: stays with the change, both named, and Save off", async () => {
    server.lookupFails = 1;
    await saveBill("502");
    await within(review()).findByText(/couldn't be checked just now/);
    changeRate("6100");
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    expect(within(review()).getAllByText("₹62,830.00").length).toBeGreaterThan(0);
    fireEvent.click(within(review()).getByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(sentKey(1)).toBe(sentKey(0));
    await keptWithBothNamed(sentKey(0));
    expect(within(review()).getByRole("button", { name: "Confirm & Save" })).toBeDisabled();
  }, 30000);

  it("while a slow lookup runs, which then finds the bill: stays with the change, both named, and Save off", async () => {
    server.lookupHeld = true;
    await saveBill("502");
    await within(review()).findByText("Checking whether it is on file…");
    changeRate("6100");
    await act(async () => { server.heldLookups.splice(0).forEach((answer) => answer()); });
    await keptWithBothNamed(sentKey(0));
    // Said on the form, where Go back left the person; the review, opened again, can't save it under that key.
    expect(reviewGone()).toBe(true);
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    expect(await within(review()).findByRole("button", { name: "Confirm & Save" })).toBeDisabled();
    expect(create).toHaveBeenCalledTimes(1);
  }, 30000);
});

describe("a number another bill took (W-8)", () => {
  it("shows the server's words, which name the bill on file, with a way to open it", async () => {
    server.booked.push({ id: 399, invoice_number: "KGH/2026-27/81", invoice_date: "2026-09-13", party_name: "PATEL DIAMONDS", customer_name: "PATEL" });
    await saveBill("number taken");
    const sheet = review();
    expect(await within(sheet).findByText(
      "An outward invoice with this number already exists for this business in the same financial year: bill KGH/2026-27/81 of 13-09-2026 for PATEL DIAMONDS.",
    )).toBeInTheDocument();
    const open = await within(sheet).findByRole("link", { name: "Open bill KGH/2026-27/81" });
    expect(open).toHaveAttribute("href", "/billing/invoice/399");
    expect(open).toHaveAttribute("target", "_blank");
    // Looked up by its number, the firm and the bill's financial year, as the server's rule has it.
    expect(new URLSearchParams(server.numberLookups[0])).toEqual(new URLSearchParams({
      invoice_number: "KGH/2026-27/81", business_id: "1", type_of_invoice: "outward", start_date: "2026-04-01", end_date: "2027-03-31",
    }));
    expect(failedToast()).toBe(false);
    // Another number, and it saves.
    fireEvent.click(within(sheet).getAllByRole("button", { name: "Go back" })[0]);
    fireEvent.change(numberBox(), { target: { value: "P-82" } });
    await act(() => new Promise((r) => setTimeout(r, 30)));
    fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
    expect(within(review()).queryByText(/already exists/)).toBeNull();
    fireEvent.click(within(review()).getByRole("button", { name: "Confirm & Save" }));
    expect(await screen.findByText("Landed on /billing/invoice/list")).toBeInTheDocument();
    expect(server.booked.map((r) => r.invoice_number)).toEqual(["KGH/2026-27/81", "P-82"]);
  }, 30000);
});
