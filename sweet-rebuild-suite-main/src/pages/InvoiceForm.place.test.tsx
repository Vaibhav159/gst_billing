/**
 * Where a sale is supplied decides its tax (B-05, C-11). Goods handed over at the counter are supplied in the shop's
 * State (IGST Act s.10(1)), so a walk-in from Kerala pays CGST + SGST; IGST is for goods sent to another State. The
 * form took the buyer's home State for the place of supply: a counter sale to a walk-in from Kerala was billed IGST,
 * and "Adjust" changed the review but not what the server saved.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";
import api from "@/utils/api";

const { create, update, stored, data, legacy } = vi.hoisted(() => {
  const firms = [
    { id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" },
    { id: "2", name: "NO STATE FIRM", gst_number: "", state_name: "" },
  ];
  const local = { id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" };
  const walkIn = { id: "6", name: "KERALA WALK-IN", gst_number: "", state_name: "KERALA" };
  const dealer = { id: "7", name: "GUJARAT DEALER", gst_number: "24AAACG1234A1Z5", state_name: "GUJARAT" };
  const homeDealer = { id: "8", name: "UDAIPUR DEALER", gst_number: "08AABCS1429B1Z5", state_name: "RAJASTHAN" };
  // 10 g at Rs 7,500 and 3%, to the Kerala walk-in, saved as IGST before the place was recorded.
  const legacy = {
    id: 9, business: 1, customer: 6, invoice_number: "P-1", invoice_date: "2026-09-14", type_of_invoice: "outward",
    payment_mode: "", place_of_supply: "", is_igst_applicable: true, financial_year: "2026-27",
    customer_name: "KERALA WALK-IN", business_name: "KIRAN GOLD HOUSE",
    line_items: [{
      id: 3, product_name: "Gold Ornaments 22K", hsn_code: "711319", gst_tax_rate: "0.03", quantity: "10.000",
      rate: "7500.000", amount: "77250.000", cgst: "0.000", sgst: "0.000", igst: "2250.000", unit: "gms",
    }],
  };
  return {
    create: vi.fn().mockResolvedValue({ id: 50 }),
    update: vi.fn().mockResolvedValue({}),
    legacy,
    stored: { ...legacy } as Record<string, unknown>,
    data: {
      firms, customers: [local, walkIn, dealer, homeDealer], local, walkIn, dealer, homeDealer,
      // The customer as the server has them now, read again when the person comes back to the tab (NEW 10).
      fresh: null as Record<string, unknown> | null,
    },
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update }),
  useBusinesses: () => ({ items: data.firms }),
  useCustomers: () => ({ items: data.customers, create: vi.fn() }),
  useProducts: () => ({ items: [] }),
  generateId: (prefix: string) => `${prefix}1`,
}));

vi.mock("@/utils/api", () => ({
  default: {
    get: vi.fn((url: string) => Promise.resolve({
      data: url.startsWith("invoices/next_invoice_number") ? { next_invoice_number: "21" }
        : url.startsWith("invoices/check_duplicate") ? { exists: false }
        : url.startsWith("invoices/9/") ? stored
        : url.startsWith("customers/") && data.fresh ? data.fresh : [],
    })),
    post: vi.fn(),
  },
}));

afterEach(() => {
  create.mockClear();
  update.mockClear();
  data.customers = [data.local, data.walkIn, data.dealer, data.homeDealer];
  data.fresh = null;
  for (const key of Object.keys(stored)) delete stored[key];
  Object.assign(stored, legacy);
  localStorage.clear();
});

// The same 10 g of gold, copied from an earlier bill.
const sale = (customerId: string, extra: Record<string, unknown> = {}) => ({
  businessId: "1", customerId, type: "OUTWARD", paymentMode: "",
  items: [{ productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: 10, rate: 7500, amount: 77250, cgst: 1125, sgst: 1125, unit: "gms" }],
  ...extra,
});

async function renderNew(duplicateFrom: Record<string, unknown>) {
  renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, { pathname: "/billing/invoice/add", state: { duplicateFrom } });
  await waitFor(() => expect(screen.getByDisplayValue("21")).toBeInTheDocument());
}

async function renderEdit() {
  renderAt("/billing/invoice/edit/:id", <InvoiceForm mode="edit" />, "/billing/invoice/edit/9");
  await waitFor(() => expect(screen.getByDisplayValue("P-1")).toBeInTheDocument());
}

const counter = () => screen.getByRole("radio", { name: "At the counter · Rajasthan (08)" });
const sent = (place: string) => screen.getByRole("radio", { name: `Sent to the buyer · ${place}` });
const HINT = "Goods handed over here are taxed in the shop's State.";
const DEALER_HINT = "A registered buyer from another State can't claim CGST + SGST charged here.";
// The firm and buyer pickers show the one picked; another is picked from the list that opens.
const picker = (field: string) => (from: string, to: string) => {
  fireEvent.click(screen.getByRole("button", { name: `${field}: ${from}` }));
  fireEvent.click(screen.getByText(to));
};
const pickFirm = picker("Business");
const pickBuyer = picker("Customer");

async function openReview(button: RegExp) {
  fireEvent.click(screen.getAllByRole("button", { name: button })[0]);
  return screen.findByRole("dialog", { name: "Review invoice before saving" });
}
const heads = (sheet: HTMLElement) => ["IGST", "CGST", "SGST"].filter((h) => within(sheet).queryByText(h) !== null);
const reviewed = (sheet: HTMLElement, label: string) => within(sheet).getByText(label).nextSibling;

async function confirm(sheet: HTMLElement, saved: typeof create) {
  fireEvent.click(within(sheet).getByRole("button", { name: /Confirm & Save/ }));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  return saved === create ? create.mock.calls[0][0] : update.mock.calls[0][1];
}

describe("a new sale's place of supply", () => {
  it("starts a walk-in from another State at the counter, with CGST + SGST in the shop's State", async () => {
    await renderNew(sale("6"));
    expect(counter()).toBeChecked();
    expect(sent("Kerala (32)")).not.toBeChecked();
    expect(screen.getByText("Local · CGST + SGST")).toBeInTheDocument();
    expect(screen.getByText(HINT)).toBeInTheDocument();
    const sheet = await openReview(/Create Invoice/);
    expect(reviewed(sheet, "Place of supply")).toHaveTextContent("Rajasthan (08) · at the counter");
    expect(heads(sheet)).toEqual(["CGST", "SGST"]);
    expect(await confirm(sheet, create)).toEqual(expect.objectContaining({
      placeOfSupply: "08", isIGST: false, items: [expect.objectContaining({ cgst: 1125, sgst: 1125, igst: 0 })],
    }));
  });

  it("taxes goods sent to the walk-in's own State as IGST", async () => {
    await renderNew(sale("6"));
    fireEvent.click(sent("Kerala (32)"));
    expect(screen.getByText("Inter-state · IGST")).toBeInTheDocument();
    expect(screen.queryByText(HINT)).toBeNull();
    const sheet = await openReview(/Create Invoice/);
    expect(reviewed(sheet, "Place of supply")).toHaveTextContent("Kerala (32) · sent to the buyer");
    expect(heads(sheet)).toEqual(["IGST"]);
    expect(await confirm(sheet, create)).toEqual(expect.objectContaining({
      placeOfSupply: "32", isIGST: true, items: [expect.objectContaining({ cgst: 0, sgst: 0, igst: 2250 })],
    }));
  });

  it("starts a registered dealer from another State on sent to the buyer, and can serve them at the counter", async () => {
    await renderNew(sale("7"));
    expect(sent("Gujarat (24)")).toBeChecked();
    expect(screen.getByText("Inter-state · IGST")).toBeInTheDocument();
    fireEvent.click(counter());
    // Their credit would be refused: the place isn't their State.
    expect(screen.getByText(DEALER_HINT)).toBeInTheDocument();
    expect(screen.queryByText(HINT)).toBeNull();
    const sheet = await openReview(/Create Invoice/);
    expect(heads(sheet)).toEqual(["CGST", "SGST"]);
    expect(await confirm(sheet, create)).toEqual(expect.objectContaining({ placeOfSupply: "08", isIGST: false }));
  });

  it("gives a buyer in the shop's State its one place, with nothing to choose", async () => {
    await renderNew(sale("5"));
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByText("Place of supply")).toBeInTheDocument();
    expect(screen.getByText("Rajasthan (08)")).toBeInTheDocument();
    const sheet = await openReview(/Create Invoice/);
    expect(reviewed(sheet, "Place of supply")).toHaveTextContent(/^Rajasthan \(08\)$/);
    expect(await confirm(sheet, create)).toEqual(expect.objectContaining({ placeOfSupply: "08" }));
  });

  it("has no Adjust: the place of supply is the one choice", async () => {
    await renderNew(sale("6"));
    expect(screen.queryByRole("button", { name: "Adjust" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "IGST" })).toBeNull();
  });

  it("announces the tax a choice gives", async () => {
    await renderNew(sale("6"));
    expect(screen.getByText("Local · CGST + SGST").closest("[aria-live]")).not.toBeNull();
  });

  it("records no place once a firm of no known State is picked", async () => {
    await renderNew(sale("6"));
    expect(counter()).toBeChecked();
    pickFirm("KIRAN GOLD HOUSE", "NO STATE FIRM");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByText("GST Type")).toBeInTheDocument();
    const sheet = await openReview(/Create Invoice/);
    expect(await confirm(sheet, create)).toEqual(expect.objectContaining({ businessId: "2", placeOfSupply: "" }));
  });

  it("starts another buyer on its own place", async () => {
    await renderNew(sale("7"));
    fireEvent.click(screen.getByRole("button", { name: "Customer: GUJARAT DEALER" }));
    fireEvent.click(screen.getByText("KERALA WALK-IN"));
    expect(counter()).toBeChecked();
    fireEvent.click(sent("Kerala (32)"));
    fireEvent.click(screen.getByRole("button", { name: "Customer: KERALA WALK-IN" }));
    fireEvent.click(screen.getByText("GUJARAT DEALER"));
    expect(sent("Gujarat (24)")).toBeChecked();
  });

  it("copies the place of the bill it duplicates, and brings it back when its buyer is picked again", async () => {
    await renderNew(sale("6", { placeOfSupply: "32" }));
    expect(sent("Kerala (32)")).toBeChecked();
    pickBuyer("KERALA WALK-IN", "LOCAL BUYER");
    pickBuyer("LOCAL BUYER", "KERALA WALK-IN");
    expect(sent("Kerala (32)")).toBeChecked();
  });

  it("starts a copy of a counter sale saved as IGST before the place was recorded at the counter", async () => {
    const igst = [{ productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: 10, rate: 7500, amount: 77250, igst: 2250, unit: "gms" }];
    await renderNew(sale("6", { items: igst }));
    expect(counter()).toBeChecked();
  });

  it("keeps a restored draft's place", async () => {
    localStorage.setItem("gst_invoice_draft", JSON.stringify({
      form: {
        businessId: "1", customerId: "6", invoiceNumber: "P-45", date: "2026-09-14", type: "OUTWARD", paymentMode: "",
        isIGST: true, financialYear: "", placeOfSupply: "32",
      },
      items: [{ productId: "line:1", productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: "10", rate: "7500", unit: "gms" }],
      numberTyped: true,
    }));
    renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, "/billing/invoice/add");
    fireEvent.click(await screen.findByRole("button", { name: /Restore/ }));
    await waitFor(() => expect(sent("Kerala (32)")).toBeChecked());
    pickBuyer("KERALA WALK-IN", "LOCAL BUYER");
    pickBuyer("LOCAL BUYER", "KERALA WALK-IN");
    expect(sent("Kerala (32)")).toBeChecked();
  });

  it("gives a purchase none: the supplier's State decides, as before", async () => {
    await renderNew(sale("6"));
    fireEvent.change(screen.getByDisplayValue("Outward (Sales)"), { target: { value: "INWARD" } });
    // A purchase gets no suggested number: the supplier's is typed (NEW 11 of the audit rerun).
    fireEvent.change(screen.getByLabelText("Invoice Number"), { target: { value: "DSM/0418" } });
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByText("GST Type")).toBeInTheDocument();
    expect(screen.queryByText("Place of supply")).toBeNull();
    expect(screen.getByText("Inter-state · IGST")).toBeInTheDocument();
    const sheet = await openReview(/Create Invoice/);
    expect(within(sheet).queryByText("Place of supply")).toBeNull();
    expect(await confirm(sheet, create)).toEqual(expect.objectContaining({ placeOfSupply: "" }));
  });
});

describe("a firm of no known State", () => {
  it("records no place: the server goes by the buyer's State, as before", async () => {
    await renderNew(sale("7", { businessId: "2" }));
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByText("GST Type")).toBeInTheDocument();
    const sheet = await openReview(/Create Invoice/);
    expect(within(sheet).queryByText("Place of supply")).toBeNull();
    expect(await confirm(sheet, create)).toEqual(expect.objectContaining({ placeOfSupply: "" }));
  });
});

describe("a saved sale's place of supply", () => {
  it("opens a bill on the place it records", async () => {
    Object.assign(stored, {
      place_of_supply: "08", is_igst_applicable: false,
      line_items: [{ ...legacy.line_items[0], cgst: "1125.000", sgst: "1125.000", igst: "0.000" }],
    });
    await renderEdit();
    await waitFor(() => expect(counter()).toBeChecked());
    const sheet = await openReview(/Update Invoice/);
    expect(heads(sheet)).toEqual(["CGST", "SGST"]);
    expect(await confirm(sheet, update)).toEqual(expect.objectContaining({ placeOfSupply: "08", isIGST: false }));
  });

  it("opens a bill saved before the place was recorded on the State its tax was worked out for", async () => {
    await renderEdit();
    await waitFor(() => expect(sent("Kerala (32)")).toBeChecked());
    // Worked out on opening the bill: no change of the user's.
    fireEvent.click(screen.getAllByRole("button", { name: /^Cancel$/ })[0]);
    expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).toBeNull();
  });

  it("saves that bill's place with its tax as it was", async () => {
    await renderEdit();
    await waitFor(() => expect(sent("Kerala (32)")).toBeChecked());
    const sheet = await openReview(/Update Invoice/);
    expect(heads(sheet)).toEqual(["IGST"]);
    expect(await confirm(sheet, update)).toEqual(expect.objectContaining({
      placeOfSupply: "32", isIGST: true, items: [expect.objectContaining({ igst: 2250 })],
    }));
  });

  it("opens a bill saved before the place was recorded on the side its tax was filed, whatever the buyer's State says", async () => {
    // Filed as CGST + SGST; the buyer's record says Kerala now.
    Object.assign(stored, {
      is_igst_applicable: true,
      line_items: [{ ...legacy.line_items[0], cgst: "1125.000", sgst: "1125.000", igst: "0.000" }],
    });
    await renderEdit();
    await waitFor(() => expect(counter()).toBeChecked());
    const sheet = await openReview(/Update Invoice/);
    expect(await confirm(sheet, update)).toEqual(expect.objectContaining({
      placeOfSupply: "08", isIGST: false, items: [expect.objectContaining({ cgst: 1125, sgst: 1125, igst: 0 })],
    }));
  });

  it("brings the bill's place back when its own buyer is picked again", async () => {
    // Sent to Maharashtra: neither the buyer's State nor one the bill's IGST alone could give.
    Object.assign(stored, { place_of_supply: "27" });
    await renderEdit();
    await waitFor(() => expect(sent("Maharashtra (27)")).toBeChecked());
    pickBuyer("KERALA WALK-IN", "LOCAL BUYER");
    // Another buyer starts on its own place: a local one has the shop's State, nothing to choose.
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByText("Rajasthan (08)")).toBeInTheDocument();
    pickBuyer("LOCAL BUYER", "KERALA WALK-IN");
    expect(sent("Maharashtra (27)")).toBeChecked();
    const sheet = await openReview(/Update Invoice/);
    expect(await confirm(sheet, update)).toEqual(expect.objectContaining({ placeOfSupply: "27", isIGST: true }));
  });

  it("keeps offering the State the bill was saved with after a click on the counter", async () => {
    Object.assign(stored, { place_of_supply: "27" });
    await renderEdit();
    await waitFor(() => expect(sent("Maharashtra (27)")).toBeChecked());
    fireEvent.click(counter());
    fireEvent.click(sent("Maharashtra (27)"));
    const sheet = await openReview(/Update Invoice/);
    expect(await confirm(sheet, update)).toEqual(expect.objectContaining({ placeOfSupply: "27" }));
  });

  it("gives a dealer from the shop's own State no warning about their credit", async () => {
    // Sent to Maharashtra once; a dealer here can claim the CGST + SGST of a sale at the counter.
    Object.assign(stored, { customer: 8, customer_name: "UDAIPUR DEALER", place_of_supply: "27" });
    await renderEdit();
    await waitFor(() => expect(sent("Maharashtra (27)")).toBeChecked());
    fireEvent.click(counter());
    expect(screen.queryByText(DEALER_HINT)).toBeNull();
  });

  it("can move a bill saved as IGST to the counter", async () => {
    await renderEdit();
    fireEvent.click(await screen.findByRole("radio", { name: "At the counter · Rajasthan (08)" }));
    const sheet = await openReview(/Update Invoice/);
    expect(heads(sheet)).toEqual(["CGST", "SGST"]);
    expect(await confirm(sheet, update)).toEqual(expect.objectContaining({
      placeOfSupply: "08", isIGST: false, items: [expect.objectContaining({ cgst: 1125, sgst: 1125, igst: 0 })],
    }));
  });

  it("keeps a place the bill was saved with that is neither the shop's State nor the buyer's", async () => {
    // Sent to Maharashtra, perhaps before the buyer's record moved to Kerala.
    Object.assign(stored, { place_of_supply: "27" });
    await renderEdit();
    await waitFor(() => expect(sent("Maharashtra (27)")).toBeChecked());
    const sheet = await openReview(/Update Invoice/);
    expect(await confirm(sheet, update)).toEqual(expect.objectContaining({ placeOfSupply: "27", isIGST: true }));
  });

  it("drops the place of a bill changed to a purchase", async () => {
    await renderEdit();
    await waitFor(() => expect(sent("Kerala (32)")).toBeChecked());
    fireEvent.change(screen.getByDisplayValue("Outward (Sales)"), { target: { value: "INWARD" } });
    const sheet = await openReview(/Update Invoice/);
    expect(await confirm(sheet, update)).toEqual(expect.objectContaining({ placeOfSupply: "" }));
  });

  it("offers no choice while the page hasn't loaded the buyer, and keeps the place the bill records", async () => {
    data.customers = [data.local];
    Object.assign(stored, { place_of_supply: "32" });
    await renderEdit();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByText("Kerala (32)")).toBeInTheDocument();
    const sheet = await openReview(/Update Invoice/);
    expect(await confirm(sheet, update)).toEqual(expect.objectContaining({ placeOfSupply: "32", isIGST: true }));
  });

  it("works out nothing while the page hasn't loaded the buyer, whose State it can't know", async () => {
    // Past the customers the page loads (B-08), the buyer is a stand-in with only a name.
    data.customers = [data.local];
    await renderEdit();
    expect(screen.queryByRole("radio")).toBeNull();
    const sheet = await openReview(/Update Invoice/);
    expect(heads(sheet)).toEqual(["IGST"]);
    expect(await confirm(sheet, update)).toEqual(expect.objectContaining({ placeOfSupply: "" }));
  });
});

describe("a buyer of State 99, the Centre's jurisdiction (review of D-29)", () => {
  // 99 is no place goods are supplied in: the server refuses it as a sale's place (tax_rules.place_of_supply_problem),
  // and a walk-in given that State was offered "Sent to the buyer · Centre Jurisdiction (99)".
  it("offers a walk-in of it no place to send to: the sale is at the counter", async () => {
    data.customers = [...data.customers, { id: "9", name: "CENTRE WALK-IN", gst_number: "", state_name: "CENTRE JURISDICTION" }];
    await renderNew(sale("9"));
    expect(screen.queryByRole("radio", { name: /Sent to the buyer/ })).toBeNull();
    expect(screen.getByText("Rajasthan (08)")).toBeInTheDocument();
    expect(await confirm(await openReview(/Create Invoice/), create)).toEqual(expect.objectContaining({ placeOfSupply: "08" }));
  });

  it("starts a registered one on no place rather than 99, leaving the server to go by the parties", async () => {
    data.customers = [...data.customers, { id: "9", name: "CENTRE DEALER", gst_number: "99AAAAA0000A1Z5", state_name: "CENTRE JURISDICTION" }];
    await renderNew(sale("9"));
    expect(screen.queryByRole("radio", { name: /Sent to the buyer/ })).toBeNull();
    expect(screen.getByText("GST Type")).toBeInTheDocument();
    expect(await confirm(await openReview(/Create Invoice/), create)).toEqual(expect.objectContaining({ placeOfSupply: "" }));
  });
});

describe("a buyer whose State the app can't read (the audit rerun's NEW 10)", () => {
  // A customer on file with a State the app couldn't read got the shop's State, CGST + SGST, and no "Sent to the buyer",
  // with no word why: goods sent to them couldn't be billed IGST until their State was corrected, and nothing said so.
  const UNREAD = /"Sent to the buyer" isn't offered: this customer's State, "Odisa", isn't one the app knows, so the bill is taxed in the shop's State\./;

  it("offers Sent to the buyer for an old name it now reads: Orissa is Odisha", async () => {
    data.customers = [...data.customers, { id: "10", name: "ORISSA WALK-IN", gst_number: "", state_name: "ORISSA" }];
    await renderNew(sale("10"));
    expect(counter()).toBeChecked();
    expect(sent("Odisha (21)")).not.toBeChecked();
    expect(screen.queryByText(UNREAD)).toBeNull();
  });

  it("says why there's no Sent to the buyer, and where to correct the State", async () => {
    data.customers = [...data.customers, { id: "11", name: "ODISA WALK-IN", gst_number: "", state_name: "Odisa" }];
    await renderNew(sale("11"));
    expect(screen.queryByRole("radio")).toBeNull();
    const words = screen.getByText(UNREAD);
    expect(words).toHaveTextContent("Correct their State in a new tab; this bill reads it again when you come back.");
    const link = within(words).getByRole("link", { name: "Correct their State" });
    expect(link).toHaveAttribute("href", "/billing/customer/edit/11");
    expect(link).toHaveAttribute("target", "_blank");
    expect(await confirm(await openReview(/Create Invoice/), create)).toEqual(expect.objectContaining({ placeOfSupply: "08", isIGST: false }));
  });

  it("reads the State again when the person comes back from correcting it", async () => {
    const odisa = { id: "11", name: "ODISA WALK-IN", gst_number: "", state_name: "Odisa" };
    data.customers = [...data.customers, odisa];
    await renderNew(sale("11"));
    expect(screen.getByText(UNREAD)).toBeInTheDocument();
    data.fresh = { ...odisa, state_name: "Odisha" };
    const shown = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    try {
      fireEvent(document, new Event("visibilitychange"));
      expect(await screen.findByRole("radio", { name: "Sent to the buyer · Odisha (21)" })).not.toBeChecked();
      expect(counter()).toBeChecked();
      expect(screen.queryByText(UNREAD)).toBeNull();
    } finally {
      shown.mockRestore();
    }
  });

  // The customer's page in a second window, or in a split view, never hides the bill's tab (review R1-7).
  it("reads the State again when the person comes back from another window", async () => {
    const odisa = { id: "11", name: "ODISA WALK-IN", gst_number: "", state_name: "Odisa" };
    data.customers = [...data.customers, odisa];
    await renderNew(sale("11"));
    data.fresh = { ...odisa, state_name: "Odisha" };
    fireEvent(window, new Event("blur"));
    fireEvent(window, new Event("focus"));
    expect(await screen.findByRole("radio", { name: "Sent to the buyer · Odisha (21)" })).not.toBeChecked();
    expect(screen.queryByText(UNREAD)).toBeNull();
  });

  it("reads the customer once per return, from another tab or another window", async () => {
    data.customers = [...data.customers, { id: "11", name: "ODISA WALK-IN", gst_number: "", state_name: "Odisa" }];
    await renderNew(sale("11"));
    const reads = () => vi.mocked(api.get).mock.calls.filter(([url]) => String(url).startsWith("customers/11/")).length;
    const before = reads();
    const shown = vi.spyOn(document, "visibilityState", "get");
    const tab = (state: "hidden" | "visible") => {
      shown.mockReturnValue(state);
      fireEvent(document, new Event("visibilitychange"));
    };
    try {
      // Another tab: the window's blur and the tab hidden, then shown again and the window's focus.
      fireEvent(window, new Event("blur"));
      tab("hidden");
      tab("visible");
      fireEvent(window, new Event("focus"));
      await waitFor(() => expect(reads()).toBe(before + 1));
      // Another window: blur, then focus.
      fireEvent(window, new Event("blur"));
      fireEvent(window, new Event("focus"));
      await waitFor(() => expect(reads()).toBe(before + 2));
      await new Promise((r) => setTimeout(r, 20));
      expect(reads()).toBe(before + 2);
    } finally {
      shown.mockRestore();
    }
  });

  it("says nothing on an edit, which bills the party as the bill has them", async () => {
    data.customers = [data.local, { ...data.walkIn, state_name: "Odisa" }, data.dealer, data.homeDealer];
    await renderEdit();
    expect(screen.queryByText(/isn't one the app knows/)).toBeNull();
  });

  it("says nothing for a buyer with no State on file: a walk-in is served at the counter", async () => {
    data.customers = [...data.customers, { id: "12", name: "WALK-IN", gst_number: "", state_name: "" }];
    await renderNew(sale("12"));
    expect(screen.queryByText(/isn't one the app knows/)).toBeNull();
    expect(screen.getByText("Rajasthan (08)")).toBeInTheDocument();
  });

  it("says nothing on a purchase, whose supplier's State decides as before", async () => {
    data.customers = [...data.customers, { id: "11", name: "ODISA SUPPLIER", gst_number: "", state_name: "Odisa" }];
    await renderNew(sale("11"));
    expect(screen.getByText(/isn't one the app knows/)).toBeInTheDocument();
    fireEvent.change(screen.getByDisplayValue("Outward (Sales)"), { target: { value: "INWARD" } });
    expect(screen.queryByText(/isn't one the app knows/)).toBeNull();
  });
});
