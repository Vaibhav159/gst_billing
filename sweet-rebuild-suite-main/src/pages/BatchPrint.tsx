import { logger } from "@/utils/logger";
import { useState, useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, Download, Loader2, Printer, FileText, Check } from "lucide-react";
import { useBusinesses, useCustomers, mapDjangoInvoice } from "@/hooks/useDataStore";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/utils/utils";
import { useToast } from "@/hooks/use-toast";
import { BlobProvider } from "@react-pdf/renderer";
import TallyInvoicePDF from "@/components/TallyInvoicePDF";
import QRCode from "qrcode";
import api from "@/utils/api";
import { PDFDocument } from "pdf-lib";
import type { Invoice } from "@/utils/mockData";
import type { Business, Customer } from "@/hooks/useDataStore";
import { invoiceQrText, withSignatureForPdf } from "@/utils/printDocument";
import { exportFileName, exportKind, invoicePdfName, zipResultToast } from "@/utils/pdfFileName";
import { zipPdfs } from "@/utils/zipPdfs";
import { billedTo } from "@/utils/billedTo";

/** Fetch a single invoice with full line items from the API */
async function fetchFullInvoice(id: string): Promise<Invoice> {
  const res = await api.get<any>(`invoices/${id}/`);
  return mapDjangoInvoice(res.data);
}

/** Generate a QR data URL for an invoice */
async function generateQR(inv: Invoice, biz?: Business): Promise<string | undefined> {
  if (!inv || !biz) return undefined;
  try {
    return await QRCode.toDataURL(invoiceQrText(inv, biz), { width: 150, margin: 1 });
  } catch {
    return undefined;
  }
}

interface InvoiceWithMeta {
  invoice: Invoice;
  business: Business;
  customer: Customer;
  qrDataUrl?: string;
}

/**
 * A batch's ZIP and joined print, named as the app's other downloads (C-17, P1-b; review S-2): the firm when the bills
 * are all one firm's, the days from the first bill to the last, and what they hold. The ZIP was "invoices_batch_2.zip",
 * and the print opened with no title.
 */
function batchFileName(items: InvoiceWithMeta[], kind: string, ext: string): string {
  const firms = new Set(items.map((item) => String(item.invoice.businessId)));
  const types = new Set(items.map((item) => item.invoice.type));
  const days = items.map((item) => item.invoice.invoice_date).filter(Boolean).sort();
  return exportFileName(firms.size === 1 ? items[0]?.business?.name : null, days[0], days[days.length - 1],
    exportKind(kind, types.size === 1 ? [...types][0] : undefined), ext);
}

