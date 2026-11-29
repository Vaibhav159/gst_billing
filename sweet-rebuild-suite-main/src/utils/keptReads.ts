/**
 * The AI import page's bills, kept on this device until each is created or removed (A-19): 2 bills read, a look at
 * Customers and Back, and 0 cards, every read again a free read of the day spent. Each card is kept from the moment
 * its photo is accepted: its photo as dropped, and the card as it stands, in this browser's IndexedDB (photos don't fit
 * in localStorage). They are also held in memory while the app is open, so moving to another page and back is
 * instant, a read or a create under way lands where the page will find it, and the reads stay even when nothing can
 * be kept on the device.
 *
 * D-17 holds for them, as for the bill draft (userStorage): each card is the person's who was signed in when the page
 * opened; nothing is written once someone else is signed in here, or no one is; a card someone else left is deleted
 * at the next load, never shown; logout and another person's login delete the database (clearUserStorage).
 *
 * Two tabs on the page (G5b's concern 4): a tab reads on its own only the bills dropped in it; kept bills it finds
 * waiting, which another tab may be reading, are offered as "Process N with AI". A tab opened during a drop of 10 read
 * all 10 again. Before a bill's Create, the tab claims the card on the device: created or removed in the other tab,
 * the device no longer holds it, and the bill isn't sent (a bill created in one tab and put right and created in the
 * other was booked twice); being created there, it isn't sent either (re-check RC2-4). An edit never writes back a
 * card the device no longer holds, nor clears a claim.
 *
 * ponytail: each tab writes only the cards it changed, with no syncing between tabs: two tabs editing one bill keep
 * the last edit. A photo dropped again in the instant the kept ones load is taken twice.
 */
import type { FileEntry } from "./aiImportEntry";
import { signedInHere, USER_DATABASES } from "./userStorage";

/** A card as kept: all of it but its photo (kept beside it), the page's URL of that, and a create under way. */
export type KeptCard = Omit<FileEntry, "file" | "previewUrl" | "preview" | "creating"> & {
  /** The version of the card's shape it was kept in (KEPT_VERSION); none before 1. */
  version?: number;
  /** gst_last_user when the page opened. */
  owner: string;
  /** Its place in the list: when it was dropped. */
  order: number;
  savedAt: string;
  /** The tab creating it, and when it began (ms): the device's, not the page's (claimCreate). */
  claim?: { by: string; at: number };
};

/** What a tab's claim on a card's Create finds: it's this tab's to create, gone from the device, or another's. */
export type Claim = "claimed" | "gone" | "elsewhere";
/** How long a claim holds: a tab closed during its create held the card for ever. A create answers well within it. */
const CLAIM_MS = 2 * 60 * 1000;
/** A claim on a card by tab `by` at `at`, given the one the card has: another tab's within CLAIM_MS holds. */
export function claimOver(card: KeptCard | undefined, by: string, at: number): Claim {
  if (!card) return "gone";
  return card.claim && card.claim.by !== by && at - card.claim.at < CLAIM_MS ? "elsewhere" : "claimed";
}
/** A card's photo as dropped (a File is stored as it is), and the server's JPEG of a HEIC once read. */
export type KeptPhoto = { id: string; file: File; preview: string };

/** Where cards are kept: IndexedDB in the app, a Map in tests. A write that is refused rejects and writes nothing. */
export interface ReadsBackend {
  getAll(): Promise<{ cards: KeptCard[]; photos: KeptPhoto[] }>;
  /** A new card and its photo, in one write: both or neither. */
  add(card: KeptCard, photo: KeptPhoto): Promise<void>;
  /** A card changed: written only while the device still holds it, its claim kept, else nothing is written and it
   * resolves false. */
  putCard(card: KeptCard): Promise<boolean>;
  /** A card's Create claimed by tab `by` at `at`, in one write: looked for, and marked unless another tab's claim holds
   * (claimOver). */
  claimCard(id: string, by: string, at: number): Promise<Claim>;
  /** Tab `by`'s claim on a card cleared, if it still has it. */
  releaseCard(id: string, by: string): Promise<void>;
  putPhoto(photo: KeptPhoto): Promise<void>;
  remove(ids: string[]): Promise<void>;
}

