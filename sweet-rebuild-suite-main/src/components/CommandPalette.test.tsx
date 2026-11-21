/**
 * The command palette shows only shortcut letters that work (D-20): B, W, R, G and S were listed and did nothing.
 */
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import CommandPalette from "./CommandPalette";

const { who } = vi.hoisted(() => ({ who: { role: "admin" } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: who.role } }) }));
afterEach(() => { who.role = "admin"; });

vi.mock("@/hooks/useDataStore", () => ({
  useInvoices: () => ({ items: [] }),
  useCustomers: () => ({ items: [] }),
  useProducts: () => ({ items: [] }),
  useBusinesses: () => ({ items: [] }),
}));
vi.mock("@/utils/api", () => ({ default: { get: vi.fn(() => Promise.resolve({ data: [] })) } }));

describe("the command palette", () => {
  it("lists the letters the shortcut keys answer to, and no others", async () => {
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
    Element.prototype.scrollIntoView ??= () => {};
    render(<MemoryRouter><CommandPalette /></MemoryRouter>);
    act(() => { window.dispatchEvent(new Event("open-command-palette")); });
    await screen.findByText("Dashboard");
    const letters = [...document.querySelectorAll("kbd")].map((k) => k.textContent?.trim()).filter(Boolean).sort();
    expect(letters).toEqual(["C", "D", "I", "N", "P"]);
  });
});

describe("the command palette and an open pop-up (re-review of D-20)", () => {
  it("doesn't open under a pop-up such as Quick Add", async () => {
    // Radix pop-ups such as Quick Add don't set aria-modal.
    render(<MemoryRouter><CommandPalette /><div role="dialog" aria-label="Quick Add Customer" /></MemoryRouter>);
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true })); });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("Dashboard")).toBeNull();
  });
});

// The top bar and both phone drawers offer User Management to an admin alone (D-14); the palette, the top bar's Search
// and Ctrl+K, still listed it, and an editor or a viewer who picked it got "Access Denied" (review R-1). Its "New …"
// pages and the N key stay as they are, as ruled.
describe("the command palette's User Management (D-14)", () => {
  const pagesFor = async (role: string) => {
    who.role = role;
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
    Element.prototype.scrollIntoView ??= () => {};
    render(<MemoryRouter><CommandPalette /></MemoryRouter>);
    act(() => { window.dispatchEvent(new Event("open-command-palette")); });
    await screen.findByText("Dashboard");
    return screen.queryByText("User Management");
  };

  it("isn't offered to a viewer", async () => expect(await pagesFor("viewer")).toBeNull());
  it("isn't offered to an editor", async () => expect(await pagesFor("editor")).toBeNull());
  it("is offered to an admin; the rest of the pages are everyone's", async () => {
    expect(await pagesFor("admin")).toBeInTheDocument();
    expect(screen.getByText("Audit Log")).toBeInTheDocument();
    expect(screen.getByText("New Invoice")).toBeInTheDocument();
  });
});
