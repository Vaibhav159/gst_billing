import { logger } from "@/utils/logger";
import { useState, useEffect, useRef, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Html5Qrcode } from "html5-qrcode";
import {
  QrCode, Camera, CameraOff, CheckCircle2, XCircle,
  FileText, Loader2, RefreshCw, AlertTriangle,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import Breadcrumbs from "@/components/Breadcrumbs";
import { cn } from "@/utils/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import { formatCurrency, formatDate } from "@/utils/mockData";
import { formatMoney } from "@/utils/money";
import { fetchAllPages, mapDjangoInvoice } from "@/hooks/useDataStore";
import type { Business } from "@/hooks/useDataStore";
import type { DjangoInvoice } from "@/types/api";
import type { Invoice } from "@/utils/mockData";

type ScanResult = {
  invoiceNumber: string;
  gstNumber: string;
  // An old Bulk PDF code names the firm instead of its GSTIN.
  firmName: string;
  date: string;
  total: string;
  // A bill number typed in, not scanned (B-40).
  typed?: boolean;
};

type VerifyState =
  | { status: "idle" }
  | { status: "scanning" }
  | { status: "searching"; data: ScanResult }
  | { status: "found"; data: ScanResult; invoice: Invoice }
  | { status: "several"; data: ScanResult; invoices: Invoice[] }
  | { status: "not_found"; data: ScanResult }
  // The lookup failed (no connection, or the server's error): a genuine bill read "Not Found" (review of B-19, S5).
  | { status: "failed"; data: ScanResult };

/**
 * The bills a QR code names (B-19): that number exactly, of the firm whose GSTIN the code carries (an old Bulk PDF
 * code names the firm instead), on the code's date. A GSTIN or a firm name that isn't one of ours matches none of our
 * bills. It searched for the number and took the first of 5 with that number, from any firm and any year: KIRAN's #12
 * of 2025 came back as MEERA's #12 of 2026, and a real #5 was missing from the 5 of 141 numbers containing a 5.
 */
async function findScannedBills(scan: ScanResult, ourFirms: () => Promise<Business[]>): Promise<Invoice[]> {
  if (!scan.invoiceNumber) return [];
  const params = new URLSearchParams({ invoice_number: scan.invoiceNumber, page_size: "200" });
  let firmIds: string[] | null = null;
  if (scan.gstNumber || scan.firmName) {
    const gstin = scan.gstNumber.trim().toUpperCase();
    const name = scan.firmName.trim().toLowerCase();
    const firms = await ourFirms();
    firmIds = firms
      .filter((b) => (gstin ? (b.gst_number || "").trim().toUpperCase() === gstin : (b.name || "").trim().toLowerCase() === name))
      .map((b) => String(b.id));
    if (firmIds.length === 0) return [];
    if (firmIds.length === 1) params.set("business_id", firmIds[0]);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(scan.date)) {
    params.set("start_date", scan.date);
    params.set("end_date", scan.date);
  }
  return (await fetchAllPages<DjangoInvoice>(`invoices/?${params.toString()}`))
    .map(mapDjangoInvoice)
    .filter((inv) => inv.invoiceNumber === scan.invoiceNumber && (!firmIds || firmIds.includes(inv.businessId)));
}

export default function QRScanner() {
  const isMobile = useIsMobile();
  const [cameraActive, setCameraActive] = useState(false);
  // The browser gave the page no camera (B-40): it left a black box with no words and no buttons.
  const [cameraError, setCameraError] = useState(false);
  const [typedNumber, setTypedNumber] = useState("");
  const [verifyState, setVerifyState] = useState<VerifyState>({ status: "idle" });
  const scannerRef = useRef<Html5Qrcode | null>(null);
  // The firms, asked for once a visit and shared by every scan and typed number (review of B-19, S1): each scan asked
  // again, and the list sums every firm's bills and reads its signature. A failure is asked again next time.
  const firmsRef = useRef<Promise<Business[]> | null>(null);
  const ourFirms = () => {
    if (!firmsRef.current) {
      firmsRef.current = fetchAllPages<Business>("businesses/").catch((e) => { firmsRef.current = null; throw e; });
    }
    return firmsRef.current;
  };
  const containerRef = useRef<HTMLDivElement>(null);

  const parseScanData = (raw: string): ScanResult | null => {
    if (!raw || !raw.trim()) return null;
    const trimmed = raw.trim();

    // Try JSON format first (from InvoiceQRCode or TallyInvoicePDF)
    try {
      const json = JSON.parse(trimmed);
      if (json.inv || json.invoiceNumber || json.invoice_number) {
        return {
          invoiceNumber: String(json.inv || json.invoiceNumber || json.invoice_number || ""),
          gstNumber: String(json.gst || ""),
          firmName: String(json.biz || ""),
          date: json.dt || json.date || "",
          total: String(json.amt || json.total || ""),
        };
      }
    } catch { /* not JSON */ }

    // Pipe-separated format: invoiceNumber|gstNumber|date|total
    const parts = trimmed.split("|");
    if (parts.length >= 2) {
      return {
        invoiceNumber: parts[0],
        gstNumber: parts[1] || "",
        firmName: "",
        date: parts[2] || "",
        total: parts[3] || "",
      };
    }

    // Plain invoice number
    if (trimmed.length > 0 && trimmed.length < 50) {
      return { invoiceNumber: trimmed, gstNumber: "", firmName: "", date: "", total: "" };
    }

    return null;
  };

  // Each lookup is numbered, and only the last one's answer shown (review of B-40, S3): "12" verified, corrected to
  // "5" and verified again, and when 12's answer came last the box said 5 and the card "3 invoices numbered 12".
  const lookupRef = useRef(0);

  // "Verified" only for the one bill the code names; several (a code with no firm or date) are listed to pick from.
  const lookupInvoice = async (asked: ScanResult) => {
    const lookup = ++lookupRef.current;
    const answer = (state: VerifyState) => { if (lookup === lookupRef.current) setVerifyState(state); };
    setVerifyState({ status: "searching", data: asked });
    try {
      let data = asked;
      let bills = await findScannedBills(data, ourFirms);
      // The number is matched exactly, as the server matches it: a typed "kgh/2026-27/12", or a phone's "Kgh/…", was
      // "Not Found" for KGH/2026-27/12. One more try in capitals, only then (review of B-40, m3).
      if (!bills.length && asked.typed && asked.invoiceNumber !== asked.invoiceNumber.toUpperCase()) {
        const capitals = { ...asked, invoiceNumber: asked.invoiceNumber.toUpperCase() };
        bills = await findScannedBills(capitals, ourFirms);
        if (bills.length) data = capitals;
      }
      if (bills.length === 1) {
        answer({ status: "found", data, invoice: bills[0] });
      } else if (bills.length > 1) {
        answer({ status: "several", data, invoices: bills });
      } else {
        answer({ status: "not_found", data });
      }
    } catch {
      answer({ status: "failed", data: asked });
    }
  };

  const startScanner = async () => {
    if (!containerRef.current) return;
    // A lookup on its way is retired, here and in resetScan: a typed number's "Invoice Verified" landed under the
    // camera started after it, with Stop Scanner and Scan Again both showing (review of B-40, F2).
    lookupRef.current += 1;
    setCameraError(false);
    try {
      const scanner = new Html5Qrcode("qr-reader");
      scannerRef.current = scanner;
      setCameraActive(true);
      setVerifyState({ status: "scanning" });
      await scanner.start(
        { facingMode: "environment" },
        {
          fps: 10,
          qrbox: { width: 250, height: 250 },
          aspectRatio: 1,
        },
        (decodedText) => {
          const data = parseScanData(decodedText);
          if (data) {
            stopScanner();
            lookupInvoice(data);
          }
        },
        () => { /* ignore errors during scanning */ }
      );
    } catch (err) {
      logger.error("Camera error", err);
      try { scannerRef.current?.clear(); } catch { /* it never started */ }
      scannerRef.current = null;
      setCameraActive(false);
      // "scanning" hid the Start button and the help, and nothing said why.
      setCameraError(true);
      setVerifyState({ status: "idle" });
    }
  };

  // A bill number typed instead of scanned: the same lookup (B-40), so several bills of the number are listed.
  const verifyTyped = (e: FormEvent) => {
    e.preventDefault();
    const invoiceNumber = typedNumber.trim();
    if (invoiceNumber) lookupInvoice({ invoiceNumber, gstNumber: "", firmName: "", date: "", total: "", typed: true });
  };

  const stopScanner = async () => {
    if (scannerRef.current) {
      try {
        await scannerRef.current.stop();
        scannerRef.current.clear();
      } catch { /* ignore */ }
      scannerRef.current = null;
    }
    setCameraActive(false);
  };

  const resetScan = () => {
    lookupRef.current += 1;
    setVerifyState({ status: "idle" });
    stopScanner();
  };

  useEffect(() => {
    return () => { stopScanner(); };
  }, []);

  return (
    <div className={cn("space-y-6 max-w-3xl mx-auto animate-fade-in", isMobile ? "p-4 pb-24" : "p-6 lg:p-8")}>
      <Breadcrumbs items={[{ label: "Invoices", href: "/billing/invoice/list" }, { label: "QR Scanner" }]} />

      {/* Header */}
      <div className="flex items-center gap-4">
        <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-chart-3/20 to-chart-3/5 border border-chart-3/20 flex items-center justify-center">
          <QrCode className="w-5 h-5 text-chart-3" />
        </div>
        <div>
          <h1 className={cn("font-display font-bold text-foreground tracking-tight", isMobile ? "text-xl" : "text-3xl")}>
            Invoice QR Scanner
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Scan a QR code from a printed invoice to verify it
          </p>
        </div>
      </div>

      {/* Scanner Area */}
      <div className="elevated-card rounded-2xl overflow-hidden">
        <div className="p-6 space-y-4">
          {/* Camera Preview */}
          <div
            ref={containerRef}
            className={cn(
              "relative rounded-xl overflow-hidden bg-black/95 mx-auto",
              isMobile ? "aspect-square max-w-[300px]" : "aspect-square max-w-[400px]"
            )}
          >
            <div id="qr-reader" className="w-full h-full" />
            {!cameraActive && cameraError && (
              <div className="absolute inset-0 flex flex-col justify-center gap-3 p-5 bg-card">
                <p className="text-[13px] font-semibold text-warning">Camera unavailable</p>
                <p className="text-[12px] text-foreground/80">Allow the camera for this site, or type the bill number.</p>
                <form onSubmit={verifyTyped} className="flex flex-wrap gap-2">
                  <input
                    value={typedNumber}
                    onChange={(e) => setTypedNumber(e.target.value)}
                    aria-label="Bill number"
                    placeholder="Bill number"
                    // Bill numbers are capitals and codes: a phone shouldn't change them as they're typed.
                    autoCapitalize="characters"
                    autoCorrect="off"
                    spellCheck={false}
                    className="premium-input flex-1 min-w-[7rem]"
                  />
                  <button type="submit" className="premium-btn-primary text-[13px]">Verify</button>
                  <button type="button" onClick={startScanner} className="premium-btn-outline text-[13px]">Try again</button>
                </form>
              </div>
            )}
            {!cameraActive && !cameraError && verifyState.status === "idle" && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-secondary/20">
                <div className="w-20 h-20 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center">
                  <Camera className="w-8 h-8 text-primary" />
                </div>
                <p className="text-sm text-muted-foreground">Start camera to scan</p>
              </div>
            )}
            {cameraActive && (
              <div className="absolute inset-0 pointer-events-none">
                <div className="absolute inset-0 flex items-center justify-center">
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="w-[250px] h-[250px] border-2 border-primary/50 rounded-lg relative"
                  >
                    {/* Corner accents */}
                    <div className="absolute -top-0.5 -left-0.5 w-6 h-6 border-t-2 border-l-2 border-primary rounded-tl" />
                    <div className="absolute -top-0.5 -right-0.5 w-6 h-6 border-t-2 border-r-2 border-primary rounded-tr" />
                    <div className="absolute -bottom-0.5 -left-0.5 w-6 h-6 border-b-2 border-l-2 border-primary rounded-bl" />
                    <div className="absolute -bottom-0.5 -right-0.5 w-6 h-6 border-b-2 border-r-2 border-primary rounded-br" />
                    {/* Scanning line */}
                    <motion.div
                      initial={{ top: 0 }}
                      animate={{ top: "100%" }}
                      transition={{ duration: 2, repeat: Infinity, ease: "linear" }}
                      className="absolute left-0 right-0 h-0.5 bg-gradient-to-r from-transparent via-primary to-transparent"
                    />
                  </motion.div>
                </div>
              </div>
            )}
          </div>

          {/* Controls */}
          <div className="flex items-center justify-center gap-3">
            {!cameraActive && !cameraError && verifyState.status === "idle" && (
              <button onClick={startScanner} className="premium-btn-primary text-[13px] gap-2">
                <Camera className="w-4 h-4" /> Start Scanner
              </button>
            )}
            {cameraActive && (
              // Back to the start, as a camera failure is: stopping only the camera left "scanning", a black box with no
              // words or buttons (review of B-40, m2).
              <button onClick={resetScan} className="premium-btn-outline text-[13px] gap-2 border-destructive/30 text-destructive">
                <CameraOff className="w-4 h-4" /> Stop Scanner
              </button>
            )}
            {(verifyState.status === "found" || verifyState.status === "several" || verifyState.status === "not_found" || verifyState.status === "failed") && (
              <button onClick={() => { resetScan(); setTimeout(startScanner, 200); }} className="premium-btn-ghost text-[13px] gap-2">
                <RefreshCw className="w-4 h-4" /> Scan Again
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Result Area */}
      <AnimatePresence mode="wait">
        {verifyState.status === "searching" && (
          <motion.div
            key="searching"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="elevated-card rounded-2xl p-6"
          >
            <div className="flex flex-col items-center gap-3 py-4">
              <Loader2 className="w-8 h-8 animate-spin text-primary" />
              <p className="text-sm text-muted-foreground">
                Looking up invoice <span className="font-semibold text-foreground">{verifyState.data.invoiceNumber}</span>...
              </p>
            </div>
          </motion.div>
        )}

        {verifyState.status === "found" && (
          <motion.div
            key="found"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="elevated-card rounded-2xl overflow-hidden border-success/30"
          >
            <div className="bg-success/8 px-6 py-4 border-b border-success/20 flex items-center gap-3">
              <CheckCircle2 className="w-5 h-5 text-success" />
              <div>
                <h3 className="text-sm font-display font-bold text-success">Invoice Verified</h3>
                <p className="text-xs text-muted-foreground">This invoice was found in your records</p>
              </div>
            </div>
            <div className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Invoice #</p>
                  <p className="font-semibold text-primary">{verifyState.invoice.invoiceNumber}</p>
                </div>
                <div>
                  <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Date</p>
                  <p className="font-medium">{formatDate(verifyState.invoice.invoice_date)}</p>
                </div>
                <div>
                  <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Customer</p>
                  <p className="font-medium">{verifyState.invoice.customerName}</p>
                </div>
                <div>
                  <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Amount</p>
                  <p className="font-display font-bold text-foreground">{formatCurrency(verifyState.invoice.total)}</p>
                </div>
                <div>
                  <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Type</p>
                  <span className={cn("premium-badge text-[10px]", verifyState.invoice.type === "OUTWARD" ? "bg-success/12 text-success" : "bg-warning/12 text-warning")}>
                    {verifyState.invoice.type}
                  </span>
                </div>
                <div>
                  <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Items</p>
                  <p className="font-medium">{verifyState.invoice.lineItemCount}</p>
                </div>
              </div>

              {/* QR vs Actual comparison */}
              {verifyState.data.total && Number(verifyState.data.total) !== verifyState.invoice.total && (
                <div className="bg-warning/8 border border-warning/20 rounded-xl p-3 text-xs text-warning">
                  ⚠️ QR total (₹{verifyState.data.total}) differs from actual total ({formatCurrency(verifyState.invoice.total)})
                </div>
              )}

              <div className="flex gap-2 pt-2">
                <Link
                  to={`/billing/invoice/${verifyState.invoice.id}`}
                  className="premium-btn-primary text-[12px] flex-1"
                >
                  <FileText className="w-4 h-4" /> View Invoice
                </Link>
                <Link
                  to={`/billing/invoice/${verifyState.invoice.id}/print`}
                  className="premium-btn-ghost text-[12px]"
                >
                  Print
                </Link>
              </div>
            </div>
          </motion.div>
        )}

        {verifyState.status === "several" && (
          <motion.div
            key="several"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="elevated-card rounded-2xl overflow-hidden border-warning/30"
          >
            <div className="bg-warning/8 px-6 py-4 border-b border-warning/20 flex items-center gap-3">
              <AlertTriangle className="w-5 h-5 text-warning" />
              <div>
                <h3 className="text-sm font-display font-bold text-warning">
                  {verifyState.invoices.length} invoices numbered {verifyState.data.invoiceNumber}
                </h3>
                {/* A typed number has no code to blame (review of B-40, S4). */}
                <p className="text-xs text-muted-foreground">{verifyState.data.typed ? "" : "The code doesn't say which one. "}Pick the one on the paper.</p>
              </div>
            </div>
            <div className="divide-y divide-border/30">
              {verifyState.invoices.map((inv) => (
                <button
                  key={inv.id}
                  type="button"
                  onClick={() => setVerifyState({ status: "found", data: verifyState.data, invoice: inv })}
                  className="w-full flex items-center justify-between gap-3 px-6 py-3 text-left hover:bg-secondary/30 transition-colors"
                >
                  <div className="min-w-0">
                    <p className="text-[13px] font-semibold text-foreground truncate">{inv.businessName}</p>
                    <p className="text-[11px] text-muted-foreground truncate">
                      {inv.customerName} · {formatDate(inv.invoice_date)} · {inv.type}
                    </p>
                  </div>
                  <span className="text-[13px] font-display font-bold text-foreground tabular-nums shrink-0">{formatMoney(inv.total)}</span>
                </button>
              ))}
            </div>
          </motion.div>
        )}

        {verifyState.status === "failed" && (
          <motion.div
            key="failed"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="elevated-card rounded-2xl overflow-hidden border-warning/30"
          >
            <div className="bg-warning/8 px-6 py-4 flex items-center gap-3">
              <AlertTriangle className="w-5 h-5 text-warning" />
              <div>
                <h3 className="text-sm font-display font-bold text-warning">Couldn't check the bill</h3>
                <p className="text-xs text-muted-foreground">Check the connection and try again.</p>
              </div>
            </div>
          </motion.div>
        )}

        {verifyState.status === "not_found" && (
          <motion.div
            key="not_found"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="elevated-card rounded-2xl overflow-hidden border-destructive/30"
          >
            <div className="bg-destructive/8 px-6 py-4 border-b border-destructive/20 flex items-center gap-3">
              <XCircle className="w-5 h-5 text-destructive" />
              <div>
                <h3 className="text-sm font-display font-bold text-destructive">Invoice Not Found</h3>
                <p className="text-xs text-muted-foreground">No matching invoice in your records</p>
              </div>
            </div>
            <div className="p-6 space-y-3">
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <p className="text-[10px] text-muted-foreground uppercase tracking-wider">{verifyState.data.typed ? "Invoice #" : "Scanned Invoice #"}</p>
                  <p className="font-semibold text-foreground">{verifyState.data.invoiceNumber}</p>
                </div>
                {(verifyState.data.gstNumber || verifyState.data.firmName) && (
                  <div>
                    <p className="text-[10px] text-muted-foreground uppercase tracking-wider">{verifyState.data.gstNumber ? "GSTIN" : "Firm"}</p>
                    <p className="font-mono text-xs">{verifyState.data.gstNumber || verifyState.data.firmName}</p>
                  </div>
                )}
                {verifyState.data.date && (
                  <div>
                    <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Date</p>
                    <p className="font-medium">{verifyState.data.date}</p>
                  </div>
                )}
                {verifyState.data.total && (
                  <div>
                    <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Total</p>
                    <p className="font-medium">₹{verifyState.data.total}</p>
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* How it works */}
      {verifyState.status === "idle" && (
        <div className="elevated-card rounded-2xl p-5 space-y-3">
          <h3 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">How it works</h3>
          <ol className="space-y-2.5 text-[12px] text-muted-foreground">
            {[
              // Under the no-camera panel Start Scanner is hidden; its Try again starts the camera (review of B-40, S4).
              cameraError ? "Click \"Try again\" to activate your camera" : "Click \"Start Scanner\" to activate your camera",
              "Point the camera at the QR code on a printed invoice",
              "The scanner will automatically detect and decode the QR",
              "The invoice will be verified against your records",
            ].map((step, i) => (
              <li key={i} className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-lg bg-chart-3/10 flex items-center justify-center text-[10px] font-bold text-chart-3 shrink-0 mt-0.5">
                  {i + 1}
                </span>
                {step}
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
