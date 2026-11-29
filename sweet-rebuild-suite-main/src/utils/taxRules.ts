/**
 * Where a supply is taxed. Mirrors billing/tax_rules.py on the server so the
 * preview a user sees and the row that gets written agree.
 */

import { hasGstin } from "./gstin";
import { lineTaxable } from "./money";

/**
 * Two-digit GST state code, or "" when there is no GSTIN. A placeholder ("NA",
 * "URP") is none: its first two letters read as a state made a local walk-in
 * inter-state (H12). Mirrors the GSTIN half of tax_rules.state_code.
 */
export function stateCode(gstin?: string | null): string {
  return hasGstin(gstin) ? (gstin || "").trim().slice(0, 2) : "";
}

/**
 * One spelling per state name: upper-case, "&" read as "AND", whitespace
 * collapsed. Mirrors tax_rules.normalize_state_name.
 */
export function normalizeStateName(name?: string | null): string {
  return (name || "").toUpperCase().replace(/&/g, " AND ").split(/\s+/).filter(Boolean).join(" ");
}

/**
 * A party's two-digit state code: its GSTIN's, else its state name's, else "".
 * Mirrors tax_rules.state_code, side by side, so the preview and the stored
 * heads agree (M16).
 */
export function stateCodeOf(gstin?: string | null, stateName?: string | null): string {
  return stateCode(gstin) || stateNameCode(stateName);
}

/**
 * True when both parties are in the same state (CGST + SGST).
 *
 * Each side resolves to a state code the way the server does — GSTIN first,
 * then state name — and the codes are compared. Comparing raw names whenever
 * either GSTIN was missing disagreed with the server for a firm with a GSTIN
 * and a stale state name, a party with a GSTIN and no state, and
 * "JAMMU & KASHMIR" against "JAMMU AND KASHMIR" (M16). When either side is
 * unknown we assume local: defaulting to inter-state meant a blank capture form
 * opened on "IGST" and an unregistered local supplier's bill was taxed that way.
 * src/test/fixtures/tax-placement.json holds the cases both sides must agree on.
 */
export function isIntraState(
  partyGstin?: string | null,
  firmGstin?: string | null,
  partyState?: string | null,
  firmState?: string | null,
): boolean {
  const a = stateCodeOf(partyGstin, partyState);
  const b = stateCodeOf(firmGstin, firmState);
  return a && b ? a === b : true;
}


/**
 * Which tax rows a printed document should show. Keyed off the heads actually
 * stored on the lines — is_igst_applicable is a prediction from party data,
 * and when a row was written under the other head the two disagree; printing
 * from the prediction showed "IGST 0.00" beside a total that includes CGST/SGST.
 * InvoiceDetail already does this; the PDF/print paths did not.
 */
export function storedShowsIGST(inv: {
  isIGST?: boolean;
  items?: Array<{ cgst?: number; sgst?: number; igst?: number }>;
}): boolean {
  const items = inv.items ?? [];
  const storedIGST = items.some((it) => Number(it.igst) > 0);
  const storedSplit = items.some((it) => Number(it.cgst) > 0 || Number(it.sgst) > 0);
  return storedIGST || (!storedSplit && !!inv.isIGST);
}


/**
 * A bill's GST type from the tax its lines store (B-39), not is_igst_applicable's prediction from party data, which
 * stayed stale for an hour after a party changed. A bill storing no tax goes by the prediction.
 */
export function gstTypeOf(inv: {
  isIGST?: boolean;
  items?: Array<{ cgst?: number; sgst?: number; igst?: number }>;
}): "IGST" | "CGST/SGST" | "IGST and CGST/SGST" {
  const items = inv.items ?? [];
  const igst = items.some((it) => Number(it.igst) > 0);
  const split = items.some((it) => Number(it.cgst) > 0 || Number(it.sgst) > 0);
  if (igst && split) return "IGST and CGST/SGST";
  if (igst || split) return igst ? "IGST" : "CGST/SGST";
  return inv.isIGST ? "IGST" : "CGST/SGST";
}

