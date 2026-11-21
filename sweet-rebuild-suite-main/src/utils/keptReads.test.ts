/**
 * The AI import page's reads, kept on this device until each bill is created or removed (A-19): 2 bills read, a look
 * at Customers and Back, and 0 cards; reading them again spends the day's few free reads. D-17 holds for them: a
 * person's own data stays theirs across tabs, and the next person on the browser finds none of it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Extracted, FileEntry } from "./aiImportEntry";
import { KeptReads, openReads, resetKeptReads, type KeptCard } from "./keptReads";
import { memoryReads } from "@/test/memoryReads";

let device: ReturnType<typeof memoryReads>;
let urls = 0;
beforeEach(() => {
  device = memoryReads();
  resetKeptReads(device);
  localStorage.setItem("gst_last_user", "7");
  urls = 0;
  URL.createObjectURL = vi.fn(() => `blob:photo-${++urls}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => { localStorage.clear(); resetKeptReads(); });

const READ: Extracted = {
  buyer_gst_number: "08AAGPL3375F1ZO", buyer_name: "KIRAN GOLD HOUSE", seller_gst_number: "08BBBBB0000B1ZT",
  seller_name: "JAIPUR BULLION", invoice_number: "J-28", invoice_date: "2026-09-14", customer_name: "JAIPUR BULLION",
  customer_address: "", customer_gst_number: "08BBBBB0000B1ZT", customer_pan_number: "", customer_mobile_number: "",
  line_items: [{ product_name: "Gold Bar", quantity: 10, rate: 21000, hsn_code: "710813", gst_tax_rate: 0.03, amount: 216300 }],
  total_amount: 216300, cgst_total: 3150, sgst_total: 3150, igst_total: 0,
};
const photo = (name: string) => new File([`jpeg of ${name}`], name, { type: "image/jpeg", lastModified: 1 });
function card(id: string, over: Partial<FileEntry> = {}): FileEntry {
  return {
    id, file: photo(`${id}.jpg`), previewUrl: `blob:${id}`, type: "inward", status: "pending", extracted: null,
    matchedBusiness: null, businessOverrideId: "", errorMsg: "", onFile: "", preview: "", typeConfirmed: false,
    creating: false, createdInvoiceId: null, expanded: false, keyIndex: null, keyTotal: null, interFirm: false,
    interFirmBuyer: null, firmMatch: {}, ...over,
  };
}
/** A card as an earlier visit left it on the device. */
function leftOnDevice(id: string, owner: string, order: number, over: Partial<FileEntry> = {}) {
  const { file, preview, previewUrl: _url, creating: _creating, ...state } = card(id, over);
  device.cards.set(id, { ...state, owner, order, savedAt: "2026-11-07T10:00:00.000Z" } as KeptCard);
  device.photos.set(id, { id, file, preview });
}
const add = (reads: KeptReads, ...cards: FileEntry[]) => reads.update((prev) => [...prev, ...cards]);
const change = (reads: KeptReads, id: string, patch: Partial<FileEntry>) =>
  reads.update((prev) => prev.map((e) => (e.id === id ? { ...e, ...patch } : e)));
const ids = (reads: KeptReads) => reads.snapshot().entries.map((e) => e.id);
async function opened(owner = "7") {
  const reads = openReads(owner);
  await reads.settled();
  return reads;
}
/** The page reloaded: nothing held in memory, the device as it was. */
const reload = () => resetKeptReads(device);

