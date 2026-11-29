/**
 * A delivery challan is the bill form (the features lane, brief A §1): titled as a challan, numbered from the firm's
 * DC series (a paper challan's typed number stands), with no Type or Payment box, its own review, and saved to the
 * challan endpoint. It is in no return, so it never touches the bills' number check, month locks or local autosave.
 */
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";
import { renderAt } from "@/test/renderRoutes";

const { get, post, patch, create, toast } = vi.hoisted(() => {
  const line = (id: number, state: string, extra = {}) => ({
    id, product_name: "Gold Ornaments 22K", hsn_code: "711319", unit: "gms", gst_tax_rate: "0.0300", quantity: "10.000",
    rate: "6000.000", cgst: "900.000", sgst: "900.000", igst: "0.000", amount: "61800.000", taxable: "60000.00", position: 0,
    state, invoice: null, invoice_number: "", invoice_date: null, returned_on: null, ...extra,
  });
  const challan = (id: number, lines: unknown[]) => ({
    id, business: 1, business_name: "KIRAN GOLD HOUSE", customer: 5, party_name: "LOCAL BUYER", party_address: "",
    party_gstin: "", party_state: "RAJASTHAN", place_of_supply: "08", challan_number: "DC/2026-27/14",
    challan_date: "2026-11-18", note: "", lines, pieces: 1, with_buyer: 1, value: "60000.00", value_with_buyer: "60000.00",
    status: "open", due_date: "2027-05-18", created_by_name: "Kiran", created_at: "", updated_at: "",
  });
  return {
    toast: vi.fn(),
    create: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    get: vi.fn((url: string) => {
      const [path, query = ""] = url.split("?");
      const q = new URLSearchParams(query);
      if (path === "delivery-challans/next_number/") {
        const n = q.get("business_id") === "2" ? "DC/2026-27/3" : q.get("date") === "2026-03-15" ? "DC/2025-26/40" : "DC/2026-27/15";
        return Promise.resolve({ data: { next_number: n } });
      }
      if (path === "delivery-challans/12/") return Promise.resolve({ data: challan(12, [line(101, "with_buyer")]) });
      if (path === "delivery-challans/13/") return Promise.resolve({ data: challan(13, [line(102, "billed", { invoice: 40 })]) });
      if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
      return Promise.resolve({ data: [] });
    }),
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update: vi.fn() }),
  useBusinesses: () => ({ items: [
    { id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" },
    { id: "2", name: "SHREE JEWELLERS", gst_number: "08ABCDE1234F1Z5", state_name: "RAJASTHAN" },
  ] }),
  useCustomers: () => ({ items: [
    { id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" },
    { id: "6", name: "MEHTA JEWELS", gst_number: "27AAACM1234A1Z5", state_name: "MAHARASHTRA" },
  ] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post, patch, put: vi.fn(), delete: vi.fn() } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

afterEach(() => {
  localStorage.clear();
  get.mockClear();
  post.mockReset();
  patch.mockReset();
  create.mockReset();
  toast.mockClear();
});

const renderNew = () => renderAt("/billing/challan/new", <InvoiceForm mode="create" kind="challan" />);
const renderEdit = (id: number) => renderAt("/billing/challan/edit/:id", <InvoiceForm mode="edit" kind="challan" />, `/billing/challan/edit/${id}`);
const numberBox = () => screen.getByLabelText("Challan no.") as HTMLInputElement;
const dateBox = () => screen.getByLabelText("Date") as HTMLInputElement;
const asked = (path: string) => get.mock.calls.map(([url]) => String(url)).filter((url) => url.split("?")[0] === path);

function fillLine() {
  fireEvent.click(screen.getByRole("button", { name: "Customer: Search Customer" }));
  fireEvent.click(screen.getByText("LOCAL BUYER"));
  fireEvent.click(screen.getByRole("button", { name: "Product, line 1: Search Product" }));
  fireEvent.click(screen.getByText("Gold Ornaments 22K"));
  fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "10" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "6000" } });
}

describe("a new delivery challan on the bill form", () => {
  it("is titled as one, and its number reads Challan no., from the firm's DC series for the date", async () => {
    renderNew();
    expect(await screen.findByRole("heading", { name: "New delivery challan" })).toBeInTheDocument();
    await waitFor(() => expect(numberBox()).toHaveValue("DC/2026-27/15"));
    fireEvent.change(dateBox(), { target: { value: "2026-03-15" } });
    await waitFor(() => expect(numberBox()).toHaveValue("DC/2025-26/40"));
    fireEvent.click(screen.getByRole("button", { name: "Business: KIRAN GOLD HOUSE" }));
    fireEvent.click(screen.getByText("SHREE JEWELLERS"));
    await waitFor(() => expect(numberBox()).toHaveValue("DC/2026-27/3"));
    expect(asked("delivery-challans/next_number/").at(-1)).toContain("business_id=2");
    expect(asked("invoices/next_invoice_number/")).toEqual([]);
  });

  it("keeps a paper challan's typed number and past date", async () => {
    renderNew();
    await waitFor(() => expect(numberBox()).toHaveValue("DC/2026-27/15"));
    fireEvent.change(numberBox(), { target: { value: "118" } });
    fireEvent.change(dateBox(), { target: { value: "2026-03-15" } });
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(numberBox()).toHaveValue("118");
  });

  it("has no Type or Payment box, keeps the place of supply, and checks no bill number or filed month", async () => {
    renderNew();
    await waitFor(() => expect(numberBox()).toHaveValue("DC/2026-27/15"));
    expect(screen.queryByLabelText("Type")).toBeNull();
    expect(screen.queryByLabelText("Payment")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Customer: Search Customer" }));
    fireEvent.click(screen.getByText("MEHTA JEWELS"));
    expect(await screen.findByText("Place of supply", { selector: "legend" })).toBeInTheDocument();
    await act(() => new Promise((r) => setTimeout(r, 600)));
    expect([asked("invoices/check_duplicate/"), asked("filed-periods/")]).toEqual([[], []]);
  });

  it("reviews as a challan, saves to the challan endpoint with the form's lines, and opens the challan", async () => {
    post.mockResolvedValue({ data: { id: 31 } });
    renderNew();
    await waitFor(() => expect(numberBox()).toHaveValue("DC/2026-27/15"));
    fillLine();
    fireEvent.change(screen.getByRole("textbox", { name: "Note (courier, AWB)" }), { target: { value: " AWB 7741 2208 " } });
    fireEvent.click(screen.getByRole("button", { name: /Create challan/ }));
    const review = await screen.findByRole("dialog", { name: "Review challan before saving" });
    expect(review).toHaveTextContent("Review challan");
    expect(review).toHaveTextContent("Not a bill: nothing here is in the returns or the sales figures until it is billed.");
    expect(review).not.toHaveTextContent("Payment");
    expect(screen.queryByRole("button", { name: "Save & next bill" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Confirm & Save/ }));
    expect(await screen.findByText("Landed on /billing/challan/31")).toBeInTheDocument();
    // With the form's key (W-8) and the bills' time limit (W-7).
    expect(post).toHaveBeenCalledWith("delivery-challans/", {
      business: "1", customer: "5", challan_number: "DC/2026-27/15", challan_date: expect.any(String), place_of_supply: "08",
      note: "AWB 7741 2208", lines: [{ product_name: "Gold Ornaments 22K", hsn_code: "711319", gst_tax_rate: 0.03, quantity: 10, rate: 6000, unit: "gms",
        cgst: 900, sgst: 900, igst: 0, amount: 61800 }],
      intent_key: expect.stringMatching(/^[0-9a-f-]{36}$/),
    }, { timeout: 45000 });
    expect(create).not.toHaveBeenCalled();
  });

  it("shows a duplicate number's 409 as the server words it, and stays", async () => {
    const detail = "A challan with this number already exists for this firm in the same financial year.";
    post.mockRejectedValue({ response: { status: 409, data: { error: "duplicate_challan_number", detail } } });
    renderNew();
    await waitFor(() => expect(numberBox()).toHaveValue("DC/2026-27/15"));
    fillLine();
    fireEvent.click(screen.getByRole("button", { name: /Create challan/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: detail, variant: "destructive" })));
    expect(screen.queryByText(/Landed on/)).toBeNull();
    expect(numberBox()).toHaveValue("DC/2026-27/15");
  });

  it("never reads or writes the bills' local autosave", async () => {
    const billsOwn = JSON.stringify({ form: { businessId: "1", customerId: "5" }, items: [] });
    localStorage.setItem("gst_invoice_draft", billsOwn);
    renderNew();
    await waitFor(() => expect(numberBox()).toHaveValue("DC/2026-27/15"));
    expect(screen.queryByText(/You have an unsaved draft/)).toBeNull();
    fillLine();
    window.dispatchEvent(new Event("pagehide"));
    expect(localStorage.getItem("gst_invoice_draft")).toBe(billsOwn);
  });

  it("asks before leaving with unsaved changes, as a bill does", async () => {
    renderNew();
    await waitFor(() => expect(numberBox()).toHaveValue("DC/2026-27/15"));
    fireEvent.change(numberBox(), { target: { value: "118" } });
    fireEvent.click(screen.getByRole("button", { name: /^Cancel$/ }));
    expect(await screen.findByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
  });
});

describe("editing a delivery challan", () => {
  it("loads it, and saves it back to the challan", async () => {
    patch.mockResolvedValue({ data: { id: 12 } });
    renderEdit(12);
    expect(await screen.findByRole("heading", { name: "Edit delivery challan" })).toBeInTheDocument();
    await waitFor(() => expect(numberBox()).toHaveValue("DC/2026-27/14"));
    expect(dateBox()).toHaveValue("2026-11-18");
    expect(screen.getByRole("button", { name: "Product, line 1: Gold Ornaments 22K" })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: /Update challan/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Confirm & Save/ }));
    expect(await screen.findByText("Landed on /billing/challan/12")).toBeInTheDocument();
    expect(patch).toHaveBeenCalledWith("delivery-challans/12/", expect.objectContaining({
      challan_number: "DC/2026-27/14", challan_date: "2026-11-18", note: "",
      lines: [expect.objectContaining({ product_name: "Gold Ornaments 22K", quantity: 8, rate: 6000 })],
    }), { timeout: 45000 });
    // A challan's line ids are no bill's: nothing names a stored bill line.
    expect(patch.mock.calls[0][1].lines[0]).not.toHaveProperty("stored_line_id");
    expect(asked("invoices/12/")).toEqual([]);
  });

  it("won't open one with a piece billed or back, and links back to it", async () => {
    renderEdit(13);
    expect(await screen.findByText("This challan can't be changed: a piece is billed or came back.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to the challan" })).toHaveAttribute("href", "/billing/challan/13");
    expect(screen.queryByLabelText("Challan no.")).toBeNull();
  });
});
