/**
 * Saved drafts, delivery challans and credit notes (billing/api/documents.py).
 *
 * Plain calls on the shared axios instance, as the rest of the app fetches,
 * plus one small hook for a list a page shows. None of these documents is a
 * bill: they are read only here, never by the invoice hooks, so none reaches
 * a total, a return or an export by way of the bill lists.
 */
import { useCallback, useEffect, useState } from "react";
import api from "@/utils/api";
import { isIntentKey, SAVE_TIME_LIMIT_MS } from "@/utils/billIntent";
import type {
  AlreadyBooked,
  ChallanSummary,
  DjangoBillDraft,
  DjangoChallan,
  DjangoCreditNote,
  PaginatedResponse,
} from "@/types/api";

type Params = Record<string, string | number | undefined | null>;

// How long a look-up by key waits, as the bill's does (utils/billIntent).
const LOOKUP_TIME_LIMIT_MS = 20_000;

function query(params: Params = {}): string {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") q.set(key, String(value));
  }
  const text = q.toString();
  return text ? `?${text}` : "";
}

/** A challan line or a bill line as the server takes it: the bill form's line payload. */
export interface LinePayload {
  product_name: string;
  hsn_code: string;
  gst_tax_rate: string | number;
  quantity: string | number;
  rate: string | number;
  unit: string;
  cgst: string | number;
  sgst: string | number;
  igst: string | number;
  amount: string | number;
}

export const draftsApi = {
  list: async () => (await api.get<DjangoBillDraft[]>("bill-drafts/")).data,
  /**
   * The draft under a key, or null (the root fix's P5): a device copy whose Save draft went unanswered may be in Drafts.
   * Exact, as the challans' look-up. Throws when the server couldn't be asked or answered more than one.
   */
  findByKey: async (key: string): Promise<DjangoBillDraft | null> => {
    if (!isIntentKey(key)) return null;
    const { data } = await api.get<DjangoBillDraft[]>(`bill-drafts/${query({ intent_key: key })}`, { timeout: LOOKUP_TIME_LIMIT_MS });
    if (!Array.isArray(data) || data.length > 1) throw new Error("The server couldn't look the draft's key up.");
    return data[0] ?? null;
  },
  get: async (id: number | string) => (await api.get<DjangoBillDraft>(`bill-drafts/${id}/`)).data,
  /** With its `intent_key` (W-9): a second send of one draft is answered with the draft on file. */
  create: async (body: Partial<DjangoBillDraft>) =>
    (await api.post<AlreadyBooked<DjangoBillDraft>>("bill-drafts/", body, { timeout: SAVE_TIME_LIMIT_MS })).data,
  /** `version` is the one opened: a save over someone else's is a 409 naming them. */
  update: async (id: number, body: Partial<DjangoBillDraft> & { version: number }) =>
    (await api.patch<DjangoBillDraft>(`bill-drafts/${id}/`, body, { timeout: SAVE_TIME_LIMIT_MS })).data,
  remove: async (id: number) => {
    await api.delete(`bill-drafts/${id}/`);
  },
};

export interface ChallanBody {
  business: number | string;
  customer: number | string;
  challan_number: string;
  challan_date: string;
  place_of_supply?: string;
  note?: string;
  lines?: LinePayload[];
  /** One key per challan being typed: a second send of it is answered with the challan on file. */
  intent_key?: string;
}

export const challansApi = {
  list: async (params: Params = {}) =>
    (await api.get<PaginatedResponse<DjangoChallan>>(`delivery-challans/${query(params)}`)).data,
  get: async (id: number | string) => (await api.get<DjangoChallan>(`delivery-challans/${id}/`)).data,
  /**
   * The challan made under this key, or null (the re-walk's RW-2), the server matching it exactly; a malformed key isn't
   * asked. Throws when the server couldn't be asked, or answers more than one: a server that doesn't look keys up.
   */
  findByKey: async (key: string): Promise<DjangoChallan | null> => {
    if (!isIntentKey(key)) return null;
    const { data } = await api.get<PaginatedResponse<DjangoChallan>>(`delivery-challans/${query({ intent_key: key })}`,
      { timeout: LOOKUP_TIME_LIMIT_MS });
    const rows = data?.results;
    if (!Array.isArray(rows) || rows.length > 1) throw new Error("The server couldn't look the challan's key up.");
    return rows[0] ?? null;
  },
  create: async (body: ChallanBody) =>
    (await api.post<AlreadyBooked<DjangoChallan>>("delivery-challans/", body, { timeout: SAVE_TIME_LIMIT_MS })).data,
  /** A whole replace, so sent again after a lost answer it is the same change; it waits as a create does (review RW-5). */
  update: async (id: number, body: Partial<ChallanBody>) =>
    (await api.patch<DjangoChallan>(`delivery-challans/${id}/`, body, { timeout: SAVE_TIME_LIMIT_MS })).data,
  remove: async (id: number) => {
    await api.delete(`delivery-challans/${id}/`);
  },
  nextNumber: async (businessId: number | string, date: string) =>
    (await api.get<{ next_number: string }>(`delivery-challans/next_number/${query({ business_id: businessId, date })}`)).data
      .next_number,
  /**
   * Pieces that came back: `all`, or `line_ids`, on `returned_on`; `returned_on: null` puts them back with the buyer.
   * With a time limit (review RW-5): one never answered held every action on the challan's page until a reload.
   */
  returnLines: async (id: number, body: { all?: boolean; line_ids?: number[]; returned_on: string | null }) =>
    (await api.post<DjangoChallan>(`delivery-challans/${id}/return_lines/`, body, { timeout: SAVE_TIME_LIMIT_MS })).data,
  /** A firm's challan number series for a period, for the CA's Table 13 row. */
  summary: async (params: { business: number | string; date_from?: string; date_to?: string }) =>
    (await api.get<ChallanSummary>(`delivery-challans/summary/${query(params)}`)).data,
};

export interface CreditNoteBody {
  invoice: number | string;
  note_date: string;
  note_number?: string;
  lines: { source_line_id: number; quantity: string }[];
  /** One key per opening of the form: a second send of the note is answered with the note on file (W-3). */
  intent_key?: string;
  /** Recorded anyway, by the person's press, over a note on file crediting the same pieces (409 duplicate_credit_note). */
  override_warnings?: boolean;
}

export const creditNotesApi = {
  list: async (params: Params = {}) =>
    (await api.get<PaginatedResponse<DjangoCreditNote>>(`credit-notes/${query(params)}`)).data,
  get: async (id: number | string) => (await api.get<DjangoCreditNote>(`credit-notes/${id}/`)).data,
  create: async (body: CreditNoteBody) =>
    (await api.post<AlreadyBooked<DjangoCreditNote>>("credit-notes/", body, { timeout: SAVE_TIME_LIMIT_MS })).data,
  remove: async (id: number) => {
    await api.delete(`credit-notes/${id}/`);
  },
  nextNumber: async (businessId: number | string, date: string) =>
    (await api.get<{ next_number: string }>(`credit-notes/next_number/${query({ business_id: businessId, date })}`)).data
      .next_number,
};

/** A list a page shows: loaded when asked, again on `reload()`. */
export function useLoaded<T>(load: () => Promise<T>, deps: unknown[], enabled = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(enabled);
  const [tick, setTick] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, deps);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setLoading(true);
    run()
      .then((value) => live && (setData(value), setError(null)))
      .catch((e) => live && setError(e))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [run, enabled, tick]);
  return { data, error, loading, reload: () => setTick((t) => t + 1) };
}
