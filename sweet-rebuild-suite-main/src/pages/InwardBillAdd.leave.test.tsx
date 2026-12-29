/**
 * Add Inward Bill asks before a typed purchase is left (breaker walkthrough W-6), as every other form has since B-03: a
 * purchase typed in full was gone with no question after the phone's tab bar, Back, Cancel or a refresh, and in Easy
 * this page is the only way to enter one. It asks, and keeps no copy on the device (the lane's ruling): a device copy
 * outliving its save is the root of W-1's double bookings, and the paper bill is still in hand.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { Link, Outlet } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InwardBillAdd from "./InwardBillAdd";
import { renderRoutes } from "@/test/renderRoutes";

const { extract, save, toast } = vi.hoisted(() => ({
  extract: vi.fn(),
  toast: vi.fn(),
  save: vi.fn(async (_fd: FormData) => ({ id: 9, invoice_number: "P-15" })),
}));

vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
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
  save.mockClear();
  toast.mockClear();
});

/** The page under the app's shell, its tab bar a link, opened from the register: Back goes to the register. */
function opened() {
  const Shell = () => <><nav><Link to="/billing/dashboard">Tab bar: Home</Link></nav><Outlet /></>;
  const view = renderRoutes([{ element: <Shell />, children: [
    { path: "/billing/inward-bills", element: <p>The register</p> },
    { path: "/billing/inward-bills/add", element: <InwardBillAdd /> },
    { path: "/billing/inward-bills/:id", element: <p>The bill on file</p> },
    { path: "/billing/dashboard", element: <p>Home</p> },
  ] }], ["/billing/inward-bills", "/billing/inward-bills/add"], 1);
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: "KIRAN GOLD HOUSE" }));
  return view;
}
const field = (label: string) => screen.getByText(label).parentElement!.querySelector("input")!;
const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } });
const byHand = () => fireEvent.click(screen.getByRole("button", { name: /Enter details manually/ }));
/** A purchase typed in full. */
function typed() {
  byHand();
  type(field("Supplier GSTIN"), "08BBBBB0000B1Z5");
  type(field("Invoice #"), "P-15");
  type(document.querySelector('input[type="date"]')!, "2026-10-20");
  type(screen.getByPlaceholderText("Qty"), "10");
  type(screen.getByPlaceholderText("Rate"), "7622");
  type(screen.getByLabelText("GST rate"), "3");
}
const question = () => screen.queryByRole("dialog", { name: "Unsaved changes" });
const unload = () => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};

describe("Add Inward Bill asks before a typed purchase is left (W-6)", () => {
  it("Cancel asks, and Stay keeps the typing", async () => {
    opened();
    typed();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByText("You have unsaved changes that will be lost.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    await waitFor(() => expect(question()).toBeNull());
    expect(screen.queryByText("The register")).toBeNull();
    expect(field("Invoice #")).toHaveValue("P-15");
    expect(screen.getByPlaceholderText("Rate")).toHaveValue("7622");
  });

  it("the tab bar asks, and Leave Page goes", async () => {
    opened();
    typed();
    fireEvent.click(screen.getByRole("link", { name: "Tab bar: Home" }));
    expect(await screen.findByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Leave Page" }));
    expect(await screen.findByText("Home")).toBeInTheDocument();
  });

  it("Back asks, the page's own arrow and the browser's", async () => {
    const { router } = opened();
    typed();
    fireEvent.click(screen.getAllByRole("button").find((b) => b.querySelector(".lucide-arrow-left"))!);
    expect(await screen.findByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    await waitFor(() => expect(question()).toBeNull());
    void router.navigate(-1);
    expect(await screen.findByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Leave Page" }));
    expect(await screen.findByText("The register")).toBeInTheDocument();
  });

  it("a refresh or a closed tab gets the browser's own question", () => {
    opened();
    byHand();
    expect(unload()).toBe(false);
    type(field("Invoice #"), "P-15");
    expect(unload()).toBe(true);
  });

  it("a photo's read on the form asks too", async () => {
    extract.mockResolvedValueOnce({
      supplier: { name: "JAIPUR BULLION", gstin: "08BBBBB0000B1Z5", address: "", pan: "", mobile: "" },
      invoice_number: "J-9", invoice_date: "2026-10-02", tax_type: "cgst_sgst", total_amount: null,
      line_items: [{ product_name: "Gold Bar 999", hsn_code: "7108", quantity: 10, rate: 15000, gst_tax_rate: 0.03, unit: "gms" }],
      warnings: { gstin_mismatch: false, duplicate: false, extraction_failed: false },
    });
    const { container } = opened();
    fireEvent.change(container.querySelector('input[type="file"]')!,
      { target: { files: [new File(["jpeg"], "bill.jpg", { type: "image/jpeg" })] } });
    await screen.findByDisplayValue("J-9");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("dialog", { name: "Unsaved changes" })).toBeInTheDocument();
  });

  it("an untouched form leaves without asking", async () => {
    opened();
    byHand();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("The register")).toBeInTheDocument();
    expect(question()).toBeNull();
  });

  it("a saved purchase leaves for its bill without asking", async () => {
    opened();
    typed();
    fireEvent.click(screen.getByRole("button", { name: /Save inward bill/ }));
    expect(await screen.findByText("The bill on file")).toBeInTheDocument();
    expect(save).toHaveBeenCalledTimes(1);
    expect(question()).toBeNull();
  });
});

describe("a sign-in that ends on Add Inward Bill (review R2-2, W-10)", () => {
  // The sign-in page says the changes weren't saved when the page holds `[data-unsaved]`. Only a stopped Save said so
  // here: a lookup's 401 while a purchase was typed went to an empty sign-in page, and the purchase was gone.
  const marked = () => document.querySelector('[data-shortcuts="off"][data-unsaved]');

  it("marks the page while a purchase is typed on it, and not before", () => {
    opened();
    byHand();
    expect(marked()).toBeNull();
    type(field("Supplier GSTIN"), "08BBBBB0000B1Z5");
    expect(marked()).not.toBeNull();
  });

  it("drops the mark once the typing is cleared", () => {
    opened();
    byHand();
    type(field("Invoice #"), "P-15");
    expect(marked()).not.toBeNull();
    type(field("Invoice #"), "");
    expect(marked()).toBeNull();
  });
});
