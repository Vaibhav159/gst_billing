/**
 * Where the AI import page keeps its reads on the device, in memory: IndexedDB in the app (utils/keptReads), which
 * jsdom hasn't got. Each write can be made to fail, as a full or refusing browser's does; a failed one writes nothing.
 */
import { claimOver, type KeptCard, type KeptPhoto, type ReadsBackend } from "@/utils/keptReads";

export function memoryReads() {
  const cards = new Map<string, KeptCard>();
  const photos = new Map<string, KeptPhoto>();
  const fail = { add: false, putCard: false, putPhoto: false, remove: false, claim: false };
  const refuse = (what: keyof typeof fail) => {
    if (fail[what]) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
  };
  // A card is stored as a copy, as IndexedDB's structured clone stores it; a File comes back as the same photo.
  const copy = (card: KeptCard): KeptCard => JSON.parse(JSON.stringify(card));
  const backend: ReadsBackend = {
    // In key order, as IndexedDB gives a store's records: not the order they were written in.
    getAll: async () => ({
      cards: [...cards.values()].sort((a, b) => a.id.localeCompare(b.id)).map(copy),
      photos: [...photos.values()].sort((a, b) => a.id.localeCompare(b.id)).map((p) => ({ ...p })),
    }),
    add: async (card, photo) => { refuse("add"); photos.set(photo.id, { ...photo }); cards.set(card.id, copy(card)); },
    putCard: async (card) => {
      refuse("putCard");
      const there = cards.get(card.id);
      if (!there) return false;
      cards.set(card.id, copy({ ...card, claim: there.claim }));
      return true;
    },
    claimCard: async (id, by, at) => {
      refuse("claim");
      const claim = claimOver(cards.get(id), by, at);
      if (claim === "claimed") cards.set(id, { ...cards.get(id)!, claim: { by, at } });
      return claim;
    },
    releaseCard: async (id, by) => {
      const there = cards.get(id);
      if (there?.claim?.by === by) cards.set(id, { ...there, claim: undefined });
    },
    putPhoto: async (photo) => { refuse("putPhoto"); photos.set(photo.id, { ...photo }); },
    remove: async (ids) => { refuse("remove"); for (const id of ids) { cards.delete(id); photos.delete(id); } },
  };
  return { ...backend, cards, photos, fail };
}
