/**
 * The bill form's device copies, one owner at a time (the save key's root fix: notes/walkthrough/rootfix/DESIGN.md §2).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { heldCopies, holdCopy, locksHere, OLD_SLOT, readCopies, readCopy, removeCopy, tabHere, takeCopy, writeCopy } from "./billCopies";
import { LAST_USER_KEY } from "./userStorage";

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe("a copy's lock", () => {
  it("is held while its form lives and free once the form lets it go: a live form's copy is never another's to take", async () => {
    expect(locksHere()).toBe(true);
    const release = holdCopy("c1");
    await flush();
    expect(await heldCopies()).toEqual(new Set(["c1"]));
    expect(await takeCopy("c1")).toBeNull();
    release();
    await flush();
    expect(await heldCopies()).toEqual(new Set());
    const took = await takeCopy("c1");
    expect(took).toBeTypeOf("function");
    took!();
  });

  it("goes to one of two forms taking a free copy at once, and the other is told no (two tabs at one copy)", async () => {
    const [a, b] = await Promise.all([takeCopy("c2"), takeCopy("c2")]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    (a ?? b)!();
  });
});

describe("without Web Locks (plain http, or a browser before 2022)", () => {
  it("takes at once and knows no copy as held: the page decides by tab instead (§2.5)", async () => {
    const locks = Object.getOwnPropertyDescriptor(navigator, "locks")!;
    Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
    try {
      expect(locksHere()).toBe(false);
      holdCopy("c3");
      expect(await heldCopies()).toEqual(new Set());
      expect(await takeCopy("c3")).toBeTypeOf("function");
    } finally {
      Object.defineProperty(navigator, "locks", locks);
    }
  });

  it("keeps one id for a tab across reloads, in its session storage", () => {
    const id = tabHere();
    expect(id).toMatch(/^[A-Za-z0-9-]{8,}$/);
    expect(tabHere()).toBe(id);
    sessionStorage.clear();
    expect(tabHere()).not.toBe(id);
  });
});

describe("the slots", () => {
  it("are one per copy, the old slot (main's) among them, and are written only for the one signed in", () => {
    localStorage.setItem(LAST_USER_KEY, "7");
    expect(writeCopy("c4", JSON.stringify({ intentKey: "key-4" }), "7")).toBe(true);
    expect(writeCopy("c5", JSON.stringify({ intentKey: "key-5" }), "8")).toBe(false);
    localStorage.setItem("gst_invoice_draft", JSON.stringify({ form: { businessId: "1" } }));
    localStorage.setItem("gst_invoice_draft:broken", "{");
    expect(readCopies().map((c) => c.copyId).sort()).toEqual(["c4", OLD_SLOT].sort());
    expect(readCopy("c4")).toEqual({ intentKey: "key-4" });
    removeCopy("c4");
    removeCopy(OLD_SLOT);
    expect(readCopies().filter((c) => c.copyId !== "broken")).toEqual([]);
  });

  it("say when a write didn't land (storage full)", () => {
    localStorage.setItem(LAST_USER_KEY, "7");
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    try {
      expect(writeCopy("c6", "{}", "7")).toBe(false);
    } finally {
      full.mockRestore();
    }
  });
});
