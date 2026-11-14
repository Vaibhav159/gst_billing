/**
 * The customer form takes a pasted mobile number whole (D-23): its 10-character limit cut "+91 98765 43210" before the
 * digits were taken.
 */
import { fireEvent, screen } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { describe, expect, it, vi } from "vitest";
import CustomerForm from "./CustomerForm";

// The same object on every render: the form sets itself from what the hook hands back.
const { current } = vi.hoisted(() => ({ current: { customer: { item: undefined as unknown, isLoading: false } } }));
vi.mock("@/hooks/useDataStore", () => ({
  useCustomers: () => ({ items: [], create: vi.fn(), update: vi.fn() }),
  useCustomer: () => current.customer,
  useBusinesses: () => ({ items: [] }),
  useInvoices: () => ({ items: [] }),
}));
// The form reads who may merge (D-26).
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ isAdmin: true }) }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));

describe("the customer form's mobile number (D-23)", () => {
  it("takes a pasted number with +91 and spaces as its 10 digits", () => {
    renderAt("/billing/customer/new", <CustomerForm />, "/billing/customer/new");
    const mobile = screen.getByPlaceholderText("10-digit number");
    expect(mobile).not.toHaveAttribute("maxlength");
    fireEvent.change(mobile, { target: { value: "+91 98765 43210" } });
    expect(mobile).toHaveValue("9876543210");
  });

  it("refuses a landline typed as a mobile (review of G8, S6)", async () => {
    renderAt("/billing/customer/new", <CustomerForm />, "/billing/customer/new");
    fireEvent.change(screen.getByPlaceholderText("e.g. Rajesh Kumar"), { target: { value: "ASHA" } });
    const mobile = screen.getByPlaceholderText("10-digit number");
    // "0141 2345678" passed as 1412345678.
    fireEvent.change(mobile, { target: { value: "0141 2345678" } });
    fireEvent.submit(mobile.closest("form")!);
    expect(await screen.findByText("Enter a 10-digit mobile number, starting with 6, 7, 8 or 9.")).toBeInTheDocument();
  });

  it("keeps a number on file from before the check while it's unchanged", async () => {
    current.customer = { item: { id: "4", name: "ASHA", mobile_number: "1412345678", businesses: [] }, isLoading: false };
    try {
      renderAt("/billing/customer/edit/:id", <CustomerForm />, "/billing/customer/edit/4");
      fireEvent.change(await screen.findByDisplayValue("ASHA"), { target: { value: "ASHA DEVI" } });
      fireEvent.submit(screen.getByPlaceholderText("10-digit number").closest("form")!);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(screen.queryByText("Enter a 10-digit mobile number, starting with 6, 7, 8 or 9.")).toBeNull();
    } finally {
      current.customer = { item: undefined, isLoading: false };
    }
  });
});
