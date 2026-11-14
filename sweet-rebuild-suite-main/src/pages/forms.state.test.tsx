/**
 * The State box of the customer form, the firm form and Quick Add customer (D-29): one list, the server's. Each form
 * upper-cased names of its own list, so "Jammu & Kashmir" went as "JAMMU & KASHMIR" and was refused ("not a valid
 * choice"), Andaman & Nicobar, Lakshadweep, Dadra & Nagar Haveli and Daman & Diu weren't in it, and a GSTIN filled the
 * State for only 10 or 30 of its codes.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CustomerForm from "./CustomerForm";
import BusinessForm from "./BusinessForm";
import QuickCustomerModal from "@/components/QuickCustomerModal";
import { renderAt } from "@/test/renderRoutes";

// The same objects on every render: the forms set themselves from what the hooks hand back.
const { createCustomer, createBusiness, onFile } = vi.hoisted(() => ({
  createCustomer: vi.fn().mockResolvedValue({ id: 31, name: "ASHA" }),
  createBusiness: vi.fn().mockResolvedValue({ id: 32 }),
  onFile: { customer: { item: undefined as unknown, isLoading: false }, business: { item: undefined as unknown, isLoading: false } },
}));
vi.mock("@/hooks/useDataStore", () => ({
  useCustomers: () => ({ items: [], create: createCustomer, update: vi.fn() }),
  useCustomer: () => onFile.customer,
  useBusinesses: () => ({ items: [], create: createBusiness, update: vi.fn() }),
  useBusiness: () => onFile.business,
  useInvoices: () => ({ items: [] }),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })), post: vi.fn() } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ isAdmin: true, canDelete: true }) }));

afterEach(() => {
  createCustomer.mockClear();
  createBusiness.mockClear();
  onFile.customer = { item: undefined, isLoading: false };
  onFile.business = { item: undefined, isLoading: false };
});

const FORMS = [
  { name: "customer form", open: () => renderAt("/billing/customer/new", <CustomerForm />, "/billing/customer/new"),
    nameBox: "e.g. Rajesh Kumar", gstBox: "e.g. 27AABCK5461H1ZO", save: /Create Customer/, created: createCustomer },
  { name: "firm form", open: () => renderAt("/billing/business/new", <BusinessForm />, "/billing/business/new"),
    nameBox: "e.g. Sharma Gold Pvt Ltd", gstBox: "e.g. 27AABCS1429B1Z1", save: /Create Business/, created: createBusiness,
    // A firm is saved with its mobile, address and GSTIN too (D-28): a Jammu & Kashmir firm's.
    fillRest: () => {
      fireEvent.change(screen.getByPlaceholderText("10-digit number"), { target: { value: "9876543210" } });
      fireEvent.change(screen.getByPlaceholderText("Full address with pin code..."), { target: { value: "Residency Road, Srinagar" } });
      fireEvent.change(screen.getByPlaceholderText("e.g. 27AABCS1429B1Z1"), { target: { value: "01AAGPL3375F1Z2" } });
    } },
  { name: "Quick Add customer", open: () => render(<QuickCustomerModal open onClose={() => {}} businessIds={["1"]} onCreated={() => {}} />),
    nameBox: "Customer name", gstBox: "e.g. 27AABCK5461H1ZO", save: /Create Customer/, created: createCustomer },
];

const stateBox = () => screen.getByRole("option", { name: "Select State" }).closest("select")!;
const shown = (select: HTMLSelectElement) => select.options[select.selectedIndex]?.textContent;
const pick = (select: HTMLSelectElement, label: string) =>
  fireEvent.change(select, { target: { value: [...select.options].find((o) => o.textContent === label)!.value } });

describe.each(FORMS)("the $name's State box (D-29)", (form) => {
  it("saves Jammu & Kashmir as the server spells it", async () => {
    form.open();
    fireEvent.change(screen.getByPlaceholderText(form.nameBox), { target: { value: "ASHA" } });
    pick(stateBox(), "Jammu & Kashmir");
    form.fillRest?.();
    fireEvent.click(screen.getByRole("button", { name: form.save }));
    await waitFor(() => expect(form.created).toHaveBeenCalled());
    expect(form.created.mock.calls[0][0]).toEqual(expect.objectContaining({ state_name: "JAMMU AND KASHMIR" }));
  });

  it("lists the Union Territories it lacked", () => {
    form.open();
    const labels = [...stateBox().options].map((o) => o.textContent);
    for (const ut of ["Andaman & Nicobar Islands", "Lakshadweep", "Dadra & Nagar Haveli", "Daman & Diu", "Ladakh"]) expect(labels).toContain(ut);
  });

  it("fills the State from the GSTIN of any code, Andaman & Nicobar's 35 among them", () => {
    form.open();
    fireEvent.change(screen.getByPlaceholderText(form.gstBox), { target: { value: "35" } });
    expect(shown(stateBox())).toBe("Andaman & Nicobar Islands");
  });

  // 99 is the Centre's jurisdiction, no place goods are supplied in, and no place the server takes (review of D-29).
  it("doesn't list Centre Jurisdiction (99), but shows it as a choice of its own when a 99 GSTIN brings it", () => {
    form.open();
    expect([...stateBox().options].map((o) => o.textContent)).not.toContain("Centre Jurisdiction");
    fireEvent.change(screen.getByPlaceholderText(form.gstBox), { target: { value: "99" } });
    expect(shown(stateBox())).toBe("Centre Jurisdiction");
    expect(stateBox().value).toBe("CENTRE JURISDICTION");
  });
});

describe.each([
  { name: "customer form", path: "/billing/customer/edit/:id", at: "/billing/customer/edit/4", element: <CustomerForm />,
    put: (item: unknown) => { onFile.customer = { item, isLoading: false }; } },
  { name: "firm form", path: "/billing/business/edit/:id", at: "/billing/business/edit/4", element: <BusinessForm />,
    put: (item: unknown) => { onFile.business = { item, isLoading: false }; } },
])("the $name, opening a record of Jammu & Kashmir (D-29)", (form) => {
  it("shows the State picked in the list, not as a stray choice of its own", async () => {
    form.put({ id: "4", name: "ASHA", state_name: "JAMMU AND KASHMIR", gst_number: "", mobile_number: "", businesses: [] });
    renderAt(form.path, form.element, form.at);
    await screen.findByDisplayValue("ASHA");
    expect(shown(stateBox())).toBe("Jammu & Kashmir");
    expect([...stateBox().options].filter((o) => /jammu/i.test(o.textContent ?? ""))).toHaveLength(1);
  });
});

// Review of D-29: records carry other spellings. The AI import stores a State as it was read, the GSTR-2A import the
// sheet's upper-cased ("JAMMU & KASHMIR"), Inward Bills the request's. Opened raw, such a customer showed a stray
// "Rajasthan" beside the list's, and Save was refused.
describe.each([
  { name: "customer form", path: "/billing/customer/edit/:id", at: "/billing/customer/edit/4", element: <CustomerForm />,
    put: (item: unknown) => { onFile.customer = { item, isLoading: false }; } },
  { name: "firm form", path: "/billing/business/edit/:id", at: "/billing/business/edit/4", element: <BusinessForm />,
    put: (item: unknown) => { onFile.business = { item, isLoading: false }; } },
])("the $name, opening a State stored in another spelling (D-29)", (form) => {
  it.each([["Rajasthan", "Rajasthan", "RAJASTHAN"], ["JAMMU & KASHMIR", "Jammu & Kashmir", "JAMMU AND KASHMIR"], ["rajasthan", "Rajasthan", "RAJASTHAN"]])(
    "opens %s as the list's own %s, with no stray choice", async (stored, label, value) => {
      form.put({ id: "4", name: "ASHA", state_name: stored, gst_number: "", mobile_number: "", businesses: [] });
      renderAt(form.path, form.element, form.at);
      await screen.findByDisplayValue("ASHA");
      expect(shown(stateBox())).toBe(label);
      expect(stateBox().value).toBe(value);
      expect([...stateBox().options].filter((o) => o.textContent === label || o.textContent === stored)).toHaveLength(1);
    });
});

// Review of D-29: the GSTIN box's hint named the State for 30 codes, and no test held it.
describe.each(FORMS.slice(0, 2))("the $name's GSTIN hint (D-29)", (form) => {
  it("names the State of any GSTIN code, 35's and 97's among them", () => {
    form.open();
    fireEvent.change(screen.getByPlaceholderText(form.gstBox), { target: { value: "35" } });
    expect(screen.getByText("State: Andaman & Nicobar Islands")).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText(form.gstBox), { target: { value: "97" } });
    expect(screen.getByText("State: Other Territory")).toBeInTheDocument();
  });
});
