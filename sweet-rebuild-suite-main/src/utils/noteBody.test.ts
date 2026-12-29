/**
 * CHECK-3's C3-1, the credit note's half: "is the note on file what this form sends?" is answered from the body Confirm
 * & Save sends (noteBody), every field of it compared or left out on purpose (NOTE_FIELDS, NOTE_LINE_FIELDS), each
 * shaped as the server keeps it (billing/api/documents.py CreditNoteViewSet.create, _wanted, _rows). As the bill form's
 * (billIntent.test.ts).
 */
import { describe, expect, it } from "vitest";
import type { DjangoCreditNote } from "@/types/api";
import { NOTE_FIELDS, NOTE_LINE_FIELDS, noteBody, noteDiffers, type NoteForm } from "./noteBody";

// Bill 208's necklace back whole and 1.5 g of its payal, the number typed: the form as Confirm & Save reads it.
const form: NoteForm = {
  invoice: 208, date: "2026-11-21", number: "CN-17", typed: true, intentKey: "key-of-note-17",
  lines: [{ id: 501, quantity: "18.400" }, { id: 502, quantity: "1.500" }],
};
// The note as the server answers it: its lines as the columns keep them, and what the body never carries.
const onFile = {
  id: 3, invoice: 208, invoice_number: "208", note_number: "CN-17", note_date: "2026-11-21", total_amount: "140392.00",
  lines: [
    { id: 31, source_line_id: 501, product_name: "Gold necklace 22K", quantity: "18.400", rate: "7400.000", amount: "140244.800" },
    { id: 32, source_line_id: 502, product_name: "Silver payal", quantity: "1.500", rate: "95.000", amount: "146.780" },
  ],
} as unknown as DjangoCreditNote;
const body = noteBody(form);
const keysOf = (o: object) => Object.keys(o);

