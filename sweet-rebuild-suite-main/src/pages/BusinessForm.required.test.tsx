/**
 * The firm form marks Address, GST number and Mobile as required and checks them before saving, with the same inline
 * errors as the name (D-28). It marked only the name, and saving showed the server's raw "address: This field may not
 * be blank. | gst_number: … | mobile_number: …". An editor isn't asked for the address or GSTIN: only an admin may
 * change them (D-16), and an editor's save doesn't send them.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { afterEach, describe, expect, it, vi } from "vitest";
import BusinessForm from "./BusinessForm";

// The same objects on every render: the form sets itself from what the hooks hand back.
const { perm, create, update, none, legacy } = vi.hoisted(() => ({
  perm: { isAdmin: true, canDelete: true },
  create: vi.fn().mockResolvedValue({ id: 32 }),
  update: vi.fn().mockResolvedValue({}),
  none: { item: undefined },
  // A firm saved before these checks, with no address, GSTIN or mobile on file.
  legacy: { item: { id: "3", name: "OLD FIRM", address: "", gst_number: "", mobile_number: "", state_name: "RAJASTHAN" } },
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perm }));
vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ create, update }),
  useBusiness: (id?: string) => (id ? legacy : none),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })) } }));

afterEach(() => {
  perm.isAdmin = true;
  create.mockClear();
  update.mockClear();
});

const openNew = () => renderAt("/billing/business/new", <BusinessForm />, "/billing/business/new");
const openOld = async () => {
  renderAt("/billing/business/edit/:id", <BusinessForm />, "/billing/business/edit/3");
  await screen.findByDisplayValue("OLD FIRM");
};
const type = (placeholder: string, value: string) => fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });

describe("the firm form's required fields (D-28)", () => {
  it("marks Address, GST number and Mobile as required, as the name is", () => {
    openNew();
    for (const label of [/Business Name/, /Mobile Number/, /^Address/, /GST Number/]) {
      expect(screen.getByLabelText(label)).toBeRequired();
      expect(screen.getByText(label, { selector: "label" })).toHaveTextContent(/\*$/);
    }
    expect(screen.getByLabelText(/PAN Number/)).not.toBeRequired();
  });

  it("checks them before saving, with inline errors like the name's, and sends nothing", async () => {
    openNew();
    type("e.g. Sharma Gold Pvt Ltd", "SHARMA GOLD");
    fireEvent.click(screen.getByRole("button", { name: /Create Business/ }));
    expect(await screen.findByText("Address is required")).toBeInTheDocument();
    expect(screen.getByText("GST number is required")).toBeInTheDocument();
    expect(screen.getByText("Mobile number is required")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Address/)).toHaveAccessibleDescription("Address is required");
    expect(create).not.toHaveBeenCalled();
  });

  it("saves the firm once they're filled in", async () => {
    openNew();
    type("e.g. Sharma Gold Pvt Ltd", "SHARMA GOLD");
    type("Full address with pin code...", "Bapu Bazaar, Udaipur 313001");
    type("e.g. 27AABCS1429B1Z1", "08AAGPL3375F1ZO");
    type("10-digit number", "9876543210");
    fireEvent.click(screen.getByRole("button", { name: /Create Business/ }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      address: "Bapu Bazaar, Udaipur 313001", gst_number: "08AAGPL3375F1ZO", mobile_number: "9876543210",
    })));
  });

  it("asks an admin to fill in what an older firm lacks", async () => {
    await openOld();
    fireEvent.click(screen.getByRole("button", { name: /Update Business/ }));
    expect(await screen.findByText("Address is required")).toBeInTheDocument();
    expect(screen.getByText("GST number is required")).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it("asks an editor for the mobile only: the address and GSTIN are the admin's, and aren't sent", async () => {
    perm.isAdmin = false;
    await openOld();
    expect(screen.getByLabelText(/^Address/)).not.toBeRequired();
    expect(screen.getByLabelText(/GST Number/)).not.toBeRequired();
    // Nor the name, which they can't change either (review S7).
    expect(screen.getByLabelText(/Business Name/)).not.toBeRequired();
    expect(screen.getByText(/Business Name/, { selector: "label" })).not.toHaveTextContent("*");
    fireEvent.click(screen.getByRole("button", { name: /Update Business/ }));
    expect(await screen.findByText("Mobile number is required")).toBeInTheDocument();
    expect(screen.queryByText("Address is required")).toBeNull();
    expect(screen.queryByText("GST number is required")).toBeNull();
    type("10-digit number", "9876543210");
    fireEvent.click(screen.getByRole("button", { name: /Update Business/ }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("3", expect.objectContaining({ mobile_number: "9876543210" })));
    expect(update.mock.calls[0][1]).not.toHaveProperty("address");
  });
});