describe("the reads kept on this device (A-19)", () => {
  it("keeps each card with its photo, for the person signed in", async () => {
    const reads = await opened();
    const a = card("a");
    add(reads, a, card("b", { status: "processing" }));
    await reads.settled();
    expect([...device.cards.keys()].sort()).toEqual(["a", "b"]);
    expect(device.cards.get("a")).toMatchObject({ owner: "7", status: "pending" });
    // A read under way goes with the page: it's read again when the page opens.
    expect(device.cards.get("b")!.status).toBe("pending");
    expect(device.photos.get("a")!.file).toBe(a.file);
    // The photo has a store of its own; the page's URL of it and a create under way aren't kept.
    for (const key of ["file", "previewUrl", "preview", "creating"]) expect(device.cards.get("a")).not.toHaveProperty(key);
    expect(reads.snapshot().notKept).toEqual([]);
    // The read, its edits and a HEIC's JPEG from the server.
    change(reads, "a", { status: "ready", extracted: READ, preview: "data:image/jpeg;base64,AAAA" });
    change(reads, "a", { extracted: { ...READ, invoice_number: "J-29" } });
    await reads.settled();
    expect(device.cards.get("a")).toMatchObject({ status: "ready", extracted: { invoice_number: "J-29" } });
    expect(device.photos.get("a")!.preview).toBe("data:image/jpeg;base64,AAAA");
  });

  it("gives back only the person's own cards, deleting another's", async () => {
    leftOnDevice("asha-1", "7", 1, { status: "ready", extracted: READ });
    leftOnDevice("ravi-1", "9", 2, { status: "ready", extracted: READ, preview: "data:image/jpeg;base64,BBBB" });
    device.photos.set("orphan", { id: "orphan", file: photo("orphan.jpg"), preview: "" });
    localStorage.setItem("gst_last_user", "9");
    const reads = await opened("9");
    expect(ids(reads)).toEqual(["ravi-1"]);
    expect([[...device.cards.keys()], [...device.photos.keys()]]).toEqual([["ravi-1"], ["ravi-1"]]);
    // As it was left, its photo with a URL of its own again.
    const [ravi] = reads.snapshot().entries;
    expect(ravi).toMatchObject({ status: "ready", extracted: READ, preview: "data:image/jpeg;base64,BBBB", creating: false });
    expect([ravi.file.name, ravi.previewUrl]).toEqual(["ravi-1.jpg", "blob:photo-1"]);
  });

  it("a load that finds someone else signed in meanwhile leaves their cards on the device (D-17; review R4-9)", async () => {
    // Ravi (9) signed in from another tab as Asha's (7) page opened: his card isn't hers, but nor is it hers to delete.
    leftOnDevice("ravi-1", "9", 1);
    localStorage.setItem("gst_last_user", "9");
    const reads = await opened("7");
    expect(ids(reads)).toEqual([]);
    expect([...device.cards.keys()]).toEqual(["ravi-1"]);
    expect([...device.photos.keys()]).toEqual(["ravi-1"]);
  });

  it("keeps each card with its version, and gives a card kept with fields missing their defaults (review R4's S-6)", async () => {
    const reads = await opened();
    add(reads, card("a"));
    await reads.settled();
    expect(device.cards.get("a")!.version).toBe(1);
    // A card an earlier version kept, before firmMatch and the rest: read without a default, firmMatch.buyer threw.
    device.cards.set("old", { id: "old", status: "ready", extracted: READ, owner: "7", order: 2, savedAt: "2026-11-07T10:00:00.000Z" } as unknown as KeptCard);
    device.photos.set("old", { id: "old", file: photo("old.jpg"), preview: "" });
    reload();
    const again = await opened();
    const old = again.snapshot().entries.find((e) => e.id === "old")!;
    expect(old.firmMatch).toEqual({});
    expect([old.type, old.typeConfirmed, old.businessOverrideId, old.matchedBusiness, old.interFirm, old.errorMsg, old.onFile])
      .toEqual(["inward", false, "", null, false, "", ""]);
    expect(old.extracted).toEqual(READ);
  });

  it("gives back no card whose photo is gone, and the others all the same", async () => {
    leftOnDevice("whole", "7", 1);
    leftOnDevice("no-photo", "7", 2);
    device.photos.delete("no-photo");
    const reads = await opened();
    expect(ids(reads)).toEqual(["whole"]);
    expect([...device.cards.keys()]).toEqual(["whole"]);
  });

  it("writes nothing once someone else has signed in, or no one is", async () => {
    const reads = await opened("7");
    // Ravi signed in from another tab: this tab is on its way to the login page.
    localStorage.setItem("gst_last_user", "9");
    add(reads, card("a"));
    await reads.settled();
    // Signed out.
    localStorage.removeItem("gst_last_user");
    add(reads, card("b"));
    await reads.settled();
    expect([device.cards.size, device.photos.size]).toEqual([0, 0]);
    expect(reads.snapshot().notKept).toEqual(["a", "b"]);
    // No one signed in when the page opened: nothing kept, nothing held.
    const nobody = openReads(null);
    add(nobody, card("c"));
    await nobody.settled();
    expect(device.cards.size).toBe(0);
    expect(openReads(null).snapshot().entries).toEqual([]);
  });

  it("a card whose photo can't be written isn't kept, card and photo alike, and is named as not kept", async () => {
    const reads = await opened();
    device.fail.add = true;
    add(reads, card("a"));
    await reads.settled();
    // Nor is its read written without its photo: such a card couldn't be created after a reload.
    change(reads, "a", { status: "ready", extracted: READ });
    await reads.settled();
    expect([device.cards.size, device.photos.size]).toEqual([0, 0]);
    expect(reads.snapshot().notKept).toEqual(["a"]);
    // Room again (another bill created): its next change keeps it, photo and all.
    device.fail.add = false;
    change(reads, "a", { expanded: true });
    await reads.settled();
    expect(device.cards.get("a")).toMatchObject({ status: "ready", expanded: true });
    expect(device.photos.has("a")).toBe(true);
    expect(reads.snapshot().notKept).toEqual([]);
  });

  it("an edit that can't be written leaves the last kept copy and names the card", async () => {
    const reads = await opened();
    add(reads, card("a", { status: "ready", extracted: READ }));
    await reads.settled();
    device.fail.putCard = true;
    change(reads, "a", { extracted: { ...READ, invoice_number: "J-29" } });
    await reads.settled();
    expect(device.cards.get("a")!.extracted!.invoice_number).toBe("J-28");
    expect(reads.snapshot().notKept).toEqual(["a"]);
    device.fail.putCard = false;
    change(reads, "a", { extracted: { ...READ, invoice_number: "J-30" } });
    await reads.settled();
    expect(device.cards.get("a")!.extracted!.invoice_number).toBe("J-30");
    expect(reads.snapshot().notKept).toEqual([]);
  });

  it("a card not kept is written again once a bill removed or created makes room", async () => {
    const reads = await opened();
    add(reads, card("a", { status: "ready", extracted: READ }), card("b", { status: "ready", extracted: READ }),
      card("c", { status: "ready", extracted: READ }));
    await reads.settled();
    device.fail.putCard = true;
    change(reads, "a", { extracted: { ...READ, invoice_number: "J-29" } });
    await reads.settled();
    expect(reads.snapshot().notKept).toEqual(["a"]);
    // b removed: a's edit goes in, with no change of its own.
    device.fail.putCard = false;
    reads.update((prev) => prev.filter((e) => e.id !== "b"));
    await reads.settled();
    expect(device.cards.get("a")!.extracted!.invoice_number).toBe("J-29");
    expect(reads.snapshot().notKept).toEqual([]);
    // Full again, then c created.
    device.fail.putCard = true;
    change(reads, "a", { extracted: { ...READ, invoice_number: "J-30" } });
    await reads.settled();
    device.fail.putCard = false;
    change(reads, "c", { status: "created", createdInvoiceId: 77 });
    await reads.settled();
    expect(device.cards.get("a")!.extracted!.invoice_number).toBe("J-30");
    expect(reads.snapshot().notKept).toEqual([]);
  });

  it("blocked: nothing kept, every card named as not kept", async () => {
    resetKeptReads(null);
    const reads = openReads("7");
    expect(reads.snapshot().loaded).toBe(true);
    add(reads, card("a"), card("b"));
    // At once: there is nothing to wait for.
    expect(reads.snapshot().notKept).toEqual(["a", "b"]);
    // Held while the app is open all the same: the page opened again has them.
    reads.close();
    expect(ids(openReads("7"))).toEqual(["a", "b"]);
  });

  it("a card created or removed is dropped", async () => {
    const reads = await opened();
    add(reads, card("a", { status: "ready", extracted: READ }), card("b", { status: "ready", extracted: READ }),
      card("c", { status: "ready", extracted: READ }), card("d", { status: "processing" }));
    await reads.settled();
    change(reads, "a", { status: "created", createdInvoiceId: 77 });
    // Found on file by its Create (A-33): nothing left to keep either.
    change(reads, "b", { status: "duplicate", createdInvoiceId: 454 });
    reads.update((prev) => prev.filter((e) => e.id !== "c"));
    // Found on file as it was read: kept, to be looked at and removed.
    change(reads, "d", { status: "duplicate", onFile: "Bill 53 of 11-09-2026 is already on file.", createdInvoiceId: 454 });
    await reads.settled();
    expect([[...device.cards.keys()], [...device.photos.keys()]]).toEqual([["d"], ["d"]]);
    expect(reads.snapshot().notKept).toEqual([]);
  });

  it("comes back in the order the bills were dropped", async () => {
    const reads = await opened();
    add(reads, card("c"), card("a"));
    add(reads, card("b"));
    await reads.settled();
    reload();
    expect(ids(await opened())).toEqual(["c", "a", "b"]);
  });

  it("a bill dropped while the kept ones load comes after them", async () => {
    leftOnDevice("kept", "7", 1);
    const reads = openReads("7");
    add(reads, card("dropped"));
    await reads.settled();
    expect(ids(reads)).toEqual(["kept", "dropped"]);
    expect([...device.cards.keys()].sort()).toEqual(["dropped", "kept"]);
  });
});

