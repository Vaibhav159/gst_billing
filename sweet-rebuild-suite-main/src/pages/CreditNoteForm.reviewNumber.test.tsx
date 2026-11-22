/**
 * The re-walk's RW-6: the same return typed in two tabs, tab 1 saved CN/2026-27/3, and tab 2's review still said
 * "Credit note · CN/2026-27/3", the number read when its form opened; saved, it was /4. The review now asks the next
 * number again as it opens (and after a refusal it stays open on), and says "the next number" until it comes. A typed
 * number stands.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import CreditNoteForm from "./CreditNoteForm";

type Answer = { data: unknown } | { reject: unknown };
const { server, toast } = vi.hoisted(() => ({
  server: {
    numbers: [] as Array<string | "hang">, asked: 0, posts: [] as Array<Record<string, unknown>>, answers: [] as Answer[],
    release: null as null | ((n: string) => void),
  },
  toast: vi.fn(),
}));

vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => {
      if (url === "invoices/208/") return Promise.resolve({ data: bill });
      if (url === "businesses/1/") return Promise.resolve({ data: { id: 1, name: "KIRAN JEWELLERS", gst_number: "08AAAPK1234L1Z5", state_name: "Rajasthan" } });
      if (url.startsWith("credit-notes/next_number/")) {
        server.asked += 1;
        const next = server.numbers.shift() ?? "CN/2026-27/9";
        if (next === "hang") return new Promise((resolve) => { server.release = (n) => resolve({ data: { next_number: n } }); });
        return Promise.resolve({ data: { next_number: next } });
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
  ],
};

const ON_FILE = "Credit note CN/2026-27/3 of 21-11-2026 already credits these pieces of bill 208. If this is another return of the same pieces, record it anyway.";
const duplicate = {
  reject: { response: { status: 409, data: { error: "duplicate_credit_note", detail: ON_FILE, existing: { id: 3, note_number: "CN/2026-27/3", note_date: "2026-11-21" } } } },
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-21T10:00:00+05:30") });
  Object.assign(server, { numbers: [], asked: 0, posts: [], answers: [], release: null });
  toast.mockClear();
});
afterEach(() => vi.useRealTimers());

const renderForm = () => renderRoutes([{ path: "/billing/invoice/:id/credit-note", element: <CreditNoteForm /> }], ["/billing/invoice/208/credit-note"]);
const numberBox = () => screen.findByRole("textbox", { name: /note no/i });
async function openReview() {
  fireEvent.change(await screen.findByRole("textbox", { name: "Came back, Gold necklace 22K" }), { target: { value: "18.4" } });
  fireEvent.click(screen.getByRole("button", { name: "Review & save" }));
  return screen.findByRole("dialog", { name: "Review credit note before saving" });
}
const header = (review: HTMLElement) => within(review).getByText(/^Credit note · /);

describe("the credit note's review shows the number it will get (RW-6)", () => {
  it("asks the next number again as it opens: another tab took the one read when the form opened", async () => {
    server.numbers = ["CN/2026-27/3", "CN/2026-27/4"];
    renderForm();
    await waitFor(async () => expect(await numberBox()).toHaveValue("CN/2026-27/3"));
    const review = await openReview();
    await waitFor(() => expect(header(review)).toHaveTextContent("Credit note · CN/2026-27/4 · Sona Ornaments · against bill 208"));
    expect(server.asked).toBe(2);
    // The box behind it says so too; nothing typed, so the server numbers it.
    expect(await numberBox()).toHaveValue("CN/2026-27/4");
    fireEvent.click(within(review).getByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(server.posts).toHaveLength(1));
    expect(server.posts[0]).not.toHaveProperty("note_number");
  });

  it("says the next number, not the old one, until the answer comes", async () => {
    server.numbers = ["CN/2026-27/3", "hang"];
    renderForm();
    await waitFor(async () => expect(await numberBox()).toHaveValue("CN/2026-27/3"));
    const review = await openReview();
    expect(header(review)).toHaveTextContent("Credit note · the next number · Sona Ornaments");
    expect(header(review)).not.toHaveTextContent("CN/2026-27/3");
    server.release?.("CN/2026-27/4");
    await waitFor(() => expect(header(review)).toHaveTextContent("Credit note · CN/2026-27/4 ·"));
  });

  it("asks again after a refusal it stays open on: Record it anyway takes the next number then", async () => {
    server.numbers = ["CN/2026-27/3", "CN/2026-27/3", "CN/2026-27/4"];
    server.answers = [duplicate];
    renderForm();
    const review = await openReview();
    await waitFor(() => expect(header(review)).toHaveTextContent("Credit note · CN/2026-27/3 ·"));
    fireEvent.click(within(review).getByRole("button", { name: /Confirm & Save/ }));
    await within(review).findByRole("button", { name: /Record it anyway/ });
    await waitFor(() => expect(header(review)).toHaveTextContent("Credit note · CN/2026-27/4 ·"));
    expect(server.asked).toBe(3);
  });

  // The scoped review's FV-5: after a lost answer the note may be on file under the number asked before; asked again,
  // the review named the next one, /4, and Confirm & Save was answered with /3.
  it("after a lost answer, the review reopened keeps the number asked before: the note may be on file under it", async () => {
    server.numbers = ["CN/2026-27/3", "CN/2026-27/3", "CN/2026-27/4"];
    server.answers = [{ reject: { code: "ECONNABORTED", message: "timeout" } }];
    renderForm();
    let review = await openReview();
    await waitFor(() => expect(header(review)).toHaveTextContent("Credit note · CN/2026-27/3 ·"));
    fireEvent.click(within(review).getByRole("button", { name: /Confirm & Save/ }));
    await within(review).findByText(/may be saved/);
    fireEvent.click(within(review).getAllByRole("button", { name: "Go back" })[0]);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review credit note before saving" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Review & save" }));
    review = await screen.findByRole("dialog", { name: "Review credit note before saving" });
    expect(header(review)).toHaveTextContent("Credit note · CN/2026-27/3 · Sona Ornaments");
    expect(server.asked).toBe(2);
  });

  it("a refusal after a lost answer saved nothing: the review asks the next number again", async () => {
    server.numbers = ["CN/2026-27/3", "CN/2026-27/3", "CN/2026-27/4"];
    server.answers = [{ reject: { code: "ECONNABORTED", message: "timeout" } }, duplicate];
    renderForm();
    const review = await openReview();
    await waitFor(() => expect(header(review)).toHaveTextContent("Credit note · CN/2026-27/3 ·"));
    fireEvent.click(within(review).getByRole("button", { name: /Confirm & Save/ }));
    await within(review).findByText(/may be saved/);
    fireEvent.click(within(review).getByRole("button", { name: /Confirm & Save/ }));
    await within(review).findByRole("button", { name: /Record it anyway/ });
    await waitFor(() => expect(header(review)).toHaveTextContent("Credit note · CN/2026-27/4 ·"));
    expect(server.asked).toBe(3);
  });

  it("a throttle's 429 after a lost answer doesn't tell: reopened, the review still keeps the number asked before", async () => {
    server.numbers = ["CN/2026-27/3", "CN/2026-27/3", "CN/2026-27/4"];
    server.answers = [{ reject: { code: "ECONNABORTED", message: "timeout" } }, { reject: { response: { status: 429, data: { detail: "Too many requests." } } } }];
    renderForm();
    let review = await openReview();
    await waitFor(() => expect(header(review)).toHaveTextContent("Credit note · CN/2026-27/3 ·"));
    fireEvent.click(within(review).getByRole("button", { name: /Confirm & Save/ }));
    await within(review).findByText(/may be saved/);
    fireEvent.click(within(review).getByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(server.posts).toHaveLength(2));
    await waitFor(() => expect(within(review).getByRole("button", { name: /Confirm & Save/ })).toBeEnabled());
    fireEvent.click(within(review).getAllByRole("button", { name: "Go back" })[0]);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review credit note before saving" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Review & save" }));
    review = await screen.findByRole("dialog", { name: "Review credit note before saving" });
    expect(header(review)).toHaveTextContent("Credit note · CN/2026-27/3 · Sona Ornaments");
    expect(server.asked).toBe(2);
  });

  it("the latest ask wins: a date's older answer landing after the review's ask doesn't name another number", async () => {
    server.numbers = ["CN/2026-27/3", "hang", "CN/2026-27/5"];
    const page = renderForm();
    await waitFor(async () => expect(await numberBox()).toHaveValue("CN/2026-27/3"));
    fireEvent.change(page.container.querySelector('input[type="date"]')!, { target: { value: "2026-11-20" } });
    await waitFor(() => expect(server.asked).toBe(2));
    const review = await openReview();
    await waitFor(() => expect(header(review)).toHaveTextContent("Credit note · CN/2026-27/5 ·"));
    server.release?.("CN/2026-27/4");
    await new Promise((r) => setTimeout(r, 20));
    expect(header(review)).toHaveTextContent("Credit note · CN/2026-27/5 ·");
  });

  it("a typed number stands, and isn't asked for", async () => {
    server.numbers = ["CN/2026-27/3", "CN/2026-27/4"];
    renderForm();
    const box = await numberBox();
    await waitFor(() => expect(box).toHaveValue("CN/2026-27/3"));
    fireEvent.change(box, { target: { value: "CN-OLD-17" } });
    const review = await openReview();
    expect(header(review)).toHaveTextContent("Credit note · CN-OLD-17 · Sona Ornaments");
    expect(server.asked).toBe(1);
  });
});
