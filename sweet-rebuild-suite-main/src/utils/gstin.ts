/**
 * GSTIN client-side validation — mirror of billing/gstin.py so the form can
 * react instantly (server remains the authority via /api/gstin/<gstin>/).
 */

const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/;

export function gstinCheckDigit(first14: string): string {
  let total = 0;
  for (let i = 0; i < first14.length; i++) {
    const product = CHARS.indexOf(first14[i]) * (i % 2 ? 2 : 1);
    total += Math.floor(product / 36) + (product % 36);
  }
  return CHARS[(36 - (total % 36)) % 36];
}

/**
 * Whether a party has a GSTIN at all: 15 characters once trimmed, the first
 * two a state code's digits. "NA", "URP" and blanks are what people type for
 * an unregistered party: none makes it registered, gives it a state (H12) or
 * lets a purchase from it carry input tax (C1b). Mirrors
 * billing/tax_rules.py has_gstin; validateGstin is the stricter check for what
 * was typed.
 */
export function hasGstin(raw: string | null | undefined): boolean {
  const g = (raw || "").trim();
  return g.length === 15 && /^\d\d/.test(g);
}

export function validateGstin(raw: string): { ok: boolean; reason: string } {
  const g = (raw || "").trim().toUpperCase();
  if (g.length !== 15) return { ok: false, reason: "A GSTIN is exactly 15 characters." };
  if (!GSTIN_RE.test(g)) return { ok: false, reason: "That doesn't match the GSTIN format." };
  if (gstinCheckDigit(g.slice(0, 14)) !== g[14])
    return { ok: false, reason: "Check digit doesn't match — likely a typo." };
  return { ok: true, reason: "" };
}

export interface GstinLookup {
  gstin: string;
  valid: boolean;
  reason?: string;
  source?: "checksum" | "cache" | "provider";
  state_code?: string;
  state_name?: string;
  pan?: string;
  legal_name?: string;
  trade_name?: string;
  status?: string;
  address?: string;
  hint?: string;
}

/** A GSTIN as two are compared: in capitals, every space out. Mirrors inward_bills_service.gstin_key. */
export function gstinKey(raw: string | null | undefined): string {
  return (raw || "").split(/\s+/).join("").toUpperCase();
}

/**
 * The firm on file a file's firm is by its GSTIN (the audit rerun's O-1), as the server's firm_of_gstin finds it. One
 * firm of that GSTIN is that firm, whatever the file names it: a backup made before a rename names the old name, and
 * the restore made a second firm of it, booking the firm's whole book again. But not when another firm on file has the
 * file's exact name: then none, and `clash` is [the GSTIN's firm, the named one]. A backup's KIRAN carrying a GSTIN
 * that is MEERA's now (copied by mistake and corrected since) was taken as MEERA, and KIRAN's bills were booked again
 * under her (the scoped re-check's RR-4). Of two or more firms of the GSTIN (a book doubled so before, or a branch kept
 * under one registration), the one the file names exactly, case and spaces aside; else none, and `sharing` lists them.
 * No firm of the GSTIN, or a placeholder for one: none, and `sharing` is empty.
 */
export function firmOfGstin<F extends { name?: string | null; gst_number?: string | null }>(
  firms: F[], gstin: string | null | undefined, name: string | null | undefined,
): { firm: F | null; sharing: F[]; clash?: [F, F] } {
  // A placeholder ("NA", "URP") is no GSTIN, as the server's _row_firm asks first: two firms of "NA" were one (RR-5).
  const key = hasGstin(gstinKey(gstin)) ? gstinKey(gstin) : "";
  const sharing = key ? firms.filter((f) => gstinKey(f.gst_number) === key) : [];
  if (sharing.length < 2) {
    const named = sharing.length && (name || "").trim() ? firms.find((f) => sameFirmName(f.name, name)) : undefined;
    return named && named !== sharing[0] ? { firm: null, sharing: [], clash: [sharing[0], named] }
      : { firm: sharing[0] ?? null, sharing: [] };
  }
  const named = sharing.filter((f) => sameFirmName(f.name, name));
  return named.length === 1 ? { firm: named[0], sharing: [] } : { firm: null, sharing };
}

/** Why a file's firm is neither of firmOfGstin's `clash` (RR-4): "its GSTIN … is your firm A's, and your firm B has its name". */
export function clashWords(gstin: string | null | undefined, [mine, named]: [{ name?: string | null }, { name?: string | null }]): string {
  return `its GSTIN ${gstinKey(gstin)} is your firm ${mine.name}'s, and your firm ${named.name} has its name`;
}

/** Two firm names as one: case and spaces aside. */
export function sameFirmName(a: string | null | undefined, b: string | null | undefined): boolean {
  const key = (v: string | null | undefined) => (v || "").split(/\s+/).filter(Boolean).join(" ").toLowerCase();
  return key(a) === key(b);
}

/** "neither" of two firms, "none of them" of more, as the server's refusal words them. */
export function neitherOf(sharing: unknown[]): string {
  return sharing.length === 2 ? "neither" : "none of them";
}

/** "two firms have GSTIN … (A, B)", as the server's shared_gstin_words starts a refusal. */
export function sharedGstinWords(gstin: string | null | undefined, sharing: Array<{ name?: string | null }>): string {
  const count = sharing.length === 2 ? "two" : String(sharing.length);
  return `${count} firms have GSTIN ${gstinKey(gstin)} (${sharing.map((f) => f.name).join(", ")})`;
}
