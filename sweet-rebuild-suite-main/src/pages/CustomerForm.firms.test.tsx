/**
 * Each firm card on the customer form ticks and unticks on its own, by mouse and by keyboard (D-12). The cards had no
 * checkbox and no handler: clicking KIRAN left "0 of 3 selected", only Select All changed anything, and the keyboard
 * couldn't reach them. A customer linked to no firm drops out of the firm filter and the firm's page.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import CustomerForm from "./CustomerForm";
import { renderAt } from "@/test/renderRoutes";

const { create } = vi.hoisted(() => ({ create: vi.fn().mockResolvedValue({ id: 31 }) }));

vi.mock("@/hooks/useDataStore", () => ({
  useCustomers: () => ({ items: [], create, update: vi.fn() }),
  useCustomer: () => ({ item: undefined, isLoading: false }),
  useBusinesses: () => ({ items: [
    { id: 7, name: "KIRAN GOLD HOUSE", state_name: "RAJASTHAN", gst_number: "08AAAAA0000A1Z5" },
    { id: 8, name: "LODHA JEWELLERS", state_name: "RAJASTHAN", gst_number: "08BBBBB0000B1Z5" },
    { id: 9, name: "SHARMA GOLD", state_name: "GUJARAT", gst_number: "24CCCCC0000C1Z5" },
  ] }),
  useInvoices: () => ({ items: [] }),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ isAdmin: true }) }));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn() } }));

const open = () => renderAt("/billing/customer/new", <CustomerForm />);
const firm = (name: RegExp) => screen.getByRole("checkbox", { name });
const card = (name: string) => screen.getByText(name).closest("label")!;
const selected = () => screen.getByText(/of 3 selected/).textContent;

describe("the customer form's firm cards (D-12)", () => {
  it("tick and untick one firm by a click on its card", () => {
    open();
    fireEvent.click(card("LODHA JEWELLERS"));
    expect(selected()).toBe("1 of 3 selected");
    expect(firm(/LODHA JEWELLERS/)).toBeChecked();
    expect(firm(/KIRAN GOLD HOUSE/)).not.toBeChecked();
    fireEvent.click(card("LODHA JEWELLERS"));
    expect(selected()).toBe("0 of 3 selected");
    expect(firm(/LODHA JEWELLERS/)).not.toBeChecked();
  });

  it("each hold a real checkbox the keyboard reaches, named by the firm, with a focus ring on the card", () => {
    open();
    const kiran = firm(/KIRAN GOLD HOUSE/);
    expect(kiran).not.toHaveAttribute("tabindex", "-1");
    expect(kiran).not.toBeDisabled();
    kiran.focus();
    expect(kiran).toHaveFocus();
    // Space on a checkbox clicks it.
    fireEvent.click(kiran);
    expect(kiran).toBeChecked();
    expect(selected()).toBe("1 of 3 selected");
    expect(card("KIRAN GOLD HOUSE").className).toContain("has-[:focus-visible]:ring-2");
  });

  it("keep Select All working, and one can be unticked after it", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: /Select All/ }));
    expect(selected()).toBe("3 of 3 selected");
    fireEvent.click(card("KIRAN GOLD HOUSE"));
    expect(selected()).toBe("2 of 3 selected");
    expect(screen.getByRole("button", { name: /Select All/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Select All/ }));
    expect(selected()).toBe("3 of 3 selected");
    fireEvent.click(screen.getByRole("button", { name: /Deselect All/ }));
    expect(selected()).toBe("0 of 3 selected");
  });

  it("mark the form changed, and the customer is saved with the firms ticked", async () => {
    open();
    fireEvent.click(card("SHARMA GOLD"));
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("e.g. Rajesh Kumar"), { target: { value: "ASHA DEVI" } });
    fireEvent.click(screen.getByRole("button", { name: /Create Customer/ }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: "ASHA DEVI", businesses: ["9"] })));
  });

  it("sit in a group named for them, for a screen reader (review S7)", () => {
    open();
    const group = screen.getByRole("group", { name: "Associated Businesses" });
    expect(within(group).getAllByRole("checkbox")).toHaveLength(3);
  });
});
