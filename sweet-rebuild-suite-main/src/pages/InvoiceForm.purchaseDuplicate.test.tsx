/**
 * A purchase typed on the bill form, for a supplier bill already on file (walkthrough W-2, the page's half;
 * CONTRACT.md §2). It was booked again in five ordinary ways and claimed the credit twice. The server now refuses it
 * with a 409 `duplicate`, as Add Inward Bill's door does; the form shows that refusal as Add Inward Bill shows it, and
 * books it only through the same explicit way on ("Record anyway", override_warnings, the same key). The amber "already
 * exists" line under the number box is on the review too, before Confirm.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderAt } from "@/test/renderRoutes";
import InvoiceForm from "./InvoiceForm";

type Sent = { intentKey?: string; overrideWarnings?: boolean; type?: string };
const { get, create, server } = vi.hoisted(() => {
  const server = { onFile: new Set<string>() };
  const answer = (url: string) => {
    const [path, query = ""] = url.split("?");
    const q = new URLSearchParams(query);
    if (path === "invoices/check_duplicate/") {
      const exists = server.onFile.has(q.get("invoice_number") ?? "");
      return Promise.resolve({ data: { exists, message: exists ? `Invoice #${q.get("invoice_number")} already exists for this business in FY 2026-27 (inward)` : "" } });
    }
    if (path === "invoices/next_invoice_number/") return Promise.resolve({ data: { next_invoice_number: "KGH/2026-27/81" } });
    if (path === "preferences/") return Promise.resolve({ data: { data: { defaultBusinessId: "1" } } });
    return Promise.resolve({ data: [] });
  };
  return { server, get: vi.fn(answer), create: vi.fn() };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create, update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "6", name: "SHAH BULLION", gst_number: "08AABCS1429B1Z5", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold bar 999", hsn: "7108", gstRate: 3, defaultUnit: "gms" }] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn() } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

afterEach(() => { localStorage.clear(); create.mockReset(); get.mockClear(); server.onFile.clear(); });

const DUPLICATE = {
  response: { status: 409, data: {
    error: "duplicate", detail: "An inward bill #DSM/0418 from SHAH BULLION already exists for KIRAN GOLD HOUSE.",
    existing: { id: 485, invoice_number: "DSM/0418", invoice_date: "2026-09-12" },
  } },
};
const numberBox = () => screen.getByLabelText("Invoice Number") as HTMLInputElement;
const pick = (picker: string, text: string) => { fireEvent.click(screen.getByRole("button", { name: picker })); fireEvent.click(screen.getByText(text)); };
const review = () => screen.getByRole("dialog", { name: "Review invoice before saving" });
async function typePurchase() {
  renderAt("/billing/invoice/add", <InvoiceForm mode="create" />);
  await waitFor(() => expect(numberBox().value).toBe("KGH/2026-27/81"));
  fireEvent.change(screen.getByLabelText("Type"), { target: { value: "INWARD" } });
  await waitFor(() => expect(numberBox().value).toBe(""));
  pick("Customer: Search Customer", "SHAH BULLION");
  pick("Product, line 1: Search Product", "Gold bar 999");
  fireEvent.change(screen.getByRole("textbox", { name: "Quantity, line 1" }), { target: { value: "100" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Rate, line 1" }), { target: { value: "7200" } });
  fireEvent.change(numberBox(), { target: { value: "DSM/0418" } });
}
const openReview = async () => {
  fireEvent.click(screen.getAllByRole("button", { name: /Create Invoice/ })[0]);
  return screen.findByRole("dialog", { name: "Review invoice before saving" });
};

describe("a purchase the server calls a duplicate (W-2)", () => {
  it("shows the refusal on the review, as Add Inward Bill does, with the bill on file to open, and books nothing", async () => {
    create.mockRejectedValueOnce(DUPLICATE);
    await typePurchase();
    await openReview();
    fireEvent.click(within(review()).getByRole("button", { name: "Confirm & Save" }));
    expect(await within(review()).findByText("An inward bill #DSM/0418 from SHAH BULLION already exists for KIRAN GOLD HOUSE.")).toBeInTheDocument();
    expect(within(review()).getByText(/Saving will record a second copy/)).toBeInTheDocument();
    expect(within(review()).getByRole("link", { name: /Open bill DSM\/0418/ })).toHaveAttribute("href", "/billing/inward-bills/485");
    // The only way on is the explicit one; Save & next bill doesn't record it by the way.
    expect(within(review()).queryByRole("button", { name: "Confirm & Save" })).toBeNull();
    expect(within(review()).queryByRole("button", { name: "Save & next bill" })).toBeNull();
    expect(within(review()).getByRole("button", { name: "Record anyway" })).toBeEnabled();
    expect(create).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/^Landed on/)).toBeNull();
  }, 30000);

  it("records it on Record anyway, with override_warnings and the same key", async () => {
    create.mockRejectedValueOnce(DUPLICATE).mockResolvedValueOnce({ id: 486, invoice_number: "DSM/0418" });
    await typePurchase();
    await openReview();
    fireEvent.click(within(review()).getByRole("button", { name: "Confirm & Save" }));
    fireEvent.click(await within(review()).findByRole("button", { name: "Record anyway" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    const [first, second] = create.mock.calls.map(([sent]) => sent as Sent);
    expect(first.overrideWarnings).toBeFalsy();
    expect(second.overrideWarnings).toBe(true);
    expect(second.intentKey).toBe(first.intentKey);
    expect(await screen.findByText("Landed on /billing/invoice/list")).toBeInTheDocument();
  }, 30000);

  it("asks again after Go back: the refusal isn't carried into the next review", async () => {
    create.mockRejectedValue(DUPLICATE);
    await typePurchase();
    await openReview();
    fireEvent.click(within(review()).getByRole("button", { name: "Confirm & Save" }));
    await within(review()).findByRole("button", { name: "Record anyway" });
    fireEvent.click(within(review()).getAllByRole("button", { name: "Go back" })[0]);
    await openReview();
    expect(within(review()).getByRole("button", { name: "Confirm & Save" })).toBeInTheDocument();
    fireEvent.click(within(review()).getByRole("button", { name: "Confirm & Save" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect((create.mock.calls[1][0] as Sent).overrideWarnings).toBeFalsy();
  }, 30000);
});

describe("the amber \"already exists\" line (W-2)", () => {
  it("is on the review, before Confirm, as it is under the number box", async () => {
    server.onFile.add("DSM/0418");
    await typePurchase();
    const words = "Invoice #DSM/0418 already exists for this business in FY 2026-27 (inward)";
    await waitFor(() => expect(screen.getByText(words)).toBeInTheDocument());
    const sheet = await openReview();
    expect(within(sheet).getByText(words)).toBeInTheDocument();
  }, 30000);

  it("isn't on the review when the number is free", async () => {
    await typePurchase();
    await new Promise((r) => setTimeout(r, 600));
    const sheet = await openReview();
    expect(within(sheet).queryByText(/already exists/)).toBeNull();
  }, 30000);
});
