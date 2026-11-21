/**
 * Practice in the phone's More drawers, for each role (PR 3's D-14 gates the drawers by role). Practice writes nothing
 * to the server and is for learning to make bills, and a learner may have a viewer's login: it stays for every role,
 * a viewer included (ruling of 21 Nov).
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

describe.each([
  ["Expert", MobileMoreDrawer],
  ["Easy", EasyMoreDrawer],
] as [string, Drawer][])("the %s More drawer's Practice", (_mode, Drawer) => {
  it.each(["viewer", "editor", "admin"])("is offered to a %s", (role) => {
    who.role = role;
    render(<MemoryRouter><Drawer open onOpenChange={() => {}} /></MemoryRouter>);
    expect(screen.getByRole("link", { name: /Practice/ })).toHaveAttribute("href", "/billing/practice");
  });
});
