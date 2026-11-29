import { useParams, Link, useSearchParams } from "react-router-dom";
import { useInvoice, useBusinesses, useCustomer } from "@/hooks/useDataStore";
import { ArrowLeft, Download, Loader2, Printer, Share2, MessageCircle } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";
import { usePermission } from "@/hooks/usePermission";
import { cn } from "@/utils/utils";
import { pdf, type DocumentProps } from "@react-pdf/renderer";
import TallyInvoicePDF from "@/components/TallyInvoicePDF";
import InvoiceHTMLPreview from "@/components/InvoiceHTMLPreview";
import { billedTo } from "@/utils/billedTo";
import { useState, useEffect, useMemo, useRef, type ReactElement } from "react";
import QRCode from "qrcode";
import { useToast } from "@/hooks/use-toast";
import { ALL_COPIES, invoiceQrText, isInwardDocument, withSignatureForPdf, type InvoiceCopy } from "@/utils/printDocument";
import { invoiceShareText, whatsappNumber } from "@/utils/shareInvoice";
import { logger } from "@/utils/logger";
import { invoicePdfName } from "@/utils/pdfFileName";

// The copies a sales bill prints in (CGST Rule 48); the short names fit a phone.
type CopyChoice = InvoiceCopy | "all";
const COPY_CHOICES: Array<{ value: CopyChoice; label: string; short: string }> = [
  { value: "original", label: "Original for recipient", short: "Original" },
  { value: "duplicate", label: "Duplicate for transporter", short: "Duplicate" },
  { value: "triplicate", label: "Triplicate for supplier", short: "Triplicate" },
  { value: "all", label: "All three", short: "All three" },
];

