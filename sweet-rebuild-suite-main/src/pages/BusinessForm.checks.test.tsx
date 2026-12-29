/**
 * The firm form catches what the server would refuse, before saving (D-28, review S6): a name already on file (in any
 * case), an address over 255 characters, and an e-mail Django doesn't take ("a@b.c"). Each came back as the server's
 * own field-prefixed message.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { afterEach, describe, expect, it, vi } from "vitest";
import BusinessForm from "./BusinessForm";

const { create, update, none, kiran, firms } = vi.hoisted(() => {
  const kiran = { id: "1", name: "KIRAN GOLD HOUSE", address: "Bapu Bazaar, Udaipur", gst_number: "08AAGPL3375F1ZO",
    mobile_number: "9876543210", state_name: "RAJASTHAN" };
  return { create: vi.fn().mockResolvedValue({ id: 32 }), update: vi.fn().mockResolvedValue({}), none: { item: undefined },
    kiran: { item: kiran }, firms: [kiran] };
});
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ isAdmin: true, canDelete: true }) }));
vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ items: firms, create, update }),
  useBusiness: (id?: string) => (id ? kiran : none),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })) } }));

afterEach(() => {
  create.mockClear();
  update.mockClear();
});

const type = (placeholder: string, value: string) => fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });
function fillNew(name: string, email = "") {
  renderAt("/billing/business/new", <BusinessForm />, "/billing/business/new");
  type("e.g. Sharma Gold Pvt Ltd", name);
  type("Full address with pin code...", "Surajpole, Udaipur 313001");
  // A GSTIN no other firm has: one KIRAN has is asked about since PR 2's O-1 ("Warn, then allow").
  type("e.g. 27AABCS1429B1Z1", "08DLTFT2681H1ZV");
  type("10-digit number", "9123456780");
  if (email) type("info@business.com", email);
  fireEvent.click(screen.getByRole("button", { name: /Create Business/ }));
}

describe("the firm form's checks before saving (D-28, review S6)", () => {
  it("takes an address of at most 255 characters, as the server stores", () => {
    renderAt("/billing/business/new", <BusinessForm />, "/billing/business/new");
    expect(screen.getByPlaceholderText("Full address with pin code...")).toHaveAttribute("maxlength", "255");
  });

  it("takes an e-mail of at most 255 characters, as the server stores (round-2 review S-1)", () => {
    // Up to 320 pass Django's validator, and the field refused them as too long.
    renderAt("/billing/business/new", <BusinessForm />, "/billing/business/new");
    expect(screen.getByPlaceholderText("info@business.com")).toHaveAttribute("maxlength", "255");
  });

  it("refuses a name already on file, in any case, inline", async () => {
    fillNew("kiran gold house");
    expect(await screen.findByText("A firm named KIRAN GOLD HOUSE is on file.")).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });

  it("lets a firm keep its own name", async () => {
    renderAt("/billing/business/edit/:id", <BusinessForm />, "/billing/business/edit/1");
    await screen.findByDisplayValue("KIRAN GOLD HOUSE");
    fireEvent.click(screen.getByRole("button", { name: /Update Business/ }));
    await waitFor(() => expect(update).toHaveBeenCalled());
  });

  it("refuses an e-mail the server refuses, and takes one it takes", async () => {
    fillNew("SHARMA GOLD", "a@b.c");
    expect(await screen.findByText("Enter valid email")).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
    document.body.innerHTML = "";
    fillNew("SHARMA GOLD", "shop@sharma.example");
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ email: "shop@sharma.example" })));
  });
});
