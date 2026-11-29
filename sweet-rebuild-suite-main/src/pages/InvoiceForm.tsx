import { logger } from "@/utils/logger";
import { rateToPercent } from "@/utils/gstRate";
import { useState, useEffect, useRef } from "react";
import { createPortal, flushSync } from "react-dom";
import { useParams, useNavigate, Link, useLocation } from "react-router-dom";
import { formatDate, itemUnits, paymentModes } from "@/utils/mockData";
import DraftRestoreBanner, { BillOnFileNotice } from "@/components/DraftRestoreBanner";
import UnsavedChangesDialog from "@/components/UnsavedChangesDialog";
import { useUnsavedChanges } from "@/hooks/useUnsavedChanges";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import type { BilledParty, ItemUnit } from "@/utils/mockData";
import { billedTo } from "@/utils/billedTo";
import { useInvoices, useBusinesses, useCustomers, useProducts, generateId, mapDjangoInvoice } from "@/hooks/useDataStore";
import { invoiceCreateBody, type InvoiceToSend } from "@/utils/invoiceBody";
import api from "@/utils/api";
import type { AlreadyBooked, BillDocuments, BillUnderKey, DjangoBillDraft, DjangoChallan, DjangoInvoice, DraftChanged } from "@/types/api";
import { challansApi, draftsApi } from "@/hooks/useDocuments";
import { challanBody, challanDiffers } from "@/utils/challanBody";
import BillLock from "@/components/documents/BillLock";
import { billLocked } from "@/components/documents/documentWords";
import Breadcrumbs from "@/components/Breadcrumbs";
import {
  Plus, Trash2, Save, X, Info, AlertTriangle, Building2, User,
  FileText, Package, Calculator, CheckCircle2, UserPlus, PackageCheck, RotateCcw,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { defaultPlaceOfSupply, isIntraState, placeFromHeads, placeLabel, stateCodeOf } from "@/utils/taxRules";
import { hasGstin } from "@/utils/gstin";
import { taxWarnings } from "@/utils/taxWarnings";
import TaxWarningList from "@/components/TaxWarningList";
import { cn } from "@/utils/utils";
import { motion } from "framer-motion";
import QuickCustomerModal from "@/components/QuickCustomerModal";
import SearchableSelect from "@/components/SearchableSelect";
import QuickProductModal from "@/components/QuickProductModal";
import { useIsMobile } from "@/hooks/use-mobile";
import { useMobileMode } from "@/contexts/MobileModeContext";
import { formatApiError, errorTag } from "@/utils/apiError";
import { pushNotification } from "@/hooks/useNotifications";
import { todayLocal, invoiceDateWarning, fyBounds } from "@/utils/localDate";
import { round2, formatMoney, formatRate, billTotal, formatRoundOff, roundOffLabel } from "@/utils/money";
import {
  draftFromChallanLine, draftFromDuplicate, draftFromSaved, draftFromStored, figureProblem, lineMoney, lineQty, lineRate,
  lineToSave, storedLineKey, typedNumber, withProduct, type BillHeader, type ChallanSource, type DraftLine, type SavedForm,
} from "@/utils/invoiceDraft";
import {
  deleteAllPracticeBills, deletePracticeBill, getPracticeBill, listPracticeBills, nextPracticeNumber, practiceFirm, practiceNumber,
  savePracticeBill,
} from "@/utils/practiceStore";
import { fyOf } from "@/utils/pdfFileName";
import FormNotice from "@/components/billForm/FormNotice";
import PracticeBand from "@/components/billForm/PracticeBand";
import PracticeList from "@/components/billForm/PracticeList";
import { savedAtText } from "@/components/billForm/savedAt";
import { KEPT_ON_SIGNOUT, LAST_USER_KEY, signedInHere, USER_KEYS, writeUserKey } from "@/utils/userStorage";
import { billOnFile, billWords, dayWords, derivedKey, heldFromBody, holdsTyping, whatDiffers, isIntentKey, isSending, keyBeside, lookUpIntent, maybeBooked, newIntentKey, onFileWords, sendEnded, whileSending, withLines, type BillHeld, type BillOnFile } from "@/utils/billIntent";
import { aliveAgo, ALIVE_FOR_MS, clearAlive, copyFreed, dismissedHere, dismissHere, heldCopies, holdCopy, locksHere, markAlive, newCopyId, OLD_SLOT, readCopies, readCopy, removeCopy, takeCopy, writeCopy } from "@/utils/billCopies";
import { usePermission } from "@/hooks/usePermission";
import { phoneDigits } from "@/utils/phone";

/**
 * The bill form, and three documents made on it (the features lane): a delivery challan (goods sent on approval, its
 * own numbers, in no return), and a practice bill (kept on this device only, sent nowhere). A new bill can also be
 * finished from a saved draft, or made from a challan's kept pieces.
 */
interface InvoiceFormProps { mode: "create" | "edit"; kind?: "bill" | "challan" | "practice" }

/** May save drafts: editors and admins. A page test that renders the form without the sign-in around it gets no. */
function useMayDraft(): boolean {
  try {
    return usePermission().canCreate;
  } catch {
    return false;
  }
}

type Refusal = { response?: { status?: number; data?: Record<string, unknown> } } | null | undefined;

/** A refusal of the pieces or the draft a bill is made from, in the server's words without its field's name. */
function sourceProblem(err: unknown): string | null {
  const data = (err as Refusal)?.response?.data;
  const said = data?.challan_lines ?? data?.lines ?? data?.data;
  const text = Array.isArray(said) ? said[0] : said;
  return typeof text === "string" ? text : null;
}

/** The server's code for a 409 (draft_changed, draft_gone, challan_piece_taken, bill_locked, …), or "". */
function conflictCode(err: unknown): string {
  const res = (err as Refusal)?.response;
  return res?.status === 409 && typeof res.data?.error === "string" ? res.data.error : "";
}

// A Save draft, and a challan's create, whose answer didn't come back (W-9, W-8): sent again with its key, it is kept once.
const DRAFT_UNHEARD = "The answer didn't come back, so the draft may be saved. Save draft again: it won't be kept twice.";
const CHALLAN_UNHEARD = "The answer didn't come back, so the challan may be saved. Create challan again: it won't be saved twice.";
// A challan's edit whose answer didn't come back (review RW-5): it may have gone in, and it is a whole replace.
const CHALLAN_EDIT_UNHEARD = "The answer didn't come back, so the change may already be saved. Update challan again: it is the same change.";

/** What the challan's page hands a bill for its kept pieces. */
type FromChallan = { challanId: number; challanNumber: string; lines: { id: number; quantity: string | number }[] };

// The Payment box's choices, named as the PDF and the Excel name them (B-29), credit with the shop's word for it; blank
// is "Not recorded". The review names the payment the same way (B-09).
const PAYMENT_MODES = paymentModes.map(([value, label]): [string, string] => [value, value === "credit" ? `${label} (udhaar)` : label]);

/** The bill's device copy, as the form writes it: one written before a field was added lacks it. */
type DeviceCopy = {
  form?: { businessId?: string; customerId?: string; invoiceNumber?: string; date?: string; type?: string; placeOfSupply?: string;
    paymentMode?: string; isIGST?: boolean };
  items?: { qty?: string | number; rate?: string | number; gstRate?: number }[];
  numberTyped?: unknown; intentKey?: unknown; sentAt?: unknown; total?: unknown; savedAt?: unknown;
  // Whose it is, and the party's name as typed (CHECK-2's fixes, DESIGN.md §3.3, §9b DR2-13 g).
  owner?: unknown; partyName?: unknown;
  // When its send ended with no answer (DR2-8); the bill met under its key that isn't it (§1); the bill it was made a new
  // bill beside (DR2-13 h); and, without Web Locks, when another tab restored it and into which slot (DR2-1).
  unheardAt?: unknown; onFile?: BillOnFile; newBeside?: BillOnFile; restoredAt?: unknown; restoredBy?: unknown;
  // The key this form sent a Save draft create under that got no answer, or none yet (CHECK-2's fixes, 10.3; CHECK-3's
  // C3-5): `draftSentUnder`.
  draftSent?: unknown;
  // A Save draft from this form on its way, or its answer lost (CHECK-3's C3-6, A sdb; the scoped review's FD-5): another
  // tab says which. And what the create marked as its own sent (`draftSent`) held (FD-1).
  draftSendingAt?: unknown; draftUnheardAt?: unknown; draftSentHolds?: unknown;
  // When its send, after one that got no answer, was refused (CHECK-3's C3-6): not "being saved" any more.
  refusedAt?: unknown;
  // What its first send under its key held (`holdsKey`), kept until another key, a refusal that booked nothing, or a send
  // of anything else (CHECK-4's C4-1): a copy still holding just that has nothing typed after it was sent.
  sentHolds?: unknown;
  // A send of it went unanswered here, or it was restored as sent: bill N under its key may be its own first send (DR2-3),
  // not "saved elsewhere" (the scoped review's C4R-1: a resend clears unheardAt).
  mayBeOwn?: unknown;
};

// The bill's device copy as it stands, with its key and when its Save was sent (W-1), its total, to set against the bill
// on file (review R1-1), and the marks above. The challan it bills and the saved draft it was opened from go with the
// marks (`copySource`), for applySaved.
const deviceCopy = (form: object, items: DraftLine[], numberTyped: boolean, intentKey: string, sentAt: string | null, total: number,
  marks: Record<string, unknown> = {}) =>
  JSON.stringify({ ...marks, form, items, numberTyped, savedAt: new Date().toISOString(), intentKey, sentAt, total });

// The bill as Save sends it, from a form's fields and lines: Save sends this, and the form and its copies are set
// against the bill on file by it, so the two can't drift apart (CHECK-3's C3-1: a product, HSN or unit changed alone
// was taken as held). The place of supply none for a purchase. A copy written before a field was kept lacks it.
// `beside`: what the create is given beside the form's fields (the component's besideFields), so it is sent and set
// against the bill on file alike (the scoped review's C3R-2).
type Beside = Pick<InvoiceToSend, "intentKey" | "overrideWarnings" | "draftId" | "draftVersion" | "draftOwn" | "challanLines">;
const billToSend = (form: DeviceCopy["form"] = {}, items: DeviceCopy["items"] = [], total: number | undefined, beside: Beside = {}) => ({
  invoiceNumber: String(form.invoiceNumber ?? "").trim(), invoice_date: form.date, customerId: form.customerId,
  businessId: form.businessId, type: form.type as "OUTWARD" | "INWARD" | undefined, paymentMode: form.paymentMode,
  placeOfSupply: (form.type || "OUTWARD") !== "INWARD" ? form.placeOfSupply : "", isIGST: !!form.isIGST,
  items: items.map((it) => lineToSave(it as DraftLine, !!form.isIGST)), total, ...beside,
});

// A copy's typing, its fields and lines, to tell new typing from a copy written again as it was (C3S-1).
const typingOf = (copy: string) => {
  try { const c = JSON.parse(copy); return JSON.stringify([c.form, c.items]); } catch { return copy; }
};

// What a form or its copy holds of its bill, worked out alike for both (DESIGN.md §9b DR2-2): what its create sends
// (heldFromBody), and the tax heads.
const heldOf = (form: DeviceCopy["form"] = {}, items: DeviceCopy["items"] = [], total: number | undefined, beside: Beside = {}): BillHeld =>
  heldFromBody(invoiceCreateBody(billToSend(form, items, total, beside)), { igst: typeof form.isIGST === "boolean" ? form.isIGST : undefined });
const heldIn = (copy: DeviceCopy, firm?: string): BillHeld => ({
  ...heldOf(copy.form, copy.items, typeof copy.total === "number" ? copy.total : undefined),
  party: typeof copy.partyName === "string" ? copy.partyName : undefined, firm,
});
// A copy's number is set against its bill's when it was sent with it, or typed (RV-1): a suggested one isn't a change.
const byNumberOf = (copy: DeviceCopy) => !!copy.sentAt || copy.numberTyped === true;
// What a form or copy holds of its bill, as one string to tell two apart (CHECK-4's C4-1).
const holdsKey = (form: DeviceCopy["form"], items: DeviceCopy["items"], total: unknown) =>
  JSON.stringify(heldOf(form, items, typeof total === "number" ? total : undefined));
// A sent copy holding only what its first send held (CHECK-4's C4-1, A ed1, na2): nothing was typed after it was sent,
// so a bill under its key that doesn't hold it was changed since (an edit on its page), or was booked elsewhere from
// this same typing changed there. Not new typing to restore by default; maybe another sale all the same, so said, not
// decided. By the copy's own mark, not by time: a device's clock and the server's needn't agree.
const asFirstSent = (copy: DeviceCopy) =>
  !!copy.sentAt && typeof copy.sentHolds === "string" && copy.sentHolds === holdsKey(copy.form, copy.items, copy.total);
// A copy's bill is a sale or, typed on this form, a purchase: named so, as the form's notice names it.
const whatOf = (copy: DeviceCopy) => (copy.form?.type === "INWARD" ? "purchase" : "sale");
// The copy's party and date are its bill's: likely this sale (DR2-4), so its bill is the way.
const sameSaleAs = (copy: DeviceCopy, bill: BillOnFile) =>
  bill.customer === String(copy.form?.customerId ?? "") && bill.date === copy.form?.date;
// Its own send was answered with a bill under its key that didn't hold it, and no send of it went unheard nor was it
// restored as sent (`mayBeOwn`, which every unheard send sets with its unheardAt): bill N was saved elsewhere, from another
// form under the key (DR2-13 c).
const toldElsewhere = (copy: DeviceCopy) => !!copy.onFile && !copy.mayBeOwn;
// A first-sent copy's bill is its way (C4-1): for its party and date (DR2-4); or whatever they are, when its own send may
// be that bill, corrected on its page since (the scoped review's C4R-2: a date or buyer corrected there).
const billFirst = (copy: DeviceCopy, bill: BillOnFile) => asFirstSent(copy) && (sameSaleAs(copy, bill) || !toldElsewhere(copy));

/**
 * What the review says of a save that didn't end in a bill: a purchase the server calls a duplicate (W-2); no answer or
 * a lost one, while the bill is looked up by its key or couldn't be, and then not on file (W-7, W-8); a sale's number
 * another bill has, in the server's words, with that bill once found (W-8); a bill under this form's key that doesn't
 * hold what it holds (CHECK-2's fixes, DESIGN.md §1), with whether a send of this form under the key went unanswered.
 */
type SaveTrouble =
  | { kind: "duplicate"; words: string; existing?: { id: string; number: string } }
  | { kind: "numberTaken"; words: string; existing?: BillOnFile }
  | { kind: "noAnswer"; words: string; checking: boolean }
  | { kind: "notOnFile" }
  // `unread`: the bill's own page couldn't be read to compare (the code review's CF-3). `draft`: the form is a saved
  // draft's, whose key every form opened from it holds (the root fix's D1): the notice is D4's (the features' 10.1), and
  // Create is off with Save draft.
  | { kind: "underKey"; bill: BillOnFile; own: boolean; unread?: boolean; draft?: boolean };

// When, as the shop reads it: "3:05 pm, 22 Nov", in India's time.
const whenWords = (iso: unknown) => {
  const at = new Date(String(iso ?? ""));
  if (Number.isNaN(at.getTime())) return "";
  const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" }).format(at);
  const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" }).format(at);
  return `${time.toLowerCase()}, ${day}`;
};

type OfferKind = "unsent" | "notOnFile" | "unchecked" | "differs";
// What the banner says of a copy found on opening, naming its bill (W-1; CHECK-2's C2-10, DESIGN.md §7): a bill whose
// Save was sent isn't "an unsaved draft", and not on file yet is all the page knows (review R1-2).
// `firmOf`: a firm's name by its id, so the copy's firm is named as the bill's is (the scoped review's C3S-6).
const offerWords = (kind: OfferKind, who: string, copy: DeviceCopy, bill?: BillOnFile, firmOf?: (id: string) => string | undefined) => {
  const total = typeof copy.total === "number" ? `, ${formatMoney(copy.total)},` : "";
  if (kind === "differs" && bill) {
    const differs = whatDiffers(bill, heldIn(copy, firmOf?.(String(copy.form?.businessId ?? ""))), byNumberOf(copy));
    const differ = differs.length ? ` What differs: ${differs.join("; ")}.` : "";
    if (asFirstSent(copy)) {
      // Nothing typed after it was sent (CHECK-4's C4-1): said so, with what its send was told, if it was. One clock to a
      // sentence (C4R-7): the bill's last change is the server's, so the send's time, this device's, isn't beside it.
      const told = toldElsewhere(copy);
      const onFile = told
        ? `${who}${total} sent from here at ${whenWords(copy.sentAt)}, wasn't saved: ${billWords(bill)}, was on file under its save key already, saved elsewhere.`
        : bill.changedAt
          ? `${who}${total} sent from here, isn't what is on file under its save key now: ${billWords(bill)}, last changed at ${whenWords(bill.changedAt)}.`
          : `${who}${total} sent from here at ${whenWords(copy.sentAt)}, isn't what is on file under its save key now: ${billWords(bill)}.`;
      const what = whatOf(copy);
      // Not "discard" bare (C4R-3): what differs may be a change of this one's that bill N lacks.
      const ask = billFirst(copy, bill)
        ? ` If bill ${bill.number} is this ${what}, open it and check what differs: make there any change it lacks, then discard this.`
        : ` If it is another ${what}, restore it and save it as a new bill. If it is bill ${bill.number}'s ${what}, discard this.`;
      return `${onFile} Nothing was typed here after it was sent.${differ}${ask}`;
    }
    return `${who}${total} typed here isn't what is on file under its save key: ${billWords(bill)}.${differ} Restore it to compare, or discard it.`;
  }
  if (kind === "notOnFile") return `${who}${total} was sent to be saved at ${whenWords(copy.sentAt)} and isn't on file yet. Restore it to save it? Saving it again can't book it twice.`;
  if (kind === "unchecked") return `${who}${total} was sent to be saved at ${whenWords(copy.sentAt)}. It couldn't be checked just now. Restore it? Saving checks first, so it can't be saved twice.`;
  const when = whenWords(copy.savedAt);
  return `${who}${total}${when ? ` typed at ${when},` : ""} wasn't saved.${copy.newBeside ? ` It was to be a new bill beside bill ${copy.newBeside.number}.` : ""} Restore it?`;
};

/** A record as the drafts' answers name it (the root fix's D4 and S5, DR-4): its party, its date and its total. */
const recordWords = (party: string, date: string | null | undefined, total: string | number | undefined) =>
  [party || "no party yet", date ? dayWords(date) : "", total === undefined ? "" : formatMoney(Number(total))].filter(Boolean).join(", ");

/**
 * Whether a device copy is a saved draft's form's (the root fix's D1): its draft on it, or its key the draft's. A bill
 * under such a key is met in D4's words (the features' 10.1, 10.2), as every form opened from the draft holds the key.
 */
const isDraftCopy = (copy: DeviceCopy) =>
  !!(copy as { serverDraft?: unknown }).serverDraft || (isIntentKey(copy.intentKey)
    // A Save draft's mark counts only on a copy with no bill's send of its own: a bill under the key is then §1's own
    // send, not a draft made into it (the scoped review's FD-6).
    && ((copy as { draftKey?: unknown }).draftKey === copy.intentKey || (copy.draftSent === copy.intentKey && !copy.sentAt)));

/** What a Save draft's create sent of the draft (the scoped review's FD-1): its party, date, total and typed number. */
type DraftHolds = { customer: string; date: string; total: string; number: string };
const draftHoldsOf = (v: unknown): DraftHolds | null => {
  const h = v as Partial<DraftHolds> | null;
  return h && typeof h === "object" && [h.customer, h.date, h.total, h.number].every((x) => typeof x === "string") ? (h as DraftHolds) : null;
};
/**
 * Whether a draft on file holds what this form's own create sent (FD-1): on a key two places share (K-d, K-n), the
 * create may meet the other place's draft, and a page gone before the answer can't tell. Its own only when it holds
 * it; anything not shown to hold it isn't taken.
 */
const holdsSent = (d: { customer?: unknown; invoice_date?: unknown; total?: unknown; invoice_number?: unknown } | null | undefined, h: DraftHolds | null) =>
  !!d && !!h && String(d.customer ?? "") === h.customer && String(d.invoice_date ?? "") === h.date
  && Math.round(Number(d.total) * 100) === Math.round(Number(h.total) * 100) && String(d.invoice_number ?? "").trim() === h.number;
/**
 * A draft's form's copy offered with the bill under its key that doesn't hold it (D4 on opening; CHECK-2's C2-7, 10.2):
 * "Typing kept on this device isn't saved: a bill for PARTY', ₹B. This draft was already made into bill N: PARTY, DATE, ₹A."
 */
// What differs is named with both sides, as §1's own offer names it (the code review's CF-4).
const draftDiffersWords = (who: string, copy: DeviceCopy, bill: BillOnFile, firm?: string) => {
  const differs = whatDiffers(bill, heldIn(copy, firm), byNumberOf(copy));
  return `Typing kept on this device isn't saved: ${who.replace(/^A /, "a ")}${typeof copy.total === "number" ? `, ${formatMoney(copy.total)}` : ""}. `
    + `This draft was already made into bill ${bill.number}: ${recordWords(bill.party, bill.date, bill.total)}.${differs.length ? ` What differs: ${differs.join("; ")}.` : ""}`;
};

/**
 * The draft saved since this form opened it, or since its own Save draft (the root fix's S5): both records side by side,
 * and what each way out replaces. `at` is the press that was answered so.
 */
// `how`: this form was opened from the draft ("opened"); its own Save draft made it and someone saved over it ("own",
// DR-5); or it sent none under the key, and the draft is another place's on one derived key ("key", CHECK-2's fixes 10.3).
type DraftSavedSince = { theirs: DraftChanged["draft"]; version: number; at: "create" | "draft"; holds: string; partyOrDate: boolean; how: "opened" | "own" | "key" };
const draftSavedSinceWords = (c: DraftSavedSince) => {
  const by = c.theirs.updated_by_name || "Someone";
  const when = savedAtText(c.theirs.updated_at);
  const saved = c.how === "key" ? `${by} saved a draft under this bill's save key at ${when}`
    : `${by} saved this draft at ${when}, ${c.how === "opened" ? "after it was opened here" : "after this bill's own Save draft"}`;
  return `${saved}: ${recordWords(c.theirs.label, c.theirs.invoice_date, c.theirs.total)}. This form holds ${c.holds}.`;
};
/** What each way out of S5 replaces, said beside its button. */
const draftSavedSinceWays = (c: DraftSavedSince) => {
  const by = c.theirs.updated_by_name || "Someone";
  return `Reload it puts ${by}'s save on the form, and the typing here goes. ${c.at === "create" ? "Create mine books this form's bill" : "Save mine over it keeps this form's"}, and ${by}'s save goes.`;
};

/** The challan on file under a challan's key that isn't what was sent (10.4): its id, number, date, party and customer. */
type ChallanNamed = { id: number; number: string; date: string; party: string; customer: string };
const challanNamed = (ch: DjangoChallan): ChallanNamed =>
  ({ id: ch.id, number: ch.challan_number, date: ch.challan_date, party: ch.party_name ?? "", customer: String(ch.customer) });
// "challan C of DATE for PARTY", the party when it is known.
const challanCWords = (c: ChallanNamed) => `challan ${c.number} of ${asOnFile(c.date)}${c.party ? ` for ${c.party}` : ""}`;
const isChallanNamed = (mark: unknown): mark is ChallanNamed =>
  !!mark && typeof mark === "object" && typeof (mark as ChallanNamed).id === "number" && typeof (mark as ChallanNamed).number === "string";

/**
 * A new challan as sent, kept from its Create challan's send to its answer (the re-walk's RW-2), in a slot of its form's
 * own, `gst_challan_sent:<copyId>` (CHECK-2's fixes, DR2-6): one slot for the device was overwritten by another
 * challan's send, and a challan whose answer was lost was never named. Tagged with whose it is (`owner`), so sign-out
 * keeps it for them only, and with its party's name. `onFile`: the challan under its key that isn't it (10.4).
 */
// `unheardAt`: its send ended with no answer (CHECK-2's review, FC-13). `refused`: the server's words when its send was
// refused after its form had gone, so it is the only copy of the typing (FC-4). Without Web Locks, `restoredAt` and
// `restoredBy`: another tab restored it into a slot of its own (DR2-1, FC-1).
type ChallanCopy = {
  form?: Partial<BillHeader>; items?: SavedForm["items"]; note?: unknown; intentKey?: unknown; sentAt?: unknown; owner?: unknown; party?: unknown;
  // Whether its number was typed, not only suggested (CHECK-3's fixes): only a typed one is set against the challan on file.
  numberTyped?: unknown;
  onFile?: unknown; unheardAt?: unknown; refused?: unknown; restoredAt?: unknown; restoredBy?: unknown;
};
const CHALLAN_SLOT = `${USER_KEYS.challanSent}:`;
/** Every challan's sent copy on this device, by its form's copyId; unreadable ones are left out. */
function challanSlots(): { slot: string; copy: ChallanCopy }[] {
  const found: { slot: string; copy: ChallanCopy }[] = [];
  try {
    const names: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i);
      if (name?.startsWith(CHALLAN_SLOT)) names.push(name);
    }
    for (const name of names) {
      try {
        const copy = JSON.parse(localStorage.getItem(name) ?? "null");
        if (copy && typeof copy === "object") found.push({ slot: name.slice(CHALLAN_SLOT.length), copy });
      } catch { /* unreadable: left out */ }
    }
  } catch { /* storage blocked: none */ }
  return found;
}
function readChallanSlot(slot: string): ChallanCopy | null {
  try {
    const copy = JSON.parse(localStorage.getItem(CHALLAN_SLOT + slot) ?? "null");
    return copy && typeof copy === "object" ? copy : null;
  } catch {
    return null;
  }
}
/** A challan's slot goes only while it is still the copy of the challan with `key`. */
function dropChallanSlot(slot: string, key: string) {
  if (readChallanSlot(slot)?.intentKey !== key) return;
  try { localStorage.removeItem(CHALLAN_SLOT + slot); } catch { /* blocked: nothing kept */ }
}

// A date as the server words it: 14-09-2026.
const asOnFile = (date: string) => date.split("-").reverse().join("-");

/** A challan's sent copy found on file, in the server's already_booked words (RW-2). */
const challanOnFileWords = (ch: DjangoChallan) => `Already saved: challan ${ch.challan_number} of ${asOnFile(ch.challan_date)} for ${ch.party_name}.`;

/** "A challan for PARTY, DATE, sent from here at TIME" (C2-10's twin, F1-14): the offer names what Discard throws away. */
const challanSentWords = (c: { party: string; date: string; sentAt: string }) =>
  `A challan${c.party ? ` for ${c.party}` : ""}${c.date ? `, ${asOnFile(c.date)}` : ""}, sent from here${savedAtText(c.sentAt) ? ` at ${savedAtText(c.sentAt)}` : ""}`;
// What the offer of a challan's sent copy found on opening says: not on file, not checked, or another under its key (RW-2,
// 10.4); or refused after its form had gone (FC-4), in the server's words.
const challanOfferWords = (o: { kind: "notOnFile" | "unchecked" | "differs" | "refused"; onFile?: ChallanNamed; party: string; date: string; sentAt: string;
  refused?: string; differs?: string[] }) => {
  if (o.kind === "refused") {
    const why = (o.refused || "it was refused").trim();
    return `A challan${o.party ? ` for ${o.party}` : ""}${o.date ? `, ${asOnFile(o.date)}` : ""}, wasn't saved: ${/[.!?]$/.test(why) ? why : `${why}.`} Restore it?`;
  }
  const sent = challanSentWords(o);
  // Not on file yet: the first send may still be at the server (the scoped review's FV-6, as R1-2 for bills).
  if (o.kind === "notOnFile") return `${sent}, got no answer, and it isn't on file yet. Restore puts it back to send again: it won't be saved twice.`;
  if (o.kind === "unchecked") return `${sent}, got no answer. It couldn't be checked just now. Create challan checks first, so it can't be saved twice.`;
  const c = o.onFile!;
  return `${sent}, isn't saved: ${challanCWords(c)} is on file under its save key, and doesn't hold it.${differsWords(o.differs)}`;
};
/**
 * A challan form stopped by a challan on file under its key that isn't what it holds (10.4): both named, and the two
 * ways, "another challan" first when the party or the date isn't challan C's (as DR-4 orders a bill's).
 */
const challanStopWords = (c: ChallanNamed, holds: { party: string; date: string; lines: number }, partyOrDate: boolean, differs?: string[]) => {
  const same = `If it is the same challan, open challan ${c.number} and make the change there.`;
  const another = "If it is another challan, save it as a new challan.";
  return `Not saved: ${challanCWords(c)} is on file under this challan's save key. This form holds ${
    [holds.party || "no party yet", holds.date ? asOnFile(holds.date) : "", `${holds.lines} line${holds.lines === 1 ? "" : "s"}`].filter(Boolean).join(", ")}.${differsWords(differs)} ${
    partyOrDate ? `${another} ${same}` : `${same} ${another}`}`;
};
// What differs, named with both sides (CHECK-3's C3-1, as the bill form's notice names it): only when the challan on
// file was read.
const differsWords = (differs?: string[]) => (differs?.length ? ` What differs: ${differs.join("; ")}.` : "");

/** A saved draft whose key a bill is on file under, opened (the re-walk's RW-4; the root fix's P2), and whether the page removed it from Drafts. */
const draftBilledWords = (bill: BillOnFile, removed: boolean) =>
  `This draft was already made into bill ${bill.number}: ${recordWords(bill.party, bill.date, bill.total)}.${removed ? " It's gone from Drafts." : " Delete it from Drafts."}`;


// Each line is two rows, as Inward Bill's lines on a tablet (B-06 + D-01, NEW 4; board 1 (a), approved 21 Nov): #, the
// whole product, GST% and the bin on top; Qty, Unit, Rate, Amount and Tax under them, with their heads. The board kept
// one row from 1280 px, but one row cut the product at every width from 1280 to 1920 px (the card stops at 911 px) and
// the unit at 1280, and the user answered "Yes, two rows" (21 Nov): so every width that shows the table has two rows.
// One grid: # 20 px, Qty, Unit 76 px, Rate, Amount, then GST% 56 px and the bin 28 px, which Tax spans; the product
// takes Qty to Amount. At 1024 px Qty gets about 100 px, Rate 120, Amount 140 (Rs 18,51,85,050.00) and Tax 92. The
// grid spaces the cells, so they lose their padding, and the heads sit at their boxes' left.
// An edit's save with no answer in its time limit, or the server's own failure (review R1-4, W-7): the change may
// have gone in. Said in W-5's note, with its Reload, until the next save's answer.
const EDIT_UNHEARD = { words: "No answer from the server yet. The change may already be saved.", label: "No answer from the server" };

const LINE_GRID = "grid grid-cols-[20px_minmax(0,1fr)_76px_minmax(0,1.2fr)_minmax(0,1.4fr)_56px_28px] gap-x-2 items-center px-5";
const LINE_PLACE: Record<string, string> = {
  "#": "col-start-1 row-start-1",
  Product: "col-start-2 col-span-4 row-start-1",
  "GST%": "col-start-6 row-start-1 text-center",
  Qty: "col-start-2 row-start-2",
  Unit: "col-start-3 row-start-2",
  "Rate (₹/unit)": "col-start-4 row-start-2",
  Amount: "col-start-5 row-start-2",
  Tax: "col-start-6 col-span-2 row-start-2",
  "": "col-start-7 row-start-1",
};
/** A line cell's or its head's classes: its place in the grid, and no padding of its own. */
const lineCell = (head: string) => cn(LINE_PLACE[head], "!p-0");

