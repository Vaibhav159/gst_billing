/**
 * Restore a Full Backup JSON through the real API (audit E1).
 *
 * The Backup page used to write the file into `gst_data_*` localStorage keys,
 * toast "Restore Complete — N restored", and reload. Nothing in the app reads
 * those keys; after the reload every page refetched from the API and the user
 * who had just lost data was told it was back.
 *
 * This creates missing businesses (by GSTIN, else name), products and customers
 * (by name), then sends invoices through invoices/bulk-import/ (which
 * auto-creates any remaining customers and skips numbers that already exist),
 * and reports what the server actually did.
 *
 * Credit notes come back after the bills, each against its own bill and lines
 * (C-30). Delivery challans are not restored: they are working papers, and most
 * pieces on them come back. Neither is ever sent to the bulk import, which
 * books any row not marked inward as a sale.
 */
import { mapDjangoInvoice } from "@/hooks/useDataStore";
import type { AxiosInstance } from "axios";
import { formatApiError } from "./apiError";
import { clashWords, firmOfGstin, gstinKey, hasGstin, neitherOf, sameFirmName, sharedGstinWords } from "./gstin";
import { percentToRate } from "./gstRate";
import { hsnProblem } from "./taxRules";
import { hsnWarning } from "./taxWarnings";

export interface RestoreReport {
  businesses: number;
  products: number;
  customers: number;
  // Refusals (errors, 20 messages a request; errorCount all of them) apart from bills already on file: a restore over
  // current data, the usual case, was reported as failed (review of P2-G3a, I1).
  invoices: { created: number; skipped: number; errors: string[]; errorCount: number; alreadyOnFile: number;
              // Bills booked with a caveat, no failure: a total far from its lines, booked at its lines; 20 a reply,
              // and how many there were (full review of PR 2, R1-M4). Then the HSN codes GSTR-1 won't take of the
              // products restored and the sales booked, every one (PR 1's hand-on to PR 2, C-19).
              notes?: string[]; noteCount?: number };
  // Firms the server wouldn't add, or a prefix it wouldn't take, and why: a restore by someone who may not add a firm
  // stopped at the first (D-16), and so did a firm whose prefix predates the prefix check (review of G8, I3). The
  // products and customers it refused, likewise (review of P2-G1, I1; full review of PR 2, R3-I2).
  skipped: string[];
  /** Credit notes posted against their bills, those already on file, and those that couldn't be, with why (C-30). */
  creditNotes?: { created: number; alreadyOnFile: number; errors: string[] };
  /** Delivery challans in the file: kept there, not restored. */
  challansKept?: number;
}

const lower = (v: unknown) => String(v ?? "").trim().toLowerCase();

/** A backup's firm the restore will add (firmsToAdd). */
export interface FirmToAdd { name: string; gstin: string; bills: number }

