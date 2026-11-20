import { amountToWords, formatDate, type Business, type Invoice } from "@/utils/mockData";
import type { Customer } from "@/hooks/useDataStore";
import { formatRoundOff, lineTaxable, round2, roundOffLabel } from "@/utils/money";
import { documentTitle, partyLabels, PRINT_WORDS, type PrintKind, type PrintMeta } from "@/utils/printDocument";

// Amounts to the paisa, as the PDF prints them; a rate keeps a third decimal when it has one (B-10).
const paise = (n: number) => Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const perUnit = (n: number) => Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 3 });

/**
 * Compact HTML facsimile of the Tally invoice, for surfaces where the PDF
 * can't render — mobile browsers ignore PDF iframes, which used to leave the
 * print page as a "download to see it" dead end.
 *
 * Deliberately paper-styled (white, black ink, hairline table borders) and
 * theme-independent: it previews a DOCUMENT, not app UI. The PDF stays the
 * printable original; this shows the same figures so they can be checked
 * before sharing. Its words are the PDF's, for each kind of print.
 */
export default function InvoiceHTMLPreview({ invoice, business, customer, kind = "bill", meta }: {
  invoice: Invoice & Record<string, any>;
  business: Business;
  customer: Customer;
  kind?: PrintKind;
  /** A credit note's bill, as the PDF's header box names it (Rule 53(1A)). */
  meta?: PrintMeta;
}) {
  const words = PRINT_WORDS[kind];
  const parties = partyLabels(invoice);
  const items = invoice.items || [];
  const totalTax = items.reduce((s: number, it: any) => s + (it.cgst || 0) + (it.sgst || 0) + (it.igst || 0), 0);
  const hasIgst = items.some((it: any) => (it.igst || 0) > 0);
  const taxable = round2(items.reduce((s: number, it) => s + lineTaxable(it), 0));

  return (
    // data-paper: index.css's dark-theme print rule passes it by, so it prints in its own black ink (review of D-34).
    <div data-paper className="mx-auto max-w-xl bg-white text-black rounded-lg shadow-md overflow-hidden text-[12px] leading-snug" style={{ fontFamily: "Georgia, 'Times New Roman', serif" }}>
      {/* Header */}
      <div className="border-b-2 border-black p-3 text-center">
        <p className="text-[10px] uppercase tracking-widest text-neutral-500">{documentTitle(invoice, kind)}</p>
        {words.subtitle && <p className="text-[9px] text-neutral-500">{words.subtitle}</p>}
        <p className="text-[15px] font-bold mt-0.5">{business.name}</p>
        {business.address && <p className="text-[10px] text-neutral-600">{business.address}</p>}
        {business.gst_number && <p className="text-[10px] font-semibold mt-0.5">GSTIN/UIN: {business.gst_number}</p>}
      </div>

      {/* Meta + buyer */}
      <div className="grid grid-cols-2 border-b border-black">
        <div className="p-2.5 border-r border-black">
          {/* A challan's one party is the consignee. */}
          <p className="text-[9px] uppercase text-neutral-500">{kind === "challan" ? parties.shipTo : parties.billTo}</p>
          <p className="font-bold">{customer.name}</p>
          {customer.address && <p className="text-[10px] text-neutral-600">{customer.address}</p>}
          <p className="text-[10px] mt-0.5">GSTIN/UIN: {customer.gst_number || "—"}</p>
        </div>
        <div className="p-2.5 grid grid-cols-1 gap-1 content-start">
          <div>
            <p className="text-[9px] uppercase text-neutral-500">{words.numberLabel}</p>
            <p className="font-bold">{invoice.invoiceNumber}</p>
          </div>
          <div>
            <p className="text-[9px] uppercase text-neutral-500">Dated</p>
            <p className="font-bold">{formatDate(invoice.invoice_date)}</p>
          </div>
          {/* The phone checks a note before sending it on: which bill it credits (R2-F16). */}
          {meta?.againstNumber && (
            <div>
              <p className="text-[9px] uppercase text-neutral-500">Against invoice</p>
              <p className="font-bold">{meta.againstNumber}{meta.againstDate ? ` dated ${formatDate(meta.againstDate)}` : ""}</p>
            </div>
          )}
        </div>
      </div>

      {/* Items */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr className="bg-neutral-100 text-[10px] uppercase">
              <th className="border-b border-black px-1.5 py-1 text-left w-6">Sl</th>
              <th className="border-b border-black px-1.5 py-1 text-left">Description</th>
              <th className="border-b border-black px-1.5 py-1 text-left">HSN</th>
              <th className="border-b border-black px-1.5 py-1 text-right">Qty</th>
              <th className="border-b border-black px-1.5 py-1 text-right">Rate</th>
              <th className="border-b border-black px-1.5 py-1 text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            {items.map((it: any, i: number) => (
              <tr key={i} className="align-top">
                <td className="border-b border-neutral-300 px-1.5 py-1 text-neutral-500">{i + 1}</td>
                <td className="border-b border-neutral-300 px-1.5 py-1 font-semibold">{it.productName || it.name || "Item"}</td>
                <td className="border-b border-neutral-300 px-1.5 py-1 font-mono text-[10px]">{it.hsn || "—"}</td>
                <td className="border-b border-neutral-300 px-1.5 py-1 text-right tabular-nums whitespace-nowrap">{it.qty} {it.unit || ""}</td>
                <td className="border-b border-neutral-300 px-1.5 py-1 text-right tabular-nums">{perUnit(it.rate)}</td>
                <td className="border-b border-neutral-300 px-1.5 py-1 text-right tabular-nums font-semibold">{paise(lineTaxable(it))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Tax + total */}
      <div className="border-t border-black px-2.5 py-1.5 space-y-0.5">
        <div className="flex justify-between text-[11px]"><span className="text-neutral-600">Taxable Value</span><span className="tabular-nums">₹{paise(taxable)}</span></div>
        {hasIgst ? (
          <div className="flex justify-between text-[11px]"><span className="text-neutral-600">IGST</span><span className="tabular-nums">₹{paise(items.reduce((s: number, it) => s + (it.igst || 0), 0))}</span></div>
        ) : (
          <>
            <div className="flex justify-between text-[11px]"><span className="text-neutral-600">CGST</span><span className="tabular-nums">₹{paise(items.reduce((s: number, it) => s + (it.cgst || 0), 0))}</span></div>
            <div className="flex justify-between text-[11px]"><span className="text-neutral-600">SGST</span><span className="tabular-nums">₹{paise(items.reduce((s: number, it) => s + (it.sgst || 0), 0))}</span></div>
          </>
        )}
        {invoice.roundedOff ? (
          <div className="flex justify-between text-[11px]"><span className="text-neutral-600">{roundOffLabel(invoice.roundedOff)}</span><span className="tabular-nums">{formatRoundOff(invoice.roundedOff)}</span></div>
        ) : null}
        <div className="flex justify-between font-bold text-[13px] border-t border-black pt-1 mt-1">
          <span>{words.totalLabel}</span>
          <span className="tabular-nums">₹{paise(invoice.total)}</span>
        </div>
        {words.wordsLabel && (
          <p className="text-[10px] text-neutral-600 pt-0.5">
            {words.wordsLabel}: <span className="font-semibold text-black">INR {amountToWords(Number(invoice.total) || 0)}</span>
          </p>
        )}
        <p className="text-[10px] text-neutral-500">Tax Amount: ₹{paise(totalTax)}</p>
      </div>

      <p className="text-center text-[9px] text-neutral-400 border-t border-neutral-200 py-1.5">
        Preview — the PDF is the printable original
      </p>
    </div>
  );
}
