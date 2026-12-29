/**
 * Why a bill can't be edited (C1, I1), naming what stands in the way with links: its credit notes, filed in the
 * returns against its lines and party, or the challan pieces it billed. The server refuses the same edits with a 409
 * `bill_locked`; the bill's page and the bill form say so before.
 */
import { Fragment } from "react";
import { Link } from "react-router-dom";
import type { BillDocuments } from "@/types/api";

function Links({ items }: { items: { to: string; label: string }[] }) {
  return (
    <>
      {items.map((item, i) => (
        <Fragment key={item.to}>
          {i > 0 && ", "}
          <Link to={item.to} className="font-semibold font-mono text-primary hover:underline">{item.label}</Link>
        </Fragment>
      ))}
    </>
  );
}

export default function BillLock({ documents }: { documents: BillDocuments }) {
  const notes = documents.credit_notes;
  const challans = documents.challans;
  return (
    <div className="space-y-2">
      {notes.length > 0 && (
        <p>
          {notes.length === 1 ? "Credit note " : "Credit notes "}
          <Links items={notes.map((n) => ({ to: `/billing/credit-note/${n.id}`, label: n.note_number }))} />
          {notes.length === 1 ? " is" : " are"} filed against this bill, so its lines, party, firm, type and date can't change.
          {" "}Delete its credit notes first, or make another credit note for goods that came back.
        </p>
      )}
      {challans.length > 0 && (
        <p>
          This bill billed pieces of challan <Links items={challans.map((c) => ({ to: `/billing/challan/${c.id}`, label: c.challan_number }))} />.
          {" "}To change it, delete the bill (its pieces go back with the buyer) and bill them again from the challan.
        </p>
      )}
    </div>
  );
}