export default function InvoicePrintTally() {
  const { id } = useParams<{ id: string }>();
  const isMobile = useIsMobile();
  const { canCreate } = usePermission();
  // ?share=1 — arriving straight from "Confirm & Save" on the phone. All three
  // "Share PDF" buttons navigate to /print?share=1, but /print serves THIS
  // page, which never read the param; the auto-share lived on the classic print
  // page, which nothing linked to. Consumed on first use so a reload never re-fires.
  const [searchParams, setSearchParams] = useSearchParams();
  const wantAutoShare = searchParams.get("share") === "1";
  const { item: inv, isLoading: isLoadingInvoice } = useInvoice(id);
  const { items: businesses, isLoading: isLoadingBiz } = useBusinesses();
  // The bill's own customer, by id: from a list of the first 1,000 a later buyer was missing, and the page said
  // "Business or customer not found" (B-08). Their record gives the mobile to send to.
  const { item: record, isLoading: isLoadingCust } = useCustomer(inv?.customerId);
  const [downloading, setDownloading] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | undefined>();
  const [copyChoice, setCopyChoice] = useState<CopyChoice>("original");
  const { toast } = useToast();

  const biz = inv ? businesses.find((b) => String(b.id) === String(inv.businessId)) : undefined;
  // The buyer as on the bill (B-27), with the record's mobile to send to. Memoised: a new object every render made
  // the PDF again, and the preview never came.
  const customer = useMemo(() => (inv ? billedTo(inv, record) : undefined), [inv, record]);

  useEffect(() => {
    if (!inv || !biz) return;
    QRCode.toDataURL(invoiceQrText(inv, biz), { width: 150, margin: 1 }).then(setQrDataUrl).catch(() => {});
  }, [inv, biz]);

  // PDF, WhatsApp and Share go to the customer, so they always carry the Original; Print makes the copies picked.
  // Memoised: usePdfOf renders a PDF again whenever it is handed a new document.
  const bizWithSig = useMemo(() => withSignatureForPdf(biz), [biz]);
  const originalDoc = useMemo(
    () => inv && biz && customer
      ? <TallyInvoicePDF invoice={inv} business={bizWithSig} customer={customer} qrDataUrl={qrDataUrl} copies={["original"]} />
      : null,
    [inv, biz, customer, bizWithSig, qrDataUrl],
  );
  const printDoc = useMemo(
    () => copyChoice !== "original" && inv && biz && customer
      ? <TallyInvoicePDF invoice={inv} business={bizWithSig} customer={customer} qrDataUrl={qrDataUrl} copies={copyChoice === "all" ? ALL_COPIES : [copyChoice]} />
      : originalDoc,
    [copyChoice, originalDoc, inv, biz, customer, bizWithSig, qrDataUrl],
  );
  const originalPdf = usePdfOf(originalDoc);
  const copiesPdf = usePdfOf(printDoc === originalDoc ? null : printDoc);
  const printPdf = printDoc === originalDoc ? originalPdf : copiesPdf;

  if (isLoadingInvoice || isLoadingBiz || (inv?.customerId && isLoadingCust)) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-8 space-y-4">
        <Loader2 className="w-10 h-10 animate-spin text-primary" />
        <p className="text-sm font-medium text-muted-foreground animate-pulse">Preparing invoice for print...</p>
      </div>
    );
  }

  if (!inv) return <div className="p-8 text-muted-foreground">Invoice not found.</div>;
  if (!biz || !customer) return <div className="p-8 text-muted-foreground">Business or customer not found.</div>;

  // "Ramesh-Soni_30_LODHA_2026-27.pdf", not "30.pdf": #30 exists in every firm and year (UX2), named for the party
  // the PDF is made out to, as in a ZIP.
  const fileName = invoicePdfName(inv, biz, { party: customer });
  // A purchase record is the supplier's invoice: there are no copies of it for us to mark.
  const picker = !isInwardDocument(inv) && (
    <label className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
      Print copy
      <select
        value={copyChoice}
        onChange={(e) => setCopyChoice(e.target.value as CopyChoice)}
        // A phone keeps a 40 px box to tap (review of D-07).
        className={cn("premium-select w-auto text-[13px]", isMobile ? "h-10" : "h-9")}
      >
        {COPY_CHOICES.map((c) => <option key={c.value} value={c.value}>{isMobile ? c.short : c.label}</option>)}
      </select>
    </label>
  );

  const handleDownload = (blob: Blob | null) => {
    if (!blob) return;
    setDownloading(true);
    const url = URL.createObjectURL(blob);
    const a = window.document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
    setDownloading(false);
    toast({ title: "PDF Downloaded", description: inv.invoiceNumber });
  };

  // The PDF that Print makes and the preview shows; on a phone the preview is an HTML facsimile of the same figures.
  const preview = () => {
    if (printPdf.loading) {
      return (
        <div className="flex flex-col items-center justify-center py-16 px-6 text-center gap-3">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
          <p className="text-sm text-muted-foreground">Generating PDF preview…</p>
        </div>
      );
    }
    if (!printPdf.url) {
      return (
        <div className="flex flex-col items-center justify-center py-16 px-6 text-center gap-4">
          <p className="text-sm text-muted-foreground">Could not generate preview. Use the PDF button above.</p>
        </div>
      );
    }
    if (isMobile) {
      // Mobile browsers ignore PDF iframes, so show an HTML facsimile
      // of the same figures instead of a download-only dead end.
      return (
        <div className="p-4 pb-10">
          <InvoiceHTMLPreview invoice={inv} business={biz} customer={customer} />
        </div>
      );
    }
    return (
      <iframe
        src={`${printPdf.url}#toolbar=0&navpanes=0`}
        title="Invoice PDF Preview"
        className="w-full border-none"
        style={{ minHeight: "calc(100vh - 60px)" }}
      />
    );
  };
  const { blob, loading } = originalPdf;
  const printBill = () => {
    if (!printPdf.blob) return;
    const url = URL.createObjectURL(printPdf.blob);
    const printWindow = window.open(url);
    if (printWindow) {
      printWindow.addEventListener("load", () => {
        printWindow.print();
      });
    }
  };
  const sendWhatsApp = async () => {
    if (!blob) return;
    handleDownload(blob);
    const phone = whatsappNumber(customer?.mobile_number);
    const msg = encodeURIComponent(invoiceShareText(inv));
    const waUrl = phone ? `https://wa.me/${phone}?text=${msg}` : `https://wa.me/?text=${msg}`;
    window.open(waUrl, "_blank");
    toast({ title: "PDF downloaded", description: "Attach the PDF in WhatsApp" });
  };
  const share = async () => {
    if (!blob) return;
    try {
      const file = new File([blob], fileName, { type: "application/pdf" });
      if (navigator.share) {
        // With the words WhatsApp sends (W-18): a bill shared to a chat arrived with no message.
        await navigator.share({ files: [file], title: inv.invoiceNumber, text: invoiceShareText(inv) });
      } else {
        handleDownload(blob);
      }
    } catch { handleDownload(blob); }
  };
  // A phone's action buttons as board 6 draws them: 44 px tall, 12 px words, in a row (review of B-22). The `!`s: the
  // .premium-btn-* sizes sit in @layer utilities, after the plain size classes.
  const PHONE_BUTTON = "flex-1 whitespace-nowrap !h-11 !px-2 !gap-1 !text-[12px] !rounded-xl";

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <div className="no-print sticky top-0 z-10 safe-area-top border-b border-border bg-card">
        <div className={cn("flex items-center gap-2", isMobile ? "px-4 py-3" : "px-8 py-4 gap-3")}>
          <Link to={`/billing/invoice/${id}`} className="text-[12px] text-muted-foreground hover:text-foreground flex items-center gap-1">
            <ArrowLeft className="w-4 h-4" /> Back
          </Link>
          {!isMobile && <span className="text-[14px] font-display font-semibold text-foreground ml-2">{inv.invoiceNumber}</span>}
          <div className={cn("flex items-center gap-2 ml-auto", isMobile ? "gap-1.5" : "gap-2.5")}>
            {(downloading) && <Loader2 className="w-4 h-4 animate-spin text-primary" />}
            <AutoShare
              blob={wantAutoShare ? blob : null}
              fileName={fileName}
              title={inv.invoiceNumber}
              text={invoiceShareText(inv)}
              onDone={() => setSearchParams({}, { replace: true })}
            />
            {!isMobile && (
              <>
                <button onClick={printBill} className="premium-btn-primary text-[13px]" disabled={printPdf.loading || downloading}>
                  <Printer className="w-4 h-4" /> Print
                </button>
                <button onClick={() => handleDownload(blob)} className="premium-btn-ghost text-[13px]" disabled={loading || downloading}>
                  <Download className="w-4 h-4" /> PDF
                </button>
                <button onClick={sendWhatsApp} className="premium-btn-outline border-success/30 text-success text-[13px]" disabled={loading || downloading}>
                  <MessageCircle className="w-4 h-4" /> WhatsApp
                </button>
                <button onClick={share} className="premium-btn-ghost text-[13px]" disabled={loading || downloading}>
                  <Share2 className="w-4 h-4" /> Share
                </button>
              </>
            )}
          </div>
        </div>
        {/* On a phone the actions have a row of their own under the title, as board 6 draws it: Print outlined, only
            "+ New bill" gold, WhatsApp kept (review of B-22). They take a second line only where they can't fit. */}
        {isMobile && (
          <div className="flex flex-wrap gap-1.5 px-4 pb-3">
            <button onClick={() => handleDownload(blob)} className={cn("premium-btn-outline", PHONE_BUTTON)} disabled={loading || downloading}>PDF</button>
            <button onClick={printBill} className={cn("premium-btn-outline", PHONE_BUTTON)} disabled={printPdf.loading || downloading}>Print</button>
            <button onClick={share} className={cn("premium-btn-outline", PHONE_BUTTON)} disabled={loading || downloading}>Share</button>
            <button onClick={sendWhatsApp} className={cn("premium-btn-outline !border-success/30 !text-success", PHONE_BUTTON)} disabled={loading || downloading}>WhatsApp</button>
            {/* The next bill from here (B-22): a paper bill typed in later lands here with no share sheet, and the next
                bill was 3-4 taps away. */}
            {canCreate && (
              <Link to="/billing/invoice/add" className={cn("premium-btn-primary", PHONE_BUTTON)}>
                <span aria-hidden="true">+</span> New bill
              </Link>
            )}
          </div>
        )}
        {/* The picker has a row of its own under the buttons at every width: beside them, it pushed Share off a tablet. */}
        {picker && (
          <div className={cn("flex items-center gap-3 border-t border-border/60 text-[11px] text-muted-foreground", isMobile ? "px-4 py-2" : "px-8 py-2")}>
            {picker}
            {copyChoice !== "original" && <span>Print makes the copies picked. PDF, WhatsApp and Share always send the Original.</span>}
          </div>
        )}
      </div>

      <div className="flex-1">{preview()}</div>
    </div>
  );
}

