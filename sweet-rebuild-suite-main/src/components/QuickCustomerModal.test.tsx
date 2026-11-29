/**
 * Quick Add customer's look-up of a name already on file (B-17): asked again for each bill the pop-up serves, behind
 * the server's 400, and not raised by a late answer for a name since changed (from the round-2 review of P3-G3).
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import QuickCustomerModal from "./QuickCustomerModal";

const { createCustomer, onFile, get, delay, lookup } = vi.hoisted(() => {
  const onFile: Record<string, unknown>[] = [];
  const delay = { ms: 0 };
  // What the GSTIN look-up answers.
  const lookup: { data: Record<string, unknown> | null } = { data: null };
  return {
    onFile, delay, lookup,
    createCustomer: vi.fn(),
    get: vi.fn((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url.startsWith("gstin/")) return Promise.resolve({ data: lookup.data ?? { valid: false } });
      const q = String(config?.params?.search ?? "").toLowerCase();
      const rows = url === "customers/" ? onFile.filter((c) => String(c.name).toLowerCase().includes(q)) : [];
      return new Promise((resolve) => setTimeout(() => resolve({ data: { results: rows } }), delay.ms));
    }),
  };
});
vi.mock("@/hooks/useDataStore", () => ({ useCustomers: () => ({ items: [], create: createCustomer }) }));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn() } }));

const RAMESH = { id: 41, name: "Ramesh Kumar", gst_number: "", pan_number: "", address: "Old Bazaar, Jaipur",
  state_name: "RAJASTHAN", mobile_number: "9829012345" };
afterEach(() => { onFile.length = 0; delay.ms = 0; lookup.data = null; createCustomer.mockReset(); get.mockClear(); });

describe("Quick Add's look-up of a name on file (B-17)", () => {
  // Review of B-17: the answer for a name was kept past a Create, so the next bill's pop-up found no one by it.
  it("says a name is on file once this pop-up has added it, without a refused second Create", async () => {
    // The bill form, and its pop-up, stay open from bill to bill (Save & next): bill 1 adds Ramesh Kumar, bill 2 tries again.
    createCustomer.mockImplementation(async (payload: Record<string, unknown>) => {
      if (onFile.some((c) => c.name === payload.name)) throw { response: { status: 400, data: { name: ["customer with this Customer Name already exists."] } } };
      onFile.push({ ...RAMESH, ...payload });
      return { ...RAMESH, ...payload };
    });
    render(<QuickCustomerModal open onClose={() => {}} businessIds={["1"]} onCreated={() => {}} />);
    const name = () => screen.getByPlaceholderText("Customer name");
    fireEvent.change(name(), { target: { value: "Ramesh Kumar" } });
    fireEvent.blur(name());
    fireEvent.click(screen.getByRole("button", { name: /Create Customer/ }));
    await waitFor(() => expect(createCustomer).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(name()).toHaveValue(""));
    fireEvent.change(name(), { target: { value: "Ramesh Kumar" } });
    fireEvent.blur(name());
    expect(await screen.findByRole("status")).toHaveTextContent('"Ramesh Kumar" is already a customer');
    expect(createCustomer).toHaveBeenCalledTimes(1);
  });

  // From the round-2 review of B-17: the look-up again behind the server's 400, and no strip from a late answer.
  it("shows the strip when the server refuses the name and the second look-up finds them", async () => {
    // Added from another counter after this pop-up looked: the first look-up found no one.
    createCustomer.mockImplementationOnce(async () => {
      onFile.push(RAMESH);
      throw { response: { status: 400, data: { name: ["customer with this Customer Name already exists."] } } };
    });
    const picked = vi.fn();
    render(<QuickCustomerModal open onClose={() => {}} businessIds={["1"]} onCreated={picked} />);
    fireEvent.change(screen.getByPlaceholderText("Customer name"), { target: { value: "Ramesh Kumar" } });
    fireEvent.click(screen.getByRole("button", { name: /Create Customer/ }));
    expect(await screen.findByRole("status")).toHaveTextContent('"Ramesh Kumar" is already a customer (Jaipur · 98290 12345)');
    fireEvent.click(screen.getByRole("button", { name: "Use them" }));
    expect(picked).toHaveBeenCalledWith(expect.objectContaining({ id: "41", name: "Ramesh Kumar", address: "Old Bazaar, Jaipur" }));
  });

  it("doesn't raise a strip for a name changed while its look-up was on the way", async () => {
    onFile.push({ ...RAMESH, name: "Ramesh" });
    delay.ms = 200;
    render(<QuickCustomerModal open onClose={() => {}} businessIds={["1"]} onCreated={() => {}} />);
    const name = screen.getByPlaceholderText("Customer name");
    fireEvent.change(name, { target: { value: "Ramesh" } });
    fireEvent.blur(name);
    fireEvent.change(name, { target: { value: "Ramesh Kumar, Udaipur" } });
    await act(() => new Promise((r) => setTimeout(r, 400)));
    expect(screen.queryByRole("status")).toBeNull();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  });

  // Review of B-17: an import's "RAMESH KUMAR" came first, and the strip named the wrong customer.
  it("names the customer of the very name typed before one of it in another case", async () => {
    onFile.push({ ...RAMESH, id: 40, name: "RAMESH KUMAR", address: "Station Road, Kota", mobile_number: "9414012345" }, RAMESH);
    render(<QuickCustomerModal open onClose={() => {}} businessIds={["1"]} onCreated={() => {}} />);
    const name = screen.getByPlaceholderText("Customer name");
    fireEvent.change(name, { target: { value: "Ramesh Kumar" } });
    fireEvent.blur(name);
    expect(await screen.findByRole("status")).toHaveTextContent('"Ramesh Kumar" is already a customer (Jaipur · 98290 12345)');
  });

  // Review of B-17: a name the GSTIN look-up filled in raised no strip on leaving the box; only Create found them.
  it("raises the strip for a name the GSTIN look-up fills in, as for one typed", async () => {
    onFile.push(RAMESH);
    lookup.data = { gstin: "08AAGPL3375F1ZO", valid: true, source: "provider", trade_name: "Ramesh Kumar", state_name: "RAJASTHAN" };
    render(<QuickCustomerModal open onClose={() => {}} businessIds={["1"]} onCreated={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText("e.g. 27AABCK5461H1ZO"), { target: { value: "08AAGPL3375F1ZO" } });
    expect(await screen.findByDisplayValue("Ramesh Kumar")).toBeInTheDocument();
    expect(await screen.findByRole("status")).toHaveTextContent('"Ramesh Kumar" is already a customer (Jaipur · 98290 12345)');
  });

  // From the round-3 review of B-17: a name typed before the GSTIN stays, and the trade name it keeps out of the box
  // raises no strip.
  it("keeps a name typed before a GSTIN look-up, with no strip for the trade name it didn't put in the box", async () => {
    onFile.push(RAMESH);
    lookup.data = { gstin: "08AAGPL3375F1ZO", valid: true, source: "provider", trade_name: "Ramesh Kumar", state_name: "RAJASTHAN" };
    render(<QuickCustomerModal open onClose={() => {}} businessIds={["1"]} onCreated={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText("Customer name"), { target: { value: "Ramesh K Sons" } });
    fireEvent.change(screen.getByPlaceholderText("e.g. 27AABCK5461H1ZO"), { target: { value: "08AAGPL3375F1ZO" } });
    // The look-up has answered once its trade name shows under the box; a look-up of that name would answer at once.
    expect(await screen.findByText(/Ramesh Kumar \(GSTN\)/)).toBeInTheDocument();
    await act(() => new Promise((r) => setTimeout(r, 100)));
    expect(screen.getByPlaceholderText("Customer name")).toHaveValue("Ramesh K Sons");
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("Quick Add's e-mail (D-28, review of G6, M-5)", () => {
  // The customer and firm forms check an e-mail as Django does; Quick Add sent any, and "a@b.c" came back refused.
  const fill = (email: string) => {
    render(<QuickCustomerModal open onClose={() => {}} businessIds={["1"]} onCreated={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText("Customer name"), { target: { value: "Asha Verma" } });
    fireEvent.change(screen.getByPlaceholderText("email@example.com"), { target: { value: email } });
    fireEvent.click(screen.getByRole("button", { name: /Create Customer/ }));
  };

  it("refuses one the server would refuse, by its box, before sending", async () => {
    fill("a@b.c");
    expect(await screen.findByText("Enter valid email")).toBeInTheDocument();
    expect(screen.getByLabelText(/Email/)).toHaveClass("border-destructive/50");
    expect(createCustomer).not.toHaveBeenCalled();
  });

  it("sends one the server takes", async () => {
    createCustomer.mockResolvedValue({ ...RAMESH, id: 50, name: "Asha Verma", email: "asha@kirangold.in" });
    fill("asha@kirangold.in");
    await waitFor(() => expect(createCustomer).toHaveBeenCalledWith(expect.objectContaining({ email: "asha@kirangold.in" })));
    expect(screen.queryByText("Enter valid email")).toBeNull();
  });

  // As the customer and firm forms' boxes: without it the box passed every test (review of D-28, S2).
  it("takes at most 255 characters, as the server stores", () => {
    render(<QuickCustomerModal open onClose={() => {}} businessIds={["1"]} onCreated={() => {}} />);
    expect(screen.getByPlaceholderText("email@example.com")).toHaveAttribute("maxlength", "255");
  });
});
