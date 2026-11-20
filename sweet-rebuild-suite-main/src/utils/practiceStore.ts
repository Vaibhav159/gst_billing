/**
 * Practice bills, kept on this device for the person signed in and nowhere else (the features lane, 19 Oct and
 * 20 Nov 2026). Nothing here is sent to the server: a practice bill never reaches the books, the returns or the CA's
 * Excel. They live under one key of USER_KEYS, so logging out clears them as it clears the bill form's own unsaved
 * work. At most 50 are kept, the oldest dropped. Numbers count up on the device and are not handed out twice, so
 * two downloads are never both "PRACTICE-3.pdf".
 */
import type { Business, Customer } from "@/hooks/useDataStore";
import type { Invoice } from "./mockData";
import type { BillHeader, DraftLine } from "./invoiceDraft";
import { signedInHere, USER_KEYS, writeUserKey } from "./userStorage";

export const PRACTICE_LIMIT = 50;

export interface PracticeBill {
  /** The n of PRACTICE-n. */
  number: number;
  savedAt: string;
  /** The form as it was saved, to open it again. */
  form: BillHeader;
  items: DraftLine[];
  /** The bill as it prints. */
  invoice: Invoice;
  /** The firm as it was, without its signature: a practice print carries none, and it would fill the storage. */
  business: Business;
  /** The party as it was; one made in practice has a negative id and exists only here. */
  customer: Customer;
}

interface Store {
  next: number;
  bills: PracticeBill[];
}

export const practiceNumber = (n: number) => `PRACTICE-${n}`;

function read(): Store {
  try {
    const raw = JSON.parse(localStorage.getItem(USER_KEYS.practice) || "null");
    if (raw && Array.isArray(raw.bills)) {
      const top = raw.bills.reduce((m: number, b: PracticeBill) => Math.max(m, Number(b.number) || 0), 0);
      return { next: Math.max(Number(raw.next) || 1, top + 1), bills: raw.bills };
    }
  } catch {
    // Unreadable or blocked: none kept.
  }
  return { next: 1, bills: [] };
}

function write(store: Store, owner: string | null) {
  writeUserKey(USER_KEYS.practice, JSON.stringify(store), owner);
}

/** Newest first. */
export function listPracticeBills(): PracticeBill[] {
  return read().bills;
}

export function nextPracticeNumber(): number {
  return read().next;
}

export function getPracticeBill(n: number): PracticeBill | undefined {
  return read().bills.find((b) => b.number === n);
}

/** Saves a new bill, or one opened again under its own number; the 51st drops the oldest. */
export function savePracticeBill(bill: Omit<PracticeBill, "savedAt">, owner: string | null = signedInHere()) {
  const store = read();
  const saved: PracticeBill = { ...bill, savedAt: new Date().toISOString() };
  const bills = [saved, ...store.bills.filter((b) => b.number !== bill.number)].slice(0, PRACTICE_LIMIT);
  write({ next: Math.max(store.next, bill.number + 1), bills }, owner);
}

export function deletePracticeBill(n: number, owner: string | null = signedInHere()) {
  const store = read();
  write({ ...store, bills: store.bills.filter((b) => b.number !== n) }, owner);
}

/** Every bill goes; the count goes on, so no number is used twice. */
export function deleteAllPracticeBills(owner: string | null = signedInHere()) {
  write({ ...read(), bills: [] }, owner);
}

/** The firm as a practice bill keeps it: no signature, which the print leaves out and which is large. */
export function practiceFirm(firm: Business): Business {
  return { ...firm, signature_image: null, signature_image_url: null, signature_image_base64: null };
}