export default function BatchPrint() {
  const isMobile = useIsMobile();
  const { toast } = useToast();
  const { items: businesses, isLoading: isLoadingBiz } = useBusinesses();
  const { items: customers, isLoading: isLoadingCust } = useCustomers();

  const [invoiceIds, setInvoiceIds] = useState<string[]>([]);
  const [invoiceData, setInvoiceData] = useState<InvoiceWithMeta[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [mergedPdfUrl, setMergedPdfUrl] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [pdfBlobs, setPdfBlobs] = useState<Map<string, Blob>>(new Map());
  const [joinFailed, setJoinFailed] = useState(false);
  const [zipping, setZipping] = useState(false);

  // Load invoice IDs from sessionStorage
  useEffect(() => {
    const stored = sessionStorage.getItem("batch_print_ids");
    if (stored) {
      try {
        const ids = JSON.parse(stored) as string[];
        setInvoiceIds(ids);
      } catch {
        setInvoiceIds([]);
      }
    }
  }, []);

  // Fetch all invoices once businesses/customers are loaded
  useEffect(() => {
    if (invoiceIds.length === 0 || isLoadingBiz || isLoadingCust) return;
    let cancelled = false;

    async function loadAll() {
      setIsLoading(true);
      // Previously this was a `for (const id of invoiceIds)` await loop
      // — N sequential round-trips to /invoices/{id}/. With 20 invoices
      // and a 200ms per-request floor that's a 4-second wait before
      // anything renders. Now we fan out all `fetchFullInvoice` calls
      // in parallel; the limiting factor becomes the slowest single
      // request rather than their sum.
      const fetched = await Promise.allSettled(invoiceIds.map((id) => fetchFullInvoice(id)));
      let skipped = 0;
      const invoices: Invoice[] = [];
      fetched.forEach((r, i) => {
        if (r.status === "fulfilled") invoices.push(r.value);
        else { logger.error(`Failed to fetch invoice ${invoiceIds[i]}`, r.reason); skipped++; }
      });

      // Per-invoice biz/customer lookup. Most invoices hit the local
      // `businesses` / `customers` caches; only the few that miss
      // round-trip — parallelized per-invoice via Promise.all just
      // like the original code.
      const results = await Promise.all(invoices.map(async (inv) => {
        const biz = businesses.find((b) => String(b.id) === String(inv.businessId));
        const cust = customers.find((c) => String(c.id) === String(inv.customerId));
        try {
          if (biz && cust) {
            const qrDataUrl = await generateQR(inv, biz);
            // The buyer as on the bill (B-27).
            return { invoice: inv, business: withSignatureForPdf(biz), customer: billedTo(inv, cust), qrDataUrl };
          }
          logger.warn(`Invoice ${inv.id}: biz=${inv.businessId} cust=${inv.customerId} not found in loaded lists, fetching...`);
          const [bizRes, custRes] = await Promise.all([
            biz ? Promise.resolve({ data: biz }) : api.get<any>(`businesses/${inv.businessId}/`),
            cust ? Promise.resolve({ data: cust }) : api.get<any>(`customers/${inv.customerId}/`),
          ]);
          const qrDataUrl = await generateQR(inv, bizRes.data);
          return { invoice: inv, business: withSignatureForPdf(bizRes.data), customer: billedTo(inv, custRes.data), qrDataUrl };
        } catch (e) {
          logger.error(`Failed to fetch biz/customer for invoice ${inv.id}`, e);
          skipped++;
          return null;
        }
      }));
      // NonNullable of the actual element type — the old predicate claimed
      // InvoiceWithMeta, whose qrDataUrl is optional, so it did not describe
      // the array being filtered.
      const filtered = results.filter((r): r is NonNullable<typeof r> => r !== null);

      if (skipped > 0) logger.warn(`BatchPrint: ${skipped} invoices skipped due to errors`);
      if (!cancelled) {
        setInvoiceData(filtered);
        setIsLoading(false);
      }
    }

    loadAll();
    return () => { cancelled = true; };
  }, [invoiceIds, businesses, customers, isLoadingBiz, isLoadingCust]);

  // Whether the page is still open: a ZIP or a merge finishing after it closed set state on a page that had gone, and
  // in the test runner, after its window had gone too ("window is not defined").
  // Set in the effect, not only at first render: StrictMode mounts, unmounts and mounts again, and the page went on
  // thinking it had closed (review of G8, S5).
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  // Track when individual PDFs are ready
  const handleBlobReady = (invoiceId: string, blob: Blob | null) => {
    if (!blob) return;
    setPdfBlobs((prev) => {
      const next = new Map(prev);
      next.set(invoiceId, blob);
      return next;
    });
  };

  // Merge all PDFs when all blobs are ready
  useEffect(() => {
    if (invoiceData.length === 0 || pdfBlobs.size < invoiceData.length) return;
    if (mergedPdfUrl) return; // already merged

    async function mergePDFs() {
      setGenerating(true);
      try {
        const merged = await PDFDocument.create();
        merged.setTitle(batchFileName(invoiceData, "invoices", "pdf"), { showInWindowTitleBar: true });
        for (const item of invoiceData) {
          const blob = pdfBlobs.get(item.invoice.id);
          if (!blob) continue;
          const arrayBuf = await blob.arrayBuffer();
          const donor = await PDFDocument.load(arrayBuf);
          const pages = await merged.copyPages(donor, donor.getPageIndices());
          pages.forEach((page) => merged.addPage(page));
        }
        const mergedBytes = await merged.save();
        const mergedBlobResult = new Blob([mergedBytes as unknown as ArrayBuffer], { type: "application/pdf" });
        if (!alive.current) return;
        setMergedPdfUrl(URL.createObjectURL(mergedBlobResult));
      } catch (err) {
        logger.error("PDF merge failed", err);
        if (!alive.current) return;
        setJoinFailed(true);
        toast({ title: "Merge Failed", description: "Could not combine PDFs", variant: "destructive" });
      }
      if (alive.current) setGenerating(false);
    }

    mergePDFs();
  }, [pdfBlobs, invoiceData, mergedPdfUrl, toast]);

  // Revoke the merged-PDF object URL when the component unmounts or when
  // a new merge replaces the current one. Without this, every visit to
  // this page leaked one PDF-sized blob into browser memory until tab
  // close. The iframe and Print All share the same URL.
  useEffect(() => {
    if (!mergedPdfUrl) return;
    return () => { URL.revokeObjectURL(mergedPdfUrl); };
  }, [mergedPdfUrl]);

  const handlePrint = () => {
    if (!mergedPdfUrl) return;
    const printWindow = window.open(mergedPdfUrl);
    if (printWindow) {
      printWindow.addEventListener("load", () => {
        printWindow.print();
      });
    }
  };

  // Each bill as its own PDF, in one ZIP, named as each bill's own download is: the owner sends and files bills one by
  // one. Print All still makes one document, since a printer takes one job.
  // It needs only the bills' own PDFs, so it doesn't wait for (or fail with) the joined one.
  const allReady = invoiceData.length > 0 && pdfBlobs.size >= invoiceData.length;
  const handleDownload = async () => {
    if (zipping) return;
    const files = invoiceData.flatMap((item) => {
      const blob = pdfBlobs.get(item.invoice.id);
      return blob ? [{ name: invoicePdfName(item.invoice, item.business, { party: item.customer }), blob }] : [];
    });
    if (!files.length) return;
    setZipping(true);
    try {
      const { zip, written } = await zipPdfs(files);
      const url = URL.createObjectURL(zip);
      const a = document.createElement("a");
      a.href = url;
      a.download = batchFileName(invoiceData, "invoice-PDFs", "zip");
      a.click();
      URL.revokeObjectURL(url);
      toast(zipResultToast(written, invoiceIds.length));
    } catch (err) {
      logger.error("Batch ZIP failed", err);
      toast({ title: "Download failed", description: "Couldn't make the ZIP. Try again.", variant: "destructive" });
    } finally {
      if (alive.current) setZipping(false);
    }
  };

  if (invoiceIds.length === 0) {
    return (
      <div className="min-h-screen bg-background flex flex-col">
        <div className={cn("no-print flex items-center gap-2 border-b border-border bg-card", isMobile ? "px-4 py-3" : "px-8 py-4 gap-3")}>
          <Link to="/billing/invoice/list" className="text-[12px] text-muted-foreground hover:text-foreground flex items-center gap-1">
            <ArrowLeft className="w-4 h-4" /> Back
          </Link>
          <span className={cn("font-display font-semibold text-foreground", isMobile ? "text-[13px]" : "text-[14px] ml-2")}>Batch Print</span>
        </div>
        <div className="flex-1 flex flex-col items-center justify-center p-8 space-y-4">
          <FileText className="w-12 h-12 text-muted-foreground opacity-30" />
          <p className="text-sm font-medium text-muted-foreground">No invoices selected for batch print.</p>
          <Link to="/billing/invoice/list" className="premium-btn-ghost text-sm">
            <ArrowLeft className="w-4 h-4" /> Back to Invoices
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background flex flex-col">
      {/* Toolbar */}
      <div className={cn("no-print flex items-center gap-2 border-b border-border bg-card sticky top-0 z-10 safe-area-top", isMobile ? "px-4 py-3" : "px-8 py-4 gap-3")}>
        <Link to="/billing/invoice/list" className="text-[12px] text-muted-foreground hover:text-foreground flex items-center gap-1">
          <ArrowLeft className="w-4 h-4" /> Back
        </Link>
        <span className={cn("font-display font-semibold text-foreground", isMobile ? "text-[13px]" : "text-[14px] ml-2")}>
          Batch Print · {invoiceData.length} invoices
        </span>
        <div className={cn("flex items-center gap-2 ml-auto", isMobile ? "gap-1.5" : "gap-2.5")}>
          {(isLoading || generating) && <Loader2 className="w-4 h-4 animate-spin text-primary" />}
          {!isLoading && pdfBlobs.size < invoiceData.length && (
            <span className="text-[11px] text-muted-foreground">
              Preparing {pdfBlobs.size}/{invoiceData.length}...
            </span>
          )}
          {mergedPdfUrl && (
            <button
              onClick={handlePrint}
              className={cn("premium-btn-primary", isMobile ? "text-[11px] h-8 px-3" : "text-[13px]")}
            >
              <Printer className="w-4 h-4" /> Print All
            </button>
          )}
          {allReady && (
            <button
              onClick={handleDownload}
              disabled={zipping}
              title="Each bill as its own PDF, in one ZIP"
              className={cn("premium-btn-ghost disabled:opacity-50", isMobile ? "text-[11px] h-8 px-3" : "text-[13px]")}
            >
              {zipping ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />} Download
            </button>
          )}
        </div>
      </div>

      {/* PDF Preview */}
      <div className="flex-1">
        {isLoading ? (
          <div className="flex flex-col items-center justify-center py-16 gap-3">
            <Loader2 className="w-8 h-8 animate-spin text-primary" />
            <p className="text-sm text-muted-foreground">Loading {invoiceIds.length} invoices...</p>
          </div>
        ) : mergedPdfUrl ? (
          isMobile ? (
            <div className="flex flex-col items-center justify-center py-16 px-6 text-center gap-4">
              <Check className="w-10 h-10 text-success" />
              <p className="text-sm font-medium text-foreground">{invoiceData.length} invoices ready</p>
              <p className="text-xs text-muted-foreground">Use the Print All or Download button above</p>
            </div>
          ) : (
            <iframe
              src={`${mergedPdfUrl}#toolbar=0&navpanes=0`}
              title="Batch Invoice Preview"
              className="w-full border-none"
              style={{ minHeight: "calc(100vh - 60px)" }}
            />
          )
        ) : joinFailed ? (
          <div className="flex flex-col items-center justify-center py-16 px-6 text-center gap-2">
            <p className="text-sm font-medium text-foreground">Couldn't join the bills for Print All.</p>
            <p className="text-xs text-muted-foreground">Download still gives each bill as its own PDF.</p>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center py-16 gap-3">
            <Loader2 className="w-8 h-8 animate-spin text-primary" />
            <p className="text-sm text-muted-foreground">
              Generating PDFs... {pdfBlobs.size}/{invoiceData.length}
            </p>
          </div>
        )}
      </div>

      {/* Hidden BlobProviders to generate individual PDFs */}
      <div style={{ position: "absolute", left: "-9999px", top: "-9999px" }}>
        {invoiceData.map((item) => (
          <BlobProvider
            key={item.invoice.id}
            document={
              <TallyInvoicePDF
                invoice={item.invoice}
                business={item.business}
                customer={item.customer}
                qrDataUrl={item.qrDataUrl}
              />
            }
          >
            {({ blob }) => {
              if (blob && !pdfBlobs.has(item.invoice.id)) {
                // Use setTimeout to avoid setState during render
                setTimeout(() => handleBlobReady(item.invoice.id, blob), 0);
              }
              return null;
            }}
          </BlobProvider>
        ))}
      </div>
    </div>
  );
}