/**
 * The PDF of `doc`, made again whenever `doc` changes, and none for null. Until the PDF of the current `doc` is made
 * it reports loading, with no blob, so nothing prints or sends a copy that was picked before. Not react-pdf's usePDF:
 * it keeps one change-listener registry for the whole page, so two of them re-made each other's PDFs, and one still
 * without a document threw.
 */
function usePdfOf(doc: ReactElement<DocumentProps> | null) {
  const [made, setMade] = useState<{ doc: ReactElement | null; blob: Blob | null; url: string | null }>({ doc: null, blob: null, url: null });
  useEffect(() => {
    if (!doc) return;
    let current = true;
    pdf(doc).toBlob().then(
      (blob) => { if (current) setMade({ doc, blob, url: URL.createObjectURL(blob) }); },
      (e) => {
        logger.error("Could not make the invoice PDF", e);
        if (current) setMade({ doc, blob: null, url: null });
      },
    );
    return () => { current = false; };
  }, [doc]);
  // Each URL goes once a newer one replaces it, or the page closes.
  useEffect(() => () => { if (made.url) URL.revokeObjectURL(made.url); }, [made.url]);
  const ready = doc !== null && made.doc === doc;
  return { blob: ready ? made.blob : null, url: ready ? made.url : null, loading: doc !== null && !ready };
}

/**
 * Opens the native share sheet once the PDF exists, exactly once. Dropping ?share=1 re-renders this with no blob, and
 * the PDF is made again when the QR code arrives; neither may cancel the share, so its timer lives in a ref and is
 * cleared only when the page closes. The param goes once the sheet has been asked for, so a reload never re-fires.
 */
function AutoShare({ blob, fileName, title, text, onDone }: { blob: Blob | null; fileName: string; title: string; text: string; onDone: () => void }) {
  const fired = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!blob || fired.current) return;
    fired.current = true;
    const file = new File([blob], fileName, { type: "application/pdf" });
    timer.current = window.setTimeout(() => {
      if (navigator.share) navigator.share({ files: [file], title, text }).catch(() => {});
      onDone();
    }, 300);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blob]);
  return null;
}
