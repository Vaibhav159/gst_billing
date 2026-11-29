/**
 * The header buttons that show only an icon or an initial have names (D-34): a screen reader read the phone's theme
 * button and the tablet's menu button as just "button", and the avatars as a letter.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/contexts/ThemeContext", () => ({ useTheme: () => ({ theme: "obsidian", setTheme: vi.fn() }) }));
vi.mock("@/contexts/MobileModeContext", () => ({ useMobileMode: () => ({ setMobileMode: vi.fn() }) }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "7", username: "lakshya", role: "admin" }, logout: vi.fn() }),
}));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canManageUsers: true }) }));
vi.mock("@/components/NotificationCenter", () => ({ default: () => null }));

import MobileHeader from "./mobile/MobileHeader";
import EasyHeader from "./mobile/easy/EasyHeader";
import TopNavbar from "./TopNavbar";

const open = (header: React.ReactNode) => render(<MemoryRouter>{header}</MemoryRouter>);

describe("the header buttons' names (D-34)", () => {
  it("names the phone header's theme button and its avatar", () => {
    open(<MobileHeader selectedFY="2026-27" onFYChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Change theme" })).toBeInTheDocument();
    const avatar = screen.getByRole("link", { name: "Profile" });
    expect(avatar).toHaveAttribute("href", "/billing/profile");
    // Still shows the initial.
    expect(avatar).toHaveTextContent("L");
  });

  it("names the Easy header's avatar", () => {
    open(<EasyHeader selectedFY="2026-27" onFYChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Change theme" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Profile" })).toHaveAttribute("href", "/billing/profile");
  });

  it("names the tablet menu button, and says whether its menu is open", () => {
    open(<TopNavbar selectedFY="2026-27" onFYChange={vi.fn()} />);
    const menu = screen.getByRole("button", { name: "Open menu" });
    expect(menu).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(menu);
    expect(screen.getByRole("button", { name: "Close menu" })).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "Close menu" }));
    expect(screen.getByRole("button", { name: "Open menu" })).toHaveAttribute("aria-expanded", "false");
  });
});
