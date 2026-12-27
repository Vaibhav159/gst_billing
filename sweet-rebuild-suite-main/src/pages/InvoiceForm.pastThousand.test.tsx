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
      { id: 1001, name: "RAMESH JEWELLERS SURAT", gst_number: "24AAAAA0000A1Z5", state_name: "GUJARAT", address: "Surat", pan_number: "" },
    ] } });
  }
  return Promise.resolve({ data: [] });
}
get.mockImplementation(answer);

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ create: vi.fn(), update: vi.fn() }),
  useBusinesses: () => ({ items: [{ id: "1", name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] }),
  useCustomers: () => ({ items: [{ id: "5", name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }], hasMore: more.on, create: vi.fn() }),
  useProducts: () => ({ items: [] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/utils/api", () => ({ default: { get, post: vi.fn() } }));

// jsdom lays nothing out, so it has no scrollIntoView for the option typing marks.
Element.prototype.scrollIntoView ??= () => {};

afterEach(() => { get.mockClear(); get.mockImplementation(answer); more.on = true; });

async function searchCustomers(text: string) {
  renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, "/billing/invoice/add");
  fireEvent.click(await screen.findByRole("button", { name: "Search Business" }));
  fireEvent.click(screen.getByText("KIRAN GOLD HOUSE"));
  fireEvent.click(screen.getByRole("button", { name: "Search Customer" }));
  fireEvent.change(screen.getByPlaceholderText("Search Customer"), { target: { value: text } });
}
const searched = () => get.mock.calls.filter(([url, config]) => url === "customers/" && config?.params?.search);

describe("the bill form's customer picker, past the customers it loads (B-08)", () => {
  it("finds a customer the page didn't load, and bills them as their record says", async () => {
    await searchCustomers("RAMESH");
    fireEvent.click(await screen.findByText("RAMESH JEWELLERS SURAT"));
    expect(screen.getByRole("button", { name: "RAMESH JEWELLERS SURAT" })).toBeInTheDocument();
    expect(screen.getByText("24AAAAA0000A1Z5", { selector: "p" })).toBeInTheDocument();
    // A registered dealer in another State starts "Sent to them": the form has their real record, not a name.
    expect(screen.getByRole("radio", { name: "Sent to the buyer · Gujarat (24)" })).toBeChecked();
    expect(searched()).toEqual([["customers/", { params: { search: "RAMESH", page_size: 20 } }]]);
  });

  it("keeps a customer found and picked through the next search", async () => {
    await searchCustomers("RAMESH");
    fireEvent.click(await screen.findByText("RAMESH JEWELLERS SURAT"));
    fireEvent.click(screen.getByRole("button", { name: "RAMESH JEWELLERS SURAT" }));
    get.mockImplementationOnce(() => Promise.resolve({ data: { results: [] } }));
    fireEvent.change(screen.getByPlaceholderText("Search Customer"), { target: { value: "SHREE" } });
    await new Promise((done) => setTimeout(done, 500));
    fireEvent.keyDown(screen.getByPlaceholderText("Search Customer"), { key: "Escape" });
    expect(screen.getByRole("button", { name: "RAMESH JEWELLERS SURAT" })).toBeInTheDocument();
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
