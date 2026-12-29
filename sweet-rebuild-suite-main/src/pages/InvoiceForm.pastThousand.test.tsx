/**
 * Past the 1,000 customers the page loads, the bill form's picker asks the server as the shop types (B-08): customer
 * #1,001 found "No results" and couldn't be billed, nor added again, as names are unique (B-17).
 */
import { fireEvent, screen } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";

const { get, more } = vi.hoisted(() => ({
  more: { on: true },
  get: vi.fn(),
}));

function answer(url: string, config?: { params?: Record<string, unknown> }) {
  if (url === "customers/" && config?.params?.search) {
    return Promise.resolve({ data: { results: [
      { id: 1001, name: "RAMESH JEWELLERS SURAT", gst_number: "24AAAAA0000A1Z5", state_name: "GUJARAT", address: "Surat", pan_number: "",
        mobile_number: "9829012345" },
    ] } });
  }
  return Promise.resolve({ data: [] });
}
get.mockImplementation(answer);

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create: vi.fn(), update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN", mobile_number: "9414012345" }],
    hasMore: more.on, create: vi.fn() }),
  useProducts: () => ({ items: [] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn() } }));

// jsdom lays nothing out, so it has no scrollIntoView for the option typing marks.
Element.prototype.scrollIntoView ??= () => {};

afterEach(() => { get.mockClear(); get.mockImplementation(answer); more.on = true; });

async function searchCustomers(text: string) {
  renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, "/billing/invoice/add");
  fireEvent.click(await screen.findByRole("button", { name: "Business: Search Business" }));
  fireEvent.click(screen.getByText("KIRAN GOLD HOUSE"));
  fireEvent.click(screen.getByRole("button", { name: "Customer: Search Customer" }));
  fireEvent.change(screen.getByPlaceholderText("Search Customer"), { target: { value: text } });
}
const searched = () => get.mock.calls.filter(([url, config]) => url === "customers/" && config?.params?.search);

