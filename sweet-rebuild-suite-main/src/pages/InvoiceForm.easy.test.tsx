/**
 * The Easy bill form has no Type box for a sale (B-33): an Easy bill is a sale, and purchases are kept on Inward
 * Bills. It offered "Inward (Purchase)" on every bill. Expert keeps the box, on a phone and on a desktop.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderAt, renderRoutes } from "@/test/renderRoutes";

const { device, switches, PURCHASE } = vi.hoisted(() => ({
  device: { phone: true, mode: "easy" as "easy" | "expert" },
  // The header's Easy/Expert switch, pressed with the form open: AppLayout keeps the same page mounted.
  switches: new Set<() => void>(),
  PURCHASE: {
    id: 9, business: 1, customer: 6, invoice_number: "DSM/0418", invoice_date: "2026-09-12", type_of_invoice: "inward",
    payment_mode: "bank", is_igst_applicable: false, financial_year: "2026-27", customer_name: "SHAH BULLION",
    business_name: "KIRAN GOLD HOUSE", round_off: "-0.480",
    line_items: [{ id: 7, product_name: "Gold bar 999", hsn_code: "7108", gst_tax_rate: "0.0300", quantity: "100.000",
      rate: "7200.000", amount: "741600.480", cgst: "10800.000", sgst: "10800.000", igst: "0.000", unit: "gms" }],
  },
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => device.phone }));
vi.mock("@/contexts/MobileModeContext", async () => {
  const React = await import("react");
  const subscribe = (l: () => void) => { switches.add(l); return () => { switches.delete(l); }; };
  return { useMobileMode: () => ({ mobileMode: React.useSyncExternalStore(subscribe, () => device.mode), setMobileMode: vi.fn() }) };
});
vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create: vi.fn(), update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "6", name: "SHAH BULLION", gst_number: "08AABCS1429B1Z5", state_name: "RAJASTHAN" }] }),
  useProducts: () => ({ items: [] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: {
  get: vi.fn((url: string) => Promise.resolve({ data: url === "invoices/9/" ? PURCHASE
    : url.startsWith("invoices/check_duplicate") ? { exists: false } : [] })), post: vi.fn(),
} }));

import InvoiceForm from "./InvoiceForm";

afterEach(() => Object.assign(device, { phone: true, mode: "easy" }));

const open = () => renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, "/billing/invoice/add");
const typeBox = () => screen.queryByDisplayValue("Outward (Sales)");

describe("the bill form's Type box (B-33)", () => {
  it("isn't on an Easy sale", () => {
    open();
    expect(screen.getByText("Invoice Number")).toBeInTheDocument();
    expect(typeBox()).toBeNull();
    expect(screen.queryByText("Type", { selector: "label" })).toBeNull();
  });

  it("stays in Expert on a phone", () => {
    device.mode = "expert";
    open();
    expect(typeBox()).toBeInTheDocument();
  });

  it("stays on a desktop", () => {
    device.phone = false;
    open();
    expect(typeBox()).toBeInTheDocument();
  });

  it("stays on a purchase opened in Easy mode, which still says it is one (round-2 review S-2, C4)", async () => {
    renderRoutes([{ path: "/billing/invoice/edit/:id", element: <InvoiceForm mode="edit" /> }], ["/billing/invoice/edit/9"]);
    await waitFor(() => expect(screen.getByDisplayValue("DSM/0418")).toBeInTheDocument());
    expect(screen.getByDisplayValue("Inward (Purchase)")).toBeInTheDocument();
    expect(screen.getByText("Type", { selector: "label" })).toBeInTheDocument();
  });

  // Decided by the Type picked, a slip to Outward took the box away at once: nothing then said the bill was a sale, and
  // only Cancel or Expert put it back (review of B-33, M2).
  const openPurchase = async () => {
    renderRoutes([{ path: "/billing/invoice/edit/:id", element: <InvoiceForm mode="edit" /> }], ["/billing/invoice/edit/9"]);
    await waitFor(() => expect(screen.getByDisplayValue("DSM/0418")).toBeInTheDocument());
  };
  const review = async () => {
    fireEvent.click(screen.getAllByRole("button", { name: /Update/ })[0]);
    return screen.findByRole("dialog", { name: /Review invoice/ });
  };

  it("stays on an Easy purchase set to Outward, so it can be set back", async () => {
    await openPurchase();
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "OUTWARD" } });
    expect(screen.getByLabelText("Type")).toHaveValue("OUTWARD");
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "INWARD" } });
    expect(screen.getByDisplayValue("Inward (Purchase)")).toBeInTheDocument();
  });

  it("is named in the review: a purchase as one, and as a sale once Outward is picked", async () => {
    await openPurchase();
    const asOpened = await review();
    expect(within(asOpened).getByText("Purchase · DSM/0418 · SHAH BULLION · KIRAN GOLD HOUSE")).toBeInTheDocument();
    fireEvent.click(within(asOpened).getAllByRole("button", { name: "Go back" })[0]);
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "OUTWARD" } });
    expect(within(await review()).getByText(/^Sale · DSM\/0418 · /)).toBeInTheDocument();
  });

  // Decided by the bill as opened alone, a sale set to Inward in Expert lost its box at the switch to Easy, and saved as
  // a purchase that Easy couldn't set back (review "wave", W5).
  it("stays on a sale set to Inward in Expert when the switch goes to Easy, so it can be set back", () => {
    device.mode = "expert";
    open();
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "INWARD" } });
    act(() => { device.mode = "easy"; switches.forEach((l) => l()); });
    expect(screen.getByLabelText("Type")).toHaveValue("INWARD");
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "OUTWARD" } });
    // A sale again, as an Easy bill is: no box.
    expect(typeBox()).toBeNull();
  });
});