/**
 * The page's bills, which of them aren't kept on the device, whether the kept ones are in yet, and how many bills a
 * "Create the N ready bills" under way began with (0: none). The run's state is here, not the page's: a page left during
 * a run and opened again held no Create, and a bill corrected and created there was booked twice (review R4-1).
 */
export type ReadsSnapshot = { entries: FileEntry[]; notKept: string[]; loaded: boolean; creatingAll: number };

const STORES = ["cards", "photos"];
/**
 * The shape of a kept card, for a later version to read an earlier one's by: a card kept with no version, read without
 * a default, would throw on a field added since, as `entry.firmMatch.buyer` would (review R4's S-6).
 */
const KEPT_VERSION = 1;
/** What a card kept with a field missing is given for it. */
const CARD_DEFAULTS: Omit<FileEntry, "id" | "file" | "previewUrl" | "preview" | "creating"> = {
  type: "inward", status: "pending", extracted: null, matchedBusiness: null, businessOverrideId: "", errorMsg: "",
  onFile: "", typeConfirmed: false, createdInvoiceId: null, expanded: false, keyIndex: null, keyTotal: null,
  interFirm: false, interFirmBuyer: null, firmMatch: {},
};
let seq = 0;
/** A place in the list after every card so far, in this tab or another. */
const nextOrder = () => Date.now() * 1000 + (seq++ % 1000);

/** The card's state as kept. A read under way went with the page: it's read again when the page next opens. */
function keptState(e: FileEntry, owner: string, order: number): Omit<KeptCard, "savedAt"> {
  const state: Partial<FileEntry> = { ...e };
  delete state.file;
  delete state.previewUrl;
  delete state.preview;
  delete state.creating;
  return { ...(state as Omit<KeptCard, "owner" | "order" | "savedAt">), status: e.status === "processing" ? "pending" : e.status,
    version: KEPT_VERSION, owner, order };
}

/** A kept card as the page holds it, its photo given a URL of its own. */
function heldEntry(card: KeptCard, photo: KeptPhoto): FileEntry {
  const state: Partial<KeptCard> = { ...card };
  delete state.owner;
  delete state.order;
  delete state.savedAt;
  delete state.version;
  delete state.claim;
  // Each field it lacks, or kept as nothing, given its default.
  const given = Object.fromEntries(Object.entries(state).filter(([, v]) => v !== null && v !== undefined));
  return { ...CARD_DEFAULTS, ...(given as Partial<FileEntry>), id: card.id, file: photo.file,
    preview: photo.preview || "", previewUrl: URL.createObjectURL(photo.file), creating: false };
}

