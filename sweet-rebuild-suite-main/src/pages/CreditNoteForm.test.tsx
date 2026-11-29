/**
 * A credit note against a sale (board 4): the bill's lines, each with what came back (at most what was billed less
 * earlier notes), the money pro rata as the server's line_share, the total to the rupee, the month's return named,
 * and Review & save in the bill form's review look. The server's refusals show as they come.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import CreditNoteForm from "./CreditNoteForm";

const { server, perm, toast } = vi.hoisted(() => ({
  server: {
    bill: null as unknown, earlier: [] as unknown[], gets: [] as string[], posts: [] as Array<[string, unknown]>,
    refuse: null as unknown,
  },
  perm: { canCreate: true },
  toast: vi.fn(),
}));

vi.mock("@/utils/api", () => ({
  default: {
    get: (url: string) => {
      server.gets.push(url);
      if (url === "invoices/208/") return Promise.resolve({ data: server.bill });
      // The firm, in Rajasthan.
      if (url === "businesses/1/") return Promise.resolve({ data: { id: 1, name: "KIRAN JEWELLERS", gst_number: "08AAAPK1234L1Z5", state_name: "Rajasthan" } });
      if (url.startsWith("credit-notes/next_number/")) {
        return Promise.resolve({ data: { next_number: url.includes("date=2027-04-02") ? "CN/2027-28/1" : "CN/2026-27/3" } });
      }
      if (url.startsWith("credit-notes/?")) return Promise.resolve({ data: { count: server.earlier.length, next: null, previous: null, results: server.earlier } });
      return Promise.resolve({ data: {} });
    },
    post: (url: string, body: unknown) => {
      server.posts.push([url, body]);
      return server.refuse ? Promise.reject(server.refuse) : Promise.resolve({ data: { id: 3, note_number: "CN/2026-27/3" } });
    },
  },
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perm }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const bill = (over: Record<string, unknown> = {}) => ({
  id: 208, invoice_number: "208", invoice_date: "2026-11-12", business: 1, customer: 8, customer_name: "Sona Ornaments",
  type_of_invoice: "outward", total_amount: "179879.00", round_off: "-0.200", party_name: "Sona Ornaments",
  party_address: "Manek Chowk, Ahmedabad", party_gstin: "24AACFS5512M1Z8", party_state: "Gujarat", place_of_supply: "24",
  line_items: [
    { id: 501, invoice: 208, product_name: "Gold necklace 22K", hsn_code: "711319", gst_tax_rate: "0.0300", quantity: "18.400",
      rate: "7400.000", amount: "140244.800", cgst: "0.000", sgst: "0.000", igst: "4084.800", unit: "gms" },
    { id: 502, invoice: 208, product_name: "Gold ring 22K", hsn_code: "711319", gst_tax_rate: "0.0300", quantity: "5.200",
      rate: "7400.000", amount: "39634.400", cgst: "0.000", sgst: "0.000", igst: "1154.400", unit: "gms" },
  ],
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-20T10:00:00+05:30") });
  server.bill = bill();
  // An earlier note took 2 g of the ring.
  server.earlier = [{ id: 1, note_number: "CN/2026-27/1", lines: [{ id: 9, source_line_id: 502, quantity: "2.000" }] }];
  server.gets = [];
  server.posts = [];
  server.refuse = null;
  perm.canCreate = true;
});
afterEach(() => vi.useRealTimers());

function renderForm() {
  return renderRoutes([{ path: "/billing/invoice/:id/credit-note", element: <CreditNoteForm /> }], ["/billing/invoice/208/credit-note"]);
}
const row = (name: string) => screen.getByText(name).closest("tr") as HTMLElement;
const backBox = (name: string) => screen.getByRole("textbox", { name: `Came back, ${name}` });
const numberBox = () => screen.getByRole("textbox", { name: /Credit note no\./ });

describe("the credit-note form", () => {
  it("suggests the firm's next number for the note's date, asks again when the date moves, and keeps a typed one", async () => {
    renderForm();
    await waitFor(() => expect(numberBox()).toHaveValue("CN/2026-27/3"));
    expect(server.gets).toContain("credit-notes/next_number/?business_id=1&date=2026-11-20");
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2027-04-02" } });
    await waitFor(() => expect(numberBox()).toHaveValue("CN/2027-28/1"));
    fireEvent.change(numberBox(), { target: { value: "CN-77" } });
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-11-21" } });
    await new Promise((r) => setTimeout(r, 30));
    expect(numberBox()).toHaveValue("CN-77");
    expect(numberBox()).toHaveAttribute("maxLength", "16");
  });

  it("shows the party and the reason, fixed, and today's date", async () => {
    renderForm();
    expect(await screen.findByText("Sona Ornaments · 24AACFS5512M1Z8")).toBeInTheDocument();
    expect(screen.getByText("Goods returned")).toBeInTheDocument();
    expect(screen.getByLabelText("Date")).toHaveValue("2026-11-20");
  });

  it("lists the bill's lines with what was billed and earlier notes, nothing back to start", async () => {
    renderForm();
    await screen.findByText("Gold necklace 22K");
    expect(row("Gold necklace 22K")).toHaveTextContent("18.400 gms");
    expect(row("Gold ring 22K")).toHaveTextContent("5.200 gms2.000 on earlier notes");
    expect(backBox("Gold necklace 22K")).toHaveValue("0");
    expect(screen.getByRole("button", { name: "Review & save" })).toBeDisabled();
  });

  it("credits all of a line as stored and the note to the rupee", async () => {
    renderForm();
    fireEvent.change(await screen.findByRole("textbox", { name: "Came back, Gold necklace 22K" }), { target: { value: "18.400" } });
    expect(row("Gold necklace 22K")).toHaveTextContent("₹1,36,160.00₹4,084.80₹1,40,244.80");
    const credit = screen.getByText("Credit").closest(".elevated-card") as HTMLElement;
    expect(credit).toHaveTextContent("Taxable value₹1,36,160.00");
    expect(credit).toHaveTextContent("IGST₹4,084.80");
    expect(credit).toHaveTextContent("Round off+₹0.20");
    expect(credit).toHaveTextContent("Credited₹1,40,245.00");
  });

  it("credits part of a line pro rata, and no more than is left after earlier notes", async () => {
    renderForm();
    fireEvent.change(await screen.findByRole("textbox", { name: "Came back, Gold ring 22K" }), { target: { value: "1" } });
    expect(row("Gold ring 22K")).toHaveTextContent("₹7,400.00₹222.00₹7,622.00");
    fireEvent.change(backBox("Gold ring 22K"), { target: { value: "3.3" } });
    expect(within(row("Gold ring 22K")).getByRole("alert")).toHaveTextContent("At most 3.200 gms can come back.");
    expect(screen.getByRole("button", { name: "Review & save" })).toBeDisabled();
  });

  it("names the return: GSTR-1 for the note's month, CDNR for a registered buyer", async () => {
    renderForm();
    fireEvent.change(await screen.findByRole("textbox", { name: "Came back, Gold necklace 22K" }), { target: { value: "18.4" } });
    expect(screen.getByText("In the returns").parentElement).toHaveTextContent(
      "GSTR-1 for November 2026, as a credit note to a registered buyer (CDNR). November's output tax goes down by ₹4,084.80");
  });

  // R1-F16, R1-F18: the table is the bill's (note_table), and a registered buyer's note waits on their acceptance.
  it("says a registered buyer must accept a CDNR note on the portal", async () => {
    renderForm();
    await screen.findByText("Gold necklace 22K");
    expect(screen.getByText("In the returns").parentElement).toHaveTextContent(
      "Credit Notes sheet. The buyer must accept this note on the GST portal (IMS), or the tax comes back.");
  });

  it("names B2CS for a walk-in at the counter, with no word of IMS", async () => {
    server.bill = bill({ party_gstin: "", party_state: "Rajasthan", place_of_supply: "08", total_amount: "5000.00" });
    renderForm();
    await screen.findByText("Gold necklace 22K");
    const text = screen.getByText("In the returns").parentElement;
    await waitFor(() => expect(text).toHaveTextContent("GSTR-1 for November 2026, against the sales to unregistered buyers (B2CS)."));
    expect(text).not.toHaveTextContent("IMS");
  });

  it("names CDNUR for a note against a B2CL bill: an unregistered buyer in another State, over ₹1 lakh", async () => {
    server.bill = bill({ party_gstin: "" });
    renderForm();
    await screen.findByText("Gold necklace 22K");
    await waitFor(() => expect(screen.getByText("In the returns").parentElement).toHaveTextContent(
      "GSTR-1 for November 2026, as a credit note to an unregistered buyer, against a B2CL bill (CDNUR)."));
    expect(screen.getByText("In the returns").parentElement).not.toHaveTextContent("IMS");
  });

  it("names B2CS for an unregistered buyer in another State at ₹1 lakh or less", async () => {
    server.bill = bill({ party_gstin: "", total_amount: "100000.00" });
    renderForm();
    await screen.findByText("Gold necklace 22K");
    await waitFor(() => expect(screen.getByText("In the returns").parentElement).toHaveTextContent("(B2CS)."));
  });

  it("reviews, then saves the lines that came back and opens the note", async () => {
    const { router } = renderForm();
    fireEvent.change(await screen.findByRole("textbox", { name: "Came back, Gold necklace 22K" }), { target: { value: "18.4" } });
    fireEvent.click(screen.getByRole("button", { name: "Review & save" }));
    const review = await screen.findByRole("dialog", { name: "Review credit note before saving" });
    expect(review).toHaveTextContent("18.400 gms back × ₹7,400.00 = ₹1,36,160.00");
    expect(review).toHaveTextContent("Credited₹1,40,245.00");
    expect(server.posts).toEqual([]);
    fireEvent.click(within(review).getByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/credit-note/3"));
    // The number wasn't typed: the server gives the next. The key is this opening's (W-3).
    expect(server.posts).toEqual([["credit-notes/", {
      invoice: 208, note_date: "2026-11-20", lines: [{ source_line_id: 501, quantity: "18.400" }], intent_key: expect.stringMatching(/^[A-Za-z0-9-]{8,64}$/),
    }]]);
  });

  it("sends a typed number", async () => {
    renderForm();
    fireEvent.change(await screen.findByRole("textbox", { name: "Came back, Gold necklace 22K" }), { target: { value: "1" } });
    fireEvent.change(numberBox(), { target: { value: "CN-77" } });
    fireEvent.click(screen.getByRole("button", { name: "Review & save" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(server.posts).toHaveLength(1));
    expect(server.posts[0][1]).toEqual(expect.objectContaining({ note_number: "CN-77" }));
  });

  it("shows the server's refusal as it comes, and stays", async () => {
    server.refuse = { response: { status: 400, data: { detail: "GST on a sale of 12 Nov 2026 can't be reduced after 30 Nov 2027 (CGST Act s.34(2))." } } };
    const { router } = renderForm();
    fireEvent.change(await screen.findByRole("textbox", { name: "Came back, Gold necklace 22K" }), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Review & save" }));
    const review = await screen.findByRole("dialog");
    fireEvent.click(within(review).getByRole("button", { name: /Confirm & Save/ }));
    expect(await within(review).findByRole("alert")).toHaveTextContent("GST on a sale of 12 Nov 2026 can't be reduced after 30 Nov 2027 (CGST Act s.34(2)).");
    expect(router.state.location.pathname).toBe("/billing/invoice/208/credit-note");
  });

  it("is made against a sale only", async () => {
    server.bill = bill({ type_of_invoice: "inward" });
    renderForm();
    expect(await screen.findByText("A credit note is made against a sale")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review & save" })).toBeNull();
  });

  // R2-F10: a year typo filed the note in a month to come.
  it("can't be dated after today (IST)", async () => {
    renderForm();
    fireEvent.change(await screen.findByRole("textbox", { name: "Came back, Gold necklace 22K" }), { target: { value: "1" } });
    expect(screen.getByLabelText("Date")).toHaveAttribute("max", "2026-11-20");
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-11-21" } });
    expect(screen.getByText("A credit note can't be dated after today.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review & save" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-11-20" } });
    expect(screen.getByRole("button", { name: "Review & save" })).toBeEnabled();
  });

  // R2-F15: typed weights were lost on any navigation, and refusals read "lines: …".
  it("asks before leaving with weights typed, and not after the note is saved", async () => {
    const { router } = renderForm();
    fireEvent.change(await screen.findByRole("textbox", { name: "Came back, Gold necklace 22K" }), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("link", { name: "Cancel" }));
    const ask = await screen.findByRole("dialog", { name: "Unsaved changes" });
    fireEvent.click(within(ask).getByRole("button", { name: /Stay/ }));
    expect(router.state.location.pathname).toBe("/billing/invoice/208/credit-note");
    fireEvent.click(screen.getByRole("button", { name: "Review & save" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/credit-note/3"));
    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).toBeNull();
  });

  it("leaves at once with nothing typed", async () => {
    const { router } = renderForm();
    fireEvent.click(await screen.findByRole("link", { name: "Cancel" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/invoice/208"));
  });

  it("shows a refusal of a field in the server's words, without the field's name", async () => {
    server.refuse = { response: { status: 400, data: { lines: [{ quantity: ["Only 3.200 gms of Gold ring 22K is left to come back."] }] } } };
    renderForm();
    fireEvent.change(await screen.findByRole("textbox", { name: "Came back, Gold ring 22K" }), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Review & save" }));
    const review = await screen.findByRole("dialog");
    fireEvent.click(within(review).getByRole("button", { name: /Confirm & Save/ }));
    expect(await within(review).findByRole("alert")).toHaveTextContent(/^Only 3.200 gms of Gold ring 22K is left to come back\.$/);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: "Only 3.200 gms of Gold ring 22K is left to come back." }));
  });

  // R2-F17: at 1280 the piece's HSN, rate and GST wrapped over three lines beside the weight box.
  it("gives the piece column room for its line of HSN, rate and GST", async () => {
    renderForm();
    await screen.findByText("Gold necklace 22K");
    expect(screen.getByRole("columnheader", { name: "Piece on the bill" })).toHaveClass("min-w-[16rem]");
    for (const meta of screen.getAllByText(/HSN 711319 · ₹7,400.00 \/ gms · 3%/)) expect(meta).toHaveClass("whitespace-nowrap");
  });
});
