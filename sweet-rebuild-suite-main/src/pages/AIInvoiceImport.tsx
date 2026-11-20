import { useState, useEffect, useMemo, useRef, useCallback, useId } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useBusinesses, useCustomers } from "@/hooks/useDataStore";
import type { Customer } from "@/hooks/useDataStore";
import Breadcrumbs from "@/components/Breadcrumbs";
import {
  Bot, CheckCircle, Image as ImageIcon, Sparkles,
  Clock, Shield, FileText, ArrowLeft, Zap, Loader2, AlertTriangle,
  Plus, Trash2, RefreshCw, X, ChevronDown, ChevronUp,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { cn, pluralize } from "@/utils/utils";
import { useToast } from "@/hooks/use-toast";
import api from "@/utils/api";
import { formatCurrency } from "@/utils/mockData";
import { bookedAmount, bookedTax, fromAiReading, gstinMisread, gstinWarning, linesWithoutRate, rateChoice, rateFromChoice, taxDiffers, totalDiffers } from "@/utils/aiImportLine";
import { GST_SLABS } from "@/utils/gstRate";
import { formatMoney } from "@/utils/money";
import TaxWarningList from "@/components/TaxWarningList";
import { aiImportTaxWarnings } from "@/utils/aiImportWarnings";
import type { TaxWarning } from "@/utils/taxWarnings";

// Mirrors backend AIInvoiceProcessor._convert_to_dict output (floats, not
// Decimal strings — see billing/utils.py).
type LineItem = {
  product_name: string;
  quantity: number;
  rate: number;
  hsn_code: string;
  gst_tax_rate: number | null; // decimal: 0.03 for 3%; null when the model read none
  amount: number;       // tax-inclusive line subtotal
};

type Extracted = {
  /** Legacy field: some extractions return the buyer GSTIN under this name. */
  recipient_gst_number?: string;
  buyer_gst_number: string;
  buyer_name: string;
  seller_gst_number: string;
  seller_name: string;
  invoice_number: string;
  invoice_date: string; // YYYY-MM-DD
  invoice_date_as_read?: string; // the text, when it wasn't a date (A-18)
  place_of_supply?: string;      // the 2-digit State the bill prints as its place of supply
  customer_name: string;       // backend promotes the "other" party here
  customer_address: string;
  customer_gst_number: string; // backend promotes the "other" party here
  customer_pan_number: string;
  customer_mobile_number: string;
  line_items: LineItem[];
  total_amount: number;
  cgst_total: number;
  sgst_total: number;
  igst_total: number;
};

type MatchedBusiness = { id: number; name: string; gst_number: string } | null;

// Per-file state machine.
//   "duplicate" = backend dedup'd against an existing invoice; we link
//   to the existing row instead of double-creating. Distinct from
//   "created" so the UI shows "ALREADY EXISTS" vs "CREATED".
type FileStatus = "pending" | "processing" | "ready" | "error" | "created" | "duplicate";
type FileEntry = {
  id: string;                  // local-only key
  file: File;
  previewUrl: string;
  type: "outward" | "inward";  // user-toggled per file
  status: FileStatus;
  extracted: Extracted | null;
  matchedBusiness: MatchedBusiness;
  businessOverrideId: string;
  errorMsg: string;
  // The server's "Bill 53 of 11-09-2026 is already on file.", once read (A-33).
  onFile: string;
  createdInvoiceId: number | null;
  expanded: boolean;
  // For Gemini multi-key rotation: which key (#1/2/3…) processed this
  // file and how many are configured total. Lets the badge show
  // "Gemini #2/3" so the user can see they're burning through the pool.
  keyIndex: number | null;
  keyTotal: number | null;
  // Inter-firm: both GSTINs on the bill are our own firms. The create
  // call writes TWO entries — OUTWARD for the seller (matchedBusiness)
  // and an INWARD mirror for this buyer firm.
  interFirm: boolean;
  interFirmBuyer: { id: number; name: string } | null;
};

/** The firm a bill is created under: the one picked in its review, else the one detected from its GSTINs. */
function billFirm(entry: FileEntry): string {
  return entry.businessOverrideId || (entry.matchedBusiness?.id ? String(entry.matchedBusiness.id) : "");
}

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
  return "The bill couldn't be read. Try again, or fill it in by hand.";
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

  const [files, setFiles] = useState<FileEntry[]>([]);
  const filesRef = useRef(files);
  filesRef.current = files;
  // One customer list for every card's review and tax-warning tag, read when the first bill is ready to review: an
  // empty visit reads nothing, and a buyer added meanwhile is in it. The server refuses a sale to a buyer who isn't a
  // customer yet, and the owner adds them in another tab or window, so the list is read again when the page is looked
  // at again, and a failed read is tried again after 10 s, twice at most.
  const awaitingReview = files.some((f) => f.status === "ready");
  const { items: customers, refetch: refetchCustomers, error: customersError } = useCustomers(undefined, undefined, awaitingReview);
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
  const [creatingAll, setCreatingAll] = useState(false);

  // Cleanup object URLs on unmount.
  useEffect(() => {
    return () => {
      files.forEach((f) => f.previewUrl && URL.revokeObjectURL(f.previewUrl));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
        createdInvoiceId: null,
        expanded: false,
        keyIndex: null,
        keyTotal: null,
        interFirm: false,
        interFirmBuyer: null,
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
  }, [toast]);

  const removeFile = (id: string) => {
    setFiles((prev) => {
      const target = prev.find((f) => f.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((f) => f.id !== id);
    });
  };

  const updateFile = useCallback((id: string, patch: Partial<FileEntry>) => {
    setFiles((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  }, []);

  // Process a single file end-to-end (call /ai/invoice/process/).
  // Used both standalone and from the "Process All" batch.
  const processOne = useCallback(async (entry: FileEntry) => {
    updateFile(entry.id, { status: "processing", errorMsg: "" });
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
        key_index: number | null;
        key_total: number | null;
        already_on_file?: { id: number; message: string } | null;
      }>("ai/invoice/process/", fd, { timeout: 120_000 });
      updateFile(entry.id, {
        status: "ready",
        // A 0 or off-slab rate the AI read starts unchosen (review of M19).
        extracted: fromAiReading(res.data.data),
        matchedBusiness: res.data.matched_business,
        businessOverrideId: res.data.matched_business
          ? String(res.data.matched_business.id)
          : "",
        type: res.data.detected_type || entry.type,
        keyIndex: res.data.key_index,
        keyTotal: res.data.key_total,
        interFirm: !!res.data.inter_firm,
        interFirmBuyer: res.data.inter_firm_buyer_business
          ? { id: res.data.inter_firm_buyer_business.id, name: res.data.inter_firm_buyer_business.name }
          : null,
        expanded: true,
        // Said once read, linked, not after the review and Create (A-33).
        ...(res.data.already_on_file ? {
          status: "duplicate" as const, createdInvoiceId: res.data.already_on_file.id,
          onFile: res.data.already_on_file.message, expanded: false,
        } : {}),
      });
    } catch (e: unknown) {
      updateFile(entry.id, { status: "error", errorMsg: readError(e) });
    }
  }, [updateFile]);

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
    const pending = files.filter((f) => f.status === "pending");
    if (pending.length === 0) return;
    pending.slice(0, slots).forEach((f) => { void processOne(f); });
  }, [files, processOne]);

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
    toast({
      title: "Processing complete",
      description: `Review extracted data for each file, then create.`,
    });
  };

  // Create one invoice from a ready file. Its own card asks first about a bill for another of our firms, as Add Inward
  // Bill does, and Create All leaves such a bill to its card (A-12).
  const createOne = useCallback(async (entry: FileEntry, ask = false): Promise<boolean> => {
    if (!entry.extracted) return false;
    const bizId = billFirm(entry);
    if (!bizId) {
      updateFile(entry.id, { errorMsg: "Pick a business before creating." });
      return false;
    }
    if (linesWithoutRate(entry.extracted.line_items)) {
      updateFile(entry.id, { errorMsg: "Pick a GST rate for every line before creating." });
      return false;
    }
    // Its own date, never today's (A-18).
    if (!entry.extracted.invoice_date) {
      updateFile(entry.id, { errorMsg: "Type the bill's date." });
      return false;
    }
    for (let confirmFirm = false; ; confirmFirm = true) {
      try {
        // Multipart so we can ship the original source image alongside
        // the extracted data. Backend saves it as audit trail on
        // invoice.source_file (visible on InvoiceDetail). JSON fields
        // get JSON.stringified — backend parses on the way in.
        const fd = new FormData();
        fd.append("business_id", bizId);
        fd.append("type_of_invoice", entry.type);
        fd.append("invoice_data", JSON.stringify(entry.extracted));
        fd.append("source_file", entry.file, entry.file.name);
        if (confirmFirm) fd.append("confirm_firm", "true");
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
          toast({
            title: res.data.inward_duplicate ? "Inter-firm: inward already existed" : "Inter-firm: 2 entries created",
            description: `${entry.matchedBusiness?.name || "Seller"} outward + ${entry.interFirmBuyer?.name || "buyer"} inward #${res.data.invoice_number}`,
          });
        }
        return true;
      } catch (e: unknown) {
        const err = e as { response?: { data?: { error?: string; firm_mismatch?: boolean } } };
        const msg = err?.response?.data?.error || "Create failed.";
        if (ask && !confirmFirm && err?.response?.data?.firm_mismatch && window.confirm(msg)) continue;
        updateFile(entry.id, { errorMsg: msg });
        return false;
      }
    }
  }, [updateFile]);

  const createAll = async () => {
    // Not a bill whose total or tax differs from what it shows, or whose GSTIN looks misread: read at half its rate, a
    // gold bill booked half its credit (A-01), its tax rows read as goods tripled another (A-06), a misread GSTIN
    // claimed credit there (A-11), and this booked them unseen. Each stays, to be checked and created from its card.
    const differs = (f: FileEntry) => !!f.extracted
      && (taxDiffers(f.extracted, f.type) || totalDiffers(f.extracted, f.type) || gstinMisread(f.extracted));
    const ready = files.filter((f) => f.status === "ready" && !differs(f));
    const toCheck = files.filter((f) => f.status === "ready").length - ready.length;
    const check = `${pluralize(toCheck, "bill")} left for you to check: ${toCheck === 1 ? "its" : "their"} total, tax or GSTIN needs a look.`;
    if (!ready.length) {
      if (toCheck) toast({ title: `${pluralize(toCheck, "bill")} left for you to check`, description: "Check each bill's total, tax and GSTIN, then create it from its card." });
      return;
    }
    setCreatingAll(true);
    // Concurrent — the create endpoint hits our Django backend (no
    // external rate limits to worry about). 4-way concurrency is a fair
    // balance between speed and DB contention on the Customer auto-create
    // path (which can collide on the unique-name constraint if two
    // parallel calls both try to create the same new supplier).
    const CONCURRENCY = 4;
    let successCount = 0;
    let failCount = 0;
    const queue = [...ready];
    const worker = async () => {
      while (queue.length > 0) {
        const next = queue.shift();
        if (next) {
          const ok = await createOne(next);
          if (ok) successCount++; else failCount++;
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, ready.length) }, worker)
    );
    setCreatingAll(false);
    if (successCount && !failCount) {
      toast({
        title: `${successCount} invoice${successCount === 1 ? "" : "s"} created`,
        description: toCheck ? check : "Click an invoice number below to view.",
      });
    } else if (successCount) {
      toast({
        title: `Created ${successCount}, ${failCount} failed`,
        description: `Review the failed entries above.${toCheck ? ` ${check}` : ""}`,
        variant: "destructive",
      });
    } else {
      toast({ title: "All creates failed", description: "Check errors and retry.", variant: "destructive" });
    }
  };

  // Aggregate stats for the header summary.
  const stats = useMemo(() => {
    const by: Record<FileStatus, number> = {
      pending: 0, processing: 0, ready: 0, error: 0, created: 0, duplicate: 0,
    };
    files.forEach((f) => { by[f.status]++; });
    return by;
  }, [files]);

  const hasFiles = files.length > 0;
  // "Done" means every file is in a terminal state — created OR
  // dedup'd as duplicate. Both count as success for the user's flow.
  const allDone = hasFiles && (stats.created + stats.duplicate) === files.length;

  return (
    // Bills are reviewed here without a <form>, so the letter shortcuts are off (review of D-20).
    <div data-shortcuts="off" className="p-6 lg:p-8 space-y-6 animate-fade-in max-w-6xl mx-auto">
      <Breadcrumbs items={[{ label: "Invoices", href: "/billing/invoice/list" }, { label: "AI Import" }]} />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center animate-glow-pulse">
            <Bot className="w-6 h-6 text-primary" />
          </div>
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-3xl font-display font-bold text-foreground tracking-tight">AI Invoice Import</h1>
              <span className="premium-badge bg-success/15 text-success">Live</span>
              <span className="premium-badge bg-primary/10 text-primary">Bulk</span>
            </div>
            <p className="text-sm text-muted-foreground mt-0.5">
              Drop one or many invoice images — business auto-detected, review &amp; create.
            </p>
          </div>
        </div>
        <Link to="/billing/invoice/list" className="premium-btn-ghost text-[13px]"><ArrowLeft className="w-4 h-4" /> Back to Invoices</Link>
      </div>

      {/* Status strip — only shown once at least one file is uploaded so
          the empty-state page stays uncluttered. */}
      {hasFiles && (
        <div className="elevated-card rounded-2xl p-3 flex items-center gap-3 flex-wrap">
          <StatChip label="Pending" value={stats.pending} color="text-muted-foreground bg-secondary/40" />
          <StatChip label="Processing" value={stats.processing} color="text-primary bg-primary/10" spinning={stats.processing > 0} />
          <StatChip label="Ready" value={stats.ready} color="text-warning bg-warning/10" />
          <StatChip label="Created" value={stats.created} color="text-success bg-success/10" />
          <StatChip label="Duplicates" value={stats.duplicate} color="text-chart-3 bg-chart-3/10" />
          {stats.error > 0 && <StatChip label="Errors" value={stats.error} color="text-destructive bg-destructive/10" />}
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
          {stats.ready > 1 && (
            <button
              onClick={createAll}
              disabled={creatingAll}
              className="premium-btn-outline text-[12px] h-9 disabled:opacity-60"
            >
              {creatingAll ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
              Create All {stats.ready}
            </button>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Main Content */}
        <div className="lg:col-span-2 space-y-4">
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
              <p className="text-[11px] text-muted-foreground">JPEG, PNG, HEIC, WebP, PDF · max 20MB each · multi-select supported</p>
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

          {/* Per-file list */}
          {files.length > 0 && (
            <div className="space-y-3">
              {files.map((f) => (
                <FileCard
                  key={f.id}
                  entry={f}
                  businesses={businesses}
                  customers={customers}
                  onRemove={() => removeFile(f.id)}
                  onProcess={() => processOne(f)}
                  onCreate={() => createOne(f, true)}
                  onUpdate={(patch) => updateFile(f.id, patch)}
                  onUpdateExtracted={(ex) => updateFile(f.id, { extracted: ex })}
                />
              ))}
            </div>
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

        {/* Sidebar */}
        <div className="space-y-5">
          <div className="elevated-card rounded-2xl p-6 space-y-4">
            <h3 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">How it works</h3>
            <div className="space-y-3">
              {[
                { icon: Zap, label: "Gemini 2.5 Flash-Lite", desc: "Multi-key rotation extends daily quota" },
                { icon: Sparkles, label: "Business auto-detected", desc: "From the buyer/seller GSTINs on the invoice" },
                { icon: Shield, label: "Customers auto-created", desc: "If GSTIN doesn't match an existing record" },
                { icon: Clock, label: "Bulk-friendly", desc: "Drop many, process all, review, bulk-create" },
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
              {["JPEG", "PNG", "HEIC", "HEIF"].map((fmt) => (
                <span key={fmt} className="premium-badge bg-secondary/40 text-muted-foreground">{fmt}</span>
              ))}
            </div>
            <p className="text-[10px] text-muted-foreground">Max 20MB each · iPhone HEIC photos work natively</p>
          </div>
        </div>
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
    <div className={cn("flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium", color)}>
      {spinning && <Loader2 className="w-3 h-3 animate-spin" />}
      <span>{label}: {value}</span>
    </div>
  );
}

// ── per-file card ───────────────────────────────────────────────────

type FileCardProps = {
  entry: FileEntry;
  businesses: Array<{ id: number | string; name: string; gst_number?: string }>;
  customers: Customer[];
  onRemove: () => void;
  onProcess: () => void;
  onCreate: () => Promise<boolean>;
  onUpdate: (patch: Partial<FileEntry>) => void;
  onUpdateExtracted: (ex: Extracted) => void;
};

function FileCard({ entry, businesses, customers, onRemove, onProcess, onCreate, onUpdate, onUpdateExtracted }: FileCardProps) {
  const statusLabel: Record<FileStatus, string> = {
    pending: "Pending",
    processing: "Extracting…",
    ready: "Review",
    error: "Failed",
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

  // What will be stored, as the review's footer says, not the AI's figures.
  const lineItemsTotal = useMemo(() => {
    if (!entry.extracted) return 0;
    return entry.extracted.line_items.reduce((s, li) => s + bookedAmount(li, entry.type), 0);
  }, [entry.extracted, entry.type]);

  // The bill form's tax warnings for a bill read as a sale, tagged on the card too so "Create All" can't hide them.
  const taxNotes = useMemo(
    () => entry.status === "ready" && entry.extracted
      ? aiImportTaxWarnings(entry.type, entry.extracted, customers, billFirm(entry) || undefined)
      : [],
    [entry, customers],
  );

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      className="elevated-card rounded-xl overflow-hidden"
    >
      {/* Card header — always visible */}
      <div className="p-3 flex items-center gap-3">
        {isPdf(entry.file) ? (
          <div aria-label="A PDF" className="w-12 h-12 rounded-lg shrink-0 bg-secondary/40 flex items-center justify-center">
            <FileText className="w-5 h-5 text-muted-foreground" />
          </div>
        ) : (
          <img
            src={entry.previewUrl}
            alt=""
            className="w-12 h-12 rounded-lg object-cover shrink-0 bg-secondary/40"
            onError={(e) => { (e.target as HTMLImageElement).style.visibility = "hidden"; }}
          />
        )}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <p className="text-[13px] font-semibold text-foreground truncate">{entry.file.name}</p>
            {/* Key index badge — only when multiple keys are configured.
                With one key the "#1/1" is just noise. */}
            {entry.keyIndex && entry.keyTotal && entry.keyTotal > 1 && (
              <span
                className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-primary/15 text-primary tracking-wider shrink-0"
                title={`Gemini key ${entry.keyIndex} of ${entry.keyTotal} (others may be cooled down)`}
              >
                Key #{entry.keyIndex}/{entry.keyTotal}
              </span>
            )}
            {entry.interFirm && (
              <span
                className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-chart-3/15 text-chart-3 tracking-wider shrink-0"
                title={`Both parties are your firms — creates OUTWARD for ${entry.matchedBusiness?.name} + INWARD for ${entry.interFirmBuyer?.name}`}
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
          </div>
          <p className="text-[11px] text-muted-foreground">
            {(entry.file.size / 1024 / 1024).toFixed(2)}MB
            {entry.extracted && ` · ${entry.extracted.line_items.length} item${entry.extracted.line_items.length === 1 ? "" : "s"} · ${formatCurrency(lineItemsTotal)}`}
            {entry.matchedBusiness && ` · ${entry.matchedBusiness.name}`}
          </p>
        </div>
        <span className={cn("text-[10px] font-bold uppercase px-2 py-1 rounded-md flex items-center gap-1", statusColor[entry.status])}>
          {entry.status === "processing" && <Loader2 className="w-3 h-3 animate-spin" />}
          {entry.status === "created" && <CheckCircle className="w-3 h-3" />}
          {entry.status === "duplicate" && <CheckCircle className="w-3 h-3" />}
          {entry.status === "error" && <AlertTriangle className="w-3 h-3" />}
          {statusLabel[entry.status]}
        </span>
        {entry.status === "pending" && (
          <button onClick={onProcess} className="premium-btn-outline text-[11px] h-8">
            <Sparkles className="w-3.5 h-3.5" /> Process
          </button>
        )}
        {entry.status === "ready" && (
          <button
            onClick={() => onUpdate({ expanded: !entry.expanded })}
            className="premium-btn-ghost text-[11px] h-8"
          >
            {entry.expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            {entry.expanded ? "Collapse" : "Review"}
          </button>
        )}
        {entry.status === "error" && (
          <button onClick={onProcess} className="premium-btn-outline text-[11px] h-8 border-warning/30 text-warning">
            <RefreshCw className="w-3.5 h-3.5" /> Retry
          </button>
        )}
        {(entry.status === "created" || entry.status === "duplicate") && entry.createdInvoiceId && (
          <Link
            to={`/billing/invoice/${entry.createdInvoiceId}`}
            className="text-[11px] text-primary font-semibold hover:underline"
            title={entry.status === "duplicate" ? "Open the existing invoice" : "Open the newly created invoice"}
          >
            View →
          </Link>
        )}
        {entry.status !== "processing" && entry.status !== "created" && (
          <button
            onClick={onRemove}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors"
            title="Remove"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {entry.status === "error" && entry.errorMsg && (
        <div className="px-3 pb-3 text-[11px] text-destructive bg-destructive/5 -mt-1">
          {entry.errorMsg}
        </div>
      )}
      {entry.status === "duplicate" && entry.onFile && (
        <div className="px-3 pb-3 text-[11px] text-chart-3 -mt-1">{entry.onFile}</div>
      )}

      {/* Inline review form — appears when expanded */}
      <AnimatePresence>
        {entry.expanded && entry.extracted && entry.status === "ready" && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden border-t border-border/40"
          >
            <ReviewForm
              entry={entry}
              businesses={businesses}
              customers={customers}
              taxNotes={taxNotes}
              onUpdate={onUpdate}
              onUpdateExtracted={onUpdateExtracted}
              onCreate={onCreate}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

// ── review form ─────────────────────────────────────────────────────

function ReviewForm({
  entry, businesses, customers, taxNotes, onUpdate, onUpdateExtracted, onCreate,
}: {
  entry: FileEntry;
  businesses: Array<{ id: number | string; name: string; gst_number?: string }>;
  /** Existing customers for the name autocomplete: picking one fills GSTIN and address, instead of a near-duplicate name. */
  customers: Customer[];
  taxNotes: TaxWarning[];
  onUpdate: (patch: Partial<FileEntry>) => void;
  onUpdateExtracted: (ex: Extracted) => void;
  onCreate: () => Promise<boolean>;
}) {
  const ex = entry.extracted!;
  const [creating, setCreating] = useState(false);

  const handleCreate = async () => {
    setCreating(true);
    await onCreate();
    setCreating(false);
  };

  const updateLine = (i: number, key: keyof LineItem, val: unknown) => {
    const next = [...ex.line_items];
    next[i] = { ...next[i], [key]: val } as LineItem;
    onUpdateExtracted({ ...ex, line_items: next });
  };

  // What the server will store, not the amounts the AI read: it recomputes
  // every AI line from quantity x rate x (1 + r) (M19).
  const lineItemsTotal = ex.line_items.reduce((s, li) => s + bookedAmount(li, entry.type), 0);
  const taxBooked = ex.line_items.reduce((s, li) => s + bookedTax(li, entry.type), 0);
  const unrated = linesWithoutRate(ex.line_items);

  return (
    <div className="p-4 space-y-4 bg-secondary/5">
      {/* Business + invoice type controls */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
            Business {entry.matchedBusiness && <span className="text-success normal-case font-normal">· auto-detected</span>}
          </label>
          {/* Locked on an inter-firm bill, the seller firm's sale and the buyer firm's purchase: switched to the
              buyer, a firm sold to and bought from itself (A-13). */}
          <select
            value={entry.businessOverrideId}
            onChange={(e) => onUpdate({ businessOverrideId: e.target.value })}
            disabled={entry.interFirm}
            className="premium-select w-full text-[12px]"
          >
            <option value="">Select business</option>
            {businesses.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
          {!entry.matchedBusiness && ex.recipient_gst_number && (
            <p className="text-[10px] text-warning">
              GSTIN {ex.recipient_gst_number} on invoice doesn't match any of your businesses — pick manually.
            </p>
          )}
        </div>
        <div className="space-y-1">
          <label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Invoice Type</label>
          {entry.interFirm ? (
            /* Inter-firm bills produce BOTH entries — direction toggle
               would be misleading, so show what will happen instead. */
            <div className="h-9 px-3 rounded-lg bg-chart-3/10 border border-chart-3/25 flex items-center gap-1.5 text-[11px] text-chart-3 font-medium">
              Inter-firm: Sale ({entry.matchedBusiness?.name?.split(" ")[0]}) + Purchase ({entry.interFirmBuyer?.name?.split(" ")[0]})
            </div>
          ) : (
          <div className="flex rounded-lg overflow-hidden border border-border/60 h-9">
            <button
              onClick={() => onUpdate({ type: "outward" })}
              className={cn("flex-1 text-[11px] font-semibold transition-all",
                entry.type === "outward" ? "bg-success/15 text-success" : "text-muted-foreground hover:bg-secondary/30")}
            >
              Sale
            </button>
            <button
              onClick={() => onUpdate({ type: "inward" })}
              className={cn("flex-1 text-[11px] font-semibold transition-all",
                entry.type === "inward" ? "bg-warning/15 text-warning" : "text-muted-foreground hover:bg-secondary/30")}
            >
              Purchase
            </button>
          </div>
          )}
        </div>
      </div>

      {/* Invoice meta */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Invoice Number" value={ex.invoice_number}
          onChange={(v) => onUpdateExtracted({ ...ex, invoice_number: v })} />
        <div>
          <Field label="Invoice Date" type="date" value={ex.invoice_date}
            onChange={(v) => onUpdateExtracted({ ...ex, invoice_date: v })} />
          {/* What the reader saw, when it wasn't a date the box can hold (A-18). */}
          {!ex.invoice_date && ex.invoice_date_as_read && (
            <p className="mt-1 text-[10px] text-muted-foreground">Read as: {ex.invoice_date_as_read}</p>
          )}
        </div>
      </div>

      {/* Customer (supplier for purchase) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <CustomerNameField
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
        <Field label="GSTIN" value={ex.customer_gst_number}
          onChange={(v) => onUpdateExtracted({ ...ex, customer_gst_number: v })}
          warning={gstinWarning(ex) || undefined} />
      </div>

      {/* Line items — compact table */}
      <div className="space-y-1">
        <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
          Line Items · {ex.line_items.length}
        </p>
        <div className="space-y-1.5">
          {ex.line_items.map((li, i) => (
            <div key={i} className="grid grid-cols-12 gap-1.5 items-end p-2 rounded-lg bg-background/40">
              <div className="col-span-12 sm:col-span-5">
                <input type="text" value={li.product_name} onChange={(e) => updateLine(i, "product_name", e.target.value)}
                  className="premium-input h-8 w-full text-[11px]" placeholder="Product" />
              </div>
              <div className="col-span-3 sm:col-span-1">
                <input type="number" value={li.quantity} step="0.001" onChange={(e) => updateLine(i, "quantity", Number(e.target.value))}
                  className="premium-input h-8 w-full text-[11px] text-center" placeholder="Qty" />
              </div>
              <div className="col-span-3 sm:col-span-2">
                <input type="number" value={li.rate} step="0.01" onChange={(e) => updateLine(i, "rate", Number(e.target.value))}
                  className="premium-input h-8 w-full text-[11px]" placeholder="Rate" />
              </div>
              <div className="col-span-3 sm:col-span-1">
                {/* A slab, never a rounded number: 0.25% showed as "0.3" and saved as 0.003 (M19). */}
                <select value={rateChoice(li)} onChange={(e) => updateLine(i, "gst_tax_rate", rateFromChoice(e.target.value))}
                  className="premium-select h-8 w-full text-[11px] text-center" aria-label="GST rate">
                  <option value="">GST%</option>
                  {GST_SLABS.map((slab) => <option key={slab} value={String(slab)}>{slab}%</option>)}
                </select>
              </div>
              <div className="col-span-3 sm:col-span-2 text-right" title="The amount that will be stored: quantity x rate plus GST">
                <p className="h-8 leading-8 text-[11px] tabular-nums font-semibold">{formatMoney(bookedAmount(li, entry.type))}</p>
                {Math.abs((li.amount || 0) - bookedAmount(li, entry.type)) > 1 && (
                  <p className="text-[10px] text-warning tabular-nums">bill shows {formatMoney(li.amount || 0)}</p>
                )}
              </div>
              <div className="col-span-12 sm:col-span-1 flex justify-end">
                <button
                  onClick={() => onUpdateExtracted({ ...ex, line_items: ex.line_items.filter((_, idx) => idx !== i) })}
                  className="w-7 h-7 rounded-md flex items-center justify-center text-destructive/70 hover:bg-destructive/10"
                  title="Remove row"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
          <button
            onClick={() => onUpdateExtracted({
              ...ex,
              line_items: [...ex.line_items, { product_name: "", quantity: 1, rate: 0, hsn_code: "", gst_tax_rate: null, amount: 0 }],
            })}
            className="text-[11px] text-primary font-semibold flex items-center gap-1 hover:underline"
          >
            <Plus className="w-3 h-3" /> Add row
          </button>
        </div>
      </div>

      {/* The bill form's tax warnings: they never stop the bill being created. */}
      <TaxWarningList warnings={taxNotes} />

      {/* Totals + action */}
      <div className="flex items-center justify-between gap-3 pt-2 border-t border-border/40">
        <div className="text-[11px] text-muted-foreground">
          Total: <span className="font-semibold text-foreground tabular-nums">{formatCurrency(lineItemsTotal)}</span>
          {/* The bill's own total where it differs (A-06). */}
          {totalDiffers(ex, entry.type) && (
            <span className="ml-1.5 text-warning">(bill total {formatMoney(Number(ex.total_amount))})</span>
          )}
          {/* The tax that will be booked; the bill's own heads only where they differ. */}
          <span className="ml-3">GST: {formatCurrency(taxBooked)}</span>
          {taxDiffers(ex, entry.type) && (
            <span className="ml-1.5 text-warning">
              (bill shows {[["CGST", ex.cgst_total], ["SGST", ex.sgst_total], ["IGST", ex.igst_total]]
                .filter(([, v]) => Number(v) > 0).map(([k, v]) => `${k} ${formatCurrency(Number(v))}`).join(" · ")})
            </span>
          )}
        </div>
        {unrated > 0 && (
          <span className="text-[11px] text-warning">Pick a GST rate for {unrated} line{unrated === 1 ? "" : "s"}</span>
        )}
        <button
          onClick={handleCreate}
          disabled={creating || !entry.businessOverrideId || unrated > 0}
          className="premium-btn-primary text-[12px] h-9 disabled:opacity-50"
        >
          {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
          {creating ? "Creating…" : "Create Invoice"}
        </button>
      </div>

      {entry.errorMsg && (
        <p className="text-[11px] text-destructive">{entry.errorMsg}</p>
      )}
    </div>
  );
}

// ── small editable field ────────────────────────────────────────────

function Field({ label, value, onChange, type = "text", warning }: {
  label: string; value: string; onChange: (v: string) => void; type?: string; warning?: string;
}) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">{label}</label>
      <input
        id={id}
        type={type}
        value={value || ""}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={warning ? `${id}-warning` : undefined}
        className="premium-input h-9 w-full text-[12px]"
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
function CustomerNameField({ value, customers, onChange, onPick }: {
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
    <div className="space-y-1" ref={wrapRef}>
      <label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
        Customer Name
        {exact ? <span className="text-success normal-case font-normal ml-1">· existing</span>
               : (value || "").trim() ? <span className="text-warning normal-case font-normal ml-1">· new</span> : null}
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
          className="premium-input h-9 w-full text-[12px]"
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
