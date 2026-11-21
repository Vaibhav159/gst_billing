/**
 * The import page's button looked disabled for a CSV of customers or products, grey with a "not allowed" cursor, yet
 * it worked (A-39): its look read a condition of the page's dead in-page preview. It looks as it is now.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const { post, store, toast } = vi.hoisted(() => ({
  toast: vi.fn(),
  post: vi.fn(),
  store: {
    businesses: { items: [{ id: "1", name: "AARAV JEWELLERS", gst_number: "08AARAV1234A1ZM" }] },
    customers: { items: [], refetch: () => {} },
    products: { items: [] },
  },
}));
vi.mock("@/hooks/useDataStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDataStore")>()),
  useBusinesses: () => store.businesses,
  useCustomers: () => store.customers,
  useProducts: () => store.products,
  fetchAllInvoices: async () => [],
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/utils/api", () => ({ default: { post, get: vi.fn(async () => ({ data: [] })) } }));

import ImportPage from "./ImportPage";

function upload(type: "customer" | "product" | "invoice", csv: string) {
  render(<MemoryRouter><ImportPage type={type} /></MemoryRouter>);
  fireEvent.change(document.getElementById("file-input")!,
    { target: { files: [new File([csv], "rows.csv", { type: "text/csv" })] } });
  return screen.getByRole("button", { name: /Import Records/ });
}

describe("the import page's button (A-39)", () => {
  it("a customer CSV's Import button is live and looks it (A-39)", () => {
    const button = upload("customer", "Name,Mobile\nRAJESH KUMAR,9876543210\n");
    expect(button).toBeEnabled();
    expect(button).toHaveClass("bg-primary", "text-primary-foreground");
    expect(button).not.toHaveClass("cursor-not-allowed");
  });

  it("a product CSV's is too", () => {
    const button = upload("product", "Product Name,HSN Code,GST Rate (%)\nDiamond Ring,71131910,3\n");
    expect(button).toBeEnabled();
    expect(button).toHaveClass("bg-primary");
    expect(button).not.toHaveClass("cursor-not-allowed");
  });

  it("while a CSV imports, its button is off and looks it", async () => {
    // Off while it imports, and looking it: the look follows the very condition that turns it off (A-39).
    let done: (value: unknown) => void = () => {};
    post.mockImplementationOnce(() => new Promise((resolve) => { done = resolve; }));
    fireEvent.click(upload("customer", "Name,Mobile\nRAJESH KUMAR,9876543210\n"));
    const button = await screen.findByRole("button", { name: /Importing/ });
    expect(button).toBeDisabled();
    expect(button).toHaveClass("bg-secondary/40", "text-muted-foreground", "cursor-not-allowed");
    expect(button).not.toHaveClass("bg-primary");
    await act(async () => done({ data: { created: 1, updated: 0, errors: [] } }));
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("the invoice page's button is off, and looks it", async () => {
    // Invoices import from the review page; a sheet with no bills stays here, its button off.
    render(<MemoryRouter><ImportPage type="invoice" /></MemoryRouter>);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
    fireEvent.change(document.getElementById("file-input")!, { target: { files: [new File(
      ["Bill No.,Invoice Date,Party Name,GST Number,Commodity,Qty (gm),Rate (₹/gm)\n"], "bills.csv", { type: "text/csv" })] } });
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "No Invoices Found" })));
    const button = screen.getByRole("button", { name: /Import Records/ });
    expect(button).toBeDisabled();
    expect(button).toHaveClass("bg-secondary/40", "text-muted-foreground", "cursor-not-allowed");
    expect(button).not.toHaveClass("bg-primary");
  });
});

describe("what the customer and product pages say after an import (full review of PR 2, R3-I3)", () => {
  // "Import Complete!" under a green tick, and "View Invoices", showed after an import that refused every row: once the
  // toast went, the page said the import worked. Titled by what happened, as the Backup wizard's result is (A-27).
  async function imported(type: "customer" | "product", reply: object) {
    post.mockResolvedValueOnce({ data: reply });
    const csv = type === "customer" ? "Name,GST Number\nANIL,08ABCDE1234F1Z9\n" : "Product Name,HSN Code,GST Rate (%)\nRing,71131910,3\n";
    const button = upload(type, csv);
    await act(async () => { fireEvent.click(button); });
  }

  // One outcome, one set of words: the toast said "Import done" over "Nothing imported", and "Imported with problems"
  // over "Import finished with errors" (re-check RC2-S1).
  const toasted = () => toast.mock.calls.at(-1)?.[0].title;

  it("a refused import: 'Nothing imported', its first reason, no tick and no View Invoices", async () => {
    await imported("customer", { customers_created: 0, errors: ["Row 2 (ANIL): its GSTIN is mistyped."], notes: [] });
    expect(screen.getByText("Nothing imported")).toBeInTheDocument();
    expect(toasted()).toBe("Nothing imported");
    expect(screen.getByText("Row 2 (ANIL): its GSTIN is mistyped.")).toBeInTheDocument();
    expect(screen.queryByText("Import Complete!")).toBeNull();
    expect(document.querySelector(".text-success")).toBeNull();
    expect(screen.queryByRole("link", { name: /View Invoices/ })).toBeNull();
    expect(screen.getByRole("link", { name: /View Customers/ })).toHaveAttribute("href", "/billing/customer/list");
  });

  it("an import with problems says so", async () => {
    await imported("customer", { customers_created: 1, errors: ["Row 3 (KAMLA): no name."], notes: [] });
    expect(screen.getByText("Import finished with errors")).toBeInTheDocument();
    expect(screen.queryByText("Import Complete!")).toBeNull();
    expect(toasted()).toBe("Import finished with errors");
  });

  it("an import that made nothing and refused nothing isn't complete either", async () => {
    await imported("customer", { customers_created: 0, errors: [], notes: ["ANIL: on file, linked to AARAV JEWELLERS."] });
    expect(screen.getByText("Nothing imported")).toBeInTheDocument();
    expect(screen.getByText("ANIL: on file, linked to AARAV JEWELLERS.")).toBeInTheDocument();
    expect(toasted()).toBe("Nothing imported");
  });

  it("a whole import is complete, and offers the page's own list", async () => {
    await imported("product", { products_created: 1, errors: [], notes: [] });
    expect(screen.getByText("Import Complete!")).toBeInTheDocument();
    expect(toasted()).toBe("Import Complete!");
    expect(screen.getByRole("link", { name: /View Products/ })).toHaveAttribute("href", "/billing/product/list");
  });
});
