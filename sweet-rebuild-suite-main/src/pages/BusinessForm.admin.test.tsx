/**
 * The firm's GSTIN and bank account are the admin's and the owner's (D-16, decided 25 Oct): an editor changed the
 * account number printed on every sales bill, where customers' payments go. So are the name, address and signature
 * every bill prints (decided 26 Oct). The form shows an editor them as they are; the server refuses a change.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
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
    pan_number: "AAGPL3375F", email: "shop@kiran.example", mobile_number: "",
  } },
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ ...perm, canDelete: perm.isAdmin }) }));
vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ create: vi.fn(), update }),
  useBusiness: () => firm,
}));
const { get } = vi.hoisted(() => ({
  get: vi.fn<(url: string) => Promise<{ data: Record<string, unknown> }>>(() => Promise.resolve({ data: {} })),
}));
vi.mock("@/utils/api", () => ({ default: { get } }));

afterEach(() => { perm.isAdmin = false; });

const open = async () => {
  renderAt("/billing/business/edit/:id", <BusinessForm />, "/billing/business/edit/1");
  return screen.findByDisplayValue("08AAGPL3375F1ZO");
};

describe("the firm form's GSTIN and bank (D-16)", () => {
  it("shows an editor them as they are, and says who may change them", async () => {
    expect(await open()).toHaveAttribute("readonly");
    for (const value of ["50100123456789", "HDFC0001234", "HDFC BANK", "MAIN", "KIRAN GOLD HOUSE", "Jaipur", "AAGPL3375F", "shop@kiran.example"]) {
      expect(screen.getByDisplayValue(value)).toHaveAttribute("readonly");
    }
    expect(screen.getByLabelText(/Mobile Number/)).not.toHaveAttribute("readonly");
    expect(screen.getAllByText("Only an admin can change this.").length).toBeGreaterThan(0);
    // Each field named by its label and described by its note, for a screen reader (review of G7).
    expect(screen.getByLabelText(/GST Number/)).toHaveAccessibleDescription(/Only an admin can change this\./);
    expect(screen.getByLabelText(/Account Number/)).toHaveAccessibleDescription("Only an admin can change this.");
    expect(screen.getByLabelText(/Business Name/)).toHaveAccessibleDescription("Only an admin can change this.");
    expect(screen.getByLabelText("Address")).toHaveAccessibleDescription("Only an admin can change this.");
    expect(screen.getByLabelText(/PAN Number/)).toHaveAccessibleDescription("Only an admin can change this.");
    expect(screen.getByLabelText(/Email Address/)).toHaveAccessibleDescription("Only an admin can change this.");
  });

  it("shows an editor the signature with no way to change it", async () => {
    const was = { ...firm.item };
    Object.assign(firm.item, { signature_image_url: "/api/media/signatures/sig.png" });
    try {
      await open();
      const card = screen.getByRole("region", { name: "Authorised Signatory" });
      expect(within(card).getByAltText("Signature")).toBeInTheDocument();
      expect(within(card).queryByText(/Change/)).toBeNull();
      expect(within(card).queryByRole("button", { name: /Remove/ })).toBeNull();
      expect(within(card).getByText("Only an admin can change this.")).toBeInTheDocument();
    } finally {
      Object.keys(firm.item).forEach((k) => { if (!(k in was)) delete (firm.item as Record<string, unknown>)[k]; });
      Object.assign(firm.item, was);
    }
  });

  it("offers an editor no upload where the firm has no signature", async () => {
    await open();
    const card = screen.getByRole("region", { name: "Authorised Signatory" });
    expect(within(card).queryByText("Click to upload signature")).toBeNull();
    expect(within(card).getByText("No signature yet.")).toBeInTheDocument();
  });

  it("lets an admin change them", async () => {
    perm.isAdmin = true;
    expect(await open()).not.toHaveAttribute("readonly");
    expect(screen.getByDisplayValue("KIRAN GOLD HOUSE")).not.toHaveAttribute("readonly");
    expect(screen.getByDisplayValue("Jaipur")).not.toHaveAttribute("readonly");
    expect(screen.getByDisplayValue("AAGPL3375F")).not.toHaveAttribute("readonly");
    expect(screen.getByDisplayValue("shop@kiran.example")).not.toHaveAttribute("readonly");
    expect(screen.getByText("Click to upload signature")).toBeInTheDocument();
    expect(screen.queryByText("Only an admin can change this.")).toBeNull();
  });
});

describe("an editor saving a firm whose locked details need an admin (review of G7)", () => {
  it("isn't stopped by a GSTIN, IFSC, PAN or e-mail they can't change, and sends none of what's the admin's", async () => {
    // Sent back, a detail an admin changed meanwhile came back refused, for a field the editor never touched (review of
    // G9). Before the lock, the save quietly undid the admin's change.
    const was = { ...firm.item };
    Object.assign(firm.item, { gst_number: "NA", bank_ifsc_code: "hdfc1", pan_number: "bad", email: "not-an-email" });
    try {
      renderAt("/billing/business/edit/:id", <BusinessForm />, "/billing/business/edit/1");
      await screen.findByDisplayValue("Jaipur");
      fireEvent.change(screen.getByLabelText(/Mobile Number/), { target: { value: "9876543210" } });
      fireEvent.click(screen.getByRole("button", { name: /Update Business/ }));
      await waitFor(() => expect(update).toHaveBeenCalled());
      const sent = update.mock.calls[0][1];
      expect(sent).toEqual(expect.objectContaining({ mobile_number: "9876543210", state_name: "RAJASTHAN" }));
      for (const field of ["name", "address", "gst_number", "pan_number", "email", "bank_name", "bank_account_number",
        "bank_ifsc_code", "bank_branch_name"]) expect(sent).not.toHaveProperty(field);
    } finally {
      Object.assign(firm.item, was);
      update.mockClear();
    }
  });

  it("keeps a blank address or PAN the GSTIN registry would fill, which only an admin may change", async () => {
    // Filled in on opening the form, they went back with the editor's save, which the server refused whatever they
    // changed (decided 26 Oct).
    const was = { ...firm.item };
    Object.assign(firm.item, { address: "", pan_number: "" });
    get.mockImplementation((url: string) => Promise.resolve({ data: url.startsWith("gstin/")
      ? { gstin: "08AAGPL3375F1ZO", valid: true, legal_name: "REGISTRY NAME", address: "REGISTRY ROAD, JAIPUR", pan: "AAGPL3375F" } : {} }));
    try {
      await open();
      await waitFor(() => expect(get).toHaveBeenCalledWith("gstin/08AAGPL3375F1ZO/"));
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByDisplayValue("REGISTRY ROAD, JAIPUR")).toBeNull();
      // Nor a PAN, which the registry reads off the GSTIN, beside "Only an admin can change this." (review of G9, round 2).
      expect(screen.queryByDisplayValue("AAGPL3375F")).toBeNull();
    } finally {
      Object.assign(firm.item, was);
      get.mockImplementation(() => Promise.resolve({ data: {} }));
      update.mockClear();
    }
  });
});
