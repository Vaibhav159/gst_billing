/**
 * A purchase's own page lets it be put right there (C-24): it had only Back and "Download original", while the same
 * bill's sales-style page had Edit and Delete. Edit opens the form the bill page's Edit opens; Delete asks first, a
 * filed month still refuses, and it's an admin's, as on the bill page. The lines say their GST rate, and that the
 * amount includes the GST.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import InwardBillDetail from "./InwardBillDetail";
import { renderRoutes } from "@/test/renderRoutes";

const { bill, perm, phone, remove, toast } = vi.hoisted(() => ({
  bill: {
    id: 447, invoice_number: "DSM/25-26/0418", invoice_date: "2026-09-12", total_amount: "741600.000", round_off: "0.000",
    business: 1, business_name: "KIRAN GOLD HOUSE", business_gstin: "08AAGPL3375F1ZO", customer: 3,
    supplier: { id: 3, name: "SHAH BULLION", gst_number: "08BBBBB0000B1Z5", state_name: "RAJASTHAN" },
    taxable: "720000.00", cgst: "10800.00", sgst: "10800.00", igst: "0.00", is_igst_applicable: false,
    has_file: false, source_preview_url: null, source_file_url: null, created_at: "",
    line_items: [{ id: 1, product_name: "Gold bar 999", hsn_code: "7108", quantity: "100.000", rate: "7200.00",
      cgst: "10800.00", sgst: "10800.00", igst: "0.00", amount: "741600.00", unit: "gms", gst_tax_rate: "0.0300" }],
  },
  perm: { canEdit: false, canDelete: false },
  phone: { on: false },
  remove: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("@/hooks/useInwardBills", () => ({ useInwardBill: () => ({ bill, loading: false, error: null }) }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perm }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/utils/api", () => ({ default: { delete: remove } }));

afterEach(() => {
  Object.assign(perm, { canEdit: false, canDelete: false });
  phone.on = false;
  remove.mockReset();
  toast.mockReset();
});

const open = () => renderRoutes([
  { path: "/billing/inward-bills/:id", element: <InwardBillDetail /> },
  { path: "/billing/inward-bills", element: <p>The register</p> },
], ["/billing/inward-bills/447"]);
const editor = () => Object.assign(perm, { canEdit: true, canDelete: false });
const admin = () => Object.assign(perm, { canEdit: true, canDelete: true });

describe("a purchase's own page (C-24)", () => {
  it("offers an editor Edit, to the form the bill page's Edit opens, and no Delete", () => {
    editor();
    open();
    expect(screen.getByRole("link", { name: /Edit/ })).toHaveAttribute("href", "/billing/invoice/edit/447");
    expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
  });

  // Save and Cancel come back here (review S-6): the form is told where it was opened from.
  it("opens the form saying it came from this page", async () => {
    editor();
    const Form = () => <p>{(useLocation().state as { fromPurchase?: boolean } | null)?.fromPurchase ? "FROM THE PURCHASE" : "FROM ELSEWHERE"}</p>;
    renderRoutes([
      { path: "/billing/inward-bills/:id", element: <InwardBillDetail /> },
      { path: "/billing/invoice/edit/:id", element: <Form /> },
    ], ["/billing/inward-bills/447"]);
    fireEvent.click(screen.getByRole("link", { name: /Edit/ }));
    expect(await screen.findByText("FROM THE PURCHASE")).toBeInTheDocument();
  });

  it("offers a viewer neither", () => {
    open();
    expect(screen.queryByRole("link", { name: /Edit/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
  });

  it("lets an admin delete it, after asking, and goes back to the register", async () => {
    admin();
    remove.mockResolvedValue({});
    open();
    fireEvent.click(screen.getByRole("button", { name: /Delete/ }));
    const ask = await screen.findByRole("alertdialog");
    expect(ask).toHaveTextContent("KIRAN GOLD HOUSE · DSM/25-26/0418");
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("invoices/447/"));
    expect(await screen.findByText("The register")).toBeInTheDocument();
  });

  it("says why when a filed month refuses the delete, and stays", async () => {
    admin();
    remove.mockRejectedValue({ response: { status: 400, data: { error: "September 2026 is filed: unlock it first." } } });
    open();
    fireEvent.click(screen.getByRole("button", { name: /Delete/ }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringContaining("September 2026 is filed"), variant: "destructive",
    })));
    expect(screen.queryByText("The register")).toBeNull();
    expect(screen.getByRole("heading", { name: "#DSM/25-26/0418" })).toBeInTheDocument();
  });

  it("shows each line's GST rate, and says the amount includes the GST", () => {
    open();
    const headings = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(headings).toEqual(["Item", "HSN", "Qty", "Rate", "GST %", "Amount (incl. GST)"]);
    const line = screen.getAllByRole("row")[1];
    expect(within(line).getAllByRole("cell").map((c) => c.textContent)).toEqual(
      ["Gold bar 999", "7108", "100 gms", "₹7,200.00", "3%", "₹7,41,600.00"]);
  });

  it("on a phone, the same: the actions, the rate and the amount's GST", () => {
    admin();
    phone.on = true;
    open();
    expect(screen.getByRole("link", { name: /Edit/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Delete/ })).toBeInTheDocument();
    expect(screen.getByText(/GST 3%/)).toBeInTheDocument();
    expect(screen.getByText("incl. GST")).toBeInTheDocument();
  });
});
