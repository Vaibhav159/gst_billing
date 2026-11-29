/**
 * The Merge Customers pop-up shows both customers' GSTIN and State, what the one kept takes from the other, and that
 * their bills keep the details they were made with. When they differ in GSTIN or State it asks first (D-04): merging
 * moved a dealer's sale to B2C and re-filed an IGST sale with no warning.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Outlet } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import CustomerList from "./CustomerList";
import CustomerForm from "./CustomerForm";
import { renderRoutes } from "@/test/renderRoutes";

const { post, customers } = vi.hoisted(() => ({
  post: vi.fn(),
  customers: [
    { id: "5", name: "RAMESH JEWELLERS", gst_number: "24AAAAA0000A1Z5", state_name: "GUJARAT", mobile_number: "", address: "Surat", businesses: [] },
    { id: "6", name: "Ramesh Jewellers", gst_number: "", state_name: "MAHARASHTRA", mobile_number: "", businesses: [] },
    { id: "7", name: "Ramesh Jewellers Surat", gst_number: "", state_name: "GUJARAT", mobile_number: "", businesses: [] },
  ],
}));

vi.mock("@/hooks/useDataStore", () => ({
  useCustomers: () => ({ items: customers, totalCount: customers.length, hasMore: false, loadMore: vi.fn(), isLoadingMore: false, create: vi.fn(), update: vi.fn(), remove: vi.fn(), isLoading: false, error: null, refetch: vi.fn() }),
  useCustomer: (id?: string) => ({ item: customers.find((c) => c.id === id) }),
  useBusinesses: () => ({ items: [], isLoading: false }),
  useInvoices: () => ({ items: [] }),
  generateId: (prefix: string) => `${prefix}1`,
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canDelete: true, canEdit: true, isAdmin: true, role: "admin" }) }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post } }));

afterEach(() => post.mockReset());

const Layout = () => <Outlet context={{ selectedFY: "2026-27", setSelectedFY: () => {} }} />;
const open = (path: string, element: React.ReactNode) => renderRoutes([{ element: <Layout />, children: [{ path, element }] }], [path]);
const dialog = () => screen.getByRole("dialog", { name: "Merge customers" });
const pick = (name: string) => fireEvent.click(within(dialog()).getByText(name, { selector: "p" }));

async function onTheList() {
  open("/billing/customer/list", <CustomerList />);
  fireEvent.click(await screen.findByRole("button", { name: /^Merge$/ }));
}

describe("Merge Customers on the list (D-04)", () => {
  it("shows each customer's GSTIN in the list", async () => {
    await onTheList();
    expect(within(dialog()).getByText("24AAAAA0000A1Z5")).toBeInTheDocument();
  });

  it("shows both customers' GSTIN and State, and asks first when they differ", async () => {
    post.mockResolvedValue({ data: { message: "merged" } });
    await onTheList();
    pick("RAMESH JEWELLERS");
    pick("Ramesh Jewellers");
    const review = within(dialog()).getByRole("region", { name: "Merge review" });
    expect(review).toHaveTextContent("GSTIN24AAAAA0000A1Z5—");
    expect(review).toHaveTextContent("StateGujaratMaharashtra");
    expect(review).toHaveTextContent("They differ in State");
    expect(review).toHaveTextContent("Each bill keeps the GSTIN and State it was made with.");
    fireEvent.click(within(dialog()).getByRole("button", { name: /Merge anyway/ }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("customers/merge/", { source_id: "5", target_id: "6", confirm: true }));
  });

  it("tells whose GSTIN and State each is, to a screen reader too (review of D-04)", async () => {
    await onTheList();
    pick("RAMESH JEWELLERS");
    pick("Ramesh Jewellers");
    const table = within(within(dialog()).getByRole("region", { name: "Merge review" })).getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["RAMESH JEWELLERS", "Ramesh Jewellers"]);
    const gstin = within(table).getByRole("row", { name: /^GSTIN/ });
    expect(within(gstin).getByRole("rowheader")).toHaveTextContent("GSTIN");
    expect(within(gstin).getAllByRole("cell").map((c) => c.textContent)).toEqual(["24AAAAA0000A1Z5", "—"]);
    const state = within(table).getByRole("row", { name: /^State/ });
    expect(within(state).getAllByRole("cell").map((c) => c.textContent)).toEqual(["Gujarat", "Maharashtra"]);
  });

  it("says what the one kept takes, and merges without asking when they agree", async () => {
    post.mockResolvedValue({ data: { message: "merged" } });
    await onTheList();
    pick("RAMESH JEWELLERS");
    pick("Ramesh Jewellers Surat");
    const review = within(dialog()).getByRole("region", { name: "Merge review" });
    expect(review).toHaveTextContent("Ramesh Jewellers Surat takes the GSTIN and address of RAMESH JEWELLERS.");
    expect(review).not.toHaveTextContent("They differ");
    fireEvent.click(within(dialog()).getByRole("button", { name: /^Merge Customers$/ }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("customers/merge/", { source_id: "5", target_id: "7" }));
  });

  it("asks first when the server finds a difference the list didn't know", async () => {
    post.mockRejectedValueOnce({ response: { status: 409, data: { error: "They differ in GSTIN", needs_confirm: true, differences: { gst_number: ["a", "b"] } } } });
    await onTheList();
    pick("RAMESH JEWELLERS");
    pick("Ramesh Jewellers Surat");
    fireEvent.click(within(dialog()).getByRole("button", { name: /^Merge Customers$/ }));
    expect(await within(dialog()).findByRole("button", { name: /Merge anyway/ })).toBeInTheDocument();
    expect(within(dialog()).getByRole("region", { name: "Merge review" })).toHaveTextContent("They differ: merge only if they're one party.");
    // Another pick is asked about afresh.
    pick("Ramesh Jewellers Surat");
    pick("Ramesh Jewellers Surat");
    expect(within(dialog()).getByRole("button", { name: /^Merge Customers$/ })).toBeInTheDocument();
  });
});

describe("Merge Customers on the customer form (D-04)", () => {
  it("shows both customers' GSTIN and State, and asks first when they differ", async () => {
    post.mockResolvedValue({ data: { message: "merged" } });
    renderRoutes([{ element: <Layout />, children: [{ path: "/billing/customer/edit/:id", element: <CustomerForm /> }] }], ["/billing/customer/edit/5"]);
    fireEvent.click(screen.getAllByRole("button", { name: /Merge/ }).find((b) => /Merge (Existing|Customer)/.test(b.textContent || ""))!);
    expect(within(dialog()).getAllByText("No GSTIN").length).toBeGreaterThan(0);
    pick("Ramesh Jewellers");
    const review = within(dialog()).getByRole("region", { name: "Merge review" });
    expect(review).toHaveTextContent("StateGujaratMaharashtra");
    fireEvent.click(within(dialog()).getByRole("button", { name: /Merge anyway/ }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("customers/merge/", { source_id: "5", target_id: "6", confirm: true }));
  });

  it("asks first when the server finds a difference the form didn't know, and afresh for another pick", async () => {
    post.mockRejectedValueOnce({ response: { status: 409, data: { error: "They differ in GSTIN", needs_confirm: true } } });
    renderRoutes([{ element: <Layout />, children: [{ path: "/billing/customer/edit/:id", element: <CustomerForm /> }] }], ["/billing/customer/edit/5"]);
    fireEvent.click(screen.getAllByRole("button", { name: /Merge/ }).find((b) => /Merge (Existing|Customer)/.test(b.textContent || ""))!);
    pick("Ramesh Jewellers Surat");
    fireEvent.click(within(dialog()).getByRole("button", { name: /^Merge Customers$/ }));
    expect(await within(dialog()).findByRole("button", { name: /Merge anyway/ })).toBeInTheDocument();
    pick("Ramesh Jewellers Surat");
    pick("Ramesh Jewellers Surat");
    expect(within(dialog()).getByRole("button", { name: /^Merge Customers$/ })).toBeInTheDocument();
  });
});
