/**
 * 44 px to tap on the phone headers' small controls, with nothing drawn differently (D-25): the FY pill (100×31), the
 * theme and Easy/Expert buttons (34×34) and the avatar (28×28). Each gets an invisible ::after around it. An ::after is
 * placed from the padding box, inside the three bordered controls' 1 px border, so their insets are 1 px more than the
 * reach wanted (review, m4): FY 8 px up and down (44.5 tall); theme 7 up and down, 9 left over the whole gap after FY, 6
 * right; the mode switch 7 up and down, 4 left and 8 right; the avatar (no border) 8 up and down, 1 left, 15 right into
 * the header's 16 px edge. Of the 8 px between theme and the switch, theme takes 5 and the switch 3, so a tap just
 * right of the theme icon opens the theme menu, not the other mode (review, S3); toward the avatar the switch takes 7
 * and the avatar 1, so both are 44 px wide (the switch was 42; S-5). The areas meet in every gap without overlapping.
 * The switch is 44 px wide, 46 tall. jsdom lays nothing out, so this checks the classes; notes/pr3/g2/measure.js
 * measures the boxes and taps around them.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import MobileHeader from "./MobileHeader";
import EasyHeader from "./easy/EasyHeader";

vi.mock("@/contexts/ThemeContext", () => ({ useTheme: () => ({ theme: "obsidian", setTheme: vi.fn() }) }));
vi.mock("@/contexts/MobileModeContext", () => ({ useMobileMode: () => ({ mobileMode: "expert", setMobileMode: vi.fn() }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { username: "sandbox_owner" } }) }));

const AREAS = {
  fy: ["relative", "after:absolute", "after:inset-x-0", "after:-inset-y-[8px]"],                              // → 100×44.5
  theme: ["relative", "after:absolute", "after:-inset-y-[7px]", "after:-left-[9px]", "after:-right-[6px]"],    // → 47×46
  mode: ["relative", "after:absolute", "after:-left-[4px]", "after:-right-[8px]", "after:-inset-y-[7px]"],     // → 44×46
  avatar: ["relative", "after:absolute", "after:-inset-y-2", "after:-left-[1px]", "after:-right-[15px]"],     // → 44×44
};

describe("the phone headers' touch areas (D-25)", () => {
  it.each([
    ["Expert", MobileHeader, "Switch to Easy Mode"],
    ["Easy", EasyHeader, "Switch to Expert Mode"],
  ])("%s: the FY pill, theme, mode switch and avatar each have 44 px to tap", (_mode, Header, switchTitle) => {
    render(<MemoryRouter><Header selectedFY="2026-27" onFYChange={() => {}} /></MemoryRouter>);
    expect(screen.getByText("2026-27").closest("button")).toHaveClass(...AREAS.fy);
    const theme = screen.getByText("2026-27").closest("button")!.parentElement!.nextElementSibling!.querySelector("button");
    expect(theme).toHaveClass(...AREAS.theme);
    expect(screen.getByTitle(switchTitle)).toHaveClass(...AREAS.mode);
    expect(screen.getByText("S").closest("a")).toHaveClass(...AREAS.avatar);
  });
});
