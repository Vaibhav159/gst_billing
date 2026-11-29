/**
 * The users page offers no change the server refuses (D-03): your own role and status, and the owner's account
 * unless you are the owner. A staff admin reset the owner's password and locked the owner out.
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

  it("lets an owner manage the owner's account", async () => {
    Object.assign(me, { id: "5", isOwner: true });
    open();
    expect(within(await row("The Owner")).getByTitle("Change role")).toBeInTheDocument();
  });
});
