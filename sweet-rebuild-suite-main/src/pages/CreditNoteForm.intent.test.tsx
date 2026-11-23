/**
 * W-3 (the breaker walkthrough): a credit note was made twice, after a lost answer and from two tabs. Each opening of
 * the form sends one key with every save of its note (notes/pr2/walk-fixes/CONTRACT.md §4): a second send is answered
 * with the note on file (`already_booked`). The same pieces credited from another tab are a 409 naming the note on
 * file, recorded again only by the person's press.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import CreditNoteForm from "./CreditNoteForm";

type Answer = { data: unknown } | { reject: unknown } | "hang";
const { server, toast } = vi.hoisted(() => ({
  server: { posts: [] as Array<{ url: string; body: Record<string, unknown>; config?: Record<string, unknown> }>, answers: [] as Answer[] },
  toast: vi.fn(),
}));

vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => {
      if (url === "invoices/208/") return Promise.resolve({ data: bill });
      if (url === "businesses/1/") return Promise.resolve({ data: { id: 1, name: "KIRAN JEWELLERS", gst_number: "08AAAPK1234L1Z5", state_name: "Rajasthan" } });
      if (url.startsWith("credit-notes/next_number/")) return Promise.resolve({ data: { next_number: "CN/2026-27/3" } });
      if (url.startsWith("credit-notes/?")) return Promise.resolve({ data: { count: 0, next: null, previous: null, results: [] } });
      return Promise.resolve({ data: {} });
    },
    post: (url: string, body: Record<string, unknown>, config?: Record<string, unknown>) => {
      server.posts.push({ url, body, config });
      const answer = server.answers.shift() ?? { data: { id: 3, note_number: "CN/2026-27/3" } };
      if (answer === "hang") return new Promise(() => {});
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
  ],
};

const LOST = "The answer didn't come back, so the note may be saved. Confirm & Save again: it won't be saved twice.";
const ON_FILE = "Credit note CN/2026-27/3 of 21-11-2026 already credits these pieces of bill 208. If this is another return of the same pieces, record it anyway.";
const duplicate = {
  reject: { response: { status: 409, data: { error: "duplicate_credit_note", detail: ON_FILE, existing: { id: 3, note_number: "CN/2026-27/3", note_date: "2026-11-21" } } } },
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-21T10:00:00+05:30") });
  server.posts = [];
  server.answers = [];
  toast.mockClear();
});
afterEach(() => vi.useRealTimers());

const renderForm = () => renderRoutes([{ path: "/billing/invoice/:id/credit-note", element: <CreditNoteForm /> }], ["/billing/invoice/208/credit-note"]);
/** The necklace came back whole, and the review is open. */
async function review() {
  fireEvent.change(await screen.findByRole("textbox", { name: "Came back, Gold necklace 22K" }), { target: { value: "18.4" } });
  fireEvent.click(screen.getByRole("button", { name: "Review & save" }));
  return screen.findByRole("dialog", { name: "Review credit note before saving" });
}
const press = (review: HTMLElement, name: string | RegExp) => fireEvent.click(within(review).getByRole("button", { name }));
const keys = () => server.posts.map((p) => p.body.intent_key);
const KEY = /^[A-Za-z0-9-]{8,64}$/;