export default function InvoiceForm({ mode, kind = "bill" }: InvoiceFormProps) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const isMobile = useIsMobile();
  // Easy mode is the phone's simple shell, as the dashboard decides it.
  const { mobileMode } = useMobileMode();
  const isEasy = isMobile && mobileMode === "easy";
  const isBill = kind === "bill";
  const isChallan = kind === "challan";
  const isPractice = kind === "practice";
  const newBill = isBill && mode === "create";
  const duplicateFrom = (location.state as any)?.duplicateFrom;
  // A bill for a challan's kept pieces (the challan's page, "Make bill for kept pieces"), or a saved draft opened
  // from the Drafts tab.
  const fromChallan = newBill ? (location.state as { fromChallan?: FromChallan } | null)?.fromChallan : undefined;
  const draftParam = newBill ? new URLSearchParams(location.search).get("draft") : null;
  const mayDraft = useMayDraft();
  // Only to save: the form shows no list of bills, and loaded 50 for nothing (B-24).
  const { create: createInvoice, update: updateInvoice } = useInvoices(undefined, false);
  const { items: businesses, isLoading: firmsLoading } = useBusinesses();
  const { items: allCustomers, hasMore: moreCustomers } = useCustomers();
  const { items: allProducts } = useProducts();

  // A practice bill's number is fixed, the next on this device: PRACTICE-<n>.
  const [practiceNo, setPracticeNo] = useState(() => (isPractice ? nextPracticeNumber() : 0));
  const [practiceBills, setPracticeBills] = useState(() => (isPractice ? listPracticeBills() : []));
  // The challan a bill is made from, and the saved draft a bill was opened from (with the version opened).
  const [challanSource, setChallanSource] = useState<ChallanSource | null>(null);
  const [serverDraft, setServerDraft] = useState<SavedForm["serverDraft"] | null>(null);
  // Where a new bill comes from, kept with its device copy for applySaved: the challan it bills, the saved draft it was
  // opened from.
  // A form D4 stopped is named by its copy's `onFile` mark and `draftKey` (CHECK-2's fixes, 10.2). One whose draft was
  // deleted says that (`draftDeleted`, RF-4), so a restored form keeps P1's new key for its Save draft.
  // From the latest render, as copyNow reads the form (the code review's CF-2, CF-6).
  const copySource = () => ({ ...(live.current.challanSource ? { fromChallan: live.current.challanSource } : {}),
    ...(live.current.serverDraft ? { serverDraft: live.current.serverDraft } : {}),
    ...(draftKeyOf.current && draftKeyOf.current === intentKey.current ? { draftKey: draftKeyOf.current } : {}),
    ...(deletedKey.current && deletedKey.current.to === intentKey.current ? { draftDeleted: deletedKey.current.from } : {}),
    ...draftMarks() });
  // The draft saved since this form opened it (the root fix's S5): theirs beside this form's, Reload it, or Create mine
  // or Save mine over it.
  const [draftConflict, setDraftConflict] = useState<DraftSavedSince | null>(null);
  // The notice to bring into view once the review has closed, after an answer (CHECK-4's C4-2; FE-2, FE-3).
  const [bringIntoView, setBringIntoView] = useState<"conflict" | "gone" | null>(null);
  // The toast that says a save met one of those notices: one at a time, and gone with its notice and with the form
  // (the scoped review's FE-1: a second stood over the notice on a phone, and one outlived the bill Create mine made).
  const noticeToast = useRef<{ for: "conflict" | "gone"; dismiss: () => void } | null>(null);
  const clearNoticeToast = () => { noticeToast.current?.dismiss(); noticeToast.current = null; };
  const sayNotice = (which: "conflict" | "gone", said: Parameters<typeof toast>[0]) => {
    clearNoticeToast();
    const said_ = toast(said);
    noticeToast.current = { for: which, dismiss: () => said_?.dismiss?.() };
  };
  useEffect(() => () => clearNoticeToast(), []);
  // A challan with a piece billed or back can't be changed.
  const [challanSettled, setChallanSettled] = useState(false);
  // Nor a bill something is filed against: its credit notes, or the challan pieces it billed (C1, I1).
  const [billLock, setBillLock] = useState<BillDocuments | null>(null);
  // The opened draft is gone (I3), its key looked up (the root fix's P1): deleted, with no bill under its key, or not
  // checked. A bill under it is met by the one rule, in D4's words (`saveTrouble`'s `underKey` with `draft`).
  const [draftGone, setDraftGone] = useState<null | "deleted" | "unchecked">(null);
  // The opened draft is a bill already, by its key (the re-walk's RW-4): that bill, and whether the page removed it.
  const [draftBilled, setDraftBilled] = useState<{ bill: BillOnFile; removed: boolean } | null>(null);
  // An opened draft's party or firm no longer on file, merged away or deleted: it is asked for again (R2-F8).
  const [draftLost, setDraftLost] = useState<{ party: boolean; firm: boolean } | null>(null);
  // A draft not opened over this form's typing, as the device refused to keep that typing (F1-5): its id, for a new tab.
  const [draftNotOpened, setDraftNotOpened] = useState<number | null>(null);
  // A practice bill opened with Open keeps its number; a new one takes the device's next at save (R2-F13).
  const practiceOpened = useRef(false);

  const [form, setForm] = useState<BillHeader>({
    businessId: "",
    customerId: "",
    invoiceNumber: isPractice ? practiceNumber(practiceNo) : "",
    date: todayLocal(),
    type: "OUTWARD",
    paymentMode: "",
    isIGST: false,
    // A sale's place of supply, a State's 2-digit code (B-05): the shop's for goods handed over at the counter, the
    // buyer's for goods sent to them. "" until the firm and buyer are known.
    placeOfSupply: "",
  });
  // The firm and buyer the place of supply was set for: another firm or buyer starts again on its default.
  const placeFor = useRef("");
  // The firm, buyer and place a bill, duplicate or draft came with, and the heads a saved bill's lines were stored
  // with: picking that firm and buyer again brings the place back (review of B-05).
  const loaded = useRef<{ parties: string; place: string; heads: { cgst?: number | string; sgst?: number | string; igst?: number | string }[] }>(
    { parties: "", place: "", heads: [] });
  // A saved bill's lines' money and round-off as stored (B-42): an edit that leaves the money keeps its total.
  const storedBill = useRef<{ lines: number; roundOff: number } | null>(null);
  // The kind of bill as opened, new, stored, copied or from a draft: an Easy sale has no Type box (B-33), and a purchase
  // keeps its box whatever Type is picked, so a slip to Outward can be put back (review of B-33, M2).
  const openedType = useRef("OUTWARD");
  // One intent, one bill (walkthrough W-1; notes/pr2/walk-fixes/CONTRACT.md §1.1): the key every create of this bill
  // sends, kept with its device copy. A new form, Save & next bill and a duplicate each start a new one, a restored
  // copy brings its own back, and a saved draft may hand its own in the history entry's state. It changes only once the
  // bill is seen on file or another bill is started, never on an error. One form at a time holds it (the save key's root
  // fix, DESIGN.md §2). An edit sends none.
  const intentKey = useRef("");
  if (!intentKey.current) {
    const handed = (location.state as { intentKey?: unknown } | null)?.intentKey;
    intentKey.current = isIntentKey(handed) ? handed : newIntentKey();
  }
  // When this bill's Save was sent, kept with its device copy: such a copy is looked up before it is offered back, and
  // keeps its number (W-1). A refusal, which booked nothing, clears it.
  const sentAt = useRef<string | null>(null);
  // Whether a save of this bill went unanswered here, or a sent bill was restored: a refusal after it keeps the sent mark
  // (RF-2), as the bill may be on file. A refusal doesn't clear it: a throttle's 429 never reached the create (RV-4).
  // A new challan's too: its sent copy then outlives a refusal (the scoped review's FV-4).
  const unheardHere = useRef(false);
  // When this form's send last ended with no answer, kept with its copy (CHECK-2's fixes, DESIGN.md §9b DR2-8).
  const unheardAt = useRef<string | null>(null);
  const refusedAt = useRef<string | null>(null);
  // What this bill's first send under its key held, kept with its copy (CHECK-4's C4-1).
  const sentHolds = useRef<string | null>(null);
  // The bill met under this form's key that doesn't hold what it holds (§1), and the bill this one was made a new bill
  // beside (DR2-13 h): kept with the copy.
  const onFileMark = useRef<BillOnFile | null>(null);
  const newBeside = useRef<BillOnFile | null>(null);
  // The lock this form holds on its copy (DESIGN.md §2.2, §6), and its requests on their way (§3.1, DR2-11): the hold is
  // let go once the form has gone and every one of them has ended and been handled.
  const hold = useRef<{ copyId: string; release: () => void } | null>(null);
  const inFlight = useRef(0);
  // This form's copy went with its bill: nothing writes it back (DR2-13 a).
  const copyEnded = useRef(false);
  // This form's own device copy, held by a Web Lock for as long as the form lives (the save key's root fix, DESIGN.md
  // §2): no other Add bill is offered it meanwhile, in this tab or another, open, hidden or asleep. A restored copy is
  // moved into it.
  const copyId = useRef("");
  if (!copyId.current) copyId.current = newCopyId();
  // The key under which this form, or the copy it restored, sent a Save draft create that got no answer (CHECK-2's fixes,
  // 10.3): only a draft under that key may be this form's own lost one. Two places on one derived key (Save as a new
  // draft of one deleted draft, in two tabs) met on it, and the second took the first's draft for its own and saved over
  // it. Set as the create is sent and kept in the copy (`draftSent`), so it outlives a refresh before the answer (C3-5);
  // cleared once a create under that key is answered, and put back as it was when one is refused.
  const draftSentUnder = useRef<string | null>(null);
  // A Save draft on its way from this form, any (a create, or a save over an opened draft), and one whose answer was
  // lost, by key, so another tab names it truly (CHECK-3's C3-6, A sdb; the scoped review's FD-5).
  const draftSending = useRef<{ key: string; at: string } | null>(null);
  const draftUnheard = useRef<{ key: string; at: string } | null>(null);
  // What the create marked as its own sent, so a draft under the key is its own only when it holds that (FD-1).
  const draftSentHolds = useRef<DraftHolds | null>(null);
  // The draft marks as the copy keeps them, for this form's key (`undefined`: none, and none kept from an older copy).
  const draftMarks = () => {
    const k = intentKey.current;
    const sent = draftSentUnder.current && draftSentUnder.current === k;
    return { draftSent: sent ? draftSentUnder.current! : undefined, draftSentHolds: sent ? draftSentHolds.current ?? undefined : undefined,
      draftSendingAt: draftSending.current?.key === k ? draftSending.current.at : undefined,
      draftUnheardAt: draftUnheard.current?.key === k ? draftUnheard.current.at : undefined };
  };
  const startBill = () => {
    intentKey.current = newIntentKey(); sentAt.current = null; sentHolds.current = null; unheardHere.current = false; unheardAt.current = null;
    refusedAt.current = null; onFileMark.current = null; newBeside.current = null; copyEnded.current = false; draftSentUnder.current = null;
    draftSending.current = null; draftUnheard.current = null; draftSentHolds.current = null;
  };
  // The saved draft's key this form holds, when it was opened from one (the root fix's D1): handed by Drafts with
  // ?draft=, the draft's own once it opens, or a restored copy's. Kept with the device copy (`draftKey`), so a form
  // whose draft was forgotten (P1) or restored still answers as that draft's form (D4).
  const draftKeyOf = useRef<string | null>(null);
  if (draftKeyOf.current === null && draftParam && isIntentKey((location.state as { intentKey?: unknown } | null)?.intentKey)) draftKeyOf.current = intentKey.current;
  // The draft Create mine names, at the version the answer gave (S5), for that one send.
  const namedDraft = useRef<{ id: number; version: number } | null>(null);
  // The key whose opened draft was deleted (P1), kept with the copy (RF-4): `from` the draft's key, `to` the key the form
  // is on since, its -d once nothing sent under `from` is unanswered (CHECK-2's review, FC-10), else `from` still.
  const deletedKey = useRef<{ from: string; to: string } | null>(null);
  // Whether this form is still on the page: a save answered after the person moved on touches only its own form (W-11).
  const onPage = useRef(true);
  useEffect(() => {
    onPage.current = true;
    return () => { onPage.current = false; };
  }, []);

  // Line items carry a `_key` for React's reconciler so removing /
  // reordering rows doesn't shuffle DOM nodes (which previously caused
  // input values to ghost into the wrong row after a delete). The _key
  // is client-only — stripped before send-to-server.
  // Each line carries its own name, HSN and rate (H17): looking them up by
  // productId rewrote stored lines from whichever catalog product shared the
  // line's id. See utils/invoiceDraft.
  type LineItemDraft = DraftLine;
  const newItemKey = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`);
  // Quantity and rate start empty (placeholders 1 and 0.00) and hold what is
  // typed (UX7): typing into a field that already said "1" gave "10.51".
  const blankItem = (): LineItemDraft => ({ _key: newItemKey(), productId: "", productName: "", hsn: "", gstRate: 0, qty: "", rate: "", unit: "gms" as ItemUnit });
  const [items, setItems] = useState<LineItemDraft[]>([blankItem()]);
  // A bill duplicated from the invoice list comes as its list row, with no lines, only their count (B-13): its lines are
  // fetched, as the bill page's Duplicate has them. The copy had the firm and buyer and one empty line.
  const linesToFetch = mode === "create" && !duplicateFrom?.items?.length && duplicateFrom?.lineItemCount > 0 ? String(duplicateFrom.id) : "";
  const [isLoadingInvoice, setIsLoadingInvoice] = useState(mode === "edit" || !!linesToFetch || !!fromChallan?.challanId || !!draftParam);

  // Pre-fill from duplicate source
  useEffect(() => {
    if (mode !== "create" || !duplicateFrom) return;
    startBill();
    openedType.current = duplicateFrom.type || "OUTWARD";
    setForm({
      businessId: String(duplicateFrom.businessId || ""),
      customerId: String(duplicateFrom.customerId || ""),
      invoiceNumber: "", // blank — will auto-fetch next number
      date: todayLocal(),
      type: duplicateFrom.type || "OUTWARD",
      paymentMode: duplicateFrom.paymentMode || "",
      isIGST: duplicateFrom.isIGST || false,
      placeOfSupply: duplicateFrom.placeOfSupply || "",
    });
    placeFor.current = `${duplicateFrom.businessId || ""}|${duplicateFrom.customerId || ""}`;
    // Not the copied lines' heads: a counter sale saved before B-05 holds IGST, and its copy would bill it again.
    loaded.current = { parties: placeFor.current, place: duplicateFrom.placeOfSupply || "", heads: [] };
    const copyLines = (lines: Parameters<typeof draftFromDuplicate>[0][]) => {
      const drafts: DraftLine[] = lines.map((it) => draftFromDuplicate(it, newItemKey()));
      setItems(drafts);
      // The dropdown shows each copied line under its own name.
      setFallbackEntities((prev) => ({
        ...prev,
        products: [...prev.products, ...drafts.map((d) => ({ id: d.productId, name: d.productName, hsn: d.hsn, gstRate: d.gstRate }))],
      }));
    };
    if (duplicateFrom.items?.length > 0) copyLines(duplicateFrom.items);
    if (!linesToFetch) return;
    let alive = true;
    api.get<DjangoInvoice>(`invoices/${linesToFetch}/`)
      .then((res) => { if (alive && res.data?.line_items?.length) copyLines(mapDjangoInvoice(res.data).items); })
      .catch((err) => {
        logger.error("Failed to fetch the invoice to duplicate", err);
        if (alive) toast({ title: "Items not copied", description: formatApiError(err, "Could not load the bill's items."), variant: "destructive" });
      })
      .finally(() => { if (alive) setIsLoadingInvoice(false); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, duplicateFrom]);

  // Fallback names from the invoice API for entities not in the loaded list
  const [fallbackEntities, setFallbackEntities] = useState<{
    // gst_number and state_name are carried because isIntraState reads them.
    // Without them a quick-added customer is a name with no location, and the
    // auto-IGST switch silently treats every such sale as local.
    // address and pan_number: set for a customer added with New (its real values, blanks included); left out for
    // the edit-mode stub built from the stored bill, where they're unknown.
    customer?: { id: string; name: string; gst_number?: string; state_name?: string; address?: string | null; pan_number?: string | null };
    business?: { id: string; name: string };
    products: { id: string; name: string; hsn: string; gstRate: number }[];
  }>({ products: [] });

  // The saved bill's own copy of its party (B-27), with the customer it was made out to.
  const [billParty, setBillParty] = useState<{ customerId: string; party: BilledParty } | null>(null);
  // The version of the bill this form opened, its updated_at, sent with the save (W-5): another tab's or device's save
  // since is refused, where the second save took the bill whole. The server's words then stay here until Reload, as do
  // the words for a save never answered, which may have gone in (review R1-4).
  const openedVersion = useRef("");
  const [changedSince, setChangedSince] = useState<{ words: string; label: string } | null>(null);
  const [loadTurn, setLoadTurn] = useState(0);

  // Fetch invoice by ID directly from API when editing
  useEffect(() => {
    if (mode !== "edit" || !id || !isBill) return;
    setIsLoadingInvoice(true);
    api.get<any>(`invoices/${id}/`)
      .then((res) => {
        const inv = res.data;
        openedVersion.current = inv.updated_at || "";
        // Refused here as the server would refuse its save.
        if (billLocked(inv.documents)) { setBillLock(inv.documents); return; }
        openedType.current = (inv.type_of_invoice || "OUTWARD").toUpperCase();
        setForm({
          businessId: String(inv.business || ""),
          customerId: String(inv.customer || ""),
          invoiceNumber: inv.invoice_number || "",
          date: inv.invoice_date || todayLocal(),
          type: (inv.type_of_invoice || "OUTWARD").toUpperCase(),
          paymentMode: inv.payment_mode || "",
          isIGST: inv.is_igst_applicable || false,
          placeOfSupply: inv.place_of_supply || "",
        });
        placeFor.current = `${inv.business || ""}|${inv.customer || ""}`;
        loaded.current = { parties: placeFor.current, place: inv.place_of_supply || "", heads: inv.line_items || [] };
        storedBill.current = {
          lines: (inv.line_items || []).reduce((sum: number, li: { amount?: string }) => sum + (parseFloat(li.amount ?? "0") || 0), 0),
          roundOff: parseFloat(inv.round_off ?? "0") || 0,
        };
        setBillParty(inv.party_name ? {
          customerId: String(inv.customer || ""),
          party: { name: inv.party_name, address: inv.party_address || "", gst_number: inv.party_gstin || "", state_name: inv.party_state || "" },
        } : null);

        // Store fallback names for dropdown rendering
        setFallbackEntities({
          customer: inv.customer ? { id: String(inv.customer), name: inv.customer_name || `Customer #${inv.customer}` } : undefined,
          business: inv.business ? { id: String(inv.business), name: inv.business_name || `Business #${inv.business}` } : undefined,
          products: (inv.line_items || []).map((li: any) => ({
            id: storedLineKey(li.id),
            name: li.product_name || li.item_name || `Item #${li.id}`,
            hsn: li.hsn_code || "",
            gstRate: rateToPercent(li.gst_tax_rate),
          })),
        });

        const lineItems = (inv.line_items || []).map((li: any) => draftFromStored(li, newItemKey()));
        if (lineItems.length > 0) setItems(lineItems);
      })
      .catch((err) => {
        logger.error("Failed to fetch invoice", err);
        toast({ title: "Error", description: "Could not load invoice data.", variant: "destructive" });
      })
      .finally(() => setIsLoadingInvoice(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, mode, loadTurn, isBill]);
  // Reload: the bill as it is now, in place of what was typed, with its version.
  const reloadBill = () => { setChangedSince(null); setShowReview(false); setDirty(false); setLoadTurn((n) => n + 1); };

  // A challan to edit, as a bill is: its party as on the challan, its lines with their stored money. Not one with a
  // piece billed or back: the server refuses it, so the form says so first.
  useEffect(() => {
    if (mode !== "edit" || !id || !isChallan) return;
    let alive = true;
    challansApi.get(id)
      .then((ch) => {
        if (!alive) return;
        if (ch.lines.some((li) => li.state !== "with_buyer")) { setChallanSettled(true); return; }
        setForm({
          businessId: String(ch.business), customerId: String(ch.customer), invoiceNumber: ch.challan_number,
          date: ch.challan_date, type: "OUTWARD", paymentMode: "", isIGST: ch.lines.some((li) => Number(li.igst) > 0),
          placeOfSupply: ch.place_of_supply || "",
        });
        setChallanNote(ch.note || "");
        placeFor.current = `${ch.business}|${ch.customer}`;
        loaded.current = { parties: placeFor.current, place: ch.place_of_supply || "", heads: ch.lines };
        setBillParty(ch.party_name ? {
          customerId: String(ch.customer),
          party: { name: ch.party_name, address: ch.party_address || "", gst_number: ch.party_gstin || "", state_name: ch.party_state || "" },
        } : null);
        setFallbackEntities({
          customer: { id: String(ch.customer), name: ch.party_name || `Customer #${ch.customer}` },
          business: { id: String(ch.business), name: ch.business_name || `Business #${ch.business}` },
          products: ch.lines.map((li) => ({ id: storedLineKey(li.id), name: li.product_name, hsn: li.hsn_code || "", gstRate: rateToPercent(li.gst_tax_rate) })),
        });
        if (ch.lines.length) setItems(ch.lines.map((li) => draftFromStored(li, newItemKey())));
      })
      .catch((err) => {
        logger.error("Failed to fetch the challan", err);
        if (alive) toast({ title: "Challan not loaded", description: formatApiError(err, "Could not load the challan."), variant: "destructive" });
      })
      .finally(() => { if (alive) setIsLoadingInvoice(false); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, mode, isChallan]);

  // A bill for a challan's kept pieces: the challan's firm, party and place of supply, and a line per piece at the
  // weight kept, with the piece's rate, HSN, unit and GST rate. Its money is worked out as for any typed line. The
  // date is today's and the number the paper bill's or the suggestion, as for any bill.
  useEffect(() => {
    if (!fromChallan?.challanId) return;
    let alive = true;
    challansApi.get(fromChallan.challanId)
      .then((ch) => {
        if (!alive) return;
        const kept = new Map((fromChallan.lines || []).map((l) => [String(l.id), l.quantity]));
        const pieces = ch.lines.filter((li) => kept.has(String(li.id)));
        const parties = `${ch.business}|${ch.customer}`;
        setForm((p) => ({ ...p, businessId: String(ch.business), customerId: String(ch.customer), type: "OUTWARD", placeOfSupply: ch.place_of_supply || "" }));
        placeFor.current = parties;
        loaded.current = { parties, place: ch.place_of_supply || "", heads: [] };
        const drafts = pieces.map((li) => draftFromChallanLine(li, kept.get(String(li.id)), newItemKey()));
        if (drafts.length) setItems(drafts);
        // The party as on the challan stands in until the customers load, or when they are past the first 1,000.
        setFallbackEntities((prev) => ({
          ...prev,
          customer: { id: String(ch.customer), name: ch.party_name, gst_number: ch.party_gstin, state_name: ch.party_state, address: ch.party_address },
          business: { id: String(ch.business), name: ch.business_name },
          products: [...prev.products, ...drafts.map((d) => ({ id: d.productId, name: d.productName, hsn: d.hsn, gstRate: d.gstRate }))],
        }));
        setChallanSource({ challanId: ch.id, challanNumber: ch.challan_number });
      })
      .catch((err) => {
        logger.error("Failed to fetch the challan to bill", err);
        if (alive) toast({ title: "Challan not loaded", description: formatApiError(err, "Could not load the challan's pieces."), variant: "destructive" });
      })
      .finally(() => { if (alive) setIsLoadingInvoice(false); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromChallan?.challanId]);

  // The number box holds the server's suggestion or a number typed from the
  // paper book (B-01). The suggestion follows the firm, type and date; a typed
  // number is never replaced, and a draft records which one it holds.
  const numberTyped = useRef(false);
  // Asks again with nothing else changed: a restored draft's suggestion may be taken.
  const [suggestAgain, setSuggestAgain] = useState(0);

  // Auto-fetch a sale's next invoice number when business, type, or date changes
  // (create mode only). Passing invoice_date means a back-dated entry gets
  // the correct per-FY prefix (e.g. SGJ/2024-25/108 not SGJ/2025-26/1).
  // A purchase's number is the supplier's own, typed from their bill (NEW 11 of the audit rerun): none is suggested,
  // and a sale's suggestion goes at the switch to Inward. A number counted from the firm's other purchases
  // ("SRT/2026-27/100") was saved as the supplier's unless typed over. A typed number stays. A challan's is the firm's
  // next DC/<FY>/<n> for its date; a practice bill's is fixed.
  useEffect(() => {
    if (mode !== "create" || isPractice) return;
    if (form.type === "INWARD") {
      setForm((prev) => (numberTyped.current || !prev.invoiceNumber ? prev : { ...prev, invoiceNumber: "" }));
      return;
    }
    if (!form.businessId) return;
    let current = true;
    const params = new URLSearchParams({
      business_id: form.businessId,
      type_of_invoice: "outward",
    });
    if (form.date) params.set("invoice_date", form.date);
    const asked = isChallan
      ? challansApi.nextNumber(form.businessId, form.date || todayLocal())
      : api.get<{ next_invoice_number?: string }>(`invoices/next_invoice_number/?${params.toString()}`).then((res) => res.data?.next_invoice_number);
    asked
      .then((next: string | undefined) => {
        // An answer for a firm or date picked before this one is stale.
        if (!next || !current) return;
        setForm((prev) => (numberTyped.current ? prev : { ...prev, invoiceNumber: next }));
      })
      .catch(() => {}); // silently fail
    return () => { current = false; };
  }, [form.businessId, form.type, form.date, mode, suggestAgain, isChallan, isPractice]);

  // ─── Validation state ───
  const [warnings, setWarnings] = useState<Record<string, string>>({});

  // Duplicate invoice check — now scoped to (business, number, FY of
  // invoice_date, type) instead of just (business, number, today's-FY).
  // Re-runs when type or date changes, so back-dated entries get checked
  // against the *correct* FY and outward/inward can legitimately share a
  // number. An edit is checked too, leaving out the bill itself (B-35): it
  // used to fail only at save.
  // Bills only: a challan's duplicate is the server's 409 on save, and a practice bill has none.
  useEffect(() => {
    const number = form.invoiceNumber.trim();
    if (!number || !form.businessId || !isBill) {
      setWarnings(w => { const n = { ...w }; delete n.invoiceNumber; return n; });
      return;
    }
    const t = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          invoice_number: number,
          business_id: form.businessId,
          type_of_invoice: (form.type || "OUTWARD").toLowerCase(),
        });
        if (form.date) params.set("invoice_date", form.date);
        if (mode === "edit" && id) params.set("exclude_id", id);
        // Two suppliers may both number a bill "1": a purchase repeats only from its own supplier.
        if (form.type === "INWARD" && form.customerId) params.set("customer_id", form.customerId);
        const res = await api.get<any>(`invoices/check_duplicate/?${params.toString()}`);
        if (res.data?.exists) {
          setWarnings(w => ({ ...w, invoiceNumber: res.data.message }));
        } else {
          setWarnings(w => { const n = { ...w }; delete n.invoiceNumber; return n; });
        }
      } catch {}
    }, 500);
    return () => clearTimeout(t);
  }, [form.invoiceNumber, form.businessId, form.type, form.date, form.customerId, mode, id, isBill]);

  // Date validation, on calendar dates (M20): as a Date object today before
  // 05:30 read as in the future. No FY check (B-30): the API sends no FY, so
  // every date was checked against today's, and a paper bill from last year
  // warned "outside FY".
  useEffect(() => {
    if (!form.date) return;
    const warning = invoiceDateWarning(form.date);
    setWarnings(w => { const n = { ...w }; delete n.date; return warning ? { ...n, date: warning } : n; });
  }, [form.date]);

  const [dirty, setDirty] = useState(false);
  // A challan's note: the courier and its AWB, or anything else (board 1).
  const [challanNote, setChallanNote] = useState("");
  const [showQuickCustomer, setShowQuickCustomer] = useState(false);
  // The device copy found on opening, offered back: one never sent, as before, or one whose Save was sent and that
  // isn't on file or couldn't be checked (W-1). `offered` is that copy, restored as it was offered.
  const [draftOffer, setDraftOffer] = useState<null | OfferKind>(null);
  const offered = useRef<{ slot: string; copy: DeviceCopy; bill?: BillOnFile } | null>(null);
  // Said after the offer's words: copies waiting behind it, and, without Web Locks, that its tab may still be open.
  const [offerTail, setOfferTail] = useState("");
  // A bill being typed in another tab of this browser, whose copy that tab holds: named, not offered (DESIGN.md §2.4),
  // as being saved there while its send is on its way (CHECK-2's fixes, DESIGN.md §3.1, §9b DR2-8). `stopped`: the bill
  // met under its key there (the code review's CF-5); `draft`: on a draft's form, D4, whose words name its draft made into
  // that bill (the features' C2-8); `refused`: its send after one with no answer refused there (CHECK-3's C3-6).
  // `draftSaving`, `draftUnheard`: a Save draft sent there, on its way or its answer lost (CHECK-3's C3-6, A sdb).
  const [typedElsewhere, setTypedElsewhere] = useState<{ who: string; total?: number; saving: boolean; unheard: boolean; refused?: boolean; stopped?: string; draft?: boolean;
    draftSaving?: boolean; draftUnheard?: boolean } | null>(null);
  // Where this form's copy last landed: on the device, in this tab only (storage full, C2-5), or nowhere (DESIGN.md §5).
  const [copyWhere, setCopyWhere] = useState<"device" | "tab" | null | undefined>(undefined);
  // The draft the offered copy's typing is in, found by its key (the root fix's P5, DR-13): its Save draft went
  // unanswered, and the draft is on the server. Offered as that draft, not "an unsaved draft".
  // `notOwn`: the copy marked the draft its own, but the draft doesn't hold what that create sent (FD-1).
  const [inDrafts, setInDrafts] = useState<{ id: number; label: string; total: string; at: string; holds?: BillHeld; notOwn?: boolean } | null>(null);
  // Main's copy, kept back while it is fresh: said, so its typing isn't typed again meanwhile (RF-11).
  const [oldKept, setOldKept] = useState(false);
  // A sent copy's bill, found on file on opening, holding what the copy holds: shown as saved, with a way to open it, and
  // the copy gone (W-1).
  const [seenOnFile, setSeenOnFile] = useState<{ bill: BillOnFile; words: string } | null>(null);
  // Looked at again once a copy another form held is free (DR2-8).
  const [recheck, setRecheck] = useState(0);
  const showOnFile = (bill: BillOnFile, slot: string) => {
    removeCopy(slot);
    // The first such bill stays said, when the opening check finds more than one (RF-4).
    setSeenOnFile((had) => had ?? { bill, words: onFileWords(bill) });
  };

  // Whose draft this is (review of G7), kept with each copy (DESIGN.md §3.3): offered only to them, and kept for them
  // when they are signed out, here or in another tab.
  const draftOwner = useRef(signedInHere());

  // Settings' "Default Business" finally does something: preselect it on a
  // fresh create (never over a draft, duplicate, or a choice already made). A draft opened that is a bill already leaves
  // a plain new bill, its ?draft= gone (RW-4): it gets the default too.
  useEffect(() => {
    if (mode !== "create" || duplicateFrom || fromChallan || draftParam || form.businessId) return;
    let alive = true;
    import("@/hooks/usePreferences").then(({ fetchPreferences }) =>
      fetchPreferences().then((prefs) => {
        const preferred = String(prefs?.defaultBusinessId || "");
        if (!alive || !preferred) return;
        setForm((p) => (p.businessId ? p : { ...p, businessId: preferred }));
      })
    );
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, duplicateFrom, draftParam]);

  // A party as the shop knows them, or "A bill" when they aren't loaded (DR2-13 g keeps the name in the copy).
  const whoOf = (copy: DeviceCopy) => {
    const name = localCustomers.find((c) => String(c.id) === String(copy.form?.customerId ?? ""))?.name
      || (typeof copy.partyName === "string" ? copy.partyName : "");
    return name ? `A bill for ${name}` : "A bill";
  };

  // Writes this form's own copy, and says when the device refused it (DESIGN.md §2.6, §5). The copy is this form's
  // alone, so it is written for its owner whoever is signed in now (§3.3); written while they are signed out, the sign-in
  // page says it is kept (DR2-10).
  // Set once the person is heard signed out, or someone else signed in, in another tab: those come one storage key at a
  // time, so the sign-in token's going counts before the person's mark has (DR2-10).
  const signedOut = useRef(false);
  const keepCopy = (value: string) => {
    const where = writeCopy(copyId.current, value);
    if (where) lastTyping.current = typingOf(value);
    setCopyWhere(where);
    if (where && (signedOut.current || signedInHere() !== draftOwner.current)) {
      // Kept only in this tab (the device full): the sign-in page says so (the code review's CF-11 a).
      try { sessionStorage.setItem(KEPT_ON_SIGNOUT, where === "tab" ? "tab" : "1"); } catch { /* blocked */ }
    }
    return where;
  };

  // Without Web Locks another tab may restore this form's copy while it sleeps (DR2-1): its slot then carries that Restore's
  // marks, or is gone once the restored bill went its way. Written back as it was, by the autosave or as the form goes,
  // it was offered again, and one sale went on two bills (the scoped review's C3S-1, CHECK-3's C3-3 asleep). So the
  // form writes over such a slot only with typing new since its last write.
  const lastTyping = useRef<string | null>(null);
  const keepOwnTyping = () => {
    const now = copyNow();
    if (!locksHere() && lastTyping.current !== null && typingOf(now) === lastTyping.current) {
      const slot = readCopy(copyId.current) as DeviceCopy | null;
      if (!slot || slot.restoredAt) return;
    }
    keepCopy(now);
  };

  // This form's own copy is held while the form lives (the save key's root fix, DESIGN.md §2.2): the browser keeps the lock
  // while the tab is hidden or asleep, and frees it when the page goes. An edit keeps no copy.
  // Let go at pagehide too: a page kept in a back-forward cache isn't a live form (the design review's DR-17; the app
  // reloads such a page, S-10). At unmount, only once every request the form sent has ended and been handled (CHECK-2's
  // fixes, §3.1): Back while a bill saved freed its copy, and another tab restored it under the same key (C2-1).
  // Without Web Locks the form renews a mark instead, for as long as it would hold the lock (§4, DR2-1).
  // A new challan holds its own too: its sent copy names it, so New delivery challan in another tab isn't offered a copy
  // whose sender is still open (the root fix's P4).
  const holdsCopy = newBill || (isChallan && mode === "create");
  const aliveTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const letGo = () => {
    const had = hold.current;
    hold.current = null;
    had?.release();
    if (aliveTimer.current) clearInterval(aliveTimer.current);
    aliveTimer.current = null;
    if (had && !locksHere()) clearAlive(had.copyId);
  };
  useEffect(() => {
    if (!holdsCopy) return;
    hold.current = { copyId: copyId.current, release: holdCopy(copyId.current) };
    if (!locksHere()) {
      markAlive(copyId.current);
      aliveTimer.current = setInterval(() => { if (hold.current) markAlive(hold.current.copyId); }, 5000);
    }
    const onShow = () => { if (document.visibilityState === "visible" && hold.current && !locksHere()) markAlive(hold.current.copyId); };
    window.addEventListener("pagehide", letGo);
    document.addEventListener("visibilitychange", onShow);
    return () => {
      window.removeEventListener("pagehide", letGo);
      document.removeEventListener("visibilitychange", onShow);
      if (inFlight.current === 0) letGo();
    };
  }, [holdsCopy]);
  // A request of this form's has ended and its answer been handled: the hold goes if the form has gone (§3.1).
  const startSend = () => {
    inFlight.current += 1;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      inFlight.current -= 1;
      if (!onPage.current && inFlight.current === 0) letGo();
    };
  };

  // The device copies found on opening (create mode only). A copy another live form holds isn't offered, only named: a
  // second tab restored the first's typing while it was open, both held one key, and the page guessed between "this
  // sale" and "another" (the final check's CK-1, CK-2). A free copy is offered, one whose Save was sent first, and is
  // asked about first (W-1, contract §6): one sent came back as "an unsaved draft", and saved again it was the same sale
  // twice. Not once this form has sent its own bill: a duplicate's history entry is replaced then, which runs this again.
  // Bills only: a challan and a practice bill never read it, nor a bill opened with what to hold (a copy, a challan's
  // pieces, a saved draft).
  // Only a copy of the person signed in here (DESIGN.md §3.3). Without Web Locks, a copy whose form renews its mark is
  // that form's, and every other is offered (§4, C2-4).
  useEffect(() => {
    if (!newBill || duplicateFrom || fromChallan || draftParam || sentAt.current) return;
    let alive = true;
    const stop = new AbortController();
    const hasData = (c: DeviceCopy) => !!(c.form?.businessId || c.form?.customerId || c.items?.some((it) => typedNumber(it.rate) > 0));
    const age = (c: DeviceCopy) => Date.now() - Date.parse(String(c.savedAt ?? ""));
    const DAY = 24 * 3600 * 1000;
    setTypedElsewhere(null);
    void (async () => {
      const locks = locksHere();
      const held = locks ? await heldCopies() : new Set<string>();
      if (!alive) return;
      const me = signedInHere();
      const busyNow = (slot: string) => held.has(slot) || (!locks && slot !== OLD_SLOT && (aliveAgo(slot) ?? Infinity) < ALIVE_FOR_MS);
      const dismissed = locks ? new Set<string>() : dismissedHere();
      const all = readCopies().filter((c) => c.copyId !== copyId.current).map((c) => ({ slot: c.copyId, copy: c.data as DeviceCopy }));
      // Another person's copy isn't offered here, nor named; one of theirs never sent goes once 90 days old (DR2-13 e).
      const mine = all.filter((c) => {
        const owner = c.copy.owner;
        if (owner === undefined || owner === null || owner === me) return hasData(c.copy);
        if (!c.copy.sentAt && !busyNow(c.slot) && age(c.copy) > 90 * DAY) removeCopy(c.slot);
        return false;
      });
      const newest = (a: { copy: DeviceCopy }, b: { copy: DeviceCopy }) => String(b.copy.savedAt ?? "").localeCompare(String(a.copy.savedAt ?? ""));
      // This tab's own send of a held copy, still on its way (Back while it saved, then New Invoice: R1-2, DR2-8): its end,
      // then its form's hold, and the copy as it was is looked at as a free one.
      const ownSends = mine.filter((c) => busyNow(c.slot) && isIntentKey(c.copy.intentKey) && isSending(c.copy.intentKey));
      if (ownSends.length) {
        await Promise.all(ownSends.map((c) => sendEnded(String(c.copy.intentKey))
          .then(() => (locks ? copyFreed(c.slot, stop.signal) : undefined)).catch(() => undefined)));
        if (!alive) return;
      }
      // A Save draft of this tab's that ended meanwhile took its copy with it, the typing in the draft: nothing to look at.
      // One whose answer was lost left the copy, written since with its draft's marks (the features' DR2-11, 10.3). A
      // bill's send is looked at as it was sent (R1-2).
      const ownLeft = ownSends.flatMap((c) => {
        if (c.copy.sentAt) return [c];
        const now = readCopy(c.slot) as DeviceCopy | null;
        return now ? [{ slot: c.slot, copy: now }] : [];
      });
      const busy = mine.filter((c) => busyNow(c.slot) && !ownSends.includes(c)).sort(newest)[0];
      if (busy) {
        // Stopped there by a bill under its key isn't "being saved" (the code review's CF-5). A draft's form D4 stopped:
        // its words name the bill its draft was made into (CHECK-2's C2-8, the features' 10.2).
        const stopped = busy.copy.onFile?.number;
        // Nor is one whose send was refused (CHECK-3's C3-6).
        const refused = !!busy.copy.sentAt && !!busy.copy.refusedAt && !stopped;
        const sending = !!busy.copy.sentAt && !busy.copy.unheardAt && !refused && !stopped;
        // A Save draft sent from there, its form gone or not (CHECK-3's C3-6, A sdb): it goes to Drafts, not back to Add
        // bill, so not "open there, offered here once closed"; once its answer was lost, it waits there.
        // Any Save draft, a create or a save over an opened draft (the scoped review's FD-5).
        const draftOut = !busy.copy.sentAt && !stopped;
        setTypedElsewhere({ who: whoOf(busy.copy), total: typeof busy.copy.total === "number" ? busy.copy.total : undefined,
          saving: sending, unheard: !!busy.copy.sentAt && !!busy.copy.unheardAt && !refused && !stopped, refused, stopped,
          draft: !!stopped && isDraftCopy(busy.copy), draftSaving: draftOut && !!busy.copy.draftSendingAt,
          draftUnheard: draftOut && !busy.copy.draftSendingAt && !!busy.copy.draftUnheardAt });
        // Looked at again once its form lets it go (DR2-8).
        if (locks) copyFreed(busy.slot, stop.signal).then(() => { if (alive) setRecheck((n) => n + 1); }, () => {});
      }
      // Main's copy: its tab may still be typing it, so not while it is fresh (DESIGN.md §2.6), and said so (RF-11).
      const mainsFresh = (c: { slot: string; copy: DeviceCopy }) => c.slot === OLD_SLOT && !isIntentKey(c.copy.intentKey) && age(c.copy) < 10 * 60 * 1000;
      if (mine.some((c) => !busyNow(c.slot) && mainsFresh(c))) setOldKept(true);
      // Without Web Locks a copy another tab restored is that tab's typing now (DR2-1): left only for its own tab, while
      // that is open, and offered nowhere again; once its tab is surely gone, it goes (CHECK-3's C3-3: offered again after
      // the restoring tab had corrected and saved the sale, Restore and "Save as a new bill" made one sale two bills).
      const restoredAway = (c: { slot: string; copy: DeviceCopy }) => !locks && !!c.copy.restoredAt;
      for (const c of mine) if (restoredAway(c) && !busyNow(c.slot)) removeCopy(c.slot);
      const free = [...ownLeft, ...mine.filter((c) => !busyNow(c.slot) && !mainsFresh(c) && !dismissed.has(c.slot) && !restoredAway(c))]
        .sort((a, b) => (a.copy.sentAt ? 0 : 1) - (b.copy.sentAt ? 0 : 1) || newest(a, b));
      // Each free copy in turn, a sent one first (RF-4): one on file holding what it holds is said so and goes, and the
      // next is looked at; the first not on file, not shown to hold it, or not checked, is offered.
      for (let n = 0; n < free.length; n++) {
        const chosen = free[n];
        const draft = chosen.copy;
        // Its Drafts copy (P5) is set after the offer, for that copy only.
        const offer = (kind: OfferKind, bill?: BillOnFile) => {
          offered.current = { ...chosen, bill };
          setInDrafts(null);
          setOfferTail([
            // Main's copy, from before the app was updated: its tab may still be open, and it has no lock (§2.6).
            chosen.slot === OLD_SLOT && !isIntentKey(draft.intentKey) ? "It is from before the app was updated: if it is still open in another tab, finish it there." : "",
            // Without Web Locks: its form's mark gone stale (DR2-1, §4).
            !locks && aliveAgo(chosen.slot) !== null ? "If the tab that typed it is still open, finish it there." : "",
            free.length - n > 1 ? `${free.length - n - 1} more to look at after this one.` : "",
          ].filter(Boolean).join(" "));
          setDraftOffer(kind);
        };
        const key = draft.intentKey;
        // A copy saved before keys (main's) can't be looked up.
        if (!isIntentKey(key)) { offer("unsent"); return; }
        // A copy never sent is looked up too (review R1-5).
        const sentOne = !!draft.sentAt;
        try {
          // This tab's own save of that bill, still on its way: its end first, then the lookup (review R1-2).
          await sendEnded(key);
          if (!alive) return;
          const found = await lookUpIntent(key);
          if (!alive) return;
          if (found) {
            let bill: BillOnFile | null = null;
            try { bill = await withLines(found); } catch { /* unread: not known either way */ }
            if (!alive) return;
            // Its bill couldn't be read to compare: neither said to hold it nor not (the code review's CF-3).
            if (!bill) { offer(sentOne ? "unchecked" : "unsent"); return; }
            // On file holding what it holds: said so, and gone; the next copy is looked at (RF-4).
            if (holdsTyping(bill, heldIn(draft), byNumberOf(draft))) { showOnFile(bill, chosen.slot); continue; }
            // Not shown to hold it: offered as "differs", both named, and kept. A draft's form's copy (D4 on opening) is
            // named in D4's words (the features' 10.2, C2-7), sent or not (the review's RF-1).
            offer("differs", bill);
            return;
          }
          if (sentOne || (draft as SavedForm).serverDraft || !mayDraft) { offer(sentOne ? "notOnFile" : "unsent"); return; }
          // A copy never sent and from no draft: its key is looked up among the drafts too (P5). Not checked, the offer is
          // as before.
          const inDraft = await draftsApi.findByKey(key).catch(() => null);
          if (!alive) return;
          // What the typing holds beside the draft, when it was changed after the lost Save draft (RF-8).
          const typed = heldIn(draft);
          const changed = String(inDraft?.customer ?? "") !== typed.customerId
            || (typed.total !== undefined && Math.round(typed.total * 100) !== Math.round(Number(inDraft?.total) * 100));
          offer("unsent");
          const notOwn = draft.draftSent === key && inDraft?.version === 1 && !holdsSent(inDraft, draftHoldsOf(draft.draftSentHolds));
          if (inDraft) setInDrafts({ id: inDraft.id, label: inDraft.label, total: inDraft.total, at: inDraft.updated_at, holds: changed ? typed : undefined, notOwn });
          return;
        } catch {
          // Offline: offered back all the same, as a save sent again with its key can't book it twice. A copy met as not
          // its bill's is said so by its mark (DR2-13 c).
          if (!alive) return;
          if (draft.onFile) offer("differs", draft.onFile);
          else offer(sentOne ? "unchecked" : "unsent");
          return;
        }
      }
    })();
    return () => { alive = false; stop.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, duplicateFrom, recheck]);

  // This form's copy as it stands, with its marks: the challan it bills and the saved draft it was opened from too
  // (`copySource`), and `extra`'s, which come last. From the latest render, whenever it is called (the code review's
  // CF-2, CF-6): Restore and a slow look-up wrote the form as it was when they began.
  const copyNow = (extra: Record<string, unknown> = {}) => {
    const l = live.current;
    return deviceCopy(l.form, l.items, numberTyped.current, intentKey.current, sentAt.current, l.total, {
      ...copySource(), owner: draftOwner.current, partyName: l.party || undefined, unheardAt: unheardAt.current || undefined,
      refusedAt: refusedAt.current || undefined, onFile: onFileMark.current || undefined, newBeside: newBeside.current || undefined,
      sentHolds: sentHolds.current || undefined, mayBeOwn: unheardHere.current || undefined, ...extra,
    });
  };

  // A new challan sent from here whose answer never came (the re-walk's RW-2): a refresh while it saved left an empty
  // form and no word, and typed again it was saved twice, one dispatch on two challans. Its copy, kept from the send to
  // the answer in a slot of this form's own (DR2-6), is looked up by its key when New delivery challan opens: on file
  // and what was sent, it is said so with a way to open it, and the copy goes; another under its key, both are named
  // (10.4); not on file, or not checked, it is offered back under its key, so a second send is answered with the challan
  // if the first got there after all. The form stays a new challan under a key of its own until Restore.
  // This form's copy goes while it is still `key`'s: at once on the page, or while the form still holds it (its create
  // ended after the person moved on, §3.1); once let go, only while no form has restored it since (as dropOwnCopy,
  // DR2-11).
  const dropChallanCopy = (key: string) => {
    const slot = copyId.current;
    if (onPage.current || hold.current?.copyId === slot) { dropChallanSlot(slot, key); return; }
    void takeCopy(slot).then((release) => { if (release) { dropChallanSlot(slot, key); release(); } });
  };
  // This form's slot, marked as it stands (`unheardAt`, `refused`): only while it is still `key`'s.
  const markChallanSlot = (key: string, marks: Record<string, unknown>) => {
    const slot = copyId.current;
    const copy = readChallanSlot(slot);
    if (copy?.intentKey === key) writeUserKey(CHALLAN_SLOT + slot, JSON.stringify({ ...copy, ...marks }), draftOwner.current);
  };
  // The copy offered, by its slot; what the offer says of it; the copies live forms hold (named, not offered), and
  // whether each one's send got no answer (FC-13).
  type ChallanOffer = { kind: "notOnFile" | "unchecked" | "differs" | "refused"; onFile?: ChallanNamed; party: string; customerId: string; date: string;
    sentAt: string; tail: string; refused?: string; differs?: string[]; challan?: DjangoChallan };
  const [challanOffer, setChallanOffer] = useState<ChallanOffer | null>(null);
  const challanOffered = useRef<{ slot: string; copy: ChallanCopy } | null>(null);
  const [challanOnFile, setChallanOnFile] = useState<{ id: number; words: string } | null>(null);
  const [challansElsewhere, setChallansElsewhere] = useState<{ party: string; customerId: string; unheard: boolean }[]>([]);
  // Looked at again once a slot another form held is free (as the bill form's DR2-8; CHECK-2's review, FC-13).
  const [challanRecheck, setChallanRecheck] = useState(0);
  // Storage full at this form's send: its sent copy isn't kept (CHECK-2's review, FC-3, C2-5's twin).
  const [challanUnkept, setChallanUnkept] = useState(false);
  // This form stopped by a challan under its key that isn't what it holds (10.4): Create challan is off for that key.
  // `challan`: the challan on file, when its answer was read, so the notice follows the form (CHECK-3's fixes, as PR 3's
  // C3R-3 and the credit note's FC-14).
  const [challanStop, setChallanStop] = useState<{ onFile: ChallanNamed; key: string; challan?: DjangoChallan } | null>(null);
  // A restored challan's number, kept as it was sent, was only suggested (the scoped review's FD-3): it isn't the
  // person's, so it isn't set against challan C's (RV-1) until a number is typed.
  const challanNumberSuggested = useRef(false);
  const challanByNumber = () => numberTyped.current && !challanNumberSuggested.current;
  useEffect(() => {
    if (!isChallan || mode !== "create" || duplicateFrom) return;
    setChallansElsewhere([]);
    // The person's own, never another's (D-17, C2-6's twin); not this form's own; and only ones that can be looked up.
    const mine = challanSlots().filter((c) => c.slot !== copyId.current && c.copy.owner === draftOwner.current && isIntentKey(c.copy.intentKey));
    if (!mine.length) return;
    let alive = true;
    const named = (copy: ChallanCopy) => ({ party: typeof copy.party === "string" ? copy.party : "", customerId: String(copy.form?.customerId ?? "") });
    const newest = (a: { copy: ChallanCopy }, b: { copy: ChallanCopy }) => String(b.copy.sentAt ?? "").localeCompare(String(a.copy.sentAt ?? ""));
    const stop = new AbortController();
    const locks = locksHere();
    // A copy whose form is still open is that tab's to finish (P4): named. Without Web Locks, a slot whose form renews its
    // live mark is that form's, as the bill form's opening check has it (§4, DR2-1; CHECK-2's review, FC-1).
    heldCopies().then(async (held) => {
      if (!alive) return;
      const busyNow = (slot: string) => held.has(slot) || (!locks && (aliveAgo(slot) ?? Infinity) < ALIVE_FOR_MS);
      const dismissed = locks ? new Set<string>() : dismissedHere();
      // This tab's own send of a held slot, still on its way (Back while it was sent, then New delivery challan: R1-2):
      // its form holds the slot until that send ends and is handled (CHECK-2's fixes, §3.1, DR2-11), so its end, then
      // its form's hold, and the slot is looked at as a free one (as the bill form's DR2-8), as it stands then.
      const ownSends = mine.filter((c) => busyNow(c.slot) && isSending(c.copy.intentKey as string));
      if (ownSends.length) {
        await Promise.all(ownSends.map((c) => sendEnded(c.copy.intentKey as string)
          .then(() => (locks ? copyFreed(c.slot, stop.signal) : undefined)).catch(() => undefined)));
        if (!alive) return;
      }
      const ownLeft = ownSends.map((c) => ({ slot: c.slot, copy: readChallanSlot(c.slot) ?? c.copy }));
      const busy = mine.filter((c) => busyNow(c.slot) && !ownSends.includes(c)).sort(newest);
      setChallansElsewhere(busy.map((c) => ({ ...named(c.copy), unheard: !!c.copy.unheardAt })));
      // Looked at again once its form lets it go (FC-13).
      if (locks) busy.forEach((c) => copyFreed(c.slot, stop.signal).then(() => { if (alive) setChallanRecheck((n) => n + 1); }, () => {}));
      const free = [...ownLeft, ...mine.filter((c) => !busyNow(c.slot) && !dismissed.has(c.slot))].sort(newest);
      // Each free copy in turn, newest first: one on file that holds it is said so and goes, and the next is looked at;
      // the first another challan is under, or not on file, or not checked, is offered.
      for (let n = 0; n < free.length; n++) {
        const chosen = free[n];
        const key = chosen.copy.intentKey as string;
        const refused = typeof chosen.copy.refused === "string" ? chosen.copy.refused : undefined;
        const offer = (kind: ChallanOffer["kind"], onFile?: ChallanNamed, differs?: string[], challan?: DjangoChallan) => {
          challanOffered.current = chosen;
          setChallanOffer({ kind, onFile, differs, challan, ...named(chosen.copy), date: String(chosen.copy.form?.date ?? ""), sentAt: String(chosen.copy.sentAt ?? ""), refused,
            tail: [
              // Without Web Locks: restored in another tab, or its form's mark gone stale (DR2-1, §4; FC-1).
              !locks && chosen.copy.restoredAt ? `It was restored in another tab at ${whenWords(chosen.copy.restoredAt)}: if that tab is still open, finish it there.`
                : !locks && aliveAgo(chosen.slot) !== null ? "If the tab that sent it is still open, finish it there." : "",
              free.length - n > 1 ? `${free.length - n - 1} more on this device, offered after this one.` : "",
            ].filter(Boolean).join(" ") });
        };
        try {
          // This tab's own send of it, still on its way (Back, then New challan): its end first, then the look-up (R1-2).
          await sendEnded(key);
          if (!alive) return;
          const ch = await challansApi.findByKey(key);
          if (!alive) return;
          // Refused after its form had gone: nothing of it on file, and the server's words (FC-4).
          if (!ch) { offer(refused ? "refused" : "notOnFile"); return; }
          // The challan on file is the one first sent (FV-3): it holds this copy only when everything its create sends
          // matches, each field as the server keeps it (DR2-2; CHECK-3's C3-1). A copy it can't read isn't known to be on it.
          let differs: string[] | null = null;
          try {
            const header: BillHeader = { businessId: "", customerId: "", invoiceNumber: "", date: "", type: "OUTWARD", paymentMode: "", isIGST: false,
              placeOfSupply: "", ...chosen.copy.form };
            differs = challanDiffers(challanBody(header, (chosen.copy.items ?? []) as DraftLine[], typeof chosen.copy.note === "string" ? chosen.copy.note : ""), ch,
              { party: named(chosen.copy).party, firm: businesses.find((b) => String(b.id) === String(chosen.copy.form?.businessId ?? ""))?.name },
              chosen.copy.numberTyped !== false);
          } catch { /* unreadable: kept, as it differs */ }
          if (!differs || differs.length) { offer("differs", challanNamed(ch), differs ?? undefined, ch); return; }
          dropChallanSlot(chosen.slot, key);
          // The first such challan stays said, when there are more.
          setChallanOnFile((had) => had ?? { id: ch.id, words: challanOnFileWords(ch) });
        } catch {
          // Offline: offered back all the same, as a send again with its key can't save it twice; with the challan its
          // answer named, when one did; a refused one with its words.
          if (alive) {
            if (isChallanNamed(chosen.copy.onFile)) offer("differs", chosen.copy.onFile);
            else offer(refused ? "refused" : "unchecked");
          }
          return;
        }
      }
    });
    return () => { alive = false; stop.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, isChallan, challanRecheck]);

  // Auto-save draft when dirty (debounced), and at once when the tab is
  // closed or reloaded: the last 2 seconds of typing used to miss the draft.
  // A new bill's only: a challan and a practice bill never write it.
  useEffect(() => {
    if (!newBill || !dirty) return;
    // Through writeLatest (below): this render's form, and not over a copy another tab's Restore took (C3S-1). The
    // challan it bills and the saved draft it was opened from go with it (copyNow).
    const write = () => writeLatest.current();
    // A phone may kill a hidden tab without a pagehide.
    const onHide = () => { if (document.visibilityState === "hidden") write(); };
    const t = setTimeout(write, 2000);
    window.addEventListener("pagehide", write);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      clearTimeout(t);
      window.removeEventListener("pagehide", write);
      document.removeEventListener("visibilitychange", onHide);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, items, dirty, newBill, challanSource, serverDraft]);

  // A form kept earlier, back on the form: the local autosave's, or a saved draft's, which has its shape. The
  // challan it bills and the saved draft it was opened from come back with it.
  // keepNumber: a bill whose Save was sent keeps the number it was sent with (W-1).
  const applySaved = (draft: SavedForm, keepNumber = false) => {
    const header = draft.form;
    if (header) {
      // A draft from before numberTyped was saved: a number in it may be typed, so it stays.
      const typed = keepNumber || (typeof draft.numberTyped === "boolean" ? draft.numberTyped : String(header.invoiceNumber ?? "").trim() !== "");
      numberTyped.current = typed;
      // A suggested number may since have gone to another bill: ask for a fresh one.
      openedType.current = header.type || "OUTWARD";
      setForm((p) => ({ ...p, ...header, invoiceNumber: typed ? header.invoiceNumber ?? "" : "" }));
      placeFor.current = `${header.businessId || ""}|${header.customerId || ""}`;
      loaded.current = { parties: placeFor.current, place: header.placeOfSupply || "", heads: [] };
      if (!typed) setSuggestAgain((n) => n + 1);
    }
    if (draft.items?.length) {
      // Re-key restored items — drafts saved before _key existed
      // won't have the field, and re-generating is harmless either
      // way since it's client-only.
      // A line saved before H17 carries only its product id: fill it from the catalog.
      const lines = draft.items.map((it) => draftFromSaved({ ...it, _key: it._key || newItemKey() }, allProducts));
      setItems(lines);
      // A copied or a challan's line is no catalog product: the picker shows it under its own name.
      setFallbackEntities((prev) => ({
        ...prev,
        products: [...prev.products, ...lines.filter((l) => l.productId && l.productName)
          .map((l) => ({ id: l.productId, name: l.productName, hsn: l.hsn, gstRate: l.gstRate }))],
      }));
    }
    setChallanSource(draft.fromChallan ?? null);
    setServerDraft(draft.serverDraft ?? null);
    // A copy of a form opened from a draft is that draft's form again (the root fix's D1).
    const keyOf = (draft as { draftKey?: unknown }).draftKey;
    // Its Save draft unanswered, said again (10.3): a draft under that key may be its own.
    const sentUnder = (draft as DeviceCopy).draftSent;
    draftSentUnder.current = isIntentKey(sentUnder) ? sentUnder : null;
    // A Save draft on its way, or unanswered, when the page that sent it went: its answer wasn't heard here, and nothing
    // is on its way now (the scoped review's FD-8). What its create sent comes back with the mark (FD-1).
    const copied = draft as DeviceCopy;
    const lostAt = typeof copied.draftUnheardAt === "string" ? copied.draftUnheardAt : typeof copied.draftSendingAt === "string" ? copied.draftSendingAt : null;
    draftSending.current = null;
    draftUnheard.current = lostAt && isIntentKey(copied.intentKey) ? { key: copied.intentKey, at: lostAt } : null;
    draftSentHolds.current = draftSentUnder.current ? draftHoldsOf(copied.draftSentHolds) : null;
    // A copy marked as it sent its Save draft, refreshed before the answer, is that draft's form too, as the lost answer
    // makes it (RF-2, CHECK-3's C3-5).
    draftKeyOf.current = isIntentKey(keyOf) ? keyOf : isIntentKey(sentUnder) && sentUnder === (draft as DeviceCopy).intentKey && !(draft as DeviceCopy).sentAt ? sentUnder : null;
    // Its draft deleted (P1), said again, so Save draft keeps it under a new key (RF-4): the draft's key, and the one the
    // form is on (FC-10). A copy from before that kept only `true`, on the draft's key.
    const was = (draft as { draftDeleted?: unknown; intentKey?: unknown });
    if (isIntentKey(was.intentKey) && (was.draftDeleted === true || isIntentKey(was.draftDeleted))) {
      deletedKey.current = { from: isIntentKey(was.draftDeleted) ? was.draftDeleted : was.intentKey, to: was.intentKey };
      setDraftGone("deleted");
    }
  };

  // The form going (Leave, Cancel, the menu, a sign-out's redirect) writes its copy, and so does hearing that the person
  // was signed out, or someone else signed in, in another tab (CHECK-2's fixes, DESIGN.md §3.2, §9b DR2-10): the timer
  // above was cleared at unmount, and the last typing went with it. Not once the copy went with its bill (DR2-13 a).
  // A new bill's only, as the autosave: a challan and a practice bill keep no bill copy.
  const writeLatest = useRef(() => {});
  writeLatest.current = () => { if (newBill && !copyEnded.current && (dirty || sentAt.current)) keepOwnTyping(); };
  useEffect(() => {
    if (!newBill) return;
    const onStorage = (e: StorageEvent) => {
      // The sign-in token gone ("gst_access_token", as AuthContext keeps it), the storage cleared, or the person's mark
      // gone or another's: a sign-out or another sign-in, in another tab. A token renewed is neither.
      if (e.key === null || (e.key === "gst_access_token" && !e.newValue) || (e.key === LAST_USER_KEY && e.newValue !== draftOwner.current)) {
        signedOut.current = true;
      }
      if (signedOut.current || signedInHere() !== draftOwner.current) writeLatest.current();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
      writeLatest.current();
    };
  }, [newBill]);

  const restoreDraft = async () => {
    const chosen = offered.current;
    let offer = draftOffer;
    let bill = chosen?.bill;
    setDraftOffer(null);
    setOfferTail("");
    setInDrafts(null);
    if (!chosen) return;
    const locks = locksHere();
    // The copy's lock, which the browser gives one asker only (DESIGN.md §2.3): two tabs at one copy, or the copy's own
    // form back since it was offered. Without Web Locks, at once.
    const release = await takeCopy(chosen.slot);
    if (!onPage.current) { release?.(); return; }
    if (!release) {
      // Held there: by a live form, or for a moment by a Discard or a Restore (CHECK-3's C3-6: discarded there, it was
      // said to be open). A moment's wait tells them apart.
      const wait = new AbortController();
      const timer = setTimeout(() => wait.abort(), 1000);
      const freed = await copyFreed(chosen.slot, wait.signal).then(() => true, () => false);
      clearTimeout(timer);
      if (!onPage.current) return;
      const gone = freed && !readCopy(chosen.slot);
      toast({ title: "Not restored", description: !freed ? "That bill is open in another tab now: finish it there."
        : gone ? "That bill was saved or removed meanwhile, in another tab." : "That bill was busy in another tab a moment ago: it is offered again." });
      if (freed && !gone) setRecheck((n) => n + 1);
      return;
    }
    let adopted = false;
    try {
      // The copy as it is now, not as it was offered (DESIGN.md §2.3).
      const draft = readCopy(chosen.slot) as DeviceCopy | null;
      if (!draft) {
        toast({ title: "Not restored", description: "That bill was saved or removed meanwhile, in another tab." });
        return;
      }
      // A bill whose Save was sent, or met as not its bill's, is looked up once more first (review R1-2; DR2-13 c): it
      // may have been saved since it was offered, by its own late answer, or its bill changed. On file holding it, it is
      // shown so, and isn't put back.
      const key = draft.intentKey;
      if ((offer === "notOnFile" || offer === "unchecked" || offer === "differs") && isIntentKey(key)) {
        try {
          const found = await lookUpIntent(key);
          if (!onPage.current) return;
          if (!found) {
            offer = draft.sentAt ? "notOnFile" : "unsent";
            bill = undefined;
          } else {
            let full: BillOnFile | null = null;
            try { full = await withLines(found); } catch { /* unread: not known either way (CF-3) */ }
            if (!onPage.current) return;
            if (!full) {
              offer = draft.sentAt ? "unchecked" : "unsent";
              bill = undefined;
            } else if (holdsTyping(full, heldIn(draft), byNumberOf(draft))) {
              showOnFile(full, chosen.slot);
              return;
            } else {
              offer = "differs";
              bill = full;
            }
          }
        } catch {
          if (!onPage.current) return;
          if (offer !== "differs") offer = "unchecked";
        }
      }
      // A bill whose Save was sent, back for saving again: its second save is the same intent, under the same key.
      const wasSent = isIntentKey(key) && !!draft.sentAt;
      // Typing this form had of its own, as it is now, stays on the device as a copy of its own, offered later
      // (DESIGN.md §2.3; the root fix's review, RF-5). If the device refuses it, nothing is restored over it.
      const formerSlot = copyId.current;
      const ownTyping = live.current.dirty || !!readCopy(formerSlot);
      if (ownTyping && !writeCopy(formerSlot, copyNow())) {
        toast({ title: "Not restored", description: "This device's storage is full: restoring here would lose this form's own typing." });
        return;
      }
      // The bill's slot becomes this form's own: with Web Locks, adopted, its lock now this form's hold (§6). Without
      // them its tab may still be open, so it is copied into a slot of this form's own and left, marked (DR2-1); main's
      // old slot is moved, and goes once the move landed (DR2-9).
      const now = new Date().toISOString();
      if (locks && chosen.slot !== OLD_SLOT) {
        const former = hold.current;
        hold.current = { copyId: chosen.slot, release };
        adopted = true;
        copyId.current = chosen.slot;
        former?.release();
      } else {
        const fresh = newCopyId();
        if (!writeCopy(fresh, JSON.stringify({ ...draft, owner: draftOwner.current, savedAt: now, restoredAt: undefined, restoredBy: undefined }))) {
          toast({ title: "Not restored", description: "This device's storage is full: the bill couldn't be restored here." });
          return;
        }
        if (chosen.slot === OLD_SLOT) removeCopy(OLD_SLOT);
        else writeCopy(chosen.slot, JSON.stringify({ ...draft, restoredAt: now, restoredBy: fresh }));
        const former = hold.current;
        hold.current = { copyId: fresh, release: holdCopy(fresh) };
        former?.release();
        if (!locks) { clearAlive(formerSlot); markAlive(fresh); }
        copyId.current = fresh;
      }
      // A sent bill keeps the number it was sent with (W-1): a fresh one made the same sale a second bill. The challan
      // it bills and the saved draft it was opened from come back with it.
      applySaved(draft as SavedForm, wasSent);
      // Its own key back: one typing is one intent (W-1), in whichever form it is saved. Two forms on one key (a tab
      // still open without Web Locks, a saved draft's key on every form opened from it) meet by the one rule (DESIGN.md
      // §1, §4): DR-16's new key gave one sale two bills (C2-3). A copy saved before keys gets one, and counts as never
      // sent.
      intentKey.current = isIntentKey(key) ? key : newIntentKey();
      // Its typing in Drafts (P5): the draft's form now, so a bill made from that draft is D4's here (RF-2). One that doesn't
      // hold what its create sent isn't its own (FD-1): its Create says so (`draft_own` false), and S5 names the draft.
      if (inDrafts && intentKey.current === key) draftKeyOf.current = key;
      if (inDrafts?.notOwn && intentKey.current === key) { draftSentUnder.current = null; draftSentHolds.current = null; }
      sentAt.current = wasSent ? String(draft.sentAt) : null;
      sentHolds.current = wasSent && typeof draft.sentHolds === "string" ? draft.sentHolds : null;
      unheardHere.current = wasSent;
      // Its send is over: restored here, it is no tab's send until this form sends it, and a refusal stays said (the
      // scoped review's C3S-3: another tab said "being saved").
      unheardAt.current = wasSent ? (typeof draft.unheardAt === "string" ? draft.unheardAt : String(draft.sentAt)) : null;
      refusedAt.current = wasSent && typeof draft.refusedAt === "string" ? draft.refusedAt : null;
      onFileMark.current = offer === "differs" && bill ? bill : null;
      newBeside.current = draft.newBeside ?? null;
      copyEnded.current = false;
      // D4 restored (a draft's form's copy, its bill differing): the draft went with bill N, so the form drops it, as
      // billUnderKey's D4 does, and stays the draft's form by its key (CHECK-2's review, FC-7). A deleted draft's P1 is
      // moot beside it: no Save as a new draft while a bill is under the key (10.2's ruling, FC-8).
      const d4 = offer === "differs" && !!bill && isDraftCopy(draft);
      if (d4) {
        setServerDraft(null);
        draftKeyOf.current = intentKey.current;
        deletedKey.current = null;
        setDraftGone(null);
      } else if (deletedKey.current && deletedKey.current.from === intentKey.current && deletedKey.current.to === intentKey.current && !wasSent) {
        // P1 restored (RF-4): on the deleted draft's -d, as nothing sent under its key is unanswered (FC-10).
        const from = intentKey.current;
        intentKey.current = derivedKey(from, "d");
        draftKeyOf.current = intentKey.current;
        deletedKey.current = { from, to: intentKey.current };
      }
      keepCopy(JSON.stringify({ ...draft, owner: draftOwner.current, intentKey: intentKey.current, sentAt: sentAt.current,
        unheardAt: unheardAt.current || undefined, refusedAt: refusedAt.current || undefined, mayBeOwn: unheardHere.current || undefined,
        onFile: onFileMark.current || undefined, restoredAt: undefined, restoredBy: undefined, savedAt: now, ...draftMarks(),
        ...(d4 ? { serverDraft: undefined, draftKey: intentKey.current, draftDeleted: undefined } : {}),
        ...(deletedKey.current ? { draftKey: draftKeyOf.current ?? undefined, draftDeleted: deletedKey.current.from } : {}) }));
      // The restored copy's own trouble, and only its (the code review's CF-1): a notice left from this form's typing named
      // another bill and kept Save off. Restored as "differs", §1's notice is up and Save off, in D4's words for a
      // draft's form's copy (the features' 10.2, C2-7): its key is kept, shared by design, and Save as a new bill is its
      // way to another sale.
      setSaveTrouble(offer === "differs" && bill ? { kind: "underKey", bill, own: wasSent, draft: d4 } : null);
      setDirty(true);
      toast(offer === "differs"
        ? { title: "Bill restored", description: "It isn't what is on file under its save key: both are named on the form." }
        : offer === "notOnFile"
          ? { title: "Bill restored", description: "It isn't on file yet, so it's back on the form, with its number." }
          : offer === "unchecked"
            ? { title: "Bill restored", description: "It couldn't be checked just now. Saving checks first, so it can't be saved twice." }
            : { title: "Draft Restored", description: "Your unsaved invoice has been restored." });
    } catch { /* ignore */ } finally {
      if (!adopted) release();
    }
  };

  // A saved draft, opened: the form as it was saved, who saved it and when, and the version a save over it sends.
  const openServerDraft = (d: DjangoBillDraft) => {
    const saved = (d.data ?? {}) as SavedForm;
    // The party and firm the server holds for it, not the ids saved in its form: a merge moves a draft to the party
    // kept, and a delete leaves it none. The form opened on a customer that was gone, and Create was refused (R2-F8).
    const lost = { party: !!saved.form?.customerId && !d.customer, firm: !!saved.form?.businessId && !d.business };
    const header = saved.form && { ...saved.form, customerId: d.customer ? String(d.customer) : "", businessId: d.business ? String(d.business) : "" };
    applySaved({ ...saved, form: header, serverDraft: { id: d.id, version: d.version, by: d.updated_by_name || d.created_by_name, at: d.updated_at } });
    // Its bill is created under the draft's own key (contract §4), however the draft was opened: the draft opened in
    // two tabs makes one bill, the second tab's Create answered with it. A draft saved before keys keeps the bill's.
    // Another key's send goes with that key: a Create unanswered on this form, then this draft opened on it (Back to its
    // address), took another tab's bill under the draft's key as this form's own, and its copy said "sent". The other
    // key's marks go with it too (CHECK-2's fixes, §1, DR2-13 f, h): the bill met under it, and the bill it was beside.
    if (isIntentKey(d.intent_key)) {
      if (d.intent_key !== intentKey.current) {
        sentAt.current = null;
        unheardHere.current = false;
        unheardAt.current = null;
        onFileMark.current = null;
        newBeside.current = null;
        copyEnded.current = false;
        setSaveTrouble((t) => (t?.kind === "underKey" ? null : t));
      }
      intentKey.current = d.intent_key;
      draftKeyOf.current = d.intent_key;
    }
    setDraftLost(lost.party || lost.firm ? lost : null);
    setDraftGone(null);
    setDraftNotOpened(null);
    // The party and firm by the names they were saved under, until the lists load or past the first 1,000.
    setFallbackEntities((prev) => ({
      ...prev,
      customer: d.customer ? { id: String(d.customer), name: d.label } : prev.customer,
      business: d.business ? { id: String(d.business), name: d.business_name } : prev.business,
    }));
    setDraftConflict(null);
    setDirty(false);
  };
  // A saved draft, opened or reloaded: its key is looked up first (the re-walk's RW-4; the root fix's P2). A Save draft
  // and a Create of one key at the same moment left it in Drafts after its bill was made; billed again it opened that
  // bill, "the change made since isn't on it", and a sale typed into it was booked nowhere. A bill on file under its key
  // is its bill, whatever it holds (one key, one intent: D3, no narrowing): it isn't put on the form, it is said to be
  // that bill in D4's words, the page removes it (a 404 is gone already), and the form is a plain new bill under a key
  // of its own, its address no longer opening the draft. None on file, not checked, or no key (from before keys): it
  // opens as before, under its key.
  // A bill under its key is that bill's only when it holds the draft's typing, its lines read (§1's `holdsTyping`; CHECK-2's
  // review, FC-11): an Audit-log undo of a bill's delete can leave a draft saved since beside it. Then the draft opens
  // as a draft's form with D4's notice, both named, and stays in Drafts; its bill unread, with §1's Check again.
  const openDraft = async (d: DjangoBillDraft, live: () => boolean) => {
    let bill: BillOnFile | null = null;
    let full: BillOnFile | null = null;
    if (isIntentKey(d.intent_key)) {
      try {
        bill = await lookUpIntent(d.intent_key);
      } catch { /* not checked: it opens as before */ }
      if (bill) {
        try { full = await withLines(bill); } catch { /* unread: not known either way */ }
      }
    }
    if (!live()) return;
    // Opened over other typing on a form already on the page (Back, Forward, a link): that typing's copy stays on the
    // device as a copy of its own, no form's, which Add bill offers; this form's own copy starts again as the draft's
    // (the root fix's D1, PR 3's §2.1), or as the blank bill a billed draft leaves (the review's RF-6). Not for this
    // draft reloaded: "the typing here goes" is what Reload it says.
    // The device refusing that copy (full), the draft isn't opened over the typing, nor this form's copy removed (F1-5):
    // the form stays as it is, under its key, and the draft can be opened in a new tab.
    if (isIntentKey(d.intent_key) && d.intent_key !== intentKey.current) {
      const mine = readCopy(copyId.current);
      const typing = dirty ? copyNow() : mine && JSON.stringify(mine);
      // Kept in this tab only (the device full) is as good as refused: closing the tab would lose it, unsaid (FC-9).
      const elsewhere = newCopyId();
      const landed = typing ? writeCopy(elsewhere, typing) : "device";
      if (landed !== "device") {
        if (landed === "tab") removeCopy(elsewhere);
        setDraftNotOpened(d.id);
        if (draftParam) navigate(location.pathname, { replace: true });
        return;
      }
      removeCopy(copyId.current);
    }
    if (!bill) {
      setDraftBilled(null);
      openServerDraft(d);
      return;
    }
    const saved = (d.data ?? {}) as SavedForm;
    const draftHeld: BillHeld = {
      ...heldOf({ ...saved.form, customerId: d.customer ? String(d.customer) : "", businessId: d.business ? String(d.business) : "" },
        saved.items as DeviceCopy["items"], Number(d.total)),
      party: d.label || undefined,
    };
    if (!full || !holdsTyping(full, draftHeld, saved.numberTyped === true)) {
      // Not shown to be that bill's (FC-11): the draft's form, D4 named against bill N (or the bill unread), nothing
      // removed. Its draft isn't the bill's, so it stays in Drafts; the form doesn't send it with a Create.
      setDraftBilled(null);
      openServerDraft(d);
      setServerDraft(null);
      onFileMark.current = full;
      setSaveTrouble({ kind: "underKey", bill: full ?? bill, own: false, unread: !full, draft: true });
      return;
    }
    const billed = bill;
    freshBill();
    setDraftBilled({ bill: billed, removed: true });
    setDirty(false);
    setIsLoadingInvoice(false);
    if (draftParam) navigate(location.pathname, { replace: true });
    draftsApi.remove(d.id).catch((err) => {
      if ((err as Refusal)?.response?.status === 404 || !onPage.current) return;
      logger.error("Failed to remove a draft already billed", err);
      setDraftBilled((had) => (had?.bill === billed ? { bill: billed, removed: false } : had));
    });
  };
  useEffect(() => {
    if (!draftParam) return;
    let alive = true;
    draftsApi.get(draftParam)
      .then((d) => (alive ? openDraft(d, () => alive) : undefined))
      .catch((err) => {
        logger.error("Failed to open the draft", err);
        if (alive) toast({ title: "Draft not opened", description: draftLoadWords(err, "Could not open the draft."), variant: "destructive" });
      })
      .finally(() => { if (alive) setIsLoadingInvoice(false); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftParam]);

  const discardDraft = async () => {
    const chosen = offered.current;
    setDraftOffer(null);
    setOfferTail("");
    setInDrafts(null);
    if (!chosen) return;
    // Without Web Locks its tab may still be open: removed only once its form surely ended (no mark, or a day old), and
    // until then only not offered in this tab (DR2-1).
    if (!locksHere()) {
      const ago = aliveAgo(chosen.slot);
      if (ago === null || ago > 24 * 3600 * 1000) removeCopy(chosen.slot);
      else dismissHere(chosen.slot);
      return;
    }
    // That copy only, while no live form holds it (DESIGN.md §2.3).
    let release = await takeCopy(chosen.slot);
    if (!release) {
      // Held a moment by another tab's Discard or Restore, or by a live form: a moment's wait tells them apart, as
      // Restore's does (the scoped review's C3S-5). Gone meanwhile, it is gone as asked.
      const wait = new AbortController();
      const timer = setTimeout(() => wait.abort(), 1000);
      const freed = await copyFreed(chosen.slot, wait.signal).then(() => true, () => false);
      clearTimeout(timer);
      if (freed && !readCopy(chosen.slot)) return;
      release = freed ? await takeCopy(chosen.slot) : null;
      if (!release) {
        if (onPage.current) toast({ title: "Not discarded", description: "That bill is open in another tab now." });
        return;
      }
    }
    removeCopy(chosen.slot);
    release();
  };

  // The challan's sent copy back on the form (RW-2): its form, lines and note as sent, its number with them (W-1), and
  // its key, so Create challan again is answered with the challan if the first got there after all. Its slot's lock
  // first, which one asker gets (P4); the copy then moves into this form's own slot, which it holds, and its slot goes
  // once that has landed. One another challan is under comes back stopped, both named (10.4).
  // Without Web Locks its tab may still be open: it is copied into this form's own slot, and the original stays, marked
  // restored (DR2-1; CHECK-2's review, FC-1). Not over a challan this form has of its own, typed or sent: that would be
  // replaced, with nothing kept of it (FC-5, as the bill's RF-5).
  const restoreChallan = async () => {
    const chosen = challanOffered.current;
    const offer = challanOffer;
    if (!chosen || !isIntentKey(chosen.copy.intentKey)) { setChallanOffer(null); return; }
    if (dirty || readChallanSlot(copyId.current)) {
      toast({ title: "Not restored", description: "Restoring here would replace the challan on this form: finish it first, or restore that one in a New delivery challan of its own." });
      return;
    }
    setChallanOffer(null);
    const locks = locksHere();
    const release = await takeCopy(chosen.slot);
    if (!onPage.current) { release?.(); return; }
    // The copy as it is now (the review's RF-3): another tab offered it too may have restored it since.
    const now = readChallanSlot(chosen.slot);
    if (!release || !now || now.intentKey !== chosen.copy.intentKey) {
      release?.();
      toast({ title: "Not restored", description: "That challan is open in another tab now: finish it there." });
      return;
    }
    const key = now.intentKey as string;
    const onFile = offer?.kind === "differs" ? offer.onFile : undefined;
    const refused = typeof now.refused === "string";
    const mine = JSON.stringify({ ...now, ...(onFile ? { onFile } : {}), refused: undefined, unheardAt: undefined, restoredAt: undefined, restoredBy: undefined });
    if (writeUserKey(CHALLAN_SLOT + copyId.current, mine, draftOwner.current)) {
      if (locks) dropChallanSlot(chosen.slot, key);
      else writeUserKey(CHALLAN_SLOT + chosen.slot, JSON.stringify({ ...now, restoredAt: new Date().toISOString(), restoredBy: copyId.current }), draftOwner.current);
    }
    release();
    applySaved({ form: now.form, items: now.items }, true);
    setChallanNote(typeof now.note === "string" ? now.note : "");
    intentKey.current = key;
    // Its send went unanswered: a refusal of the next one keeps the copy (the scoped review's FV-4). A refused one booked
    // nothing (FC-4).
    unheardHere.current = !refused;
    // The challan read on opening goes with the stop, so its notice says what differs and follows the form (the scoped
    // review's FD-2); offline, only its name came, and it stays stopped, not known.
    if (onFile) setChallanStop({ onFile, key, challan: offer?.kind === "differs" ? offer.challan : undefined });
    // Its number kept as sent, but one only suggested isn't set against challan C's (FD-3, RV-1) until one is typed.
    challanNumberSuggested.current = now.numberTyped === false;
    setDirty(true);
  };
  const discardChallan = async () => {
    // That copy only, while no live form holds it and it is still the one offered (the review's RF-5): one restored
    // since in another tab is that tab's.
    const chosen = challanOffered.current;
    setChallanOffer(null);
    if (!chosen || !isIntentKey(chosen.copy.intentKey)) return;
    // Without Web Locks its tab may still be open: removed only once its form surely ended (no mark, or a day old), and
    // until then only not offered in this tab (DR2-1; CHECK-2's review, FC-1).
    if (!locksHere()) {
      const ago = aliveAgo(chosen.slot);
      if (ago === null || ago > 24 * 3600 * 1000) dropChallanSlot(chosen.slot, chosen.copy.intentKey);
      else dismissHere(chosen.slot);
      return;
    }
    const release = await takeCopy(chosen.slot);
    if (release) dropChallanSlot(chosen.slot, chosen.copy.intentKey);
    else if (onPage.current) toast({ title: "Not discarded", description: "That challan is open in another tab now." });
    release?.();
  };
  // Another challan under this form's key (10.4), at a heard already_booked: nothing is dropped. The form stays with its
  // typing, Create challan is off for the key, and its copy is kept with the challan named (`onFile`), so a closed tab's
  // New delivery challan offers it back with both named. Gone from the page, the copy only while no form has restored it
  // since, and a toast.
  const challanOnFileHere = (onFile: ChallanNamed, key: string, challan?: DjangoChallan) => {
    const slot = copyId.current;
    const mark = () => {
      const copy = readChallanSlot(slot);
      if (copy?.intentKey === key) writeUserKey(CHALLAN_SLOT + slot, JSON.stringify({ ...copy, onFile }), draftOwner.current);
    };
    const holds = { party: selectedCustomer?.name ?? "", date: form.date, lines: items.length };
    if (!onPage.current) {
      // At once while the form still holds its copy (its create ended after it went, §3.1); else only while no form has
      // restored it since.
      if (hold.current?.copyId === slot) mark();
      else void takeCopy(slot).then((release) => { if (release) { mark(); release(); } });
      toast({ title: "Challan not saved", duration: Infinity, variant: "destructive",
        description: `Not saved: ${challanCWords(onFile)} is on file under the save key of a challan sent from here, and isn't it: ${
          [holds.party || "no party yet", holds.date ? asOnFile(holds.date) : "", `${holds.lines} line${holds.lines === 1 ? "" : "s"}`].filter(Boolean).join(", ")}. New delivery challan offers that typing back.` });
      return;
    }
    mark();
    setChallanStop({ onFile, key, challan });
    setDirty(true);
    setIsSaving(false);
  };
  // Save as a new challan (10.4, DR2-4): the typing under the key and -n, so two places choosing it from one key meet on
  // one key again. A number challan C has is asked for afresh. The review closes: Create challan and Confirm & Save book it.
  // The copy under the old key stays, challan C named, until this form's next send takes its slot.
  const saveAsNewChallan = () => {
    if (!challanStop || isSaving) return;
    intentKey.current = derivedKey(challanStop.key, "n");
    unheardHere.current = false;
    if (form.invoiceNumber.trim() === challanStop.onFile.number) {
      numberTyped.current = false;
      setForm((p) => ({ ...p, invoiceNumber: "" }));
      setSuggestAgain((n) => n + 1);
    }
    setChallanStop(null);
    setShowReview(false);
  };

  // The opened draft is gone, deleted, with no bill under its key (I3; the root fix's P1): the form and this device's
  // autosave forget it, so a Create makes the bill on its own under its key and a restore doesn't bring the dead draft
  // back. The autosave only while it is still this bill's (W-11): a Save draft answered after the person moved on to
  // another draft took that one's.
  const dropDraftFromCopy = () => {
    // This form's own copy (the save key's root fix, DESIGN.md §2.1).
    const kept = readCopy(copyId.current);
    if (kept?.serverDraft && kept.intentKey === intentKey.current) {
      delete kept.serverDraft;
      keepCopy(JSON.stringify(kept));
    }
  };
  // Once nothing sent under the draft's key is unanswered, the form moves to its -d at once (CHECK-2's review, FC-10), so
  // its Create and its Save as a new draft both go where another place keeping the same deleted draft goes: a Create
  // meets the other's -d draft (`draft_own` false, a 409 naming it), and a Save draft the other's -d bill. One sale isn't
  // a bill under the key and a draft under its -d, neither named. While a send under the key is unanswered, the form
  // stays on it, and Save as a new draft is off: that send may be the bill.
  const moveToDeletedKey = () => {
    const from = intentKey.current;
    const next = derivedKey(from, "d");
    startBill();
    intentKey.current = next;
    draftKeyOf.current = next;
    deletedKey.current = { from, to: next };
  };
  const forgetServerDraft = () => {
    setServerDraft(null);
    setDraftConflict(null);
    setDraftGone("deleted");
    if (unheardHere.current) {
      deletedKey.current = { from: intentKey.current, to: intentKey.current };
      dropDraftFromCopy();
    } else {
      moveToDeletedKey();
      keepCopy(copyNow({ serverDraft: undefined }));
    }
  };
  // What this form holds, as D4 and S5 name it beside the other record (DR-4).
  const holdsWords = () => recordWords(selectedCustomer?.name ?? "", form.date, held.current.total);
  // Whether this form was opened from a saved draft, so its key is that draft's (the root fix's D1): its draft on the
  // form, or its key the draft's still, the draft forgotten (P1) or the form restored from its copy.
  const isDraftForm = (key: string) => !!serverDraft || draftKeyOf.current === key;
  // The opened draft gone (Save draft's 404 or draft_gone, Create's draft_gone; the root fix's P1): its key is looked
  // up first. A bill under it: the one rule (CHECK-2's fixes, DESIGN.md §1; the features' 10.1), its lines read first:
  // it holds the typing, "Already saved"; it doesn't, D4. None: deleted, kept as a new draft under a new key or created
  // without it. Not checked: said so, with Check again, and nothing saved until it is.
  // `pressed`: answered to a save (Create, Save draft), not to Check again: then it is said in a toast as well, and the
  // notice brought into view, as the draft saved since is (the scoped review of C4-2's FE-2: on a phone the review closed
  // on the middle of the form with the notice above it).
  const draftIsGone = async (key: string, pressed?: "create" | "draft") => {
    setDraftConflict(null);
    let bill: BillOnFile | null;
    try {
      bill = await lookUpIntent(key);
    } catch {
      if (onPage.current && intentKey.current === key) {
        setDraftGone("unchecked");
        if (pressed) {
          sayNotice("gone", { title: pressed === "create" ? "Bill not saved" : "Draft not saved", variant: "destructive", duration: 12000,
            description: "This draft is gone, and whether it was billed couldn't be checked. Check again: at the top of the form." });
          setBringIntoView("gone");
        }
      }
      return;
    }
    if (!onPage.current || intentKey.current !== key) return;
    if (bill) await billUnderKey(bill, key);
    else {
      forgetServerDraft();
      if (pressed) {
        sayNotice("gone", { title: pressed === "create" ? "Bill not saved" : "Draft not saved", variant: "destructive", duration: 12000,
          description: `This draft was deleted from Drafts.${showSaveDraft ? " Save as a new draft keeps your typing: at the top of the form." : ""}` });
        setBringIntoView("gone");
      }
    }
  };
  // A draft saved since this form opened it, or since its own Save draft (the root fix's S5): both records side by side.
  // Whether the answer named the draft (an older server's didn't).
  // Which it is (10.3): the draft this form opened; else its own Save draft's, when it sent a create under `key` that got no
  // answer (`own`); else another place's under the key.
  const draftSavedSince = (err: unknown, at: "create" | "draft", key: string, own = draftSentUnder.current === key) => {
    const said = (err as Refusal)?.response?.data as Partial<DraftChanged> | undefined;
    const theirs = said?.draft;
    if (!theirs) return false;
    const partyOrDate = String(theirs.customer ?? "") !== String(form.customerId) || (theirs.invoice_date ?? "") !== form.date;
    const answer: DraftSavedSince = { theirs, version: Number(said?.version ?? theirs.version), at, holds: holdsWords(), partyOrDate,
      how: serverDraft?.id === theirs.id ? "opened" : own ? "own" : "key" };
    if (!onPage.current) {
      toast({ title: at === "create" ? "Bill not saved" : "Draft not saved", duration: Infinity, variant: "destructive", description: draftSavedSinceWords(answer) });
      return true;
    }
    // Said in a toast as well, and the notice brought into view (below): on a phone the review closed on the middle of
    // the form, the notice 900–1,200 px above, and the closing looked like a saved bill (CHECK-4's C4-2). Each answer
    // again, a second press too, the toast before it gone (the scoped review's FE-1). Its ways as the notice has them,
    // Open draft too when the two may be two sales (FE-4).
    const mine = at === "create" ? "Create mine" : "Save mine over it";
    sayNotice("conflict", { title: at === "create" ? "Bill not saved" : "Draft not saved", variant: "destructive", duration: 12000,
      description: `${draftSavedSinceWords(answer)} ${answer.partyOrDate ? `Reload it, ${mine} or Open draft` : `Reload it or ${mine}`}: at the top of the form.` });
    setDraftConflict(answer);
    setBringIntoView("conflict");
    return true;
  };
  const [showQuickProduct, setShowQuickProduct] = useState(false);

  // Past the customers the page loads, the picker asks the server as the shop types (B-08): customer #1,001 found
  // "No results" and couldn't be billed. Each found is kept, so a pick stays in the list through the next search.
  const [foundCustomers, setFoundCustomers] = useState<typeof allCustomers>([]);
  // A customer read again from the server, over the loaded list's copy: their State corrected in another tab (NEW 10).
  const [freshCustomer, setFreshCustomer] = useState<(typeof allCustomers)[number] | null>(null);
  // Said while it asks and when it couldn't: "No results found" sent the shop to New (review of G6).
  const [customerSearchState, setCustomerSearchState] = useState<"idle" | "searching" | "failed">("idle");
  const customerSearch = useRef(0);
  const searchCustomers = (text: string) => {
    const turn = ++customerSearch.current;
    // A mobile as it's written, "98290 12345", "98290-12345" or "+91 98290 12345", is asked for as stored, its 10
    // digits (review of B-41).
    const q = /^[\d\s()+.-]+$/.test(text.trim()) ? phoneDigits(text) : text.trim();
    if (!moreCustomers || q.length < 2) {
      setCustomerSearchState("idle");
      return;
    }
    setCustomerSearchState("searching");
    window.setTimeout(() => {
      if (turn !== customerSearch.current) return;
      api.get("customers/", { params: { search: q, page_size: 20 } })
        .then((res) => {
          const found: typeof allCustomers = res.data?.results || res.data || [];
          setFoundCustomers((had) => [...had, ...found.filter((c) => !had.some((h) => String(h.id) === String(c.id)))]);
          if (turn === customerSearch.current) setCustomerSearchState("idle");
        })
        .catch((err) => {
          logger.error("Customer search failed", err);
          if (turn === customerSearch.current) setCustomerSearchState("failed");
        });
    }, 300);
  };

  // Merge fallback entities into the loaded lists so dropdowns always have the selected option
  const localCustomers = (() => {
    const list = [...allCustomers, ...foundCustomers.filter((f) => !allCustomers.some((c) => String(c.id) === String(f.id)))];
    if (fallbackEntities.customer && !list.some(c => String(c.id) === fallbackEntities.customer!.id)) {
      list.push({
        id: fallbackEntities.customer.id,
        name: fallbackEntities.customer.name,
        gst_number: fallbackEntities.customer.gst_number || "",
        // As given: the edit-mode stub has no State, which counts as unknown for the tax warnings (isIntraState reads
        // undefined as no State, as it read "").
        state_name: fallbackEntities.customer.state_name,
        address: fallbackEntities.customer.address,
        pan_number: fallbackEntities.customer.pan_number,
      } as any);
    }
    return freshCustomer ? list.map((c) => (String(c.id) === String(freshCustomer.id) ? freshCustomer : c)) : list;
  })();

  const localProducts = (() => {
    const list = [...allProducts];
    for (const fp of fallbackEntities.products) {
      if (!list.some(p => String(p.id) === fp.id)) {
        list.push({ id: fp.id, name: fp.name, hsn: fp.hsn, gstRate: fp.gstRate, description: "", createdAt: "" });
      }
    }
    return list;
  })();

  const effectiveBusinesses = (() => {
    const list = [...businesses];
    if (fallbackEntities.business && !list.some(b => String(b.id) === fallbackEntities.business!.id)) {
      list.push({ id: fallbackEntities.business.id, name: fallbackEntities.business.name } as any);
    }
    return list;
  })();

  const set = (field: string, val: any) => { setForm((p) => ({ ...p, [field]: val })); setDirty(true); };
  const addItem = () => { setItems((p) => [...p, blankItem()]); setDirty(true); };
  const removeItem = (i: number) => { if (items.length === 1) return; setItems((p) => p.filter((_, idx) => idx !== i)); setDirty(true); };
  const updateItem = (i: number, field: string, val: any) => { setItems((p) => p.map((it, idx) => idx === i ? { ...it, [field]: val } : it)); setDirty(true); };
  // A quantity or rate as typed: digits, one decimal point, and commas where
  // they could still be grouping digits (M2). Stripping every comma read a
  // comma-decimal keypad's "10,5" as 105; it stays as typed and is flagged
  // (figureProblem). Any other key is ignored rather than turning the field to 0.
  // A minus stays too, anywhere in the figure, and is flagged (W-14, review R2-1): "-2" became 2 without a word, adding
  // goods meant to be taken off. Refused at the key, with words gone at the next, "-2" typed key by key still ended as
  // 2, or 102 on an edit's 10.
  const typeFigure = (i: number, field: "qty" | "rate", text: string) => {
    if (/^(?:\d+(?:,\d{1,3})*,?)?(?:\.\d*)?$/.test(text.replace(/-/g, ""))) updateItem(i, field, text);
  };
  const figureProblems = items.flatMap((it, i) => (["qty", "rate"] as const).flatMap((field) => {
    const problem = figureProblem(it[field], field);
    return problem ? [`Line ${i + 1} ${field === "qty" ? "quantity" : "rate"} "${it[field]}": ${problem}`] : [];
  }));
  // A quantity typed as 0 (W-13): it reached the review as a ₹0.00 line, and the server refused it in words about
  // figures nobody typed. Said at Create, not while typing: 0.25 ct starts with a 0. A blank one is the 1 it shows.
  const zeroQuantities = items.flatMap((it, i) => (String(it.qty).trim() !== "" && lineQty(it) === 0 && !figureProblem(it.qty)
    ? [`Line ${i + 1}${it.productName ? ` (${it.productName})` : ""}: the quantity is 0. Type the weight or count, or remove the line.`] : []));

  const handleProductChange = (i: number, productId: string) => {
    const product = localProducts.find((p) => p.id === productId);
    // Picking a product adopts its default unit (a pcs product should not
    // start in gms); the unit select stays editable per line afterwards.
    setItems((p) => p.map((it, idx) => idx === i ? (product ? withProduct(it, product) : { ...it, productId }) : it));
    setDirty(true);
  };

  const calcItem = (item: LineItemDraft) => ({ ...lineMoney(item), gstRate: item.gstRate });

  // Quantized once, not carried as a raw float sum into the figures on screen.
  const subtotal = round2(items.reduce((s, it) => s + calcItem(it).amount, 0));
  const totalTax = round2(items.reduce((s, it) => s + calcItem(it).tax, 0));
  // The confirm sheet must show the halves that will be written — summed per
  // line, paise-exact — not totalTax / 2, which rounded both halves up.
  // The heads each line will be saved with (lineToSave), so a kept line's own
  // split shows to the paisa.
  const savedHeads = items.map((it) => lineToSave(it, form.isIGST));
  // The total the server will store (B-42): a sale to the rupee, unless an edit leaves its lines' money as stored.
  const { roundOff, total } = billTotal(savedHeads.map((l) => l.amount), {
    sale: form.type === "OUTWARD", before: storedBill.current?.lines, roundOff: storedBill.current?.roundOff,
  });
  // What this form holds, set against a bill found on file after its send (review R1-1): read when the bill is found, as
  // the form may be changed while it is looked up.
  const held = useRef<BillHeld>({ number: "", date: "", customerId: "", total: 0 });
  // What the create is given beside the form's fields: the bill's key, and Record anyway (W-1, W-2). Save sends it, and
  // the held bill is built with it: a field added here is sent and compared alike, and BODY_FIELDS must name it (C3R-2).
  // The features' four go here too (CHECK-3's fixes, BUILD-NOTES' last section): the draft the bill is made from, at the
  // version the form holds (the root fix's S3: opened, reloaded, or named by Create mine at the answer's version, S5);
  // without one, whether a draft under its key may be this form's own lost Save draft (`draftOwn`, 10.3, S1); and the
  // challan pieces still on the form, marked billed at their quantity now, in the bill's own transaction.
  const besideFields = (override = false): Beside => {
    const fromDraft = namedDraft.current ?? (serverDraft ? { id: serverDraft.id, version: serverDraft.version } : null);
    return {
      intentKey: intentKey.current, overrideWarnings: override, draftId: fromDraft?.id, draftVersion: fromDraft?.version,
      challanLines: items.filter((it) => it.challanLineId).map((it) => ({ id: it.challanLineId!, quantity: String(lineQty(it)) })),
      ...(fromDraft ? {} : { draftOwn: draftSentUnder.current === intentKey.current }),
    };
  };
  held.current = heldOf(form, items, total, besideFields());
  const viewCGST = round2(savedHeads.reduce((s, l) => s + l.cgst, 0));
  const viewSGST = round2(savedHeads.reduce((s, l) => s + l.sgst, 0));

  // String(): the API hands back numeric ids while SearchableSelect stores its
  // value as a string, so `c.id === form.customerId` was never true. That made
  // selectedCustomer/selectedBusiness permanently undefined, which silently
  // disabled BOTH the interstate badge and the auto-IGST switch below — every
  // interstate invoice was saved as CGST+SGST with the right total but the
  // wrong tax heads.
  // While the bill keeps its customer, the party as the bill was made out (B-27): the server works a save's tax out
  // from that copy. A customer picked instead is copied as they are now, so the form reads their record.
  const billedBuyer = billParty && billParty.customerId === String(form.customerId) ? billParty.party : undefined;
  const selectedCustomer = billedTo({ party: billedBuyer }, localCustomers.find((c) => String(c.id) === String(form.customerId)));
  // The form as this render holds it, for what runs later: Restore after its look-ups, a slow look-up's answer, a write
  // at unmount (the code review's CF-2, CF-6).
  // The challan it bills and the saved draft it was opened from too, for copySource.
  const live = useRef({ form, items, dirty, total, party: "", challanSource, serverDraft });
  live.current = { form, items, dirty, total, party: selectedCustomer?.name || "", challanSource, serverDraft };
  held.current = { ...held.current, party: selectedCustomer?.name || undefined };
  // Rule 46(f), Sec 269ST and Rule 114B. They only warn: the bill may already be written in the paper book.
  // A challan is no bill: of these, only the HSN codes it carries (Rule 55) apply.
  const taxNotes = taxWarnings({
    type: form.type, subtotal, total, paymentMode: form.paymentMode, customer: selectedCustomer,
    lines: items.map((it) => ({ name: it.productName, hsn: it.hsn })),
  }).filter((w) => !isChallan || w.key === "hsn");
  const selectedBusiness = effectiveBusinesses.find((b) => String(b.id) === String(form.businessId));
  // The buyer and the firm by name, for what differs (CHECK-3: "What differs: the firm." named neither).
  held.current = { ...held.current, party: selectedCustomer?.name || undefined, firm: selectedBusiness?.name || undefined };
  // Same rule as billing/tax_rules.py (GSTIN state codes first, state_name
  // fallback) so the chip below, the client math, and the server's re-derived
  // heads can never disagree.
  const firmCode = selectedBusiness ? stateCodeOf(selectedBusiness.gst_number, selectedBusiness.state_name) : "";
  const buyerCode = selectedCustomer ? stateCodeOf(selectedCustomer.gst_number, selectedCustomer.state_name) : "";
  const byParties = !!(selectedBusiness && selectedCustomer) && !isIntraState(
    selectedCustomer.gst_number, selectedBusiness.gst_number,
    selectedCustomer.state_name, selectedBusiness.state_name,
  );
  // A sale goes by its place of supply (B-05), as tax_rules.supply_interstate
  // does; a purchase by the supplier's State against the firm's.
  const isSale = form.type === "OUTWARD";
  const isInterstate = isSale && form.placeOfSupply ? !!firmCode && form.placeOfSupply !== firmCode : byParties;

  // Keep isIGST synced to the direction BOTH ways (the old effect only ever
  // switched it on, never back). Edit mode too (B-18): the server works the
  // heads out again on every save, so the form shows what will be stored.
  // Not from a stand-in record, though: past the customers this page loads,
  // the bill's buyer is a name with no State, which would read as local. A
  // buyer added with New carries its real State (blank included).
  const buyerKnown = [...allCustomers, ...foundCustomers].some((c) => String(c.id) === String(form.customerId)) || !!billedBuyer
    || (fallbackEntities.customer?.id === String(form.customerId) && fallbackEntities.customer.state_name !== undefined);
  const partiesKnown = buyerKnown && businesses.some((b) => String(b.id) === String(form.businessId));
  useEffect(() => {
    if (!selectedBusiness || !selectedCustomer) return;
    if (mode === "edit" && !partiesKnown) return;
    // Not set(): a direction worked out on opening a bill is no unsaved change.
    if (form.isIGST !== isInterstate) setForm((p) => ({ ...p, isIGST: isInterstate }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.businessId, form.customerId, isInterstate, partiesKnown]);

  // The place of supply a sale starts on, once its firm and buyer are known (B-05): the one it came with, for the firm
  // and buyer it came with; else the one its stored heads give, so a bill saved before the place was recorded keeps the
  // tax it was filed with; else the default. A firm of no known State gives none, and the server keeps the old rule.
  const parties = `${form.businessId}|${form.customerId}`;
  // 99, the Centre's jurisdiction, is no place goods are supplied in, and the server refuses it as a sale's place
  // (tax_rules.place_of_supply_problem): the form neither sets nor offers it, and a registered buyer of it gets none,
  // the server going by the parties (review of D-29).
  const placeable = (code: string) => (code === "99" ? "" : code);
  useEffect(() => {
    if (!partiesKnown) return;
    if (placeFor.current === parties && form.placeOfSupply) return;
    const own = parties === loaded.current.parties;
    let place = "";
    if (firmCode) {
      place = placeable((own && (loaded.current.place || placeFromHeads(loaded.current.heads, firmCode, buyerCode)))
        || defaultPlaceOfSupply(selectedCustomer?.gst_number, buyerCode, firmCode));
    }
    placeFor.current = parties;
    // Not set(): a place worked out for the firm and buyer is no change of the user's.
    setForm((p) => (p.placeOfSupply === place ? p : { ...p, placeOfSupply: place }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parties, partiesKnown, firmCode, buyerCode, form.placeOfSupply]);
  // The two places a sale can have, when they differ: the shop's State, for the counter, and the State the goods are
  // sent to: the one the bill is on or came with, when that isn't the shop's, else the buyer's.
  const keptPlace = parties === loaded.current.parties ? loaded.current.place : "";
  const sentCode = placeable([form.placeOfSupply, keptPlace].find((code) => code && code !== firmCode) || buyerCode);
  const placeChoice = isSale && partiesKnown && !!firmCode && !!sentCode && sentCode !== firmCode;
  // A buyer's State on file that the app can't read, an old name aside (the audit rerun's NEW 10): the bill is taxed in
  // the shop's State and "Sent to the buyer" isn't offered, so a new bill says why and where to correct it, and reads
  // the customer again when the person comes back to it. A blank State is a walk-in served here, and says nothing.
  // An edit bills the party as the bill has them (B-27), which a correction of the customer doesn't change.
  const unreadState = mode === "create" && isSale && partiesKnown && !!firmCode && !!selectedCustomer && !buyerCode
    ? (selectedCustomer.state_name || "").trim() : "";
  const unreadId = unreadState && selectedCustomer ? String(selectedCustomer.id) : "";
  // Coming back is the tab shown again, or the window's focus: the customer's page in a second window, or a split
  // view's other side, never hides this tab (review R1-7). Back from another tab fires both, and reads once.
  useEffect(() => {
    if (!unreadId) return;
    let read = false;
    const away = () => { read = false; };
    const back = () => {
      if (read) return;
      read = true;
      api.get(`customers/${unreadId}/`)
        .then((res) => { if (res.data && String(res.data.id) === unreadId) setFreshCustomer(res.data); })
        .catch((err) => logger.error("Customer read failed", err));
    };
    const onShown = () => (document.visibilityState === "visible" ? back() : away());
    document.addEventListener("visibilitychange", onShown);
    window.addEventListener("focus", back);
    window.addEventListener("blur", away);
    return () => {
      document.removeEventListener("visibilitychange", onShown);
      window.removeEventListener("focus", back);
      window.removeEventListener("blur", away);
    };
  }, [unreadId]);
  const gstBadge = (
    <span className={cn("premium-badge text-[10px]", form.isIGST ? "bg-warning/12 text-warning" : "bg-success/12 text-success")}>
      {form.isIGST ? "Inter-state · IGST" : "Local · CGST + SGST"}
    </span>
  );

  // Any way off the page asks while the bill has unsaved changes: the menu,
  // the phone's tabs, Back, a shortcut key, Cancel (B-03). After a save, leave().
  const [isSaving, setIsSaving] = useState(false);
  // The last save's refusal, or its missing answer, on the review until it is opened again.
  const [saveTrouble, setSaveTrouble] = useState<SaveTrouble | null>(null);
  // While a save's fate is unknown and nothing is kept on the device, leaving asks too, in words that say so (CHECK-2's
  // fixes, DESIGN.md §5, §9b DR2-13 d). Where the copy is kept, the dialog says so (C2-9). Kept in this tab only, it
  // goes with the tab as surely (CHECK-3's C3-4: the tab closed mid-save asked nothing, and the bill on file was typed
  // again from paper).
  const fateUnknown = isSaving || saveTrouble?.kind === "noAnswer";
  // A new bill's only: a challan and a practice bill keep no bill copy. Kept in this tab only, it asks too (CHECK-3's C3-4).
  // A new challan sent with nothing kept likewise, while its send is in the air (CHECK-2's review, FC-3).
  const challanAsks = isChallan && mode === "create" && isSaving && challanUnkept;
  const askOverReview = (newBill && fateUnknown && (copyWhere === null || copyWhere === "tab")) || challanAsks;
  const hasTyping = !!(form.businessId || form.customerId || items.some((it) => typedNumber(it.rate) > 0));
  const { blocker, leave } = useUnsavedChanges(dirty || askOverReview);
  const leaveWords = challanAsks ? "This challan may already be saved, and isn't kept on this device. Leave anyway?"
    : askOverReview && copyWhere === "tab"
    ? "This bill may already be saved, and is kept in this tab only: closing the tab loses it. Leave anyway?"
    : askOverReview ? "This bill may already be saved, and isn't kept on this device. Leave anyway?"
    // Only for typing Add bill would offer: a firm, a buyer or a rate (CF-11 d).
    : newBill && copyWhere === "device" && hasTyping ? "This bill is kept on this device: Add bill offers it back."
      : newBill && copyWhere === "tab" && hasTyping ? "This bill is kept in this tab: Add bill here offers it back."
        : undefined;
  // Where Save and Cancel go: the Invoices list, or for an edit opened from a purchase's own page that page (C-24,
  // review S-6), where both landed on the list. Not once a save has made it a sale, which that page doesn't show.
  const fromPurchase = mode === "edit" && (location.state as { fromPurchase?: boolean } | null)?.fromPurchase === true;
  // A challan's Cancel goes back to it, or to the Challans tab.
  const backTo = (saved = false) =>
    isChallan ? (mode === "edit" ? `/billing/challan/${id}` : "/billing/invoice/list?tab=challans")
      : fromPurchase && (!saved || form.type === "INWARD") ? `/billing/inward-bills/${id}` : "/billing/invoice/list";

  const completionFields = [
    !!form.businessId, !!form.customerId, !!form.invoiceNumber, !!form.date,
    items.length > 0, items.every((it) => !!it.productId), items.every((it) => lineQty(it) > 0), items.every((it) => lineRate(it) > 0),
  ];
  const completion = Math.round((completionFields.filter(Boolean).length / completionFields.length) * 100);

  // Filed-period awareness: warn while typing, not after the server refuses. Bills only: a challan is in no return,
  // so no month lock applies to it, and a practice bill goes nowhere.
  const [filedPeriods, setFiledPeriods] = useState<any[]>([]);
  useEffect(() => {
    if (!form.businessId || !isBill) { setFiledPeriods([]); return; }
    let alive = true;
    api.get<any>(`filed-periods/?business_id=${form.businessId}`)
      .then((r) => { if (alive) setFiledPeriods(r.data?.results ?? r.data ?? []); })
      .catch(() => { if (alive) setFiledPeriods([]); });
    return () => { alive = false; };
  }, [form.businessId, isBill]);
  const lockedPeriodForDate = (() => {
    if (!form.date) return undefined;
    const [y, m] = form.date.split("-").map(Number);
    return filedPeriods.find((p) => Number(p.year) === y && Number(p.month) === m);
  })();

  // Create and Save draft are off for this key: its draft already made into a bill that doesn't hold this form's typing
  // (D4, §1's notice in D4's words), or its draft gone and not yet checked (P1). Each would be answered the same. Under a
  // bill met under the key on any other form (DESIGN.md §1) Save draft is off too (the review's RF-2); Create still
  // opens the review, where §1's notice stays and Save stays off (PR 3). A challan stopped by another under its key
  // (10.4) likewise.
  // What differs now, as the form stands (the scoped review's C3R-3): typed back to what bill N holds, nothing does, and
  // Save is on, its answer then "Already saved". Not known while the bill couldn't be read: Save stays off.
  const underKeyDiffers = saveTrouble?.kind === "underKey" && !saveTrouble.unread
    ? whatDiffers(saveTrouble.bill, held.current, numberTyped.current) : null;
  const underKeyStops = saveTrouble?.kind === "underKey" && underKeyDiffers?.length !== 0;
  // D4 stops Create only while something differs, as §1's notice stops Save (C3R-3): typed back, Create's answer is
  // "Already saved".
  // A challan stopped by another under its key (10.4): what differs as the form stands, when the challan on file was
  // read; typed back to it, nothing does, Create challan is on and its answer is "Already saved" (as C3R-3).
  const challanDiffersNow = challanStop?.challan && challanStop.key === intentKey.current
    ? challanDiffers(challanBody(form, items, challanNote), challanStop.challan, { firm: selectedBusiness?.name, party: selectedCustomer?.name }, challanByNumber()) : null;
  const challanStops = !!challanStop && challanStop.key === intentKey.current && challanDiffersNow?.length !== 0;
  const saveOff = (underKeyStops && saveTrouble?.kind === "underKey" && !!saveTrouble.draft) || draftGone === "unchecked" || challanStops;
  // A deleted draft's Save as a new draft is off too while a send under its key is unanswered (FC-10).
  const draftOff = saveOff || saveTrouble?.kind === "underKey" || (draftGone === "deleted" && unheardHere.current);
  // While a save with no answer is looked up, the saves wait for the check (W-7).
  const checking = saveTrouble?.kind === "noAnswer" && saveTrouble.checking;
  // Which of the review's saves was pressed, for its "Saving…" (review of B-21).
  const [savingNext, setSavingNext] = useState(false);
  // Save draft pressed, for its own "Saving…".
  const [savingDraft, setSavingDraft] = useState(false);
  // Review-before-save: the calculator, absorbed. Submit opens the sheet;
  // the actual save runs only from its Confirm button.
  const [showReview, setShowReview] = useState(false);

  // The review takes the keyboard while it's open (B-23): the focus goes to
  // Confirm & Save (the sheet stays at its top), Tab stays inside, Escape goes
  // back, and the focus returns to where it was. It used to stay on the form
  // behind it.
  const reviewRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useDialogFocus(showReview, reviewRef, confirmRef);
  // After Save & next bill the cursor goes to the next bill's number (B-21), once the review has closed and handed
  // the focus back.
  const focusNumber = useRef(false);
  useEffect(() => {
    if (showReview || !focusNumber.current) return;
    focusNumber.current = false;
    document.getElementById("invoice-number")?.focus();
  }, [showReview]);
  // The suggestion then lands in that box, selected unless a number has been typed there, so a paper number typed
  // there takes its place: typed on its end, "KGH/2026-27/23111" was saved (review of B-21). A number typed before it
  // comes stays (B-01); a key that typed nothing, or a digit typed and erased, isn't one (round-3 review of B-21).
  const selectNumber = useRef(false);
  useEffect(() => {
    if (!selectNumber.current || !form.invoiceNumber || numberTyped.current) return;
    selectNumber.current = false;
    const box = document.getElementById("invoice-number");
    if (box instanceof HTMLInputElement && document.activeElement === box) box.select();
  }, [form.invoiceNumber]);
  useEscapeKey(showReview && !isSaving, () => setShowReview(false));
  // Back with the review or a quick-add pop-up open closes it, as Back closes
  // a sheet on a phone. The Unsaved Changes dialog used to open behind the
  // review, and behind Quick Add it could be neither clicked nor reached with
  // Tab (review of B-03).
  const popUpOpen = showReview || showQuickCustomer || showQuickProduct;
  useEffect(() => {
    if (blocker.state === "blocked" && popUpOpen && !isSaving && !askOverReview) {
      blocker.reset();
      setShowReview(false);
      setShowQuickCustomer(false);
      setShowQuickProduct(false);
    }
  }, [blocker, popUpOpen, isSaving, askOverReview]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving || saveOff) return;
    if (!form.businessId || !form.customerId) { toast({ title: "Missing fields", description: "Select business and customer.", variant: "destructive" }); return; }
    if (!form.invoiceNumber.trim()) {
      toast(isChallan
        ? { title: "Missing challan number", description: "Enter the challan number.", variant: "destructive" }
        : form.type === "INWARD"
          ? { title: "Missing bill number", description: "Type the supplier's bill number, as printed on their bill.", variant: "destructive" }
          : { title: "Missing invoice number", description: "Enter the invoice number.", variant: "destructive" });
      return;
    }
    if (items.some((it) => !it.productId)) { toast({ title: "Incomplete items", description: "Select a product for all line items.", variant: "destructive" }); return; }
    if (figureProblems.length) { toast({ title: "Check the figures", description: figureProblems[0], variant: "destructive" }); return; }
    if (zeroQuantities.length) { toast({ title: "Check the figures", description: zeroQuantities[0], variant: "destructive" }); return; }
    // The review shows the number the save will take: another tab may have used this one meanwhile (R2-F13).
    if (isPractice && !practiceOpened.current) {
      const n = nextPracticeNumber();
      setPracticeNo(n);
      setForm((p) => ({ ...p, invoiceNumber: practiceNumber(n) }));
    }
    // A bill under this key that isn't this one stays named, and Save stays off for the key (DESIGN.md §1).
    setSaveTrouble((t) => (t?.kind === "underKey" ? t : null));
    setShowReview(true);
  };

  // Save & next bill (B-21), for paper bills typed in one after another: the next keeps the firm, date, type and
  // payment; its buyer, lines and number start again, and the number box gets the server's next number, as a fresh
  // bill's does, unless one is typed first (B-01). A desktop save landed on the list, and the next bill began empty.
  const saveAndNext = newBill && !isMobile;
  // A fresh bill under a key of its own, the firm, date, type and payment kept: its buyer, lines and number start
  // again, with none of a draft's or a challan's notices.
  const freshBill = () => {
    startBill();
    setServerDraft(null);
    setChallanSource(null);
    setDraftConflict(null);
    setDraftGone(null);
    setDraftLost(null);
    setDraftBilled(null);
    setDraftNotOpened(null);
    numberTyped.current = false;
    placeFor.current = "";
    loaded.current = { parties: "", place: "", heads: [] };
    setForm((p) => ({ ...p, customerId: "", invoiceNumber: "", isIGST: false, placeOfSupply: "" }));
    setItems([blankItem()]);
    setSuggestAgain((n) => n + 1);
  };
  const startNextBill = () => {
    // The draft and the challan pieces went into the bill just made: the next bill is a fresh one, with none of the
    // draft's notices (a "changed meanwhile" left up offered to reload a draft that is gone).
    freshBill();
    // An old draft offered on opening is gone with the save: its banner went on over the next bill (review of B-21).
    setDraftOffer(null);
    setOfferTail("");
    setInDrafts(null);
    setSeenOnFile(null);
    // A bill copied with Duplicate stayed in the history entry: a reload opened the copy again, over the next bill's
    // draft (review of B-21). The same page, the same address; nothing is asked or reloaded.
    if (duplicateFrom || fromChallan || draftParam) navigate(location.pathname, { replace: true });
    focusNumber.current = true;
    selectNumber.current = true;
    setShowReview(false);
    setIsSaving(false);
  };

  // This form's copy of the bill with `key` goes: at once while the form is on the page, or holds it still (its request
  // ended after the person moved on, CHECK-2's fixes §3.1); once it has let it go, only while no form has restored it
  // since (DESIGN.md §2.3, DR2-11). The next bill's copy is never touched.
  const dropOwnCopy = (key: string) => {
    const slot = copyId.current;
    const drop = () => { if (readCopy(slot)?.intentKey === key) removeCopy(slot); };
    if (onPage.current || hold.current?.copyId === slot) { drop(); return; }
    void takeCopy(slot).then((release) => { if (release) { drop(); release(); } });
  };

  // Whether a bill on file is for this form's party on this form's date: likely this sale, so its way is the main one (DR2-4).
  const sameParties = (bill: BillOnFile) => bill.customer === String(form.customerId) && bill.date === form.date;
  // The typing as named beside a bill on file: "LOCAL BUYER, 14-09-2026, ₹62,830.00".
  const typingWords = () => {
    const l = live.current;
    return `${l.party || "no buyer"}, ${dayWords(l.form.date)}, ${formatMoney(l.total)}`;
  };

  // A bill met under this form's key, however the page learnt it (an already_booked answer, the look-up after no answer,
  // Check if saved): the one rule (CHECK-2's fixes, DESIGN.md §1, §9b). It holds what this form holds, so the typing is on
  // it: the copy goes, and the bill opens with the words for it (W-1, W-7, W-8). It doesn't, or that can't be shown (its
  // lines unread): nothing is dropped and nothing is booked; the form stays with both records named, Save off for this
  // key, and its copy kept with the bill named. Whose the key was doesn't matter: a request in the air, a draft, two
  // tabs without Web Locks. Answered after the form has gone, or for a key it no longer holds, it is said in a toast.
  // A saved draft's form meets it the same way, at every door (the features' 10.1; CHECK-2's C2-2): its key is on every
  // form opened from the draft, so the bill is never taken for its own. Only the words differ, D4's ("This draft was
  // already made into bill N"), and Create is off with Save draft (`draft` on the trouble).
  const billUnderKey = async (found: BillOnFile, key: string, detail?: string) => {
    let bill = found;
    let read = !!found.lines;
    if (!read) {
      try { bill = await withLines(found); read = true; } catch { /* unread: not known either way */ }
    }
    // An answer for a key this form no longer holds (another bill restored over it since) touches nothing of this
    // form's: that typing's copy keeps its key and sent mark, and the next Add bill looks it up (the code review's CF-7 a).
    if (intentKey.current !== key) return;
    const here = onPage.current;
    if (read && holdsTyping(bill, held.current, numberTyped.current)) {
      dropOwnCopy(key);
      copyEnded.current = true;
      toast({ title: `Bill ${bill.number} is on file`, description: detail || onFileWords(bill) });
      if (here) leave(`/billing/invoice/${bill.id}`);
      return;
    }
    // Bill N may be this form's own first send when a send of it went unanswered here, or a sent copy was restored (DR2-3):
    // not this send, which is what met it.
    const own = unheardHere.current;
    // Its lines couldn't be read: neither said to hold the typing nor not (CF-3). Kept as it is, Save off, and a way to
    // look again; no mark, so the next Add bill looks it up afresh.
    if (read) onFileMark.current = bill;
    const draft = isDraftForm(key);
    if (draft) {
      // The draft went with bill N, and the form stays that draft's, so a closed tab's copy is offered in D4's words.
      // Nothing it sent went unanswered, so nothing it sent booked anything (the review's RF-1): the copy says never sent.
      draftKeyOf.current = key;
      if (!own) sentAt.current = null;
      // A deleted draft's P1 is moot: no Save as a new draft while a bill is under the key (10.2's ruling, FC-8).
      deletedKey.current = null;
    }
    // The copy, with the bill named (`onFile`) when it was read; a draft's form's without the draft gone with bill N.
    const typing = () => copyNow(draft ? { serverDraft: undefined } : {});
    if (here) {
      keepCopy(typing());
      setSaveTrouble({ kind: "underKey", bill, own, unread: !read, draft });
      if (draft) {
        setServerDraft(null);
        setDraftConflict(null);
        setDraftGone(null);
        // On the form, Create off: the review isn't where it is decided (DR2-4).
        setShowReview(false);
      }
      setDirty(true);
      setIsSaving(false);
      setSavingDraft(false);
      return;
    }
    // Off the page: this form still holds its copy (§3.1), so the copy is written before it is let go; if it no longer
    // does, only while no form has restored it since (CF-7 b). Said as it landed (CF-11 d), in D4's words on a draft's
    // form (the features' 10.1).
    const write = () => writeCopy(copyId.current, typing());
    let landed: "device" | "tab" | null = null;
    if (hold.current?.copyId === copyId.current) landed = write();
    else {
      const release = await takeCopy(copyId.current);
      if (release) { landed = write(); release(); }
    }
    const back = landed ? " Add bill offers it back." : "";
    const party = `${bill.party}, ${dayWords(bill.date)}${bill.total !== undefined ? `, ${formatMoney(Number(bill.total))}` : ""}`;
    toast({ title: "Bill not saved", duration: Infinity, variant: "destructive", description: !read
      ? `Bill ${bill.number} is on file under the save key of a ${draft ? "draft" : "bill"} typed in this tab, and couldn't be read just now to compare it with that typing (${typingWords()}).${landed ? " Add bill looks at it again." : ""}`
      : draft
        ? own
          ? `Bill ${bill.number} is on file under the save key of a draft typed in this tab: ${party}. The typing (${typingWords()}) isn't on it.${back}`
          : `This draft was already made into bill ${bill.number}: ${party}. The typing here (${typingWords()}) isn't on it. Nothing was saved.${back}`
        : own
          ? `Bill ${bill.number} is on file under the save key of a bill typed in this tab: ${billWords(bill)}. The typing (${typingWords()}) isn't on it.${back}`
          : `Not saved: ${billWords(bill)} is on file under the save key of a bill typed in this tab, and isn't it: ${typingWords()}. Nothing was saved.${back}` });
  };

  // "It's another sale": a new key, derived from this one so two places choosing it meet again (the features' 10.3), and
  // the review closed, so the bill is booked only by Create and Confirm & Save after it (DR2-4). A number that is bill
  // N's is asked for afresh.
  // On a draft's form (D4) it is the same way, and the form is no longer that draft's: its draft went with bill N, and
  // the new key is the form's own (the features' 10.1, 10.2).
  const saveAsNewBill = () => {
    if (saveTrouble?.kind !== "underKey") return;
    const beside = saveTrouble.bill;
    draftKeyOf.current = null;
    setServerDraft(null);
    intentKey.current = keyBeside(intentKey.current);
    sentAt.current = null;
    sentHolds.current = null;
    unheardHere.current = false;
    unheardAt.current = null;
    refusedAt.current = null;
    onFileMark.current = null;
    newBeside.current = beside;
    if (form.invoiceNumber.trim() === beside.number) {
      numberTyped.current = false;
      setForm((p) => ({ ...p, invoiceNumber: "" }));
      setSuggestAgain((n) => n + 1);
    }
    setSaveTrouble(null);
    setShowReview(false);
    setDirty(true);
    keepCopy(copyNow({ serverDraft: undefined }));
  };

  // Whether a save with no answer became a bill, by its key (W-7; contract §6): it ends in the bill on file, the one rule,
  // or the form back, ready to save. A resend under the same key is as safe; the check needs no write.
  const checkSaved = async (key: string) => {
    setSaveTrouble((t) => (t?.kind === "noAnswer" ? { ...t, checking: true } : t));
    let bill: BillOnFile | null;
    try {
      bill = await lookUpIntent(key);
    } catch {
      if (onPage.current && intentKey.current === key) setSaveTrouble((t) => (t?.kind === "noAnswer" ? { ...t, checking: false } : t));
      return;
    }
    if (!onPage.current || intentKey.current !== key) return;
    if (bill) await billUnderKey(bill, key);
    else setSaveTrouble((t) => (t?.kind === "noAnswer" ? { kind: "notOnFile" } : t));
  };

  // The sale on file under a number the server refused (W-8), for the review's Open: the firm's, that number, in the
  // bill's financial year, as the server's one-number rule has it. Its words name it already, so a failure is quiet.
  const findNumberTaken = async (number: string) => {
    const [y, m] = form.date.split("-").map(Number);
    const { start, end } = fyBounds(m >= 4 ? y : y - 1);
    const params = new URLSearchParams({ invoice_number: number, business_id: form.businessId, type_of_invoice: "outward", start_date: start, end_date: end });
    try {
      const { data } = await api.get(`invoices/?${params.toString()}`);
      const row = (Array.isArray(data) ? data : data?.results)?.[0];
      if (row && onPage.current) setSaveTrouble((t) => (t?.kind === "numberTaken" ? { ...t, existing: billOnFile(row) } : t));
    } catch { /* the words name the bill */ }
  };

  const performSave = async (next = false) => {
    // Guard against rapid double-clicks creating duplicate invoices.
    // setIsSaving is reset only inside the create/update branches below
    // (since they each navigate or set their own error state).
    if (isSaving) return;
    setIsSaving(true);
    setSavingNext(next);
    setDirty(false);

    const selectedBiz = effectiveBusinesses.find(b => String(b.id) === String(form.businessId));
    const selectedCust = localCustomers.find(c => String(c.id) === String(form.customerId));
    // What the create sends, as the bill on file is set against it (heldOf, C3-1). Each line's own name, HSN and rate;
    // heads split in whole paise.
    const sending = billToSend(form, items, total);
    const { invoiceNumber, items: invoiceItems } = sending;

    // Quantize the aggregate once. A raw float sum serializes as
    // 30.299999999999997 for 10.10 + 20.20, which a strict DecimalField rejects
    // outright and which reaches the books as noise when it does not.
    const totalCGST = round2(invoiceItems.reduce((s, it) => s + it.cgst, 0));
    const totalSGST = round2(invoiceItems.reduce((s, it) => s + it.sgst, 0));
    const totalIGST = round2(invoiceItems.reduce((s, it) => s + it.igst, 0));

    // A challan: the bill form's lines, to the challan's own endpoint; then its page.
    if (isChallan) {
      // A new challan's copy as sent, with its key, until its answer (the re-walk's RW-2): a refresh before it comes
      // leaves it for New delivery challan to look up. In this form's own slot, with whose it is and its party (DR2-6):
      // another challan's send never touches it. An edit keeps none; the bill's copy is never the challan's.
      const key = intentKey.current;
      const sentHere = mode === "create";
      // Exactly what is sent, its key in it, is what the challan on file is set against (FS-1).
      const body = challanBody(form, items, challanNote, sentHere ? key : undefined);
      if (sentHere) {
        const kept = writeUserKey(CHALLAN_SLOT + copyId.current, JSON.stringify({ form, items, note: challanNote, numberTyped: challanByNumber(), intentKey: key,
          sentAt: new Date().toISOString(), owner: draftOwner.current, party: selectedCust?.name ?? "" }), draftOwner.current);
        // Storage full: said, and leaving asks while it is sent (CHECK-2's review, FC-3; PR 3's §5 for the bill).
        setChallanUnkept(!kept && signedInHere() === draftOwner.current);
      }
      // A new challan's copy stays held until its create ends and is handled, even if the form goes first (CHECK-2's
      // fixes, DESIGN.md §3.1, DR2-11): New delivery challan in another tab then names it as being sent, not offered.
      const ended = sentHere ? startSend() : () => {};
      try {
        // A new challan's every send carries the form's key, made once per opening (W-8; contract §4): a second send
        // is answered with the challan on file, which opens. An edit sends none. Kept as on its way, by its key, until it
        // ends: a New challan opened meanwhile waits for it (R1-2).
        const saved: AlreadyBooked<DjangoChallan> = mode === "edit" && id
          ? await challansApi.update(Number(id), body) : await whileSending(key, challansApi.create(body));
        // The challan on file is the one first sent (RW-4): one that isn't what this form sends now is another under its
        // key, and nothing is dropped (10.4).
        if (saved.already_booked && challanDiffers(body, saved, { firm: selectedBiz?.name, party: selectedCust?.name }, challanByNumber()).length) {
          challanOnFileHere(challanNamed(saved), key, saved);
          return;
        }
        // On file, as sent: the copy goes, while it is still this challan's.
        if (sentHere) dropChallanCopy(key);
        toast(saved.already_booked
          ? { title: "Challan already saved", description: saved.detail || saved.challan_number }
          : { title: mode === "edit" ? "Challan updated" : "Challan saved", description: `${invoiceNumber} · ${selectedCust?.name || "Customer"}` });
        leave(`/billing/challan/${saved.id}`);
      } catch (err) {
        // No answer in the time limit, or the server's own failure: the challan may be on file, and Create challan again
        // is safe; an edit may have gone in, and Update challan again is the same whole change (review RW-5). A refusal
        // keeps its words: a number on file is named in the server's. It saved nothing, so its copy goes; a lost
        // answer's copy stays (RW-2), and so does a refused one's after a send of its key went unanswered (the scoped
        // review's FV-4, as RV-4 for bills): a throttle's 429 never reached the create, and that send may be on file.
        // Its slot says its send got no answer (CHECK-2's review, FC-13), so another tab names it so, not as being sent.
        // Off the page a refusal leaves the slot, the only copy of the typing, with the server's words, and New delivery
        // challan offers it (FC-4).
        if (sentHere && maybeBooked(err)) {
          unheardHere.current = true;
          markChallanSlot(key, { unheardAt: new Date().toISOString() });
        } else if (sentHere && !unheardHere.current) {
          if (onPage.current) dropChallanCopy(key);
          else markChallanSlot(key, { refused: sourceProblem(err) ?? formatApiError(err, "Could not save the challan.") });
        }
        toast(maybeBooked(err)
          ? mode === "edit"
            ? { title: "Challan may be updated", description: CHALLAN_EDIT_UNHEARD, duration: 12000 }
            : { title: "Challan may be saved", description: CHALLAN_UNHEARD, duration: 12000 }
          : { title: `Challan not saved ${errorTag(err)}`, description: sourceProblem(err) ?? formatApiError(err, "Could not save the challan."), variant: "destructive", duration: 12000 });
        setDirty(true);
        setIsSaving(false);
      } finally {
        ended();
      }
      return;
    }

    if (mode === "create") {
      // A draft under the key is this form's own only when it holds what this form's Save draft sent (the scoped
      // review's FD-1): asked first when the create would say so (`draft_own`), as a lost answer can't tell this form's
      // draft from another place's on a key two places share (K-d, K-n). Not known (offline), it is said as before.
      if (!isPractice && draftSentUnder.current === intentKey.current && !namedDraft.current && !serverDraft) {
        const onKey = await draftsApi.findByKey(intentKey.current).catch(() => undefined);
        // A version-1 draft that doesn't hold it isn't its own; one saved since (version 2+) the server refuses either way,
        // in the "own" words when the mark stands (DR-5).
        if (onKey && onKey.version === 1 && !holdsSent(onKey, draftSentHolds.current)) { draftSentUnder.current = null; draftSentHolds.current = null; }
      }
      // Recorded anyway: the person chose it, on the server's refusal (W-2).
      const beside = besideFields(saveTrouble?.kind === "duplicate");
      const key = beside.intentKey!;
      setSaveTrouble(null);
      // The device copy says the bill was sent, as it was sent (W-1): autosave is off from here, and a copy that outlives
      // the answer is looked up before it is offered back, and keeps its number.
      // Not a practice bill's: it is kept on this device alone, and the bill's copy is never its.
      if (!isPractice) {
        // What its first send under the key holds; a later send of the key keeps it (CHECK-4's C4-1), unless it holds
        // anything else (C4R-4: typed back to the first after another was booked, it isn't what was last sent).
        const holds = holdsKey(form, items, total);
        if (!sentAt.current) sentHolds.current = holds;
        else if (sentHolds.current !== holds) sentHolds.current = null;
        sentAt.current = new Date().toISOString();
        unheardAt.current = null;
        refusedAt.current = null;
        keepCopy(copyNow());
      }
      // A reload of a duplicated bill copied it again, from the history entry, with a new key and the next number. A key
      // handed there outlived its bill: a reload or Back handed it to the next bill, answered with this one (review R1-8).
      // A bill from a challan's pieces, or from a draft opened by a link with no state, likewise: a reload filled the form
      // from the challan or the draft again, under a new key, and never looked its copy up (review RW-2). The plain Add
      // bill it now opens looks the copy written above up by its key, and Restore brings the challan or the draft back.
      const handed = (location.state as { intentKey?: unknown } | null)?.intentKey !== undefined;
      if (duplicateFrom || handed || fromChallan || draftParam) navigate(location.pathname, { replace: true });
      const newId = generateId("inv-");
      // A practice bill goes to this device's store, and nothing to the server; then its print. Its invoice there is the
      // bill as Save sends it, with the names and sums its print reads.
      if (isPractice) {
        const practiceInvoice = {
          ...sending,
          id: newId,
          invoice_date: form.date,
          customerId: form.customerId,
          businessId: form.businessId,
          total,
          customerName: selectedCust?.name || "",
          businessName: selectedBiz?.name || "",
          type: form.type as "OUTWARD" | "INWARD",
          subtotal,
          totalCGST,
          totalSGST,
          totalIGST,
          totalTax,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        if (!selectedBiz || !selectedCust) {
          toast({ title: "Missing fields", description: "Select business and customer.", variant: "destructive" });
          setDirty(true);
          setIsSaving(false);
          return;
        }
        // A new one takes the device's next number now, not the one read when the form opened: from two tabs both were
        // saved under one, the second over the first (R2-F13). One opened with Open keeps its own.
        const number = practiceOpened.current ? practiceNo : nextPracticeNumber();
        const savedAs = practiceNumber(number);
        savePracticeBill({
          number, form: { ...form, invoiceNumber: savedAs }, items,
          invoice: { ...practiceInvoice, invoiceNumber: savedAs, id: `practice-${number}`, roundedOff: roundOff, financialYear: fyOf(form.date) },
          business: practiceFirm(selectedBiz), customer: selectedCust,
        }, draftOwner.current);
        // The sheet goes before the print's page loads: the route waits on its code, and the sheet, at <body>, stayed up
        // and live, so a second tap saved again (R2-F6).
        flushSync(() => setShowReview(false));
        leave(`/billing/practice/${number}/print`);
        return;
      }
      // The draft Create mine named is taken by this send only (`beside`, S5).
      namedDraft.current = null;
      // Its copy stays held until this ends and is handled, even if the form goes first (CHECK-2's fixes, DESIGN.md §3.1).
      const ended = startSend();
      try {
        // Kept as on its way, by its key, until it ends: an Add bill opened meanwhile waits for it (review R1-2).
        // Exactly what the held bill is built from (C3R-2): the form's fields, the key, Record anyway, and what the bill is
        // made from (besideFields): the draft it takes, whether a draft under its key may be this form's own lost Save
        // draft (10.3, S1), and the challan pieces it bills.
        const created = await whileSending(key, createInvoice(billToSend(form, items, total, beside)));
        if (created?.already_booked) {
          // The server had this key's bill already: nothing was made. The one rule decides what it is (DESIGN.md §1), on a
          // draft's form too, in D4's words (the features' 10.1).
          await billUnderKey(billOnFile(created), key, created.detail);
          return;
        }
        // Booked: the copy goes, if it is still this bill's.
        dropOwnCopy(key);
        copyEnded.current = true;
        toast(next ? { title: `Bill ${invoiceNumber} saved` } : { title: "Invoice Created", description: `${invoiceNumber} — ${formatMoney(total)}` });
        // Persist a notification so it's discoverable from the bell after the
        // toast dismisses — handy for audit ("did I save invoice 108 today?").
        pushNotification({
          type: "success",
          title: "Invoice created",
          message: `${invoiceNumber} · ${selectedCust?.name || "Customer"} · ${formatMoney(total)}`,
        });
        const navId = created?.id ? String(created.id) : newId;
        // The person moved on while it saved (W-11): the toast says so, and the next bill stays as it is.
        if (!onPage.current) return;
        if (next) {
          startNextBill();
        } else if (isMobile) {
          // Phone flow: land on the printable bill. A bill dated today opens
          // the native share sheet at once, save → WhatsApp in one motion; a
          // paper bill typed in later doesn't (B-22): it was pushed out too.
          leave(`/billing/invoice/${navId}/print${form.date === todayLocal() ? "?share=1" : ""}`);
        } else {
          leave("/billing/invoice/list");
        }
      } catch (err: any) {
        // A refusal booked nothing: the copy is no longer a sent bill's. No answer, or the server's own failure, may
        // have booked it, and the copy keeps saying so.
        // A refusal after a send that may have booked keeps the copy's sent mark (the root fix's review, RF-2): the bill
        // may be on file under this key, and the next Add bill must ask, not offer it as never sent.
        if (maybeBooked(err)) {
          unheardHere.current = true;
          // Said with the copy, so another tab doesn't call it "being saved" (DR2-8); written now, as this form may be gone.
          unheardAt.current = new Date().toISOString();
          if (!copyEnded.current) keepCopy(copyNow());
        } else {
          // A refusal booked nothing now. After a send that got no answer the bill may still be on file (RF-2), so the copy
          // stays sent, marked refused: another tab names it so, not "being saved" (CHECK-3's C3-6). Written now, as this
          // form may be gone, and so is a copy no longer sent.
          if (!unheardHere.current) { sentAt.current = null; sentHolds.current = null; }
          else refusedAt.current = new Date().toISOString();
          if (!copyEnded.current) keepCopy(copyNow());
        }
        // A purchase for a supplier bill on file (W-2): said as Add Inward Bill says it, and on the review with its one
        // way on. Nothing was booked.
        const refusal = err?.response?.status === 409 && err.response.data?.error === "duplicate" ? err.response.data : null;
        const words: string = refusal?.detail || "An inward bill with this number already exists for this firm.";
        // No answer, within the time limit or at all (W-7), or a lost one, the server's or its proxy's failure (W-8: a 502
        // after the bill was saved): not an error, as the bill may be on file. The review says so and looks it up by its
        // key.
        const unheard = maybeBooked(err);
        const noAnswer = err?.response
          ? `The server's answer was lost (${err.response.status}). The bill may already be saved.`
          : "No answer from the server yet. The bill may already be saved.";
        if (unheard && onPage.current) {
          setSaveTrouble({ kind: "noAnswer", words: noAnswer, checking: true });
          setDirty(true);
          setIsSaving(false);
          void checkSaved(key);
          return;
        }
        // A sale's number another bill has (W-8): the server's words name that bill. On the review, with a way to open
        // it, not "Create Failed".
        const taken = err?.response?.status === 409 && err.response.data?.error === "duplicate_invoice_number";
        if (taken && onPage.current) {
          setSaveTrouble({ kind: "numberTaken", words: formatApiError(err, "This number is another bill's.") });
          void findNumberTaken(invoiceNumber);
          setDirty(true);
          setIsSaving(false);
          return;
        }
        // The draft billed or deleted meanwhile: the form keeps its work, and its key is looked up (P1).
        if (conflictCode(err) === "draft_gone" && onPage.current) {
          void draftIsGone(key, "create");
          setShowReview(false);
          setDirty(true);
          setIsSaving(false);
          return;
        }
        // The draft saved since (S3), or a later save of a draft under the key (DR-5): nothing booked; both records (S5).
        if (conflictCode(err) === "draft_changed" && draftSavedSince(err, "create", key)) {
          setShowReview(false);
          setDirty(true);
          setIsSaving(false);
          return;
        }
        // Unheard after the person moved on: the bill named, as the next bill's copy may have taken its device copy's
        // place, and no Add bill would check it (review R1-3).
        toast(refusal
          ? { title: "Possible duplicate", description: words, variant: "destructive" }
          : unheard
            ? { title: "No answer from the server yet", description: `Bill ${invoiceNumber} may already be saved: look for it in Invoices before typing it again.` }
            // A piece taken meanwhile: the server's words; the form stays as it is.
            : { title: `Create Failed ${errorTag(err)}`, description: sourceProblem(err) ?? formatApiError(err, "Create failed."), variant: "destructive", duration: 12000 });
        // The person moved on (W-11): the toast is all; the copy as sent stays, unless the next bill's is there.
        if (!onPage.current) return;
        if (refusal) {
          const existing = refusal.existing?.id ? { id: String(refusal.existing.id), number: String(refusal.existing.invoice_number ?? "") } : undefined;
          setSaveTrouble({ kind: "duplicate", words, existing });
        }
        setDirty(true);
        setIsSaving(false); // let user retry the submit after a failure
      } finally {
        ended();
      }
    } else if (id) {
      setChangedSince((note) => (note === EDIT_UNHEARD ? null : note));
      try {
        await updateInvoice(id, {
          invoiceNumber,
          invoice_date: form.date,
          customerId: form.customerId,
          customerName: selectedCust?.name || "",
          businessId: form.businessId,
          businessName: selectedBiz?.name || "",
          type: form.type as "OUTWARD" | "INWARD",
          paymentMode: form.paymentMode,
          placeOfSupply: isSale ? form.placeOfSupply : "",
          isIGST: form.isIGST,
          items: invoiceItems,
          subtotal,
          totalCGST,
          totalSGST,
          totalIGST,
          totalTax,
          total,
          updatedAt: new Date().toISOString(),
        }, openedVersion.current);
        toast({ title: "Invoice Updated", description: `${invoiceNumber} — ${formatMoney(total)}` });
        leave(backTo(true));
      } catch (err: any) {
        // Saved since this form opened it (W-5): the server's words stay on the form and the review, with Reload.
        if (err?.response?.status === 409 && err.response.data?.error === "bill_changed") {
          setChangedSince({ words: formatApiError(err), label: "Bill changed since you opened it" });
        } else if (maybeBooked(err)) {
          // The typing stays; a resend after a change that went in gets the 409 above, which says so.
          setChangedSince(EDIT_UNHEARD);
        } else toast({ title: `Update Failed ${errorTag(err)}`, description: formatApiError(err, "Update failed."), variant: "destructive", duration: 12000 });
        setDirty(true);
        setIsSaving(false);
      }
    }
  };

  // The notice for a bill under this key that isn't this one (DESIGN.md §1): above Create on the form, and on the review
  // (the code review's CF-10).
  const underKeyNotice = saveTrouble?.kind === "underKey" ? (
    <BillUnderKeyNotice trouble={saveTrouble} holds={typingWords()} sameParties={sameParties(saveTrouble.bill)}
      differs={underKeyDiffers ?? []} holdsNow={underKeyDiffers?.length === 0}
      onNewBill={saveAsNewBill} onCheck={() => void billUnderKey(saveTrouble.bill, intentKey.current)}
      what={form.type === "INWARD" ? "purchase" : "sale"} tall={isMobile} />
  ) : null;

  // On a phone the form's own notice is at its end, where it showed through the fixed Cancel / Create bar and a tap on
  // its link landed on the bar (CHECK-3's A pw1, pw2): scrolled as it shows so its end, with its ways, is above the bar.
  const phoneNotice = useRef<HTMLDivElement | null>(null);
  // A draft saved since (S5), at the top of the form: brought into view once the review has closed, whatever the screen
  // (CHECK-4's C4-2: on a phone it was 900–1,200 px above, and nothing scrolled to it). "nearest": a notice already in
  // view stays where it is; its margins keep it clear of the sticky header and the phone's bar.
  const conflictNotice = useRef<HTMLDivElement | null>(null);
  const goneNotice = useRef<HTMLDivElement | null>(null);
  // Once per answer, not at every close of the review (the scoped review's FE-3: Go back jumped a phone ~700 px up).
  useEffect(() => {
    if (!bringIntoView || showReview) return;
    (bringIntoView === "conflict" ? conflictNotice : goneNotice).current?.scrollIntoView?.({ block: "nearest" });
    setBringIntoView(null);
  }, [bringIntoView, showReview]);
  // The toast goes with the notice it names: Reload it, Create mine, a new key (FE-1).
  useEffect(() => {
    const said = noticeToast.current;
    if (said && ((said.for === "conflict" && !draftConflict) || (said.for === "gone" && !draftGone))) clearNoticeToast();
  }, [draftConflict, draftGone]);
  useEffect(() => {
    if (isMobile && !showReview && saveTrouble?.kind === "underKey") phoneNotice.current?.scrollIntoView?.({ block: "end" });
  }, [isMobile, showReview, saveTrouble]);

  const changedNote = changedSince && (
    <div role="alert" aria-label={changedSince.label} className="flex items-start gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2.5 text-[12px] text-warning">
      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
      <span className="flex-1">{changedSince.words}</span>
      <button type="button" onClick={reloadBill} className="premium-btn-outline shrink-0 h-9 px-3 text-[12px]">Reload</button>
    </div>
  );

  // Save draft (new bills, editors and admins): the whole form to the server, for anyone in the shop, by this button
  // only, never on a timer. An opened draft is saved over with the version it holds; `over` is Save mine over it's.
  const showSaveDraft = newBill && mayDraft;
  // One intent, one draft (walkthrough W-9; contract §4): a new draft is sent with the bill's own key, so the bill later
  // made from it carries that key; Save draft again after a lost answer kept the draft twice. A draft on file under the
  // key (the create's already_booked) is saved over only at version 1, this form's own lost create; at version 2 or
  // more someone saved it since, and it is S5's choice (the root fix's S4). "Save as a new draft" is only for a draft
  // deleted while open (P1), under a new key.
  // This form's copy written again as the form stands, while it is still `key`'s and this form's: on the page, or held
  // by it while its request ends (DR2-11). Off the page and let go, another form may have restored it since.
  const rewriteOwnCopy = (key: string) => {
    if (intentKey.current !== key || copyEnded.current) return;
    if (onPage.current || hold.current?.copyId === copyId.current) keepCopy(copyNow());
  };
  const saveDraft = async (over?: { id: number; version: number }) => {
    if (isSaving || draftOff) return;
    setIsSaving(true);
    setSavingDraft(true);
    setDirty(false);
    setDraftConflict(null);
    const body = {
      business: form.businessId ? Number(form.businessId) : null,
      customer: form.customerId ? Number(form.customerId) : null,
      label: selectedCustomer?.name || "No party yet",
      invoice_number: numberTyped.current ? form.invoiceNumber.trim() : "",
      invoice_date: form.date || null,
      total: total.toFixed(2),
      data: { form, items, numberTyped: numberTyped.current, ...(challanSource ? { fromChallan: challanSource } : {}) },
    };
    // The device copy's key, as it stands at the press.
    const copyKey = intentKey.current;
    const target = over ?? (serverDraft ? { id: serverDraft.id, version: serverDraft.version } : null);
    // S4's save over its own lost create, under way: refused 404 or draft_gone, it is P1's too (the review's RF-9).
    let savingOver = false;
    // Whether this form sent a Save draft create under the key that got no answer (10.3), as the press began.
    const own = draftSentUnder.current === copyKey;
    // The create is marked this form's own as it is sent, in the form and its device copy, as a bill's create is marked
    // sent (W-1): a refresh before the answer ended the page before any catch, the restored form's Create said the
    // draft wasn't its own (`draft_own` false), and one's own draft was met as someone else's (CHECK-3's C3-5). A heard
    // answer puts the mark back as it was, or clears it once the draft under the key is known.
    const before = draftSentUnder.current;
    const beforeUnheard = draftUnheard.current;
    const beforeHolds = draftSentHolds.current;
    // The earlier press's own create is this form's only while the draft holds what that press sent (FD-1).
    const ownHolds = own ? draftSentHolds.current : null;
    let answered = false;
    // On its way, a create or a save over an opened draft, said with the copy so another tab names it (FD-5).
    draftSending.current = { key: copyKey, at: new Date().toISOString() };
    draftUnheard.current = null;
    if (!target) {
      draftSentUnder.current = copyKey;
      draftSentHolds.current = { customer: String(body.customer ?? ""), date: String(body.invoice_date ?? ""), total: body.total, number: body.invoice_number };
    }
    keepCopy(copyNow());
    // Its copy stays held until this ends and is handled, even if the form goes first (CHECK-2's fixes, DESIGN.md §3.1,
    // DR2-11): Back while "Saving draft…" freed it, and another tab could restore the typing the draft was taking.
    const ended = startSend();
    try {
      // Kept as on its way by its key too, as the create is (FD-5): Add bill in this tab waits for it.
      if (target) await whileSending(copyKey, draftsApi.update(target.id, { ...body, version: target.version }));
      else {
        // Kept as on its way, by its key, until it ends, as a bill's create is (R1-2, DR2-8): Back while "Saving draft…",
        // then Add bill in this tab, waits for it instead of naming the typing as open in another tab.
        const made = await whileSending(copyKey, draftsApi.create({ ...body, intent_key: copyKey }));
        // Answered: the draft under the key is known from here.
        answered = true;
        draftSentUnder.current = null;
        draftSentHolds.current = null;
        draftUnheard.current = null;
        if (made.already_booked) {
          // Saved over only when it is this form's own lost create, at version 1 (S4), and holds what that create sent
          // (FD-1: on a shared key the other place's draft); else S5's words for it (10.3).
          const mine = own && holdsSent(made, ownHolds);
          if (made.version > 1 || !mine) {
            draftSending.current = null;
            setDirty(true);
            setIsSaving(false);
            setSavingDraft(false);
            draftSavedSince({ response: { data: { version: made.version, draft: { id: made.id, version: made.version, label: made.label, customer: made.customer,
              invoice_date: made.invoice_date, total: made.total, updated_by_name: made.updated_by_name || made.created_by_name, updated_at: made.updated_at } } } },
            "draft", copyKey, own && (made.version > 1 || mine));
            // Its copy no longer says it sent that draft (C3-5): the one under the key isn't this form's to take.
            rewriteOwnCopy(copyKey);
            return;
          }
          // Its own create, whose answer was lost: this form is saved over it, with its version, so "Draft saved" is true
          // of what is on the form. If that is refused, the form stays on that draft, with its key.
          setServerDraft({ id: made.id, version: made.version, by: made.updated_by_name || made.created_by_name, at: made.updated_at });
          savingOver = true;
          await draftsApi.update(made.id, { ...body, version: made.version });
        }
      }
      // This bill's device copy goes, while it is still this bill's (W-11), and isn't written back as the form goes: the
      // typing is in the draft (DR2-13 a).
      draftSending.current = null;
      dropOwnCopy(copyKey);
      if (intentKey.current === copyKey) copyEnded.current = true;
      toast({ title: "Draft saved: anyone in the shop can open it from Drafts" });
      leave("/billing/invoice/list?tab=drafts");
    } catch (err) {
      // Ended: nothing of this form's is on its way (FD-5).
      draftSending.current = null;
      // Refused: the create made no draft, so the form and its copy say what they said before it was sent (C3-5).
      // Its copy then says what the form now says: off the page only for a create's own mark (it would take a draft as
      // its own); a free copy's "on its way" is read as unanswered when it is restored (FD-8).
      if (!maybeBooked(err)) {
        if (!target && !answered) {
          draftSentUnder.current = before;
          draftUnheard.current = beforeUnheard;
          draftSentHolds.current = beforeHolds;
          rewriteOwnCopy(copyKey);
        } else if (onPage.current) rewriteOwnCopy(copyKey);
      }
      // A bill is on file under this key (review RW-7): no draft was kept. The one rule (DESIGN.md §1; the features'
      // 10.1): the bill holds the typing, so it opens and this bill's device copy goes; or it doesn't, and both are named,
      // in D4's words on a draft's form. The 409 names the bill's customer and total, and no lines: they are read first.
      const refused = (err as Refusal)?.response?.data;
      const billed = conflictCode(err) === "already_billed" ? (refused?.bill as BillUnderKey | undefined) : undefined;
      if (billed?.id) {
        const bill = billOnFile({ id: billed.id, invoice_number: billed.invoice_number, invoice_date: billed.invoice_date, party_name: billed.party,
          customer: billed.customer, total_amount: billed.total_amount });
        await billUnderKey(bill, copyKey, typeof refused?.detail === "string" ? refused.detail : undefined);
        // Answered for a key the form no longer holds (a draft opened over it meanwhile): that touches nothing of the
        // form's (CF-7 a), but its press has ended.
        if (onPage.current && intentKey.current !== copyKey) {
          setIsSaving(false);
          setSavingDraft(false);
        }
        return;
      }
      setDirty(true);
      setIsSaving(false);
      setSavingDraft(false);
      // Someone else saved it since: both records, Reload it or Save mine over it (S5).
      if (conflictCode(err) === "draft_changed" && draftSavedSince(err, "draft", copyKey, own)) return;
      // Billed or deleted meanwhile: a 404 for the save over it, or the server's draft_gone (I3): its key looked up (P1).
      if ((target || savingOver) && (conflictCode(err) === "draft_gone" || (err as Refusal)?.response?.status === 404)) {
        void draftIsGone(copyKey, "draft");
        return;
      }
      // Unanswered, its create may have made the draft under this key (W-9): this form is that draft's form from here
      // (the review's RF-2), so a bill made from the draft elsewhere is D4's here, and its copy says so.
      // It is the key a draft of its own may be under, kept in the copy as `draftSent` (10.3).
      if (!target && maybeBooked(err) && intentKey.current === copyKey) {
        draftKeyOf.current = copyKey;
        draftSentUnder.current = copyKey;
        // Said with the copy, so another tab doesn't call it "being saved as a draft" (C3-6, A sdb).
        draftUnheard.current = { key: copyKey, at: new Date().toISOString() };
        keepCopy(copyNow({ draftKey: copyKey }));
      } else if (target && maybeBooked(err)) {
        // A save over an opened draft unanswered (FD-5): said so with the copy too.
        if (intentKey.current === copyKey) draftUnheard.current = { key: copyKey, at: new Date().toISOString() };
        if (onPage.current) rewriteOwnCopy(copyKey);
      }
      // No answer in the time limit, or the server's own failure (W-9, W-7): the draft may be on file, and its key makes
      // Save draft again safe (S4). A refusal saved nothing, and keeps its words.
      toast(maybeBooked(err)
        ? { title: "Draft may be saved", description: DRAFT_UNHEARD, duration: 12000 }
        : { title: `Draft not saved ${errorTag(err)}`, description: sourceProblem(err) ?? formatApiError(err, "Could not save the draft."), variant: "destructive", duration: 12000 });
    } finally {
      ended();
    }
  };
  // A draft deleted while open, kept as a new draft (the root fix's P1): the form becomes that draft's form, and its
  // device copy moves with it, nothing left under the old key (DR-9). Its key is the deleted draft's and -d (CHECK-2's
  // fixes, 10.3, F2-3): two forms keeping one deleted draft made it two drafts, one sale twice, neither named; now they
  // meet on one key, and the second's Save draft names the first's (S4's own check), saving over nothing.
  // Not while a bill under the key stops the form (D4, 10.2's ruling; CHECK-2's review, FC-8), nor while a send under
  // the draft's key is unanswered (FC-10).
  const keepAsNewDraft = () => {
    if (isSaving || draftOff || unheardHere.current) return;
    // On its -d already (FC-10), or moved there now.
    if (!deletedKey.current || deletedKey.current.to === deletedKey.current.from) moveToDeletedKey();
    deletedKey.current = null;
    setDraftGone(null);
    keepCopy(copyNow({ serverDraft: undefined }));
    void saveDraft();
  };
  // The Save draft button: after the opened draft was deleted (P1), it keeps the typing as a new draft, as its notice says.
  const pressSaveDraft = () => (draftGone === "deleted" ? keepAsNewDraft() : void saveDraft());
  // A draft another made into a bill or deleted: said as the server says it on Create, not as Django's 404 (re-check).
  const draftLoadWords = (err: unknown, fallback: string) =>
    (err as { response?: { status?: number } })?.response?.status === 404
      ? "This draft is gone: someone made it into a bill or deleted it. Check the bills first."
      : formatApiError(err, fallback);
  // Reload it (S5): the draft as saved since, on the form; the typing here goes, as its words say.
  const reloadDraft = (id = serverDraft?.id) => {
    if (!id) return;
    draftsApi.get(id).then((d) => openDraft(d, () => onPage.current)).catch((err) => {
      toast({ title: "Draft not reloaded", description: draftLoadWords(err, "Could not reload the draft."), variant: "destructive" });
    });
  };
  // Create mine (S5): this form's bill, naming the draft saved since at the version the answer gave, so the server takes
  // it with the bill; Save mine over it: this form saved over that version.
  const createMine = (c: DraftSavedSince) => {
    const named = { id: c.theirs.id, version: c.version, by: c.theirs.updated_by_name, at: c.theirs.updated_at };
    namedDraft.current = named;
    setServerDraft(named);
    draftKeyOf.current = intentKey.current;
    setDraftConflict(null);
    void performSave();
  };
  const saveMineOver = (c: DraftSavedSince) => {
    const named = { id: c.theirs.id, version: c.version, by: c.theirs.updated_by_name, at: c.theirs.updated_at };
    setServerDraft(named);
    draftKeyOf.current = intentKey.current;
    void saveDraft(named);
  };

  // The practice bills on this device: one opens on the form under its own number, prints, or goes.
  const openPractice = (n: number) => {
    const bill = getPracticeBill(n);
    if (!bill) return;
    practiceOpened.current = true;
    setPracticeNo(bill.number);
    setForm({ ...bill.form, invoiceNumber: practiceNumber(bill.number) });
    placeFor.current = `${bill.form.businessId}|${bill.form.customerId}`;
    loaded.current = { parties: placeFor.current, place: bill.form.placeOfSupply || "", heads: [] };
    setItems(bill.items.map((it) => ({ ...it, _key: newItemKey() })));
    const c = bill.customer;
    setFallbackEntities((prev) => ({
      ...prev,
      // A party made in practice is known only from the bill.
      customer: { id: String(c.id), name: c.name, gst_number: c.gst_number || "", state_name: c.state_name || "", address: c.address, pan_number: c.pan_number },
      products: [...prev.products, ...bill.items.map((it) => ({ id: it.productId, name: it.productName, hsn: it.hsn, gstRate: it.gstRate }))],
    }));
    setDirty(false);
  };
  const deletePractice = (n: number) => { deletePracticeBill(n, draftOwner.current); setPracticeBills(listPracticeBills()); };
  const deleteAllPractice = () => { deleteAllPracticeBills(draftOwner.current); setPracticeBills(listPracticeBills()); };

  const title = isChallan ? (mode === "create" ? "New delivery challan" : "Edit delivery challan")
    : isPractice ? "Practice bill" : mode === "create" ? "Create Invoice" : "Edit Invoice";
  const saving = isSaving && !savingDraft;
  const submitText = isPractice ? (saving ? "Saving…" : "Save practice bill")
    : saving ? (mode === "create" ? "Creating…" : "Updating…")
      : isChallan ? (mode === "create" ? "Create challan" : "Update challan") : mode === "create" ? "Create Invoice" : "Update Invoice";
  const phoneSubmitText = isPractice ? submitText : saving ? submitText : mode === "create" ? "Create" : "Update";
  const cancelText = isPractice ? "Leave practice" : "Cancel";
  // The challans in a challan's breadcrumbs; the bills' own otherwise.
  const crumbs = isChallan
    ? [{ label: "Invoices", href: "/billing/invoice/list" }, { label: "Challans", href: "/billing/invoice/list?tab=challans" }, { label: title }]
    : [{ label: "Invoices", href: "/billing/invoice/list" }, { label: isPractice ? title : mode === "create" ? "New Invoice" : "Edit Invoice" }];
  const challanPieces = items.filter((it) => it.challanLineId).length;
  // A challan stopped by another under its key (10.4), on the form and on the review: both named. When the party and the
  // date are challan C's, Open challan C is its only button, and the way to another challan a link under the words
  // (DR2-4), so a habit's press can't make one dispatch two challans; else Save as a new challan is a button beside it.
  const challanStopNotice = challanStop && challanStop.key === intentKey.current && (() => {
    const c = challanStop.onFile;
    const partyOrDate = c.customer !== String(form.customerId) || c.date !== form.date;
    return (
      <FormNotice icon={AlertTriangle} tone="warning" actions={<>
        <Link to={`/billing/challan/${c.id}`} target="_blank" rel="noopener" className="premium-btn-outline !h-9 !px-3 text-[12px]">Open challan {c.number}</Link>
        {partyOrDate && (
          <button type="button" onClick={saveAsNewChallan} disabled={isSaving} className="premium-btn-outline !h-9 !px-3 text-[12px] !border-primary/50 !text-primary">Save as a new challan</button>
        )}
      </>}>
        {challanDiffersNow?.length === 0
          ? `${challanCWords(c)[0].toUpperCase()}${challanCWords(c).slice(1)} is on file under this challan's save key. This form now holds what challan ${c.number} holds: saving it opens challan ${c.number}, and nothing is saved twice.`
          : challanStopWords(c, { party: selectedCustomer?.name ?? "", date: form.date, lines: items.length }, partyOrDate, challanDiffersNow ?? undefined)}
        {!partyOrDate && challanDiffersNow?.length !== 0 && (
          <button type="button" onClick={saveAsNewChallan} disabled={isSaving} className="block mt-1 text-left font-semibold text-primary hover:underline">
            Not challan {c.number}&apos;s goods? Save this as a new challan
          </button>
        )}
      </FormNotice>
    );
  })();

  if (mode === "create" && businesses.length === 0) {
    // Not while the firms load (B-36): on a slow line "Create a Business First" showed until they came.
    if (firmsLoading) {
      return (
        <div role="status" className="flex flex-col items-center justify-center min-h-[60vh] gap-4 p-8">
          <div className="w-8 h-8 rounded-full border-2 border-primary border-t-transparent animate-spin" />
          <p className="text-sm font-medium text-muted-foreground animate-pulse">Loading businesses…</p>
        </div>
      );
    }
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-5 p-8">
        <div className="w-16 h-16 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center">
          <Building2 className="w-8 h-8 text-primary/40" />
        </div>
        <CreateBusinessFirst />
      </div>
    );
  }

  return (
    <div className={cn("space-y-5 animate-fade-in", isMobile ? "p-4 pb-28" : "p-6 lg:p-8 space-y-6")}>
      <Breadcrumbs items={crumbs} />

      {seenOnFile && <BillOnFileNotice words={seenOnFile.words} to={`/billing/invoice/${seenOnFile.bill.id}`} onDismiss={() => setSeenOnFile(null)} />}
      {draftOffer === "differs" && offered.current?.bill && isDraftCopy(offered.current.copy) && (() => {
        // A draft's form's copy, its draft already made into a bill that doesn't hold it (D4 on opening; CHECK-2's C2-7,
        // the features' 10.2): §1's "differs" offer in D4's words, with a way to open the bill. Restore brings D4's notice
        // up with Save off; Save as a new bill there is the way to another sale.
        const { copy, bill } = offered.current;
        return (
          <FormNotice icon={AlertTriangle} tone="warning" actions={<>
            <Link to={`/billing/invoice/${bill.id}`} target="_blank" rel="noopener" className="premium-btn-outline !h-9 !px-3 text-[12px]">Open bill {bill.number}</Link>
            <button type="button" onClick={restoreDraft} className="premium-btn-outline !h-9 !px-3 text-[12px]"><RotateCcw className="w-3 h-3" /> Restore</button>
            <button type="button" onClick={discardDraft} aria-label="Discard" className="premium-btn-ghost !h-9 !px-2"><X className="w-3.5 h-3.5" /></button>
          </>}>
            {[draftDiffersWords(whoOf(copy), copy, bill, effectiveBusinesses.find((b) => String(b.id) === String(copy.form?.businessId ?? ""))?.name), offerTail].filter(Boolean).join(" ")}
          </FormNotice>
        );
      })()}
      {draftOffer && !(draftOffer === "differs" && offered.current?.bill && isDraftCopy(offered.current.copy)) && (inDrafts
        // Its typing is in Drafts (P5): offered as that draft, with a way to open it there.
        ? <FormNotice icon={FileText} actions={<>
            <Link to={`/billing/invoice/add?draft=${inDrafts.id}`} className="premium-btn-outline !h-9 !px-3 text-[12px]">Open the draft</Link>
            <button type="button" onClick={restoreDraft} className="premium-btn-outline !h-9 !px-3 text-[12px]"><RotateCcw className="w-3 h-3" /> Restore</button>
            <button type="button" onClick={discardDraft} aria-label="Discard" className="premium-btn-ghost !h-9 !px-2"><X className="w-3.5 h-3.5" /></button>
          </>}>
            {inDrafts.holds
              // Changed after the lost Save draft (RF-8): both named, so Discard isn't taken on untrue words.
              ? `The draft for ${inDrafts.label}, ${formatMoney(Number(inDrafts.total))}, saved at ${savedAtText(inDrafts.at)}, is in Drafts. This typing holds ${recordWords(localCustomers.find((c) => String(c.id) === inDrafts.holds!.customerId)?.name ?? "", inDrafts.holds.date, inDrafts.holds.total)}.`
              : `This typing is in Drafts: the draft for ${inDrafts.label}, ${formatMoney(Number(inDrafts.total))}, saved at ${savedAtText(inDrafts.at)}.`}{offerTail ? ` ${offerTail}` : ""}
          </FormNotice>
        : offered.current && (
          // Named, with its bill when one is under its key (W-1; C2-10, DESIGN.md §7).
          <DraftRestoreBanner message={[offerWords(draftOffer, whoOf(offered.current.copy), offered.current.copy, offered.current.bill,
            (firmId) => effectiveBusinesses.find((b) => String(b.id) === firmId)?.name), offerTail].filter(Boolean).join(" ")}
            onRestore={restoreDraft} onDiscard={discardDraft}
            // A copy holding only what it sent (CHECK-4's C4-1; billFirst): the bill is the way, and Restore, toward a second
            // bill, a lesser link.
            openBill={draftOffer === "differs" && offered.current.bill && billFirst(offered.current.copy, offered.current.bill)
              ? { to: `/billing/invoice/${offered.current.bill.id}`, number: offered.current.bill.number, what: whatOf(offered.current.copy) } : undefined}
            tall={isMobile} />
        ))}
      {typedElsewhere && (
        // Not offered: another live tab of this browser holds it (DESIGN.md §2.4), and is saving it (§3.1, DR2-8).
        <p role="status" className="text-[12px] text-muted-foreground">
          {typedElsewhere.who}{typedElsewhere.total !== undefined ? `, ${formatMoney(typedElsewhere.total)},` : ""}{" "}
          {typedElsewhere.stopped
            // A form D4 stopped: it isn't saved there, and it isn't to be typed again here, as it may be bill N's sale
            // corrected (CHECK-2's C2-8, the features' 10.2). Its tab has both records and both ways.
            ? typedElsewhere.draft ? `is open in another tab, where it isn't saved: its draft was already made into bill ${typedElsewhere.stopped}. Finish it in that tab.`
              : `is open in another tab, where it isn't saved: bill ${typedElsewhere.stopped} is on file under its save key. Finish it in that tab.`
            : typedElsewhere.saving ? "is being saved in another tab of this browser."
              : typedElsewhere.draftSaving ? "is being saved as a draft in another tab of this browser. Once saved, it is in Drafts."
              : typedElsewhere.draftUnheard ? "is open in another tab, where its Save draft got no answer: finish it there."
              : typedElsewhere.refused ? "is open in another tab, where its save was refused: finish it there."
              : typedElsewhere.unheard ? "is open in another tab, where its save got no answer: finish it there."
                : "is open in another tab of this browser. Once that tab is closed, Add bill offers it here."}
        </p>
      )}
      {oldKept && (
        <p role="status" className="text-[12px] text-muted-foreground">A bill typed before the app was updated is kept on this device, and offered here once it has been left for 10 minutes.</p>
      )}
      {copyWhere === null && (
        <p role="status" className="text-[12px] text-warning">This device&apos;s storage is full: this bill isn&apos;t kept on it if the tab closes or the page reloads.</p>
      )}
      {copyWhere === "tab" && (
        // Kept in this tab's own storage (CHECK-2's C2-5, DESIGN.md §5).
        <p role="status" className="text-[12px] text-warning">This device&apos;s storage is full: this bill is kept in this tab only (a refresh keeps it), not if the tab is closed.</p>
      )}
      {/* §1's notice is above Create on the form, and on the review (the code review's CF-10): underKeyNotice. */}
      {challanOnFile && <BillOnFileNotice words={challanOnFile.words} to={`/billing/challan/${challanOnFile.id}`} onDismiss={() => setChallanOnFile(null)} />}
      {challanOffer && (() => {
        // Named (F1-14), its party once the parties are loaded when its copy didn't keep the name.
        const named = { ...challanOffer, party: challanOffer.party || localCustomers.find((c) => String(c.id) === challanOffer.customerId)?.name || "" };
        const words = `${challanOfferWords(named)}${challanOffer.tail ? ` ${challanOffer.tail}` : ""}`;
        return challanOffer.kind === "differs" && challanOffer.onFile ? (
          // Another challan under its key (10.4): both named, with a way to open the one on file.
          <FormNotice icon={AlertTriangle} tone="warning" actions={<>
            <Link to={`/billing/challan/${challanOffer.onFile.id}`} target="_blank" rel="noopener" className="premium-btn-outline !h-9 !px-3 text-[12px]">Open challan {challanOffer.onFile.number}</Link>
            <button type="button" onClick={restoreChallan} className="premium-btn-outline !h-9 !px-3 text-[12px]"><RotateCcw className="w-3 h-3" /> Restore</button>
            <button type="button" onClick={discardChallan} aria-label="Discard" className="premium-btn-ghost !h-9 !px-2"><X className="w-3.5 h-3.5" /></button>
          </>}>
            {words}
          </FormNotice>
        ) : <DraftRestoreBanner message={words} onRestore={restoreChallan} onDiscard={discardChallan} />;
      })()}
      {challansElsewhere.map((c, i) => {
        // Not offered: another live tab of this browser holds it (P4, DR2-6), its send on its way or ended unheard (FC-13).
        const party = c.party || localCustomers.find((x) => String(x.id) === c.customerId)?.name || "";
        return (
          <p key={i} role="status" className="text-[12px] text-muted-foreground">
            A challan{party ? ` for ${party}` : ""} {c.unheard ? "is open in another tab, where its send got no answer: finish it there." : "is being sent in another tab."}
          </p>
        );
      })}
      {challanUnkept && (
        // Its sent copy not kept: the device's storage is full (CHECK-2's review, FC-3, as C2-5's words for the bill).
        <p role="status" className="text-[12px] text-warning">This device&apos;s storage is full: this challan isn&apos;t kept on it if the tab closes.</p>
      )}
      {changedNote}
      {isPractice && <PracticeBand onPhone={isMobile} />}

      <div className="flex items-center gap-3">
        <div className={cn("rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center", isMobile ? "w-10 h-10" : "w-12 h-12")}>
          <FileText className="w-5 h-5 text-primary" />
        </div>
        <div className="flex-1">
          <h1 className={cn("font-display font-bold text-foreground tracking-tight", isMobile ? "text-lg" : "text-3xl")}>{title}</h1>
          {!isMobile && !isPractice && (
            <p className="text-sm text-muted-foreground mt-0.5">
              {isChallan ? "Goods sent on approval · not a sale" : "Fill in details to generate a GST-compliant invoice"}
            </p>
          )}
        </div>
        {/* Sticky completion indicator in header */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="w-24 h-2 bg-secondary/50 rounded-full overflow-hidden">
            <motion.div initial={{ width: 0 }} animate={{ width: `${completion}%` }} transition={{ duration: 0.6 }}
              className={cn("h-full rounded-full", completion === 100 ? "bg-success" : "bg-primary")} />
          </div>
          <span className={cn("text-[12px] font-bold font-display tabular-nums", completion === 100 ? "text-success" : "text-primary")}>{completion}%</span>
        </div>
      </div>

      {isPractice && (
        <PracticeList bills={practiceBills} onOpen={openPractice} onPrint={(n) => navigate(`/billing/practice/${n}/print`)}
          onDelete={deletePractice} onDeleteAll={deleteAllPractice} />
      )}
      {draftBilled && (
        <FormNotice icon={draftBilled.removed ? CheckCircle2 : AlertTriangle} tone={draftBilled.removed ? "plain" : "warning"} actions={
          <Link to={`/billing/invoice/${draftBilled.bill.id}`} className="premium-btn-outline !h-9 !px-3 text-[12px]">Open bill {draftBilled.bill.number}</Link>
        }>
          {draftBilledWords(draftBilled.bill, draftBilled.removed)}
        </FormNotice>
      )}
      {draftNotOpened !== null && (
        // Not opened over this typing, which the device refused to keep (F1-5): the draft in a tab of its own.
        <FormNotice icon={AlertTriangle} tone="warning" actions={
          <Link to={`/billing/invoice/add?draft=${draftNotOpened}`} target="_blank" rel="noopener" className="premium-btn-outline !h-9 !px-3 text-[12px]">Open the draft</Link>
        }>
          This device&apos;s storage is full: save or discard this bill first, or open the draft in a new tab.
        </FormNotice>
      )}
      {challanStopNotice}
      {serverDraft && (
        <FormNotice icon={FileText}>
          Draft saved by <b className="font-semibold text-foreground">{serverDraft.by || "someone"}</b>{serverDraft.at ? `, ${savedAtText(serverDraft.at)}` : ""}.
          {" "}Create makes the bill and removes the draft.
        </FormNotice>
      )}
      {draftConflict && (
        <div ref={conflictNotice} style={{ scrollMarginTop: "5rem", scrollMarginBottom: "calc(9rem + env(safe-area-inset-bottom, 0px))" }}>
        <FormNotice icon={AlertTriangle} tone="warning" actions={<>
          <button type="button" onClick={() => reloadDraft(draftConflict.theirs.id)} disabled={isSaving} className="premium-btn-outline !h-9 !px-3 text-[12px]">Reload it</button>
          {draftConflict.at === "create"
            ? <button type="button" onClick={() => createMine(draftConflict)} disabled={isSaving} className="premium-btn-outline !h-9 !px-3 text-[12px] !border-primary/50 !text-primary">Create mine</button>
            : <button type="button" onClick={() => saveMineOver(draftConflict)} disabled={isSaving} className="premium-btn-outline !h-9 !px-3 text-[12px] !border-primary/50 !text-primary">Save mine over it</button>}
          {draftConflict.partyOrDate && (
            <Link to={`/billing/invoice/add?draft=${draftConflict.theirs.id}`} target="_blank" rel="noopener" className="premium-btn-outline !h-9 !px-3 text-[12px]">Open draft</Link>
          )}
        </>}>
          <p>{draftSavedSinceWords(draftConflict)}</p>
          <p className="text-muted-foreground mt-0.5">
            {draftSavedSinceWays(draftConflict)}
            {draftConflict.partyOrDate && ` If they are two sales, open ${draftConflict.theirs.updated_by_name || "their"}'s draft (Open draft, new tab) and type this one as a new bill.`}
          </p>
        </FormNotice>
        </div>
      )}
      {draftGone && (
        <div ref={goneNotice} style={{ scrollMarginTop: "5rem", scrollMarginBottom: "calc(9rem + env(safe-area-inset-bottom, 0px))" }}>
        <FormNotice icon={AlertTriangle} tone="warning" actions={draftGone === "unchecked"
          ? <button type="button" onClick={() => void draftIsGone(intentKey.current)} className="premium-btn-outline !h-9 !px-3 text-[12px]">Check again</button>
          : showSaveDraft && (
            <button type="button" onClick={keepAsNewDraft} disabled={isSaving || draftOff || unheardHere.current} className="premium-btn-outline !h-9 !px-3 text-[12px] !border-primary/50 !text-primary">Save as a new draft</button>
          )}>
          {draftGone === "unchecked"
            ? "This draft is gone, and whether it was billed couldn't be checked."
            : "This draft was deleted from Drafts. Save as a new draft keeps your typing."}
        </FormNotice>
        </div>
      )}
      {draftLost && ((draftLost.party && !form.customerId) || (draftLost.firm && !form.businessId)) && (
        <FormNotice icon={AlertTriangle} tone="warning">
          {draftLost.party && draftLost.firm ? "The party and the firm this draft was saved for are no longer on file. Pick them again."
            : draftLost.party ? "The party this draft was saved for is no longer on file. Pick the party again."
              : "The firm this draft was saved for is no longer on file. Pick the firm again."}
        </FormNotice>
      )}
      {challanSource && challanPieces > 0 && (
        <FormNotice icon={PackageCheck}>
          Billing {challanPieces} piece{challanPieces === 1 ? "" : "s"} from challan{" "}
          <Link to={`/billing/challan/${challanSource.challanId}`} className="font-semibold text-foreground hover:text-primary">{challanSource.challanNumber}</Link>
        </FormNotice>
      )}

      {challanSettled ? (
        <div role="alert" className="elevated-card rounded-2xl p-6 flex flex-col items-start gap-3">
          <p className="text-[14px] text-foreground">This challan can't be changed: a piece is billed or came back.</p>
          <Link to={`/billing/challan/${id}`} className="premium-btn-outline text-[13px]">Back to the challan</Link>
        </div>
      ) : billLock ? (
        <div role="alert" className="elevated-card rounded-2xl p-6 flex flex-col items-start gap-3">
          <p className="text-[14px] font-semibold text-foreground">This bill can't be changed.</p>
          <div className="text-[13px] text-muted-foreground leading-relaxed"><BillLock documents={billLock} /></div>
          <Link to={`/billing/invoice/${id}`} className="premium-btn-outline text-[13px]">Back to the bill</Link>
        </div>
      ) : isLoadingInvoice ? (
        <div className="flex flex-col items-center justify-center py-20 space-y-4">
          <div className="w-8 h-8 rounded-full border-2 border-primary border-t-transparent animate-spin" />
          <p className="text-sm font-medium text-muted-foreground animate-pulse">{isChallan ? "Loading the challan…" : "Loading invoice details..."}</p>
        </div>
      ) : (
      <form id="invoice-form" onSubmit={handleSubmit} data-unsaved={dirty || undefined}>
        <div className={cn("grid gap-5", isMobile ? "grid-cols-1" : "grid-cols-1 lg:grid-cols-3")}>
          <div className={cn(isMobile ? "" : "lg:col-span-2", "space-y-5")}>
            {/* Invoice Details */}
            <div className="elevated-card rounded-2xl p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Info className="w-4 h-4 text-primary" />
                <h2 className="text-[13px] font-display font-semibold text-foreground">{isChallan ? "Challan Details" : "Invoice Details"}</h2>
              </div>
              <div className={cn("grid gap-4", isMobile ? "grid-cols-1" : "grid-cols-2")}>
                <div className="space-y-1.5">
                  <label htmlFor="invoice-business" className="text-[11px] font-semibold text-foreground uppercase tracking-wider flex items-center gap-1"><Building2 className="w-3 h-3 text-muted-foreground" /> Business<span className="text-destructive">*</span></label>
                  <SearchableSelect
                    id="invoice-business"
                    label="Business"
                    value={form.businessId}
                    onChange={(val) => set("businessId", val)}
                    options={effectiveBusinesses.map((b) => ({ value: String(b.id), label: b.name, sublabel: b.gst_number }))}
                    placeholder="Search Business"
                  />
                  {selectedBusiness && <p className="text-[10px] text-muted-foreground font-mono">{selectedBusiness.gst_number}</p>}
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="invoice-customer" className="text-[11px] font-semibold text-foreground uppercase tracking-wider flex items-center gap-1"><User className="w-3 h-3 text-muted-foreground" /> Customer<span className="text-destructive">*</span></label>
                  <SearchableSelect
                    id="invoice-customer"
                    label="Customer"
                    value={form.customerId}
                    onChange={(val) => set("customerId", val)}
                    options={localCustomers.map((c) => ({ value: String(c.id), label: c.name, sublabel: c.gst_number ?? undefined, keywords: c.mobile_number ?? undefined }))}
                    onSearch={searchCustomers}
                    emptyText={{ idle: undefined, searching: "Searching all customers…",
                      failed: "Couldn't search all customers. Check the connection and type again." }[customerSearchState]}
                    placeholder="Search Customer"
                  />
                  <div className="flex items-center gap-2 mt-1">
                    {selectedCustomer && <p className="text-[10px] text-muted-foreground font-mono flex-1">{selectedCustomer.gst_number}</p>}
                    <button type="button" onClick={() => setShowQuickCustomer(true)} className="text-[11px] text-primary hover:underline font-semibold flex items-center gap-1 shrink-0"><UserPlus className="w-3 h-3" /> New</button>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="invoice-number" className="text-[11px] font-semibold text-foreground uppercase tracking-wider">{isChallan ? "Challan no." : isPractice ? "Bill no." : "Invoice Number"}</label>
                  {/* A practice bill's is fixed: the next on this device. */}
                  {isPractice ? (
                    <input id="invoice-number" type="text" value={form.invoiceNumber} readOnly className="premium-input font-mono text-warning" />
                  ) : (
                    <input id="invoice-number" type="text" value={form.invoiceNumber} placeholder={form.type === "INWARD" ? "The supplier's bill number" : undefined} onChange={(e) => { numberTyped.current = e.target.value.trim() !== ""; challanNumberSuggested.current = false; set("invoiceNumber", e.target.value); }} className={cn("premium-input", warnings.invoiceNumber && "border-amber-500")} />
                  )}
                  {warnings.invoiceNumber && <p className="text-[10px] text-amber-500 flex items-center gap-1"><AlertTriangle className="w-3 h-3" />{warnings.invoiceNumber}</p>}
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="invoice-date" className="text-[11px] font-semibold text-foreground uppercase tracking-wider">Date</label>
                  <input id="invoice-date" type="date" value={form.date} onChange={(e) => set("date", e.target.value)} className={cn("premium-input", warnings.date && "border-amber-500")} />
                  {warnings.date && <p className="text-[10px] text-amber-500 flex items-center gap-1"><AlertTriangle className="w-3 h-3" />{warnings.date}</p>}
                </div>
                {/* No Type box on an Easy sale (B-33): an Easy bill is a sale, purchases are kept on Inward Bills.
                    Expert keeps it, and a purchase opened in Easy mode still shows it is one, set to Outward or not.
                    So does a sale set to Inward in Expert when the switch goes to Easy on the open form, so it can be
                    set back (review "wave", W5). */}
                {/* A challan is always a sale, and a practice bill practises one. */}
                {isBill && !(isEasy && openedType.current === "OUTWARD" && form.type === "OUTWARD") && (
                  <div className="space-y-1.5">
                    <label htmlFor="invoice-type" className="text-[11px] font-semibold text-foreground uppercase tracking-wider">Type</label>
                    <select id="invoice-type" value={form.type} onChange={(e) => set("type", e.target.value)} className="premium-select w-full">
                      <option value="OUTWARD">Outward (Sales)</option>
                      <option value="INWARD">Inward (Purchase)</option>
                    </select>
                  </div>
                )}
                {lockedPeriodForDate && (
                  <div className="sm:col-span-2 flex items-start gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2.5 text-[12px] text-warning">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      <b>{String(lockedPeriodForDate.month).padStart(2, "0")}/{lockedPeriodForDate.year} is filed &amp; locked</b> for this business — saving into it will be refused. Pick another date, or unlock the month on the GST page (audit-logged).
                    </span>
                  </div>
                )}
                {/* No payment on a challan: nothing is paid for goods on approval. Its note says how it went. */}
                {isChallan && (
                  <div className="space-y-1.5">
                    <label htmlFor="challan-note" className="text-[11px] font-semibold text-foreground uppercase tracking-wider">Note (courier, AWB)</label>
                    <input id="challan-note" value={challanNote} maxLength={255} placeholder="e.g. courier, AWB 7741 2208"
                      onChange={(e) => { setChallanNote(e.target.value); setDirty(true); }} className="premium-input w-full" />
                  </div>
                )}
                {!isChallan && (
                  <div className="space-y-1.5">
                    <label htmlFor="invoice-payment" className="text-[11px] font-semibold text-foreground uppercase tracking-wider">Payment</label>
                    <select id="invoice-payment" value={form.paymentMode} onChange={(e) => set("paymentMode", e.target.value)} className="premium-select w-full">
                      <option value="">— Not recorded</option>
                      {PAYMENT_MODES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </div>
                )}
                {/* The place of supply decides the heads, as on the server (B-05). "Adjust" changed the review here while
                    the server saved the heads its own rule gave. */}
                {placeChoice ? (
                  <fieldset className="sm:col-span-2 min-w-0 space-y-2.5">
                    <legend className="text-[11px] font-semibold text-foreground uppercase tracking-wider mb-2">Place of supply</legend>
                    <div className="flex flex-wrap gap-2">
                      {([["At the counter", firmCode], ["Sent to the buyer", sentCode]] as const).map(([label, code]) => {
                        const chosen = form.placeOfSupply === code;
                        return (
                          <label key={label} className={cn(
                            "flex items-center gap-2 min-h-11 px-3.5 rounded-xl border text-[13px] cursor-pointer transition-colors",
                            "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary/60",
                            chosen ? "border-primary bg-primary/10 font-semibold text-foreground" : "border-border text-muted-foreground hover:text-foreground",
                          )}>
                            <input type="radio" name="place-of-supply" checked={chosen} onChange={() => set("placeOfSupply", code)} className="accent-primary" />
                            {label} · {placeLabel(code)}
                          </label>
                        );
                      })}
                    </div>
                    <div className="flex items-center gap-2.5 flex-wrap" aria-live="polite">
                      {gstBadge}
                      {form.placeOfSupply === firmCode && (
                        <span className="text-[12px] text-muted-foreground">
                          {hasGstin(selectedCustomer?.gst_number) && buyerCode !== firmCode
                            // The dealer's credit would be refused: the place isn't their State.
                            ? "A registered buyer from another State can't claim CGST + SGST charged here."
                            : "Goods handed over here are taxed in the shop's State."}
                        </span>
                      )}
                    </div>
                  </fieldset>
                ) : (
                  <div className={cn("space-y-1.5", unreadState && "sm:col-span-2")}>
                    <span className="block text-[11px] font-semibold text-foreground uppercase tracking-wider">{isSale && form.placeOfSupply ? "Place of supply" : "GST Type"}</span>
                    <div className="flex items-center gap-2.5 h-10 flex-wrap" aria-live="polite">
                      {gstBadge}
                      {isSale && form.placeOfSupply && <span className="text-[13px] text-foreground">{placeLabel(form.placeOfSupply)}</span>}
                    </div>
                    {unreadState && selectedCustomer && (
                      <p className="text-[12px] text-muted-foreground">
                        "Sent to the buyer" isn't offered: this customer's State, "{unreadState}", isn't one the app knows, so
                        the bill is taxed in the shop's State.{" "}
                        <Link to={`/billing/customer/edit/${selectedCustomer.id}`} target="_blank" rel="noopener" className="font-semibold text-primary hover:underline">
                          Correct their State
                        </Link>{" "}
                        in a new tab; this bill reads it again when you come back.
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Line Items */}
            <div className="elevated-card rounded-2xl">
              <div className="flex items-center justify-between px-5 py-3 border-b border-border/50">
                <div className="flex items-center gap-2">
                  <Package className="w-4 h-4 text-chart-3" />
                  <h2 className="text-[13px] font-display font-semibold text-foreground">Items ({items.length})</h2>
                </div>
                <div className="flex items-center gap-2">
                  {/* A practice bill makes no product: the shop's are read as usual. */}
                  {!isPractice && <button type="button" onClick={() => setShowQuickProduct(true)} className="text-[12px] text-chart-3 hover:underline font-semibold flex items-center gap-1"><Plus className="w-3 h-3" /> Product</button>}
                  <button type="button" onClick={addItem} className="text-[12px] text-primary hover:underline font-semibold flex items-center gap-1"><Plus className="w-3 h-3" /> Item</button>
                </div>
              </div>

              {isMobile ? (
                <div className="divide-y divide-border/30">
                  {items.map((item, i) => {
                    const { amount, tax, gstRate } = calcItem(item);
                    return (
                      <div key={item._key} className="p-4 space-y-3">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] text-muted-foreground font-mono">#{i + 1}</span>
                          <button type="button" onClick={() => removeItem(i)} disabled={items.length === 1} aria-label={`Remove line ${i + 1}`} className="p-1 rounded text-muted-foreground hover:text-destructive disabled:opacity-30"><Trash2 className="w-3.5 h-3.5" /></button>
                        </div>
                        <SearchableSelect
                          label={`Product, line ${i + 1}`}
                          value={item.productId}
                          onChange={(val) => handleProductChange(i, val)}
                          options={localProducts.map((p) => ({ value: String(p.id), label: p.name, sublabel: p.hsn }))}
                          placeholder="Search Product"
                        />
                        {/* A narrow Unit box, so Qty and Rate share the rest, padded 8 px: 1234.567 fits at 320 px (D-08). */}
                        <div className="grid grid-cols-[minmax(0,1fr)_4.5rem_minmax(0,1fr)] gap-2">
                          <div><label className="text-[10px] text-muted-foreground uppercase">Qty</label><input type="text" inputMode="decimal" aria-label={`Quantity, line ${i + 1}`} aria-invalid={!!figureProblem(item.qty)} placeholder="1" value={item.qty} onChange={(e) => typeFigure(i, "qty", e.target.value)} className={cn("premium-input h-11 w-full px-2 text-center tabular-nums", figureProblem(item.qty) && "border-destructive/60")} /></div>
                          <div><label className="text-[10px] text-muted-foreground uppercase">Unit</label><select aria-label={`Unit, line ${i + 1}`} value={item.unit} onChange={(e) => updateItem(i, "unit", e.target.value)} className="premium-select h-11 w-full px-2.5 text-[11px]">{itemUnits.map((u) => <option key={u} value={u}>{u}</option>)}</select></div>
                          <div><label className="text-[10px] text-muted-foreground uppercase">Rate (₹)</label><input type="text" inputMode="decimal" aria-label={`Rate, line ${i + 1}`} aria-invalid={!!figureProblem(item.rate)} placeholder="0.00" value={item.rate} onChange={(e) => typeFigure(i, "rate", e.target.value)} className={cn("premium-input h-11 w-full px-2 tabular-nums", figureProblem(item.rate) && "border-destructive/60")} /></div>
                        </div>
                        {/* The calculator, absorbed: the exact math, live, before saving. */}
                        {lineQty(item) > 0 && lineRate(item) > 0 && (
                          <p className="text-[11px] text-muted-foreground tabular-nums">
                            {lineQty(item)} {item.unit} × {formatRate(lineRate(item))} = <span className="text-foreground font-medium">{formatMoney(amount)}</span>
                            {gstRate > 0 && <> · +{gstRate}% GST = <span className="text-foreground font-semibold">{formatMoney(amount + tax)}</span></>}
                          </p>
                        )}
                        <div className="flex items-center justify-between text-[12px]">
                          <span className="text-muted-foreground">GST: {gstRate}% · Tax: {formatMoney(tax)}</span>
                          <span className="font-bold text-foreground">{formatMoney(amount)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="overflow-visible">
                  <table className="table-premium block" style={{ width: "100%" }}>
                    <thead className="block"><tr className={cn(LINE_GRID, "gap-y-1.5 py-2.5 text-left")}>{["#", "Product", "GST%", "Qty", "Unit", "Rate (₹/unit)", "Amount", "Tax", ""].map((h) => <th key={h} className={lineCell(h)}>{h}</th>)}</tr></thead>
                    <tbody className="block">
                      {items.map((item, i) => {
                        const { amount, tax, gstRate } = calcItem(item);
                        return (
                          <motion.tr key={item._key} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.05 }} className={cn(LINE_GRID, "gap-y-2 py-3")}>
                            <td className={cn("text-muted-foreground font-mono text-[12px]", lineCell("#"))}>{i + 1}</td>
                            <td className={lineCell("Product")}><SearchableSelect label={`Product, line ${i + 1}`} value={item.productId} onChange={(val) => handleProductChange(i, val)} options={localProducts.map((p) => ({ value: String(p.id), label: p.name, sublabel: p.hsn }))} placeholder="Search Product" triggerClassName="h-9" /></td>
                            <td className={lineCell("GST%")}><span className="premium-badge bg-success/12 text-success">{gstRate}%</span></td>
                            <td className={lineCell("Qty")}><input type="text" inputMode="decimal" aria-label={`Quantity, line ${i + 1}`} aria-invalid={!!figureProblem(item.qty)} placeholder="1" value={item.qty} onChange={(e) => typeFigure(i, "qty", e.target.value)} className={cn("premium-input h-9 w-full px-2 text-center tabular-nums", figureProblem(item.qty) && "border-destructive/60")} /></td>
                            <td className={lineCell("Unit")}><select aria-label={`Unit, line ${i + 1}`} value={item.unit} onChange={(e) => updateItem(i, "unit", e.target.value)} className="premium-select h-9 w-full text-[12px] px-2">{itemUnits.map((u) => <option key={u} value={u}>{u}</option>)}</select></td>
                            <td className={lineCell("Rate (₹/unit)")}><input type="text" inputMode="decimal" aria-label={`Rate, line ${i + 1}`} aria-invalid={!!figureProblem(item.rate)} placeholder="0.00" value={item.rate} onChange={(e) => typeFigure(i, "rate", e.target.value)} className={cn("premium-input h-9 w-full px-2 tabular-nums", figureProblem(item.rate) && "border-destructive/60")} /></td>
                            <td className={cn("font-bold text-foreground whitespace-nowrap", lineCell("Amount"))}>{formatMoney(amount)}</td>
                            <td className={cn("text-muted-foreground whitespace-nowrap text-[12px]", lineCell("Tax"))}>{formatMoney(tax)}</td>
                            <td className={lineCell("")}><button type="button" onClick={() => removeItem(i)} disabled={items.length === 1} aria-label={`Remove line ${i + 1}`} className="p-1.5 rounded-lg text-muted-foreground hover:text-destructive disabled:opacity-30"><Trash2 className="w-4 h-4" /></button></td>
                          </motion.tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="px-5 py-2 border-t border-border/30">
                {figureProblems.map((problem) => (
                  <p key={problem} role="alert" className="text-[11px] text-destructive flex items-center gap-1 mb-1.5"><AlertTriangle className="w-3 h-3 shrink-0" /> {problem}</p>
                ))}
                <button type="button" onClick={addItem} className="text-[12px] text-primary hover:underline font-medium flex items-center gap-1"><Plus className="w-3 h-3" /> Add item</button>
              </div>
            </div>
          </div>

          {/* Sidebar */}
          <div className="space-y-4">
            {/* Completion */}
            <div className="elevated-card rounded-2xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">Completion</h3>
                <span className={cn("text-[13px] font-bold font-display", completion === 100 ? "text-success" : "text-primary")}>{completion}%</span>
              </div>
              <div className="w-full h-2 bg-secondary/50 rounded-full overflow-hidden">
                <motion.div initial={{ width: 0 }} animate={{ width: `${completion}%` }} transition={{ duration: 0.6 }}
                  className={cn("h-full rounded-full", completion === 100 ? "bg-success" : "bg-primary")} />
              </div>
              {completion === 100 && <p className="text-[11px] text-success flex items-center gap-1"><CheckCircle2 className="w-3 h-3" /> Ready</p>}
            </div>

            {/* Summary */}
            <div className="elevated-card rounded-2xl p-5 space-y-3">
              <div className="flex items-center gap-2"><Calculator className="w-4 h-4 text-primary" /><h3 className="text-[13px] font-display font-semibold text-foreground">Summary</h3></div>
              <div className="space-y-2 text-[13px]">
                {items.map((item) => {
                  if (!item.qty && !item.rate && !item.productName) return null;
                  return (
                    <div key={item._key} className="space-y-1.5 pb-2 border-b border-border/30">
                      {item.productName && <div className="text-[12px] font-medium text-foreground truncate" title={item.productName}>{item.productName}</div>}
                      <div className="flex justify-between"><span className="text-muted-foreground">Qty</span><span className="text-foreground">{lineQty(item)} {item.unit}</span></div>
                      <div className="flex justify-between"><span className="text-muted-foreground">Rate</span><span className="text-foreground">{formatRate(lineRate(item))}/{item.unit}</span></div>
                    </div>
                  );
                })}
                <div className="flex justify-between"><span className="text-muted-foreground">Subtotal</span><span className="text-foreground">{formatMoney(subtotal)}</span></div>
                {form.isIGST ? (
                  <div className="flex justify-between"><span className="text-muted-foreground">IGST</span><span>{formatMoney(totalTax)}</span></div>
                ) : (
                  <><div className="flex justify-between"><span className="text-muted-foreground">CGST</span><span>{formatMoney(viewCGST)}</span></div><div className="flex justify-between"><span className="text-muted-foreground">SGST</span><span>{formatMoney(viewSGST)}</span></div></>
                )}
                {roundOff !== 0 && (
                  <div className="flex justify-between"><span className="text-muted-foreground">{roundOffLabel(roundOff)}</span><span>{formatRoundOff(roundOff)}</span></div>
                )}
                <div className="border-t border-border/50 pt-3 flex justify-between font-bold">
                  <span className="text-foreground">Grand Total</span>
                  <span className="text-primary text-lg font-display">{formatMoney(total)}</span>
                </div>
              </div>
            </div>

            <div aria-live="polite">
              <TaxWarningList warnings={taxNotes} />
            </div>

            {/* Actions - desktop only */}
            {!isMobile && (
              <div className="elevated-card rounded-2xl p-5 space-y-3">
                {!showReview && underKeyNotice}
                <button type="submit" disabled={isSaving || saveOff} className={cn("premium-btn-primary w-full disabled:opacity-50 disabled:cursor-not-allowed", isPractice && "!bg-warning !text-warning-foreground")}>
                  <Save className="w-4 h-4" />
                  {submitText}
                </button>
                {showSaveDraft && (
                  <button type="button" disabled={isSaving || draftOff} onClick={pressSaveDraft} className="premium-btn-outline w-full !border-primary/50 bg-primary/[0.08] !text-primary !font-semibold disabled:opacity-50">
                    <FileText className="w-4 h-4" /> {savingDraft ? "Saving draft…" : "Save draft"}
                  </button>
                )}
                <button type="button" disabled={isSaving} onClick={() => navigate(backTo())} className="premium-btn-ghost w-full disabled:opacity-50"><X className="w-4 h-4" /> {cancelText}</button>
                {showSaveDraft && <p className="text-[12px] leading-relaxed text-muted-foreground">Save draft keeps the whole form on the server for anyone in the shop. Nothing saves on its own.</p>}
                {isPractice && <p className="text-[12px] leading-relaxed text-muted-foreground">Saving opens its print, marked PRACTICE on every page. Print and PDF only: no WhatsApp or Share.</p>}
              </div>
            )}
          </div>
        </div>

        {/* Mobile fixed bottom actions, at <body>: the page root animates in
            with a transform, which made it the bar's containing block (UX4).
            The submit button joins the form by id from there. Just above the tab bar, as PR 3's save bars: at
            bottom-16 the buttons' lower edge sat 2 px under it, the inset's padding replacing py-3's. */}
        {/* On a phone, at the form's end, just above the bar's Create (CF-10). */}
        {/* Its end, with its ways, above the bar and the tab bar (the scoped review's C3S-4): a margin isn't drawn. */}
        {isMobile && !showReview && underKeyNotice && (
          <div ref={phoneNotice} style={{ scrollMarginBottom: "calc(9rem + env(safe-area-inset-bottom, 0px))" }}>{underKeyNotice}</div>
        )}
        {isMobile && createPortal(
          <div className="fixed above-tab-bar left-0 right-0 z-40 bg-card/95 backdrop-blur-md border-t border-border/50 px-4 py-3">
            <div className="flex items-center gap-2">
              {/* Practice's two longer words fit a 360 px phone without their icons. */}
              <button type="button" disabled={isSaving} onClick={() => navigate(backTo())} className={cn("premium-btn-ghost flex-1 h-10 text-[13px] disabled:opacity-50", isPractice && "!px-3")}>{!isPractice && <X className="w-4 h-4" />} {cancelText}</button>
              {showSaveDraft && (
                <button type="button" disabled={isSaving || draftOff} onClick={pressSaveDraft} className="premium-btn-outline flex-1 h-10 text-[13px] !border-primary/50 !text-primary disabled:opacity-50">
                  {savingDraft ? "Saving…" : "Save draft"}
                </button>
              )}
              <button type="submit" form="invoice-form" disabled={isSaving || saveOff} className={cn("premium-btn-primary flex-1 h-10 text-[13px] disabled:opacity-50 disabled:cursor-not-allowed", isPractice && "!px-3 !bg-warning !text-warning-foreground")}>
                {!isPractice && <Save className="w-4 h-4" />} {phoneSubmitText}
              </button>
            </div>
          </div>,
          document.body,
        )}
      </form>
      )}

      <QuickCustomerModal open={showQuickCustomer} onClose={() => setShowQuickCustomer(false)} businessIds={businesses.map((b) => b.id)} local={isPractice}
        onCreated={(newCust) => {
          // The modal creates through its own useCustomers() instance, so this
          // form's list has never heard of the new party: selectedCustomer
          // stayed undefined, the auto-IGST effect bailed, and the customer
          // did not even appear in the picker. Seed the fallback list here.
          setFallbackEntities((prev) => ({
            ...prev,
            customer: {
              id: String(newCust.id),
              name: newCust.name,
              gst_number: newCust.gst || "",
              state_name: newCust.state || "",
              address: newCust.address,
              pan_number: newCust.pan,
            },
          }));
          set("customerId", String(newCust.id));
          setShowQuickCustomer(false);
        }} />
      <QuickProductModal open={showQuickProduct} onClose={() => setShowQuickProduct(false)}
        onCreated={(newProd) => {
          const product = { id: String(newProd.id), name: newProd.name, hsn: newProd.hsn || "", gstRate: newProd.gstRate || 0 };
          setFallbackEntities((prev) => ({ ...prev, products: [...prev.products, product] }));
          // On the line waiting for a product, or a line of its own, as New puts a new party on the bill (W-21): it was
          // made and left off the bill.
          setItems((lines) => {
            const waiting = lines.findIndex((it) => !it.productId);
            return waiting < 0 ? [...lines, withProduct(blankItem(), product)]
              : lines.map((it, i) => (i === waiting ? withProduct(it, product) : it));
          });
          setDirty(true);
          setShowQuickProduct(false);
        }} />

      {(!popUpOpen || askOverReview) && <UnsavedChangesDialog blocker={blocker} words={leaveWords} above={popUpOpen} />}

      {/* ── Review before save: every figure eyeballed once, then committed.
             Portaled + opaque per the overlay rules; Escape goes back. ── */}
      {showReview && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={isChallan ? "Review challan before saving" : "Review invoice before saving"}
          className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-4"
          // Not the second click of the double-click on Create that opened it, which lands here (W-20).
          onClick={(e) => !isSaving && e.detail < 2 && setShowReview(false)}
        >
          <div
            ref={reviewRef}
            className="bg-card border border-border/60 w-full sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-border/40 flex items-center justify-between">
              <div>
                <h2 className="text-[15px] font-display font-bold">{isChallan ? "Review challan" : <>Review &amp; confirm</>}</h2>
                {/* The kind of bill first: a purchase set to Outward is saved as a sale (review of B-33, M2). */}
                <p className="text-[11px] text-muted-foreground">
                  {isChallan ? "Challan" : isSale ? "Sale" : "Purchase"} · {form.invoiceNumber} · {selectedCustomer?.name || "Customer"} · {selectedBusiness?.name || ""}
                </p>
              </div>
              <button onClick={() => setShowReview(false)} disabled={isSaving} aria-label="Go back" className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary/50"><X className="w-4 h-4" /></button>
            </div>

            {isChallan && (
              <p className="mx-5 mt-3 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-[12px] text-foreground">
                Not a bill: nothing here is in the returns or the sales figures until it is billed.
              </p>
            )}
            <div className="px-5 py-3 space-y-2">
              {items.map((it, i) => {
                const { amount, tax, gstRate } = calcItem(it);
                return (
                  <div key={i} className="py-2 border-b border-border/20 last:border-b-0">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[13px] font-medium truncate" title={it.productName}>{it.productName || "Item"}</span>
                      <span className="text-[13px] font-semibold tabular-nums whitespace-nowrap">{formatMoney(amount + tax)}</span>
                    </div>
                    <p className="text-[11px] text-muted-foreground tabular-nums">
                      {lineQty(it)} {it.unit} × {formatRate(lineRate(it))} = {formatMoney(amount)} · +{gstRate}% GST {formatMoney(tax)}
                    </p>
                  </div>
                );
              })}
            </div>

            <div className="px-5 py-3 bg-secondary/20 space-y-1.5 text-[13px] tabular-nums">
              <div className="flex justify-between"><span className="text-muted-foreground">Date</span><span>{form.date ? formatDate(form.date) : "—"}</span></div>
              {!isChallan && <div className="flex justify-between"><span className="text-muted-foreground">Payment</span><span>{PAYMENT_MODES.find(([value]) => value === form.paymentMode)?.[1] ?? "Not recorded"}</span></div>}
              {isSale && form.placeOfSupply && (
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Place of supply</span>
                  <span className="text-right">{placeLabel(form.placeOfSupply)}{placeChoice ? (form.placeOfSupply === firmCode ? " · at the counter" : " · sent to the buyer") : ""}</span>
                </div>
              )}
              <div className="flex justify-between"><span className="text-muted-foreground">Taxable value</span><span>{formatMoney(subtotal)}</span></div>
              {form.isIGST ? (
                <div className="flex justify-between"><span className="text-muted-foreground">IGST</span><span>{formatMoney(totalTax)}</span></div>
              ) : (
                <>
                  <div className="flex justify-between"><span className="text-muted-foreground">CGST</span><span>{formatMoney(viewCGST)}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">SGST</span><span>{formatMoney(viewSGST)}</span></div>
                </>
              )}
              {roundOff !== 0 && (
                <div className="flex justify-between"><span className="text-muted-foreground">{roundOffLabel(roundOff)}</span><span>{formatRoundOff(roundOff)}</span></div>
              )}
              <div className="flex justify-between items-baseline pt-2 border-t border-border/40">
                <span className="font-semibold">Grand Total</span>
                <span className="text-xl font-display font-bold text-primary">{formatMoney(total)}</span>
              </div>
            </div>

            {taxNotes.length > 0 && <div className="px-5 pt-4"><TaxWarningList warnings={taxNotes} /></div>}
            {changedNote && <div className="px-5 pt-4">{changedNote}</div>}
            {challanStopNotice && <div className="px-5 pt-4">{challanStopNotice}</div>}

            {/* The number box's amber line, before Confirm (W-2): a purchase's third copy was booked with it ignored. */}
            {warnings.invoiceNumber && !saveTrouble && (
              <p role="note" className="mx-5 mt-4 text-[12px] text-amber-500 flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />{warnings.invoiceNumber}
              </p>
            )}
            {saveTrouble?.kind === "underKey" && (
              <div className="mx-5 mt-4">{underKeyNotice}</div>
            )}
            {/* Said where the person is looking while the save is out (the scoped review's C3S-2): a phone's browser
                asks nothing as a tab is swiped away. */}
            {askOverReview && (
              <p role="status" className="mx-5 mt-4 text-[12px] text-warning">
                {copyWhere === "tab" ? "Keep this tab open until it is saved: this device's storage is full, and the bill is kept in this tab only."
                  : "Keep this tab open until it is saved: this device's storage is full, and the bill isn't kept on it."}
              </p>
            )}
            {saveTrouble?.kind === "noAnswer" && (
              <div role="status" className="mx-5 mt-4 rounded-lg border border-warning/40 bg-warning/10 p-3 text-[12px] text-warning space-y-1.5">
                <p className="font-bold">{saveTrouble.words}</p>
                <p>{saveTrouble.checking ? "Checking whether it is on file…" : "It couldn't be checked just now. Check again, or save it again: it can't be saved twice."}</p>
                {!saveTrouble.checking && (
                  // A 44 px tap on a phone, as the review's other buttons (review R1-9).
                  <button type="button" onClick={() => checkSaved(intentKey.current)} className={cn("premium-btn-outline px-3 text-[12px]", isMobile ? "h-11" : "h-8")}>Check if saved</button>
                )}
              </div>
            )}
            {saveTrouble?.kind === "notOnFile" && (
              // Not on file yet: the server may still be booking it (review R1-2).
              <p role="status" className="mx-5 mt-4 text-[12px] text-muted-foreground">It isn't on file yet. Save it again when ready: it can't be saved twice.</p>
            )}
            {saveTrouble?.kind === "numberTaken" && (
              <div role="alert" className="mx-5 mt-4 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-[12px] flex gap-2">
                <AlertTriangle className="h-4 w-4 text-destructive shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1">
                  <p>{saveTrouble.words}</p>
                  <p className="text-muted-foreground">Go back and change the number to save this bill.</p>
                  {/* In a tab of its own: the bill typed here stays as it is. */}
                  {saveTrouble.existing && (
                    <Link to={`/billing/invoice/${saveTrouble.existing.id}`} target="_blank" rel="noopener" className="font-semibold text-primary hover:underline">
                      Open bill {saveTrouble.existing.number}
                    </Link>
                  )}
                </div>
              </div>
            )}
            {saveTrouble?.kind === "duplicate" && (
              <div role="alert" className="mx-5 mt-4 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-[12px] flex gap-2">
                <AlertTriangle className="h-4 w-4 text-destructive shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1">
                  <p>{saveTrouble.words}</p>
                  <p className="text-muted-foreground">Saving will record a second copy.</p>
                  {/* In a tab of its own: the purchase typed here stays as it is. */}
                  {saveTrouble.existing && (
                    <Link to={`/billing/inward-bills/${saveTrouble.existing.id}`} target="_blank" rel="noopener" className="font-semibold text-primary hover:underline">
                      Open bill {saveTrouble.existing.number}
                    </Link>
                  )}
                </div>
              </div>
            )}

            <div className="px-5 py-4 flex items-center gap-2">
              <button onClick={() => setShowReview(false)} disabled={isSaving} className={cn("premium-btn-ghost h-11 text-[13px] disabled:opacity-50", !saveAndNext && "flex-1")}>
                Go back
              </button>
              {saveAndNext && saveTrouble?.kind !== "duplicate" && (
                <button onClick={() => performSave(true)} disabled={isSaving || checking || saveOff || underKeyStops}
                  className="premium-btn-outline flex-1 h-11 text-[13px] !font-semibold !border-primary/50 !text-primary disabled:opacity-50 disabled:cursor-not-allowed">
                  {isSaving && savingNext ? "Saving…" : "Save & next bill"}
                </button>
              )}
              <button
                ref={confirmRef}
                onClick={() => performSave()}
                // A held Enter (from Rate, which opened the review) repeats: only a fresh press saves.
                onKeyDown={(e) => { if (e.key === "Enter" && e.repeat) e.preventDefault(); }}
                disabled={isSaving || checking || saveOff || underKeyStops}
                className="premium-btn-primary flex-1 h-11 text-[13px] disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Save className="w-4 h-4" /> {isSaving && !savingNext ? "Saving…" : saveTrouble?.kind === "duplicate" ? "Record anyway" : "Confirm & Save"}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

/**
 * A bill under this form's key that doesn't hold what it holds (CHECK-2's fixes, DESIGN.md §1, §9b DR2-3, DR2-4): both
 * named, and nothing booked. Bill N may be this form's own first send (`own`: a send of it went unanswered), or another
 * form's. For the same party and date, likely this sale: Open bill N, and "another sale" a link beneath it; else both
 * ways side by side. The new-bill way closes the review, so a second bill takes Create and Confirm & Save after it.
 * On a saved draft's form (`draft`) it is D4's notice: the same ways, with D4's first sentence (the features' 10.1).
 */
function BillUnderKeyNotice({ trouble, holds, sameParties, differs, holdsNow, onNewBill, onCheck, what, tall }: {
  trouble: { bill: BillOnFile; own: boolean; unread?: boolean; draft?: boolean }; holds: string; sameParties: boolean; differs: string[];
  holdsNow: boolean; onNewBill: () => void; onCheck: () => void; what: "sale" | "purchase"; tall: boolean;
}) {
  const { bill, own, unread, draft } = trouble;
  const total = bill.total !== undefined ? `, ${formatMoney(Number(bill.total))}` : "";
  const open = (
    // In a tab of its own: the bill typed here stays on screen.
    <Link to={`/billing/invoice/${bill.id}`} target="_blank" rel="noopener" className={cn("premium-btn-outline px-3 text-[12px] inline-flex items-center", tall ? "h-11" : "h-8")}>
      Open bill {bill.number}
    </Link>
  );
  // What differs, named with both sides (the code review's CF-4): a difference outside the party, date and total read as
  // none.
  const differ = differs.length ? ` What differs: ${differs.join("; ")}.` : "";
  return (
    <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-[12px] flex gap-2">
      <AlertTriangle className="h-4 w-4 text-destructive shrink-0 mt-0.5" aria-hidden="true" />
      <div className="space-y-2">
        {unread ? (
          // Its lines couldn't be read: not known to hold this form's typing or not (the code review's CF-3).
          <>
            <p><span className="font-semibold">Bill {bill.number} is on file under this {draft ? "draft" : "bill"}&apos;s save key:</span> {bill.party}, {dayWords(bill.date)}{total}. It couldn&apos;t be read just now to compare it with this form ({holds}).</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={onCheck} className={cn("premium-btn-outline px-3 text-[12px]", tall ? "h-11" : "h-8")}>Check again</button>
              {open}
            </div>
          </>
        ) : holdsNow ? (
          // Typed back to what bill N holds (C3R-3): saving it is that bill, and nothing is saved twice.
          <>
            <p><span className="font-semibold">Bill {bill.number} is on file under this {draft ? "draft" : "bill"}&apos;s save key:</span> {bill.party}, {dayWords(bill.date)}{total}. This form now holds what bill {bill.number} holds: saving it opens bill {bill.number}, and nothing is saved twice.</p>
            <div>{open}</div>
          </>
        ) : (
          <>
            {/* A saved draft's form (D4, the features' 10.1): its key is on every form opened from the draft. */}
            {draft && own ? (
              <p><span className="font-semibold">Bill {bill.number} is on file under this draft&apos;s save key:</span> {bill.party}, {dayWords(bill.date)}{total}. This form holds {holds}, which isn&apos;t on bill {bill.number}.{differ}</p>
            ) : draft ? (
              <p><span className="font-semibold">This draft was already made into bill {bill.number}:</span> {bill.party}, {dayWords(bill.date)}{total}. This form holds {holds}. Nothing here was saved.{differ}</p>
            ) : own ? (
              <p><span className="font-semibold">Bill {bill.number} is on file under this bill&apos;s save key:</span> {bill.party}, {dayWords(bill.date)}{total}. This form holds {holds}, which isn&apos;t on bill {bill.number}.{differ}</p>
            ) : (
              // Saved elsewhere under this key: maybe this same sale, maybe another (CHECK-3: "another bill" was said of the same sale).
              <p><span className="font-semibold">Not saved: bill {bill.number} is on file under this bill&apos;s save key, saved elsewhere.</span> On file: {bill.party}, {dayWords(bill.date)}{total}. This form holds {holds}. Nothing here was saved.{differ}</p>
            )}
            {sameParties ? (
              <>
                <p>If it is the same {what}, open bill {bill.number} and make the change there.</p>
                <div>{open}</div>
                <button type="button" onClick={onNewBill} className={cn("text-left underline text-muted-foreground hover:text-foreground", tall && "min-h-11")}>
                  Not bill {bill.number}&apos;s {what} ({bill.party}{total})? Save this as a new bill
                </button>
              </>
            ) : (
              <>
                <p>If it is another {what}, save it as a new bill. If it is bill {bill.number}&apos;s {what}, open bill {bill.number} and make the change there.</p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={onNewBill} className={cn("premium-btn-outline px-3 text-[12px]", tall ? "h-11" : "h-8")}>Save as a new bill</button>
                  {open}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** The way to a first firm: an admin adds it; anyone else is told who can (D-16, review of G7). */
function CreateBusinessFirst() {
  const { isAdmin, canCreate } = usePermission();
  if (!isAdmin) {
    return (
      <div className="text-center">
        <h2 className="text-xl font-display font-bold text-foreground">No firm yet</h2>
        <p className="text-sm text-muted-foreground mt-2 max-w-sm">
          {canCreate ? "Ask an admin to add the firm, with its GSTIN: then you can make bills." : "An admin adds the firm, with its GSTIN."}
        </p>
      </div>
    );
  }
  return (
    <>
      <div className="text-center">
        <h2 className="text-xl font-display font-bold text-foreground">Create a Business First</h2>
        <p className="text-sm text-muted-foreground mt-2 max-w-sm">You need at least one business to start creating invoices. Set up your business with GST details to get started.</p>
      </div>
      <Link to="/billing/business/new" className="premium-btn-primary text-[14px] h-11 px-6">
        <Building2 className="w-4 h-4" /> Create Business
      </Link>
    </>
  );
}
