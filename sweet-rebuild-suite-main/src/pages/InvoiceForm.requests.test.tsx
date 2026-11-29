/**
 * What the bill form asks the server for (B-24). Each new bill loaded 50 bills it never shows, and its two Quick Add
 * pop-ups, closed, loaded the customers, the products and the firms again: about 700 KB a bill at 1,000 customers,
 * on a database plan with 5 GB of transfer a month. Only @/utils/api is stood in for, so the real data hooks run.
 */
import { act, fireEvent, screen } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InvoiceForm from "./InvoiceForm";

const { get, post } = vi.hoisted(() => ({
  get: vi.fn((url: string) => {
    const path = url.split("?")[0];
    if (path === "businesses/") {
      return Promise.resolve({ data: { results: [{ id: 1, name: "KIRAN GOLD HOUSE", gst_number: "08AAGPL3375F1ZO", state_name: "RAJASTHAN" }] } });
    }
    if (path === "customers/") return Promise.resolve({ data: { results: [{ id: 5, name: "LOCAL BUYER", gst_number: "", state_name: "RAJASTHAN" }] } });
    if (path === "products/") return Promise.resolve({ data: { results: [{ id: 7, name: "Gold Ornaments 22K", hsn_code: "711319", gst_tax_rate: "0.0300" }] } });
    return Promise.resolve({ data: [] });
  }),
  post: vi.fn(),
}));
vi.mock("@/utils/api", () => ({ default: { get, post } }));

beforeEach(() => localStorage.setItem("gst_access_token", "token"));
afterEach(() => { localStorage.clear(); get.mockClear(); post.mockReset(); });

/** Every request for this path, as asked. */
const asked = (path: string) => get.mock.calls.map(([url]) => String(url)).filter((url) => url.split("?")[0] === path);

async function openForm() {
  renderAt("/billing/invoice/add", <InvoiceForm mode="create" />, "/billing/invoice/add");
  await screen.findByText("Invoice Details");
  // Every answer in, so a request made late would be counted.
  await act(() => new Promise((done) => setTimeout(done, 20)));
}

describe("the bill form's requests (B-24)", () => {
  it("loads the firms, the customers and the products once each, and no bills", async () => {
    await openForm();
    expect({ bills: asked("invoices/"), customers: asked("customers/"), products: asked("products/"), firms: asked("businesses/") })
      .toEqual({ bills: [], customers: ["customers/?page_size=1000"], products: ["products/?page_size=1000"], firms: ["businesses/"] });
  });

  it("loads nothing more when Quick Add customer or Quick Add product opens", async () => {
    await openForm();
    const before = get.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: /^New$/ }));
    await screen.findByPlaceholderText("Customer name");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: /^Product$/ }));
    await screen.findByPlaceholderText("Product name");
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(get.mock.calls.slice(before)).toEqual([]);
  });

  it("links a customer added with New to the form's firms, and picks them", async () => {
    post.mockResolvedValueOnce({ data: { id: 77, name: "Ramesh Kumar", gst_number: "", state_name: "RAJASTHAN", mobile_number: "",
      address: "", pan_number: "" } });
    await openForm();
    fireEvent.click(screen.getByRole("button", { name: /^New$/ }));
    fireEvent.change(await screen.findByPlaceholderText("Customer name"), { target: { value: "Ramesh Kumar" } });
    fireEvent.click(screen.getByRole("button", { name: /Create Customer/ }));
    expect(await screen.findByText("Ramesh Kumar")).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith("customers/", expect.objectContaining({ name: "Ramesh Kumar", businesses: [1] }));
    expect(asked("businesses/")).toHaveLength(1);
  });
});
