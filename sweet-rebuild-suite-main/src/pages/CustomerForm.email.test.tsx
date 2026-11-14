/**
 * The customer form takes an e-mail the server takes, and no other, as the firm form does (D-28's twin, review S6):
 * "a@b.c" passed its "x@y.z" check and came back as the server's "email: Enter a valid email address.".
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderAt } from "@/test/renderRoutes";
import { afterEach, describe, expect, it, vi } from "vitest";
import CustomerForm from "./CustomerForm";

const { create } = vi.hoisted(() => ({ create: vi.fn().mockResolvedValue({ id: 31 }) }));
vi.mock("@/hooks/useDataStore", () => ({
  useCustomers: () => ({ items: [], create, update: vi.fn() }),
  useCustomer: () => ({ item: undefined, isLoading: false }),
  useBusinesses: () => ({ items: [] }),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ isAdmin: true }) }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));

afterEach(() => create.mockClear());

function save(email: string) {
  renderAt("/billing/customer/new", <CustomerForm />);
  fireEvent.change(screen.getByPlaceholderText("e.g. Rajesh Kumar"), { target: { value: "ASHA DEVI" } });
  fireEvent.change(screen.getByPlaceholderText("email@example.com"), { target: { value: email } });
  fireEvent.click(screen.getByRole("button", { name: /Create Customer/ }));
}

describe("the customer form's e-mail (D-28's twin)", () => {
  it("refuses one the server refuses", async () => {
    save("a@b.c");
    expect(await screen.findByText("Enter valid email")).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });

  it("takes at most 255 characters, as the server stores (round-2 review S-1)", () => {
    renderAt("/billing/customer/new", <CustomerForm />);
    expect(screen.getByPlaceholderText("email@example.com")).toHaveAttribute("maxlength", "255");
  });

  it("takes one the server takes", async () => {
    save("asha@example.co.in");
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ email: "asha@example.co.in" })));
  });
});
