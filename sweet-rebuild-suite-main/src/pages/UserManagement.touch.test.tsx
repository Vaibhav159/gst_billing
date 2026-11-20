/**
 * 44 px to tap on the users table's Change role and Deactivate buttons, drawn as before at 26×26 (D-25). IconButton's
 * 44×44 box would make each row 10 px taller and its hover square bigger, so each button gets an invisible ::after
 * instead: 9 px above and below, 16 px outward across the cell's 16 px padding (20 px before I-1), and 2 px into the
 * 4 px between two, where the areas meet without overlapping. Set password (D-24) sits between them, 32 px tall: its
 * area reaches 6 px above and below and 2 px into each gap. An ::after starts inside its 1 px border, so its insets are
 * 1 px more (S-1; they were not, and it had 42 px). jsdom lays nothing out, so this checks the classes.
 */
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import UserManagement from "./UserManagement";

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "2", username: "staff_admin", isOwner: false } }) }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canManageUsers: true, isAdmin: true, role: "admin" }) }));
vi.mock("@/utils/api", () => ({
  default: {
    get: vi.fn(() => Promise.resolve({ data: [
      { id: 2, username: "staff_admin", full_name: "Staff Admin", email: "", role: "admin", is_active: true, is_owner: false, date_joined: "", last_login: null },
      { id: 3, username: "ravi", full_name: "Ravi Sharma", email: "ravi@example.com", role: "editor", is_active: true, is_owner: false, date_joined: "", last_login: null },
    ] })),
    patch: vi.fn(),
    post: vi.fn(),
  },
}));

describe("the users table's buttons (D-25)", () => {
  it("each has 44 px to tap, meeting the next one's in the 4 px between them", async () => {
    render(<MemoryRouter><UserManagement /></MemoryRouter>);
    const row = (await screen.findByText("Ravi Sharma")).closest("tr")!;
    expect(within(row).getByTitle("Change role")).toHaveClass(
      "relative", "after:absolute", "after:-inset-y-[9px]", "after:-left-4", "after:-right-0.5");
    expect(within(row).getByRole("button", { name: "Set password" })).toHaveClass(
      "relative", "after:absolute", "after:-inset-y-[7px]", "after:-inset-x-[3px]", "h-8", "border");
    expect(within(row).getByTitle("Deactivate")).toHaveClass(
      "relative", "after:absolute", "after:-inset-y-[9px]", "after:-left-0.5", "after:-right-4");
    // Drawn as before: the same 26 px buttons, 4 px apart.
    expect(within(row).getByTitle("Change role")).toHaveClass("p-1.5");
    expect(within(row).getByTitle("Change role").parentElement).toHaveClass("gap-1");
  });

  // The areas above are one-sided, so they hold only in this order: the pencil's reaches out to the left, Deactivate's
  // to the right, and Set password's into both gaps (review 2's S-4, review 4's S7).
  it("keeps the order the areas are built for: pencil, Set password, Deactivate", async () => {
    render(<MemoryRouter><UserManagement /></MemoryRouter>);
    const row = (await screen.findByText("Ravi Sharma")).closest("tr")!;
    expect(within(row).getAllByRole("button").map((b) => b.title || b.textContent?.trim()))
      .toEqual(["Change role", "Set password", "Deactivate"]);
  });

  it("keeps the You note's screen-reader text inside the table's scroller (the page was 59 px wide at 768)", async () => {
    render(<MemoryRouter><UserManagement /></MemoryRouter>);
    const mine = (await screen.findByText("Staff Admin")).closest("tr")!;
    // The sr-only text is absolutely placed: with no positioned ancestor the scroller didn't clip it, and the page
    // grew to 827 px at 768. Its note is its containing block now.
    const said = within(mine).getByText(/Another admin changes your role or status/);
    expect(said).toHaveClass("sr-only");
    expect(said.parentElement).toHaveClass("relative");
  });
});
