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

/**
 * A supplier's bill number spelt one way, as the server's inward_number_key: its letters and digits in capitals, a
 * separator between two digits kept as "-". "SJ-101" typed on the inward form and "SJ/101" in a register are one bill
 * (M28); with every separator dropped, 12-3 and 1-23 would be one (full review of PR 2, R3-M3).
 */
export function inwardNumberKey(number: string): string {
  const runs = String(number ?? "").toUpperCase().match(/[0-9A-Z]+|[^0-9A-Z]+/g) ?? [];
  return runs.map((run, i) => (/^[0-9A-Z]/.test(run) ? run
    : /\d$/.test(runs[i - 1] ?? "") && /^\d/.test(runs[i + 1] ?? "") ? "-" : "")).join("");
}
