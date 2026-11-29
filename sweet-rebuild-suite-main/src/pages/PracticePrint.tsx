/**
 * A practice bill's print (board 6), from this device's store: the Tally print, kind "practice", with its PRACTICE
 * mark on every page. Print and Download PDF only: a practice bill goes to no customer, so there is no WhatsApp or
 * Share (the user's answer, 20 Nov 2026). Nothing is fetched: the bill holds its firm and party as they were.
 */
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { pdf } from "@react-pdf/renderer";
import { ArrowLeft, Download, Loader2, Printer } from "lucide-react";
import TallyInvoicePDF from "@/components/TallyInvoicePDF";
import InvoiceHTMLPreview from "@/components/InvoiceHTMLPreview";
import { useIsMobile } from "@/hooks/use-mobile";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/utils/utils";
import { logger } from "@/utils/logger";
import { invoicePdfName } from "@/utils/pdfFileName";
import { getPracticeBill } from "@/utils/practiceStore";

export default function PracticePrint() {
  const { number } = useParams<{ number: string }>();
  const isMobile = useIsMobile();
  const { toast } = useToast();
  const bill = useMemo(() => getPracticeBill(Number(number)), [number]);
  const [made, setMade] = useState<{ blob: Blob | null; url: string | null; done: boolean }>({ blob: null, url: null, done: false });

  useEffect(() => {
    if (!bill) return;
    let current = true;
    pdf(<TallyInvoicePDF invoice={bill.invoice} business={bill.business} customer={bill.customer} kind="practice" />).toBlob().then(
      (blob) => { if (current) setMade({ blob, url: URL.createObjectURL(blob), done: true }); },
      (e) => {
        logger.error("Could not make the practice bill's PDF", e);
        if (current) setMade({ blob: null, url: null, done: true });
      },
    );
    return () => { current = false; };
  }, [bill]);
  useEffect(() => () => { if (made.url) URL.revokeObjectURL(made.url); }, [made.url]);

  if (!bill) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-8 text-center">
        <p className="text-sm text-muted-foreground">This practice bill isn't on this device. Practice bills are cleared at log out.</p>
        <Link to="/billing/practice" className="premium-btn-outline text-[13px]">Back to practice</Link>
      </div>
    );
  }

  // "PRACTICE-3.pdf": no firm's, year's or party's.
  const fileName = invoicePdfName(bill.invoice, bill.business, { kind: "practice" });
  const loading = !made.done;
  const download = () => {
    if (!made.blob) return;
    const url = URL.createObjectURL(made.blob);
    const a = window.document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
    toast({ title: "PDF Downloaded", description: bill.invoice.invoiceNumber });
  };
  const print = () => {
    if (!made.blob) return;
    const printWindow = window.open(URL.createObjectURL(made.blob));
    printWindow?.addEventListener("load", () => printWindow.print());
  };

  const preview = () => {
    if (loading) {
      return (
        <div className="flex flex-col items-center justify-center py-16 px-6 text-center gap-3">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
          <p className="text-sm text-muted-foreground">Generating PDF preview…</p>
        </div>
      );
    }
    if (!made.url) {
      return <p className="py-16 px-6 text-center text-sm text-muted-foreground">Could not generate the preview. Try PDF above.</p>;
    }
    // Mobile browsers ignore PDF iframes: the same figures as HTML, in the practice bill's words.
    if (isMobile) {
      return (
        <div className="p-4 pb-10">
          <InvoiceHTMLPreview invoice={bill.invoice} business={bill.business} customer={bill.customer} kind="practice" />
        </div>
      );
    }
    return <iframe src={`${made.url}#toolbar=0&navpanes=0`} title="Practice bill PDF preview" className="w-full border-none" style={{ minHeight: "calc(100vh - 60px)" }} />;
  };

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <div className="no-print sticky top-0 z-10 safe-area-top border-b border-border bg-card">
        {/* On a narrow phone Print and PDF take a line of their own: at 320 px PDF ran 7 px past the screen, and the
            page cuts that off now (PR 3's sticky bars). The number stays whole. */}
        <div className={cn("flex items-center gap-2", isMobile ? "px-4 py-3 flex-wrap gap-y-2" : "px-8 py-4 gap-3")}>
          <Link to="/billing/practice" className="text-[12px] text-muted-foreground hover:text-foreground flex items-center gap-1">
            <ArrowLeft className="w-4 h-4" /> Back
          </Link>
          <span className={cn("font-mono font-semibold text-warning", isMobile ? "text-[13px] whitespace-nowrap" : "text-[14px] ml-2")}>{bill.invoice.invoiceNumber}</span>
          <div className="flex items-center gap-2 ml-auto">
            <button onClick={print} className={cn("premium-btn-primary !bg-warning !text-warning-foreground text-[13px]", isMobile && "!h-11")} disabled={loading || !made.blob}>
              <Printer className="w-4 h-4" /> Print
            </button>
            <button onClick={download} className={cn("premium-btn-ghost text-[13px]", isMobile && "!h-11")} disabled={loading || !made.blob}>
              <Download className="w-4 h-4" /> PDF
            </button>
          </div>
        </div>
      </div>
      <div className="flex-1">{preview()}</div>
    </div>
  );
}
