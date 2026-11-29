/**
 * Passwords on the users page (D-24): an admin sets a person's password from their row, typed twice, and Create User
 * asks for the password twice, so a typo can't lock a new person out. Nobody could reset a forgotten password in the
 * app; the server already took one (PATCH users/) and runs Django's password checks on it.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { me, api, toast, phone } = vi.hoisted(() => ({
  me: { id: "2", username: "staff_admin", role: "admin", isOwner: false },
  api: { get: vi.fn(), patch: vi.fn(), post: vi.fn() },
  toast: vi.fn(),
  // A phone shows each user as a card (P1-f); the table elsewhere.
  phone: { on: false },
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: me }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.on }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canManageUsers: true, isAdmin: true, role: "admin" }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/utils/api", () => ({ default: api }));

import UserManagement from "./UserManagement";

const person = (id: number, username: string, first: string, last: string, extra = {}) => ({
  id, username, first_name: first, last_name: last, full_name: `${first} ${last}`, email: "", role: "editor",
  is_active: true, is_owner: false, date_joined: "2026-10-12T10:00:00+05:30", last_login: null, ...extra,
});

beforeEach(() => {
  api.get.mockResolvedValue({ data: [
    person(1, "owner", "The", "Owner", { role: "admin", is_owner: true }),
    person(2, "staff_admin", "Staff", "Admin", { role: "admin" }),
    person(3, "ravi", "Ravi", "Sharma", { email: "lakshya.jain@kirangold.in" }),
    person(4, "meera", "Meera", "Joshi"),
  ] });
});
afterEach(() => { vi.clearAllMocks(); phone.on = false; });

const open = () => render(<MemoryRouter><UserManagement /></MemoryRouter>);
const row = async (name: string) => (await screen.findByText(name)).closest("tr")!;
const setFor = async (name: string) => {
  fireEvent.click(within(await row(name)).getByRole("button", { name: "Set password" }));
  return screen.getByRole("dialog", { name: "Set Ravi's password" });
};
const type = (box: HTMLElement, label: string, value: string) => fireEvent.change(within(box).getByLabelText(label), { target: { value } });

describe("setting a person's password (D-24)", () => {
  it("sets it from their row, the new one typed twice", async () => {
    api.patch.mockResolvedValue({ data: { message: "User updated" } });
    open();
    const dialog = await setFor("Ravi Sharma");
    type(dialog, "New password", "Teak-Drawer-77");
    type(dialog, "Again", "Teak-Drawer-77");
    fireEvent.click(within(dialog).getByRole("button", { name: "Set password" }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith("users/", { user_id: 3, password: "Teak-Drawer-77" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // It says what happened to Ravi's devices (review of D-24).
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Password set", description: "Ravi is signed out on every device, and signs in with the new password.",
    }));
  });

  it("catches two passwords that don't match before sending", async () => {
    open();
    const dialog = await setFor("Ravi Sharma");
    type(dialog, "New password", "Teak-Drawer-77");
    type(dialog, "Again", "Teak-Drawer-78");
    fireEvent.click(within(dialog).getByRole("button", { name: "Set password" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("The two passwords don't match.");
    expect(api.patch).not.toHaveBeenCalled();
  });

  it("shows the server's refusal in its own words, and stays open", async () => {
    api.patch.mockRejectedValue({ response: { status: 400, data: { error: "This password is entirely numeric." } } });
    open();
    const dialog = await setFor("Ravi Sharma");
    type(dialog, "New password", "12345678");
    type(dialog, "Again", "12345678");
    fireEvent.click(within(dialog).getByRole("button", { name: "Set password" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("This password is entirely numeric.");
    expect(screen.getByRole("dialog", { name: "Set Ravi's password" })).toBeInTheDocument();
  });

  it("keeps Set password off until both boxes have something (review of D-24)", async () => {
    open();
    const dialog = await setFor("Ravi Sharma");
    const button = within(dialog).getByRole("button", { name: "Set password" });
    expect(button).toBeDisabled();
    type(dialog, "New password", "Teak-Drawer-77");
    expect(button).toBeDisabled();
    type(dialog, "Again", "Teak-Drawer-77");
    expect(button).toBeEnabled();
  });

  it("opens with empty boxes for each person (review of D-24)", async () => {
    open();
    const ravis = await setFor("Ravi Sharma");
    type(ravis, "New password", "Teak-Drawer-77");
    fireEvent.click(within(ravis).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(within(await row("Meera Joshi")).getByRole("button", { name: "Set password" }));
    const meeras = screen.getByRole("dialog", { name: "Set Meera's password" });
    expect(within(meeras).getByLabelText("New password")).toHaveValue("");
  });

  it("doesn't close while it saves: Cancel waits, and Esc does nothing (review of D-24)", async () => {
    let answer!: (value: unknown) => void;
    api.patch.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    open();
    const dialog = await setFor("Ravi Sharma");
    type(dialog, "New password", "Teak-Drawer-77");
    type(dialog, "Again", "Teak-Drawer-77");
    fireEvent.click(within(dialog).getByRole("button", { name: "Set password" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled());
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Set Ravi's password" })).toBeInTheDocument();
    await act(async () => { answer({ data: {} }); });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("names the account the password is for, hidden, so a browser doesn't save it as the admin's own (review)", async () => {
    open();
    const dialog = await setFor("Ravi Sharma");
    const account = dialog.querySelector<HTMLInputElement>('input[autocomplete="username"]');
    expect(account?.value).toBe("ravi");
    expect(account).not.toBeVisible();
  });

  it("isn't offered on your own row or the owner's, as their other buttons aren't", async () => {
    open();
    expect(within(await row("Staff Admin")).queryByRole("button", { name: "Set password" })).toBeNull();
    expect(within(await row("The Owner")).queryByRole("button", { name: "Set password" })).toBeNull();
  });
});

// On a phone each user is a card (P1-f), and the cards had no Set password: it was the table's alone. The card opens the
// same dialog, offered where the card's other buttons are (review 3 of D-24, for stacking).
describe("setting a person's password from their card on a phone (D-24, P1-f)", () => {
  beforeEach(() => { phone.on = true; });
  const card = async (name: string) => (await screen.findByText(name)).closest("li")!;
  const setOn = async (name: string) => {
    fireEvent.click(within(await card(name)).getByRole("button", { name: `Set password, ${name}` }));
    return screen.getByRole("dialog", { name: "Set Ravi's password" });
  };

  it("is offered beside Deactivate, 44 px in the table's gold outline, but not on your own card or the owner's", async () => {
    open();
    const ravi = await card("Ravi Sharma");
    // Named from the words it shows, as "Deactivate Ravi Sharma" is: Voice Control's "Tap Set password" missed
    // "Set Ravi Sharma's password" (M-3).
    const set = within(ravi).getByRole("button", { name: "Set password, Ravi Sharma" });
    expect(set).toHaveTextContent("Set password");
    expect(set).toHaveClass("flex-1", "h-11", "border-primary/50", "text-primary");
    expect(set.parentElement).toContainElement(within(ravi).getByRole("button", { name: "Deactivate Ravi Sharma" }));
    expect(within(await card("Staff Admin")).queryByRole("button")).toBeNull();
    expect(within(await card("The Owner")).queryByRole("button")).toBeNull();
  });

  it("sets it with the one dialog, typed twice, its boxes 44 px to tap", async () => {
    api.patch.mockResolvedValue({ data: { message: "User updated" } });
    open();
    const dialog = await setOn("Ravi Sharma");
    for (const label of ["New password", "Again"]) {
      const box = within(dialog).getByLabelText(label);
      expect(box).toHaveClass("premium-input", "h-11");
      // The boxes' own 14 px text, as the bill form's phone boxes: index.html's maximum-scale=1 already keeps iOS
      // from zooming in on a focused box (S-2).
      expect(box).not.toHaveClass("text-[16px]");
    }
    expect(dialog.querySelector<HTMLInputElement>('input[autocomplete="username"]')?.value).toBe("ravi");
    type(dialog, "New password", "Teak-Drawer-77");
    type(dialog, "Again", "Teak-Drawer-77");
    fireEvent.click(within(dialog).getByRole("button", { name: "Set password" }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith("users/", { user_id: 3, password: "Teak-Drawer-77" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Password set", description: "Ravi is signed out on every device, and signs in with the new password.",
    }));
  });

  it("catches two passwords that don't match before sending", async () => {
    open();
    const dialog = await setOn("Ravi Sharma");
    type(dialog, "New password", "Teak-Drawer-77");
    type(dialog, "Again", "Teak-Drawer-78");
    fireEvent.click(within(dialog).getByRole("button", { name: "Set password" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("The two passwords don't match.");
    expect(api.patch).not.toHaveBeenCalled();
  });

  it("shows the server's refusal in its own words, and stays open", async () => {
    api.patch.mockRejectedValue({ response: { status: 400, data: { error: "This password is entirely numeric." } } });
    open();
    const dialog = await setOn("Ravi Sharma");
    type(dialog, "New password", "12345678");
    type(dialog, "Again", "12345678");
    fireEvent.click(within(dialog).getByRole("button", { name: "Set password" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("This password is entirely numeric.");
    expect(screen.getByRole("dialog", { name: "Set Ravi's password" })).toBeInTheDocument();
  });

  it("doesn't close while it saves: Cancel waits, and Esc does nothing", async () => {
    let answer!: (value: unknown) => void;
    api.patch.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    open();
    const dialog = await setOn("Ravi Sharma");
    type(dialog, "New password", "Teak-Drawer-77");
    type(dialog, "Again", "Teak-Drawer-77");
    fireEvent.click(within(dialog).getByRole("button", { name: "Set password" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled());
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Set Ravi's password" })).toBeInTheDocument();
    await act(async () => { answer({ data: {} }); });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("the users table on a laptop (review of D-24, I-1)", () => {
  it("lets a long email wrap, only after its \"@\" and dots", async () => {
    open();
    const email = within(await row("Ravi Sharma")).getByText("lakshya.jain@kirangold.in");
    // Only after "@" and "." (review of D-24, M-3): wrapping anywhere broke even short ones mid-word,
    // "vlodha98@g / mail.com". The text stays as typed: no hidden character rides along on a copy.
    expect(email.innerHTML).toBe("lakshya.<wbr>jain@<wbr>kirangold.<wbr>in");
    expect(email.textContent).toBe("lakshya.jain@kirangold.in");
    expect(email).not.toHaveClass("[overflow-wrap:anywhere]");
  });

  // From 1024 px the table's card is 832 px wide. A 22-character username made the table 863-889 px wide, and
  // Deactivate went past the card's edge on every row (I-1). Measured in a layout lab, in two fonts at 1024-1440 px:
  // notes/pr3/fix-wave/lab-a. jsdom lays nothing out, so this checks the classes.
  it("ends a long @username with … and keeps it whole in its title, so the table fits its card (I-1)", async () => {
    // With no first or last name the server sends the username as the name too.
    api.get.mockResolvedValue({ data: [person(5, "kirti_accounts_udaipur", "", "", { full_name: "kirti_accounts_udaipur" })] });
    open();
    const handle = await screen.findByText("@kirti_accounts_udaipur");
    expect(handle).toHaveClass("truncate");
    expect(handle).toHaveAttribute("title", "@kirti_accounts_udaipur");
    // The name above it, here that username again, breaks rather than widen the table; both are at most 88 px.
    const name = screen.getByText("kirti_accounts_udaipur");
    expect(name).toHaveClass("break-words");
    expect(name.parentElement).toBe(handle.parentElement);
    expect(handle.parentElement).toHaveClass("max-w-[88px]");
    // And the cells are 16 px in from their edges, not 20.
    expect(screen.getByRole("table")).toHaveClass("[&_th]:px-4", "[&_td]:px-4");
  });
});

describe("creating a user (D-24)", () => {
  const fill = (password: string, confirm: string) => {
    fireEvent.change(screen.getByPlaceholderText("Username *"), { target: { value: "meera" } });
    fireEvent.change(screen.getByPlaceholderText("Password *"), { target: { value: password } });
    fireEvent.change(screen.getByPlaceholderText("Confirm password *"), { target: { value: confirm } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
  };

  it("asks for the password twice, and catches a mismatch before sending", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: /Add User/ }));
    fill("Teak-Drawer-77", "Teak-Drawer-78");
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Passwords don't match" }));
    expect(api.post).not.toHaveBeenCalled();
  });

  it("marks both password boxes as a new password, not the admin's own (review of D-24)", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: /Add User/ }));
    for (const box of ["Password *", "Confirm password *"]) {
      expect(screen.getByPlaceholderText(box)).toHaveAttribute("autocomplete", "new-password");
    }
  });

  it("puts Confirm password beside Password (review of D-24)", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: /Add User/ }));
    // Username takes the whole first row, so the two passwords share the second.
    expect(screen.getByPlaceholderText("Username *")).toHaveClass("sm:col-span-2");
    const form = screen.getByRole("heading", { name: "Create New User" }).closest(".elevated-card")!;
    const order = [...form.querySelectorAll("input[placeholder]")].map((i) => i.getAttribute("placeholder"));
    expect(order.slice(0, 3)).toEqual(["Username *", "Password *", "Confirm password *"]);
  });

  it("empties the Confirm box after a create, with the others (review of D-24)", async () => {
    api.post.mockResolvedValue({ data: {} });
    open();
    fireEvent.click(await screen.findByRole("button", { name: /Add User/ }));
    fill("Teak-Drawer-77", "Teak-Drawer-77");
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole("button", { name: /Add User/ }));
    expect(screen.getByPlaceholderText("Confirm password *")).toHaveValue("");
    expect(screen.getByPlaceholderText("Password *")).toHaveValue("");
  });

  it("sends the password once when both match", async () => {
    api.post.mockResolvedValue({ data: {} });
    open();
    fireEvent.click(await screen.findByRole("button", { name: /Add User/ }));
    fill("Teak-Drawer-77", "Teak-Drawer-77");
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("users/", {
      username: "meera", password: "Teak-Drawer-77", email: "", first_name: "", last_name: "", role: "editor",
    }));
  });
});
