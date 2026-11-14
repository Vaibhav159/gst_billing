/**
 * The customer form refused a name already on file in the server's own words, as Quick Add did (B-17's twin): the toast
 * read "name: customer with this Customer Name already exists". It says it plainly now, naming that customer.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CustomerForm from "./CustomerForm";

// The same objects on every render: the form sets itself from what the hooks hand back.
const { createCustomer, updateCustomer, toast, list, editing } = vi.hoisted(() => ({
  createCustomer: vi.fn(),
  updateCustomer: vi.fn(),
  toast: vi.fn(),
  list: [] as Record<string, unknown>[],
  // The customer an edit form is open on; none on a new customer's.
  editing: { customer: { item: undefined as unknown, isLoading: false } },
}));
vi.mock("@/hooks/useDataStore", () => ({
  useCustomers: () => ({ items: list, create: createCustomer, update: updateCustomer }),
  useCustomer: () => editing.customer,
  useBusinesses: () => ({ items: [] }),
  useInvoices: () => ({ items: [] }),
}));
// The form reads who may merge (D-26).
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ isAdmin: true }) }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })), post: vi.fn() } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

// Ids as the API sends them, numbers (useCustomers keeps its rows as they come); the address bar's id is a string.
const JAIPUR = { id: 41, name: "Ramesh Kumar", gst_number: "", state_name: "RAJASTHAN", address: "Old Bazaar, Jaipur",
  mobile_number: "9829012345", businesses: [] };
beforeEach(() => {
  list.splice(0, list.length, JAIPUR); toast.mockClear(); createCustomer.mockReset(); updateCustomer.mockReset();
  editing.customer = { item: undefined, isLoading: false };
});

describe("the customer form, refused a name already on file (B-17)", () => {
  it("says so plainly, naming that customer and the town to add", async () => {
    createCustomer.mockRejectedValueOnce({ response: { status: 400, data: { name: ["customer with this Customer Name already exists."] } } });
    renderAt("/billing/customer/new", <CustomerForm />, "/billing/customer/new");
    fireEvent.change(screen.getByPlaceholderText("e.g. Rajesh Kumar"), { target: { value: "Ramesh Kumar" } });
    fireEvent.change(screen.getByPlaceholderText("Full address with pin code..."), { target: { value: "12 Lake Road, Udaipur" } });
    fireEvent.click(screen.getByRole("button", { name: /Create Customer/ }));
    const said = '"Ramesh Kumar" is already a customer (Jaipur · 98290\u00a012345). Add the town to the name: "Ramesh Kumar, Udaipur".';
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: said })));
    // As the page's text is read, its no-break space a space.
    expect(screen.getByText(said.replace("\u00a0", " "))).toBeInTheDocument();
  });

  // From the round-3 review of B-17: beside an import's "RAMESH KUMAR", which the server's order_by("name") lists
  // first in a byte order, the message named that one, in Kota, not the "Ramesh Kumar" the name was refused for.
  it("names the customer of the very name typed before one of it in another case", async () => {
    list.unshift({ id: 40, name: "RAMESH KUMAR", gst_number: "", state_name: "RAJASTHAN", address: "Station Road, Kota",
      mobile_number: "9414012345", businesses: [] });
    createCustomer.mockRejectedValueOnce({ response: { status: 400, data: { name: ["customer with this Customer Name already exists."] } } });
    renderAt("/billing/customer/new", <CustomerForm />, "/billing/customer/new");
    fireEvent.change(screen.getByPlaceholderText("e.g. Rajesh Kumar"), { target: { value: "Ramesh Kumar" } });
    fireEvent.click(screen.getByRole("button", { name: /Create Customer/ }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({
      description: '"Ramesh Kumar" is already a customer (Jaipur · 98290\u00a012345). Add the town to the name.' }));
  });
});

describe("the customer form, editing a customer (review of B-17)", () => {
  // The customer being edited is left out when the form names the one a refused name is on file as: its own record is
  // never the clash, while another customer of the name still is.
  const NAME_TAKEN = { response: { status: 400, data: { name: ["customer with this Customer Name already exists."] } } };
  /** The edit form open on `record`, its name box set to `name`, and Update pressed. */
  const editAndUpdate = async (record: typeof JAIPUR, name: string) => {
    editing.customer = { item: record, isLoading: false };
    renderAt("/billing/customer/edit/:id", <CustomerForm />, `/billing/customer/edit/${record.id}`);
    const box = screen.getByPlaceholderText("e.g. Rajesh Kumar");
    await waitFor(() => expect(box).toHaveValue(record.name));
    fireEvent.change(box, { target: { value: name } });
    fireEvent.click(screen.getByRole("button", { name: /Update Customer/ }));
  };
  /** What the toasts said of a name on file. */
  const clashes = () => toast.mock.calls.map(([shown]) => String(shown.description ?? "")).filter((said) => said.includes("already a customer"));

  it.each([
    ["its own name as it is", "Ramesh Kumar"],
    ["its name with only the case and spaces put right", "ramesh  kumar"],
  ])("saves %s, with no clash for its own record", async (_, onRecord) => {
    const record = { ...JAIPUR, name: onRecord };
    list.splice(0, list.length, record);
    await editAndUpdate(record, "Ramesh Kumar");
    expect(await screen.findByText("Landed on /billing/customer/list")).toBeInTheDocument();
    expect(updateCustomer).toHaveBeenCalledWith("41", expect.objectContaining({ name: "Ramesh Kumar" }));
    expect(clashes()).toEqual([]);
  });

  // An import's "Ramesh  Kumar" (two spaces), which a byte order lists before the "Ramesh Kumar" added since, put
  // right: the server refuses it for that other customer, and the message must name that one.
  it("names the other customer of the very name when the server refuses a name put right, not the one being edited", async () => {
    const imported = { ...JAIPUR, name: "Ramesh  Kumar" };
    list.splice(0, list.length, imported, { ...JAIPUR, id: 42, address: "12 Lake Road, Udaipur", mobile_number: "9414012345" });
    updateCustomer.mockRejectedValueOnce(NAME_TAKEN);
    await editAndUpdate(imported, "Ramesh Kumar");
    await waitFor(() => expect(clashes()).toHaveLength(1));
    expect(clashes()[0]).toBe('"Ramesh Kumar" is already a customer (Udaipur · 94140\u00a012345). Add the town to the name: "Ramesh Kumar, Jaipur".');
  });

  // The "RAMESH KUMAR" the server refused the name for is past the customers loaded (an import, in a long list).
  it("names no one when its name in another case is refused for a customer not loaded, rather than the one being edited", async () => {
    updateCustomer.mockRejectedValueOnce(NAME_TAKEN);
    await editAndUpdate(JAIPUR, "RAMESH KUMAR");
    await waitFor(() => expect(clashes()).toHaveLength(1));
    expect(clashes()[0]).toBe('"RAMESH KUMAR" is already a customer. Add the town to the name: "RAMESH KUMAR, Jaipur".');
  });
});
