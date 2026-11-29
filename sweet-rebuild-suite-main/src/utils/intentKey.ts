/**
 * The key for one purchase being typed on Add Inward Bill, sent as `intent_key` with every Save of it (the re-walk's
 * RW-3; the contract is notes/pr2/walk-fixes/CONTRACT.md §7): the server books a key once, and answers a second send
 * with the purchase on file (`already_booked`).
 *
 * PR 3's src/utils/billIntent.ts has its twin, the bill form's newIntentKey, copied here as it is: once both have
 * landed, one can import the other.
 */

/** A new bill's key: a UUID, or as random a key of the server's shape where the address isn't https. */
export function newIntentKey(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  if (typeof c?.getRandomValues === "function") {
    return Array.from(c.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  const bits = () => Math.random().toString(36).slice(2, 12);
  return `${Date.now().toString(36)}-${bits()}-${bits()}`;
}
