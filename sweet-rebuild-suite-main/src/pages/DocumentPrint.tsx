/**
 * A delivery challan's or a credit note's print (board 7), as InvoicePrintTally prints a bill: the Tally A4 page in
 * the kind's words (F3), the copies it is made out in, and Print, Download PDF, WhatsApp and Share: they are real
 * documents sent to buyers. Print makes the copies picked; PDF, WhatsApp and Share send the Original.
 */
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Download, Loader2, MessageCircle, Printer, RotateCw, Share2 } from "lucide-react";
import TallyInvoicePDF from "@/components/TallyInvoicePDF";
import InvoiceHTMLPreview from "@/components/InvoiceHTMLPreview";
import {
  challanForPrint, copiesOf, copyChoices, creditNoteForPrint, printMeta, type CopyChoice,
} from "@/components/documents/printable";
import { usePdfOf } from "@/components/documents/usePdfOf";
import { useBusinesses, useCustomer } from "@/hooks/useDataStore";
import { challansApi, creditNotesApi, useLoaded } from "@/hooks/useDocuments";
import { useIsMobile } from "@/hooks/use-mobile";
import { useToast } from "@/hooks/use-toast";
import { formatApiError } from "@/utils/apiError";
import { billedTo } from "@/utils/billedTo";
import { formatMoney } from "@/utils/money";
import { invoicePdfName } from "@/utils/pdfFileName";
import { PRINT_WORDS, withSignatureForPdf } from "@/utils/printDocument";
import { whatsappNumber } from "@/utils/shareInvoice";
import { cn } from "@/utils/utils";
import type { DjangoChallan, DjangoCreditNote } from "@/types/api";

type Kind = "challan" | "credit_note";

