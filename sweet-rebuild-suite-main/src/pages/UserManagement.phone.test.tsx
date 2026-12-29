/**
 * User Management on a phone (P1-f; board 5, approved 7 Nov). The users were a 720 px table in a 358 px box: Role,
 * Status and the buttons were off the screen. On a phone each user is now a card: initial, name, @username and email,
 * the status badge, the Role select (or the role's badge), the buttons with 44 px to tap, and when they joined and
 * last signed in. Your own card and the owner's (unless you are the owner) say "You" or "Owner" and offer nothing,
 * as the table does (D-03). Tablets get the cards too (I-1); laptops and desktops keep the table. The page's width is
 * set on jsdom's window, which useIsMobile reads.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import UserManagement from "./UserManagement";

const { patch } = vi.hoisted(() => ({ patch: vi.fn(() => Promise.resolve({ data: {} })) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "2", username: "staff_admin", isOwner: false } }) }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canManageUsers: true, isAdmin: true, role: "admin" }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/utils/api", () => ({
  default: {
    get: vi.fn(() => Promise.resolve({ data: [
      { id: 1, username: "owner", full_name: "Vaibhav", email: "owner@example.com", role: "admin", is_active: true, is_owner: true,
        date_joined: "2026-04-01T10:00:00+05:30", last_login: "2026-11-07T09:00:00+05:30" },
      { id: 2, username: "staff_admin", full_name: "Staff Admin", email: "", role: "admin", is_active: true, is_owner: false,
        date_joined: "2026-05-02T10:00:00+05:30", last_login: "2026-11-06T09:00:00+05:30" },
      { id: 3, username: "ravi", full_name: "Ravi Sharma", email: "ravi@example.com", role: "editor", is_active: true, is_owner: false,
        date_joined: "2026-10-12T10:00:00+05:30", last_login: "2026-11-07T11:00:00+05:30" },
      { id: 4, username: "meena", full_name: "", email: "", role: "viewer", is_active: false, is_owner: false,
        date_joined: "2026-10-20T10:00:00+05:30", last_login: null },
    ] })),
    patch,
    post: vi.fn(),
  },
}));

const widthIs = (px: number) => Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: px });
beforeEach(() => widthIs(390));
afterEach(() => { widthIs(1024); patch.mockClear(); vi.restoreAllMocks(); });

const open = () => render(<MemoryRouter><UserManagement /></MemoryRouter>);
const card = async (name: string) => (await screen.findByText(name)).closest("li") as HTMLElement;

describe("User Management on a phone (P1-f)", () => {
  it("shows one card per user instead of the 720 px table", async () => {
    open();
    const list = await screen.findByRole("list", { name: "Users" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
    expect(screen.queryByRole("table")).toBeNull();

    const ravi = await card("Ravi Sharma");
    expect(within(ravi).getByText("R")).toBeInTheDocument();
    expect(within(ravi).getByText("@ravi · ravi@example.com")).toBeInTheDocument();
    expect(within(ravi).getByText("Active")).toBeInTheDocument();
    expect(within(ravi).getByRole("combobox", { name: "Role, Ravi Sharma" })).toHaveValue("editor");
    expect(within(ravi).getByRole("button", { name: "Deactivate Ravi Sharma" })).toHaveClass("h-11");
    expect(within(ravi).getByText("Joined 12 Oct 2026 · last login 07 Nov 2026")).toBeInTheDocument();

    const meena = await card("@meena");
    expect(within(meena).getByText("Inactive")).toBeInTheDocument();
    expect(within(meena).getByRole("button", { name: "Activate meena" })).toBeInTheDocument();
    expect(within(meena).getByText("Joined 20 Oct 2026 · last login never")).toBeInTheDocument();
  });

  it("changes a role and deactivates from the card, as the table does", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    open();
    const ravi = await card("Ravi Sharma");
    fireEvent.change(within(ravi).getByRole("combobox", { name: "Role, Ravi Sharma" }), { target: { value: "viewer" } });
    await waitFor(() => expect(patch).toHaveBeenCalledWith("users/", { user_id: 3, role: "viewer" }));
    fireEvent.click(within(ravi).getByRole("button", { name: "Deactivate Ravi Sharma" }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith("users/", { user_id: 3, is_active: false }));
  });

  it("offers nothing on your own card or the owner's, and says why", async () => {
    open();
    for (const [name, who, why] of [["Staff Admin", "You", /Another admin changes your role or status/],
                                    ["Vaibhav", "Owner", /Only the owner can change the owner's account/]] as const) {
      const mine = await card(name);
      expect(within(mine).getByText(who)).toBeInTheDocument();
      expect(within(mine).getByText(why)).toBeInTheDocument();
      expect(within(mine).queryByRole("combobox")).toBeNull();
      expect(within(mine).queryByRole("button")).toBeNull();
      expect(within(mine).getByText("Admin")).toBeInTheDocument();
    }
  });

  // On a tablet the table, with Set password, ran past its card: Deactivate was off screen until the table was swiped
  // sideways (I-1).
  it.each([768, 820, 834, 1023])("shows the cards on a tablet too, at %i px (I-1)", async (px) => {
    widthIs(px);
    open();
    const list = await screen.findByRole("list", { name: "Users" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it.each([1024, 1280])("keeps the table on a laptop or desktop, at %i px", async (px) => {
    widthIs(px);
    open();
    expect(await screen.findByRole("table")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Users" })).toBeNull();
  });
});
