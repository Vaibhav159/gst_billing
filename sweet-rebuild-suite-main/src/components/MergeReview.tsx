import { AlertTriangle, ArrowRight } from "lucide-react";
import { mergeDifferences, mergeFills, type MergeParty } from "@/utils/mergeParties";
import { STATE_CODES, stateInfo } from "@/utils/taxRules";

type Party = MergeParty & { name: string };

const FIELD_NAMES = { gst_number: "GSTIN", pan_number: "PAN", address: "address", state_name: "State", mobile_number: "mobile", email: "email" };

// "a", "a and b", "a, b and c".
const listed = (parts: string[]) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`);

const gstinOf = (party: Party) => (party.gst_number || "").trim().toUpperCase() || "—";
const stateOf = (party: Party) => {
  const state = stateInfo(party.gst_number, party.state_name);
  return STATE_CODES[state.code] || state.name || "—";
};

/**
 * What a merge does, shown before it's done (D-04): both customers' GSTIN and State side by side, what the one kept
 * takes from the other, and that each bill keeps the details it was made with. When they differ (or the server found
 * they do), it says so, and the pop-up's button asks to merge anyway.
 */
export default function MergeReview({ source, target, serverAsked = false }: { source: Party; target: Party; serverAsked?: boolean }) {
  const differences = mergeDifferences(source, target);
  const differ = [differences.gstin ? "GSTIN" : "", differences.state ? "State" : ""].filter(Boolean);
  const fills = mergeFills(source, target);
  return (
    <section aria-label="Merge review" className="p-3 rounded-xl bg-chart-4/5 border border-chart-4/20 text-[12px] space-y-2">
      <div className="flex items-center gap-2 min-w-0">
        <span className="font-semibold text-destructive truncate">{source.name}</span>
        <ArrowRight className="w-3.5 h-3.5 text-chart-4 shrink-0" />
        <span className="font-semibold text-success truncate">{target.name}</span>
      </div>
      <dl className="grid grid-cols-[auto_1fr_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">GSTIN</dt>
        <dd className="font-mono break-all">{gstinOf(source)}</dd>
        <dd className="font-mono break-all">{gstinOf(target)}</dd>
        <dt className="text-muted-foreground">State</dt>
        <dd>{stateOf(source)}</dd>
        <dd>{stateOf(target)}</dd>
      </dl>
      {fills.length > 0 && <p>{target.name} takes the {listed(fills.map((field) => FIELD_NAMES[field]))} of {source.name}.</p>}
      <p className="text-muted-foreground">All bills move to {target.name}. Each bill keeps the GSTIN and State it was made with.</p>
      {(differ.length > 0 || serverAsked) && (
        <p role="alert" className="flex items-start gap-2 text-warning">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          {differ.length > 0 ? `They differ in ${listed(differ)}: merge only if they're one party.` : "They differ: merge only if they're one party."}
        </p>
      )}
    </section>
  );
}
