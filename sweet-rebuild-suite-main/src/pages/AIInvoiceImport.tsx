import { useState, useEffect, useMemo, useRef, useCallback, useId, useSyncExternalStore } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useBusinesses, useCustomers, useProducts } from "@/hooks/useDataStore";
import type { Customer, Product } from "@/hooks/useDataStore";
import Breadcrumbs from "@/components/Breadcrumbs";
import {
  Bot, CheckCircle, Image as ImageIcon, Sparkles,
  Clock, Shield, FileText, ArrowLeft, Zap, Loader2, AlertTriangle,
  Plus, Minus, Trash2, RefreshCw, X, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, ArrowLeftRight, Check,
} from "lucide-react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Dialog, DialogClose, DialogOverlay, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { motion, AnimatePresence } from "framer-motion";
import { cn, pluralize } from "@/utils/utils";
import { useToast } from "@/hooks/use-toast";
import api from "@/utils/api";
import { itemUnits } from "@/utils/mockData";
import { formatApiError } from "@/utils/apiError";
import { STATE_CODES, normalizeStateName } from "@/utils/taxRules";
import { asMatched, bookedAmount, bookedTaxable, booksIgst, fromAiReading, gstinWarning, halfRateWords, lineNote, linesWithoutRate, pickProductWords, rateChoice, rateFromChoice, sentLine, storedTotal, taxDiffers, taxHeads, totalDiffers, withProduct } from "@/utils/aiImportLine";
import { counts, isReady, type Patch } from "@/utils/aiBatch";
import AIBatchTable, { NOT_KEPT } from "@/components/AIBatchTable";
import { useIsMobile } from "@/hooks/use-mobile";
import { GST_SLABS } from "@/utils/gstRate";
import { formatMoney, round2 } from "@/utils/money";
import TaxWarningList from "@/components/TaxWarningList";
import { aiImportTaxWarnings } from "@/utils/aiImportWarnings";
import type { TaxWarning } from "@/utils/taxWarnings";
import { billFirm, type Extracted, type FileEntry, type FileStatus, type LineItem, type MatchedBusiness } from "@/utils/aiImportEntry";
import { openReads } from "@/utils/keptReads";
import { signedInHere } from "@/utils/userStorage";

// HEIC/HEIF added for iPhone uploads — backend's pillow-heif decodes
// then re-encodes to JPEG before Gemini sees it. Browsers vary in MIME
// reporting on .heic (Chrome: image/heic, Safari: blank) — we whitelist
// by extension if the MIME comes through empty.
// WebP and PDFs too: a supplier's PDF and a WebP photo were refused (A-33).
const ACCEPTED_MIME = new Set([
  "image/jpeg", "image/jpg", "image/png",
  "image/heic", "image/heif", "image/webp", "application/pdf",
]);
const ACCEPTED_EXT = /\.(jpe?g|png|heic|heif|webp|pdf)$/i;
const ACCEPT_ATTR = ".jpg,.jpeg,.png,.heic,.heif,.webp,.pdf,image/jpeg,image/png,image/heic,image/heif,image/webp,application/pdf";
const MAX_FILE_BYTES = 20 * 1024 * 1024; // 20MB
// The server reads a PDF up to 14 MB (utils._MAX_PDF_BYTES): one past it was uploaded whole, then refused (R2-S5).
const MAX_PDF_BYTES = 14 * 1024 * 1024;

const isPdf = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
// One file is one file: dropped twice, a photo was read twice (A-35).
const sameFile = (a: File, b: File) => a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;

/** What a failed read says: a viewer read "Request failed with status code 403" (A-20). The server in front giving up
 * at 95 s (nginx's 502 or 504) is the reader not answering in time, as the page's own 120 s is (review of P2-G4, S-7). */
function readError(e: unknown): string {
  const err = e as { response?: { status?: number; data?: { error?: string } }; code?: string };
  if (err?.response?.status === 403) return "You can view bills but not import them.";
  if (err?.response?.data?.error) return err.response.data.error;
  if (err?.code === "ECONNABORTED" || err?.response?.status === 502 || err?.response?.status === 504)
    return "The bill reader didn't answer in time. Try again in a minute.";
  // Where by hand: the card has no form for a bill not read (review R4's S-8).
  return "The bill couldn't be read. Try again, or enter it by hand: a purchase on Add Inward Bill, a sale on New Invoice.";
}

/** What a bill's Create wrote: the bill, the one on file already, or nothing. */
type Created = "created" | "onFile" | false;

/** What a card's edit replaces of a bill: its read, firm and type. Opening it, folding it or its words aren't edits. */
const EDITED: Array<keyof FileEntry> = ["extracted", "businessOverrideId", "matchedBusiness", "type", "typeConfirmed",
  "interFirm", "interFirmBuyer"];
/** Whether a bill was edited since `then`: each edit gives it new objects (re-check RC2-1). */
const changedSince = (then: FileEntry, now: FileEntry) => EDITED.some((key) => then[key] !== now[key]);

/**
 * The bill on file a card is, as its read would say it (`already_on_file`), with no read and nothing written; null when
 * none is, or the server can't say. For a card another tab's Create holds (W-17).
 */
async function onFileNow(entry: FileEntry, firm: string): Promise<{ id: number; message: string } | null> {
  const bill = entry.extracted!;
  try {
    const res = await api.get<{ already_on_file: { id: number; message: string } | null }>("ai/invoice/on-file/", {
      params: {
        business_id: firm, type_of_invoice: entry.type, invoice_number: bill.invoice_number,
        invoice_date: bill.invoice_date, customer_name: bill.customer_name, customer_gst_number: bill.customer_gst_number,
        // An inter-firm sale is on file only with its purchase beside it, as Create books them (review of P2-G4, I-1).
        ...(entry.interFirm && entry.interFirmBuyer ? { inter_firm_buyer_business_id: entry.interFirmBuyer.id } : {}),
      },
    });
    return res.data.already_on_file ?? null;
  } catch {
    return null;
  }
}

function isAcceptableFile(f: File): boolean {
  if (ACCEPTED_MIME.has(f.type)) return true;
  // Safari often sends no MIME for HEIC — fall back to extension.
  return ACCEPTED_EXT.test(f.name);
}

