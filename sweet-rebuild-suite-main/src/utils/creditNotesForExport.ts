/**
 * The credit notes an export or a statement takes in: every page, through creditNotesApi (C-30).
 *
 * Notes are on the sales side, so a purchases-only export takes none. Delivery challans and drafts are read nowhere
 * here: they are in no return, total or Excel.
 */
import { creditNotesApi } from "@/hooks/useDocuments";
import type { DjangoCreditNote } from "@/types/api";

type Params = Record<string, string | number | undefined | null>;

/** Every credit note the filters pick, 200 a page, until the server says there are no more. */
export async function allCreditNotes(params: Params = {}): Promise<DjangoCreditNote[]> {
  const notes: DjangoCreditNote[] = [];
  const seen = new Set<number>();
  for (let page = 1; ; page++) {
    const data = await creditNotesApi.list({ ...params, page_size: 200, page });
    // A note made while the pages are walked moves the rest down a place: each once.
    for (const note of data?.results ?? []) {
      if (seen.has(note.id)) continue;
      seen.add(note.id);
      notes.push(note);
    }
    if (!data?.next) return notes;
  }
}

/** The filters an Excel export is made with: the firm ("all" or none for every firm), its dates, and sales/purchases. */
export interface CreditNoteExportFilters {
  businessId?: string | number | null;
  /** One party's notes ("all" or none for everyone's). */
  customerId?: string | number | null;
  /** YYYY-MM-DD, by the note's date. */
  startDate?: string;
  endDate?: string;
  /** "INWARD" (purchases only) takes no notes; anything else takes them. */
  typeFilter?: string;
}

/** The period's credit notes for the CA's Excel, for the same firm and dates as its bills. */
export async function creditNotesForExport(filters: CreditNoteExportFilters): Promise<DjangoCreditNote[]> {
  if (String(filters.typeFilter ?? "").toUpperCase() === "INWARD") return [];
  const firm = filters.businessId != null && String(filters.businessId) !== "all" ? filters.businessId : undefined;
  const party = filters.customerId != null && String(filters.customerId) !== "all" ? filters.customerId : undefined;
  return allCreditNotes({ business: firm, customer: party, date_from: filters.startDate, date_to: filters.endDate });
}