/** Every row of a list, page by page. */
async function everyRow<T>(api: AxiosInstance, first: string): Promise<T[]> {
  const all: T[] = [];
  let url: string | null = first;
  while (url) {
    const res: { data?: T[] | { results?: T[]; next?: string | null } } = await api.get(url);
    const data = res.data;
    all.push(...(Array.isArray(data) ? data : data?.results || []));
    url = !Array.isArray(data) && data?.next ? String(data.next).replace(/^.*\/api\//, "") : null;
  }
  return all;
}

/** The rows on file at `path`, each name (lower-cased) to its id; each row to `each` too. */
async function existingNames(api: AxiosInstance, path: string,
                             each?: (row: { id?: unknown; name?: unknown; hsn_code?: unknown; gst_number?: unknown }) => void,
): Promise<Map<string, unknown>> {
  const names = new Map<string, unknown>();
  for (const r of await everyRow<{ id?: unknown; name?: unknown; hsn_code?: unknown }>(api, `${path}?page_size=500`)) {
    names.set(lower(r.name), r.id);
    each?.(r);
  }
  return names;
}

/** A credit note as the backup saved it (credit-notes/): its firm, its bill, its lines. */
export interface SavedCreditNote {
  id?: number | string;
  business?: number | string;
  business_name?: string;
  invoice?: number | string;
  invoice_number?: string;
  invoice_date?: string;
  note_number?: string;
  note_date?: string;
  lines?: { source_line_id?: number | string | null; quantity?: number | string }[];
}
type Keyed = { id?: number | string };
type ListedBill = { id: number; business?: number | string; invoice_number?: string; invoice_date?: string; line_items?: { id: number }[];
                    party_name?: string; party_gstin?: string; customer_name?: string };
type Party = { name: string; gstin: string };

const spaced = (v: unknown) => String(v ?? "").trim().split(/\s+/).join(" ").toLowerCase();
const gstinOf = (v: unknown) => (hasGstin(String(v ?? "")) ? String(v).trim().toUpperCase() : "");

/** Whether two parties are one, as bulk import finds a sale on file (PR 2's `_same_party`): one GSTIN, else one name,
 *  case and spaces aside, when the GSTINs don't disagree. */
function sameParty(a: Party, b: Party) {
  const [ga, gb] = [gstinOf(a.gstin), gstinOf(b.gstin)];
  return ga && gb ? ga === gb : spaced(a.name) === spaced(b.name);
}

/** A note's return as the server's two-tab check matches one (W-3, `_same_return`): its bill, and the set of (bill line,
 *  quantity back), a line listed twice added up and one with nothing back left out. Quantities by value, to the 0.001. */
function returnOf(note: SavedCreditNote) {
  const back = new Map<string, number>();
  for (const line of note.lines || []) {
    const thousandths = Math.round(Number(line.quantity) * 1000);
    if (thousandths) back.set(String(line.source_line_id), (back.get(String(line.source_line_id)) || 0) + thousandths);
  }
  return `${note.invoice}|${[...back].map(([line, q]) => `${line}:${q}`).sort().join(",")}`;
}

/**
 * The backup's credit notes, posted after the bills (C-30). Each finds its bill on file by firm, number, date and the
 * party the backup's copy of it names: by the first three alone, another party's bill of that number and date, beside
 * which bulk import refuses the backup's bill (PR 2), took the note. Each line is the bill's line at the same place as
 * on the backup's copy of that bill (a restored bill's lines are new rows, made in that order). A note whose bill or
 * line can't be found is reported, not guessed; one already on file is left alone.
 */
async function restoreCreditNotes(notes: SavedCreditNote[], data: { businesses?: (Keyed & { name?: string; gst_number?: string })[]; customers?: unknown[];
  invoices?: (Keyed & { line_items?: Keyed[] })[] }, api: AxiosInstance) {
  const result = { created: 0, alreadyOnFile: 0, errors: [] as string[] };
  const firmsOnFile = await everyRow<{ id: number; name?: string; gst_number?: string }>(api, "businesses/?page_size=500");
  const firmIds = new Map(firmsOnFile.map((b) => [lower(b.name), b.id]));
  // A note's firm by its GSTIN first, as bulk import finds a bill's: a firm renamed since the backup kept its bills on
  // file and lost its notes (review of the move, RV-1). Two firms with one GSTIN: by the name.
  const byGstin = new Map<string, number[]>();
  for (const b of firmsOnFile) {
    const g = gstinOf(b.gst_number);
    if (g) byGstin.set(g, [...(byGstin.get(g) || []), b.id]);
  }
  const onFile = new Set((await everyRow<SavedCreditNote>(api, "credit-notes/?page_size=200"))
    .map((n) => `${n.business}|${n.note_number}|${n.note_date}`));
  const backupFirms = new Map((data.businesses || []).map((b) => [String(b.id), b]));
  const backupBills = new Map((data.invoices || []).map((inv) => [String(inv.id), inv]));
  const custById = new Map((data.customers || []).map((c) => [String((c as Keyed)?.id), c]));
  // The party the backup's bill is booked to, as its bulk-import row names it: the bill's copy, else its record's.
  const partyOf = (raw: unknown): Party => {
    const row = backupInvoiceToImportRow(raw, backupFirms, custById);
    return { name: row.partyName || row.customerName || "", gstin: gstinOf(row.partyGstin) || row.customerGST || "" };
  };
  const sorted = [...notes].sort((a, b) => String(a.note_date).localeCompare(String(b.note_date)) || Number(a.id) - Number(b.id));
  // The returns of the backup's notes before this one, in that order (note date, then the order made).
  const returnsBefore = new Set<string>();
  for (const note of sorted) {
    // A second return of the same pieces of a bill was recorded anyway (W-3), so it is again (the scoped review's
    // RW-1): refused as the first's twin, it was left out. Any other note goes as itself, so one deleted and made again
    // since the backup is the server's duplicate_credit_note, reported, not credited twice.
    const pieces = returnOf(note);
    const recordedAnyway = returnsBefore.has(pieces);
    returnsBefore.add(pieces);
    const label = `Credit note ${note.note_number} (bill ${note.invoice_number} of ${note.invoice_date})`;
    const backupFirm = backupFirms.get(String(note.business));
    const firmName = backupFirm?.name || note.business_name || "";
    const sameGstin = byGstin.get(gstinOf(backupFirm?.gst_number));
    const firmId = sameGstin?.length === 1 ? sameGstin[0] : firmIds.get(lower(firmName));
    if (firmId == null) {
      result.errors.push(`${label}: its firm ${firmName || "(unnamed)"} isn't on file, so it wasn't restored.`);
      continue;
    }
    if (onFile.has(`${firmId}|${note.note_number}|${note.note_date}`)) {
      result.alreadyOnFile++;
      continue;
    }
    const query = new URLSearchParams({
      business_id: String(firmId), invoice_number: String(note.invoice_number ?? ""), start_date: String(note.invoice_date ?? ""),
      end_date: String(note.invoice_date ?? ""), type_of_invoice: "outward", include_items: "true", page_size: "10",
    });
    const dated = (await everyRow<ListedBill>(api, `invoices/?${query.toString()}`)).filter((inv) =>
      inv.invoice_number === note.invoice_number && inv.invoice_date === note.invoice_date && String(inv.business) === String(firmId));
    const backupBill = backupBills.get(String(note.invoice));
    const party = backupBill ? partyOf(backupBill) : null;
    const found = party ? dated.filter((inv) => sameParty({ name: inv.party_name || inv.customer_name || "", gstin: inv.party_gstin || "" }, party)) : dated;
    if (found.length !== 1) {
      const other = dated[0]?.party_name || dated[0]?.customer_name;
      result.errors.push(`${label}: ${found.length ? "more than one bill matches it"
        : dated.length ? `bill ${note.invoice_number} of that date on file is ${other}'s, not ${party?.name}'s` : "its bill isn't on file"}, so it wasn't restored.`);
      continue;
    }
    const saved = backupBill?.line_items || [];
    const restored = [...(found[0].line_items || [])].sort((a, b) => Number(a.id) - Number(b.id));
    const lines = (note.lines || []).map((line) => {
      const at = saved.findIndex((s) => String(s.id) === String(line.source_line_id));
      return at >= 0 && saved.length === restored.length ? { source_line_id: restored[at].id, quantity: String(line.quantity) } : null;
    });
    if (!lines.length || lines.some((line: unknown) => line === null)) {
      result.errors.push(`${label}: its bill on file doesn't have the lines the backup's copy has, so it wasn't restored.`);
      continue;
    }
    try {
      await api.post("credit-notes/", { invoice: found[0].id, note_date: note.note_date, note_number: note.note_number, lines,
                                        ...(recordedAnyway ? { override_warnings: true } : {}) });
    } catch (e) {
      const status = (e as { response?: { status?: number } })?.response?.status;
      if (status !== 400 && status !== 409) throw e;
      result.errors.push(`${label}: ${formatApiError(e)}`);
      continue;
    }
    result.created++;
  }
  return result;
}

/**
 * A backup's invoice as a bulk-import row. The Backup page saves invoices as
 * the API returns them (invoice_number, customer_name, line_items); older
 * backups held the app's own shape (invoiceNumber, items). Read only that
 * shape, every invoice of a current backup failed with "No customer name"
 * (review of H8). The party's GSTIN comes from the backup's customers.
 */
export function backupInvoiceToImportRow(raw: any, bizById: Map<string, any>, custById: Map<string, any> = new Map(),
                                         firmNames: Map<string, string> = new Map()) {
  const inv = raw.invoice_number !== undefined || raw.line_items !== undefined ? mapDjangoInvoice(raw) : raw;
  const biz = bizById.get(String(inv.businessId)) || {};
  const cust = custById.get(String(inv.customerId)) || {};
  return {
    invoiceNumber: inv.invoiceNumber,
    invoice_date: inv.invoice_date,
    customerName: inv.customerName,
    customerGST: inv.customerGST || cust.gst_number || "",
    // The party as the bill kept it (B-27): its record may have changed since, or been merged (review of PR 1, I4). A
    // backup from before bills kept one has none, and the server copies the record's.
    ...(raw.party_name !== undefined ? {
      partyName: raw.party_name || "", partyAddress: raw.party_address || "", partyGstin: raw.party_gstin || "",
      partyState: raw.party_state || "",
    } : {}),
    // The firm the restore's firm step found for it, by its name on file: after a rename, two firms of its GSTIN are
    // told apart by it (the audit rerun's O-1).
    firmName: firmNames.get(String(inv.businessId)) || inv.businessName || biz.name || "",
    firmGSTIN: biz.gst_number || "",
    type: inv.type || "OUTWARD",
    // A sale's place of supply (B-05); bulk import otherwise reads it off the heads.
    placeOfSupply: inv.placeOfSupply || "",
    total: inv.total,
    // Its rounding as saved (B-42); a backup from before round-off has none, and the server reads it off the total.
    ...(raw.round_off !== undefined ? { roundOff: Number(raw.round_off) || 0 } : {}),
    // The rest of the bill as saved (D-05): restored without them, 2.5 ct of diamonds paid in cash came back as 2.5
    // gms, paid in no way at all. The e-way details are the API's own fields.
    paymentMode: inv.paymentMode || "",
    ewayBillNumber: raw.eway_bill_number || "", transporterName: raw.transporter_name || "",
    transporterGstin: raw.transporter_gstin || "", vehicleNumber: raw.vehicle_number || "",
    vehicleType: raw.vehicle_type || "", transportMode: raw.transport_mode || "", distanceKm: raw.distance_km ?? null,
    items: (inv.items || []).map((it: any) => ({
      productName: it.productName, hsn: it.hsn || "", gstRate: it.gstRate ?? 0,
      qty: it.qty, rate: it.rate, cgst: it.cgst || 0, sgst: it.sgst || 0, igst: it.igst || 0, amount: it.amount,
      unit: it.unit || "",
    })),
  };
}

/**
 * The backup's firms a restore will add, each with its GSTIN and its bills, as its firm step decides: no firm on file
 * of its GSTIN, none it clashes with or shares it with, and none of its name. For the question before it (the scoped
 * re-check's RR-7): a firm renamed and given a new GSTIN (a proprietorship become a Pvt Ltd) matches by neither key,
 * and the restore adds the old firm and books its whole book again under it.
 */
export function firmsToAdd(data: { businesses?: Array<{ id?: unknown; name?: string | null; gst_number?: string | null }>;
                                   invoices?: Array<{ business?: unknown; businessId?: unknown }> },
                           firmsOnFile: { name?: string | null; gst_number?: string | null }[]): FirmToAdd[] {
  const names = new Set(firmsOnFile.map((f) => lower(f.name)));
  const adding: FirmToAdd[] = [];
  for (const b of data.businesses || []) {
    const { firm, sharing, clash } = firmOfGstin(firmsOnFile, b?.gst_number, b?.name);
    if (firm || sharing.length || clash || !b?.name || names.has(lower(b.name))) continue;
    names.add(lower(b.name));
    const bills = (data.invoices || []).filter((inv) => String(inv?.business ?? inv?.businessId) === String(b.id)).length;
    adding.push({ name: String(b.name), gstin: hasGstin(gstinKey(b.gst_number)) ? gstinKey(b.gst_number) : "", bills });
  }
  return adding;
}

export async function restoreBackup(
  data: { businesses?: any[]; customers?: any[]; products?: any[]; invoices?: any[]; challans?: unknown[]; creditNotes?: SavedCreditNote[] },
  api: AxiosInstance,
  onProgress?: (label: string) => void,
): Promise<RestoreReport> {
  const report: RestoreReport = { businesses: 0, products: 0, customers: 0, invoices: { created: 0, skipped: 0, errors: [], errorCount: 0, alreadyOnFile: 0, notes: [], noteCount: 0 }, skipped: [] };

  onProgress?.("businesses");
  const firmsOnFile: { id?: unknown; name?: string; gst_number?: string }[] = [];
  const haveBiz = await existingNames(api, "businesses/", (b) => firmsOnFile.push(b as (typeof firmsOnFile)[number]));
  // Each backup firm's id to the firm on file it is, or the one just restored, by id and name.
  const firmOf = new Map<string, { id: unknown; name: string }>();
  const firmNotes: string[] = [];
  for (const b of data.businesses || []) {
    // By its GSTIN first, then its name (the audit rerun's O-1): by name alone, a firm renamed since the backup was
    // posted again under its old name with its GSTIN, and its whole book booked again under that second firm. A firm
    // of the GSTIN is that firm, its name on file kept; of two, the one the backup names, else neither. Only the firms
    // on file before the restore: a backup's own two firms of one GSTIN come back as two.
    const { firm: same, sharing, clash } = firmOfGstin(firmsOnFile, b?.gst_number, b?.name);
    if (same) {
      firmOf.set(String(b.id), { id: same.id, name: String(same.name) });
      if (b.name && !sameFirmName(same.name, b.name)) firmNotes.push(`The backup's ${b.name} is your firm ${same.name} (same GSTIN).`);
      continue;
    }
    if (clash) {
      // Its GSTIN one firm's, its name another's (RR-4): its bills go as the backup names them, for the server to refuse.
      report.skipped.push(`${b.name}: ${clashWords(b.gst_number, clash)}, so neither was taken for it.`);
      continue;
    }
    if (sharing.length) {
      const none = neitherOf(sharing);
      report.skipped.push(`${b.name}: ${sharedGstinWords(b.gst_number, sharing)}, and ${none} is the backup's name, so `
        + `${none === "neither" ? none : "none"} was taken for it.`);
      continue;
    }
    if (b?.name && haveBiz.has(lower(b.name))) firmOf.set(String(b.id), { id: haveBiz.get(lower(b.name)), name: b.name });
    if (!b?.name || haveBiz.has(lower(b.name))) continue;
    // A prefix saved before the prefix check (D-15), such as "SGJ/", is one the server refuses with its firm.
    const prefix = String(b.invoice_prefix || "");
    const prefixTaken = /^[A-Za-z0-9-]*$/.test(prefix);
    try {
      const made = await api.post("businesses/", {
        name: b.name, gst_number: b.gst_number || "", address: b.address || "", state_name: b.state_name || "",
        pan_number: b.pan_number || "", mobile_number: b.mobile_number || "", email: b.email || "",
        bank_name: b.bank_name || "", bank_account_number: b.bank_account_number || "",
        bank_ifsc_code: b.bank_ifsc_code || "", bank_branch_name: b.bank_branch_name || "",
        ...(prefixTaken ? { invoice_prefix: prefix } : {}),
        // Its starting credit (C-06): restored without it, the credit chain started from nothing (review of PR 1, I4).
        ...(b.opening_credit_month ? {
          opening_credit_month: b.opening_credit_month, opening_credit_cgst: b.opening_credit_cgst ?? "0",
          opening_credit_sgst: b.opening_credit_sgst ?? "0", opening_credit_igst: b.opening_credit_igst ?? "0",
        } : {}),
      });
      haveBiz.set(lower(b.name), made?.data?.id);
      firmOf.set(String(b.id), { id: made?.data?.id, name: b.name });
    } catch (e: any) {
      // A firm the server refuses is left out, the rest still restored, and the report says which firm and why: only
      // an admin adds one (D-16), and a backup's details may predate a check.
      const status = e?.response?.status;
      if (status !== 403 && status !== 400) throw e;
      report.skipped.push(`${b.name}: ${status === 403 ? e.response.data?.detail || "Only an admin can add a firm." : formatApiError(e)}`);
      continue;
    }
    report.businesses++;
    if (!prefixTaken) {
      report.skipped.push(`${b.name}: its invoice prefix "${prefix}" wasn't restored (letters, digits and dashes only). Set a new one on the firm.`);
    }
  }

  onProgress?.("products");
  // An HSN code GSTR-1 won't take, or none on a sale's line, is restored as today and said (C-19): a product's as the
  // product file says it, a sale's line's as the bill form does, by the code bulk import books, the line's own, else
  // its product's on file. ponytail: the product by its name, case aside, the first listed; bulk import tries the exact
  // name first, so two products named apart only by case may differ.
  const hsnNotes: string[] = [];
  const productHsn = new Map<string, string>();
  const knowHsn = (name: unknown, hsn: unknown) => {
    if (!productHsn.has(lower(name))) productHsn.set(lower(name), String(hsn ?? "").trim());
  };
  const haveProd = await existingNames(api, "products/", (p) => knowHsn(p.name, p.hsn_code));
  for (const pr of data.products || []) {
    if (!pr?.name || haveProd.has(lower(pr.name))) continue;
    // As text: a backup's JSON number, which the server saves as text, stopped the restore here (HSN review, HSN-3).
    const hsn = String(pr.hsn || pr.hsn_code || "");
    try {
      await api.post("products/", {
        // The rate as stored: the server reads an old 0.25 or 1 as its slab, as the app does, and refuses a rate off
        // the list (A-28).
        name: pr.name, hsn_code: hsn,
        gst_tax_rate: pr.gst_tax_rate != null ? pr.gst_tax_rate : percentToRate(pr.gstRate ?? 0, "percent"),
        description: pr.description || "",
        // The unit a new line starts in (D-05); a backup without one leaves the server's default.
        ...(pr.default_unit || pr.defaultUnit ? { default_unit: pr.default_unit || pr.defaultUnit } : {}),
      });
    } catch (e) {
      // A product the server refuses is left out and said, the rest still restored, as a firm is: thrown, no customer
      // or bill came back (review of P2-G1, I1).
      if ((e as { response?: { status?: number } })?.response?.status !== 400) throw e;
      report.skipped.push(`${pr.name}: ${formatApiError(e)}`);
      continue;
    }
    report.products++;
    knowHsn(pr.name, hsn);
    if (hsnProblem(hsn)) hsnNotes.push(`Product '${pr.name}': ${hsnProblem(hsn)}. Saved as given; check it.`);
  }

  onProgress?.("customers");
  const haveCust = await existingNames(api, "customers/");
  // Each backup firm's id to the firm on file it is, or the one just restored: posted without its firms, a customer
  // not yet billed came back in no firm's list (full review of PR 2, R3-M6).
  const firmsOf = (c: { businesses?: unknown }) => (Array.isArray(c.businesses) ? c.businesses : [])
    .map((id: unknown) => firmOf.get(String((id as { id?: unknown } | null)?.id ?? id))?.id)
    .filter((id) => id !== undefined && id !== null);
  for (const c of data.customers || []) {
    if (!c?.name || haveCust.has(lower(c.name))) continue;
    const firms = firmsOf(c);
    try {
      await api.post("customers/", {
        name: c.name, gst_number: c.gst_number || "", state_name: c.state_name || "", address: c.address || "",
        mobile_number: c.mobile_number || "", pan_number: c.pan_number || "", email: c.email || "",
        ...(firms.length ? { businesses: firms } : {}),
      });
    } catch (e) {
      // A customer the server refuses (a State, email or GSTIN saved before today's checks) is left out and said, the
      // rest still restored, as a firm and a product are: thrown, no later customer and not one bill came back, and a
      // backup couldn't be restored after a loss (full review of PR 2, R3-I2). Its bills still come: bulk import makes
      // their party.
      if ((e as { response?: { status?: number } })?.response?.status !== 400) throw e;
      report.skipped.push(`${c.name}: ${formatApiError(e)}`);
      continue;
    }
    report.customers++;
  }

  onProgress?.("invoices");
  const bizById = new Map((data.businesses || []).map((b: any) => [String(b.id), b]));
  const custById = new Map((data.customers || []).map((c: any) => [String(c.id), c]));
  const firmNames = new Map([...firmOf].map(([id, firm]) => [id, firm.name]));
  const rows = (data.invoices || []).map((inv: any) => backupInvoiceToImportRow(inv, bizById, custById, firmNames));
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    const res = await api.post("invoices/bulk-import/", { invoices: chunk });
    report.invoices.created += Number(res.data?.created) || 0;
    report.invoices.skipped += Number(res.data?.skipped) || 0;
    report.invoices.errors.push(...(res.data?.errors || []));
    report.invoices.errorCount += Number(res.data?.error_count ?? res.data?.errors?.length) || 0;
    report.invoices.alreadyOnFile += Number(res.data?.already_on_file_count) || 0;
    report.invoices.notes!.push(...(res.data?.notes || []));
    report.invoices.noteCount! += Number(res.data?.note_count ?? res.data?.notes?.length) || 0;
    // The sales booked, by their row (a server from before created_bills names none).
    for (const { row } of res.data?.created_bills ?? []) {
      const bill = chunk[row];
      if (String(bill?.type || "").toUpperCase() !== "OUTWARD") continue;
      const warning = hsnWarning(bill.items.map((it: { productName: unknown; hsn: unknown }) => ({
        name: String(it.productName ?? ""),
        hsn: String(it.hsn || "").trim() || productHsn.get(lower(it.productName)) || "" })));
      const day = String(bill.invoice_date || "").split("-").reverse().join("-");
      if (warning) hsnNotes.push(`Invoice ${bill.invoiceNumber} of ${day}: ${warning.text}`);
    }
  }
  // A firm found under another name first, as no failure (O-1).
  report.invoices.notes!.unshift(...firmNotes);
  report.invoices.notes!.push(...hsnNotes);
  report.invoices.noteCount! += firmNotes.length + hsnNotes.length;

  // After the bills, which they are against (C-30). Never through the bulk import: it would make each a sale.
  if (data.creditNotes?.length) {
    onProgress?.("credit notes");
    report.creditNotes = await restoreCreditNotes(data.creditNotes, data, api);
  }
  // Kept in the file: working papers, not restored.
  if (data.challans?.length) report.challansKept = data.challans.length;
  return report;
}

