/**
 * Who is signed in, and what they leave behind (D-17, D-32). The role came from the login token, so a role changed
 * since showed only after logging in again. Logging out left the next person the last one's half-made bill, their
 * phone and company on Profile, and their notifications.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider, useAuth } from "./AuthContext";
import { usePermission } from "@/hooks/usePermission";

const { post, get } = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }));
vi.mock("@/utils/api", () => ({ default: { post, get } }));

// A token the app reads but never checks: the server does.
const token = (claims: Record<string, unknown>) => `x.${btoa(JSON.stringify(claims)).replace(/=+$/, "")}.y`;
const MINE = ["gst_invoice_draft", "gst_app_profile", "gst_app_notifications", "gst_notifications"];
const DEVICE = ["gst-theme", "mobile-mode", "gst_selected_fy"];

function Probe() {
  const { user, login, logout } = useAuth();
  const { role } = usePermission();
  return (
    <div>
      <p>role {role}</p>
      <p>owner {String(!!user?.isOwner)}</p>
      <button onClick={() => login("asha", "pw")}>login</button>
      <button onClick={logout}>logout</button>
    </div>
  );
}

beforeEach(() => {
  Object.defineProperty(window, "location", { value: { href: "/", pathname: "/" }, writable: true, configurable: true });
  get.mockResolvedValue({ data: { id: 7, username: "asha", role: "viewer", is_owner: false } });
});
afterEach(() => { localStorage.clear(); post.mockReset(); get.mockReset(); });

describe("the role (D-32)", () => {
  it("is the server's now, not the one the token was made with", async () => {
    localStorage.setItem("gst_access_token", token({ user_id: 7, username: "asha", role: "admin" }));
    render(<AuthProvider><Probe /></AuthProvider>);
    await waitFor(() => expect(screen.getByText("role viewer")).toBeInTheDocument());
    expect(get).toHaveBeenCalledWith("profile/");
  });

  it("says whether the person is the owner", async () => {
    get.mockResolvedValue({ data: { id: 1, username: "owner", role: "admin", is_owner: true } });
    localStorage.setItem("gst_access_token", token({ user_id: 1, username: "owner", role: "admin" }));
    render(<AuthProvider><Probe /></AuthProvider>);
    await waitFor(() => expect(screen.getByText("owner true")).toBeInTheDocument());
  });
});

describe("what one person leaves for the next (D-17)", () => {
  const leave = () => { for (const key of [...MINE, ...DEVICE]) localStorage.setItem(key, "x"); };

  it("logging out clears what was theirs, and keeps the device's settings", async () => {
    localStorage.setItem("gst_access_token", token({ user_id: 7, username: "asha", role: "admin" }));
    leave();
    render(<AuthProvider><Probe /></AuthProvider>);
    fireEvent.click(screen.getByText("logout"));
    for (const key of MINE) expect(localStorage.getItem(key), key).toBeNull();
    for (const key of DEVICE) expect(localStorage.getItem(key), key).toBe("x");
  });

  it("another person signing in after the last one's session ran out finds nothing of theirs", async () => {
    // Asha (7) was signed in; her session ran out without a logout.
    localStorage.setItem("gst_access_token", token({ user_id: 7, username: "asha", role: "admin" }));
    render(<AuthProvider><Probe /></AuthProvider>).unmount();
    localStorage.removeItem("gst_access_token");
    leave();
    post.mockResolvedValue({ data: { access: token({ user_id: 9, username: "ravi", role: "editor" }), refresh: "r" } });
    render(<AuthProvider><Probe /></AuthProvider>);
    fireEvent.click(screen.getByText("login"));
    await waitFor(() => expect(post).toHaveBeenCalled());
    await waitFor(() => expect(localStorage.getItem("gst_invoice_draft")).toBeNull());
    for (const key of DEVICE) expect(localStorage.getItem(key), key).toBe("x");
  });

  it("the same person signing in again keeps their half-made bill", async () => {
    localStorage.setItem("gst_access_token", token({ user_id: 7, username: "asha", role: "admin" }));
    render(<AuthProvider><Probe /></AuthProvider>).unmount();
    localStorage.removeItem("gst_access_token");
    leave();
    post.mockResolvedValue({ data: { access: token({ user_id: 7, username: "asha", role: "admin" }), refresh: "r" } });
    render(<AuthProvider><Probe /></AuthProvider>);
    fireEvent.click(screen.getByText("login"));
    await waitFor(() => expect(localStorage.getItem("gst_access_token")).not.toBeNull());
    expect(localStorage.getItem("gst_invoice_draft")).toBe("x");
  });
});
