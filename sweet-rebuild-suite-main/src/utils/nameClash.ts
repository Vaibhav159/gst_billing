import { gstStateName, STATE_CODES, stateCodeOf } from "./taxRules";

/**
 * A customer name already on file (B-17). Names are unique (no migration, the user's answer), and the server refused a
 * second "Ramesh Kumar" with its own words: "name: customer with this Customer Name already exists".
 */

const spaced = (name: string | null | undefined) => (name || "").trim().replace(/\s+/g, " ");

/** Two names the shop reads as one, whatever their case and spaces. */
export function sameName(a: string | null | undefined, b: string | null | undefined): boolean {
  const one = spaced(a).toLowerCase();
  return !!one && one === spaced(b).toLowerCase();
}

/**
 * The one a name is on file as: the very name (its spaces aside) before one of it in another case. Beside an import's
 * "RAMESH KUMAR", which the server lists first in a byte order, the shop was told of the wrong customer (review of
 * B-17). Quick Add and the customer form both ask it.
 */
export function findByName<T extends { name: string }>(rows: readonly T[], name: string | null | undefined): T | undefined {
  const wanted = spaced(name);
  if (!wanted) return undefined;
  return rows.find((row) => spaced(row.name) === wanted) ?? rows.find((row) => sameName(row.name, wanted));
}

/**
 * The town an address ends on: its last line or comma part, without the PIN code ("Old Bazaar, Jaipur - 302001"), and
 * past a State or "India" it may end on ("…, Jaipur, Rajasthan - 302001"; review of B-17).
 */
function townOf(address: string | null | undefined): string {
  const parts = (address || "").split(/[,\n]/).map((part) => part.replace(/\b\d{6}\b/g, "").replace(/^[\s-]+|[\s-]+$/g, ""))
    .filter(Boolean);
  const placeName = (part: string) => /^india$/i.test(part) || (/[a-z]/i.test(part) && !!gstStateName(part));
  while (parts.length && placeName(parts[parts.length - 1])) parts.pop();
  return parts.pop() || "";
}

type Party = { name: string; address?: string | null; state_name?: string | null; mobile_number?: string | null };

/**
 * What to say of it: the customer on file, by town (else State) and mobile, and the name to give the new one instead.
 * `useThem` offers the one on file, where they can go on a bill (Quick Add's "Use them").
 */
export function nameTakenText(onFile: Party, typed: { name: string; address?: string | null }, useThem: boolean): string {
  const mobile = (onFile.mobile_number || "").trim();
  const where = [
    townOf(onFile.address) || STATE_CODES[stateCodeOf("", onFile.state_name)] || "",
    // A no-break space: the halves broke across two lines of the strip (review of B-17).
    /^\d{10}$/.test(mobile) ? `${mobile.slice(0, 5)}\u00a0${mobile.slice(5)}` : mobile,
  ].filter(Boolean).join(" · ");
  const town = townOf(typed.address);
  const rename = `add the town to the name${town ? `: "${spaced(typed.name)}, ${town}"` : ""}.`;
  return `"${onFile.name}" is already a customer${where ? ` (${where})` : ""}. `
    + (useThem ? `Use them, or ${rename}` : rename[0].toUpperCase() + rename.slice(1));
}

/** The server's refusal of a customer for a name on file. */
export function isNameTaken(err: unknown): boolean {
  const response = (err as { response?: { status?: number; data?: { name?: unknown } } } | null)?.response;
  const said = response?.status === 400 ? response.data?.name : undefined;
  return Array.isArray(said) && said.some((m) => /already exists/i.test(String(m)));
}
