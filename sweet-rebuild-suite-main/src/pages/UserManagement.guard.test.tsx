/**
 * The users page offers no change the server refuses (D-03): your own role and status, and unless you are the owner,
 * the owner's account or one with Django admin access (is_staff; review 4's S4). A staff admin reset the owner's
 * password and locked the owner out.
 */
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import UserManagement from "./UserManagement";

const { me } = vi.hoisted(() => ({ me: { id: "2", username: "staff_admin", role: "admin", isOwner: false } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: me }) }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canManageUsers: true, isAdmin: true, role: "admin" }) }));
vi.mock("@/utils/api", () => ({
  default: {
    get: vi.fn(() => Promise.resolve({ data: [
      { id: 1, username: "owner", full_name: "The Owner", email: "", role: "admin", is_active: true, is_owner: true, date_joined: "", last_login: null },
      { id: 2, username: "staff_admin", full_name: "Staff Admin", email: "", role: "admin", is_active: true, is_owner: false, date_joined: "", last_login: null },
      { id: 3, username: "staff_editor", full_name: "Staff Editor", email: "", role: "editor", is_active: true, is_owner: false, date_joined: "", last_login: null },
      { id: 4, username: "accountant", full_name: "The Accountant", email: "", role: "viewer", is_active: true, is_owner: false, is_staff: true, date_joined: "", last_login: null },
    ] })),
    patch: vi.fn(),
    post: vi.fn(),
  },
}));

afterEach(() => Object.assign(me, { id: "2", isOwner: false }));

const row = async (name: string) => (await screen.findByText(name)).closest("tr")!;
const open = () => render(<MemoryRouter><UserManagement /></MemoryRouter>);

describe("the users page (D-03)", () => {
  it("offers no change to your own role or status", async () => {
    open();
    const mine = await row("Staff Admin");
    expect(within(mine).queryByTitle("Change role")).toBeNull();
    expect(within(mine).queryByTitle("Deactivate")).toBeNull();
    expect(within(mine).getByText("You")).toBeInTheDocument();
    // Said, not only in a tooltip a keyboard or a touch never reaches (review of G7).
    expect(within(mine).getByText(/Another admin changes your role or status/)).toBeVisible();
  });

  it("offers no change to the owner's account, unless you are the owner", async () => {
    open();
    const owner = await row("The Owner");
    expect(within(owner).queryByTitle("Change role")).toBeNull();
    expect(within(owner).queryByTitle("Deactivate")).toBeNull();
    expect(within(owner).getByText("Owner")).toBeInTheDocument();
    expect(within(owner).getByText(/Only the owner can change the owner's account/)).toBeVisible();
    expect(within(await row("Staff Editor")).getByTitle("Change role")).toBeInTheDocument();
  });

  // Their password and status, not their role: an owner is an admin whatever role is picked, and the server refuses
  // the change (review "wave", W2). The role shows as the locked rows show it.
  it("lets an owner set another owner's password and status, and shows their role as it is", async () => {
    Object.assign(me, { id: "5", isOwner: true });
    open();
    const owner = await row("The Owner");
    expect(within(owner).queryByTitle("Change role")).toBeNull();
    expect(within(owner).getByText("Admin")).toHaveClass("premium-badge");
    expect(within(owner).getByRole("button", { name: "Set password" })).toBeInTheDocument();
    expect(within(owner).getByTitle("Deactivate")).toBeInTheDocument();
    // First in the cell, Set password's 44 px reach across the cell's padding, as the pencil's do (D-25).
    expect(within(owner).getByRole("button", { name: "Set password" })).toHaveClass("after:-left-[17px]", "after:-right-[3px]");
    expect(within(await row("Staff Editor")).getByTitle("Change role")).toBeInTheDocument();
  });

  it("offers no Role select on another owner's card either", async () => {
    Object.assign(me, { id: "5", isOwner: true });
    const width = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });
    try {
      open();
      const owner = (await screen.findByText("The Owner")).closest("li")!;
      expect(within(owner).queryByRole("combobox")).toBeNull();
      expect(within(owner).getByText("Admin")).toHaveClass("premium-badge");
      expect(within(owner).getByRole("button", { name: "Set password, The Owner" })).toBeInTheDocument();
      expect(within(owner).getByRole("button", { name: "Deactivate The Owner" })).toBeInTheDocument();
      expect(within((await screen.findByText("Staff Editor")).closest("li")!).getByRole("combobox")).toHaveValue("editor");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
    }
  });

  // An accountant given a Django admin login: a staff admin could set its password and enter the Django admin as it.
  // The server now refuses that to everyone but the owner (review 4's S4).
  it("offers no change to an account with Django admin access, unless you are the owner", async () => {
    open();
    const staff = await row("The Accountant");
    expect(within(staff).queryByTitle("Change role")).toBeNull();
    expect(within(staff).queryByTitle("Deactivate")).toBeNull();
    expect(within(staff).queryByRole("button", { name: "Set password" })).toBeNull();
    expect(within(staff).getByText("Owner only")).toBeInTheDocument();
    expect(within(staff).getByText(/Only the owner can change an account with Django admin access/)).toBeVisible();
    // Accounts without it are offered as before.
    expect(within(await row("Staff Editor")).getByRole("button", { name: "Set password" })).toBeInTheDocument();
  });

  it("lets an owner manage an account with Django admin access", async () => {
    Object.assign(me, { id: "5", isOwner: true });
    open();
    const staff = await row("The Accountant");
    expect(within(staff).getByTitle("Change role")).toBeInTheDocument();
    expect(within(staff).getByRole("button", { name: "Set password" })).toBeInTheDocument();
    expect(within(staff).queryByText("Owner only")).toBeNull();
  });
});
