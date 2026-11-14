/**
 * The top menu at 1280-1599 px (C-12, D-02; option A, approved 7 Nov). Inward Bills, Reports and GST sat under the
 * search box and the FY picker and couldn't be clicked: all three at 1280 px, two at 1366, GST at 1440, and on a
 * Windows laptop GST still at 1536-1599 (a 1920 px screen at 125 % is a 1536 px window with a 17 px scrollbar: review,
 * I1). Below 1600 px they now wait in a "More" menu after Invoices, which lights up gold on one of their pages, and
 * Search is its icon. From 1600 px the menu is as before; below 1280 px the ☰ menu is as before. jsdom has no media
 * queries, so the breakpoints are checked by class; notes/pr3/g2/measure.js clicks every link's centre at 1280-1920 px,
 * with Arial's widths and a 17 px scrollbar too.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import TopNavbar from "./TopNavbar";

vi.mock("@/contexts/ThemeContext", () => ({ useTheme: () => ({ theme: "obsidian", setTheme: vi.fn() }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { username: "sandbox_owner" }, logout: vi.fn() }) }));
vi.mock("@/hooks/usePermission", () => ({ usePermission: () => ({ canManageUsers: true }) }));
vi.mock("@/components/NotificationCenter", () => ({ default: () => null }));

const at = (path: string) =>
  render(<MemoryRouter initialEntries={[path]}><TopNavbar selectedFY="2026-27" onFYChange={() => {}} /></MemoryRouter>);
const more = () => screen.getByRole("button", { name: "More" });

describe("the top menu below 1600 px (C-12)", () => {
  it("keeps Dashboard to Invoices in the row and puts Inward Bills, Reports and GST in More", async () => {
    at("/");
    for (const name of ["Dashboard", "Customers", "Businesses", "Products", "Invoices"]) {
      expect(screen.getByRole("link", { name })).not.toHaveClass("hidden");
    }
    // In the row from 1600 px only, and nothing left at Tailwind's 2xl (1536).
    for (const name of ["Inward Bills", "Reports", "GST"]) {
      expect(screen.getByRole("link", { name })).toHaveClass("hidden", "min-[1600px]:flex");
      expect(screen.getByRole("link", { name }).className).not.toMatch(/2xl:/);
    }
    expect(more()).toHaveClass("min-[1600px]:hidden");
    expect(more().className).not.toMatch(/2xl:/);
    expect(more()).toHaveAttribute("aria-haspopup", "menu");

    // Opens with Enter, as a keyboard reaches it by Tab, and shuts with Escape.
    fireEvent.keyDown(more(), { key: "Enter" });
    const menu = await screen.findByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((i) => [i.textContent?.trim(), i.getAttribute("href")])).toEqual([
      ["Inward Bills", "/billing/inward-bills"], ["Reports", "/billing/reports"], ["GST", "/billing/gst-summary"],
    ]);
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("lights More up gold on one of its pages, as board 3 draws it, and that page in its menu", async () => {
    at("/billing/gst-summary");
    // A 10 % gold tint, a 35 % gold border, gold text, and no underline bar (review, S2). bg-primary/12 drew nothing:
    // Tailwind has no 12 step.
    expect(more()).toHaveClass("bg-primary/10", "border", "border-primary/35", "text-primary");
    expect(more()).not.toHaveClass("bg-primary/12");
    expect(more().querySelector("div")).toBeNull();
    // Said to a screen reader too: the page you're on is inside it (review, S1).
    expect(more()).toHaveAttribute("aria-current", "true");
    fireEvent.keyDown(more(), { key: "Enter" });
    const gst = within(await screen.findByRole("menu")).getByRole("menuitem", { name: "GST" });
    expect(gst).toHaveAttribute("aria-current", "page");
    expect(gst).toHaveClass("text-primary");
  });

  it("greys an item under the pointer or focus, as the bar's other menus do; the current page's stays gold (review, m1)", async () => {
    at("/billing/reports");
    fireEvent.keyDown(more(), { key: "Enter" });
    const menu = await screen.findByRole("menu");
    const plain = within(menu).getByRole("menuitem", { name: "Inward Bills" });
    // Radix moves focus to the item under the pointer, so its focus colours are its hover: shadcn's gold accent before.
    expect(plain).toHaveClass("focus:bg-secondary/50", "focus:text-foreground");
    expect(plain).not.toHaveClass("focus:bg-accent");
    const here = within(menu).getByRole("menuitem", { name: "Reports" });
    expect(here).toHaveClass("text-primary", "focus:text-primary");
    expect(here).not.toHaveClass("focus:text-foreground");
  });

  it("keeps the current page's gold tint when its item has focus, so it still looks picked (review 2, Minor 2)", async () => {
    at("/billing/reports");
    fireEvent.keyDown(more(), { key: "Enter" });
    const menu = await screen.findByRole("menu");
    // Radix focuses the item under the pointer and the one the arrow keys reach: Reports' tint turned the menus' grey.
    const here = within(menu).getByRole("menuitem", { name: "Reports" });
    expect(here).toHaveClass("bg-primary/10", "focus:bg-primary/10", "focus:text-primary");
    expect(here).not.toHaveClass("focus:bg-secondary/50");
    // The other items keep the grey board 3 draws, with no ring.
    for (const name of ["Inward Bills", "GST"]) {
      const item = within(menu).getByRole("menuitem", { name });
      expect(item).toHaveClass("focus:bg-secondary/50", "focus:text-foreground");
      expect(item).not.toHaveClass("focus:bg-primary/10");
      expect(item.className).not.toMatch(/ring/);
    }
  });

  it("leaves More plain elsewhere", () => {
    at("/billing/invoice/list");
    expect(more()).not.toHaveClass("text-primary");
    // The same 1 px border, transparent, so More is the same size lit or not.
    expect(more()).toHaveClass("border", "border-transparent");
    expect(more()).not.toHaveClass("border-primary/35");
    expect(more()).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "Invoices" })).toHaveClass("text-primary");
  });

  it("keeps More the links' size, lit or not: 1 px less padding for its 1 px border (review 2, S-2)", () => {
    for (const path of ["/billing/reports", "/"]) {
      const { unmount } = at(path);
      // The links are px-3 py-2 with no border; px-3 py-2 and a border made More 2 px wider and taller (N7).
      expect(screen.getByRole("link", { name: "Invoices" })).toHaveClass("px-3", "py-2");
      expect(more()).toHaveClass("px-[11px]", "py-[7px]", "border");
      expect(more().className.split(/\s+/)).not.toContain("px-3");
      expect(more().className.split(/\s+/)).not.toContain("py-2");
      unmount();
    }
  });

  it("leaves 12 px less after the logo below 1600 px, where More sat under Search on Windows at 1280 (review, m2)", () => {
    at("/");
    const logo = screen.getByRole("img", { name: "GST Billing" }).closest("a") as HTMLElement;
    expect(logo).toHaveClass("mr-3", "min-[1600px]:mr-6");
    expect(logo).not.toHaveClass("mr-6");
  });

  it("shrinks Search to its icon, named, below 1600 px", () => {
    at("/");
    const search = screen.getByRole("button", { name: "Search" });
    expect(within(search).getByText("Search")).toHaveClass("hidden", "min-[1600px]:inline");
    expect(within(search).getByText("⌘K")).toHaveClass("hidden", "min-[1600px]:inline");
    // From 1600 px the padding and the icon it had.
    expect(search).toHaveClass("p-2.5", "min-[1600px]:px-3", "min-[1600px]:py-1.5");
    expect(search.querySelector("svg")).toHaveClass("w-4", "h-4", "min-[1600px]:w-3.5", "min-[1600px]:h-3.5");
    expect(search.outerHTML).not.toMatch(/2xl:/);
  });
});
