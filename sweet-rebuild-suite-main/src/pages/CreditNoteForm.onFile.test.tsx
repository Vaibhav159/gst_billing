/**
 * CHECK-2's fixes, 10.4 with 10.8's DR2-2 and DR2-4: the credit note. Its key is made per opening and never leaves the
 * form, so a resend answered `already_booked` is this form's own first note. It is set against what the form sent: the
 * date, the typed number, the line count, each line's piece and quantity to the thousandth, and the total to the paisa;
 * a field missing on either side differs. It holds: the note opens, as before. It differs: the form stays as typed, the
 * note is named with Open credit note CN as the only button, Confirm & Save is off for the key, and the link "Save this
 * as a new note" gives a key derived from this one and closes the review.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import CreditNoteForm from "./CreditNoteForm";

type Answer = { data: unknown } | { reject: unknown };
const { server, toast } = vi.hoisted(() => ({
  server: { posts: [] as Array<Record<string, unknown>>, answers: [] as Answer[], numbers: [] as string[], asked: 0 },
  toast: vi.fn(),
}));

vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => {
      if (url === "invoices/208/") return Promise.resolve({ data: bill });
      if (url === "businesses/1/") return Promise.resolve({ data: { id: 1, name: "KIRAN JEWELLERS", gst_number: "08AAAPK1234L1Z5", state_name: "Rajasthan" } });
      if (url.startsWith("credit-notes/next_number/")) {
        server.asked += 1;
        return Promise.resolve({ data: { next_number: server.numbers.shift() ?? "CN/2026-27/4" } });
      }
      if (url.startsWith("credit-notes/?")) return Promise.resolve({ data: { count: 0, next: null, previous: null, results: [] } });
      return Promise.resolve({ data: {} });
    },
    post: (_url: string, body: Record<string, unknown>) => {
      server.posts.push(body);
      const answer = server.answers.shift() ?? { data: { id: 4, note_number: "CN/2026-27/4" } };
      return "reject" in answer ? Promise.reject(answer.reject) : Promise.resolve(answer);
    },
  },
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canCreate: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const bill = {
  id: 208, invoice_number: "208", invoice_date: "2026-11-12", business: 1, customer: 8, customer_name: "Sona Ornaments",
  type_of_invoice: "outward", total_amount: "179879.00", round_off: "-0.200", party_name: "Sona Ornaments",
  party_address: "Manek Chowk, Ahmedabad", party_gstin: "24AACFS5512M1Z8", party_state: "Gujarat", place_of_supply: "24",
  line_items: [
    { id: 501, invoice: 208, product_name: "Gold necklace 22K", hsn_code: "711319", gst_tax_rate: "0.0300", quantity: "18.400",
      rate: "7400.000", amount: "140244.800", cgst: "0.000", sgst: "0.000", igst: "4084.800", unit: "gms" },
    { id: 502, invoice: 208, product_name: "Silver payal", hsn_code: "711311", gst_tax_rate: "0.0300", quantity: "250.000",
      rate: "95.000", amount: "24462.500", cgst: "0.000", sgst: "0.000", igst: "712.500", unit: "gms" },
  ],
};

const LOST = "The answer didn't come back, so the note may be saved. Confirm & Save again: it won't be saved twice.";
const DETAIL = "Already saved: this is credit note CN/2026-27/3 of 21-11-2026 on bill 208 for Sona Ornaments. Nothing was saved twice.";
const FIRST_SAVE = /is on file from this form's first save/;
// The necklace back whole, as the server answers it: what the form sends in `resend`.
const LINE = { id: 31, source_line_id: 501, product_name: "Gold necklace 22K", quantity: "18.400", amount: "140244.800" };
const NOTE: Record<string, unknown> = { id: 3, note_number: "CN/2026-27/3", note_date: "2026-11-21", total_amount: "140245.00", lines: [LINE] };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-21T10:00:00+05:30") });
  Object.assign(server, { posts: [], answers: [], numbers: ["CN/2026-27/3", "CN/2026-27/3"], asked: 0 });
  toast.mockClear();
});
afterEach(() => vi.useRealTimers());

const renderForm = () => renderRoutes([{ path: "/billing/invoice/:id/credit-note", element: <CreditNoteForm /> }], ["/billing/invoice/208/credit-note"]);
const sheetOf = () => screen.queryByRole("dialog", { name: "Review credit note before saving" });
const press = (sheet: HTMLElement, name: string | RegExp) => fireEvent.click(within(sheet).getByRole("button", { name }));
const numberBox = () => screen.findByRole("textbox", { name: /note no/i });
const typeNumber = async (value: string) => fireEvent.change(await numberBox(), { target: { value } });
const header = (sheet: HTMLElement) => within(sheet).getByText(/^Credit note · /);

/**
 * The necklace came back whole; Confirm & Save's answer is lost (a 502), and Confirm & Save again is answered with
 * `note` under the form's key. `before` types into the form first.
 */