/** GST state codes -> names. Single copy; the templates all read this one. */
export const STATE_CODES: Record<string, string> = {
  "01": "Jammu & Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh",
  "05": "Uttarakhand", "06": "Haryana", "07": "Delhi", "08": "Rajasthan",
  "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh",
  "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura",
  "17": "Meghalaya", "18": "Assam", "19": "West Bengal", "20": "Jharkhand",
  "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat",
  "25": "Daman & Diu", "26": "Dadra & Nagar Haveli", "27": "Maharashtra",
  "29": "Karnataka", "30": "Goa", "32": "Kerala", "33": "Tamil Nadu",
  "31": "Lakshadweep", "34": "Puducherry", "35": "Andaman & Nicobar Islands", "36": "Telangana",
  "37": "Andhra Pradesh", "38": "Ladakh", "97": "Other Territory", "99": "Centre Jurisdiction",
};

const CODE_BY_NAME: Record<string, string> = Object.fromEntries(
  Object.entries(STATE_CODES).map(([code, name]) => [normalizeStateName(name), code]),
);

/**
 * Older and other names of today's States, as the GST list's code, keyed as stateNameCode reads a name (the audit
 * rerun's NEW 10, which C-41's ruling left): a customer on file with "ORISSA" read as no State, so the bill form gave a
 * bill to Odisha the shop's State and no "Sent to the buyer" choice. The merged UT is the list's 26; its two old halves
 * keep their own, 25 and 26, as the list has them (review of P2-G4, S-8). Mirrors tax_rules.STATE_ALIASES;
 * src/test/fixtures/state-aliases.json holds both.
 */
export const STATE_ALIASES: Record<string, string> = {
  "ORISSA": "21", "PONDICHERRY": "34", "UTTARANCHAL": "05",
  "DADRA AND NAGAR HAVELI AND DAMAN AND DIU": "26", "DAMAN AND DIU AND DADRA AND NAGAR HAVELI": "26",
  "NCT OF DELHI": "07", "NATIONAL CAPITAL TERRITORY OF DELHI": "07", "NEW DELHI": "07",
  "ANDAMAN AND NICOBAR": "35", "JAMMU KASHMIR": "01", "J AND K": "01", "TAMILNADU": "33",
  "CHATTISGARH": "22", "CHHATISGARH": "22", "TELENGANA": "36", "ANDHRA PRADESH NEW": "37",
};

/**
 * A State's name as its 2-digit GST code, or "" for none: the list's own name, "&" as "AND", case, spaces, brackets,
 * dots, commas and dashes aside; else an older or other name (STATE_ALIASES). Every reader of a State name reads it
 * through this. Mirrors tax_rules.state_name_code.
 */
export function stateNameCode(name?: string | null): string {
  const key = normalizeStateName((name || "").replace(/[().,-]/g, " "));
  return CODE_BY_NAME[key] || STATE_ALIASES[key] || "";
}

/** A State's name and code as a bill prints them: "Rajasthan (08)". A code the table doesn't know shows as it is. */
export function placeLabel(code: string): string {
  return STATE_CODES[code] ? `${STATE_CODES[code]} (${code})` : code;
}

/**
 * The place of supply a sale starts on (B-05), as a State's 2-digit code. Goods handed over at the counter are
 * supplied in the shop's State (IGST Act s.10(1)), so a walk-in from another State pays CGST + SGST; a registered dealer
 * from another State starts on having the goods sent, IGST. Either can be changed on the bill.
 */
export function defaultPlaceOfSupply(buyerGstin: string | null | undefined, buyerCode: string, firmCode: string): string {
  return hasGstin(buyerGstin) && buyerCode && buyerCode !== firmCode ? buyerCode : firmCode;
}