/**
 * What a restore did, as the Backup page says it: what failed is the firms, products and customers refused and the
 * bills refused, every one. Bills, not the server's messages, one a refused line: the bills skipped and not on file
 * (full review of PR 2, R3-M7).
 */
export function restoreSummary(report: RestoreReport) {
  const bills = Math.max(report.invoices.skipped - report.invoices.alreadyOnFile, 0) || report.invoices.errorCount;
  const credit = report.creditNotes;
  const failed = report.skipped.length + bills + (credit?.errors.length ?? 0);
  const first = [...report.skipped, ...report.invoices.errors, ...(credit?.errors ?? [])].slice(0, 3);
  // Notes apart, after the failures, and no failure: the bill was booked (R1-M4).
  const notes = report.invoices.notes ?? [];
  const noteCount = Math.max(report.invoices.noteCount ?? 0, notes.length);
  const more = noteCount > 3 ? ` …and ${noteCount - 3} more.` : "";
  return {
    failed,
    title: failed ? "Restore finished with errors" : "Restore Complete",
    description: `Created ${report.businesses} businesses, ${report.products} products, ${report.customers} customers · `
      + `${report.invoices.created} invoices imported, ${report.invoices.alreadyOnFile} already on file`
      + (credit ? ` · ${credit.created} credit notes restored, ${credit.alreadyOnFile} already on file` : "")
      + (report.challansKept ? ` · ${report.challansKept} delivery challans are in the file and kept there, not restored` : "")
      + (failed ? ` · ${failed} failed: ${first.join(" | ")}` : "")
      + (notes.length ? ` · Notes: ${notes.slice(0, 3).join(" | ")}${more}` : ""),
  };
}
