/**
 * The command palette shows only shortcut letters that work (D-20): B, W, R, G and S were listed and did nothing.
 */
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import CommandPalette from "./CommandPalette";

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