/** One person's bills on the AI import page: held in memory, kept on the device as they change. */
export class KeptReads {
  private snap: ReadsSnapshot;
  private listeners = new Set<() => void>();
  private order = new Map<string, number>();
  /** Each card as last written to the device, and the preview kept beside its photo. */
  private kept = new Map<string, { state: string; preview: string }>();
  /** Cards whose last write didn't happen or was refused. */
  private failed = new Set<string>();
  /** Created, or found on file by their Create: nothing left to keep; gone from memory as the page closes. */
  private done = new Set<string>();
  /** Loaded from the device: dropped in another tab, or before a reload. */
  private loadedHere = new Set<string>();
  /** Gone from the device though still on the page: created or removed in another tab. */
  private elsewhere = new Set<string>();
  private queued = new Set<string>();
  private chains = new Map<string, Promise<void>>();
  private pending = new Set<Promise<unknown>>();
  /** This tab, as its claims name it: one store per person per tab (openReads). */
  private readonly tab = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  constructor(readonly owner: string | null, private backend: ReadsBackend | null) {
    this.snap = { entries: [], notKept: [], loaded: !(owner && backend), creatingAll: 0 };
    if (owner && backend) this.track(this.load(owner, backend));
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  snapshot = () => this.snap;

  /** A run of "Create the N ready bills" begun with `n` bills, or ended (0). */
  setCreatingAll = (n: number) => {
    if (n === this.snap.creatingAll) return;
    this.snap = { ...this.snap, creatingAll: n };
    this.emit();
  };

  /**
   * A bill taken to be read, as the store has it now: one waiting or not read is marked as being read and given back;
   * one being read already, read, or gone isn't (null). Both of the page's readers, its own and "Process N with AI",
   * take each bill this way: each took the bills its render or its press showed, and read the same bill twice, the
   * second answer over the first (review R4-2 = R2-I1).
   */
  claim = (id: string): FileEntry | null => {
    const at = this.snap.entries.find((e) => e.id === id);
    if (!at || (at.status !== "pending" && at.status !== "error")) return null;
    const mine: FileEntry = { ...at, status: "processing", errorMsg: "" };
    this.update((prev) => prev.map((e) => (e.id === id ? mine : e)));
    return mine;
  };

  /** Whether the bill was dropped in this tab, which reads it on its own; one loaded from the device waits to be asked. */
  droppedHere = (id: string) => !this.loadedHere.has(id);

  /**
   * A kept card's Create claimed on the device before it is sent, in one write: created or removed in another tab, the
   * device no longer holds it, "gone" (G5b's concern 4); being created in another tab, claimed there within the last
   * 2 minutes, "elsewhere": asked only whether the device held it, a bill put right and created in one tab while the
   * other's run reached it was booked as both (re-check RC2-4). Else it is this tab's, until endCreate. A card never
   * kept, or a device that can't say, is taken as held.
   */
  async claimCreate(id: string): Promise<Claim> {
    if (this.elsewhere.has(id)) return "gone";
    if (!this.owner || !this.backend || !this.kept.has(id)) return "claimed";
    const claim = await this.backend.claimCard(id, this.tab, Date.now()).catch((): Claim => "claimed");
    if (claim === "gone") this.elsewhere.add(id);
    return claim;
  }

  /** A Create answered: a bill created goes from the device with its claim (update); one refused lets go of it. */
  async endCreate(id: string) {
    if (!this.owner || !this.backend || !this.kept.has(id)) return;
    await this.backend.releaseCard(id, this.tab).catch(() => {});
  }

  /** The page's change to its bills: held at once, and written for each card it touched. */
  update = (change: (prev: FileEntry[]) => FileEntry[]) => {
    const prev = this.snap.entries;
    const next = change(prev);
    if (next === prev) return;
    const before = new Map(prev.map((e) => [e.id, e]));
    const touched: string[] = [];
    for (const e of next) {
      const was = before.get(e.id);
      before.delete(e.id);
      if (was === e) continue;
      if (!this.order.has(e.id)) this.order.set(e.id, nextOrder());
      // Its Create answered: created, or on file already (A-33).
      if (e.status === "created" || (e.status === "duplicate" && was?.status === "ready")) this.done.add(e.id);
      touched.push(e.id);
    }
    // Removed.
    for (const id of before.keys()) { this.done.add(id); touched.push(id); }
    this.snap = { ...this.snap, entries: next };
    // A bill created or removed makes room: a card not kept is tried again, with no change of its own.
    const room = touched.some((id) => this.done.has(id));
    for (const id of room ? [...touched, ...this.failed] : touched) this.queue(id);
    this.emit();
  };

  /**
   * The page closing. A created bill goes from memory as it went from the device, so the page opened again shows
   * what a reload would; the rest keep their photos' URLs for it. Held by no one, every URL is let go.
   */
  close() {
    const isHeld = held === this;
    for (const e of this.snap.entries) {
      if ((!isHeld || this.done.has(e.id)) && e.previewUrl) URL.revokeObjectURL(e.previewUrl);
    }
    if (isHeld) this.snap = { ...this.snap, entries: this.snap.entries.filter((e) => !this.done.has(e.id)) };
  }

  /** Let go of all of it in memory, the device untouched: someone else opened the page. */
  discard() {
    for (const e of this.snap.entries) if (e.previewUrl) URL.revokeObjectURL(e.previewUrl);
    this.kept.clear();
    this.snap = { entries: [], notKept: [], loaded: true, creatingAll: 0 };
  }

  /** Every write and the load done (for tests). */
  async settled() {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  private track(p: Promise<unknown>) {
    this.pending.add(p);
    const gone = () => { this.pending.delete(p); };
    p.then(gone, gone);
  }

  /** Whether the cards not kept changed: the footer says so, and closing the tab asks first (ruling 7). */
  private recount() {
    const notKept = this.snap.entries.filter((e) => this.failed.has(e.id) && !this.done.has(e.id)).map((e) => e.id);
    if (notKept.join() === this.snap.notKept.join()) return;
    this.snap = { ...this.snap, notKept };
    this.emit();
  }

  /** Each card written in turn, its latest state at the time: an edit while the last write is under way waits for it. */
  private queue(id: string) {
    if (!this.owner || !this.backend) {
      this.failed.add(id);
      this.recount();
      return;
    }
    if (this.queued.has(id)) return;
    this.queued.add(id);
    const run = (this.chains.get(id) || Promise.resolve())
      .then(() => {
        this.queued.delete(id);
        return this.write(id, this.owner!, this.backend!);
      })
      .catch(() => { this.failed.add(id); })
      .then(() => {
        if (this.chains.get(id) === run) this.chains.delete(id);
        this.recount();
      });
    this.chains.set(id, run);
    this.track(run);
  }

  private async write(id: string, owner: string, backend: ReadsBackend) {
    // Only for the person signed in when the page opened (D-17): someone else has signed in here, or no one is.
    const theirs = signedInHere() === owner;
    const entry = this.snap.entries.find((e) => e.id === id);
    if (!entry || this.done.has(id)) {
      this.failed.delete(id);
      if (this.kept.has(id) && theirs) {
        this.kept.delete(id);
        await backend.remove([id]).catch(() => {});
      }
      return;
    }
    const state = keptState(entry, owner, this.order.get(id)!);
    const text = JSON.stringify(state);
    const last = this.kept.get(id);
    if (last && last.state === text && last.preview === entry.preview) return;
    if (!theirs) {
      this.failed.add(id);
      return;
    }
    const savedAt = new Date().toISOString();
    try {
      if (!last) {
        // A card with no photo couldn't be created after a reload: its photo and card go together or not at all.
        await backend.add({ ...state, savedAt }, { id, file: entry.file, preview: entry.preview });
      } else {
        if (last.state !== text && !(await backend.putCard({ ...state, savedAt }))) {
          // Created or removed in another tab: not written back, nor tried again.
          this.elsewhere.add(id);
          this.kept.delete(id);
          this.failed.delete(id);
          return;
        }
        if (last.preview !== entry.preview) await backend.putPhoto({ id, file: entry.file, preview: entry.preview });
      }
      this.kept.set(id, { state: text, preview: entry.preview });
      this.failed.delete(id);
    } catch {
      // Full, or a photo the browser can't store: the last kept copy stays; the page carries on.
      this.failed.add(id);
    }
  }

  private async load(owner: string, backend: ReadsBackend) {
    let mine: FileEntry[] = [];
    try {
      const { cards, photos } = await backend.getAll();
      const photoOf = new Map(photos.map((p) => [p.id, p]));
      const own = cards.filter((c) => c.owner === owner && photoOf.has(c.id)).sort((a, b) => a.order - b.order);
      const keep = new Set(own.map((c) => c.id));
      // Another person's, or a photo whose card went: a delete that didn't finish (a tab closed during it, another
      // tab holding the database open). Deleted, never shown.
      const stale = [...new Set([...cards, ...photos].map((r) => r.id))].filter((id) => !keep.has(id));
      if (stale.length && signedInHere() === owner) await backend.remove(stale).catch(() => {});
      mine = own.map((c) => {
        const e = heldEntry(c, photoOf.get(c.id)!);
        this.loadedHere.add(c.id);
        this.order.set(c.id, c.order);
        this.kept.set(c.id, { state: JSON.stringify(keptState(e, owner, c.order)), preview: e.preview });
        return e;
      });
    } catch {
      // Blocked or refused: nothing comes back; the bills dropped now are kept as far as they can be.
    }
    this.snap = { ...this.snap, loaded: true };
    // A bill dropped while they loaded comes after them.
    this.update((now) => [...mine, ...now]);
  }
}

/** IndexedDB, as `gst_ai_reads` with a store of cards and one of photos, each by card id; null where there's none. */
function indexedDbBackend(): ReadsBackend | null {
  let factory: IDBFactory | undefined;
  try {
    factory = globalThis.indexedDB;
  } catch {
    return null; // Some WebViews refuse even to say.
  }
  if (!factory) return null;
  const idb = factory;
  let opened: Promise<IDBDatabase> | null = null;
  const open = () => opened || (opened = new Promise<IDBDatabase>((resolve, reject) => {
    const req = idb.open(USER_DATABASES.aiReads, 1);
    req.onupgradeneeded = () => {
      for (const store of STORES) if (!req.result.objectStoreNames.contains(store)) req.result.createObjectStore(store, { keyPath: "id" });
    };
    req.onsuccess = () => {
      const db = req.result;
      // Another tab's logout deletes the database (D-17): this connection mustn't hold it up.
      db.onversionchange = () => { db.close(); opened = null; };
      resolve(db);
    };
    req.onerror = () => { opened = null; reject(req.error); };
  }));
  /** One transaction: what it writes is all written, or (refused, aborted) none of it. */
  const run = <T>(stores: string[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => () => T) =>
    open().then((db) => new Promise<T>((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let result: () => T;
      try {
        result = work(tx);
      } catch (e) {
        // A File the browser can't store is refused as it's put.
        try { tx.abort(); } catch { /* ended already */ }
        reject(e);
        return;
      }
      tx.oncomplete = () => resolve(result());
      tx.onabort = tx.onerror = () => reject(tx.error || new Error("The write was refused."));
    }));
  const none = () => undefined;
  return {
    getAll: () => run(STORES, "readonly", (tx) => {
      const cards = tx.objectStore("cards").getAll() as IDBRequest<KeptCard[]>;
      const photos = tx.objectStore("photos").getAll() as IDBRequest<KeptPhoto[]>;
      return () => ({ cards: cards.result, photos: photos.result });
    }),
    add: (card, photo) => run(STORES, "readwrite", (tx) => {
      tx.objectStore("photos").put(photo);
      tx.objectStore("cards").put(card);
      return none;
    }),
    // Looked for and written in one transaction: another tab's delete or claim comes before it or after it, never
    // between.
    putCard: (card) => run(["cards"], "readwrite", (tx) => {
      const store = tx.objectStore("cards");
      const there = store.get(card.id) as IDBRequest<KeptCard | undefined>;
      there.onsuccess = () => { if (there.result) store.put({ ...card, claim: there.result.claim }); };
      return () => !!there.result;
    }),
    claimCard: (id, by, at) => run(["cards"], "readwrite", (tx) => {
      const store = tx.objectStore("cards");
      const there = store.get(id) as IDBRequest<KeptCard | undefined>;
      let claim: Claim = "gone";
      there.onsuccess = () => {
        claim = claimOver(there.result, by, at);
        if (claim === "claimed") store.put({ ...there.result!, claim: { by, at } });
      };
      return () => claim;
    }),
    releaseCard: (id, by) => run(["cards"], "readwrite", (tx) => {
      const store = tx.objectStore("cards");
      const there = store.get(id) as IDBRequest<KeptCard | undefined>;
      there.onsuccess = () => { if (there.result?.claim?.by === by) store.put({ ...there.result, claim: undefined }); };
      return none;
    }),
    putPhoto: (photo) => run(["photos"], "readwrite", (tx) => { tx.objectStore("photos").put(photo); return none; }),
    remove: (ids) => run(STORES, "readwrite", (tx) => {
      for (const id of ids) for (const store of STORES) tx.objectStore(store).delete(id);
      return none;
    }),
  };
}

let backend: ReadsBackend | null | undefined;
let held: KeptReads | null = null;

/**
 * The AI import page's bills for `owner`, gst_last_user as the page opens: those held from its last visit while the
 * app stays open, else this device's. Someone else's held bills are let go; with no one signed in, nothing is kept.
 */
export function openReads(owner: string | null): KeptReads {
  if (owner && held?.owner === owner) return held;
  if (!owner) return new KeptReads(null, null);
  held?.discard();
  if (backend === undefined) backend = indexedDbBackend();
  held = new KeptReads(owner, backend);
  return held;
}

/** For tests: where cards are kept (null: nowhere, as when IndexedDB is blocked; left out: IndexedDB), none held. */
export function resetKeptReads(next?: ReadsBackend | null) {
  held?.discard();
  held = null;
  backend = next;
}