describe("the reads held while the app is open (A-19)", () => {
  it("the page opened again has them at once, and a read that lands meanwhile lands on its card and the device", async () => {
    const reads = await opened();
    add(reads, card("a", { status: "processing" }));
    reads.close();
    const again = openReads("7");
    expect([again.snapshot().loaded, again.snapshot().entries[0].status]).toEqual([true, "processing"]);
    // The read answers after the page was left, through the page's own update: it's gone by then.
    change(reads, "a", { status: "ready", extracted: READ });
    await again.settled();
    expect(again.snapshot().entries[0].status).toBe("ready");
    expect(device.cards.get("a")!.status).toBe("ready");
  });

  it("another person opening the page finds none of the last person's bills, held or kept", async () => {
    const reads = await opened("7");
    add(reads, card("a", { status: "ready", extracted: READ }));
    await reads.settled();
    reads.close();
    localStorage.setItem("gst_last_user", "9");
    const ravi = await opened("9");
    expect(ravi.snapshot().entries).toEqual([]);
    expect([device.cards.size, device.photos.size]).toEqual([0, 0]);
  });

  it("the page closing lets a created bill go, as a reload does, and keeps the rest's photos for the next visit", async () => {
    const reads = await opened();
    add(reads, card("a", { status: "ready", extracted: READ }), card("b", { status: "ready", extracted: READ }));
    change(reads, "a", { status: "created", createdInvoiceId: 77 });
    reads.close();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:a");
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith("blob:b");
    const again = openReads("7");
    expect(ids(again)).toEqual(["b"]);
    expect(again.snapshot().entries[0].previewUrl).toBe("blob:b");
    // No one signed in, nothing held: every URL is let go, the ones made after the page opened too.
    const nobody = openReads(null);
    add(nobody, card("c"));
    add(nobody, card("d"));
    nobody.close();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:c");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:d");
  });
});