export default function AIInvoiceImport() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { items: businesses } = useBusinesses();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // The bills on the page, held while the app is open and kept on this device until each is created or removed:
  // leaving the page lost every read (A-19). They are the person's signed in as the page opened (D-17).
  const [reads] = useState(() => openReads(signedInHere()));
  const { entries: files, notKept, creatingAll: runSize } = useSyncExternalStore(reads.subscribe, reads.snapshot);
  const setFiles = reads.update;
  const filesRef = useRef(files);
  filesRef.current = files;
  // One customer list for every card's review and tax-warning tag, read when the first bill is ready to review: an
  // empty visit reads nothing, and a buyer added meanwhile is in it. The server refuses a sale to a buyer who isn't a
  // customer yet, and the owner adds them in another tab or window, so the list is read again when the page is looked
  // at again, and a failed read is tried again after 10 s, twice at most.
  const awaitingReview = files.some((f) => f.status === "ready");
  const { items: customers, refetch: refetchCustomers, error: customersError } = useCustomers(undefined, undefined, awaitingReview);
  // The product list each line's goods are picked from (A-16), read once a bill is ready.
  const { items: products } = useProducts(undefined, undefined, awaitingReview);
  const lastRead = useRef(0);
  const retries = useRef(0);
  useEffect(() => {
    if (!awaitingReview) {
      lastRead.current = 0;
      return;
    }
    if (!lastRead.current) {
      lastRead.current = Date.now(); // the read that turning the list on just made
      retries.current = 0;
    }
    const reread = (gap: number) => {
      if (document.visibilityState !== "visible" || Date.now() - lastRead.current < gap) return false;
      lastRead.current = Date.now();
      refetchCustomers();
      return true;
    };
    // A look at the page reads again: back on the tab after 2 s (in case the browser sent focus first), or a click back
    // into the window after 30 s. It also earns a failing list two more tries.
    const onLook = (gap: number) => () => { if (reread(gap)) retries.current = 0; };
    const onVisible = onLook(2_000);
    const onFocus = onLook(30_000);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    // Twice at most: every request touches the database, so a lasting outage must not become a timer on it.
    const retry = customersError && retries.current < 2
      ? window.setTimeout(() => { retries.current += 1; reread(0); }, 10_000)
      : undefined;
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
      window.clearTimeout(retry);
    };
  }, [awaitingReview, customersError, refetchCustomers]);
  const [dragOver, setDragOver] = useState(false);
  const [processingAll, setProcessingAll] = useState(false);
  // "Create the N ready bills" under way, here or on this page left behind (review R4-1).
  const creatingAll = runSize > 0;

  // The photos' URLs are let go as the page closes, from the bills it has then: the clean-up read the list the page
  // opened with (none), and every URL made since was kept. A bill held for the next visit keeps its own.
  useEffect(() => () => reads.close(), [reads]);

  // A bill this device couldn't keep (IndexedDB blocked or full) is lost with the tab: closing or reloading it asks
  // first, as a form with unsaved changes does (P2-G5b's ruling 7).
  const allKept = notKept.length === 0;
  useEffect(() => {
    if (allKept) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [allKept]);

  const addFiles = useCallback((picked: FileList | File[]) => {
    const arr = Array.from(picked);
    const accepted: FileEntry[] = [];
    const rejected: string[] = [];
    for (const f of arr) {
      if (filesRef.current.some((e) => sameFile(e.file, f)) || accepted.some((e) => sameFile(e.file, f))) {
        rejected.push(`${f.name}: already in the list`);
        continue;
      }
      if (!isAcceptableFile(f)) {
        rejected.push(`${f.name}: unsupported type`);
        continue;
      }
      if (f.size > MAX_FILE_BYTES) {
        rejected.push(`${f.name}: ${(f.size / 1024 / 1024).toFixed(1)}MB > 20MB cap`);
        continue;
      }
      if (isPdf(f) && f.size > MAX_PDF_BYTES) {
        rejected.push(`${f.name}: ${(f.size / 1024 / 1024).toFixed(1)}MB > 14MB cap for a PDF`);
        continue;
      }
      // HEIC can't be previewed by <img> directly in most browsers — keep
      // the object URL anyway; the browser will gracefully fall back to
      // showing nothing rather than crashing.
      accepted.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file: f,
        previewUrl: URL.createObjectURL(f),
        type: "inward",  // most AI imports are purchase invoices
        status: "pending",
        extracted: null,
        matchedBusiness: null,
        businessOverrideId: "",
        errorMsg: "",
        onFile: "",
        preview: "",
        typeConfirmed: false,
        creating: false,
        createdInvoiceId: null,
        expanded: false,
        keyIndex: null,
        keyTotal: null,
        interFirm: false,
        interFirmBuyer: null,
        firmMatch: {},
      });
    }
    if (accepted.length) {
      setFiles((prev) => [...prev, ...accepted]);
    }
    if (rejected.length) {
      toast({
        title: `${rejected.length} file${rejected.length === 1 ? "" : "s"} rejected`,
        description: rejected.slice(0, 3).join("\n") + (rejected.length > 3 ? `\n+${rejected.length - 3} more` : ""),
        variant: "destructive",
      });
    }
  }, [toast, setFiles]);

  const removeFile = (id: string) => {
    setFiles((prev) => {
      const target = prev.find((f) => f.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((f) => f.id !== id);
    });
  };

  const updateFile = useCallback((id: string, patch: Partial<FileEntry>) => {
    setFiles((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  }, [setFiles]);

  // Bills changed on their cards or by the table's "Set for all" and "Apply": their read, firm or type. A create one
  // was refused no longer stands, so a fixed bill is ready to create with the rest again (P2-G5b's ruling 6); opening
  // or folding a card changes nothing.
  const editFiles = useCallback((patches: Patch[]) => {
    const byId = new Map(patches.map((p) => [p.id, p.patch]));
    setFiles((prev) => prev.map((f) => {
      const patch = byId.get(f.id);
      if (!patch) return f;
      const changed = Object.keys(patch).some((key) => key !== "expanded");
      return { ...f, ...patch, ...(changed && f.status === "ready" ? { errorMsg: "" } : {}) };
    }));
  }, [setFiles]);
  const editFile = useCallback((id: string, patch: Partial<FileEntry>) => editFiles([{ id, patch }]), [editFiles]);

  // Process a single file end-to-end (call /ai/invoice/process/).
  // Used both standalone and from the "Process All" batch. The bill is claimed first, as the store has it: one being
  // read already, read, or gone isn't read again (review R4-2 = R2-I1).
  const processOne = useCallback(async (picked: FileEntry) => {
    const entry = reads.claim(picked.id);
    if (!entry) return;
    // The answer lands only on the card it was read for, still being read: never over one read and being put right.
    const answered = (patch: Partial<FileEntry>) =>
      setFiles((prev) => prev.map((f) => (f.id === entry.id && f.status === "processing" ? { ...f, ...patch } : f)));
    try {
      const fd = new FormData();
      fd.append("image", entry.file);
      // Don't send business_id — let the backend auto-detect from the
      // extracted recipient GSTIN. If detection fails, the user picks
      // from the dropdown in the review form.
      const res = await api.post<{
        data: Extracted;
        matched_business: MatchedBusiness;
        detected_type: "inward" | "outward" | null;
        inter_firm?: boolean;
        inter_firm_buyer_business?: { id: number; name: string; gst_number: string } | null;
        firm_match?: { buyer?: "gstin" | "name"; seller?: "gstin" | "name" };
        shared_firms?: Array<{ id: number; name: string; gst_number: string }>;
        key_index: number | null;
        key_total: number | null;
        already_on_file?: { id: number; message: string } | null;
        preview?: string | null;
      }>("ai/invoice/process/", fd, { timeout: 120_000 });
      answered({
        status: "ready",
        // A 0 or off-slab rate the AI read starts unchosen (review of M19).
        extracted: fromAiReading(res.data.data),
        matchedBusiness: res.data.matched_business,
        businessOverrideId: res.data.matched_business
          ? String(res.data.matched_business.id)
          : "",
        type: res.data.detected_type || entry.type,
        typeConfirmed: !!res.data.detected_type,
        preview: res.data.preview || "",
        keyIndex: res.data.key_index,
        keyTotal: res.data.key_total,
        interFirm: !!res.data.inter_firm,
        interFirmBuyer: res.data.inter_firm_buyer_business
          ? { id: res.data.inter_firm_buyer_business.id, name: res.data.inter_firm_buyer_business.name,
            gst_number: res.data.inter_firm_buyer_business.gst_number }
          : null,
        firmMatch: res.data.firm_match || {},
        sharedFirms: res.data.shared_firms || [],
        expanded: true,
        // Said once read, linked, not after the review and Create (A-33). Still to review and create: bill 58 read as
        // 53 was final as "Already Exists", sale 58 never booked; its own Create says whether it is that bill (review
        // of P2-G5a, I-1).
        ...(res.data.already_on_file ? {
          createdInvoiceId: res.data.already_on_file.id, onFile: res.data.already_on_file.message, expanded: false,
        } : {}),
      });
    } catch (e: unknown) {
      answered({ status: "error", errorMsg: readError(e) });
    }
  }, [reads, setFiles]);

  // Auto-process newly-added files. Sliding window: as files complete
  // (status flips off "processing"), this effect re-runs and kicks off
  // the next "pending" until none are left. The "processing" status
  // itself acts as the per-file lock — already-in-flight files won't
  // be re-triggered. Concurrency cap matches processAll (4) so single-
  // file drops feel instant and bulk drops stay within Gemini's
  // free-tier 15 RPM-per-key budget even on the worst-case routing.
  // Errored files are NOT auto-retried (would loop forever on a
  // persistently-bad image); user clicks "Retry" per-file.
  const AUTO_PROCESS_CONCURRENCY = 4;
  useEffect(() => {
    const inFlight = files.filter((f) => f.status === "processing").length;
    const slots = AUTO_PROCESS_CONCURRENCY - inFlight;
    if (slots <= 0) return;
    // Only the bills dropped in this tab: one kept from another tab may be being read there, and is offered as
    // "Process N with AI" (G5b's concern 4).
    const pending = files.filter((f) => f.status === "pending" && reads.droppedHere(f.id));
    if (pending.length === 0) return;
    pending.slice(0, slots).forEach((f) => { void processOne(f); });
  }, [files, processOne, reads]);

  const processAll = async () => {
    const pending = files.filter((f) => f.status === "pending" || f.status === "error");
    if (!pending.length) return;
    setProcessingAll(true);
    // Concurrent processing with a sliding window. Gemini free tier is
    // 15 RPM per key and we have multi-key rotation, so 4 in-flight is
    // safe — each key only sees ~1 RPM in the worst case. 4x speedup
    // on bulk uploads vs the old serial flow.
    const CONCURRENCY = 4;
    const queue = [...pending];
    // Each bill claimed at its turn (processOne): one the page's own reader took meanwhile is skipped (review R4-2).
    const worker = async () => {
      while (queue.length > 0) {
        const next = queue.shift();
        if (next) await processOne(next);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, pending.length) }, worker)
    );
    setProcessingAll(false);
    // Plain words (A-36's leftovers, review R4's S-1).
    toast({ title: "Read", description: "Check each bill, then create it." });
  };

  // One bill's create request: its own card asks first about a bill for another of our firms (A-12). Resolves to what it
  // wrote: created, found on file ("onFile"), or nothing (false).
  const sendCreate = useCallback(async (entry: FileEntry, ask: boolean): Promise<Created> => {
    const bizId = billFirm(entry);
    for (let confirmFirm = false; ; confirmFirm = true) {
      try {
        // Multipart so we can ship the original source image alongside
        // the extracted data. Backend saves it as audit trail on
        // invoice.source_file (visible on InvoiceDetail). JSON fields
        // get JSON.stringified — backend parses on the way in.
        const fd = new FormData();
        fd.append("business_id", bizId);
        fd.append("type_of_invoice", entry.type);
        fd.append("invoice_data", JSON.stringify({ ...entry.extracted, line_items: entry.extracted!.line_items.map(sentLine) }));
        fd.append("source_file", entry.file, entry.file.name);
        if (confirmFirm) fd.append("confirm_firm", "true");
        // Its own card's Create, its rate as a person left it: the server books a rate at half a slab with nothing
        // read to check it only so (rerun NEW 2). Create All leaves such a bill.
        if (ask) fd.append("confirm_rate", "true");
        // Inter-firm: ask the backend to also write the INWARD mirror
        // for the buyer firm from this same upload.
        if (entry.interFirm && entry.interFirmBuyer) {
          fd.append("inter_firm", "true");
          fd.append("inter_firm_buyer_business_id", String(entry.interFirmBuyer.id));
        }
        const res = await api.post<{
          invoice_id: number;
          invoice_number: string;
          line_items_created: number;
          duplicate?: boolean;
          inward_invoice_id?: number | null;
          inward_duplicate?: boolean;
        }>("ai/invoice/create/", fd);
        updateFile(entry.id, {
          // Distinguish "we created a new one" from "backend dedup'd to
          // an existing one" so the user knows we skipped a duplicate.
          status: res.data.duplicate ? "duplicate" : "created",
          createdInvoiceId: res.data.invoice_id,
          errorMsg: "",
        });
        if (entry.interFirm && res.data.inward_invoice_id) {
          // What was written of the two: "2 entries created" when the sale was on file and only its purchase was
          // written (review R4's S-2).
          const sale = res.data.duplicate ? "the sale was on file already" : "the sale created";
          const purchase = res.data.inward_duplicate ? "its purchase on file already" : "its purchase created";
          toast({
            title: !res.data.duplicate && !res.data.inward_duplicate ? "Inter-firm: 2 entries created" : `Inter-firm: ${sale}; ${purchase}`,
            description: `A sale for ${entry.matchedBusiness?.name || "the seller"} and a purchase for ${entry.interFirmBuyer?.name || "the buyer"}, #${res.data.invoice_number}`,
          });
        }
        return res.data.duplicate ? "onFile" : "created";
      } catch (e: unknown) {
        const err = e as { response?: { data?: { firm_mismatch?: boolean } } };
        // The server's own words: a filed month, a number used, a viewer's refusal all read "Create failed." (A-17).
        const msg = formatApiError(e, "Create failed.");
        if (ask && !confirmFirm && err?.response?.data?.firm_mismatch && window.confirm(msg)) continue;
        updateFile(entry.id, { errorMsg: msg });
        return false;
      }
    }
  }, [updateFile, toast]);

  // Create one invoice from a ready file. Its own card asks first about a bill for another of our firms, as Add Inward
  // Bill does, and Create All leaves such a bill to its card (A-12). The bill as it stands now, not as a render or a
  // run's start had it: one removed meanwhile is gone, one put right is sent as put right (review R4-1).
  const createOne = useCallback(async (picked: FileEntry, ask = false): Promise<Created> => {
    const entry = reads.snapshot().entries.find((f) => f.id === picked.id);
    if (!entry || entry.status !== "ready" || entry.creating || !entry.extracted) return false;
    const bizId = billFirm(entry);
    if (!bizId) {
      updateFile(entry.id, { errorMsg: "Pick a firm before creating." });
      return false;
    }
    if (linesWithoutRate(entry.extracted.line_items)) {
      updateFile(entry.id, { errorMsg: "Pick a GST rate for every line before creating." });
      return false;
    }
    if (pickProductWords(entry.extracted.line_items)) {
      updateFile(entry.id, { errorMsg: `${pickProductWords(entry.extracted.line_items)}.` });
      return false;
    }
    // Its own date, never today's (A-18).
    if (!entry.extracted.invoice_date) {
      updateFile(entry.id, { errorMsg: "Type the bill's date." });
      return false;
    }
    if (!entry.typeConfirmed) {
      updateFile(entry.id, { errorMsg: "Pick Sale or Purchase." });
      return false;
    }
    updateFile(entry.id, { creating: true });
    let claimed = false;
    let done: Created = false;
    try {
      // Claimed on the device first. Created or removed in another tab, the device no longer holds it: put right and
      // created there, it was booked twice (G5b's concern 4). Being created there, it isn't this tab's to send: J-5 put
      // right and created in one tab while the other's run reached it was booked as J-5 and J-55 (re-check RC2-4).
      const claim = await reads.claimCreate(entry.id);
      // A tab closed mid-Create holds it for 2 minutes, its bill booked: "Being created in another tab" was untrue
      // (walkthrough W-17). The server says whether it's on file, as its read does; on file, it's done here as Create's
      // "Already Exists" is.
      const onFile = claim === "elsewhere" ? await onFileNow(entry, bizId) : null;
      if (onFile) {
        updateFile(entry.id, { status: "duplicate", createdInvoiceId: onFile.id, onFile: onFile.message, errorMsg: "" });
        return "onFile";
      }
      if (claim !== "claimed") {
        updateFile(entry.id, { errorMsg: claim === "gone" ? "Created or removed in another tab." : "Being created in another tab." });
        return false;
      }
      claimed = true;
      done = await sendCreate(entry, ask);
      return done;
    } finally {
      // The claim ends with the create's answer: the bill created goes from the device with it; refused, it's let go.
      if (claimed && !done) await reads.endCreate(entry.id);
      updateFile(entry.id, { creating: false });
    }
  }, [reads, updateFile, sendCreate]);

  // Two or more bills on a wider screen are one table (board 3, A-32). One bill is its card (board 1); on a phone, many
  // stay cards one under another, with the strip's Create All (board 2).
  const isMobile = useIsMobile();
  const asTable = files.length > 1 && !isMobile;

  // The table's footer says when a read isn't kept. A phone's cards and one bill's card have none, and a phone's
  // browser doesn't show the closing prompt: a tab discarded while WhatsApp was looked at lost every read unsaid
  // (review R4-7). Said once there, in a toast, until every read is kept again.
  const saidNotKept = useRef(false);
  useEffect(() => {
    if (allKept) {
      saidNotKept.current = false;
      return;
    }
    if (asTable || saidNotKept.current) return;
    saidNotKept.current = true;
    toast({ title: "Not kept on this device", description: NOT_KEPT });
  }, [allKept, asTable, toast]);

  /** Creates the bills ready to create; resolves to how many the server refused. */
  const createAll = async (): Promise<number> => {
    // Only the bills ready to create (isReady): not one whose total or tax differs from what it shows, or whose GSTIN
    // looks misread: read at half its rate, a gold bill booked half its credit (A-01), its tax rows read as goods
    // tripled another (A-06), a misread GSTIN claimed credit there (A-11), and this booked them unseen. Nor one its own
    // Create would refuse (no firm, type, date or rate) or whose create was refused, which this sent and failed on
    // its card (P2-G5b's ruling 5). Nor one on file when it was read: its number may be misread, and its own Create
    // says whether it is that bill (review of P2-G5a, I-1). Each stays, to be checked and created from its card.
    // Not one whose own Create is under way: sent twice, the later answer won (review of P2-G5a, S-1).
    const waiting = reads.snapshot().entries.filter((f) => f.status === "ready" && !f.creating);
    const ready = waiting.filter(isReady);
    const left = waiting.filter((f) => !ready.includes(f));
    if (!ready.length) {
      if (left.length) toast({ title: `${pluralize(left.length, "bill")} left for you to check`, description: [
        left.some((f) => !f.onFile) && "Check each bill, then create it from its card.",
        left.some((f) => f.onFile) && "Create one on file already from its card only if it's another bill.",
      ].filter(Boolean).join(" ") });
      return 0;
    }
    reads.setCreatingAll(ready.length);
    // Concurrent — the create endpoint hits our Django backend (no
    // external rate limits to worry about). 4-way concurrency is a fair
    // balance between speed and DB contention on the Customer auto-create
    // path (which can collide on the unique-name constraint if two
    // parallel calls both try to create the same new supplier).
    const CONCURRENCY = 4;
    let createdCount = 0;
    let onFileCount = 0;
    let failCount = 0;
    // Each bill as it stands at its turn, from the store: a bill removed while it waited was booked all the same and
    // counted created, and one put right was booked as read (review R4-1). Gone, it's skipped and not counted; changed
    // so that it isn't ready, it's left to its card with the rest to check, saying what it needs. Changed at all since
    // the press, it's left too, saying so: sent as it stood, a correction being typed was booked as far as it was
    // typed, J-5 retyped J-55 as "J" (re-check RC2-1). Its boxes stay live meanwhile: a waiting bill is still the
    // person's to put right.
    const queue = ready.map((f) => f.id);
    const pressed = new Map(ready.map((f) => [f.id, f]));
    const worker = async () => {
      while (queue.length > 0) {
        const id = queue.shift()!;
        const now = reads.snapshot().entries.find((f) => f.id === id);
        if (!now) continue;
        if (!isReady(now)) {
          if (now.status === "ready" && !now.creating) left.push(now);
          continue;
        }
        if (changedSince(pressed.get(id)!, now)) {
          updateFile(id, { errorMsg: "Changed during the run: check it, then create it from its card." });
          left.push(now);
          continue;
        }
        const done = await createOne(now);
        if (done === "created") createdCount++; else if (done === "onFile") onFileCount++; else failCount++;
      }
    };
    try {
      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, ready.length) }, worker)
      );
    } finally {
      reads.setCreatingAll(0);
    }
    // Those left as they stand now: one removed meanwhile is no bill to check, nor one its card made ready meanwhile,
    // which the toast counted while its row was ready and the footer offered it (re-check RC2-S2).
    const leftIds = new Set(left.map((f) => f.id));
    const stillLeft = reads.snapshot().entries.filter((f) => leftIds.has(f.id) && f.status === "ready" && !f.creating && !isReady(f));
    const toCheck = stillLeft.length;
    const onFile = stillLeft.some((f) => f.onFile);
    const needs = stillLeft.some((f) => !f.onFile);
    const why = [needs && `${toCheck === 1 ? "it says" : "each says"} what it needs`,
      onFile && `${toCheck === 1 ? "it's" : "they're"} on file already`].filter(Boolean).join(", or ");
    const check = `${pluralize(toCheck, "bill")} left for you to check: ${why}.`;
    // A bill Create found on file is said apart: "3 invoices created" counted one "Already Exists" (review R4's S-2).
    const onFileWords = onFileCount ? `${onFileCount} already on file` : "";
    if (!createdCount && !onFileCount && !failCount) {
      // Every bill skipped: removed, or changed so that it isn't ready.
      if (toCheck) toast({ title: check });
    } else if (!failCount) {
      toast({
        title: [createdCount && `${createdCount} invoice${createdCount === 1 ? "" : "s"} created`, onFileWords].filter(Boolean).join(", "),
        description: toCheck ? check : "Click an invoice number below to view.",
      });
    } else if (createdCount || onFileCount) {
      toast({
        title: [`Created ${createdCount}`, onFileWords, `${failCount} failed`].filter(Boolean).join(", "),
        description: `${asTable ? "Each says why in its row." : "Review the failed entries above."}${toCheck ? ` ${check}` : ""}`,
        variant: "destructive",
      });
    } else {
      toast({ title: "All creates failed", description: "Check errors and retry.", variant: "destructive" });
    }
    return failCount;
  };

  /** A bill's card (boards 1 and 2): in the cards' list, or opened under its row in the table. */
  const renderCard = (f: FileEntry) => (
    <FileCard
      key={f.id}
      entry={f}
      businesses={businesses}
      customers={customers}
      products={products}
      busy={creatingAll}
      onRemove={() => removeFile(f.id)}
      onProcess={() => processOne(f)}
      onCreate={() => createOne(f, true)}
      onUpdate={(patch) => editFile(f.id, patch)}
      onUpdateExtracted={(ex) => editFile(f.id, { extracted: ex })}
    />
  );

  // Aggregate stats for the header summary.
  const stats = useMemo(() => {
    const by: Record<FileStatus, number> = {
      pending: 0, processing: 0, ready: 0, error: 0, created: 0, duplicate: 0,
    };
    files.forEach((f) => { by[f.status]++; });
    return by;
  }, [files]);

  // Board 3's chips, each its own set: ready to create, needing a look, on file already, not read (aiBatch).
  const tally = useMemo(() => counts(files), [files]);
  const hasFiles = files.length > 0;
  // "Done" means every file is in a terminal state — created OR
  // dedup'd as duplicate. Both count as success for the user's flow.
  const allDone = hasFiles && (stats.created + stats.duplicate) === files.length;

  return (
    // Bills are reviewed here without a <form>, so the letter shortcuts are off (review of D-20).
    <div data-shortcuts="off" className="p-3 sm:p-6 lg:p-8 space-y-4 sm:space-y-6 animate-fade-in max-w-[1440px] mx-auto">
      <Breadcrumbs className="hidden sm:flex" items={[{ label: "Invoices", href: "/billing/invoice/list" }, { label: "Read bill photos" }]} />

      {/* Header. On a phone the back arrow and the title, as board 2's top bar; the bills come straight after. */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="flex items-center gap-2 sm:gap-4">
          <Link to="/billing/invoice/list" aria-label="Back to Invoices"
            className="sm:hidden -ml-2 w-11 h-11 rounded-xl flex items-center justify-center text-foreground hover:bg-secondary/40">
            <ChevronLeft className="w-[18px] h-[18px]" />
          </Link>
          <div className="hidden sm:flex w-14 h-14 rounded-2xl bg-primary/10 border border-primary/20 items-center justify-center animate-glow-pulse">
            <Bot className="w-6 h-6 text-primary" />
          </div>
          <div>
            {/* Plain words: "Gemini 2.5 Flash-Lite · Multi-key rotation", "Live", "Bulk" (A-36); the name board 2 gives it. */}
            <h1 className="text-base font-semibold sm:text-3xl sm:font-display sm:font-bold text-foreground sm:tracking-tight">Read bill photos</h1>
            <p className="hidden sm:block text-sm text-muted-foreground mt-0.5">
              Drop one or many bill photos or PDFs: each is read, you check it beside its photo, then create.
            </p>
          </div>
        </div>
        <Link to="/billing/invoice/list" className="premium-btn-ghost text-[13px] max-sm:!hidden"><ArrowLeft className="w-4 h-4" /> Back to Invoices</Link>
      </div>

      {/* Status strip — only shown once at least one file is uploaded so
          the empty-state page stays uncluttered. */}
      {hasFiles && (
        <div className="elevated-card rounded-2xl p-3 flex items-center gap-3 flex-wrap">
          <StatChip label="Pending" value={stats.pending} color="text-muted-foreground bg-secondary/40" />
          <StatChip label="Processing" value={stats.processing} color="text-primary bg-primary/10" spinning={stats.processing > 0} />
          <StatChip label="Ready" value={tally.ready} color="text-success bg-success/[0.12]" />
          {/* The bills the table's "Needs a look" shows, a bill not read among them: two numbers under one name, where
              board 3 has one (review R4's S-5). */}
          <StatChip label="Needs a look" value={tally.check + tally.notRead} color="text-warning bg-warning/[0.12]" />
          <StatChip label="Created" value={stats.created} color="text-success bg-success/10" />
          <StatChip label="On file already" value={tally.onFile} color="text-chart-3 bg-chart-3/[0.12]" />
          <StatChip label="Not read" value={tally.notRead} color="text-destructive bg-destructive/[0.12]" />
          <span className="flex-1" />
          {(stats.pending > 0 || stats.error > 0) && (
            <button
              onClick={processAll}
              disabled={processingAll}
              className="premium-btn-primary text-[12px] h-9 disabled:opacity-60"
            >
              {processingAll ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
              {processingAll ? "Processing…" : `Process ${stats.pending + stats.error} with AI`}
            </button>
          )}
          {/* The table's footer creates the ready bills where it shows. */}
          {!asTable && stats.ready > 1 && (
            <button
              onClick={createAll}
              disabled={creatingAll}
              className="premium-btn-outline text-[12px] h-9 disabled:opacity-60"
            >
              {creatingAll ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
              {/* The bills it creates, as the strip's Ready: "Ready 1" sat beside "Create All 2" (review of P2-G5a, I-1). */}
              Create All {tally.ready}
            </button>
          )}
        </div>
      )}

      {/* With bills to check, they take the page's width and How it works goes under them: beside it a card was
          632 to 717 px wide, and a line's rate, GST and taxable fell outside it (A-08; board 1 has no sidebar). */}
      <div className={cn("grid grid-cols-1 gap-6", !hasFiles && "lg:grid-cols-3")}>
        {/* Main Content */}
        <div className={cn("space-y-4 min-w-0", !hasFiles && "lg:col-span-2")}>
          {/* Always-visible drop zone */}
          <div
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
            }}
            onClick={() => fileInputRef.current?.click()}
            className={cn(
              "border-2 border-dashed rounded-2xl p-8 text-center cursor-pointer transition-all duration-300",
              dragOver ? "border-primary bg-primary/5 scale-[1.01]"
                       : "border-border hover:border-primary/50 hover:bg-secondary/10"
            )}
          >
            <div className="flex flex-col items-center gap-2">
              <ImageIcon className="w-10 h-10 text-muted-foreground/40" />
              <p className="text-[14px] font-semibold text-foreground">
                {hasFiles ? "Drop more or click to add" : "Drop invoice images here"}
              </p>
              <p className="text-[11px] text-muted-foreground">JPEG, PNG, HEIC, WebP, PDF · max 20MB each</p>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept={ACCEPT_ATTR}
              multiple
              className="hidden"
              // Cleared after each pick, or a file removed and picked again sends no change (A-35).
              onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }}
            />
          </div>

          {/* The bills: one table, each card opened under its row; or the cards one under another. */}
          {asTable ? (
            <AIBatchTable
              entries={files}
              businesses={businesses}
              customers={customers}
              creating={creatingAll}
              startedWith={runSize}
              allKept={allKept}
              card={renderCard}
              onEdit={editFiles}
              onOpen={(f) => updateFile(f.id, { expanded: true })}
              onRetry={(f) => processOne(f)}
              onCreateReady={createAll}
            />
          ) : files.length > 0 && (
            <div className="space-y-3">{files.map(renderCard)}</div>
          )}

          {allDone && (
            <div className="rounded-2xl p-6 bg-success/5 border border-success/20 text-center">
              <CheckCircle className="w-10 h-10 text-success mx-auto mb-2" />
              <p className="text-[15px] font-semibold text-foreground">
                {stats.created} created
                {stats.duplicate > 0 && `, ${stats.duplicate} already existed (skipped)`}.
              </p>
              <button onClick={() => navigate("/billing/invoice/list")} className="premium-btn-ghost text-[13px] mt-3">
                <FileText className="w-4 h-4" /> View invoice list
              </button>
            </div>
          )}
        </div>

        {/* Sidebar; the table spans the page, as board 3 has it. */}
        {!asTable && (
        <div className={cn("space-y-5", hasFiles && "lg:grid lg:grid-cols-2 lg:gap-5 lg:space-y-0 lg:items-start")}>
          <div className="elevated-card rounded-2xl p-6 space-y-4">
            <h3 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">How it works</h3>
            <div className="space-y-3">
              {[
                { icon: Zap, label: "Reads each bill", desc: "Its lines, tax, date and both parties, from a photo or a PDF" },
                { icon: Sparkles, label: "Finds your firm", desc: "From the GSTINs or the names on the bill" },
                { icon: Shield, label: "You check before saving", desc: "Each line beside the bill's photo; nothing is saved until you create it" },
                { icon: Clock, label: "Many at once", desc: "Drop a month's bills, check them, create them" },
              ].map((f) => (
                <div key={f.label} className="flex items-start gap-3">
                  <div className="w-8 h-8 rounded-xl bg-primary/10 flex items-center justify-center shrink-0 mt-0.5">
                    <f.icon className="w-4 h-4 text-primary" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[13px] font-semibold text-foreground">{f.label}</p>
                    <p className="text-[11px] text-muted-foreground">{f.desc}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="elevated-card rounded-2xl p-5 space-y-2">
            <h3 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">Supported formats</h3>
            <div className="flex flex-wrap gap-2">
              {["JPEG", "PNG", "HEIC", "WebP", "PDF"].map((fmt) => (
                <span key={fmt} className="premium-badge bg-secondary/40 text-muted-foreground">{fmt}</span>
              ))}
            </div>
            <p className="text-[10px] text-muted-foreground">Max 20MB each · iPhone photos work as they are</p>
          </div>
        </div>
        )}
      </div>
    </div>
  );
}

// ── status chip ─────────────────────────────────────────────────────

function StatChip({ label, value, color, spinning = false }: {
  label: string; value: number; color: string; spinning?: boolean;
}) {
  if (value === 0 && !spinning) return null;
  return (
    // A pill, as board 3's chips.
    <div className={cn("flex items-center gap-1.5 px-[11px] py-[5px] rounded-full text-[12px] font-semibold", color)}>
      {spinning && <Loader2 className="w-3 h-3 animate-spin" />}
      <span>{label} {value}</span>
    </div>
  );
}

// ── per-file card ───────────────────────────────────────────────────

type FileCardProps = {
  entry: FileEntry;
  businesses: Array<{ id: number | string; name: string; gst_number?: string; state_name?: string | null }>;
  customers: Customer[];
  products: Product[];
  /** Create All is running: every card's Create waits (A-14). */
  busy: boolean;
  onRemove: () => void;
  onProcess: () => void;
  onCreate: () => Promise<Created>;
  onUpdate: (patch: Partial<FileEntry>) => void;
  onUpdateExtracted: (ex: Extracted) => void;
};

/** The bill's picture as the page shows it: the server's JPEG of a HEIC, else the file itself (A-31). */
const photoOf = (entry: FileEntry) => entry.preview || entry.previewUrl;

const ZOOM_MIN = 1;
const ZOOM_MAX = 4;
const ZOOM_STEP = 0.25;
type PhotoView = { zoom: number; x: number; y: number };

/**
 * A bill's photo to look over: dragged to move, zoomed by the wheel, a pinch or the buttons about the point under the
 * cursor or between the fingers, and kept over its frame once it's larger than it (A-31; boards 1 and 2).
 */
function usePhotoView() {
  const frame = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<PhotoView>({ zoom: 1, x: 0, y: 0 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ apart: number; zoom: number } | null>(null);

  /** No edge of a photo larger than its frame dragged in past the frame's; one not laid out yet is left as asked. */
  const keep = useCallback((v: PhotoView): PhotoView => {
    const box = frame.current;
    const img = box?.querySelector("img");
    if (!box || !img || !box.clientWidth) return v;
    const fit = (at: number, size: number, room: number) => (size <= room ? 0 : Math.min(0, Math.max(room - size, at)));
    return { ...v, x: fit(v.x, img.offsetWidth * v.zoom, box.clientWidth), y: fit(v.y, img.offsetHeight * v.zoom, box.clientHeight) };
  }, []);

  /** Zoomed to `zoom` about a point of the frame, the frame's middle unless given: that point stays where it is. */
  const zoomAbout = useCallback((zoom: (now: number) => number, px?: number, py?: number) => setView((v) => {
    const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(zoom(v.zoom) * 100) / 100));
    const box = frame.current;
    const cx = px ?? (box?.clientWidth || 0) / 2;
    const cy = py ?? (box?.clientHeight || 0) / 2;
    return keep({ zoom: z, x: cx - (cx - v.x) * (z / v.zoom), y: cy - (cy - v.y) * (z / v.zoom) });
  }), [keep]);

  // The wheel zooms the photo, not the page: React's own wheel handler is passive and can't stop the page scrolling.
  useEffect(() => {
    const box = frame.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = box.getBoundingClientRect();
      zoomAbout((z) => z + (e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP), e.clientX - r.left, e.clientY - r.top);
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    return () => box.removeEventListener("wheel", onWheel);
  }, [zoomAbout]);

  const apart = () => {
    const [a, b] = [...pointers.current.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const handlers = {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      e.currentTarget.setPointerCapture?.(e.pointerId);
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.current.size === 2) pinch.current = { apart: apart(), zoom: view.zoom };
    },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
      const was = pointers.current.get(e.pointerId);
      if (!was) return;
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.current.size >= 2 && pinch.current) {
        const [a, b] = [...pointers.current.values()];
        const r = e.currentTarget.getBoundingClientRect();
        const start = pinch.current;
        if (start.apart) zoomAbout(() => start.zoom * (apart() / start.apart), (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
      } else {
        setView((v) => keep({ ...v, x: v.x + e.clientX - was.x, y: v.y + e.clientY - was.y }));
      }
    },
    onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => {
      pointers.current.delete(e.pointerId);
      if (pointers.current.size < 2) pinch.current = null;
    },
  };
  return {
    frame, view, handlers: { ...handlers, onPointerCancel: handlers.onPointerUp },
    zoomIn: () => zoomAbout((z) => z + ZOOM_STEP), zoomOut: () => zoomAbout((z) => z - ZOOM_STEP),
    percent: `${Math.round(view.zoom * 100)}%`,
  };
}

