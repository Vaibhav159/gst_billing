/**
 * The bill form's device copies, one owner at a time (the save key's root fix: notes/walkthrough/rootfix/DESIGN.md §2).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { aliveAgo, clearAlive, copyFreed, dismissedHere, dismissHere, heldCopies, holdCopy, locksHere, markAlive, OLD_SLOT, readCopies, readCopy, removeCopy, takeCopy, writeCopy } from "./billCopies";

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

  it("is waited for by a busy line, which hears once its form lets it go (DR2-8)", async () => {
    const release = holdCopy("c12");
    await flush();
    let freed = false;
    void copyFreed("c12", new AbortController().signal).then(() => { freed = true; });
    await flush();
    expect(freed).toBe(false);
    release();
    await vi.waitFor(() => expect(freed).toBe(true));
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

  it("a live form renews a mark, which says how long ago it was alive, and goes when it ends (CHECK-2's fixes, DESIGN.md §4)", () => {
    expect(aliveAgo("c7")).toBeNull();
    markAlive("c7");
    expect(aliveAgo("c7")).toBeLessThan(1000);
    clearAlive("c7");
    expect(aliveAgo("c7")).toBeNull();
  });

  it("× on a copy whose tab may be open hides it in this tab only (DR2-1)", () => {
    dismissHere("c8");
    expect(dismissedHere()).toEqual(new Set(["c8"]));
    sessionStorage.clear();
    expect(dismissedHere()).toEqual(new Set());
  });
});

describe("the slots", () => {
  it("are one per copy, the old slot (main's) among them; unreadable ones are left out", () => {
    expect(writeCopy("c4", JSON.stringify({ intentKey: "key-4" }))).toBe("device");
    localStorage.setItem("gst_invoice_draft", JSON.stringify({ form: { businessId: "1" } }));
    localStorage.setItem("gst_invoice_draft:broken", "{");
    expect(readCopies().map((c) => c.copyId).sort()).toEqual(["c4", OLD_SLOT].sort());
    expect(readCopy("c4")).toEqual({ intentKey: "key-4" });
    removeCopy("c4");
    removeCopy(OLD_SLOT);
    expect(readCopies()).toEqual([]);
  });

  // CHECK-2's C2-5: a refresh while a save was on its way, on a full device, left nothing to say "Already saved".
  it("go to this tab's storage when the device is full, and say so; nowhere taking it is said too", () => {
    const real = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (this === localStorage) throw new DOMException("full", "QuotaExceededError");
      return real.call(this, k, v);
    });
    try {
      expect(writeCopy("c6", JSON.stringify({ intentKey: "key-6" }))).toBe("tab");
      expect(sessionStorage.getItem("gst_invoice_draft:c6")).not.toBeNull();
      expect(readCopy("c6")).toEqual({ intentKey: "key-6" });
      expect(readCopies().map((c) => c.copyId)).toEqual(["c6"]);
      full.mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
      expect(writeCopy("c9", "{}")).toBeNull();
    } finally {
      full.mockRestore();
    }
  });

  // DR2-5: the older typing on the device and the newer in the tab, and the older one read.
  it("live in one store: a write that lands on the device empties the tab's, and a fall-back first frees the device's", () => {
    sessionStorage.setItem("gst_invoice_draft:c10", JSON.stringify({ savedAt: "2026-11-22T10:00:00Z", v: "tab" }));
    expect(writeCopy("c10", JSON.stringify({ savedAt: "2026-11-22T10:01:00Z", v: "device" }))).toBe("device");
    expect(sessionStorage.getItem("gst_invoice_draft:c10")).toBeNull();
    const real = Storage.prototype.setItem;
    let refusals = 0;
    // The device takes the write once its older copy has gone (it frees the room).
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (this === localStorage && localStorage.getItem(k) !== null) { refusals++; throw new DOMException("full", "QuotaExceededError"); }
      return real.call(this, k, v);
    });
    try {
      expect(writeCopy("c10", JSON.stringify({ savedAt: "2026-11-22T10:02:00Z", v: "newer" }))).toBe("device");
      expect(refusals).toBe(1);
      expect(readCopy("c10")).toEqual(expect.objectContaining({ v: "newer" }));
    } finally {
      full.mockRestore();
    }
  });

  // The code review's CF-8: the fall-back removed the older copy before it knew the new one would land.
  it("keep the older copy when no store takes the new one", () => {
    localStorage.setItem("gst_invoice_draft:c13", JSON.stringify({ v: "older", sentAt: "2026-11-22T10:00:00Z" }));
    // Full for the new copy, which is larger: the older one, put back, fits where it was.
    const real = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (v.includes("newer")) throw new DOMException("full", "QuotaExceededError");
      return real.call(this, k, v);
    });
    try {
      expect(writeCopy("c13", JSON.stringify({ v: "newer" }))).toBeNull();
    } finally {
      full.mockRestore();
    }
    expect(readCopy("c13")).toEqual(expect.objectContaining({ v: "older" }));
  });

  it("found in both stores (a write cut between them), the newer stands and the other goes", () => {
    localStorage.setItem("gst_invoice_draft:c11", JSON.stringify({ savedAt: "2026-11-22T10:00:00Z", v: "older" }));
    sessionStorage.setItem("gst_invoice_draft:c11", JSON.stringify({ savedAt: "2026-11-22T10:05:00Z", v: "newer" }));
    expect(readCopies()).toEqual([{ copyId: "c11", data: expect.objectContaining({ v: "newer" }) }]);
    expect(localStorage.getItem("gst_invoice_draft:c11")).toBeNull();
  });
});
