/**
 * A customer added from the invoice form's "New" button gets the tax warnings at once. The modal used to hand the form
 * only an id, name, GSTIN and state, so the form held a stub with no address or PAN and treated them as unknown. A
 * new high-value buyer without an address then went unwarned until the saved bill was reopened.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";

const { createCustomer, createProduct, onFile, get, toast } = vi.hoisted(() => {
  // The customers the server finds by name (B-17): none unless a test puts some on file.
  const onFile: Record<string, unknown>[] = [];
  return {
    onFile,
    toast: vi.fn(),
    createProduct: vi.fn().mockResolvedValue({ id: 88, name: "Ring 22K", hsn_code: "711319", gst_tax_rate: "0.03" }),
    createCustomer: vi.fn().mockResolvedValue({
      id: 77, name: "Ramesh Kumar", gst_number: "", pan_number: "", address: "", state_name: "RAJASTHAN", mobile_number: "",
    }),
    get: vi.fn((url: string, config?: { params?: Record<string, unknown> }) => {
      const q = String(config?.params?.search ?? "").toLowerCase();
      return Promise.resolve({ data: url === "customers/" && q
        ? { results: onFile.filter((c) => String(c.name).toLowerCase().includes(q)) } : [] });
    }),
  };
});

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create: vi.fn(), update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  // A registered buyer, so nothing warns until the new customer is picked.
  useCustomers: () => ({
    items: [{ id: "5", name: "SHREE TRADERS", gst_number: "08AABCS1429B1Z5", address: "Udaipur", pan_number: "", state_name: "RAJASTHAN" }],
    create: createCustomer,
  }),
  useProducts: () => ({ items: [{ id: "7", name: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, defaultUnit: "gms" }], create: createProduct }),
  generateId: (prefix: string) => `${prefix}1`,
}));

vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn() } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

// ₹75,000 of gold, copied from an earlier bill.
const duplicateFrom = {
  businessId: "1", customerId: "5", type: "OUTWARD", paymentMode: "bank", isIGST: false,
  items: [{ productName: "Gold Ornaments 22K", hsn: "711319", gstRate: 3, qty: 10, rate: 7500, amount: 75000, cgst: 1125, sgst: 1125, unit: "gms" }],
};

describe("InvoiceForm, a customer added with New", () => {
  it("gets the address warning straight away", async () => {
    renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, { pathname: "/billing/invoice/add", state: { duplicateFrom } });
    await screen.findAllByText("Gold Ornaments 22K");
    expect(screen.queryByRole("note", { name: "Tax warnings" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^New$/ }));
    fireEvent.change(await screen.findByPlaceholderText("Customer name"), { target: { value: "Ramesh Kumar" } });
    fireEvent.click(screen.getByRole("button", { name: /Create Customer/ }));
    await waitFor(() => expect(createCustomer).toHaveBeenCalled());

    const panel = await screen.findByRole("note", { name: "Tax warnings" });
    expect(within(panel).getByText("The buyer's name and address")).toBeInTheDocument();
    expect(within(panel).getByText(/add the address and State for Ramesh Kumar in Customers/)).toBeInTheDocument();
  });

  it("gets all three warnings at ₹2,50,000 in cash, PAN included", async () => {
    const big = { ...duplicateFrom, paymentMode: "cash", items: [{ ...duplicateFrom.items[0], qty: 25, rate: 9708.74, amount: 242718.5, cgst: 3640.78, sgst: 3640.78 }] };
    renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, { pathname: "/billing/invoice/add", state: { duplicateFrom: big } });
    await screen.findAllByText("Gold Ornaments 22K");
    fireEvent.click(screen.getByRole("button", { name: /^New$/ }));
    fireEvent.change(await screen.findByPlaceholderText("Customer name"), { target: { value: "Ramesh Kumar" } });
    fireEvent.click(screen.getByRole("button", { name: /Create Customer/ }));
    const panel = await screen.findByRole("note", { name: "Tax warnings" });
    for (const t of ["The buyer's name and address", "Cash of ₹2,00,000 or more", "The buyer's PAN"])
      expect(within(panel).getByText(t)).toBeInTheDocument();
  });
});

describe("Quick Add customer's Address, and a name already on file (B-17)", () => {
  // The pop-up had no Address box, though it sends one, and a second "Ramesh Kumar" was refused with "Creation Failed
  // (400) name: customer with this Customer Name already exists". Names stay unique.
  const RAMESH = { id: 41, name: "Ramesh Kumar", gst_number: "", pan_number: "", address: "Old Bazaar, Jaipur",
    state_name: "RAJASTHAN", mobile_number: "9829012345" };
  const STRIP = '"Ramesh Kumar" is already a customer (Jaipur · 98290 12345). Use them, or add the town to the name';
  beforeEach(() => {
    createCustomer.mockClear();
    get.mockClear();
    toast.mockClear();
  });
  afterEach(() => { onFile.length = 0; });
  const openNew = async () => {
    renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, "/billing/invoice/add");
    fireEvent.click(await screen.findByRole("button", { name: /^New$/ }));
    return screen.findByPlaceholderText("Customer name");
  };
  const lookups = () => get.mock.calls.filter(([url, config]) => url === "customers/" && config?.params?.search);

  it("has an Address box, and sends what's typed in it", async () => {
    const name = await openNew();
    fireEvent.change(name, { target: { value: "Suresh Jain" } });
    fireEvent.change(screen.getByPlaceholderText("House, street, town (printed on the bill)"), { target: { value: "12 Lake Road, Udaipur" } });
    fireEvent.click(screen.getByRole("button", { name: /Create Customer/ }));
    await waitFor(() => expect(createCustomer).toHaveBeenCalled());
    expect(createCustomer.mock.calls[0][0]).toEqual(expect.objectContaining({ name: "Suresh Jain", address: "12 Lake Road, Udaipur" }));
  });

  it("says so as the name's box is left, with the town to add, and Use them puts that customer on the bill", async () => {
    onFile.push(RAMESH);
    const name = await openNew();
    fireEvent.change(name, { target: { value: "Ramesh Kumar" } });
    fireEvent.blur(name);
    expect(await screen.findByRole("status")).toHaveTextContent(`${STRIP}.`);
    expect(name).toHaveClass("border-amber-500");
    fireEvent.change(screen.getByPlaceholderText("House, street, town (printed on the bill)"), { target: { value: "12 Lake Road, Udaipur" } });
    expect(screen.getByRole("status")).toHaveTextContent(`${STRIP}: "Ramesh Kumar, Udaipur".`);
    fireEvent.click(screen.getByRole("button", { name: "Use them" }));
    expect(await screen.findByRole("button", { name: "Customer: Ramesh Kumar" })).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Customer name")).toBeNull();
    expect(createCustomer).not.toHaveBeenCalled();
  });

  it("creates no second customer of a name on file: Create says so instead, and the town added saves", async () => {
    onFile.push(RAMESH);
    const name = await openNew();
    fireEvent.change(name, { target: { value: "ramesh  kumar" } });
    fireEvent.click(screen.getByRole("button", { name: /Create Customer/ }));
    expect(await screen.findByRole("status")).toHaveTextContent(STRIP);
    expect(createCustomer).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: "Ramesh Kumar, Udaipur" } });
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Create Customer/ }));
    await waitFor(() => expect(createCustomer).toHaveBeenCalledWith(expect.objectContaining({ name: "Ramesh Kumar, Udaipur" })));
  });

  it("asks the server once for a name, though its box is left by clicking Create", async () => {
    const name = await openNew();
    fireEvent.change(name, { target: { value: "Suresh Jain" } });
    fireEvent.blur(name);
    fireEvent.click(screen.getByRole("button", { name: /Create Customer/ }));
    await waitFor(() => expect(createCustomer).toHaveBeenCalled());
    expect(lookups()).toEqual([["customers/", { params: { search: "Suresh Jain", page_size: 50 } }]]);
  });

  it("says it in the same plain words when the server refuses the name all the same", async () => {
    createCustomer.mockRejectedValueOnce({ response: { status: 400, data: { name: ["customer with this Customer Name already exists."] } } });
    const name = await openNew();
    fireEvent.change(name, { target: { value: "Ramesh Kumar" } });
    fireEvent.click(screen.getByRole("button", { name: /Create Customer/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      description: '"Ramesh Kumar" is already a customer. Add the town to the name.' })));
  });
});

describe("Quick Add product from the bill form (W-21)", () => {
  // "Product Created", and line 1 still said "Search Product", while New for a party picks the new party.
  const addProduct = async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Product$/ }));
    fireEvent.change(await screen.findByPlaceholderText("Product name"), { target: { value: "Ring 22K" } });
    fireEvent.change(screen.getByPlaceholderText("e.g. 71131910"), { target: { value: "711319" } });
    fireEvent.click(screen.getByRole("button", { name: /Create Product/ }));
    await waitFor(() => expect(screen.queryByPlaceholderText("Product name")).toBeNull());
  };

  it("puts the new product on the line waiting for one", async () => {
    renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, "/billing/invoice/add");
    await addProduct();
    expect(screen.getByRole("button", { name: "Product, line 1: Ring 22K" })).toBeInTheDocument();
    expect(screen.getAllByText("3%").length).toBeGreaterThan(0);
  });

  it("on a line of its own when every line has a product", async () => {
    renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, { pathname: "/billing/invoice/add", state: { duplicateFrom } });
    await screen.findAllByText("Gold Ornaments 22K");
    await addProduct();
    expect(screen.getByRole("button", { name: "Product, line 1: Gold Ornaments 22K" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Product, line 2: Ring 22K" })).toBeInTheDocument();
  });
});