/** The frame the photo is moved and zoomed in. */
function PhotoFrame({ src, photo, className }: { src: string; photo: ReturnType<typeof usePhotoView>; className?: string }) {
  const { zoom, x, y } = photo.view;
  return (
    <div ref={photo.frame} {...photo.handlers}
      className={cn("relative overflow-hidden touch-none select-none cursor-grab active:cursor-grabbing", className)}>
      <img src={src} alt="The bill's photo" draggable={false}
        style={{ width: "100%", maxWidth: "none", transform: `translate(${x}px, ${y}px) scale(${zoom})`, transformOrigin: "0 0" }}
        className="block" />
    </div>
  );
}

/** Beside the fields on a wide screen, as board 1 has it: its zoom and "Open full size" over it, how to move it under. */
function PhotoBesideFields({ src, onOpen }: { src: string; onOpen: () => void }) {
  const photo = usePhotoView();
  const tool = "w-8 h-8 rounded-lg border border-border/60 bg-background/40 flex items-center justify-center hover:bg-secondary/30";
  return (
    // It stays in sight beside the lines as the fields scroll by (A-31: a weight was checked by finding the paper again).
    <section aria-label="Bill photo" className="hidden lg:flex flex-col gap-2.5 min-w-0 lg:sticky lg:top-20 lg:self-start lg:h-[calc(100vh-6.5rem)] lg:min-h-[24rem]">
      <div className="flex items-center gap-2">
        <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider flex-1">Bill photo</span>
        <button type="button" aria-label="Zoom out" onClick={photo.zoomOut} className={tool}><Minus className="w-3.5 h-3.5" /></button>
        <span className="text-[12px] text-muted-foreground w-11 text-center tabular-nums">{photo.percent}</span>
        <button type="button" aria-label="Zoom in" onClick={photo.zoomIn} className={tool}><Plus className="w-3.5 h-3.5" /></button>
        <button type="button" onClick={onOpen}
          className="h-8 px-2.5 rounded-lg border border-border/60 bg-background/40 text-[12px] hover:bg-secondary/30">Open full size</button>
      </div>
      <PhotoFrame src={src} photo={photo} className="flex-1 min-h-0 rounded-2xl border border-border/60 bg-secondary/20" />
      <p className="text-[12px] text-muted-foreground">Drag to move · scroll to zoom · an iPhone photo shows as the server's JPEG of it.</p>
    </section>
  );
}

