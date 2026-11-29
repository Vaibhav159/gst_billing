import { normalizeStateName, STATE_CODES } from "./taxRules";

/**
 * The State box of the customer, firm and Quick Add customer forms (D-29): every State and Union Territory of the GST
 * list (STATE_CODES, the server's GST_CODE), saved in the server's spelling ("JAMMU AND KASHMIR") and shown as bills
 * print it ("Jammu & Kashmir"). The forms upper-cased names of their own list, so "Jammu & Kashmir" went as
 * "JAMMU & KASHMIR" and was refused, and four Union Territories weren't in it. 97 (Other Territory), a GST code that is
 * no State, comes last. 99 (Centre Jurisdiction) isn't listed: no goods are supplied there, and the server refuses it as a
 * sale's place (review of D-29); a record or a GSTIN that brings it shows it as a choice of its own (stateChoices).
 */
const ALL_STATES: { code: string; value: string; label: string }[] = Object.entries(STATE_CODES)
  .map(([code, name]) => ({ code, value: normalizeStateName(name), label: name }));
export const STATE_OPTIONS = ALL_STATES.filter((o) => o.code !== "99")
  .sort((a, b) => Number(a.code === "97") - Number(b.code === "97") || a.label.localeCompare(b.label));

/** The State a GSTIN's first two digits name, 99 included, or undefined (D-29): the forms knew 10 or 30 of the codes. */
export function stateOfGstin(gstin: string) {
  const code = gstin.slice(0, 2);
  return ALL_STATES.find((o) => o.code === code);
}

/**
 * The box's choices for the State it holds: the list, and the one held when the list hasn't it, as a choice of its own:
 * 99 as bills print it, a spelling the GST list doesn't know as stored.
 */
export function stateChoices(held: string | null | undefined) {
  if (!held || STATE_OPTIONS.some((o) => o.value === held)) return STATE_OPTIONS;
  return [...STATE_OPTIONS, ALL_STATES.find((o) => o.value === held) ?? { code: "", value: held, label: held }];
}
