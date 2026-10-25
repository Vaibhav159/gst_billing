/**
 * The firm's GSTIN and bank account are the admin's and the owner's (D-16, decided 25 Oct): an editor changed the
 * account number printed on every sales bill, where customers' payments go. The form shows an editor them as they
 * are; the server refuses a change.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { afterEach, describe, expect, it, vi } from "vitest";
import BusinessForm from "./BusinessForm";

// The data hooks hold what they fetched in state, so the stand-ins hand back the same objects on every render: a new
// firm each render set the form again, and again.
const { perm, firm, update } = vi.hoisted(() => ({
  update: vi.fn().mockResolvedValue({}),
  perm: { isAdmin: false },
  firm: { item: {
    id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN", address: "Jaipur",
    bank_name: "HDFC BANK", bank_account_number: "50100123456789", bank_ifsc_code: "HDFC0001234", bank_branch_name: "MAIN",
  } },
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ ...perm, canDelete: perm.isAdmin }) }));
vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ create: vi.fn(), update }),
  useBusiness: () => firm,
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })) } }));

afterEach(() => { perm.isAdmin = false; });

const open = async () => {
  renderAt("/billing/business/edit/:id", <BusinessForm />, "/billing/business/edit/1");
  return screen.findByDisplayValue("08AAGPL3375F1ZO");
};

describe("the firm form's GSTIN and bank (D-16)", () => {
  it("shows an editor them as they are, and says who may change them", async () => {
    expect(await open()).toHaveAttribute("readonly");
    for (const value of ["50100123456789", "HDFC0001234", "HDFC BANK", "MAIN"]) expect(screen.getByDisplayValue(value)).toHaveAttribute("readonly");
    expect(screen.getByDisplayValue("Jaipur")).not.toHaveAttribute("readonly");
    expect(screen.getAllByText("Only an admin can change this.").length).toBeGreaterThan(0);
    // Each field named by its label and described by its note, for a screen reader (review of G7).
    expect(screen.getByLabelText(/GST Number/)).toHaveAccessibleDescription(/Only an admin can change this\./);
    expect(screen.getByLabelText(/Account Number/)).toHaveAccessibleDescription("Only an admin can change this.");
  });

  it("lets an admin change them", async () => {
    perm.isAdmin = true;
    expect(await open()).not.toHaveAttribute("readonly");
    expect(screen.queryByText("Only an admin can change this.")).toBeNull();
  });
});

describe("an editor saving a firm whose locked details need an admin (review of G7)", () => {
  it("isn't stopped by a GSTIN or IFSC they can't change", async () => {
    const was = { ...firm.item };
    Object.assign(firm.item, { gst_number: "NA", bank_ifsc_code: "hdfc1" });
    try {
      renderAt("/billing/business/edit/:id", <BusinessForm />, "/billing/business/edit/1");
      fireEvent.change(await screen.findByDisplayValue("Jaipur"), { target: { value: "Udaipur" } });
      fireEvent.click(screen.getByRole("button", { name: /Update Business/ }));
      await waitFor(() => expect(update).toHaveBeenCalled());
      expect(update.mock.calls[0][1]).toEqual(expect.objectContaining({ address: "Udaipur" }));
    } finally {
      Object.assign(firm.item, was);
    }
  });
});