async function resend(note: Record<string, unknown>, before?: () => Promise<unknown>) {
  server.answers = [{ reject: { response: { status: 502, data: "" } } }, { data: { ...note, already_booked: true, detail: DETAIL } }];
  const page = renderForm();
  await before?.();
  fireEvent.change(await screen.findByRole("textbox", { name: "Came back, Gold necklace 22K" }), { target: { value: "18.4" } });
  fireEvent.click(screen.getByRole("button", { name: "Review & save" }));
  const sheet = await screen.findByRole("dialog", { name: "Review credit note before saving" });
  press(sheet, /Confirm & Save/);
  await within(sheet).findByText(LOST);
  press(sheet, /Confirm & Save/);
  await waitFor(() => expect(server.posts).toHaveLength(2));
  return { ...page, sheet };
}

describe("a credit note resent and answered with the note on file (CHECK-2's 10.4)", () => {
  // The guards: it holds, as before.
  it("opens the note when it holds what the form sent, as before", async () => {
    const { router } = await resend(NOTE);
    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/credit-note/3"));
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Credit note already saved" }));
  });

  it("compares by value: the server's numbers written otherwise still hold", async () => {
    const { router } = await resend({ ...NOTE, total_amount: "140245", lines: [{ ...LINE, quantity: "18.4" }] });
    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/credit-note/3"));
  });

  it("doesn't compare a number the form only suggested: the server numbers an untyped note", async () => {
    const { router } = await resend({ ...NOTE, note_number: "CN/2026-27/4" });
    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/credit-note/3"));
  });

  it("holds with the typed number the note carries", async () => {
    const { router } = await resend({ ...NOTE, note_number: "CN-17" }, () => typeNumber("CN-17"));
    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/credit-note/3"));
    expect(server.posts[1].note_number).toBe("CN-17");
  });

  // 10.8's DR2-2: each field alone, and each missing.
  it.each<[string, Record<string, unknown>]>([
    ["its date", { note_date: "2026-11-20" }],
    ["its line count", { lines: [LINE, { id: 32, source_line_id: 502, quantity: "1.000", amount: "97.850" }] }],
    ["a line's piece", { lines: [{ ...LINE, source_line_id: 502 }] }],
    ["a line's quantity, by a thousandth", { lines: [{ ...LINE, quantity: "18.401" }] }],
    ["its total, by a paisa", { total_amount: "140245.01" }],
    ["its date missing", { note_date: undefined }],
    ["its lines missing", { lines: undefined }],
    ["a line's piece missing", { lines: [{ ...LINE, source_line_id: null }] }],
    ["a line's quantity missing", { lines: [{ ...LINE, quantity: undefined }] }],
    ["its total missing", { total_amount: undefined }],
  ])("differs by %s: the note is named, the form stays, and Confirm & Save is off", async (_what, change) => {
    const { router, sheet } = await resend({ ...NOTE, ...change });
    expect(await within(sheet).findByText(FIRST_SAVE)).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: /Confirm & Save/ })).toBeDisabled();
    expect(router.state.location.pathname).toBe("/billing/invoice/208/credit-note");
    expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: expect.stringMatching(/^Credit note not saved: \S+ is on file$/), variant: "destructive" }));
  });

  it("differs by the typed number: one typed since isn't the note's", async () => {
    const { sheet } = await resend({ ...NOTE, note_number: "CN-17" }, () => typeNumber("CN-18"));
    expect(await within(sheet).findByText(FIRST_SAVE)).toHaveTextContent("Credit note CN-17 of 21-11-2026, ₹1,40,245.00, is on file");
    expect(within(sheet).getByRole("button", { name: /Confirm & Save/ })).toBeDisabled();
  });

  it("names the note as this form's own, with Open credit note CN its only button, in a tab of its own", async () => {
    const { sheet } = await resend({ ...NOTE, note_date: "2026-11-20" });
    const alert = (await within(sheet).findByText(FIRST_SAVE)).closest<HTMLElement>('[role="alert"]')!;
    const open = within(alert).getByRole("link", { name: "Open credit note CN/2026-27/3" });
    expect(open).toHaveAttribute("href", "/billing/credit-note/3");
    expect(open).toHaveAttribute("target", "_blank");
    // The other way is a link, not a button pressed by habit (10.8's DR2-4).
    expect([...alert.querySelectorAll('[class*="premium-btn"]')]).toEqual([open]);
    expect(alert).toHaveTextContent("Deleted CN/2026-27/3 on its page? Save this as a new note");
    expect(within(alert).getByRole("button", { name: "Save this as a new note" })).not.toHaveClass("premium-btn-primary");
    expect(alert).not.toHaveTextContent(/another note/i);
  });

  it("keeps Confirm & Save off for the key when the review is opened again, and sends nothing", async () => {
    const { sheet } = await resend({ ...NOTE, total_amount: "140245.01" });
    await within(sheet).findByText(FIRST_SAVE);
    fireEvent.click(within(sheet).getAllByRole("button", { name: "Go back" }).at(-1)!);
    await waitFor(() => expect(sheetOf()).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Review & save" }));
    const again = await screen.findByRole("dialog", { name: "Review credit note before saving" });
    expect(within(again).getByRole("alert")).toHaveTextContent(FIRST_SAVE);
    const confirm = within(again).getByRole("button", { name: /Confirm & Save/ });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    await new Promise((r) => setTimeout(r, 30));
    expect(server.posts).toHaveLength(2);
  });

  it("Save this as a new note gives a key derived from this one and closes the review; the review and Confirm & Save book it", async () => {
    const { router, sheet } = await resend({ ...NOTE, note_date: "2026-11-20" });
    await within(sheet).findByText(FIRST_SAVE);
    press(sheet, "Save this as a new note");
    await waitFor(() => expect(sheetOf()).toBeNull());
    await new Promise((r) => setTimeout(r, 30));
    expect(server.posts).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Review & save" }));
    const next = await screen.findByRole("dialog", { name: "Review credit note before saving" });
    expect(within(next).queryByRole("alert")).toBeNull();
    // The note on file may no longer be this form's: the number is asked afresh (mayBeOnFile cleared).
    await waitFor(() => expect(header(next)).toHaveTextContent("Credit note · CN/2026-27/4 ·"));
    press(next, /Confirm & Save/);
    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/credit-note/4"));
    expect(server.posts).toHaveLength(3);
    expect(server.posts[1].intent_key).toBe(server.posts[0].intent_key);
    expect(server.posts[2].intent_key).toBe(`${server.posts[0].intent_key}-n`);
    expect(server.posts[2]).not.toHaveProperty("note_number");
    expect(toast).toHaveBeenLastCalledWith({ title: "Credit note saved", description: "CN/2026-27/4 against bill 208" });
  });

  it("asks afresh for a typed number that was the note's", async () => {
    server.numbers = ["CN/2026-27/3"]; // asked as the form opens; typed over, then asked again by the link
    const { sheet } = await resend({ ...NOTE, note_number: "CN-17", note_date: "2026-11-20" }, () => typeNumber("CN-17"));
    await within(sheet).findByText(FIRST_SAVE);
    press(sheet, "Save this as a new note");
    await waitFor(async () => expect(await numberBox()).toHaveValue("CN/2026-27/4"));
    fireEvent.click(screen.getByRole("button", { name: "Review & save" }));
    press(await screen.findByRole("dialog", { name: "Review credit note before saving" }), /Confirm & Save/);
    await waitFor(() => expect(server.posts).toHaveLength(3));
    expect(server.posts[1].note_number).toBe("CN-17");
    expect(server.posts[2]).not.toHaveProperty("note_number");
  });

  it("keeps a typed number that wasn't the note's", async () => {
    const { sheet } = await resend({ ...NOTE, note_number: "CN-17" }, () => typeNumber("CN-18"));
    await within(sheet).findByText(FIRST_SAVE);
    press(sheet, "Save this as a new note");
    await waitFor(() => expect(sheetOf()).toBeNull());
    expect(await numberBox()).toHaveValue("CN-18");
    fireEvent.click(screen.getByRole("button", { name: "Review & save" }));
    press(await screen.findByRole("dialog", { name: "Review credit note before saving" }), /Confirm & Save/);
    await waitFor(() => expect(server.posts).toHaveLength(3));
    expect(server.posts[2].note_number).toBe("CN-18");
  });
});