describe("the credit-note form, one note per intent (W-3)", () => {
  it("sends one key with the note, the same on Confirm & Save again after a 502 and after a dropped answer", async () => {
    server.answers = [
      { reject: { response: { status: 502, data: "<html><title>502 Bad Gateway</title></html>" } } },
      { reject: { message: "Network Error" } },
    ];
    const { router } = renderForm();
    const sheet = await review();
    press(sheet, /Confirm & Save/);
    expect(await within(sheet).findByRole("alert")).toHaveTextContent(LOST);
    press(sheet, /Confirm & Save/);
    await waitFor(() => expect(server.posts).toHaveLength(2));
    expect(await within(sheet).findByRole("alert")).toHaveTextContent(LOST);
    press(sheet, /Confirm & Save/);
    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/credit-note/3"));
    expect(keys()).toHaveLength(3);
    expect(keys()[0]).toMatch(KEY);
    expect(new Set(keys()).size).toBe(1);
    expect(server.posts.every((p) => !("override_warnings" in p.body))).toBe(true);
    // No answer at all ends too, in the same words: the save has a time limit (W-7).
    expect(server.posts[0].config).toEqual(expect.objectContaining({ timeout: 45_000 }));
  });

  it("says a lost answer may have saved the note, not that it failed", async () => {
    server.answers = [{ reject: { response: { status: 504, data: "" } } }];
    renderForm();
    const sheet = await review();
    press(sheet, /Confirm & Save/);
    expect(await within(sheet).findByRole("alert")).toHaveTextContent(new RegExp(`^${LOST.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
    expect(toast).toHaveBeenCalledWith({ title: "Credit note may be saved", description: LOST });
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Credit note not saved" }));
    expect(within(sheet).getByRole("button", { name: /Confirm & Save/ })).toBeEnabled();
  });

  it("keeps the key, and today's words, after a refusal", async () => {
    server.answers = [{ reject: { response: { status: 400, data: { detail: "GST on a sale of 12 Nov 2026 can't be reduced after 30 Nov 2027 (CGST Act s.34(2))." } } } }];
    renderForm();
    const sheet = await review();
    press(sheet, /Confirm & Save/);
    expect(await within(sheet).findByRole("alert")).toHaveTextContent("GST on a sale of 12 Nov 2026 can't be reduced after 30 Nov 2027 (CGST Act s.34(2)).");
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Credit note not saved", variant: "destructive" }));
    press(sheet, /Confirm & Save/);
    await waitFor(() => expect(server.posts).toHaveLength(2));
    expect(keys()[0]).toMatch(KEY);
    expect(keys()[1]).toBe(keys()[0]);
  });

  it("opens the note on file, in the server's words, when the key was booked already", async () => {
    const words = "Already saved: this is credit note CN/2026-27/5 of 21-11-2026 on bill 208 for Sona Ornaments. Nothing was saved twice.";
    // The note as the server answers it, holding what the form sent (CHECK-2's 10.4).
    server.answers = [{ data: { id: 5, invoice: 208, invoice_number: "208", note_number: "CN/2026-27/5", note_date: "2026-11-21", total_amount: "140245.00",
      lines: [{ id: 51, source_line_id: 501, quantity: "18.400" }], already_booked: true, detail: words } }];
    const { router } = renderForm();
    press(await review(), /Confirm & Save/);
    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/credit-note/5"));
    // It holds what the form sent (CHECK-2's 10.4): every field the form holds is compared, so no "isn't on it".
    expect(toast).toHaveBeenCalledWith({ title: "Credit note already saved", description: words, duration: 12000 });
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Credit note saved" }));
  });

  // The scoped review's RW-4, then CHECK-2's 10.4: a quantity changed after a lost answer, then Confirm & Save again,
  // opened the note as first sent and dropped the change ("If you changed anything since, it isn't on it"). The note on
  // file is this form's own first save: it is named beside what the form holds, the form stays as typed, and Confirm &
  // Save is off for this key. The fields one by one, and the way to a new note: CreditNoteForm.onFile.test.tsx.
  it("keeps a change made after a lost answer: the note on file is named, the form stays as typed, and Save is off", async () => {
    const words = "Already saved: this is credit note CN/2026-27/3 of 21-11-2026 on bill 208 for Sona Ornaments. Nothing was saved twice.";
    server.answers = [
      { reject: { response: { status: 502, data: "<html><title>502 Bad Gateway</title></html>" } } },
      { data: { id: 3, invoice: 208, invoice_number: "208", note_number: "CN/2026-27/3", note_date: "2026-11-21", total_amount: "140245.00",
        lines: [{ id: 31, source_line_id: 501, quantity: "18.400" }], already_booked: true, detail: words } },
    ];
    const { router } = renderForm();
    const sheet = await review();
    press(sheet, /Confirm & Save/);
    expect(await within(sheet).findByRole("alert")).toHaveTextContent(LOST);
    // Half the necklace came back, not all of it: weighed again before Confirm & Save again.
    fireEvent.click(within(sheet).getAllByRole("button", { name: "Go back" }).at(-1)!);
    fireEvent.change(screen.getByRole("textbox", { name: "Came back, Gold necklace 22K" }), { target: { value: "9.2" } });
    fireEvent.click(screen.getByRole("button", { name: "Review & save" }));
    const again = await screen.findByRole("dialog", { name: "Review credit note before saving" });
    press(again, /Confirm & Save/);
    // ₹B is the form's total as the review shows it: 9.2 g of the necklace, ₹70,122.40, to the rupee. What differs is
    // named after the first sentence, with both sides (CHECK-3's C3-1).
    const onFile = "Credit note CN/2026-27/3 of 21-11-2026, ₹1,40,245.00, is on file from this form's first save. What differs: the line's quantity (18.400 on file, 9.200 here). This form holds 21-11-2026, ₹70,122.00, which isn't on it. A note isn't edited: to correct it, delete CN/2026-27/3 on its page, then save this as a new note.";
    const alert = await within(again).findByText(/from this form's first save/);
    expect(alert).toHaveTextContent(onFile);
    expect(within(again).getByText("Credited").nextSibling).toHaveTextContent("₹70,122.00");
    expect(server.posts.map((p) => p.body.lines)).toEqual([[{ source_line_id: 501, quantity: "18.400" }], [{ source_line_id: 501, quantity: "9.200" }]]);
    expect(keys()[1]).toBe(keys()[0]);
    expect(toast).toHaveBeenLastCalledWith({ title: "Credit note not saved: CN/2026-27/3 is on file", description: onFile, variant: "destructive" });
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Credit note already saved" }));
    // Nothing dropped: the page stays, with the weights as typed, and Confirm & Save is off.
    await new Promise((r) => setTimeout(r, 30));
    expect(router.state.location.pathname).toBe("/billing/invoice/208/credit-note");
    expect(within(again).getByRole("button", { name: /Confirm & Save/ })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Came back, Gold necklace 22K" })).toHaveValue("9.2");
  });

  it("names a note on file for these pieces, and records it again only on Record it anyway, with the same key", async () => {
    server.answers = [duplicate];
    const { router } = renderForm();
    const sheet = await review();
    press(sheet, /Confirm & Save/);
    const alert = await within(sheet).findByRole("alert");
    expect(alert).toHaveTextContent(ON_FILE);
    const open = within(alert).getByRole("link", { name: "Open CN/2026-27/3" });
    expect(open).toHaveAttribute("href", "/billing/credit-note/3");
    expect(open).toHaveAttribute("target", "_blank");
    expect(within(sheet).queryByRole("button", { name: /Confirm & Save/ })).toBeNull();
    // Nothing goes again by itself.
    await new Promise((r) => setTimeout(r, 30));
    expect(server.posts).toHaveLength(1);
    expect(server.posts[0].body).not.toHaveProperty("override_warnings");
    press(sheet, /Record it anyway/);
    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/credit-note/3"));
    expect(server.posts).toHaveLength(2);
    expect(server.posts[1].body).toEqual({ ...server.posts[0].body, override_warnings: true });
    expect(keys()[1]).toMatch(KEY);
  });

  it("holds Record it anyway while it saves", async () => {
    server.answers = [duplicate, "hang"];
    renderForm();
    const sheet = await review();
    press(sheet, /Confirm & Save/);
    const again = await within(sheet).findByRole("button", { name: /Record it anyway/ });
    fireEvent.click(again);
    fireEvent.click(again);
    expect(again).toBeDisabled();
    expect(again).toHaveTextContent("Saving…");
    await new Promise((r) => setTimeout(r, 30));
    expect(server.posts).toHaveLength(2);
  });

  it("asks again with Confirm & Save once the person goes back from a note on file", async () => {
    server.answers = [duplicate];
    renderForm();
    const sheet = await review();
    press(sheet, /Confirm & Save/);
    await within(sheet).findByRole("button", { name: /Record it anyway/ });
    // The sheet's own Go back (its X has the same name).
    fireEvent.click(within(sheet).getAllByRole("button", { name: "Go back" }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review credit note before saving" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Review & save" }));
    const next = await screen.findByRole("dialog", { name: "Review credit note before saving" });
    expect(within(next).queryByRole("alert")).toBeNull();
    press(next, /Confirm & Save/);
    await waitFor(() => expect(server.posts).toHaveLength(2));
    expect(server.posts[1].body).not.toHaveProperty("override_warnings");
  });

  it("makes a new key for a new opening of the form", async () => {
    server.answers = [{ reject: { response: { status: 400, data: { detail: "Refused." } } } }];
    const first = renderForm();
    press(await review(), /Confirm & Save/);
    await waitFor(() => expect(server.posts).toHaveLength(1));
    first.unmount();
    renderForm();
    press(await review(), /Confirm & Save/);
    await waitFor(() => expect(server.posts).toHaveLength(2));
    expect(keys()[0]).toMatch(KEY);
    expect(keys()[1]).toMatch(KEY);
    expect(keys()[1]).not.toBe(keys()[0]);
  });
});
