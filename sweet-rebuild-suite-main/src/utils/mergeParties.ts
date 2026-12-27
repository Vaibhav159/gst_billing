import { hasGstin } from "./gstin";
import { STATE_CODES, stateCodeOf, stateInfo } from "./taxRules";

/** The details of a customer that a merge reads (D-04). */
export interface MergeParty {
  gst_number?: string | null;
  state_name?: string | null;
  pan_number?: string | null;
  address?: string | null;
  mobile_number?: string | null;
  email?: string | null;
}

const cleanGstin = (value?: string | null) => (hasGstin(value) ? (value || "").trim().toUpperCase() : "");

/**
 * Where two customers to merge disagree: a GSTIN both have and don't share, or a State, a GSTIN's own State
 * counting. Mirrors views._merge_differences: the server asks to confirm on the same.
 */
export function mergeDifferences(source: MergeParty, target: MergeParty): { gstin?: [string, string]; state?: [string, string] } {
  const differences: { gstin?: [string, string]; state?: [string, string] } = {};
  const gstins = [cleanGstin(source.gst_number), cleanGstin(target.gst_number)] as [string, string];
  if (gstins[0] && gstins[1] && gstins[0] !== gstins[1]) differences.gstin = gstins;
  const states = [stateInfo(source.gst_number, source.state_name), stateInfo(target.gst_number, target.state_name)];
  if (states[0].code && states[1].code && states[0].code !== states[1].code) {
    differences.state = [STATE_CODES[states[0].code] || states[0].name, STATE_CODES[states[1].code] || states[1].name];
  }
  return differences;
}

/** Whether merging these two asks first: they differ in GSTIN or State. */
export const mergeAsks = (source: MergeParty, target: MergeParty) => Object.keys(mergeDifferences(source, target)).length > 0;

/**
 * What a merge's target takes from its source, having none. Nothing that contradicts its record: a placeholder for a
 * GSTIN, a GSTIN of another State or PAN than its own, or a State or PAN the GSTIN it ends with doesn't have, its own
 * or the one it takes. Mirrors views._merge_fills (review of D-04).
 */
export const MERGE_FILLS = ["gst_number", "pan_number", "address", "state_name", "mobile_number", "email"] as const;

export function mergeFills(source: MergeParty, target: MergeParty): (typeof MERGE_FILLS)[number][] {
  const takes = (field: (typeof MERGE_FILLS)[number]) => !!(source[field] || "").trim() && !(target[field] || "").trim();
  const ownState = stateInfo(target.gst_number, target.state_name).code;
  const ownPan = (target.pan_number || "").trim().toUpperCase();
  const gstin = cleanGstin(source.gst_number);
  const gstinFits = !!gstin && (!ownState || gstin.slice(0, 2) === ownState) && (!ownPan || gstin.slice(2, 12) === ownPan);
  const own = cleanGstin(target.gst_number) || (takes("gst_number") && gstinFits ? gstin : "");
  const fits: Partial<Record<(typeof MERGE_FILLS)[number], boolean>> = {
    gst_number: gstinFits,
    state_name: !own || stateCodeOf("", source.state_name) === own.slice(0, 2),
    pan_number: !own || (source.pan_number || "").trim().toUpperCase() === own.slice(2, 12),
  };
  return MERGE_FILLS.filter((field) => takes(field) && fits[field] !== false);
}