export default function DocumentPrint({ kind }: { kind: Kind }) {
  const { id = "" } = useParams<{ id: string }>();
  const isMobile = useIsMobile();
  const { toast } = useToast();
  const loaded = useLoaded<DjangoChallan | DjangoCreditNote>(
    () => (kind === "challan" ? challansApi.get(id) : creditNotesApi.get(id)), [kind, id]);
  const doc = loaded.data;
  const { items: businesses, isLoading: loadingFirms } = useBusinesses();
  // The party's record, for the mobile WhatsApp goes to; the name, address and GSTIN are the document's own.
  const { item: record, isLoading: loadingParty } = useCustomer(doc ? String(doc.customer) : undefined);
  const inv = useMemo(() => (doc ? (kind === "challan" ? challanForPrint(doc as DjangoChallan) : creditNoteForPrint(doc as DjangoCreditNote)) : null), [doc, kind]);
  const meta = useMemo(() => (doc ? printMeta(kind, doc) : undefined), [doc, kind]);
  const biz = inv ? businesses.find((b) => String(b.id) === inv.businessId) : undefined;
  const customer = useMemo(() => (inv ? billedTo(inv, record) : undefined), [inv, record]);
  const bizWithSig = useMemo(() => withSignatureForPdf(biz), [biz]);
  const [copy, setCopy] = useState<CopyChoice>("original");
  const [busy, setBusy] = useState(false);

  const originalDoc = useMemo(
    () => (inv && biz && customer
      ? <TallyInvoicePDF invoice={inv} business={bizWithSig} customer={customer} kind={kind} meta={meta} copies={["original"]} />
      : null),
    [inv, biz, customer, bizWithSig, kind, meta],
  );
  const printDoc = useMemo(
    () => (copy !== "original" && inv && biz && customer
      ? <TallyInvoicePDF invoice={inv} business={bizWithSig} customer={customer} kind={kind} meta={meta} copies={copy === "all" ? copiesOf(kind) : [copy]} />
      : originalDoc),
    [copy, originalDoc, inv, biz, customer, bizWithSig, kind, meta],
  );
  const originalPdf = usePdfOf(originalDoc);
  const copiesPdf = usePdfOf(printDoc === originalDoc ? null : printDoc);
  const printPdf = printDoc === originalDoc ? originalPdf : copiesPdf;

  const words = PRINT_WORDS[kind];
  const backUrl = kind === "challan" ? `/billing/challan/${id}` : `/billing/credit-note/${id}`;
  if (loaded.loading || loadingFirms || (doc && loadingParty)) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-8 space-y-4">
        <Loader2 className="w-10 h-10 animate-spin text-primary" />
        <p className="text-sm font-medium text-muted-foreground animate-pulse">Preparing the {words.name.toLowerCase()} for print…</p>
      </div>
    );
  }
  if (!inv) {
    // Not found only when the server says so: a dropped line or a refusal said "not found" too, with no way on (R2-F16).
    const gone = !loaded.error || (loaded.error as { response?: { status?: number } }).response?.status === 404;
    return (
      <div className="p-6 lg:p-8">
        <div role="alert" className="elevated-card rounded-2xl p-8 text-center space-y-3 max-w-lg mx-auto">
          <p className="text-[15px] font-semibold text-foreground">{gone ? `${words.name} not found` : `Couldn't load the ${words.name.toLowerCase()}`}</p>
          <p className="text-[12px] text-muted-foreground">{formatApiError(loaded.error, "It may have been deleted.")}</p>
          <div className="flex items-center justify-center gap-2">
            <Link to={backUrl} className="premium-btn-outline text-[13px] inline-flex"><ArrowLeft className="w-4 h-4" /> Back</Link>
            {!gone && <button type="button" onClick={loaded.reload} className="premium-btn-ghost text-[13px]"><RotateCw className="w-4 h-4" /> Try again</button>}
          </div>
        </div>
      </div>
    );
  }
  if (!biz || !customer) return <div className="p-8 text-muted-foreground">Firm or party not found.</div>;

  const fileName = invoicePdfName(inv, biz, { kind, party: customer });
  const { blob, loading } = originalPdf;
  const download = (file: Blob | null) => {
    if (!file) return;
    setBusy(true);
    const url = URL.createObjectURL(file);
    const a = window.document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
    setBusy(false);
    toast({ title: "PDF Downloaded", description: inv.invoiceNumber });
  };
  const print = () => {
    if (!printPdf.blob) return;
    const w = window.open(URL.createObjectURL(printPdf.blob));
    w?.addEventListener("load", () => w.print());
  };
  const [, y, m, d] = /^(\d{4})-(\d{2})-(\d{2})/.exec(inv.invoice_date) || [];
  const shareText = `${words.name} ${inv.invoiceNumber}${y ? ` of ${d}-${m}-${y}` : ""}${kind === "credit_note" ? ` - ${formatMoney(inv.total)} credited` : ""} — Please find the PDF attached.`;
  const whatsApp = () => {
    if (!blob) return;
    download(blob);
    const phone = whatsappNumber(customer.mobile_number);
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(shareText)}`, "_blank");
    toast({ title: "PDF downloaded", description: "Attach the PDF in WhatsApp" });
  };
  const share = async () => {
    if (!blob) return;
    try {
      const file = new File([blob], fileName, { type: "application/pdf" });
      if (navigator.share) await navigator.share({ files: [file], title: inv.invoiceNumber, text: shareText });
      else download(blob);
    } catch { download(blob); }
  };

  const choices = copyChoices(kind);
  const picker = (
    <label className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
      Print copy
      <select value={copy} onChange={(e) => setCopy(e.target.value as CopyChoice)} className={cn("premium-select w-auto text-[13px]", isMobile ? "h-10" : "h-9")}>
        {choices.map((c) => <option key={c.value} value={c.value}>{isMobile ? c.short : c.label}</option>)}
      </select>
    </label>
  );
  const PHONE_BUTTON = "flex-1 whitespace-nowrap !h-11 !px-2 !gap-1 !text-[12px] !rounded-xl";
  const preview = printPdf.loading ? (
    <div className="flex flex-col items-center justify-center py-16 px-6 text-center gap-3">
      <Loader2 className="w-8 h-8 animate-spin text-primary" />
      <p className="text-sm text-muted-foreground">Generating PDF preview…</p>
    </div>
  ) : !printPdf.url ? (
    <p className="py-16 px-6 text-center text-sm text-muted-foreground">Could not generate preview. Use the PDF button above.</p>
  ) : isMobile ? (
    <div className="p-4 pb-10"><InvoiceHTMLPreview invoice={inv} business={biz} customer={customer} kind={kind} meta={meta} /></div>
  ) : (
    <iframe src={`${printPdf.url}#toolbar=0&navpanes=0`} title={`${words.name} PDF Preview`} className="w-full border-none" style={{ minHeight: "calc(100vh - 60px)" }} />
  );

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <div className="no-print sticky top-0 z-10 safe-area-top border-b border-border bg-card">
        <div className={cn("flex items-center gap-2", isMobile ? "px-4 py-3" : "px-8 py-4 gap-3")}>
          <Link to={backUrl} className="text-[12px] text-muted-foreground hover:text-foreground flex items-center gap-1"><ArrowLeft className="w-4 h-4" /> Back</Link>
          {!isMobile && <span className="text-[14px] font-display font-semibold text-foreground ml-2">{words.name} {inv.invoiceNumber}</span>}
          {!isMobile && (
            <div className="flex items-center gap-2.5 ml-auto">
              {busy && <Loader2 className="w-4 h-4 animate-spin text-primary" />}
              <button onClick={print} className="premium-btn-primary text-[13px]" disabled={printPdf.loading || busy}><Printer className="w-4 h-4" /> Print</button>
              <button onClick={() => download(blob)} className="premium-btn-ghost text-[13px]" disabled={loading || busy}><Download className="w-4 h-4" /> PDF</button>
              <button onClick={whatsApp} className="premium-btn-outline border-success/30 text-success text-[13px]" disabled={loading || busy}><MessageCircle className="w-4 h-4" /> WhatsApp</button>
              <button onClick={() => void share()} className="premium-btn-ghost text-[13px]" disabled={loading || busy}><Share2 className="w-4 h-4" /> Share</button>
            </div>
          )}
        </div>
        {isMobile && (
          <div className="flex flex-wrap gap-1.5 px-4 pb-3">
            <button onClick={() => download(blob)} className={cn("premium-btn-outline", PHONE_BUTTON)} disabled={loading || busy}>PDF</button>
            <button onClick={print} className={cn("premium-btn-outline", PHONE_BUTTON)} disabled={printPdf.loading || busy}>Print</button>
            <button onClick={() => void share()} className={cn("premium-btn-outline", PHONE_BUTTON)} disabled={loading || busy}>Share</button>
            <button onClick={whatsApp} className={cn("premium-btn-outline !border-success/30 !text-success", PHONE_BUTTON)} disabled={loading || busy}>WhatsApp</button>
          </div>
        )}
        <div className={cn("flex items-center gap-3 border-t border-border/60 text-[11px] text-muted-foreground", isMobile ? "px-4 py-2" : "px-8 py-2")}>
          {picker}
          {copy !== "original" && <span>Print makes the copies picked. PDF, WhatsApp and Share always send the Original.</span>}
        </div>
      </div>
      <div className="flex-1">{preview}</div>
    </div>
  );
}