/**
 * A place of supply the app works out (from a bill's heads, a GSTIN or a State) as the server stores it: one that isn't a
 * State's GST code, the Centre's 99 above all, is none, and the parties decide. Mirrors tax_rules.worked_out_place (the
 * place-99 ruling, full review of PR 2): apply it to the end of a chain, never inside it, or an IGST bill's 99 falls back
 * to the counter's place and CGST + SGST.
 */
export function workedOutPlace(code: string): string {
  return code && (!STATE_CODES[code] || code === "99") ? "" : code;
}

/**
 * The place of supply a sale's own heads give (review of B-05), or "". A bill that charged CGST + SGST was supplied in
 * the firm's State; one that charged IGST, in the buyer's, when it is known and another. Both, neither or an unknown
 * State give none. Mirrors tax_rules.place_from_heads.
 */
export function placeFromHeads(
  lines: { cgst?: number | string; sgst?: number | string; igst?: number | string }[],
  firmCode: string,
  buyerCode: string,
): string {
  const local = lines.some((line) => Number(line.cgst) > 0 || Number(line.sgst) > 0);
  const inter = lines.some((line) => Number(line.igst) > 0);
  if (local && !inter) return firmCode;
  if (inter && !local) return buyerCode && buyerCode !== firmCode ? buyerCode : "";
  return "";
}

/**
 * A party's state name and two-digit code. GSTIN prefix first; otherwise the
 * name is looked up in the table — the Tally template used to return an empty
 * code for every unregistered buyer, which is precisely the B2C case where a
 * printed place of supply is legally required (CGST Rule 46).
 */
export function stateInfo(gstin: string | null | undefined, stateName: string | null | undefined): { name: string; code: string } {
  const fromGstin = stateCode(gstin);
  if (fromGstin && STATE_CODES[fromGstin]) return { name: STATE_CODES[fromGstin], code: fromGstin };
  return { name: stateName || "", code: stateCodeOf("", stateName) };
}

/**
 * A State as the GST list spells it ("MAHARASHTRA"), the server's choices: from its name or its 2-digit code, the
 * GSTIN's when none is given, "" when the list doesn't know it. Sent as typed, "Maharashtra" was refused as no valid
 * choice (A-27). As the server's customer import reads one (review of P2-G3a, S4).
 */
export function gstStateName(typed: string | null | undefined, gstin?: string | null): string {
  const t = (typed || "").trim();
  const code = !t ? stateCode(gstin) : /^\d{1,2}$/.test(t) ? t.padStart(2, "0") : stateNameCode(t);
  return code && STATE_CODES[code] ? normalizeStateName(STATE_CODES[code]) : "";
}

/**
 * Why an HSN code won't file in GSTR-1's Table 12 (C-19), or "". Codes are 4, 6 or 8 of the digits 0-9: "71131" and
 * "71" went into the portal file unremarked. A blank code is no HSN, said apart. Mirrors tax_rules.hsn_problem.
 */
export function hsnProblem(code: string | null | undefined): string {
  const trimmed = (code || "").trim();
  return trimmed && !/^([0-9]{4}|[0-9]{6}|[0-9]{8})$/.test(trimmed) ? `HSN ${trimmed} isn't 4, 6 or 8 digits` : "";
}

/**
 * A party's 2-digit State code as a stored sale that records no place of supply reads it (gstr1Of): its GSTIN's, else
 * its State by the GST list's own names only ("&" as "AND", case and spaces aside), as every State was read before the
 * aliases (NEW 10), so such a sale files as it was booked (the scoped re-check's RR-2). Mirrors
 * tax_rules.listed_state_code.
 */
export function listedStateCode(gstin?: string | null, stateName?: string | null): string {
  return stateCode(gstin) || CODE_BY_NAME[normalizeStateName(stateName)] || "";
}

/**
 * How a stored sale was booked, by its own heads (the walkthrough re-check's WK-3): true for IGST only, false for
 * CGST + SGST only, null when it carries both or neither. Mirrors tax_rules.booked_interstate.
 */