describe("the credit note on file, set against the body Confirm & Save sends (CHECK-3's C3-1)", () => {
  it("holds the note the body made", () => {
    expect(noteDiffers(onFile, body)).toEqual([]);
  });

  // A field sent only when set (a typed number, Record it anyway) shows up only when asked of an object that has every
  // field (PR 3's C3R-2 Proxy).
  it("names every field the body can send, and every field of its lines, as compared or left out on purpose", () => {
    const line: object = new Proxy({}, { get: () => "1", has: () => true });
    const every: object = new Proxy({}, { get: (_, k) => (k === "lines" ? [line] : "1"), has: () => true });
    const sent = noteBody(every as NoteForm);
    expect(keysOf(sent).filter((k) => !(k in NOTE_FIELDS))).toEqual([]);
    expect(keysOf(sent.lines[0]).filter((k) => !(k in NOTE_LINE_FIELDS))).toEqual([]);
    // And each named field is one the body sends: none named for a field it lost.
    expect(keysOf(NOTE_FIELDS).filter((k) => !(k in sent))).toEqual([]);
    expect(keysOf(NOTE_LINE_FIELDS).filter((k) => !(k in sent.lines[0]))).toEqual([]);
  });

  it("finds each compared field different when it alone is changed", () => {
    const other: Record<string, unknown> = { invoice: 209, note_date: "2026-11-20", note_number: "CN-18" };
    for (const [field, how] of Object.entries(NOTE_FIELDS)) {
      if (how !== true || field === "lines") continue;
      expect(field in other, field).toBe(true);
      expect(noteDiffers(onFile, { ...body, [field]: other[field] }), field).not.toEqual([]);
    }
    const otherLine: Record<string, unknown> = { source_line_id: 503, quantity: "1.501" };
    for (const [field, how] of Object.entries(NOTE_LINE_FIELDS)) {
      if (how !== true) continue;
      expect(field in otherLine, field).toBe(true);
      expect(noteDiffers(onFile, { ...body, lines: [body.lines[0], { ...body.lines[1], [field]: otherLine[field] }] }), field).not.toEqual([]);
    }
    expect(noteDiffers(onFile, { ...body, lines: [] })).not.toEqual([]);
  });

  it("takes a field the body gains that is in neither list as differing, never as held", () => {
    const gained = { ...body, reason: "damaged" } as typeof body;
    expect(noteDiffers(onFile, gained)).toEqual(["the reason (not compared)"]);
    const lineGained = { ...body, lines: [body.lines[0], { ...body.lines[1], rate: "95" }] } as typeof body;
    expect(noteDiffers(onFile, lineGained)).toEqual(["a line's rate (not compared)"]);
  });

  it("leaves out the key and Record it anyway: what the note was found under, and the person's choice", () => {
    expect(noteDiffers(onFile, noteBody({ ...form, intentKey: "key-of-note-17-n", override: true }))).toEqual([]);
  });

  // The other side: a false "differs" sends a person toward Save this as a new note.
  it("holds a note saved as typed: a number with spaces round it, a quantity typed 1.5 kept 1.500, the lines in another order", () => {
    const typed = noteBody({ ...form, number: "  CN-17 ", lines: [{ id: 502, quantity: "1.5" }, { id: 501, quantity: "18.4" }] });
    expect(typed.note_number).toBe("CN-17");
    expect(noteDiffers(onFile, typed)).toEqual([]);
    // Shaped as the server keeps it, whatever the body says: the number stripped, a quantity to the column's 3 places.
    expect(noteDiffers(onFile, { ...typed, note_number: " CN-17\t", lines: [{ source_line_id: 502, quantity: "1.50" }, { source_line_id: 501, quantity: "18.4000" }] })).toEqual([]);
    // The ids and the date as the server reads them.
    expect(noteDiffers(onFile, { ...typed, invoice: " 208 ", note_date: "2026-11-21 " })).toEqual([]);
  });

  it("holds a number only suggested: one not sent is the server's to give", () => {
    expect(noteDiffers({ ...onFile, note_number: "CN/2026-27/4" }, noteBody({ ...form, typed: false }))).toEqual([]);
    expect(noteDiffers({ ...onFile, note_number: "CN/2026-27/4" }, noteBody({ ...form, number: "   " }))).toEqual([]);
  });

  // _wanted: a line of quantity 0 is dropped, and the quantities of one bill line are added up. The form sends neither
  // (a line is sent only when something of it came back, and once), but a body that did would make this very note.
  it("holds lines as the server keeps them: a quantity of 0 dropped, two of one bill line added up", () => {
    expect(noteDiffers(onFile, { ...body, lines: [...body.lines, { source_line_id: 503, quantity: "0.000" }] })).toEqual([]);
    expect(noteDiffers(onFile, { ...body, lines: [body.lines[0], { source_line_id: 502, quantity: "1.000" }, { source_line_id: 502, quantity: "0.500" }] })).toEqual([]);
    expect(noteDiffers(onFile, { ...body, lines: [body.lines[0], { source_line_id: 502, quantity: "1.000" }, { source_line_id: 502, quantity: "0.501" }] }))
      .toEqual(["a line's quantity (1.500 on file, 1.501 here)"]);
  });

  // A quantity is compared on its decimal text, rounded half away from zero at the third place as the column keeps it,
  // not through floats (PR 3's figure).
  it("compares a quantity to the column's 3 places on its decimal text", () => {
    const one = (quantity: string) => ({ ...onFile, lines: [{ ...onFile.lines[0], quantity }] }) as DjangoCreditNote;
    const sent = (quantity: string) => ({ ...body, lines: [{ source_line_id: 501, quantity }] });
    expect(noteDiffers(one("2.004"), sent("2.0035"))).toEqual([]);
    expect(noteDiffers(one("2.003"), sent("2.0035"))).toHaveLength(1);
    expect(noteDiffers(one("18.400"), sent("18.401"))).toEqual(["the line's quantity (18.400 on file, 18.401 here)"]);
  });

  // It isn't in the body: the server works it out from the bill's lines and the quantities, and the form's own figure
  // for a line's last rest (line_rest) can be a paisa off it, which the rupee's rounding can make a rupee.
  it("doesn't compare the total, which the body doesn't carry", () => {
    expect(noteDiffers({ ...onFile, total_amount: "140393.00" }, body)).toEqual([]);
    expect(noteDiffers({ ...onFile, total_amount: undefined } as unknown as DjangoCreditNote, body)).toEqual([]);
  });

  it("says what differs with both sides where it can", () => {
    expect(noteDiffers({ ...onFile, note_date: "2026-11-16" }, { ...body, note_date: "2026-11-17" })).toEqual(["the date (16-11-2026 on file, 17-11-2026 here)"]);
    expect(noteDiffers(onFile, { ...body, note_number: "CN-18" })).toEqual(["the number (CN-17 on file, CN-18 here)"]);
    expect(noteDiffers(onFile, { ...body, invoice: 209 })).toEqual(["the bill (bill 208 on file, another here)"]);
    expect(noteDiffers(onFile, { ...body, lines: [body.lines[0], { source_line_id: 502, quantity: "1.250" }] }))
      .toEqual(["a line's quantity (1.500 on file, 1.250 here)"]);
    expect(noteDiffers(onFile, { ...body, lines: [body.lines[0]] })).toEqual(["the lines (2 on file, 1 here)"]);
    expect(noteDiffers(onFile, { ...body, lines: [body.lines[0], { source_line_id: 503, quantity: "1.500" }] }))
      .toEqual(["a line's piece (another of the bill's lines here)"]);
  });

  // Holding it must be shown, not assumed.
  it("differs when a compared field is missing or can't be read on file", () => {
    const without = (field: string) => ({ ...onFile, [field]: undefined }) as unknown as DjangoCreditNote;
    expect(noteDiffers(without("invoice"), body)).toEqual(["the bill (not known)"]);
    expect(noteDiffers(without("note_date"), body)).toEqual(["the date (not known on file, 21-11-2026 here)"]);
    expect(noteDiffers(without("note_number"), body)).toEqual(["the number (not known on file, CN-17 here)"]);
    expect(noteDiffers(without("lines"), body)).toEqual(["the lines (not known)"]);
    const line = (over: Record<string, unknown>) => ({ ...onFile, lines: [{ ...onFile.lines[0], ...over }, onFile.lines[1]] }) as DjangoCreditNote;
    expect(noteDiffers(line({ source_line_id: null }), body)).toEqual(["the lines (not known)"]);
    expect(noteDiffers(line({ quantity: undefined }), body)).toEqual(["the lines (not known)"]);
  });
});