describe("two tabs on the page (G5b's concern 4)", () => {
  /** A tab: its own memory, this device. */
  async function tab() {
    const reads = new KeptReads("7", device);
    await reads.settled();
    return reads;
  }

  it("a tab finds the bills another dropped, waiting, as not its own to read; those dropped in it are", async () => {
    const first = await tab();
    // A drop of 10: 4 being read, 6 waiting their turn.
    add(first, ...Array.from({ length: 10 }, (_, i) => card(`b${i + 1}`, { status: i < 4 ? "processing" : "pending" })));
    await first.settled();
    const second = await tab();
    expect(second.snapshot().entries.filter((e) => e.status === "pending")).toHaveLength(10);
    expect(second.snapshot().entries.filter((e) => second.droppedHere(e.id))).toEqual([]);
    add(second, card("new"));
    expect(second.droppedHere("new")).toBe(true);
    expect(first.droppedHere("b5")).toBe(true);
  });

  it("a bill created or removed in one tab isn't held by the device for the other, even after an edit there", async () => {
    const first = await tab();
    add(first, card("a", { status: "ready", extracted: READ }), card("b", { status: "ready", extracted: READ }));
    await first.settled();
    const second = await tab();
    expect([await second.claimCreate("a"), await second.claimCreate("b")]).toEqual(["claimed", "claimed"]);
    await second.endCreate("a");
    await second.endCreate("b");
    change(first, "a", { status: "created", createdInvoiceId: 77 });
    first.update((prev) => prev.filter((e) => e.id !== "b"));
    await first.settled();
    // Put right in the second tab: the edit isn't written back over the bill created.
    change(second, "a", { extracted: { ...READ, invoice_number: "J-29" } });
    await second.settled();
    expect(device.cards.has("a")).toBe(false);
    expect([await second.claimCreate("a"), await second.claimCreate("b")]).toEqual(["gone", "gone"]);
  });

  it("a card never kept, or a device that can't say, is taken as held", async () => {
    const nowhere = new KeptReads("7", null);
    nowhere.update(() => [card("a")]);
    expect(await nowhere.claimCreate("a")).toBe("claimed");
    const reads = await tab();
    device.fail.add = true;
    add(reads, card("unkept"));
    await reads.settled();
    expect(await reads.claimCreate("unkept")).toBe("claimed");
    device.fail.add = false;
    add(reads, card("kept"));
    await reads.settled();
    device.fail.claim = true;
    expect(await reads.claimCreate("kept")).toBe("claimed");
  });

  // Asked only whether the device held the card, a tab sent a bill the other was creating: the card goes only once
  // that create answers, and one paper bill was booked as J-5 and J-55 (re-check RC2-4).
  describe("a bill's Create claimed on the device (re-check RC2-4)", () => {
    afterEach(() => { vi.restoreAllMocks(); });

    async function twoTabs() {
      const first = await tab();
      add(first, card("a", { status: "ready", extracted: READ }));
      await first.settled();
      return [first, await tab()] as const;
    }

    it("a card one tab is creating is being created in another for the other, until that create answers", async () => {
      const [first, second] = await twoTabs();
      expect(await first.claimCreate("a")).toBe("claimed");
      expect(await second.claimCreate("a")).toBe("elsewhere");
      // An edit the other tab writes meanwhile doesn't wipe the claim.
      change(second, "a", { extracted: { ...READ, invoice_number: "J-29" } });
      await second.settled();
      expect(device.cards.get("a")!.extracted!.invoice_number).toBe("J-29");
      expect(await second.claimCreate("a")).toBe("elsewhere");
      // Refused: the claim is cleared, and the other tab may create it.
      await first.endCreate("a");
      expect(await second.claimCreate("a")).toBe("claimed");
      // Created there: the card goes, and it's gone for the first.
      change(second, "a", { status: "created", createdInvoiceId: 77 });
      await second.endCreate("a");
      await second.settled();
      expect(await first.claimCreate("a")).toBe("gone");
    });

    it("a tab's own claim isn't another's, and a claim older than 2 minutes counts as none", async () => {
      const [first, second] = await twoTabs();
      const now = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now);
      expect(await first.claimCreate("a")).toBe("claimed");
      expect(await first.claimCreate("a")).toBe("claimed");
      clock.mockReturnValue(now + 119_000);
      expect(await second.claimCreate("a")).toBe("elsewhere");
      // A tab closed during its create holds the card no longer than that.
      clock.mockReturnValue(now + 121_000);
      expect(await second.claimCreate("a")).toBe("claimed");
      expect(await first.claimCreate("a")).toBe("elsewhere");
    });

    it("the claim isn't the page's: a tab that loads the card has none of it", async () => {
      const [first] = await twoTabs();
      await first.claimCreate("a");
      const third = await tab();
      expect(third.snapshot().entries[0]).not.toHaveProperty("claim");
    });
  });
});
