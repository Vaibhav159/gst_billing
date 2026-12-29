/**
 * The AI import card as approved on 26 Oct (P2-G5a): each line in labelled rows with its HSN and unit, the product
 * picked from the list, the bill's details and payment, the photo beside the fields, which side is us, and Create All
 * holding every card. Before: qty 29.197 showed as "29", the GST box blank (A-08); goods renamed by category (A-16);
 * "bill shows" on every correct line (A-34); payment and State lost (A-30); a HEIC blank (A-31); a double booking
 * during Create All (A-14); "Create failed." (A-17); "Gemini 2.5 Flash-Lite · KEY #1/4" (A-36).
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AIInvoiceImport from "./AIInvoiceImport";

const { data, server, toast } = vi.hoisted(() => ({
  toast: vi.fn(),
  data: {
    businesses: { items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" }] as Array<Record<string, unknown>> },
    customers: { items: [] as Array<Record<string, unknown>>, refetch: () => {}, error: null },
    products: { items: [] as Array<Record<string, unknown>> },
  },
  server: { post: (() => Promise.resolve({})) as (url: string, body?: unknown) => Promise<unknown>, bodies: [] as unknown[] },
}));
vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => data.businesses, useCustomers: () => data.customers, useProducts: () => data.products,
}));
vi.mock("@/utils/api", () => ({ default: { post: (url: string, body?: unknown) => { server.bodies.push(body); return server.post(url, body); } } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
// Many bills are one table on a wider screen (board 3): a test of many cards renders a phone's (board 2).
const phone = vi.hoisted(() => ({ on: false }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));

type Line = { product_name: string; quantity: number; rate: number; hsn_code: string; gst_tax_rate: number | null;
  amount: number; unit?: string; printed_name?: string; hsn_as_read?: string; from_list?: string[] };
const line = (over: Partial<Line> = {}): Line => ({ product_name: "Gold Ornaments 22K", quantity: 29.197, rate: 8026.06,
  hsn_code: "711319", gst_tax_rate: 0.03, amount: 234336.87, unit: "gms", ...over });

const reading = (over: Record<string, unknown> = {}, top: Record<string, unknown> = {}) => ({
  data: {
    data: {
      buyer_gst_number: "08AAGPL3375F1ZO", buyer_name: "KIRAN GOLD HOUSE", seller_gst_number: "08BBBBB0000B1ZT",
      seller_name: "JAIPUR BULLION", invoice_number: "J-28", invoice_date: "2026-09-14", invoice_date_as_read: "",
      customer_name: "JAIPUR BULLION", customer_address: "Johari Bazaar, Jaipur", customer_gst_number: "08BBBBB0000B1ZT",
      customer_pan_number: "", customer_mobile_number: "", customer_state_name: "RAJASTHAN", payment_mode: "bank",
      line_items: [line()], total_amount: 241366.98, cgst_total: 3515.06, sgst_total: 3515.05, igst_total: 0, ...over,
    },
    matched_business: { id: 1, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" },
    detected_type: "inward", key_index: 2, key_total: 4, already_on_file: null, preview: null, ...top,
  },
});

const KIRAN_FIRM = { id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" };
const GOLD = { id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" };

beforeEach(() => {
  toast.mockClear();
  phone.on = false;
  data.businesses.items = [KIRAN_FIRM];
  data.customers.items = [];
  data.products.items = [GOLD];
  server.bodies = [];
  server.post = (url) => Promise.resolve(url === "ai/invoice/process/" ? reading() : { data: { invoice_id: 77, invoice_number: "J-28" } });
  URL.createObjectURL = vi.fn(() => "blob:scan");
  URL.revokeObjectURL = vi.fn();
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});

async function readOne(name = "bill.jpg", type = "image/jpeg") {
  const { container } = render(<MemoryRouter><AIInvoiceImport /></MemoryRouter>);
  fireEvent.change(container.querySelector('input[type="file"]')!,
    { target: { files: [new File(["jpeg"], name, { type, lastModified: 1 })] } });
  await screen.findByRole("button", { name: /^Create (purchase|sale|bill)/ });
  return container;
}
const posted = () => JSON.parse(String((server.bodies.at(-1) as FormData).get("invoice_data")));

describe("the AI import card (P2-G5a)", () => {
  it("shows each line in labelled rows, its weight in full, its HSN, unit and rate (A-08)", async () => {
    await readOne();
    expect(screen.getByLabelText("Qty")).toHaveValue("29.197");
    expect(screen.getByLabelText("HSN")).toHaveValue("711319");
    expect(screen.getByLabelText("Unit")).toHaveValue("gms");
    expect(screen.getByLabelText("GST rate")).toHaveValue("3");
  });

  it("takes a line's weight and rate in text boxes, as the bill form does, so the wheel can't step them (review of P2-G5a, S-4)", async () => {
    // A focused number box steps as the mouse wheel turns over it: scrolling past, 29.197 g became 29.194 g.
    await readOne();
    for (const name of ["Qty", "Rate ₹"]) {
      expect(screen.getByLabelText(name)).toHaveAttribute("type", "text");
      expect(screen.getByLabelText(name)).toHaveAttribute("inputmode", "decimal");
    }
    const qty = screen.getByLabelText("Qty");
    fireEvent.change(qty, { target: { value: "29." } });
    expect(qty).toHaveValue("29.");
    fireEvent.change(qty, { target: { value: "29.5" } });
    // Any other key is ignored, as on the bill form.
    fireEvent.change(qty, { target: { value: "29.5g" } });
    expect(qty).toHaveValue("29.5");
    // 29.5 x 8,026.06, and the number is what's sent.
    expect(within(screen.getByRole("group", { name: "Line 1" })).getByText("₹2,36,768.77")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Create purchase/ }));
    await waitFor(() => expect(posted().line_items[0]).toMatchObject({ quantity: 29.5, rate: 8026.06 }));
  });

  it("fills a line's HSN, rate and unit from the product picked off the list (A-16)", async () => {
    // The bill's HSN in short, 7113 of the list's 711319: another HSN of its own stays (M-9, below).
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/"
      ? reading({ line_items: [line({ product_name: "Gold Bar", hsn_code: "7113", gst_tax_rate: null, unit: "" })] }) : {});
    await readOne();
    const product = screen.getByLabelText("Product · from your list");
    // The list's goods, the bill's own name first while the list hasn't it (board 1's "Product · from your list").
    expect([...(product as HTMLSelectElement).options].map((o) => o.text)).toEqual(["Gold Bar", "Gold Ornaments 22K"]);
    fireEvent.change(product, { target: { value: "Gold Ornaments 22K" } });
    expect(screen.getByLabelText("Product · from your list")).toHaveValue("Gold Ornaments 22K");
    expect(screen.getByLabelText("HSN")).toHaveValue("711319");
    expect(screen.getByLabelText("Unit")).toHaveValue("gms");
    expect(screen.getByLabelText("GST rate")).toHaveValue("3");
  });

  it("keeps the unit and GST rate the bill shows when a product is picked, the product's filling only what wasn't read (review of P2-G5a, M-9)", async () => {
    // A product whose unit was never set is "gms" (useDataStore): 1.829 ct became 1.829 gms, A-15's carats lost; and
    // the product's rate replaced the bill's, on a purchase the credit claimed.
    data.products.items = [GOLD, { id: "8", name: "Cut & Polished Diamonds", hsn: "710239", gstRate: 0.25, defaultUnit: "gms" }];
    const cpd = { product_name: "CPD", quantity: 1.829, rate: 40552.19, hsn_code: "7102", amount: 74169.96 };
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/" ? reading({ line_items: [
      line({ ...cpd, gst_tax_rate: 0.03, unit: "ct" }), line({ ...cpd, gst_tax_rate: null, unit: "" })] }) : {});
    await readOne();
    const [read, unread] = [1, 2].map((n) => screen.getByRole("group", { name: `Line ${n}` }));
    fireEvent.change(within(read).getByLabelText("Product · from your list"), { target: { value: "Cut & Polished Diamonds" } });
    expect(within(read).getByLabelText("Unit")).toHaveValue("ct");
    expect(within(read).getByLabelText("GST rate")).toHaveValue("3");
    expect(within(read).getByLabelText("HSN")).toHaveValue("710239");
    fireEvent.change(within(unread).getByLabelText("Product · from your list"), { target: { value: "Cut & Polished Diamonds" } });
    expect(within(unread).getByLabelText("Unit")).toHaveValue("gms");
    expect(within(unread).getByLabelText("GST rate")).toHaveValue("0.25");
  });

  it("a second pick replaces what the first pick filled, not what the bill showed (review of P2-G5a, M-9)", async () => {
    // Diamonds picked by mistake, then gold: the line kept 0.25% and ct, and gold was booked at 0.25% in carats.
    data.products.items = [GOLD, { id: "8", name: "Cut & Polished Diamonds", hsn: "710239", gstRate: 0.25, defaultUnit: "ct" }];
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/"
      ? reading({ line_items: [line({ product_name: "Ornaments", hsn_code: "", gst_tax_rate: null, unit: "" })] })
      : { data: { invoice_id: 77, invoice_number: "J-28" } });
    await readOne();
    const product = () => screen.getByLabelText("Product · from your list");
    fireEvent.change(product(), { target: { value: "Cut & Polished Diamonds" } });
    expect([screen.getByLabelText("Unit"), screen.getByLabelText("GST rate"), screen.getByLabelText("HSN")].map((b) => (b as HTMLInputElement).value))
      .toEqual(["ct", "0.25", "710239"]);
    fireEvent.change(product(), { target: { value: "Gold Ornaments 22K" } });
    expect([screen.getByLabelText("Unit"), screen.getByLabelText("GST rate"), screen.getByLabelText("HSN")].map((b) => (b as HTMLInputElement).value))
      .toEqual(["gms", "3", "711319"]);
    fireEvent.click(screen.getByRole("button", { name: /^Create purchase/ }));
    await waitFor(() => expect(posted().line_items[0]).toEqual(expect.objectContaining(
      { product_name: "Gold Ornaments 22K", unit: "gms", gst_tax_rate: 0.03, hsn_code: "711319" })));
    // What the card keeps of its picks isn't sent.
    expect(posted().line_items[0]).not.toHaveProperty("picked");
  });

  it("keeps the bill's own HSN where it isn't the list's in short, as the server's match does (review of P2-G5a, M-9)", async () => {
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/"
      ? reading({ line_items: [line({ product_name: "Ornaments", hsn_code: "7117" }), line({ product_name: "Ornaments", hsn_code: "7113" })] }) : {});
    await readOne();
    const [own, short] = [1, 2].map((n) => screen.getByRole("group", { name: `Line ${n}` }));
    fireEvent.change(within(own).getByLabelText("Product · from your list"), { target: { value: "Gold Ornaments 22K" } });
    fireEvent.change(within(short).getByLabelText("Product · from your list"), { target: { value: "Gold Ornaments 22K" } });
    expect(within(own).getByLabelText("HSN")).toHaveValue("7117");
    expect(within(short).getByLabelText("HSN")).toHaveValue("711319");
  });

  describe("a pick over a line the server's match filled (re-check RC2-2)", () => {
    // A handwritten bill, "Gold chain 22K, 12.5 g", no unit, HSN or tax rows; the reader names the line from the list,
    // and match_products gives it that product's unit and HSN, saying so (from_list). They aren't the bill's: picked
    // as another product, gold was booked in carats under the diamonds' 710239.
    const DIAMONDS = { id: "8", name: "Cut & Polished Diamonds", hsn: "710239", gstRate: 0.25, defaultUnit: "ct" };
    const handwritten = (over: Partial<Line>) => reading({
      line_items: [line({ quantity: 12.5, rate: 6000, amount: 0, gst_tax_rate: 0, ...over })], total_amount: 0, cgst_total: 0, sgst_total: 0 });
    async function readAndPick(over: Partial<Line>, pick: string) {
      data.products.items = [GOLD, DIAMONDS];
      server.post = (url) => Promise.resolve(url === "ai/invoice/process/" ? handwritten(over) : { data: { invoice_id: 77, invoice_number: "J-28" } });
      await readOne();
      fireEvent.change(screen.getByLabelText("Product · from your list"), { target: { value: pick } });
      fireEvent.click(screen.getByRole("button", { name: /^Create purchase/ }));
      await waitFor(() => expect(server.bodies).toHaveLength(2));
      const sent = posted().line_items[0];
      return [sent.product_name, sent.unit, sent.gst_tax_rate, sent.hsn_code, "from_list" in sent];
    }

    it("read as diamonds, picked as gold: gms and 711319", async () => {
      expect(await readAndPick({ product_name: "Cut & Polished Diamonds", unit: "ct", hsn_code: "710239", from_list: ["unit", "hsn_code"] },
        "Gold Ornaments 22K")).toEqual(["Gold Ornaments 22K", "gms", 0.03, "711319", false]);
    });

    it("read as gold, picked as diamonds: ct and 710239", async () => {
      expect(await readAndPick({ product_name: "Gold Ornaments 22K", unit: "gms", hsn_code: "711319", from_list: ["unit", "hsn_code"] },
        "Cut & Polished Diamonds")).toEqual(["Cut & Polished Diamonds", "ct", 0.0025, "710239", false]);
    });

    it("keeps the unit and HSN the bill printed, and its short HSN under the list's, through a pick", async () => {
      expect(await readAndPick({ product_name: "Gold Ornaments 22K", unit: "pcs", hsn_code: "7117", from_list: [] },
        "Cut & Polished Diamonds")).toEqual(["Cut & Polished Diamonds", "pcs", 0.0025, "7117", false]);
    });

    it("keeps the bill's short HSN where the list's full one was taken", async () => {
      expect(await readAndPick({ product_name: "Gold Ornaments 22K", unit: "ct", hsn_code: "711319", hsn_as_read: "7113", from_list: ["hsn_code"] },
        "Cut & Polished Diamonds")).toEqual(["Cut & Polished Diamonds", "ct", 0.0025, "7113", false]);
    });

    it("a card read before the match said so: a listed line with that product's unit and HSN is taken as matched", async () => {
      // As the server gave it until now, and a card kept on this device since has it.
      expect(await readAndPick({ product_name: "Cut & Polished Diamonds", unit: "ct", hsn_code: "710239" },
        "Gold Ornaments 22K")).toEqual(["Gold Ornaments 22K", "gms", 0.03, "711319", false]);
    });
  });

  it("shows the taxable and total Create books, to the paisa: 0.013 g at Rs 6,235 is Rs 81.06 (review R4-4)", async () => {
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/" ? reading({
      line_items: [line({ quantity: 0.013, rate: 6235, amount: 0 })], total_amount: 0, cgst_total: 0, sgst_total: 0 }) : {});
    await readOne();
    const totals = screen.getByRole("group", { name: "Totals" });
    expect(totals).toHaveTextContent("Taxable₹81.06");
    expect(totals).toHaveTextContent("CGST₹1.22");
    expect(totals).toHaveTextContent("SGST₹1.21");
    expect(totals).toHaveTextContent("Total₹83.49");
    expect(screen.getByRole("group", { name: "Line 1" }).querySelector('[data-field="taxable"]')).toHaveTextContent("₹81.06");
  });

  it("shows a line with no unit in grams, as Create books it, and a product picked later still gives its own (review R4-5)", async () => {
    // "Mixed Old Gold", no unit printed and not one of the list's goods: the box said "—" and Create booked grams.
    data.products.items = [GOLD, { id: "8", name: "Cut & Polished Diamonds", hsn: "710239", gstRate: 0.25, defaultUnit: "ct" }];
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/"
      ? reading({ line_items: [line({ product_name: "Mixed Old Gold", unit: "" })] }) : {});
    await readOne();
    const unit = screen.getByLabelText("Unit") as HTMLSelectElement;
    expect(unit.value).toBe("gms");
    expect([...unit.options].map((o) => o.text)).not.toContain("—");
    // Grams weren't the bill's: a product picked gives its own unit, as on a line with none (M-9).
    fireEvent.change(screen.getByLabelText("Product · from your list"), { target: { value: "Cut & Polished Diamonds" } });
    expect(screen.getByLabelText("Unit")).toHaveValue("ct");
  });

  it("waits for a product on a line added by hand: with none it was booked as \"Item\" with no HSN (review R4-6)", async () => {
    await readOne();
    fireEvent.click(screen.getByRole("button", { name: "Add line" }));
    const added = screen.getByRole("group", { name: "Line 2" });
    fireEvent.change(within(added).getByLabelText("Rate ₹"), { target: { value: "500" } });
    fireEvent.change(within(added).getByLabelText("GST rate"), { target: { value: "3" } });
    expect(screen.getByText("Pick a product for line 2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Create purchase/ })).toBeDisabled();
    fireEvent.change(within(added).getByLabelText("Product · from your list"), { target: { value: "Gold Ornaments 22K" } });
    expect(screen.queryByText("Pick a product for line 2")).toBeNull();
    expect(screen.getByRole("button", { name: /^Create purchase/ })).toBeEnabled();
  });

  it("says under each line what the product list replaced, or that it's as on the bill (A-16, board 1)", async () => {
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/" ? reading({ line_items: [
      line({ printed_name: "22K Gold Ornaments (916)", hsn_as_read: "7113" }),
      line({ product_name: "Silver Coin", printed_name: "SILVER COIN", hsn_code: "7106" })] }) : {});
    await readOne();
    expect(within(screen.getByRole("group", { name: "Line 1" }))
      .getByText('Read as "22K Gold Ornaments (916)" with HSN 7113: the list\'s name and full HSN taken')).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Line 2" })).getByText("As on the bill")).toBeInTheDocument();
  });

  it("says only what was read under a line whose name isn't on the list (review of P2-G5a, M-12)", async () => {
    // Not on the list, the product box offers it as the bill's own name: "the list's name taken" was untrue.
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/" ? reading({ line_items: [
      line({ product_name: "Gold Chain 22K", printed_name: "SKU-1234 Gold Chain 22K", hsn_code: "7113" })] }) : {});
    await readOne();
    const first = screen.getByRole("group", { name: "Line 1" });
    expect(within(first).getByText('Read as "SKU-1234 Gold Chain 22K"')).toBeInTheDocument();
    // Picked from the list, the list's name is taken, and the note says so.
    fireEvent.change(within(first).getByLabelText("Product · from your list"), { target: { value: "Gold Ornaments 22K" } });
    expect(within(first).getByText('Read as "SKU-1234 Gold Chain 22K": the list\'s name taken')).toBeInTheDocument();
  });

  it("names a line added by hand from the list", async () => {
    await readOne();
    fireEvent.click(screen.getByRole("button", { name: "Add line" }));
    const added = within(screen.getByRole("group", { name: "Line 2" })).getByLabelText("Product · from your list");
    expect(added).toHaveValue("");
    fireEvent.change(added, { target: { value: "Gold Ornaments 22K" } });
    expect(within(screen.getByRole("group", { name: "Line 2" })).getByLabelText("HSN")).toHaveValue("711319");
  });

  it("flags only a line whose amount is neither its taxable value nor that with tax (A-34)", async () => {
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/" ? reading({ line_items: [
      line(), line({ product_name: "Silver", quantity: 100, rate: 90, amount: 9500, hsn_code: "711311" })] }) : {});
    await readOne();
    // On the lines: the totals say their own (A-06).
    expect(within(screen.getByRole("group", { name: "Line 1" })).queryByText(/^bill shows/)).toBeNull();
    expect(within(screen.getByRole("group", { name: "Line 2" })).getAllByText(/^bill shows/)).toHaveLength(1);
  });

  it("keeps a unit the app doesn't know as the bill gives it, and sends the unit picked (A-08)", async () => {
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/"
      ? reading({ line_items: [line({ unit: "vori" })] }) : { data: { invoice_id: 77 } });
    await readOne();
    expect(screen.getByLabelText("Unit")).toHaveValue("vori");
    fireEvent.change(screen.getByLabelText("Unit"), { target: { value: "ct" } });
    fireEvent.change(screen.getByLabelText("Rate ₹"), { target: { value: "8000" } });
    // The taxable follows the rate typed: 29.197 x 8,000.
    expect(within(screen.getByRole("group", { name: "Line 1" })).getByText("₹2,33,576.00")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Create purchase/ }));
    await waitFor(() => expect(posted().line_items[0]).toMatchObject({ unit: "ct", rate: 8000 }));
  });

  it("rounds a line's taxable to the paisa as the strip and the server do (review of P2-G5a, M-4)", async () => {
    // 0.5 g at ₹16.49 is ₹8.245: stored ₹8.25 (build_line_items), the strip ₹8.25, and the line said ₹8.24.
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/"
      ? reading({ line_items: [line({ quantity: 0.5, rate: 16.49, amount: 0 })], total_amount: 0, cgst_total: 0, sgst_total: 0 }) : {});
    await readOne();
    expect(within(screen.getByRole("group", { name: "Line 1" })).getByText("₹8.25")).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Totals" })).getByText("Taxable").nextElementSibling).toHaveTextContent("₹8.25");
  });

  it("neither ticks nor flags a line the bill gave no amount for (A-34)", async () => {
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/" ? reading({ line_items: [line({ amount: 0 })] }) : {});
    await readOne();
    const first = screen.getByRole("group", { name: "Line 1" });
    expect(within(first).queryByRole("img", { name: "As the bill shows" })).toBeNull();
    expect(within(first).queryByText(/^bill shows/)).toBeNull();
  });

  it("offers no 'Centre Jurisdiction (99)' as a party's State: no place goods are supplied in (the place-99 ruling)", async () => {
    await readOne();
    const states = [...(screen.getByLabelText("State") as HTMLSelectElement).options].map((o) => o.text);
    expect(states).not.toContain("Centre Jurisdiction (99)");
    expect(states).toContain("Other Territory (97)");
    expect(states).toContain("Rajasthan (08)");
  });

  it("sends the State picked (A-30)", async () => {
    await readOne();
    fireEvent.change(screen.getByLabelText("State"), { target: { value: "GUJARAT" } });
    fireEvent.click(screen.getByRole("button", { name: /^Create purchase/ }));
    await waitFor(() => expect(posted()).toMatchObject({ customer_state_name: "GUJARAT" }));
  });

  it("shows the State and payment read, and sends what's chosen (A-30)", async () => {
    await readOne();
    expect(screen.getByLabelText("State")).toHaveValue("RAJASTHAN");
    expect(screen.getByLabelText("Paid by")).toHaveValue("bank");
    fireEvent.change(screen.getByLabelText("Paid by"), { target: { value: "cash" } });
    fireEvent.click(screen.getByRole("button", { name: /^Create purchase/ }));
    await waitFor(() => expect(posted()).toMatchObject({ payment_mode: "cash", customer_state_name: "RAJASTHAN" }));
  });

  it("shows an iPhone photo's thumbnail once the server's JPEG of it arrives (G5b's concern 5)", async () => {
    // The browser can't show a HEIC: its thumbnail was hidden at the first picture's error, and stayed hidden.
    let answer = () => {};
    server.post = (url) => url === "ai/invoice/process/"
      ? new Promise((resolve) => { answer = () => resolve(reading({}, { preview: "data:image/jpeg;base64,AAAA" })); })
      : Promise.resolve({});
    const { container } = render(<MemoryRouter><AIInvoiceImport /></MemoryRouter>);
    fireEvent.change(container.querySelector('input[type="file"]')!,
      { target: { files: [new File(["heic"], "IMG_0331.heic", { type: "image/heic", lastModified: 1 })] } });
    const thumb = () => screen.getByRole("button", { name: "Open the bill photo full size" }).querySelector("img")!;
    fireEvent.error(thumb());
    expect(thumb().style.visibility).toBe("hidden");
    answer();
    await screen.findByRole("button", { name: /^Create purchase/ });
    expect(thumb()).toHaveAttribute("src", "data:image/jpeg;base64,AAAA");
    expect(thumb().style.visibility).toBe("");
  });

  it("shows the photo beside the fields, a HEIC as the server's JPEG, and opens it full size (A-31)", async () => {
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/"
      ? reading({}, { preview: "data:image/jpeg;base64,AAAA" }) : {});
    await readOne("bill.heic", "image/heic");
    const photos = screen.getAllByRole("img", { name: "The bill's photo" });
    expect(photos[0]).toHaveAttribute("src", "data:image/jpeg;base64,AAAA");
    fireEvent.click(screen.getByRole("button", { name: "Open the bill photo full size" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("img", { name: "The bill's photo" })).toHaveAttribute("src", "data:image/jpeg;base64,AAAA");
  });

  it("says which side is us, and swaps the sides when they were read the wrong way round (A-04)", async () => {
    await readOne();
    const sides = screen.getByRole("group", { name: "As read from the bill" });
    expect(within(sides).getByText("This one is us").closest("[data-side]")).toHaveAttribute("data-side", "buyer");
    fireEvent.click(screen.getByRole("button", { name: "Swap seller and buyer" }));
    expect(screen.getByRole("button", { name: "Sale" })).toHaveAttribute("aria-pressed", "true");
    expect(within(sides).getByText("This one is us").closest("[data-side]")).toHaveAttribute("data-side", "seller");
    expect(within(sides).getByText("KIRAN GOLD HOUSE").closest("[data-side]")).toHaveAttribute("data-side", "seller");
  });

  it("asks Sale or Purchase first when the bill's firm wasn't found (review of P2-G2, R9)", async () => {
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/"
      ? reading({}, { matched_business: null, detected_type: null }) : {});
    await readOne();
    expect(screen.getByText("Pick Sale or Purchase: neither GSTIN on the bill is one of your firms.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Firm"), { target: { value: "1" } });
    expect(screen.getByRole("button", { name: /^Create bill/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Purchase" }));
    expect(screen.getByRole("button", { name: /^Create purchase/ })).toBeEnabled();
  });

  it("keeps a sale's type when two of our firms share its GSTIN and the bill names neither, and asks which (RR-6)", async () => {
    // It said "Pick Sale or Purchase: neither GSTIN on the bill is one of your firms": the GSTIN is ours, twice.
    const pair = [{ id: 1, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO" },
                  { id: 2, name: "KIRAN GOLD HOUSE PVT LTD", gst_number: "08AAGPL3375F1ZO" }];
    data.businesses.items = pair.map((f) => ({ ...f, id: String(f.id) }));
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/" ? reading({
      seller_gst_number: "08AAGPL 3375F1ZO", seller_name: "KIRAN JEWELLERS", buyer_gst_number: "08BBBBB0000B1ZT",
      buyer_name: "JAIPUR BULLION" }, { matched_business: null, detected_type: "outward", shared_firms: pair }) : {});
    await readOne();
    expect(screen.queryByText(/neither GSTIN on the bill is one of your firms/)).toBeNull();
    expect(screen.getByRole("button", { name: "Sale" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Two of your firms have GSTIN 08AAGPL3375F1ZO (KIRAN GOLD HOUSE, KIRAN GOLD HOUSE PVT LTD), and "
      + "the bill names neither: pick its firm.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Firm"), { target: { value: "2" } });
    expect(screen.queryByText(/of your firms have GSTIN/)).toBeNull();
    expect(screen.getByRole("button", { name: /^Create sale/ })).toBeEnabled();
  });

  it("holds every card's Create while Create All runs, the ones it leaves too (A-14)", async () => {
    phone.on = true;
    let finish: () => void = () => {};
    let read = 0;
    server.post = (url) => {
      if (url !== "ai/invoice/process/") return new Promise((resolve) => { finish = () => resolve({ data: { invoice_id: 77 } }); });
      read += 1;
      // The third bill's tax isn't its lines': Create All leaves it to its card.
      return Promise.resolve(reading(read === 3 ? { cgst_total: 1, sgst_total: 1 } : { invoice_number: `J-${read}` }));
    };
    const { container } = render(<MemoryRouter><AIInvoiceImport /></MemoryRouter>);
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: ["a", "b", "c"].map((n, i) =>
      new File([n], `${n}.jpg`, { type: "image/jpeg", lastModified: i + 1 })) } });
    // Create All's number is the bills it creates (review of P2-G5a, I-1).
    fireEvent.click(await screen.findByRole("button", { name: /^Create All 2$/ }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Create purchase|Creating/ })).toHaveLength(3));
    screen.getAllByRole("button", { name: /^Create purchase|Creating/ }).forEach((b) => expect(b).toBeDisabled());
    finish();
  });

  it("leaves out of Create All a card whose own Create is under way (review of P2-G5a, S-1)", async () => {
    phone.on = true;
    // Sent twice, the later answer won: the card could say "Already Exists" for the bill it created itself.
    let read = 0;
    server.post = (url) => {
      if (url === "ai/invoice/process/") return Promise.resolve(reading({ invoice_number: `J-${++read}` }));
      return new Promise(() => {}); // the creates never answer
    };
    const { container } = render(<MemoryRouter><AIInvoiceImport /></MemoryRouter>);
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: ["a", "b"].map((n, i) =>
      new File([n], `${n}.jpg`, { type: "image/jpeg", lastModified: i + 1 })) } });
    fireEvent.click((await screen.findAllByRole("button", { name: /^Create purchase/ }))[0]);
    // The one being created isn't counted, as Create All leaves it (review of P2-G5a, I-1).
    fireEvent.click(await screen.findByRole("button", { name: /^Create All 1$/ }));
    const sent = () => server.bodies.filter((b) => b instanceof FormData && b.has("invoice_data")) as FormData[];
    await waitFor(() => expect(sent()).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 50));
    expect(sent().map((fd) => JSON.parse(String(fd.get("invoice_data"))).invoice_number).sort()).toEqual(["J-1", "J-2"]);
  });

  it("shows a card's own create under way, and holds its button (A-14)", async () => {
    server.post = (url) => url === "ai/invoice/process/" ? Promise.resolve(reading()) : new Promise(() => {});
    await readOne();
    fireEvent.click(screen.getByRole("button", { name: /^Create purchase/ }));
    expect(await screen.findByRole("button", { name: "Creating…" })).toBeDisabled();
  });

  it("says why a create failed, in the server's words (A-17)", async () => {
    server.post = (url) => url === "ai/invoice/process/" ? Promise.resolve(reading())
      : Promise.reject({ response: { status: 403, data: { detail: "You do not have permission to perform this action." } } });
    await readOne();
    fireEvent.click(screen.getByRole("button", { name: /^Create purchase/ }));
    expect(await screen.findByText(/You do not have permission/)).toBeInTheDocument();
  });

  // W-12's twin (the walkthrough re-check): AI create refuses a line of quantity 0 or less, and the card says which.
  it("shows the server's refusal of a line with no quantity", async () => {
    server.post = (url) => url === "ai/invoice/process/" ? Promise.resolve(reading({ line_items: [line({ quantity: 0 })] }))
      : Promise.reject({ response: { status: 400, data: { error: "Line 1: the quantity must be more than 0." } } });
    await readOne();
    fireEvent.click(screen.getByRole("button", { name: /^Create purchase/ }));
    expect(await screen.findByText(/Line 1: the quantity must be more than 0\./)).toBeInTheDocument();
    expect(posted().line_items[0].quantity).toBe(0);
  });

  it("talks in plain words: no reader's name, keys or badges (A-36)", async () => {
    await readOne();
    // Its name as board 2's phone has it, and the Invoices page's way in (board 4) will say it.
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/^Read bill photos$/);
    expect(screen.getByRole("navigation", { name: "breadcrumb" })).toHaveTextContent("Read bill photos");
    expect(screen.queryByText(/Gemini|Key #/)).not.toBeInTheDocument();
  });

  it("goes back to Invoices from a phone's arrow beside the title, as board 2, or the button on a wider screen", async () => {
    await readOne();
    const back = screen.getAllByRole("link", { name: "Back to Invoices" });
    expect(back).toHaveLength(2);
    back.forEach((link) => expect(link).toHaveAttribute("href", "/billing/invoice/list"));
  });
});

describe("a bill on file when it was read (review of P2-G5a, I-1)", () => {
  // Bill 58 read as 53, an 8 for a 3: sale 53 is on file, as every number below the last is.
  const onFile = { id: 454, message: "Bill 53 of 11-09-2026 is already on file." };

  it("stays to review: its number corrected, its own Create sends it", async () => {
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/"
      ? reading({ invoice_number: "53" }, { already_on_file: onFile }) : { data: { invoice_id: 78, invoice_number: "58" } });
    const { container } = render(<MemoryRouter><AIInvoiceImport /></MemoryRouter>);
    fireEvent.change(container.querySelector('input[type="file"]')!,
      { target: { files: [new File(["jpeg"], "bill.jpg", { type: "image/jpeg", lastModified: 1 })] } });
    expect(await screen.findByText(onFile.message)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /View/ })).toHaveAttribute("href", "/billing/invoice/454");
    // Folded, as it was read; opened, it is a card to review like any other.
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    fireEvent.change(screen.getByLabelText("Bill number"), { target: { value: "58" } });
    fireEvent.click(screen.getByRole("button", { name: /^Create purchase/ }));
    await waitFor(() => expect(posted()).toMatchObject({ invoice_number: "58" }));
    expect(await screen.findByText("Created")).toBeInTheDocument();
    // Bill 58 isn't the one on file: the card no longer says so, and View opens the new bill.
    expect(screen.queryByText(onFile.message)).toBeNull();
    expect(screen.getByRole("link", { name: /View/ })).toHaveAttribute("href", "/billing/invoice/78");
  });

  it("can be removed while it waits, and once Create finds it on file it is done, as a created one (M-1)", async () => {
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/" ? reading()
      : { data: { invoice_id: 454, invoice_number: "J-28", duplicate: true } });
    await readOne();
    expect(screen.getByRole("button", { name: "Remove this bill" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Create purchase/ }));
    expect(await screen.findByText("Already Exists")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /View/ })).toHaveAttribute("href", "/billing/invoice/454");
    expect(screen.queryByRole("button", { name: "Remove this bill" })).toBeNull();
  });
});

describe("the card laid out as board 1 and board 2 have it (A-08)", () => {
  const diamonds = line({ product_name: "Cut & Polished Diamonds", quantity: 1.829, rate: 40552.19, hsn_code: "710239",
    gst_tax_rate: 0.0025, amount: 74169.96, unit: "ct" });

  it("lists the bills across the page, not in a column beside How it works", async () => {
    // Beside it the card was 632 to 717 px wide at 1024 to 1440 px: a line's rate, GST and taxable fell outside it,
    // and PAN, State and Paid by were 0 to 13 px wide.
    await readOne();
    const card = screen.getByText("bill.jpg").closest(".elevated-card")!;
    for (let box = card.parentElement; box; box = box.parentElement) expect(box.className).not.toMatch(/lg:grid-cols-3/);
  });

  it("gives each line two labelled rows: product, HSN and its remove button; then qty, unit, rate, GST, taxable", async () => {
    await readOne();
    const first = screen.getByRole("group", { name: "Line 1" });
    expect([...first.querySelectorAll("[data-field]")].map((el) => el.getAttribute("data-field")))
      .toEqual(["product", "hsn", "remove", "qty", "unit", "rate", "gst", "taxable"]);
    expect(within(first).getByRole("button", { name: "Remove line 1" })).toBeInTheDocument();
    // No "Line 1" heading over it: the board has none.
    expect(within(first).queryByText("Line 1")).toBeNull();
  });

  it("names the bill's fields in the board's words, the supplier on file said so", async () => {
    data.customers.items = [{ id: "3", name: "JAIPUR BULLION", gst_number: "08BBBBB0000B1ZT" }];
    await readOne();
    expect(screen.getByLabelText("Bill number")).toHaveValue("J-28");
    expect(screen.getByLabelText("Bill date")).toHaveValue("2026-09-14");
    expect(screen.getByText("Supplier", { exact: true })).toBeInTheDocument();
    expect(screen.getByText("· on file")).toBeInTheDocument();
    expect(screen.getByLabelText("Supplier GSTIN")).toHaveValue("08BBBBB0000B1ZT");
    expect(screen.getByRole("option", { name: "Pick a firm" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add line" }));
    expect(screen.getByRole("group", { name: "Line 2" })).toBeInTheDocument();
  });

  it("calls the other party the buyer on a sale", async () => {
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/" ? reading({}, { detected_type: "outward" }) : {});
    await readOne();
    expect(screen.getByLabelText("Buyer GSTIN")).toHaveValue("08BBBBB0000B1ZT");
    expect(screen.getByRole("button", { name: /Buyer details and payment/ })).toBeInTheDocument();
  });

  it("lays the details' four labels out alike, so their boxes share one row (review of P2-G5a, M-7)", async () => {
    // Inline, State's and Paid by's labels took the row's 24 px line: their boxes sat 7-8 px below Address and PAN.
    await readOne();
    for (const name of ["Address", "PAN", "State", "Paid by"]) {
      expect(screen.getByText(name, { selector: "label" })).toHaveClass("block");
    }
  });

  it("pads a PDF's card from 1024 px as a photo's is: its fields ran to the card's border (review of P2-G5a, M-6)", async () => {
    await readOne("scan.pdf", "application/pdf");
    const grid = screen.getByRole("group", { name: "As read from the bill" }).parentElement!.parentElement!;
    expect(grid).toHaveClass("lg:p-5");
    expect(grid.className).not.toMatch(/lg:grid-cols-/);
  });

  it("removes a bill by its own button", async () => {
    await readOne();
    fireEvent.click(screen.getByRole("button", { name: "Remove this bill" }));
    await waitFor(() => expect(screen.queryByText("bill.jpg")).toBeNull());
  });

  it("on a phone opens one line at a time, each other line a row to tap with its weight, rate, GST and taxable", async () => {
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/" ? reading({ line_items: [line(), diamonds] }) : {});
    await readOne();
    const second = screen.getByRole("button", { name: /^Cut & Polished Diamonds/ });
    expect(second).toHaveTextContent("1.829 ct × 40,552.19 · 0.25% · ₹74,169.96");
    expect(screen.getByRole("group", { name: "Line 1" })).toHaveAttribute("data-open", "true");
    expect(screen.getByRole("group", { name: "Line 2" })).toHaveAttribute("data-open", "false");
    // The closed line's boxes are a phone's to open; a wider screen shows them all, as board 1.
    expect(within(screen.getByRole("group", { name: "Line 2" })).getByLabelText("Qty").closest("label")!.parentElement)
      .toHaveClass("hidden", "sm:grid");
    fireEvent.click(second);
    expect(screen.getByRole("group", { name: "Line 2" })).toHaveAttribute("data-open", "true");
    expect(screen.getByRole("group", { name: "Line 1" })).toHaveAttribute("data-open", "false");
    expect(screen.getByRole("button", { name: /^Gold Ornaments 22K/ })).toHaveTextContent("29.197 gms × 8,026.06 · 3%");
  });

  it("says on a closed line's row what it waits for: a GST rate, or the amount the bill shows", async () => {
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/" ? reading({ line_items: [line(),
      { ...diamonds, gst_tax_rate: null }, { ...diamonds, product_name: "Silver", amount: 9500, gst_tax_rate: 0.03 }] }) : {});
    await readOne();
    expect(screen.getByRole("button", { name: /^Cut & Polished Diamonds/ })).toHaveTextContent("Pick its GST");
    expect(screen.getByRole("button", { name: /^Silver/ })).toHaveTextContent("bill shows ₹9,500.00");
  });
});

// jsdom has no PointerEvent: a mouse event with a pointer's id stands in, as a browser's would come.
class TestPointerEvent extends MouseEvent {
  pointerId: number;
  pointerType: string;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? "mouse";
  }
}

describe("the bill's photo, beside the fields and full size (A-31)", () => {
  beforeEach(() => { (window as unknown as { PointerEvent: unknown }).PointerEvent = TestPointerEvent; });
  const besideTheFields = () => screen.getByRole("region", { name: "Bill photo" });
  const frameOf = (box: HTMLElement) => within(box).getByRole("img", { name: "The bill's photo" }).parentElement!;
  const photoIn = (box: HTMLElement) => within(box).getByRole("img", { name: "The bill's photo" });

  it("has its zoom and Open full size in one row over it, and says how to move it", async () => {
    await readOne();
    const box = besideTheFields();
    for (const name of ["Zoom out", "Zoom in", "Open full size"]) expect(within(box).getByRole("button", { name })).toBeInTheDocument();
    expect(within(box).getByText("100%")).toBeInTheDocument();
    expect(within(box).getByText("Drag to move · scroll to zoom · an iPhone photo shows as the server's JPEG of it.")).toBeInTheDocument();
  });

  it("zooms with the wheel and its buttons, and moves by dragging", async () => {
    await readOne();
    const box = besideTheFields();
    fireEvent.wheel(frameOf(box), { deltaY: -100 });
    expect(within(box).getByText("125%")).toBeInTheDocument();
    fireEvent.click(within(box).getByRole("button", { name: "Zoom in" }));
    expect(within(box).getByText("150%")).toBeInTheDocument();
    fireEvent.click(within(box).getByRole("button", { name: "Zoom out" }));
    fireEvent.click(within(box).getByRole("button", { name: "Zoom out" }));
    fireEvent.click(within(box).getByRole("button", { name: "Zoom out" }));
    expect(within(box).getByText("100%")).toBeInTheDocument();
    fireEvent.pointerDown(frameOf(box), { pointerId: 1, clientX: 100, clientY: 100, button: 0 });
    fireEvent.pointerMove(frameOf(box), { pointerId: 1, clientX: 60, clientY: 70 });
    fireEvent.pointerUp(frameOf(box), { pointerId: 1, clientX: 60, clientY: 70 });
    expect(photoIn(box).style.transform).toContain("translate(-40px, -30px)");
  });

  it("zooms by pinching, two fingers drawn apart", async () => {
    await readOne();
    const box = besideTheFields();
    fireEvent.pointerDown(frameOf(box), { pointerId: 1, pointerType: "touch", clientX: 0, clientY: 0 });
    fireEvent.pointerDown(frameOf(box), { pointerId: 2, pointerType: "touch", clientX: 100, clientY: 0 });
    fireEvent.pointerMove(frameOf(box), { pointerId: 2, pointerType: "touch", clientX: 200, clientY: 0 });
    expect(within(box).getByText("200%")).toBeInTheDocument();
  });

  it("zooms the photo full size with the wheel, and opens it again at 100%", async () => {
    await readOne();
    fireEvent.click(screen.getByRole("button", { name: "Open the bill photo full size" }));
    let dialog = await screen.findByRole("dialog");
    fireEvent.wheel(within(dialog).getByRole("img", { name: "The bill's photo" }).parentElement!, { deltaY: -100 });
    expect(within(dialog).getByText("125%")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Back to the bill" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Open the bill photo full size" }));
    dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("100%")).toBeInTheDocument();
  });

  it("opens full size from the thumbnail or its button: titled by the bill, zoomed, and closed back to the bill", async () => {
    await readOne();
    fireEvent.click(within(besideTheFields()).getByRole("button", { name: "Open full size" }));
    let dialog = await screen.findByRole("dialog", { name: "J-28 · JAIPUR BULLION" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Zoom in" }));
    expect(within(dialog).getByText("125%")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Back to the bill" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Open the bill photo full size" }));
    dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close the photo" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Back where it was: the card still open for review.
    expect(screen.getByRole("button", { name: /^Create/ })).toBeInTheDocument();
  });
});

// Board 1's bill: JAIPUR BULLION's J-28 to KIRAN GOLD HOUSE, ₹3,32,804 as printed.
const J28 = [
  line(),
  line({ product_name: "Cut & Polished Diamonds", quantity: 1.829, rate: 40552.19, hsn_code: "710239", gst_tax_rate: 0.0025,
    amount: 74169.96, unit: "ct" }),
  line({ product_name: "Making Charges (Job Work)", quantity: 1, rate: 15661.08, hsn_code: "998892", gst_tax_rate: 0.05,
    amount: 15661.08, unit: "nos" }),
  line({ product_name: "Hallmarking Charges", quantity: 12, rate: 45, hsn_code: "998346", gst_tax_rate: 0.18, amount: 540,
    unit: "pcs" }),
];

describe("the bill's figures, as the server will store them (A-34; review of P2-G1, S2)", () => {
  const readJ28 = (over: Record<string, unknown> = {}, top: Record<string, unknown> = {}) => {
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/"
      ? reading({ line_items: J28, total_amount: 332804, cgst_total: 4047.89, sgst_total: 4047.89, ...over }, top)
      : { data: { invoice_id: 77, invoice_number: "J-28" } });
    return readOne();
  };
  const totals = () => screen.getByRole("group", { name: "Totals" });

  it("shows taxable, CGST and SGST, the total as the bill shows it, and Create purchase, as board 1", async () => {
    await readJ28();
    const t = totals();
    // Each line's tax split as the server splits it, CGST the half rounded up.
    for (const [label, value] of [["Taxable", "₹3,24,707.91"], ["CGST", "₹4,047.90"], ["SGST", "₹4,047.88"],
      ["Total, as the bill shows", "₹3,32,804"]]) {
      // The cell's own text, whole: "₹3,32,804.00" held "₹3,32,804" too (review of P2-G5a, M-13).
      expect(within(t).getByText(label).nextElementSibling!.textContent).toBe(value);
    }
    expect(within(t).queryByText("IGST")).toBeNull();
    expect(screen.getByRole("button", { name: /^Create purchase/ })).toBeInTheDocument();
    // The header says it too, the firm beside it (board 1).
    expect(screen.getByText(/^4 lines · /)).toHaveTextContent("4 lines · bill shows ₹3,32,804 · KIRAN GOLD HOUSE");
  });

  it("books a supplier from another State as IGST", async () => {
    await readJ28({ customer_gst_number: "24AAACG1234A1Z5", cgst_total: 0, sgst_total: 0, igst_total: 8095.78 });
    expect(within(totals()).getByText("IGST").nextElementSibling).toHaveTextContent("₹8,095.78");
    expect(within(totals()).queryByText("CGST")).toBeNull();
  });

  it("rounds a sale to the rupee, as the server stores it, and says Create sale", async () => {
    await readJ28({ total_amount: 0 }, { detected_type: "outward" });
    expect(within(totals()).getByText("Total").nextElementSibling).toHaveTextContent("₹3,32,804");
    expect(screen.getByRole("button", { name: /^Create sale/ })).toBeInTheDocument();
  });

  it("says the bill's own total beside one that differs from it by more than a rupee (A-06)", async () => {
    await readJ28({ total_amount: 330000 });
    expect(within(totals()).getByText("Total").nextElementSibling).toHaveTextContent("₹3,32,803.69");
    expect(within(totals()).getByText("bill shows ₹3,30,000.00")).toBeInTheDocument();
    // Nor does the header say "bill shows" for it (review of P2-G5a, M-13).
    expect(screen.getByText(/^4 lines · /).textContent).toBe("4 lines · ₹3,32,803.69 · KIRAN GOLD HOUSE");
  });

  it("ticks each line whose amount is the bill's, as board 1, and none whose isn't (A-34)", async () => {
    await readJ28({ line_items: [...J28.slice(0, 3), { ...J28[3], amount: 600 }] });
    expect(screen.getAllByRole("img", { name: "As the bill shows" })).toHaveLength(3);
    expect(within(screen.getByRole("group", { name: "Line 4" })).getByText("bill shows ₹600.00")).toBeInTheDocument();
  });

  it("ticks a line whose amount is printed with its tax, and says nothing under it (A-34; review of P2-G5a, M-13)", async () => {
    // ₹2,34,336.87 of gold and its 3%: the bill prints ₹2,41,366.98. Flagged, every line of such a bill said "bill shows".
    await readJ28({ line_items: [line({ amount: 241366.98 })], total_amount: 241366.98, cgst_total: 3515.06, sgst_total: 3515.05 });
    const first = screen.getByRole("group", { name: "Line 1" });
    expect(within(first).getByRole("img", { name: "As the bill shows" })).toBeInTheDocument();
    expect(within(first).queryByText(/^bill shows/)).toBeNull();
  });

  it("carries the total on a phone's create button, as board 2", async () => {
    await readJ28();
    expect(screen.getByRole("button", { name: /^Create purchase/ })).toHaveTextContent("Create purchase · ₹3,32,804");
  });

  it("gives the button and the header the total being booked, its paise too (review of P2-G5a, M-5)", async () => {
    // Printed ₹3,30,000 (a misread): stored at its lines' ₹3,32,803.69, which the button said as ₹3,32,804.
    await readJ28({ total_amount: 330000 });
    expect(screen.getByRole("button", { name: /^Create purchase/ })).toHaveTextContent(/^Create purchase · ₹3,32,803\.69$/);
    expect(screen.getByText(/^4 lines · /)).toHaveTextContent(/^4 lines · ₹3,32,803\.69/);
  });
});

describe("which side of the bill is us (A-04; review of P2-G2, S2, S5, R9, S-b)", () => {
  // Our KIRAN GEMS and AARAV JEWELLERS; a Surat KIRAN GEMS whose GSTIN was read a character off is taken for ours.
  const firms = [{ id: "1", name: "KIRAN GEMS", gst_number: "08KIRAN1234K1ZI" }, { id: "2", name: "AARAV JEWELLERS", gst_number: "08AARAV1234A1ZM" }];
  const interFirm = (firmMatch: Record<string, string>, over: Record<string, unknown> = {}) => {
    data.businesses.items = firms;
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/" ? reading({
      seller_name: "KIRAN GEMS", seller_gst_number: "24KIRAN5678K1Z9", buyer_name: "AARAV JEWELLERS",
      buyer_gst_number: "08AARAV1234A1ZM", customer_name: "AARAV JEWELLERS", customer_gst_number: "08AARAV1234A1ZM",
      customer_state_name: "", ...over,
    }, {
      matched_business: { id: 1, name: "KIRAN GEMS", gst_number: "08KIRAN1234K1ZI" }, detected_type: "outward",
      inter_firm: true, inter_firm_buyer_business: { id: 2, name: "AARAV JEWELLERS", gst_number: "08AARAV1234A1ZM" },
      firm_match: firmMatch,
    }) : { data: { invoice_id: 77, invoice_number: "J-28" } });
    return readOne();
  };

  it("says both sides are us on a bill between our firms", async () => {
    await interFirm({ seller: "gstin", buyer: "gstin" });
    expect(within(screen.getByRole("group", { name: "As read from the bill" })).getAllByText("This one is us")).toHaveLength(2);
  });

  it("takes a bill between our firms apart, the side known by its GSTIN ours and the namesake its party", async () => {
    // R9: KIRAN GEMS was ours by its name alone, its GSTIN misread; AARAV by its GSTIN. AARAV bought from the Surat firm.
    await interFirm({ seller: "name", buyer: "gstin" });
    fireEvent.click(screen.getByRole("button", { name: "Not between our firms" }));
    expect(screen.getByLabelText("Firm")).toHaveValue("2");
    expect(screen.getByLabelText("Firm")).toBeEnabled();
    expect(screen.getByRole("button", { name: "Purchase" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Supplier GSTIN")).toHaveValue("24KIRAN5678K1Z9");
    expect(screen.getByDisplayValue("KIRAN GEMS")).toBeInTheDocument();
    const sides = screen.getByRole("group", { name: "As read from the bill" });
    expect(within(sides).getByText("This one is us").closest("[data-side]")).toHaveAttribute("data-side", "buyer");
    fireEvent.click(screen.getByRole("button", { name: /^Create purchase/ }));
    await waitFor(() => expect(posted()).toMatchObject({ customer_name: "KIRAN GEMS", customer_gst_number: "24KIRAN5678K1Z9" }));
    const sent = server.bodies.at(-1) as FormData;
    expect([sent.get("business_id"), sent.get("type_of_invoice"), sent.get("inter_firm")]).toEqual(["2", "inward", null]);
  });

  it("keeps the seller's firm when both sides were known alike by name, its party the buyer as read", async () => {
    await interFirm({ seller: "name", buyer: "name" }, { customer_address: "Johari Bazaar, Jaipur", customer_pan_number: "AARAV1234A" });
    fireEvent.click(screen.getByRole("button", { name: "Not between our firms" }));
    expect(screen.getByLabelText("Firm")).toHaveValue("1");
    expect(screen.getByRole("button", { name: "Sale" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Buyer GSTIN")).toHaveValue("08AARAV1234A1ZM");
    // The party is the side the details were read for: they stay.
    expect([screen.getByLabelText("Address"), screen.getByLabelText("PAN")].map((box) => (box as HTMLInputElement).value))
      .toEqual(["Johari Bazaar, Jaipur", "AARAV1234A"]);
  });

  it("doesn't offer to take apart a bill both of whose sides were known by their GSTINs (review of P2-G5a, S-2)", async () => {
    // It booked the seller firm's plain sale to the buyer firm with no purchase beside it: a mis-tap cost the buying
    // firm its credit. R9's case is a side known by its name alone.
    await interFirm({ seller: "gstin", buyer: "gstin" });
    expect(screen.queryByRole("button", { name: "Not between our firms" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Swap seller and buyer/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^Create sale and purchase/ })).toBeInTheDocument();
  });

  it("blanks the address, PAN and State the read gave when the party changes sides (review of P2-G5a, S-2)", async () => {
    // They were the buyer's, our AARAV's: the Surat KIRAN GEMS was sent as a supplier with AARAV's PAN and address.
    await interFirm({ seller: "name", buyer: "gstin" }, { customer_address: "M.I. Road, Jaipur (AARAV's)",
      customer_pan_number: "AARAV1234A", customer_state_name: "RAJASTHAN", customer_mobile_number: "9999999997" });
    fireEvent.click(screen.getByRole("button", { name: "Not between our firms" }));
    expect([screen.getByLabelText("Address"), screen.getByLabelText("PAN"), screen.getByLabelText("State")]
      .map((box) => (box as HTMLInputElement).value)).toEqual(["", "", ""]);
    fireEvent.click(screen.getByRole("button", { name: /^Create purchase/ }));
    await waitFor(() => expect(posted()).toMatchObject({ customer_name: "KIRAN GEMS", customer_gst_number: "24KIRAN5678K1Z9",
      customer_address: "", customer_pan_number: "", customer_state_name: "", customer_mobile_number: "" }));
  });

  it("names our side's GSTIN in the no-firm hint as Sale or Purchase is picked: the seller's on a sale (S-b)", async () => {
    // Our name and GSTIN misread on the seller's side; the buyer a Surat dealer.
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/" ? reading({
      seller_name: "A4RAV JEWELERS", seller_gst_number: "08AARAV1234A1Z", buyer_name: "SURAT TRADERS",
      buyer_gst_number: "24AABCS1234A1Z5", recipient_gst_number: "24AABCS1234A1Z5", customer_name: "SURAT TRADERS",
      customer_gst_number: "24AABCS1234A1Z5",
    }, { matched_business: null, detected_type: null }) : {});
    await readOne();
    expect(screen.queryByText(/on invoice doesn't match/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sale" }));
    expect(screen.getByText("GSTIN 08AARAV1234A1Z on invoice doesn't match any of your businesses — pick manually.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Purchase" }));
    expect(screen.getByText("GSTIN 24AABCS1234A1Z5 on invoice doesn't match any of your businesses — pick manually.")).toBeInTheDocument();
    // Picked by hand, the firm is there: the hint goes (review R4's S-4).
    fireEvent.change(screen.getByLabelText("Firm"), { target: { value: "1" } });
    expect(screen.queryByText(/on invoice doesn't match/)).toBeNull();
  });

  it("swaps the sides as read without picking Sale or Purchase while neither side is ours", async () => {
    server.post = (url) => Promise.resolve(url === "ai/invoice/process/"
      ? reading({}, { matched_business: null, detected_type: null }) : {});
    await readOne();
    fireEvent.click(screen.getByRole("button", { name: "Swap seller and buyer" }));
    expect(screen.getByRole("button", { name: "Sale" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Purchase" })).toHaveAttribute("aria-pressed", "false");
    const sides = screen.getByRole("group", { name: "As read from the bill" });
    expect(within(sides).getByText("JAIPUR BULLION").closest("[data-side]")).toHaveAttribute("data-side", "buyer");
  });
});
