/**
 * The set-password dialog keeps naming its person while it closes (review of D-24): for the 200 ms the closing takes,
 * its title read "Set 's password". The dialog primitive is replaced here by one that stays drawn once closed, as the
 * real one does through its closing animation (jsdom runs none).
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: { get: vi.fn(), patch: vi.fn(), post: vi.fn() } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "2", username: "staff_admin", role: "admin" } }) }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canManageUsers: true, isAdmin: true, role: "admin" }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/utils/api", () => ({ default: api }));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogContent: ({ children }: { children: React.ReactNode }) => <div role="dialog">{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
}));

import UserManagement from "./UserManagement";

describe("the set-password dialog's title (review of D-24)", () => {
  it("still names Ravi while it closes", async () => {
    api.get.mockResolvedValue({ data: [{
      id: 3, username: "ravi", first_name: "Ravi", last_name: "Sharma", full_name: "Ravi Sharma", email: "", role: "editor",
      is_active: true, is_owner: false, date_joined: "2026-10-12T10:00:00+05:30", last_login: null,
    }] });
    api.patch.mockResolvedValue({ data: {} });
    render(<MemoryRouter><UserManagement /></MemoryRouter>);
    const row = (await screen.findByText("Ravi Sharma")).closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "Set password" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("New password"), { target: { value: "Teak-Drawer-77" } });
    fireEvent.change(within(dialog).getByLabelText("Again"), { target: { value: "Teak-Drawer-77" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Set password" }));
    await waitFor(() => expect(api.patch).toHaveBeenCalled());
    // Closed now: what the closing animation shows.
    await waitFor(() => expect(within(dialog).getByRole("heading")).toHaveTextContent("Set Ravi's password"));
    expect(within(dialog).getByRole("heading")).not.toHaveTextContent("Set 's password");
  });
});
