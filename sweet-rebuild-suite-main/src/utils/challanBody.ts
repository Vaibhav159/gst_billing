import type { ChallanBody } from "@/hooks/useDocuments";
import type { DjangoChallan } from "@/types/api";
import { dayWords, linesDiffer, type BillLine } from "@/utils/billIntent";
import { linePayload, lineToSave, type BillHeader, type DraftLine } from "@/utils/invoiceDraft";

/**
 * A challan as Create challan sends it, and as its sent copy holds it (the scoped review's FV-3): the bill form's lines.
 * One function, so the challan on file is set against exactly what the form sends (CHECK-3's C3-1, as the bill form's
 * invoiceCreateBody).
 */
export const challanBody = (form: BillHeader, items: DraftLine[], note: string): ChallanBody => ({
  business: form.businessId, customer: form.customerId, challan_number: form.invoiceNumber.trim(), challan_date: form.date,
  place_of_supply: form.placeOfSupply, note: note.trim(), lines: items.map((it) => linePayload(lineToSave(it, form.isIGST))),
});

/**
 * Each field Create challan sends (`challanBody`, and the key beside it): compared with the challan on file (true), or
 * left out on purpose, with why (CHECK-3's C3-1: a list written beside the body can miss a field, and a correction to it
 * is dropped as "Already saved"). A field the body gains that is neither is named as differing, never taken as held;
 * challanBody.test.ts fails on it too. A line's fields are billIntent.ts's LINE_FIELDS: a challan's lines are built by
 * the bill form's line builder (billing/api/documents.py `_challan_lines`, services/line_items.py, source "form").
 */
export const CHALLAN_FIELDS: Record<string, true | string> = {
  // The number only when typed (`byNumber`): one only suggested is suggested again as the date changes (RV-1, as a bill's).
  business: true, customer: true, challan_number: true, challan_date: true, place_of_supply: true, note: true, lines: true,
  intent_key: "the key the challan on file was found under: the same, by how it was found",
};

/** What the form names beside the ids it sends, for the words. */
export type ChallanHere = { firm?: string; party?: string };

/**
 * What differs between the challan on file and what this form sends (the re-walk's RW-4; CHECK-3's C3-1): every field
 * of the body, each as the server keeps it, said with both sides where they can be. The server keeps a challan as first
 * sent, so a change made after a lost answer isn't on it.
 * - The number, the place and the note: stripped (ChallanHeaderSerializer; DRF trims a CharField). The number only when
 *   `byNumber` (typed): a number only suggested is suggested again when the date changes, and isn't the person's (RV-1).
 *   The date as sent.
 * - The firm and the party: by id.
 * - The lines as a set, each line's product, HSN, unit, quantity, rate and GST rate as the server keeps them
 *   (billIntent.ts linesDiffer: a blank name is "Item", a unit as the server spells it); its money is worked out from them.
 * A field either side lacks isn't shown to match: it differs.
 */
export function challanDiffers(sent: ChallanBody, onFile: DjangoChallan, here: ChallanHere = {}, byNumber = true): string[] {
  const out = Object.keys(sent).filter((k) => !(k in CHALLAN_FIELDS)).map((k) => `the ${k} (not compared)`);
  const text = (v: unknown) => (v === undefined || v === null ? null : String(v).trim());
  const said = (v: string | null) => (v === null ? "not known" : v || "none");
  const both = (what: string, had: string | null, now: string | null) => {
    if (had === null || now === null || had !== now) out.push(`the ${what} (${said(had)} on file, ${said(now)} here)`);
  };
  if (byNumber) both("number", text(onFile.challan_number), text(sent.challan_number));
  if (text(onFile.challan_date) === null || text(onFile.challan_date) !== text(sent.challan_date)) {
    out.push(`the date (${onFile.challan_date ? dayWords(onFile.challan_date) : "not known"} on file, ${sent.challan_date ? dayWords(sent.challan_date) : "not known"} here)`);
  }
  if (text(onFile.business) === null || text(onFile.business) !== text(sent.business)) {
    out.push(`the firm (${onFile.business_name || "not known"} on file${here.firm ? `, ${here.firm} here` : ""})`);
  }
  if (text(onFile.customer) === null || text(onFile.customer) !== text(sent.customer)) {
    out.push(`the party (${onFile.party_name || "not known"} on file${here.party ? `, ${here.party} here` : ""})`);
  }
  both("place of supply", text(onFile.place_of_supply ?? ""), text(sent.place_of_supply ?? ""));
  both("note", text(onFile.note ?? ""), text(sent.note ?? ""));
  out.push(...linesDiffer(onFile.lines as unknown as BillLine[] | undefined, sent.lines as unknown as BillLine[] | undefined));
  return out;
}
