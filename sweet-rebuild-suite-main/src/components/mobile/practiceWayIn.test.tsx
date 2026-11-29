/**
 * Practice's way in on a phone (board 6): both More drawers hold it, and the bar's More lights on the practice page.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ logout: vi.fn() }) }));
vi.mock("@/contexts/MobileModeContext", () => ({ useMobileMode: () => ({ setMobileMode: vi.fn() }) }));

import MobileMoreDrawer from "./MobileMoreDrawer";
import EasyMoreDrawer from "./easy/EasyMoreDrawer";
import MobileBottomNav from "./MobileBottomNav";
import EasyBottomNav from "./easy/EasyBottomNav";

describe("Practice on a phone", () => {
  it.each([["Expert", MobileMoreDrawer], ["Easy", EasyMoreDrawer]])("is in %s mode's More drawer", (_mode, Drawer) => {
    render(<MemoryRouter><Drawer open onOpenChange={() => {}} /></MemoryRouter>);
    expect(screen.getByRole("link", { name: /Practice/ })).toHaveAttribute("href", "/billing/practice");
  });

  it.each([["Expert", MobileBottomNav], ["Easy", EasyBottomNav]])("lights %s mode's More on the practice page", (_mode, Nav) => {
    render(<MemoryRouter initialEntries={["/billing/practice"]}><Nav /></MemoryRouter>);
    expect(screen.getByRole("button", { name: "More" })).toHaveClass("text-primary");
  });
});
