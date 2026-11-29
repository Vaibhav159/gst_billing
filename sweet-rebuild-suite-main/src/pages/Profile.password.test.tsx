/**
 * You change your own password on Profile (D-24): the current one, then the new one twice. Nobody could before, short
 * of an admin setting it for them.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { patch, toast, keepTokens } = vi.hoisted(() => ({ patch: vi.fn(), toast: vi.fn(), keepTokens: vi.fn() }));
vi.mock("@/utils/api", () => ({
  default: { patch, get: vi.fn(() => Promise.resolve({ data: { full_name: "Asha Mehta", email: "asha@example.com" } })) },
  keepTokens,
}));
const { auth } = vi.hoisted(() => ({ auth: { user: { id: "7", username: "asha", role: "viewer" } } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

import Profile from "./Profile";

afterEach(() => { vi.clearAllMocks(); });

const card = async () => {
  render(<MemoryRouter><Profile /></MemoryRouter>);
  return (await screen.findByRole("heading", { name: "Change password" })).closest(".elevated-card") as HTMLElement;
};
const fill = (box: HTMLElement, current: string, next: string, again: string) => {
  fireEvent.change(within(box).getByLabelText("Current password"), { target: { value: current } });
  fireEvent.change(within(box).getByLabelText("New password"), { target: { value: next } });
  fireEvent.change(within(box).getByLabelText("New password again"), { target: { value: again } });
  fireEvent.click(within(box).getByRole("button", { name: "Change password" }));
};

describe("changing your own password on Profile (D-24)", () => {
  it("sends the current password and the new one, then empties the boxes", async () => {
    patch.mockResolvedValue({ data: {} });
    const box = await card();
    fill(box, "Ledger-Lamp-42", "Teak-Drawer-77", "Teak-Drawer-77");
    await waitFor(() => expect(patch).toHaveBeenCalledWith("profile/", { current_password: "Ledger-Lamp-42", new_password: "Teak-Drawer-77" }));
    await waitFor(() => expect(within(box).getByLabelText("Current password")).toHaveValue(""));
    expect(within(box).getByLabelText("New password")).toHaveValue("");
    expect(within(box).getByLabelText("New password again")).toHaveValue("");
    // It says what happened to the other devices (review of D-24).
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Password changed", description: "You stay signed in here, and are signed out on your other devices.",
    }));
  });

  it("keeps the fresh pair the answer carries: the change ended this device's old one too", async () => {
    patch.mockResolvedValue({ data: { access: "a-new", refresh: "r-new" } });
    const box = await card();
    fill(box, "Ledger-Lamp-42", "Teak-Drawer-77", "Teak-Drawer-77");
    await waitFor(() => expect(keepTokens).toHaveBeenCalledWith("a-new", "r-new"));
  });

  it("names the account the password is for, hidden, for the browser's password manager (review of D-24)", async () => {
    const box = await card();
    const account = box.querySelector<HTMLInputElement>('input[autocomplete="username"]');
    expect(account?.value).toBe("asha");
    expect(account).not.toBeVisible();
  });

  it("keeps Change password off until all three boxes have something (review of D-24)", async () => {
    const box = await card();
    const button = within(box).getByRole("button", { name: "Change password" });
    expect(button).toBeDisabled();
    fireEvent.change(within(box).getByLabelText("Current password"), { target: { value: "Ledger-Lamp-42" } });
    fireEvent.change(within(box).getByLabelText("New password"), { target: { value: "Teak-Drawer-77" } });
    expect(button).toBeDisabled();
    fireEvent.change(within(box).getByLabelText("New password again"), { target: { value: "Teak-Drawer-77" } });
    expect(button).toBeEnabled();
  });

  it("catches new passwords that don't match before sending", async () => {
    const box = await card();
    fill(box, "Ledger-Lamp-42", "Teak-Drawer-77", "Teak-Drawer-78");
    expect(within(box).getByRole("alert")).toHaveTextContent("The new passwords don't match.");
    expect(patch).not.toHaveBeenCalled();
  });

  it("says why the server refused, in its words", async () => {
    patch.mockRejectedValue({ response: { status: 400, data: { error: "Your current password isn't right." } } });
    const box = await card();
    fill(box, "Wrong-Lamp-42", "Teak-Drawer-77", "Teak-Drawer-77");
    expect(await within(box).findByRole("alert")).toHaveTextContent("Your current password isn't right.");
  });

  it("is apart from the profile's own Save: typing a password leaves the profile as saved", async () => {
    const box = await card();
    fireEvent.change(within(box).getByLabelText("New password"), { target: { value: "Teak-Drawer-77" } });
    expect(screen.getByRole("button", { name: /^Saved$/ })).toBeDisabled();
    expect(screen.queryByText("Unsaved changes")).toBeNull();
  });
});
