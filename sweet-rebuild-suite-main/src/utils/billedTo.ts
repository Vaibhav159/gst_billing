import type { BilledParty } from "./mockData";

/**
 * The party as the bill was made out to them (B-27): the bill's own copy of their name, address, GSTIN and State,
 * over the customer's record, which may have changed since. The record's other details (mobile, PAN) stay its own:
 * sending goes to the party as they are now. A bill from a server without the copy gives the record, as before.
 */
export function billedTo<C extends object>(inv: { party?: BilledParty }, record: C | null | undefined): C | (C & BilledParty) | undefined {
  if (!inv.party) return record ?? undefined;
  return { ...(record ?? {}), ...inv.party } as C & BilledParty;
}

/** A party's name as the server compares two (party.is_same): "Anil  Gupta" is "ANIL GUPTA". */
export const partyKey = (name: string) => name.trim().split(/\s+/).join(" ").toLowerCase();