describe("the bill form's customer picker, past the customers it loads (B-08)", () => {
  it("finds a customer the page didn't load, and bills them as their record says", async () => {
    await searchCustomers("RAMESH");
    fireEvent.click(await screen.findByText("RAMESH JEWELLERS SURAT"));
    expect(screen.getByRole("button", { name: "Customer: RAMESH JEWELLERS SURAT" })).toBeInTheDocument();
    expect(screen.getByText("24AAAAA0000A1Z5", { selector: "p" })).toBeInTheDocument();
    // A registered dealer in another State starts "Sent to them": the form has their real record, not a name.
    expect(screen.getByRole("radio", { name: "Sent to the buyer · Gujarat (24)" })).toBeChecked();
    expect(searched()).toEqual([["customers/", { params: { search: "RAMESH", page_size: 20 } }]]);
  });

  it("keeps a customer found and picked through the next search", async () => {
    await searchCustomers("RAMESH");
    fireEvent.click(await screen.findByText("RAMESH JEWELLERS SURAT"));
    fireEvent.click(screen.getByRole("button", { name: "Customer: RAMESH JEWELLERS SURAT" }));
    get.mockImplementationOnce(() => Promise.resolve({ data: { results: [] } }));
    fireEvent.change(screen.getByPlaceholderText("Search Customer"), { target: { value: "SHREE" } });
    await new Promise((done) => setTimeout(done, 500));
    fireEvent.keyDown(screen.getByPlaceholderText("Search Customer"), { key: "Escape" });
    expect(screen.getByRole("button", { name: "Customer: RAMESH JEWELLERS SURAT" })).toBeInTheDocument();
  });

  it("asks once, for what was typed last, and nothing for a single letter", async () => {
    await searchCustomers("R");
    await new Promise((done) => setTimeout(done, 400));
    expect(searched()).toEqual([]);
    for (const text of ["RA", "RAM", "RAMESH"]) fireEvent.change(screen.getByPlaceholderText("Search Customer"), { target: { value: text } });
    expect(await screen.findByText("RAMESH JEWELLERS SURAT")).toBeInTheDocument();
    expect(searched()).toEqual([["customers/", { params: { search: "RAMESH", page_size: 20 } }]]);
  });

  it("finds one by GSTIN too", async () => {
    await searchCustomers("24AAAAA");
    expect(await screen.findByText("RAMESH JEWELLERS SURAT")).toBeInTheDocument();
  });

  // B-41: the server found them by mobile, and the picker's own filter, of name and GSTIN, hid them.
  it("finds one by mobile, which the picker doesn't show", async () => {
    await searchCustomers("98290");
    expect(await screen.findByText("RAMESH JEWELLERS SURAT")).toBeInTheDocument();
    expect(screen.queryByText(/9829012345/)).toBeNull();
  });

  // Review of B-41: a mobile typed as it's written on paper. The server matches the stored "9829012345", which holds
  // no space, and the picker's own filter hid the buyer either way.
  it("finds one by a mobile typed with a space, asking the server for it as stored", async () => {
    get.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      const q = String(config?.params?.search ?? "").toLowerCase();
      if (url !== "customers/" || !q) return answer(url, config);
      // As the server's search: the name, GSTIN or mobile holds what was asked.
      const all = [{ id: 1001, name: "RAMESH JEWELLERS SURAT", gst_number: "24AAAAA0000A1Z5", state_name: "GUJARAT", address: "Surat",
        pan_number: "", mobile_number: "9829012345" }];
      return Promise.resolve({ data: { results: all.filter((c) => [c.name, c.gst_number, c.mobile_number].some((f) => f.toLowerCase().includes(q))) } });
    });
    await searchCustomers("98290 12345");
    expect(await screen.findByText("RAMESH JEWELLERS SURAT")).toBeInTheDocument();
    expect(searched()).toEqual([["customers/", { params: { search: "9829012345", page_size: 20 } }]]);
  });

  it("finds one by a mobile written +91 98290 12345, asking the server for its 10 digits", async () => {
    get.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
      const q = String(config?.params?.search ?? "").toLowerCase();
      if (url !== "customers/" || !q) return answer(url, config);
      const all = [{ id: 1001, name: "RAMESH JEWELLERS SURAT", gst_number: "24AAAAA0000A1Z5", state_name: "GUJARAT", address: "Surat",
        pan_number: "", mobile_number: "9829012345" }];
      return Promise.resolve({ data: { results: all.filter((c) => [c.name, c.gst_number, c.mobile_number].some((f) => f.toLowerCase().includes(q))) } });
    });
    await searchCustomers("+91 98290 12345");
    expect(await screen.findByText("RAMESH JEWELLERS SURAT")).toBeInTheDocument();
    expect(searched()).toEqual([["customers/", { params: { search: "9829012345", page_size: 20 } }]]);
  });

  it("finds a customer it loaded by a mobile written 94140-12345 (review of B-41)", async () => {
    more.on = false;
    await searchCustomers("94140-12345");
    expect(screen.getByText("LOCAL BUYER")).toBeInTheDocument();
  });

  it("finds a customer it loaded by a mobile typed with a space (review of B-41)", async () => {
    more.on = false;
    await searchCustomers("94140 12345");
    expect(screen.getByText("LOCAL BUYER")).toBeInTheDocument();
  });

  it("finds a customer it loaded by mobile, without asking the server (B-41)", async () => {
    more.on = false;
    await searchCustomers("94140");
    expect(screen.getByText("LOCAL BUYER")).toBeInTheDocument();
    expect(screen.queryByText("No results found")).toBeNull();
    await new Promise((done) => setTimeout(done, 400));
    expect(searched()).toEqual([]);
  });

  // Review of G6: "No results found" while it asked sent the shop to New, and a failed search said nothing.
  it("says it's searching while it asks, not that there is no one", async () => {
    get.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) =>
      config?.params?.search ? new Promise(() => {}) : answer(url, config));
    await searchCustomers("RAMESH");
    expect(await screen.findByText("Searching all customers…")).toBeInTheDocument();
    expect(screen.queryByText("No results found")).toBeNull();
  });

  it("says so when the search fails", async () => {
    get.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) =>
      config?.params?.search ? Promise.reject(new Error("offline")) : answer(url, config));
    await searchCustomers("RAMESH");
    expect(await screen.findByText("Couldn't search all customers. Check the connection and type again.")).toBeInTheDocument();
  });

  it("asks the server nothing when the page has every customer", async () => {
    more.on = false;
    await searchCustomers("RAMESH");
    expect(screen.getByText("No results found")).toBeInTheDocument();
    await new Promise((done) => setTimeout(done, 500));
    expect(searched()).toEqual([]);
  });
});
