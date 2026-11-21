/**
 * The phone More drawers offer User Management to an admin alone (D-14), as the top bar does: the server's users
 * routes are AdminOnlyPermission, and an editor or a viewer who tapped it got "Access Denied" after the page had
 * asked for the users.
 */
import { render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const { who } = vi.hoisted(() => ({ who: { role: "viewer" } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role }, logout: vi.fn() }) }));
vi.mock("@/contexts/MobileModeContext", () => ({ useMobileMode: () => ({ setMobileMode: vi.fn() }) }));

import MobileMoreDrawer from "./MobileMoreDrawer";
import EasyMoreDrawer from "./easy/EasyMoreDrawer";

type Drawer = ComponentType<{ open: boolean; onOpenChange: (open: boolean) => void }>;

afterEach(() => { who.role = "viewer"; });

const usersLinks = (Drawer: Drawer, role: string) => {
  who.role = role;
  render(<MemoryRouter><Drawer open onOpenChange={() => {}} /></MemoryRouter>);
  return document.querySelectorAll('a[href="/billing/users"]').length;
};

describe.each([
  ["Expert", MobileMoreDrawer],
  ["Easy", EasyMoreDrawer],
] as [string, Drawer][])("the %s More drawer's User Management (D-14)", (_mode, Drawer) => {
  it("isn't offered to a viewer", () => expect(usersLinks(Drawer, "viewer")).toBe(0));
  it("isn't offered to an editor", () => expect(usersLinks(Drawer, "editor")).toBe(0));
  it("is offered to an admin; the rest of the drawer is everyone's", () => {
    expect(usersLinks(Drawer, "admin")).toBe(1);
    expect(screen.getByRole("link", { name: /Inward Bills/ })).toBeInTheDocument();
  });
});