/** The photo full size, as board 2 has it on a phone: upright, pinch to zoom, back to the card where you were. */
function PhotoFullSize({ src, title }: { src: string; title: string }) {
  return (
    <DialogPortal>
      <DialogOverlay className="bg-black" />
      <DialogPrimitive.Content aria-describedby={undefined}
        className="fixed inset-0 z-50 flex flex-col bg-black text-white outline-none safe-area-top">
        {/* Mounted as the dialog opens: its frame is there for the wheel's listener, and each opening starts at 100%. */}
        <PhotoFullSizeBody src={src} title={title} />
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function PhotoFullSizeBody({ src, title }: { src: string; title: string }) {
  const photo = usePhotoView();
  const round = "rounded-[14px] bg-white/[0.08] text-white flex items-center justify-center";
  return (
    <>
        <div className="h-14 flex items-center gap-2 px-3 shrink-0">
          <DialogClose aria-label="Close the photo" className={cn(round, "w-11 h-11 rounded-xl")}>
            <X className="w-[18px] h-[18px]" />
          </DialogClose>
          <DialogTitle className="flex-1 min-w-0 truncate text-[14px] font-semibold leading-normal tracking-normal">{title}</DialogTitle>
          <span className="text-[12px] text-white/60 tabular-nums">{photo.percent}</span>
        </div>
        <PhotoFrame src={src} photo={photo} className="flex-1 min-h-0" />
        <div className="px-4 pt-3 pb-5 flex items-center gap-2.5 shrink-0 safe-area-bottom">
          <button type="button" aria-label="Zoom out" onClick={photo.zoomOut} className={cn(round, "w-12 h-12")}><Minus className="w-4 h-4" /></button>
          <button type="button" aria-label="Zoom in" onClick={photo.zoomIn} className={cn(round, "w-12 h-12")}><Plus className="w-4 h-4" /></button>
          <DialogClose className="flex-1 h-12 rounded-[14px] bg-primary text-primary-foreground text-[15px] font-bold">Back to the bill</DialogClose>
        </div>
    </>
  );
}

function FileCard({ entry, businesses, customers, products, busy, onRemove, onProcess, onCreate, onUpdate, onUpdateExtracted }: FileCardProps) {
  const [photoOpen, setPhotoOpen] = useState(false);
  const statusLabel: Record<FileStatus, string> = {
    pending: "Pending",
    // The table's words, "Reading…" and "Not read" (A-36's leftovers, review R4's S-1).
    processing: "Reading…",
    ready: "Review",
    error: "Not read",
    created: "Created",
    duplicate: "Already Exists",
  };
  const statusColor: Record<FileStatus, string> = {
    pending: "bg-secondary/40 text-muted-foreground",
    processing: "bg-primary/10 text-primary",
    ready: "bg-warning/10 text-warning",
    error: "bg-destructive/10 text-destructive",
    created: "bg-success/15 text-success",
    // Tinted differently from "created" — accent/info color so user
    // can scan a bulk list and see how many were actual creates vs
    // dedup'd skips at a glance.
    duplicate: "bg-chart-3/15 text-chart-3",
  };

  // What will be stored, as the review's footer says, not the AI's figures: a purchase's printed total, a sale rounded.
  const stored = useMemo(() => (entry.extracted ? storedTotal(entry.extracted, entry.type) : null), [entry.extracted, entry.type]);

  // The bill form's tax warnings for a bill read as a sale, tagged on the card too so "Create All" can't hide them.
  const taxNotes = useMemo(
    () => entry.status === "ready" && entry.extracted
      ? aiImportTaxWarnings(entry.type, entry.extracted, customers, billFirm(entry) || undefined)
      : [],
    [entry, customers],
  );
  const pdf = isPdf(entry.file);
  const firmName = businesses.find((b) => String(b.id) === billFirm(entry))?.name || "";

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      // Clipped, not a scroll box: the create bar sticks to a phone's screen through it.
      className="elevated-card rounded-xl overflow-clip"
    >
      {/* Card header — always visible. On a phone the file name has its own line, the badge and lines under it; it lost
          the name and wrapped a word to a line (A-08). On a wider screen the badge sits beside the name (board 1). */}
      <div className="p-3 sm:px-5 sm:py-3.5 flex items-center gap-3 sm:gap-3.5">
        {pdf ? (
          <a href={entry.previewUrl} target="_blank" rel="noreferrer" aria-label="A PDF" title="Open the PDF"
            className="w-14 h-14 sm:w-12 sm:h-12 rounded-xl sm:rounded-lg shrink-0 bg-secondary/40 flex items-center justify-center">
            <FileText className="w-5 h-5 text-muted-foreground" />
          </a>
        ) : (
          <button type="button" aria-label="Open the bill photo full size" onClick={() => setPhotoOpen(true)}
            className="w-14 h-14 sm:w-12 sm:h-12 rounded-xl sm:rounded-lg shrink-0 bg-secondary/40 overflow-hidden border border-border/60">
            {/* One element a picture: a HEIC's own was hidden at its error, and the server's JPEG of it, arriving later,
                stayed hidden in it (G5b's concern 5). */}
            <img
              key={photoOf(entry)}
              src={photoOf(entry)}
              alt=""
              className="w-full h-full object-cover"
              onError={(e) => { (e.target as HTMLImageElement).style.visibility = "hidden"; }}
            />
          </button>
        )}
        <div className="flex-1 min-w-0 flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="basis-full sm:basis-auto min-w-0 max-w-full text-[14px] font-semibold text-foreground truncate">{entry.file.name}</p>
            <span className={cn("text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full flex items-center gap-1 shrink-0", statusColor[entry.status])}>
              {entry.status === "processing" && <Loader2 className="w-3 h-3 animate-spin" />}
              {entry.status === "created" && <CheckCircle className="w-3 h-3" />}
              {entry.status === "duplicate" && <CheckCircle className="w-3 h-3" />}
              {entry.status === "error" && <AlertTriangle className="w-3 h-3" />}
              {statusLabel[entry.status]}
            </span>
            {entry.interFirm && (
              <span
                className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-chart-3/15 text-chart-3 tracking-wider shrink-0"
                title={`Both parties are your firms: creates a sale for ${entry.matchedBusiness?.name} and a purchase for ${entry.interFirmBuyer?.name}`}
              >
                Inter-firm ×2
              </span>
            )}
            {taxNotes.length > 0 && (
              <span
                className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-warning/15 text-warning tracking-wider shrink-0 flex items-center gap-1"
                title={taxNotes.map((w) => w.title).join(" · ")}
              >
                <AlertTriangle className="w-2.5 h-2.5" aria-hidden="true" /> Tax warnings
              </span>
            )}
            {/* The firm too where there's room: on a phone it wrapped a word to a line (board 2). */}
            <span className="sm:basis-full min-w-0 text-[12px] text-muted-foreground truncate">
              {entry.extracted && stored ? (
                <>
                  {`${pluralize(entry.extracted.line_items.length, "line")} · `}
                  {stored.asShown && <span className="hidden sm:inline">bill shows </span>}
                  {/* The total booked, its paise when it has any, as the strip says it (review of P2-G5a, M-5). */}
                  {money(stored.total)}
                </>
              ) : `${(entry.file.size / 1024 / 1024).toFixed(2)}MB`}
              {/* The card's firm, as its Firm box has it (review R4-3). */}
              {firmName && <span className="hidden sm:inline">{` · ${firmName}`}</span>}
            </span>
        </div>
        {entry.status === "pending" && (
          <button onClick={onProcess} className="premium-btn-outline text-[11px] h-8">
            <Sparkles className="w-3.5 h-3.5" /> Process
          </button>
        )}
        {entry.status === "ready" && (
          // Words on a wider screen, as board 1; an arrow on a phone, where the name needs the room (board 2).
          <button
            type="button"
            aria-label={entry.expanded ? "Collapse" : "Review"}
            onClick={() => onUpdate({ expanded: !entry.expanded })}
            className="h-9 w-9 sm:w-auto sm:px-3 rounded-xl flex items-center justify-center shrink-0 text-[13px] font-medium text-secondary-foreground hover:bg-secondary/60 transition-all"
          >
            {entry.expanded ? <ChevronUp className="w-4 h-4 sm:hidden" /> : <ChevronDown className="w-4 h-4 sm:hidden" />}
            <span className="hidden sm:inline">{entry.expanded ? "Collapse" : "Review"}</span>
          </button>
        )}
        {entry.status === "error" && (
          <button onClick={onProcess} className="premium-btn-outline text-[11px] h-8 border-warning/30 text-warning">
            <RefreshCw className="w-3.5 h-3.5" /> Retry
          </button>
        )}
        {/* The bill created, or the one on file: found by Create, or when it was read (review of P2-G5a, I-1). */}
        {(entry.status === "created" || entry.status === "duplicate" || (entry.status === "ready" && !!entry.onFile))
          && entry.createdInvoiceId && (
          <Link
            to={`/billing/invoice/${entry.createdInvoiceId}`}
            className="text-[11px] text-primary font-semibold hover:underline"
            title={entry.status === "created" ? "Open the newly created invoice" : "Open the existing invoice"}
          >
            View →
          </Link>
        )}
        {/* Not on a bill done: Create's "Already Exists" is as final as "Created" (review of P2-G5a, M-1). Nor while its
            Create is under way: removed then, it was booked with nothing left on the page to say so (review R4-1). */}
        {entry.status !== "processing" && entry.status !== "created" && entry.status !== "duplicate" && !entry.creating && (
          <button
            type="button"
            onClick={onRemove}
            className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors"
            title="Remove"
            aria-label="Remove this bill"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {entry.status === "error" && entry.errorMsg && (
        <div className="px-3 pb-3 text-[11px] text-destructive bg-destructive/5 -mt-1">
          {entry.errorMsg}
        </div>
      )}
      {(entry.status === "ready" || entry.status === "duplicate") && entry.onFile && (
        <div className="px-3 pb-3 text-[11px] text-chart-3 -mt-1">{entry.onFile}</div>
      )}

      {/* Inline review form — appears when expanded, the bill's photo beside it on a wide screen: a weight was
          checked by finding the paper again (A-31). */}
      <AnimatePresence>
        {entry.expanded && entry.extracted && entry.status === "ready" && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-clip border-t border-border/40"
          >
            {/* The photo 470 px wide beside the fields, as board 1, where the page has the room. A PDF's fields alone,
                padded as a photo's: they ran to the card's border (review of P2-G5a, M-6). */}
            <div className={cn("grid grid-cols-1 lg:p-5", !pdf && "lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] xl:grid-cols-[470px_minmax(0,1fr)] lg:gap-6")}>
              {!pdf && <PhotoBesideFields src={photoOf(entry)} onOpen={() => setPhotoOpen(true)} />}
              <ReviewForm
                entry={entry}
                businesses={businesses}
                customers={customers}
                products={products}
                busy={busy}
                taxNotes={taxNotes}
                onUpdate={onUpdate}
                onUpdateExtracted={onUpdateExtracted}
                onCreate={onCreate}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {!pdf && (
        <Dialog open={photoOpen} onOpenChange={setPhotoOpen}>
          {/* Its number and the other party, as board 2's "J-28 · JAIPUR BULLION"; the file's name before a read. */}
          <PhotoFullSize src={photoOf(entry)}
            title={[entry.extracted?.invoice_number, entry.extracted?.customer_name].filter(Boolean).join(" · ") || entry.file.name} />
        </Dialog>
      )}
    </motion.div>
  );
}

// ── review form ─────────────────────────────────────────────────────

const LABEL = "text-[10px] sm:text-[11px] font-semibold text-muted-foreground uppercase tracking-wider";
/** A line's labels, a size down (board 1). */
const LINE_LABEL = "text-[10px] font-semibold text-muted-foreground uppercase tracking-wider";
/**
 * The card's boxes: 44 px on a phone, to tap (board 2); 40 px on a wider screen (board 1). Marked important: the
 * premium-input and premium-select classes come after the plain ones and set their own height, size and padding, so
 * a plain "px-2.5" lost to their 16 px a side and left a 0.25% rate cut off.
 */
const BOX = "!h-11 sm:!h-10 !text-[15px] sm:!text-sm !px-3";
/** A line's boxes, a touch smaller on a wider screen (board 1). */
const LINE_BOX = "!h-11 sm:!h-[38px] !text-[15px] sm:!text-sm !px-2.5";
/** The GST list's States, as the server keeps them, labelled as bills print them. Not the Centre's 99: no place goods are
 * supplied in, and a walk-in given it made an IGST sale's place 99 (the place-99 ruling; review R4's S-9). */
const STATE_OPTIONS = Object.entries(STATE_CODES)
  .filter(([code]) => code !== "99")
  .map(([code, name]) => ({ value: normalizeStateName(name), label: `${name} (${code})` }))
  .sort((a, b) => a.label.localeCompare(b.label));
/** The unit Create books a line in when it has none and its name is none of the list's goods (line_items._line_unit). */
const BOOKED_UNIT = "gms";
const PAYMENT_OPTIONS = [["", "Not marked"], ["cash", "Cash"], ["bank", "Bank"], ["credit", "Credit"], ["mixed", "Mixed"]];
const nameKey = (name: string) => name.split(/\s+/).filter(Boolean).join(" ").toLowerCase();
/** A GSTIN as firms are matched by it: its spaces out, in capitals (ai_import.spaceless). */
const spaceless = (gstin?: string | null) => (gstin || "").split(/\s+/).join("").toUpperCase();
/** A total as a bill prints it: ₹3,32,804, its paise only when it has any. */
const money = (n: number) => formatMoney(n, { paise: !Number.isInteger(round2(n)) });
/** A rate as a bill prints it: 40,552.19, a third decimal kept (board 2's closed lines). */
const RATE = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 3 });

function ReviewForm({
  entry, businesses, customers, products, busy, taxNotes, onUpdate, onUpdateExtracted, onCreate,
}: {
  entry: FileEntry;
  businesses: Array<{ id: number | string; name: string; gst_number?: string; state_name?: string | null }>;
  /** Existing customers for the name autocomplete: picking one fills GSTIN and address, instead of a near-duplicate name. */
  customers: Customer[];
  /** The product list a line's goods are picked from (A-16). */
  products: Product[];
  busy: boolean;
  taxNotes: TaxWarning[];
  onUpdate: (patch: Partial<FileEntry>) => void;
  onUpdateExtracted: (ex: Extracted) => void;
  onCreate: () => Promise<Created>;
}) {
  const ex = entry.extracted!;
  const [showDetails, setShowDetails] = useState(true);
  // On a phone one line is open, each other a row to tap (board 2).
  const [openLine, setOpenLine] = useState(0);
  const party = entry.type === "outward" ? "Buyer" : "Supplier";

  const updateLine = (i: number, patch: Partial<LineItem>) => {
    const next = [...ex.line_items];
    next[i] = { ...next[i], ...patch } as LineItem;
    onUpdateExtracted({ ...ex, line_items: next });
  };
  // A line named as one of the list's goods takes its HSN; goods were renamed by category and missed by the product
  // counts (A-16). Its rate and unit only where the bill showed none: a product whose unit was never set is "gms",
  // and 1.829 ct became 1.829 gms (A-15), and its rate replaced the bill's, on a purchase the credit claimed, as the
  // server's match takes the list's unit only for a line with none (review of P2-G5a, M-9). A later pick replaces
  // only what a pick filled (withProduct), and what the server's match filled (fromAiReading, asMatched: RC2-2).
  const pickProduct = (i: number, typed: string) => {
    const p = products.find((pr) => nameKey(pr.name) === nameKey(typed));
    const li = ex.line_items[i];
    updateLine(i, p ? withProduct(asMatched(li, products), p) : { product_name: typed });
  };
  // Read the wrong way round: our firm on the other side. The sides swap, and with them sale and purchase; the other
  // party stays the other party (review of P2-G2, S2). While neither side is ours, only the sides swap: Sale or
  // Purchase is still the person's to pick (R9).
  const swapSides = () => onUpdate({
    ...(entry.typeConfirmed ? { type: entry.type === "outward" ? "inward" as const : "outward" as const } : {}),
    extracted: {
      ...ex, seller_name: ex.buyer_name, seller_gst_number: ex.buyer_gst_number,
      buyer_name: ex.seller_name, buyer_gst_number: ex.seller_gst_number,
    },
  });
  // Taken for a bill between our firms, it isn't: one side is a namesake (a Surat KIRAN GEMS, its GSTIN read a
  // character off, was taken for our KIRAN), and such a card could only be removed (review of P2-G2, S2, R9). The side
  // known by its GSTIN stays ours, the one known by its name alone is the party, its name and GSTIN as read; known
  // alike, the seller's firm stays, selling to the buyer as read. Offered only where a side was known by its name
  // alone: known by both GSTINs, a mis-tap booked the seller firm's sale with no purchase beside it, the buying firm's
  // credit lost. A party moved to the other side leaves the details read for the buyer behind: the namesake supplier
  // was created with our firm's PAN and address (review of P2-G5a, S-2).
  const byName = entry.firmMatch.buyer === "name" || entry.firmMatch.seller === "name";
  const notBetweenOurFirms = () => {
    const buyerOurs = entry.firmMatch.buyer === "gstin" && entry.firmMatch.seller !== "gstin" && !!entry.interFirmBuyer;
    const party = buyerOurs
      ? { customer_name: ex.seller_name, customer_gst_number: ex.seller_gst_number,
        customer_address: "", customer_pan_number: "", customer_state_name: "", customer_mobile_number: "" }
      : { customer_name: ex.buyer_name, customer_gst_number: ex.buyer_gst_number };
    onUpdate({
      interFirm: false, interFirmBuyer: null, typeConfirmed: true,
      ...(buyerOurs && entry.interFirmBuyer ? {
        type: "inward" as const, businessOverrideId: String(entry.interFirmBuyer.id),
        matchedBusiness: { id: entry.interFirmBuyer.id, name: entry.interFirmBuyer.name, gst_number: entry.interFirmBuyer.gst_number || "" },
      } : { type: "outward" as const }),
      extracted: { ...ex, ...party },
    });
  };
  // Our side's GSTIN as read, for the hint when no firm was found: the seller's on a sale, the buyer's on a purchase.
  // It named the buyer's even on a sale, the customer's own (review of P2-G2, S-b); before a pick, neither. Gone once a
  // firm is picked, by hand or by Set for all (review R4's S-4).
  const ourGstinRead = !billFirm(entry) && entry.typeConfirmed
    ? (entry.type === "outward" ? ex.seller_gst_number : ex.buyer_gst_number || ex.recipient_gst_number) || "" : "";

  // What the server will store, not the amounts the AI read: it recomputes every AI line from quantity x rate x
  // (1 + r) (M19), splits the tax under the firm's and party's States, and keeps a purchase's printed total.
  const firm = businesses.find((b) => String(b.id) === billFirm(entry)) || {};
  const taxableTotal = round2(ex.line_items.reduce((s, li) => s + bookedTaxable(li), 0));
  const igst = booksIgst(entry.type, ex, firm);
  const heads = taxHeads(ex.line_items, entry.type, igst);
  const stored = storedTotal(ex, entry.type);
  const unrated = linesWithoutRate(ex.line_items);
  const unnamed = pickProductWords(ex.line_items);
  const createWords = entry.interFirm ? "Create sale and purchase"
    : !entry.typeConfirmed ? "Create bill" : entry.type === "outward" ? "Create sale" : "Create purchase";
  // Both sides on a bill between our firms; else the side the type makes ours, once it's known.
  const us = (side: string) => entry.interFirm || (entry.typeConfirmed && side === (entry.type === "outward" ? "seller" : "buyer"));
  const sides = [
    { side: "seller", label: "Seller", name: ex.seller_name, gstin: ex.seller_gst_number },
    { side: "buyer", label: "Buyer", name: ex.buyer_name, gstin: ex.buyer_gst_number },
  ];
  const unitOptions = (unit?: string) => (unit && !itemUnits.includes(unit as never) ? [unit, ...itemUnits] : itemUnits);

  return (
    // Held while its Create is under way, as its Create is: what it shows is what was sent (review R4-1).
    <fieldset disabled={entry.creating} className="p-3 sm:p-4 lg:p-0 space-y-4 min-w-0">
      {/* The two sides as read, and which is us (A-04) */}
      <div role="group" aria-label="As read from the bill" className="rounded-2xl border border-border/50 bg-background/40 px-3.5 py-3 space-y-2.5">
        <div className="flex items-center gap-2 flex-wrap">
          <p className={cn(LABEL, "flex-1")}>As read from the bill</p>
          {/* The board's bordered button; on a bill taken for one between our firms by a side's name, the way to say
              it isn't, and none on one known by both GSTINs. */}
          {(!entry.interFirm || byName) && (
            <button type="button" onClick={entry.interFirm ? notBetweenOurFirms : swapSides}
              className="premium-btn-outline !h-[30px] !px-2.5 !rounded-lg !text-[12px] !gap-1.5 bg-background/60">
              {entry.interFirm ? "Not between our firms" : <><ArrowLeftRight className="w-3.5 h-3.5" /> Swap seller and buyer</>}
            </button>
          )}
        </div>
        {sides.map((s) => (
          <div key={s.side} data-side={s.side} className="grid grid-cols-[70px_minmax(0,1fr)_auto] gap-3 items-center text-[13px]">
            <span className="text-muted-foreground">{s.label}</span>
            <span className="min-w-0 break-words">
              <span className="font-semibold">{s.name || "—"}</span>{" "}
              <span className="font-mono text-[12px] text-muted-foreground whitespace-nowrap">{s.gstin}</span>
            </span>
            {us(s.side) ? (
              <span className="shrink-0 text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-success/15 text-success">This one is us</span>
            ) : <span />}
          </div>
        ))}
      </div>

      {/* Business + invoice type controls */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3.5">
        <div className="space-y-1.5 min-w-0">
          <label className={cn(LABEL, "block")}>
            Firm {entry.matchedBusiness && <span className="text-success normal-case tracking-normal font-normal">· auto-detected</span>}
          </label>
          {/* Locked on an inter-firm bill, the seller firm's sale and the buyer firm's purchase: switched to the
              buyer, a firm sold to and bought from itself (A-13). */}
          <select
            aria-label="Firm"
            value={entry.businessOverrideId}
            onChange={(e) => onUpdate({ businessOverrideId: e.target.value })}
            disabled={entry.interFirm}
            className={cn("premium-select w-full", BOX)}
          >
            <option value="">Pick a firm</option>
            {businesses.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
          {ourGstinRead && !businesses.some((b) => spaceless(b.gst_number) === spaceless(ourGstinRead)) && (
            <p className="text-[11px] text-warning">
              GSTIN {ourGstinRead} on invoice doesn't match any of your businesses — pick manually.
            </p>
          )}
          {/* Our side's GSTIN two or more of our firms share, the bill naming none of them (RR-6). */}
          {!billFirm(entry) && !!entry.sharedFirms?.length && (
            <p className="text-[11px] text-warning">
              {entry.sharedFirms.length === 2 ? "Two" : entry.sharedFirms.length} of your firms have GSTIN{" "}
              {spaceless(entry.sharedFirms[0].gst_number)} ({entry.sharedFirms.map((f) => f.name).join(", ")}), and the bill
              names {entry.sharedFirms.length === 2 ? "neither" : "none of them"}: pick its firm.
            </p>
          )}
        </div>
        <div className="space-y-1.5 min-w-0">
          <label className={cn(LABEL, "block")}>Bill type</label>
          {entry.interFirm ? (
            /* Inter-firm bills produce BOTH entries — direction toggle
               would be misleading, so show what will happen instead. */
            <div className="h-11 sm:h-10 px-3 rounded-xl bg-chart-3/10 border border-chart-3/25 flex items-center gap-1.5 text-[12px] text-chart-3 font-medium">
              Inter-firm: Sale ({entry.matchedBusiness?.name?.split(" ")[0]}) + Purchase ({entry.interFirmBuyer?.name?.split(" ")[0]})
            </div>
          ) : (
          <div className="flex rounded-xl overflow-hidden border border-border/60 h-11 sm:h-10">
            <button
              type="button"
              aria-pressed={entry.typeConfirmed && entry.type === "outward"}
              onClick={() => onUpdate({ type: "outward", typeConfirmed: true })}
              className={cn("flex-1 text-[13px] transition-all",
                entry.typeConfirmed && entry.type === "outward" ? "bg-success/15 text-success font-semibold" : "text-muted-foreground hover:bg-secondary/30")}
            >
              Sale
            </button>
            <button
              type="button"
              aria-pressed={entry.typeConfirmed && entry.type === "inward"}
              onClick={() => onUpdate({ type: "inward", typeConfirmed: true })}
              className={cn("flex-1 text-[13px] transition-all",
                entry.typeConfirmed && entry.type === "inward" ? "bg-warning/15 text-warning font-semibold" : "text-muted-foreground hover:bg-secondary/30")}
            >
              Purchase
            </button>
          </div>
          )}
          {!entry.typeConfirmed && !entry.interFirm && (
            <p className="text-[10px] text-warning">Pick Sale or Purchase: neither GSTIN on the bill is one of your firms.</p>
          )}
        </div>
      </div>

      {/* The bill's number and date, side by side on a phone too (board 2) */}
      <div className="grid grid-cols-2 gap-2.5 sm:gap-3.5">
        <Field label="Bill number" value={ex.invoice_number}
          onChange={(v) => onUpdateExtracted({ ...ex, invoice_number: v })} />
        <div className="min-w-0">
          <Field label="Bill date" type="date" value={ex.invoice_date}
            onChange={(v) => onUpdateExtracted({ ...ex, invoice_date: v })} />
          {/* What the reader saw, when it wasn't a date the box can hold (A-18). */}
          {!ex.invoice_date && ex.invoice_date_as_read && (
            <p className="mt-1 text-[10px] text-muted-foreground">Read as: {ex.invoice_date_as_read}</p>
          )}
        </div>
      </div>

      {/* The other party: the supplier on a purchase, the buyer on a sale (board 1) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3.5">
        <CustomerNameField
          label={party}
          value={ex.customer_name}
          customers={customers}
          onChange={(v) => onUpdateExtracted({ ...ex, customer_name: v })}
          onPick={(c) => onUpdateExtracted({
            ...ex,
            customer_name: c.name,
            // Fill the related fields from the chosen record — but never
            // clobber a value the AI already extracted with a blank.
            customer_gst_number: c.gst_number || ex.customer_gst_number,
            customer_address: c.address || ex.customer_address,
            customer_pan_number: c.pan_number || ex.customer_pan_number,
            customer_mobile_number: c.mobile_number || ex.customer_mobile_number,
          })}
        />
        <Field label={`${party} GSTIN`} mono value={ex.customer_gst_number}
          onChange={(v) => onUpdateExtracted({ ...ex, customer_gst_number: v })}
          warning={gstinWarning(ex) || undefined} />
      </div>

      {/* The other party's details and how the bill was paid, as read: address and PAN were read and hidden,
          payment and State never read (A-30). */}
      <div className="rounded-2xl border border-border/50 overflow-hidden">
        <button type="button" aria-expanded={showDetails} onClick={() => setShowDetails((v) => !v)}
          className="w-full h-11 sm:h-10 px-3.5 flex items-center gap-2 text-[13px] font-semibold bg-background/40 text-left">
          {showDetails ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          <span className="flex-1">{party} details and payment</span>
          <span className="text-[12px] font-normal text-muted-foreground">as read</span>
        </button>
        {showDetails && (
          // Four across where the fields have the room, else the address on its own row: side by side at 1024 px the
          // PAN, State and Paid by boxes were 0 to 13 px wide (A-08).
          <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1fr)] gap-2.5 sm:gap-3 p-3 sm:px-3.5 sm:pb-3.5">
            <div className="col-span-2 lg:col-span-3 xl:col-span-1 min-w-0">
              <Field label="Address" value={ex.customer_address}
                onChange={(v) => onUpdateExtracted({ ...ex, customer_address: v })} />
            </div>
            <Field label="PAN" mono value={ex.customer_pan_number}
              onChange={(v) => onUpdateExtracted({ ...ex, customer_pan_number: v })} />
            <div className="space-y-1.5 min-w-0">
              <label className={cn(LABEL, "block")}>State</label>
              <select aria-label="State" value={ex.customer_state_name || ""}
                onChange={(e) => onUpdateExtracted({ ...ex, customer_state_name: e.target.value })}
                className={cn("premium-select w-full", BOX, "!px-2.5")}>
                <option value="">Not read</option>
                {STATE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            <div className="space-y-1.5 min-w-0">
              <label className={cn(LABEL, "block")}>Paid by</label>
              <select aria-label="Paid by" value={ex.payment_mode || ""}
                onChange={(e) => onUpdateExtracted({ ...ex, payment_mode: e.target.value })}
                className={cn("premium-select w-full", BOX, "!px-2.5")}>
                {PAYMENT_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
          </div>
        )}
      </div>

      {/* Line items: two labelled rows each, every figure whole, as board 1 lays them out. One grid column cut 29.197 g
          to "29" and left the GST box blank, with no HSN or unit to see (A-08). On a phone one line is open and each
          other a row to tap, its weight, rate, GST and taxable on it (board 2). */}
      <div className="space-y-2.5">
        <div className="flex items-center">
          <p className={cn(LABEL, "flex-1")}>Lines · {ex.line_items.length}</p>
          <button
            type="button"
            onClick={() => {
              onUpdateExtracted({
                ...ex,
                line_items: [...ex.line_items, { product_name: "", quantity: 1, rate: 0, hsn_code: "", gst_tax_rate: null, amount: 0 }],
              });
              setOpenLine(ex.line_items.length);
            }}
            className="h-8 px-2.5 rounded-lg text-[12px] text-primary font-semibold flex items-center gap-1 hover:bg-primary/10"
          >
            <Plus className="w-3.5 h-3.5" /> Add line
          </button>
        </div>
        <div className="space-y-2.5">
          {ex.line_items.map((li, i) => {
            // To the paisa as the strip and the server round it: 0.5 g at ₹16.49 said ₹8.24, stored ₹8.25 (review of
            // P2-G5a, M-4); in whole paise, not floats (review R4-4).
            const taxable = bookedTaxable(li);
            const read = Number(li.amount) || 0;
            // Against the line's taxable value and its total both: Tally-style bills print the taxable value, and
            // every correct line read "bill shows" (A-34).
            const off = read > 0 && Math.abs(read - taxable) > 1 && Math.abs(read - bookedAmount(li, entry.type)) > 1;
            const open = openLine === i;
            const slab = rateChoice(li);
            const note = lineNote(li, products.some((p) => p.name === li.product_name));
            return (
              <div key={i} role="group" aria-label={`Line ${i + 1}`} data-open={open}
                className="rounded-xl bg-background/40 border border-border/40">
                {!open && (
                  <button type="button" aria-expanded={false} onClick={() => setOpenLine(i)}
                    className="sm:hidden w-full min-h-12 px-3 py-2 flex items-center gap-2.5 text-left">
                    <span className="flex-1 min-w-0">
                      <span className="block text-[14px] font-semibold truncate">{li.product_name || "No product yet"}</span>
                      <span className="block text-[12px] text-muted-foreground tabular-nums">
                        {`${li.quantity} ${li.unit || BOOKED_UNIT} × ${RATE.format(Number(li.rate) || 0)} · `}
                        {slab ? `${slab}%` : <span className="text-warning">Pick its GST</span>}
                        {` · ${formatMoney(taxable)}`}
                        {off && <span className="text-warning">{` · bill shows ${formatMoney(read)}`}</span>}
                      </span>
                    </span>
                    <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
                  </button>
                )}
                {/* One grid for both rows: the product spans the columns of qty to the taxable's first, beside HSN and
                    the remove button; on a phone the order is the board's: product, qty and unit, rate and GST, HSN
                    and taxable. Qty holds 9 characters at the grid's least, HSN's 6 digits beside the product: at
                    1024 px "1029.197" g showed as "1029.19" (review of P2-G5a, M-8). */}
                <div className={cn(
                  "grid grid-cols-2 gap-2.5 p-2.5 sm:px-3 sm:items-end",
                  "sm:grid-cols-[minmax(6rem,110px)_minmax(4.5rem,90px)_minmax(6rem,130px)_minmax(5rem,90px)_minmax(0,1fr)_minmax(5rem,130px)_2.25rem]",
                  !open && "hidden sm:grid",
                )}>
                  <label data-field="product" className="order-1 sm:order-none col-span-2 sm:col-span-5 space-y-1 min-w-0">
                    <span className={LINE_LABEL}>Product<span className="hidden sm:inline"> · from your list</span></span>
                    {/* Picked from the list, as the bill form's lines are; the bill's own name first while the list hasn't
                        it: goods renamed by category were missed by the product counts (A-16). */}
                    <select value={li.product_name} onChange={(e) => pickProduct(i, e.target.value)}
                      className={cn("premium-select w-full", LINE_BOX)}>
                      {!li.product_name && <option value="">Pick a product</option>}
                      {li.product_name && !products.some((p) => p.name === li.product_name) && (
                        <option value={li.product_name}>{li.product_name}</option>
                      )}
                      {products.map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}
                    </select>
                  </label>
                  <label data-field="hsn" className="order-6 sm:order-none space-y-1 min-w-0">
                    <span className={LINE_LABEL}>HSN</span>
                    <input type="text" value={li.hsn_code} onChange={(e) => updateLine(i, { hsn_code: e.target.value })}
                      className={cn("premium-input w-full font-mono", LINE_BOX)} />
                  </label>
                  <button
                    type="button"
                    data-field="remove"
                    onClick={() => {
                      onUpdateExtracted({ ...ex, line_items: ex.line_items.filter((_, idx) => idx !== i) });
                      setOpenLine((o) => (o > i ? o - 1 : o === i ? 0 : o));
                    }}
                    className="order-9 sm:order-none col-span-2 sm:col-span-1 h-11 sm:h-[38px] sm:w-9 rounded-lg flex items-center justify-center gap-1.5 text-[13px] text-destructive/80 hover:bg-destructive/10"
                    title="Remove line"
                    aria-label={`Remove line ${i + 1}`}
                  >
                    <Trash2 className="w-4 h-4" /> <span className="sm:hidden">Remove line</span>
                  </button>
                  <label data-field="qty" className="order-2 sm:order-none space-y-1 min-w-0">
                    <span className={LINE_LABEL}>Qty</span>
                    <FigureBox value={li.quantity} onChange={(n) => updateLine(i, { quantity: n })}
                      className={cn("premium-input w-full text-right tabular-nums", LINE_BOX)} />
                  </label>
                  <label data-field="unit" className="order-3 sm:order-none space-y-1 min-w-0">
                    <span className={LINE_LABEL}>Unit</span>
                    {/* No unit shown on the bill is grams, as Create books it (line_items._line_unit): the box said "—"
                        (review R4-5). The line keeps none, so a product picked later still gives its own (M-9). */}
                    <select value={li.unit || BOOKED_UNIT} onChange={(e) => updateLine(i, { unit: e.target.value })}
                      className={cn("premium-select w-full", LINE_BOX)}>
                      {unitOptions(li.unit).map((u) => <option key={u} value={u}>{u}</option>)}
                    </select>
                  </label>
                  <label data-field="rate" className="order-4 sm:order-none space-y-1 min-w-0">
                    <span className={LINE_LABEL}>Rate ₹</span>
                    <FigureBox value={li.rate} onChange={(n) => updateLine(i, { rate: n })}
                      className={cn("premium-input w-full text-right tabular-nums", LINE_BOX)} />
                  </label>
                  <label data-field="gst" className="order-5 sm:order-none space-y-1 min-w-0">
                    <span className={LINE_LABEL}>GST</span>
                    {/* A slab, never a rounded number: 0.25% showed as "0.3" and saved as 0.003 (M19). */}
                    <select value={slab} onChange={(e) => updateLine(i, { gst_tax_rate: rateFromChoice(e.target.value) })}
                      className={cn("premium-select w-full", LINE_BOX)} aria-label="GST rate">
                      <option value="">Pick</option>
                      {GST_SLABS.map((s) => <option key={s} value={String(s)}>{s}%</option>)}
                    </select>
                  </label>
                  <div data-field="taxable" className="order-7 sm:order-none sm:col-span-3 min-w-0 text-right" title="The line's taxable value: quantity x rate">
                    <span className={LINE_LABEL}>Taxable</span>
                    <p className="h-11 sm:h-[38px] flex items-center justify-end gap-1.5 text-[16px] sm:text-[15px] tabular-nums font-semibold">
                      {formatMoney(taxable)}
                      {read > 0 && !off && <Check role="img" aria-label="As the bill shows" className="w-3.5 h-3.5 text-success shrink-0" strokeWidth={2.6} />}
                    </p>
                    {off && <p className="text-[11px] text-warning tabular-nums">bill shows {formatMoney(read)}</p>}
                  </div>
                  {/* What the list replaced, or "As on the bill" (board 1). */}
                  {note && <p className="order-8 sm:order-none col-span-2 sm:col-span-7 text-[11px] text-muted-foreground">{note}</p>}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* The bill form's tax warnings: they never stop the bill being created. */}
      <TaxWarningList warnings={taxNotes} />

      {unrated > 0 && (
        <p className="text-[12px] text-warning">Pick a GST rate for {unrated} line{unrated === 1 ? "" : "s"}</p>
      )}
      {/* As for a rate: with none, a line added here was booked as "Item" with no HSN (review R4-6). */}
      {unnamed && <p className="text-[12px] text-warning">{unnamed}</p>}
      {/* A rate at half a slab with no tax or total read to check it: Create All leaves it (rerun NEW 2). */}
      {halfRateWords(ex) && <p className="text-[12px] text-warning">{halfRateWords(ex)}</p>}

      {/* The bill's figures as they will be stored, beside Create (board 1): taxable, the tax under each head, the
          total, "as the bill shows" when it is the bill's own (review of P2-G1, S2). On a phone Create stays in sight
          at the foot of the screen, the total on it (board 2). */}
      <div className="max-md:contents md:flex md:flex-wrap md:items-center md:gap-x-4 md:gap-y-3 md:rounded-2xl md:border md:border-border/50 md:px-3.5 md:py-3">
        <div role="group" aria-label="Totals"
          className="grid grid-cols-2 sm:grid-cols-4 gap-3 flex-[1_1_28rem] min-w-0 max-md:rounded-2xl max-md:border max-md:border-border/50 max-md:p-3">
          {([
            ["Taxable", formatMoney(taxableTotal), ""],
            ...(igst ? [["IGST", formatMoney(heads.igst), ""]] : [["CGST", formatMoney(heads.cgst), ""], ["SGST", formatMoney(heads.sgst), ""]]),
            // The bill's own total where it differs (A-06).
            [stored.asShown ? "Total, as the bill shows" : "Total", money(stored.total),
              totalDiffers(ex, entry.type) ? `bill shows ${formatMoney(Number(ex.total_amount))}` : ""],
          ] as Array<[string, string, string]>).map(([label, value, note], k, all) => (
            <div key={label} className={cn("min-w-0 flex flex-col gap-0.5", igst && k === all.length - 1 && "sm:col-span-2")}>
              <span className="text-[11px] text-muted-foreground">{label}</span>
              <span className={cn("tabular-nums font-semibold", k === all.length - 1 ? "text-[16px] font-bold text-primary" : "text-[14px]")}>
                {value}
              </span>
              {note && <span className="text-[11px] text-warning tabular-nums">{note}</span>}
            </div>
          ))}
          {/* The bill's own heads, only where the tax differs (A-01). */}
          {taxDiffers(ex, entry.type) && (
            <p className="col-span-full text-[11px] text-warning tabular-nums">
              bill shows {[["CGST", ex.cgst_total], ["SGST", ex.sgst_total], ["IGST", ex.igst_total]]
                .filter(([, v]) => Number(v) > 0).map(([k, v]) => `${k} ${formatMoney(Number(v))}`).join(" · ")}
            </p>
          )}
        </div>
        <div className="md:ml-auto max-md:sticky max-md:bottom-[calc(4rem+env(safe-area-inset-bottom,0px))] max-md:z-20 max-md:-mx-3 max-md:px-4 max-md:pt-3 max-md:pb-4 max-md:bg-background max-md:border-t max-md:border-border/40">
          <button
            type="button"
            onClick={() => void onCreate()}
            disabled={entry.creating || busy || !entry.businessOverrideId || unrated > 0 || !!unnamed || !entry.typeConfirmed}
            className="premium-btn-primary w-full md:w-auto !h-[50px] md:!h-11 !px-[22px] !rounded-[14px] md:!rounded-xl !text-[16px] md:!text-sm font-bold disabled:opacity-50"
          >
            {entry.creating && <Loader2 className="w-4 h-4 animate-spin" />}
            {entry.creating ? "Creating…" : <>{createWords}<span className="md:hidden">{` · ${money(stored.total)}`}</span></>}
          </button>
        </div>
      </div>

      {entry.errorMsg && (
        <p className="text-[11px] text-destructive">{entry.errorMsg}</p>
      )}
    </fieldset>
  );
}

// ── small editable field ────────────────────────────────────────────

/**
 * A line's quantity or rate, typed as the bill form's figures are (typeFigure): a text box, since a focused number
 * box steps as the mouse wheel turns over it, and scrolling past one turned 29.197 g into 29.194 g (review of
 * P2-G5a, S-4). Digits and one point; any other key is ignored. The line keeps the number, the box what is typed:
 * "29." on the way to "29.5".
 */
function FigureBox({ value, onChange, className }: { value: number; onChange: (n: number) => void; className?: string }) {
  const [typed, setTyped] = useState(() => String(value ?? ""));
  const shown = (Number(typed) || 0) === (Number(value) || 0) ? typed : String(value ?? "");
  return (
    <input type="text" inputMode="decimal" value={shown} className={className}
      onChange={(e) => {
        if (!/^\d*\.?\d*$/.test(e.target.value)) return;
        setTyped(e.target.value);
        onChange(Number(e.target.value) || 0);
      }} />
  );
}

function Field({ label, value, onChange, type = "text", warning, mono }: {
  label: string; value: string; onChange: (v: string) => void; type?: string; warning?: string;
  /** A GSTIN or PAN, in the board's fixed-width letters. */
  mono?: boolean;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5 min-w-0">
      <label htmlFor={id} className={cn(LABEL, "block")}>{label}</label>
      <input
        id={id}
        type={type}
        value={value || ""}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={warning ? `${id}-warning` : undefined}
        className={cn("premium-input w-full", BOX, mono && "font-mono")}
      />
      {warning && <p id={`${id}-warning`} className="text-[10px] text-warning">{warning}</p>}
    </div>
  );
}

// Customer name field with a type-ahead dropdown of existing customers.
// Picking one fills the related fields (GSTIN/address/etc.) so the user
// links to an existing record instead of free-typing a near-duplicate.
// Free text is still allowed — typing a brand-new name just creates a
// new customer on import, same as before.
function CustomerNameField({ label, value, customers, onChange, onPick }: {
  /** "Supplier" on a purchase, "Buyer" on a sale (board 1). */
  label: string;
  value: string;
  customers: Customer[];
  onChange: (name: string) => void;
  onPick: (c: Customer) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);

  // Filter by substring; prefix matches rank first. Cap at 8 so the list
  // stays scannable even with hundreds of customers.
  const matches = useMemo(() => {
    const q = (value || "").toLowerCase().trim();
    if (!q) return customers.slice(0, 8);
    const scored = customers
      .filter((c) => c.name.toLowerCase().includes(q))
      .sort((a, b) => {
        const ap = a.name.toLowerCase().startsWith(q) ? 0 : 1;
        const bp = b.name.toLowerCase().startsWith(q) ? 0 : 1;
        return ap - bp || a.name.localeCompare(b.name);
      });
    return scored.slice(0, 8);
  }, [value, customers]);

  // Close on outside click.
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  // Exact-match indicator so the user knows when their typed name already
  // resolves to an existing customer (no new record will be created).
  const exact = customers.find((c) => c.name.toLowerCase().trim() === (value || "").toLowerCase().trim());

  return (
    <div className="space-y-1.5 min-w-0" ref={wrapRef}>
      <label className={cn(LABEL, "block")}>
        <span>{label}</span>
        {exact ? <span className="text-success normal-case tracking-normal font-normal ml-1">· on file</span>
               : (value || "").trim() ? <span className="text-warning normal-case tracking-normal font-normal ml-1">· new</span> : null}
      </label>
      <div className="relative">
        <input
          type="text"
          value={value || ""}
          onChange={(e) => { onChange(e.target.value); setOpen(true); setActive(0); }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (!open || matches.length === 0) return;
            if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(i + 1, matches.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
            else if (e.key === "Enter") { e.preventDefault(); onPick(matches[active]); setOpen(false); }
            else if (e.key === "Escape") { setOpen(false); }
          }}
          placeholder="Search or type a name…"
          className={cn("premium-input w-full", BOX)}
          autoComplete="off"
        />
        {open && matches.length > 0 && (
          <div className="absolute z-50 left-0 right-0 mt-1 max-h-56 overflow-auto rounded-lg border border-border/60 bg-popover shadow-lg">
            {matches.map((c, i) => (
              <button
                key={c.id}
                type="button"
                onMouseEnter={() => setActive(i)}
                onClick={() => { onPick(c); setOpen(false); }}
                className={cn(
                  "w-full text-left px-3 py-2 flex items-center justify-between gap-2 transition-colors",
                  i === active ? "bg-accent/40" : "hover:bg-accent/25"
                )}
              >
                <span className="text-[12px] text-foreground truncate">{c.name}</span>
                {c.gst_number && <span className="text-[10px] font-mono text-muted-foreground shrink-0">{c.gst_number}</span>}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
