/**
 * Who is signed in, and what they leave behind (D-17, D-32). The role came from the login token, so a role changed
 * since showed only after logging in again. Logging out left the next person the last one's half-made bill, their
 * phone and company on Profile, and their notifications.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider, useAuth } from "./AuthContext";
import { usePermission } from "@/hooks/usePermission";

const { post, get, endSession } = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn(), endSession: vi.fn() }));
vi.mock("@/utils/api", () => ({ default: { post, get }, endSession }));

// A token the app reads but never checks: the server does.
const token = (claims: Record<string, unknown>) => `x.${btoa(JSON.stringify(claims)).replace(/=+$/, "")}.y`;
const MINE = ["gst_invoice_draft", "gst_app_profile", "gst_app_notifications", "gst_notifications", "gst_app_settings",
  "gst_compliance_scan_date"];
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
afterEach(() => { localStorage.clear(); post.mockReset(); get.mockReset(); endSession.mockReset(); vi.unstubAllGlobals(); });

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

  // The AI import page's photos and reads, kept in IndexedDB until they're created or removed (A-19).
  const keptReads = () => { const deleteDatabase = vi.fn(); vi.stubGlobal("indexedDB", { deleteDatabase }); return deleteDatabase; };

  it("logging out deletes the AI reads kept on this device", async () => {
    const deleteDatabase = keptReads();
    localStorage.setItem("gst_access_token", token({ user_id: 7, username: "asha", role: "admin" }));
    render(<AuthProvider><Probe /></AuthProvider>);
    fireEvent.click(screen.getByText("logout"));
    expect(deleteDatabase).toHaveBeenCalledWith("gst_ai_reads");
  });

  it("another person signing in after the last one's session ran out finds none of their reads", async () => {
    const deleteDatabase = keptReads();
    localStorage.setItem("gst_access_token", token({ user_id: 7, username: "asha", role: "admin" }));
    render(<AuthProvider><Probe /></AuthProvider>).unmount();
    localStorage.removeItem("gst_access_token");
    post.mockResolvedValue({ data: { access: token({ user_id: 9, username: "ravi", role: "editor" }), refresh: "r" } });
    render(<AuthProvider><Probe /></AuthProvider>);
    fireEvent.click(screen.getByText("login"));
    await waitFor(() => expect(deleteDatabase).toHaveBeenCalledWith("gst_ai_reads"));
  });

  it("the same person signing in again keeps them", async () => {
    const deleteDatabase = keptReads();
    localStorage.setItem("gst_access_token", token({ user_id: 7, username: "asha", role: "admin" }));
    render(<AuthProvider><Probe /></AuthProvider>).unmount();
    localStorage.removeItem("gst_access_token");
    post.mockResolvedValue({ data: { access: token({ user_id: 7, username: "asha", role: "admin" }), refresh: "r" } });
    render(<AuthProvider><Probe /></AuthProvider>);
    fireEvent.click(screen.getByText("login"));
    await waitFor(() => expect(localStorage.getItem("gst_access_token")).not.toBeNull());
    expect(deleteDatabase).not.toHaveBeenCalled();
  });
});

describe("signing out (R4, S2)", () => {
  it("ends the session on the server too, and clears this browser without waiting for the answer", () => {
    localStorage.setItem("gst_access_token", token({ user_id: 7, username: "asha", role: "admin" }));
    localStorage.setItem("gst_refresh_token", "r-7");
    endSession.mockReturnValue(new Promise(() => {})); // an answer that never comes
    render(<AuthProvider><Probe /></AuthProvider>);
    fireEvent.click(screen.getByText("logout"));
    expect(endSession).toHaveBeenCalledWith("r-7");
    expect([localStorage.getItem("gst_access_token"), localStorage.getItem("gst_refresh_token")]).toEqual([null, null]);
    expect(window.location.href).toBe("/login");
  });
});

describe("another person, or another tab (review of G7)", () => {
  it("takes no profile answer for someone other than the person signed in", async () => {
    get.mockResolvedValue({ data: { id: 9, username: "ravi", role: "admin", is_owner: true } });
    localStorage.setItem("gst_access_token", token({ user_id: 7, username: "asha", role: "editor" }));
    render(<AuthProvider><Probe /></AuthProvider>);
    await waitFor(() => expect(get).toHaveBeenCalledWith("profile/"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByText("role editor")).toBeInTheDocument();
    expect(screen.getByText("owner false")).toBeInTheDocument();
  });

  it("leaves a tab when someone else signs in from another", async () => {
    localStorage.setItem("gst_access_token", token({ user_id: 7, username: "asha", role: "editor" }));
    render(<AuthProvider><Probe /></AuthProvider>);
    await waitFor(() => expect(get).toHaveBeenCalled());
    window.dispatchEvent(new StorageEvent("storage", { key: "gst_last_user", oldValue: "7", newValue: "9" }));
    expect(window.location.href).toBe("/login");
  });

  it("leaves a tab when the person signs out in another", async () => {
    localStorage.setItem("gst_access_token", token({ user_id: 7, username: "asha", role: "editor" }));
    render(<AuthProvider><Probe /></AuthProvider>);
    await waitFor(() => expect(get).toHaveBeenCalled());
    window.dispatchEvent(new StorageEvent("storage", { key: "gst_access_token", oldValue: "x", newValue: null }));
    expect(window.location.href).toBe("/login");
  });

  it("stays when another tab only refreshes the same person's token", async () => {
    localStorage.setItem("gst_access_token", token({ user_id: 7, username: "asha", role: "editor" }));
    render(<AuthProvider><Probe /></AuthProvider>);
    await waitFor(() => expect(get).toHaveBeenCalled());
    window.dispatchEvent(new StorageEvent("storage", { key: "gst_access_token", oldValue: "x", newValue: "y" }));
    window.dispatchEvent(new StorageEvent("storage", { key: "gst_last_user", oldValue: "7", newValue: "7" }));
    expect(window.location.href).toBe("/");
  });
});
