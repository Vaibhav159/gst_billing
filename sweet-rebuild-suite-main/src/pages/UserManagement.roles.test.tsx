/**
 * The users page asks the server for nobody's list unless you are an admin (D-14). It asked first and checked the role
 * after: an editor or a viewer who opened it sent a request the server refuses (AdminOnlyPermission), and its 403
 * toast "Failed to load users" sat under "Access Denied".
 */
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { who, get, toast } = vi.hoisted(() => ({
  who: { role: "viewer" },
  get: vi.fn(() => Promise.resolve({ data: [] })),
  toast: vi.fn(),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "2", username: "someone", role: who.role } }) }));
vi.mock("@/utils/api", () => ({ default: { get, patch: vi.fn(), post: vi.fn() } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

import UserManagement from "./UserManagement";

afterEach(() => { who.role = "viewer"; get.mockClear(); toast.mockClear(); });

const open = (role: string) => { who.role = role; render(<MemoryRouter><UserManagement /></MemoryRouter>); };

describe("the users page (D-14)", () => {
  it.each(["viewer", "editor"])("asks for no users for the %s, and says only that the page is an admin's", async (role) => {
    open(role);
    expect(screen.getByText("Access Denied")).toBeInTheDocument();
    // Its effect has run by now: nothing was asked, and no 403 toast came.
    await new Promise((r) => setTimeout(r, 0));
    expect(get).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it("asks for the users once for an admin", async () => {
    open("admin");
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    expect(get).toHaveBeenCalledWith("users/");
  });
});
