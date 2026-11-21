/**
 * The sign-in page (D-18): opening it while signed in, or pressing Back to it right after signing in, showed a blank
 * page. It called navigate() while rendering, which React Router ignores, and the move after signing in was pushed on
 * top of /login, so Back returned there.
 *
 * And (D-33) it returns you to the page that sent you to it, and its fields and show-password button are named.
 */
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderRoutes } from "@/test/renderRoutes";
import type { AppUser } from "@/contexts/AuthContext";

const { auth } = vi.hoisted(() => ({
  auth: { user: null as AppUser | null, login: vi.fn() },
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));

import LoginPage from "./Login";
import ProtectedRoute from "@/components/ProtectedRoute";

const lakshya: AppUser = { id: "7", username: "lakshya", role: "admin" };
const routes = [
  { path: "/login", element: <LoginPage /> },
  { path: "/", element: <p>Home page</p> },
];

afterEach(() => { auth.user = null; auth.login.mockReset(); });

const signIn = async () => {
  // As AuthContext's login: the person is signed in by the time it answers.
  auth.login.mockImplementation(async () => { auth.user = lakshya; return { success: true }; });
  fireEvent.change(await screen.findByPlaceholderText("Enter your username"), { target: { value: "lakshya" } });
  fireEvent.change(screen.getByPlaceholderText("Enter your password"), { target: { value: "secret" } });
  // The answer and the move after it, inside act.
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Sign In/ })); });
};

describe("the sign-in page (D-18)", () => {
  it("sends someone already signed in on, in place of /login", async () => {
    auth.user = lakshya;
    const { router } = renderRoutes(routes, ["/login"]);
    expect(await screen.findByText("Home page")).toBeInTheDocument();
    expect(router.state.historyAction).toBe("REPLACE");
  });

  it("puts the page you signed in to in place of /login, so Back leaves rather than showing a blank page", async () => {
    const { router } = renderRoutes(routes, ["/elsewhere", "/login"], 1);
    await signIn();
    expect(await screen.findByText("Home page")).toBeInTheDocument();
    expect(router.state.historyAction).toBe("REPLACE");
    await act(() => router.navigate(-1));
    expect(await screen.findByText("Landed on /elsewhere")).toBeInTheDocument();
  });
});

describe("the sign-in page's return and names (D-33)", () => {
  it("returns you to the page that sent you to it, with its filters, in place of /login", async () => {
    const { router } = renderRoutes([
      ...routes,
      { path: "/billing/invoice/list", element: <ProtectedRoute><p>Invoices page</p></ProtectedRoute> },
    ], ["/billing/invoice/list?fy=2025-26&type=OUTWARD"]);
    await signIn();
    expect(await screen.findByText("Invoices page")).toBeInTheDocument();
    expect(router.state.location.pathname + router.state.location.search).toBe("/billing/invoice/list?fy=2025-26&type=OUTWARD");
    expect(router.state.historyAction).toBe("REPLACE");
  });

  it("sends someone already signed in on to that page too", async () => {
    auth.user = lakshya;
    renderRoutes(routes, [{ pathname: "/login", state: { from: { pathname: "/billing/reports", search: "?tab=b2b" } } }]);
    expect(await screen.findByText("Landed on /billing/reports?tab=b2b")).toBeInTheDocument();
  });

  it("names the username and password boxes by their labels, and the show-password button", async () => {
    renderRoutes(routes, ["/login"]);
    expect(await screen.findByLabelText("Username")).toHaveAttribute("type", "text");
    const password = screen.getByLabelText("Password");
    expect(password).toHaveAttribute("type", "password");
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(password).toHaveAttribute("type", "text");
    fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(password).toHaveAttribute("type", "password");
  });
});

describe("the sign-in page's promises (D-33, part 2)", () => {
  it("says only what is true under SECURED BY: 256-bit SSL, with no 2FA or GDPR badge", async () => {
    renderRoutes(routes, ["/login"]);
    expect(await screen.findByText("SECURED BY")).toBeInTheDocument();
    expect(screen.getByText("256-bit SSL")).toBeInTheDocument();
    // There is no two-step sign-in.
    expect(screen.queryByText("2FA Ready")).toBeNull();
    expect(screen.queryByText("GDPR")).toBeNull();
  });
});

describe("the sign-in page after a session ended (W-10)", () => {
  const BILL_KEPT = "You were signed out, so the bill wasn't saved. Sign in, and it's still here.";
  const CHANGES_LOST = "You were signed out, so your changes weren't saved. Sign in and make them again.";

  it("says a new bill wasn't saved, and goes back to it after, where its copy on this device is offered", async () => {
    renderRoutes(routes, ["/login?next=%2Fbilling%2Finvoice%2Fadd&unsaved=1"]);
    expect(await screen.findByRole("status")).toHaveTextContent(BILL_KEPT);
    await signIn();
    expect(await screen.findByText("Landed on /billing/invoice/add")).toBeInTheDocument();
  });

  it("says other changes weren't saved, with no promise that they're kept", async () => {
    const { router } = renderRoutes(routes, ["/login?next=%2Fbilling%2Finvoice%2Fedit%2F9&unsaved=1"]);
    expect(await screen.findByRole("status")).toHaveTextContent(CHANGES_LOST);
    await signIn();
    expect(await screen.findByText("Landed on /billing/invoice/edit/9")).toBeInTheDocument();
    expect(router.state.historyAction).toBe("REPLACE");
  });

  it("goes back to a page with nothing typed, its filters too, and says nothing", async () => {
    renderRoutes(routes, ["/login?next=%2Fbilling%2Freports%3Ftab%3Db2b"]);
    await screen.findByLabelText("Username");
    expect(screen.queryByRole("status")).toBeNull();
    await signIn();
    expect(await screen.findByText("Landed on /billing/reports?tab=b2b")).toBeInTheDocument();
  });

  it("goes nowhere but this app's own pages", async () => {
    for (const next of ["//elsewhere.example/x", "/\\elsewhere.example", "https://elsewhere.example/", "/login"]) {
      auth.user = null;
      const { unmount } = renderRoutes(routes, [`/login?next=${encodeURIComponent(next)}`]);
      await signIn();
      expect(await screen.findByText("Home page")).toBeInTheDocument();
      unmount();
    }
  });
});
