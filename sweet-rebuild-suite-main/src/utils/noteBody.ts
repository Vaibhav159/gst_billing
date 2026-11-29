import type { CreditNoteBody } from "@/hooks/useDocuments";
import type { DjangoCreditNote } from "@/types/api";
import { dayWords, figure } from "@/utils/billIntent";

/** What the credit note form holds, as Confirm & Save reads it: each line is a bill line's id and what came back of it. */
export type NoteForm = {
  invoice: number | string; date: string; number: string; typed: boolean;
  lines: { id: number; quantity: string }[]; intentKey: string; override?: boolean;
};

/**
 * A credit note as Confirm & Save sends it: one function, so the note on file is set against exactly what the form
 * sends (CHECK-3's C3-1, as the bill form's invoiceCreateBody and the challan's challanBody). A number only suggested
 * isn't sent: the server numbers a note sent without one.
 */
export const noteBody = (form: NoteForm): CreditNoteBody => ({
  invoice: form.invoice, note_date: form.date, ...(form.typed && form.number.trim() ? { note_number: form.number.trim() } : {}),
  lines: form.lines.map((l) => ({ source_line_id: l.id, quantity: l.quantity })),
  intent_key: form.intentKey, ...(form.override ? { override_warnings: true } : {}),
});

/**
 * Each field noteBody sends: compared with the note on file (true), or left out on purpose, with why (CHECK-3's C3-1: a
 * list written beside the body can miss a field, and a correction to it is dropped as "Already saved"). A field the body
 * gains that is in neither is named as differing, never taken as held; noteBody.test.ts fails on it too.
 * The total isn't sent, so it isn't here and isn't compared: the server works it out from the bill's lines and the
 * quantities (note_total, to the rupee), each compared, and the form's own figure for a line's last rest can be a paisa
 * off the server's (line_rest), which the rounding can make a rupee: a note saved as typed would read as another.
 */
export const NOTE_FIELDS: Record<string, true | string> = {
  invoice: true, note_date: true,
  // Only when sent: a number not sent is the server's to give.
  note_number: true,
  lines: true,
  intent_key: "the key the note on file was found under: the same, by how it was found",
  override_warnings: "the person's choice to record it over a note on file crediting the same pieces (409 duplicate_credit_note): not on the note",
};
/** The same for each of the body's lines: the bill line it credits and how much came back. */
export const NOTE_LINE_FIELDS: Record<string, true | string> = { source_line_id: true, quantity: true };

// A quantity to the column's 3 places, rounded on its decimal text half away from zero (billIntent.ts's figure).
const thousandths = figure(3);
// An id as the server reads it (_id: int of the text stripped), else not known.
const idOf = (v: unknown) => {
  const text = typeof v === "number" || typeof v === "string" ? String(v).trim() : "";
  return /^[+-]?\d+$/.test(text) ? String(Number(text)) : null;
};
// A date as the server parses it (_day: parse_date of the text stripped), as YYYY-MM-DD, else not known.
const dayOf = (v: unknown) => {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(typeof v === "string" ? v.trim() : "");
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : null;
};

/**
 * The lines as the server keeps them, by bill line, in thousandths (_wanted, then _rows): a quantity of 0 dropped (one
 * not sent is read as 0), those of one bill line added up, each to the column's 3 places. null: a line whose piece or
 * quantity can't be read, or, on file, a quantity missing.
 */
function piecesOf(lines: unknown, sent: boolean): Map<string, number> | null {
  if (!Array.isArray(lines)) return null;
  const out = new Map<string, number>();
  for (const line of lines as Record<string, unknown>[]) {
    const quantity = thousandths(sent ? line?.quantity || 0 : line?.quantity);
    if (quantity === null) return null;
    if (Number(quantity) === 0) continue;
    const id = idOf(line?.source_line_id);
    if (id === null) return null;
    out.set(id, (out.get(id) ?? 0) + Number(quantity));
  }
  return out;
}

/**
 * What differs between the note on file and the body this form sends (CHECK-2's 10.4; CHECK-3's C3-1): every field of
 * the body, each as the server keeps it, said with both sides where it can be. The bill and each line's piece by id; the
 * date as parsed; a typed number stripped, and one not sent not compared; the lines as a set by bill line and quantity.
 * A field either side lacks isn't shown to match: it differs.
 */
export function noteDiffers(note: DjangoCreditNote, sent: CreditNoteBody): string[] {
  const body = sent as unknown as Record<string, unknown>;
  const out = Object.keys(body).filter((k) => !(k in NOTE_FIELDS)).map((k) => `the ${k} (not compared)`);
  const bill = idOf(note.invoice);
  if (bill === null || bill !== idOf(body.invoice)) out.push(bill === null ? "the bill (not known)" : `the bill (bill ${note.invoice_number || bill} on file, another here)`);
  const had = dayOf(note.note_date), now = dayOf(body.note_date);
  if (had === null || had !== now) out.push(`the date (${had ? dayWords(had) : "not known"} on file, ${now ? dayWords(now) : "not known"} here)`);
  const typed = typeof body.note_number === "string" ? body.note_number.trim() : "";
  if (typed && note.note_number !== typed) out.push(`the number (${note.note_number || "not known"} on file, ${typed} here)`);
  const sentLines = Array.isArray(body.lines) ? (body.lines as Record<string, unknown>[]) : [];
  const gained = [...new Set(sentLines.flatMap((l) => Object.keys(l ?? {}).filter((k) => !(k in NOTE_LINE_FIELDS))))];
  out.push(...gained.map((k) => `a line's ${k} (not compared)`));
  const theirs = piecesOf(note.lines, false), ours = piecesOf(body.lines, true);
  if (!theirs || !ours) return [...out, "the lines (not known)"];
  const words = (n: number) => (n / 1000).toFixed(3);
  const which = theirs.size === 1 && ours.size === 1 ? "the line's" : "a line's";
  if (theirs.size !== ours.size) out.push(`the lines (${theirs.size} on file, ${ours.size} here)`);
  else if ([...ours.keys()].some((id) => !theirs.has(id))) out.push(`${which} piece (another of the bill's lines here)`);
  for (const [id, back] of ours) {
    const was = theirs.get(id);
    if (was !== undefined && was !== back) out.push(`${which} quantity (${words(was)} on file, ${words(back)} here)`);
  }
  return out;
}