export function bookedInterstate(inv: { totalCGST?: number; totalSGST?: number; totalIGST?: number }): boolean | null {
  const local = !!Number(inv.totalCGST) || !!Number(inv.totalSGST);
  const inter = !!Number(inv.totalIGST);
  return local === inter ? null : inter;
}

/**
 * Whether a bill may need an e-way bill (B-31): a sale whose goods outside Chapter 71 come to more than ₹50,000, tax
 * included (CGST Rule 138). Chapter 71, the precious metals, stones and jewellery, moves without one (Rule 138(14)),
 * except 7117, imitation jewellery; a service (SAC 99xx: making charges, hallmarking) isn't goods, which alone an e-way
 * bill covers (review of B-31, M3). A line is worth its taxable as stored and its tax. The prompt asked for one on
 * every bill over ₹50,000, gold and purchases too. Mirrors tax_rules.eway_required; src/test/fixtures/
 * eway-required.json holds the cases for both.
 */
export function ewayRequired(
  type: string,
  items: Array<{ hsn?: string; amount?: number; cgst?: number; sgst?: number; igst?: number; qty?: number; rate?: number; unit?: string }>,
): boolean {
  if (type.toLowerCase() !== "outward") return false;
  const exempt = (hsn?: string) => {
    const code = (hsn || "").trim();
    return code.startsWith("99") || (code.startsWith("71") && !code.startsWith("7117"));
  };
  // In whole thousandths, as the server keeps a line's tax heads, so ₹50,000 exactly is no more than ₹50,000. Rounding
  // each line to paise disagreed with the server on a head kept to the thousandth (review of B-31, S4).
  const k = (n?: number) => Math.round((n || 0) * 1000);
  const thousandths = items.filter((it) => !exempt(it.hsn))
    .reduce((sum, it) => sum + k(lineTaxable(it)) + k(it.cgst) + k(it.sgst) + k(it.igst), 0);
  return thousandths > 50000 * 1000;
}

/**
 * The GSTR-1 table a sale files in (C-16) and its place of supply, as tax_rules.classify_b2c gives both: B2B to a
 * party with a GSTIN; to anyone else B2CL when supplied in another State with an invoice value over ₹1 lakh, else
 * B2CS. The place is the bill's own when it records one; else a dealer's GSTIN State; else an unregistered buyer's
 * State when it's another, and the firm's otherwise, a State the app doesn't know included (review of G6: the CA
 * Excel showed "-" for those). A sale that records no place files as it was booked, by its heads (WK-3): IGST in the
 * buyer's State, read with the aliases; CGST + SGST in the firm's. Read through the aliases, a sale to a walk-in on
 * file as "ORISSA", booked CGST + SGST, turned from "Rajasthan (08), B2CS" into "Odisha (21), B2CL" (RR-2); read by
 * the GST list's names alone, one booked IGST lost its Odisha. Heads that don't say read the GST list's names.
 */
export function gstr1Of(
  inv: { placeOfSupply?: string; total: number; totalCGST?: number; totalSGST?: number; totalIGST?: number },
  party: { gst_number?: string | null; state_name?: string | null } | undefined,
  firm: { gst_number?: string | null; state_name?: string | null } | undefined,
): { table: "B2B" | "B2CL" | "B2CS"; place: string } {
  if (hasGstin(party?.gst_number)) return { table: "B2B", place: inv.placeOfSupply || stateCode(party?.gst_number) };
  const booked = inv.placeOfSupply ? null : bookedInterstate(inv);
  const aliases = !!inv.placeOfSupply || booked !== null;
  const own = aliases ? stateInfo(firm?.gst_number, firm?.state_name).code
    : listedStateCode(firm?.gst_number, firm?.state_name);
  const theirs = aliases ? stateInfo(party?.gst_number, party?.state_name).code
    : listedStateCode(party?.gst_number, party?.state_name);
  const place = inv.placeOfSupply || (booked !== false && own && theirs && theirs !== own ? theirs : own);
  const inter = !!own && !!place && place !== own;
  return { table: inter && inv.total > 100000 ? "B2CL" : "B2CS", place };
}
