import { hasGstin } from "./gstin";
import { STATE_CODES, stateInfo } from "./taxRules";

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

/** What a merge's target takes from its source, having none: not a GSTIN of another State than its own. */
export const MERGE_FILLS = ["gst_number", "pan_number", "address", "state_name", "mobile_number", "email"] as const;

export function mergeFills(source: MergeParty, target: MergeParty): (typeof MERGE_FILLS)[number][] {
  const own = stateInfo(target.gst_number, target.state_name).code;
  return MERGE_FILLS.filter((field) => (source[field] || "").trim() && !(target[field] || "").trim())
    .filter((field) => field !== "gst_number" || !own || cleanGstin(source.gst_number).slice(0, 2) === own);
}
