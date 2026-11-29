/**
 * The firm form takes a pasted mobile number whole (D-23), as the customer form does: its 10-character limit cut
 * "+91 98765 43210" before the digits were taken.
 */
import { fireEvent, screen } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { describe, expect, it, vi } from "vitest";
import BusinessForm from "./BusinessForm";

// The same objects on every render: the form sets itself from what the hooks hand back.
const { perm, none } = vi.hoisted(() => ({ perm: { isAdmin: true, canDelete: true }, none: { item: undefined } }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perm }));
vi.mock("@/hooks/useDataStore", () => ({
  useBusinesses: () => ({ create: vi.fn(), update: vi.fn() }),
  useBusiness: () => none,
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })) } }));

describe("the firm form's mobile number (D-23)", () => {
  it("takes a pasted number with +91 and spaces as its 10 digits", () => {
    renderAt("/billing/business/new", <BusinessForm />, "/billing/business/new");
    const mobile = screen.getByPlaceholderText("10-digit number");
    expect(mobile).not.toHaveAttribute("maxlength");
    fireEvent.change(mobile, { target: { value: "+91 98765 43210" } });
    expect(mobile).toHaveValue("9876543210");
  });

  it("refuses a landline typed as a mobile (review of G8, S6)", async () => {
    renderAt("/billing/business/new", <BusinessForm />, "/billing/business/new");
    const mobile = screen.getByPlaceholderText("10-digit number");
    fireEvent.change(mobile, { target: { value: "0141 2345678" } });
    fireEvent.submit(mobile.closest("form")!);
    expect(await screen.findByText("Enter a 10-digit mobile number, starting with 6, 7, 8 or 9.")).toBeInTheDocument();
  });
});
