import { useLocation, Link } from "react-router-dom";
import { CheckCircle2, AlertTriangle, AlertCircle, ArrowLeft, FileText, TrendingUp, TrendingDown, Receipt } from "lucide-react";
import { motion } from "framer-motion";
import Breadcrumbs from "@/components/Breadcrumbs";
import type { ImportReadyInvoice } from "@/utils/parseInvoiceExcel";
import { useMemo } from "react";

interface ImportPreviewState {
  invoices: ImportReadyInvoice[];
  // created_bills: each bill created, by its row in `invoices`; none from a server before it. Up to 20 messages of each
  // kind, and how many there were.
  // notes: bills booked with a caveat (a sheet's total far from its lines, booked at its lines), no error; none from a
  // server before them (full review of PR 2, R1-M4).
  result: { created: number; skipped: number; errors: string[]; error_count: number; already_on_file: string[];
            already_on_file_count: number; created_bills?: { row: number }[]; notes?: string[]; note_count?: number };
  businessName?: string;
}

const fadeUp = {
  hidden: { opacity: 0, y: 16 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.4, ease: "easeOut" as const } },
};
const stagger = { hidden: {}, visible: { transition: { staggerChildren: 0.06 } } };

function fmt(n: number) {
  return new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
}

export default function ImportPreview() {
  const location = useLocation();
  const state = location.state as ImportPreviewState | null;

  // Only the bills the server created: the skipped and failed were totalled and listed as imported too (A-24). A server
  // from before created_bills (the web and the server roll out one after the other) gives a count only: every bill
  // when it is as many as were sent; else they can't be told apart, and read "Nothing imported" over a success
  // (review of P2-G3b, S-1).
  const allInvoices = useMemo(() => {
    const sent = state?.invoices ?? [];
    if (!state?.result?.created_bills) return state?.result?.created === sent.length ? sent : [];
    const rows = new Set(state.result.created_bills.map(b => b.row));
    return sent.filter((_, row) => rows.has(row));
  }, [state?.invoices, state?.result]);

  const { outward, inward, grandTotals } = useMemo(() => {
    if (!state?.invoices) return { outward: { invoices: [] as ImportReadyInvoice[], taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 }, inward: { invoices: [] as ImportReadyInvoice[], taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 }, grandTotals: { taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 } };
    const out = allInvoices.filter(i => i.type === "OUTWARD");
    const inw = allInvoices.filter(i => i.type === "INWARD");
    const sum = (arr: ImportReadyInvoice[]) => ({
      invoices: arr,
      taxable: arr.reduce((s, i) => s + i.subtotal, 0),
      cgst: arr.reduce((s, i) => s + i.totalCGST, 0),
      sgst: arr.reduce((s, i) => s + i.totalSGST, 0),
      igst: arr.reduce((s, i) => s + i.totalIGST, 0),
      total: arr.reduce((s, i) => s + i.total, 0),
    });
    const o = sum(out);
    const i = sum(inw);
    return {
      outward: o,
      inward: i,
      grandTotals: {
        taxable: o.taxable + i.taxable,
        cgst: o.cgst + i.cgst,
        sgst: o.sgst + i.sgst,
        igst: o.igst + i.igst,
        total: o.total + i.total,
      },
    };
  }, [state?.invoices, allInvoices]);

  if (!state) {
    return (
      <div className="flex flex-col items-center justify-center h-[60vh] gap-4">
        <p className="text-muted-foreground">No import data available.</p>
        <Link to="/billing/invoice/import" className="premium-btn-primary">Go to Import</Link>
      </div>
    );
  }

  const { result, businessName } = state;
  const sent = state.invoices.length;
  // More created than can be listed: such a server, that created some of the bills sent.
  const unlisted = result.created > allInvoices.length;
  const imported = unlisted ? result.created : allInvoices.length;
  const outcome = imported === sent
    ? { title: "Import Successful", Icon: CheckCircle2, tone: "bg-emerald-500/10 text-emerald-500" }
    : imported > 0
      ? { title: `Imported ${imported} of ${sent}`, Icon: AlertTriangle, tone: "bg-amber-500/10 text-amber-500" }
      : { title: "Nothing imported", Icon: AlertCircle, tone: "bg-destructive/10 text-destructive" };

  return (
    // The page padding its neighbour, the review, has: the summary touched the screen's edge (A-43).
    <motion.div initial="hidden" animate="visible" variants={stagger} className="space-y-5 max-w-7xl mx-auto p-6 lg:p-8">
      <Breadcrumbs items={[{ label: "Invoices", href: "/billing/invoice/list" }, { label: "Import", href: "/billing/invoice/import" }, { label: "Import Summary" }]} />

      {/* Outcome Header */}
      <motion.div variants={fadeUp} className="elevated-card rounded-2xl p-6">
        {/* Wraps on a phone: with the page's padding, "View Invoices" ran past the screen's edge at 390 px (A-43). */}
        <div className="flex flex-wrap items-center gap-4">
          <div className={`w-12 h-12 rounded-2xl flex items-center justify-center ${outcome.tone}`}>
            <outcome.Icon className="w-6 h-6" />
          </div>
          <div className="flex-1">
            <h1 className="text-lg font-display font-bold text-foreground">{outcome.title}</h1>
            <p className="text-sm text-muted-foreground">
              {businessName && <span className="font-medium text-foreground">{businessName}</span>}
              {businessName && " \u2014 "}
              <span className="text-emerald-600 font-semibold">{result.created}</span> imported,{" "}
              <span className="text-amber-600 font-semibold">{result.skipped}</span> skipped
            </p>
          </div>
          <div className="flex gap-2">
            <Link to="/billing/invoice/import" className="premium-btn-outline text-[13px] h-9">
              <ArrowLeft className="w-3.5 h-3.5" /> Import More
            </Link>
            <Link to="/billing/invoice/list" className="premium-btn-primary text-[13px] h-9">
              <FileText className="w-3.5 h-3.5" /> View Invoices
            </Link>
          </div>
        </div>
      </motion.div>

      {/* Outward / Inward / Grand Total Summary */}
      <motion.div variants={fadeUp} className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Outward */}
        <div className="elevated-card rounded-2xl p-5">
          <div className="flex items-center gap-2 mb-3">
            <TrendingUp className="w-4 h-4 text-emerald-500" />
            <h3 className="text-xs font-display font-bold uppercase tracking-wider text-emerald-600">Outward Supply</h3>
            <span className="ml-auto text-xs text-muted-foreground">{outward.invoices.length} invoices</span>
          </div>
          <div className="space-y-2 text-[13px]">
            <div className="flex justify-between"><span className="text-muted-foreground">Taxable Value</span><span className="font-semibold">{fmt(outward.taxable)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">CGST</span><span className="font-medium">{fmt(outward.cgst)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">SGST</span><span className="font-medium">{fmt(outward.sgst)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">IGST</span><span className="font-medium">{fmt(outward.igst)}</span></div>
            <div className="flex justify-between pt-2 border-t border-border/40"><span className="font-semibold">Total Invoice Value</span><span className="font-bold text-emerald-600">{fmt(outward.total)}</span></div>
          </div>
        </div>

        {/* Inward */}
        <div className="elevated-card rounded-2xl p-5">
          <div className="flex items-center gap-2 mb-3">
            <TrendingDown className="w-4 h-4 text-blue-500" />
            <h3 className="text-xs font-display font-bold uppercase tracking-wider text-blue-600">Inward Supply</h3>
            <span className="ml-auto text-xs text-muted-foreground">{inward.invoices.length} invoices</span>
          </div>
          <div className="space-y-2 text-[13px]">
            <div className="flex justify-between"><span className="text-muted-foreground">Taxable Value</span><span className="font-semibold">{fmt(inward.taxable)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">CGST</span><span className="font-medium">{fmt(inward.cgst)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">SGST</span><span className="font-medium">{fmt(inward.sgst)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">IGST</span><span className="font-medium">{fmt(inward.igst)}</span></div>
            <div className="flex justify-between pt-2 border-t border-border/40"><span className="font-semibold">Total Invoice Value</span><span className="font-bold text-blue-600">{fmt(inward.total)}</span></div>
          </div>
        </div>

        {/* Grand Total */}
        <div className="elevated-card rounded-2xl p-5">
          <div className="flex items-center gap-2 mb-3">
            <Receipt className="w-4 h-4 text-primary" />
            <h3 className="text-xs font-display font-bold uppercase tracking-wider text-primary">Grand Total</h3>
            <span className="ml-auto text-xs text-muted-foreground">{allInvoices.length} invoices</span>
          </div>
          <div className="space-y-2 text-[13px]">
            <div className="flex justify-between"><span className="text-muted-foreground">Taxable Value</span><span className="font-semibold">{fmt(grandTotals.taxable)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">CGST</span><span className="font-medium">{fmt(grandTotals.cgst)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">SGST</span><span className="font-medium">{fmt(grandTotals.sgst)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">IGST</span><span className="font-medium">{fmt(grandTotals.igst)}</span></div>
            <div className="flex justify-between pt-2 border-t border-border/40"><span className="font-semibold">Total Invoice Value</span><span className="font-bold text-primary">{fmt(grandTotals.total)}</span></div>
          </div>
        </div>
      </motion.div>

      {/* Errors (if any) */}
      {result.errors && result.errors.length > 0 && (
        <motion.div variants={fadeUp} className="rounded-2xl p-5 bg-destructive/5 border border-destructive/20">
          <h3 className="text-xs font-display font-bold uppercase tracking-wider text-destructive mb-3">Errors ({result.error_count ?? result.errors.length})</h3>
          <ul className="space-y-1 text-[12px] text-muted-foreground max-h-40 overflow-y-auto">
            {result.errors.map((err, i) => <li key={i} className="flex gap-2"><span className="text-destructive shrink-0">{i + 1}.</span>{err}</li>)}
          </ul>
          {(result.error_count ?? 0) > result.errors.length && (
            <p className="mt-2 text-[11px] text-muted-foreground">…and {result.error_count - result.errors.length} more.</p>
          )}
        </motion.div>
      )}

      {/* Bills already on file: skipped, not failed (A-23; review of P2-G3a, I1) */}
      {result.already_on_file?.length > 0 && (
        <motion.div variants={fadeUp} className="rounded-2xl p-5 bg-amber-500/5 border border-amber-500/20">
          <h3 className="text-xs font-display font-bold uppercase tracking-wider text-amber-600 mb-3">Already on file ({result.already_on_file_count})</h3>
          <ul className="space-y-1 text-[12px] text-muted-foreground max-h-40 overflow-y-auto">
            {result.already_on_file.map((msg, i) => <li key={i} className="flex gap-2"><span className="text-amber-600 shrink-0">{i + 1}.</span>{msg}</li>)}
          </ul>
          {result.already_on_file_count > result.already_on_file.length && (
            <p className="mt-2 text-[11px] text-muted-foreground">…and {result.already_on_file_count - result.already_on_file.length} more.</p>
          )}
        </motion.div>
      )}

      {/* Booked, with a note: no error, the bill went in at its lines (full review of PR 2, R1-M4) */}
      {(result.notes?.length ?? 0) > 0 && (
        <motion.div variants={fadeUp} className="rounded-2xl p-5 bg-secondary/20 border border-border/40">
          <h3 className="text-xs font-display font-bold uppercase tracking-wider text-muted-foreground mb-3">Notes ({result.note_count ?? result.notes!.length})</h3>
          <ul className="space-y-1 text-[12px] text-muted-foreground max-h-40 overflow-y-auto">
            {result.notes!.map((msg, i) => <li key={i} className="flex gap-2"><span className="shrink-0">{i + 1}.</span>{msg}</li>)}
          </ul>
          {(result.note_count ?? 0) > result.notes!.length && (
            <p className="mt-2 text-[11px] text-muted-foreground">…and {result.note_count! - result.notes!.length} more.</p>
          )}
        </motion.div>
      )}

      {/* Invoice Details Table */}
      <motion.div variants={fadeUp} className="elevated-card rounded-2xl overflow-hidden">
        <div className="p-5 border-b border-border/30">
          <h3 className="text-sm font-display font-bold text-foreground">Imported Invoices</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[12px]">
            <thead>
              <tr className="bg-secondary/30 text-muted-foreground">
                <th className="px-3 py-2.5 text-left font-semibold">#</th>
                <th className="px-3 py-2.5 text-left font-semibold">Bill No.</th>
                <th className="px-3 py-2.5 text-left font-semibold">Date</th>
                <th className="px-3 py-2.5 text-left font-semibold">Party Name</th>
                <th className="px-3 py-2.5 text-center font-semibold">Type</th>
                <th className="px-3 py-2.5 text-left font-semibold">Commodity</th>
                <th className="px-3 py-2.5 text-right font-semibold">Qty</th>
                <th className="px-3 py-2.5 text-right font-semibold">Rate</th>
                <th className="px-3 py-2.5 text-center font-semibold whitespace-nowrap">GST&nbsp;%</th>
                <th className="px-3 py-2.5 text-right font-semibold">Taxable</th>
                <th className="px-3 py-2.5 text-right font-semibold">CGST</th>
                <th className="px-3 py-2.5 text-right font-semibold">SGST</th>
                <th className="px-3 py-2.5 text-right font-semibold">IGST</th>
                <th className="px-3 py-2.5 text-right font-semibold">Total</th>
              </tr>
            </thead>
            <tbody>
              {allInvoices.map((inv, idx) => {
                // A bill of more lines is "N lines", each line in the title, and every rate it has: the first line's
                // commodity, rate and GST showed with every line's weight added, 10 g of gold and 100 g of silver as
                // 110.000 (A-38's twin, as the review shows them).
                const many = inv.items.length > 1;
                const lines = inv.items.map(i => `${i.productName}: ${i.qty} ${i.unit || "gms"} @ ₹${fmt(i.rate)}`).join("\n");
                const rates = Array.from(new Set(inv.items.map(i => i.gstRate))).filter((r): r is number => typeof r === "number");
                return (
                <tr key={idx} className="border-t border-border/20 hover:bg-secondary/10 transition-colors">
                  <td className="px-3 py-2 text-muted-foreground">{idx + 1}</td>
                  <td className="px-3 py-2 font-medium">{inv.invoiceNumber}</td>
                  <td className="px-3 py-2 text-muted-foreground">{inv.invoice_date}</td>
                  <td className="px-3 py-2">{inv.customerName}</td>
                  <td className="px-3 py-2 text-center">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${inv.type === "OUTWARD" ? "bg-emerald-500/10 text-emerald-600" : "bg-blue-500/10 text-blue-600"}`}>
                      {inv.type}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {many ? <span title={lines}>{inv.items.length} lines</span> : inv.items[0]?.productName || "-"}
                  </td>
                  <td className="px-3 py-2 text-right font-mono">{many ? "-" : (inv.items[0]?.qty ?? 0).toFixed(3)}</td>
                  <td className="px-3 py-2 text-right font-mono">{many ? "-" : inv.items[0]?.rate?.toFixed(2) || "-"}</td>
                  <td className="px-3 py-2 text-center font-mono text-muted-foreground">{rates.length ? rates.map(r => `${r}%`).join("/") : "-"}</td>
                  <td className="px-3 py-2 text-right font-mono">{fmt(inv.subtotal)}</td>
                  <td className="px-3 py-2 text-right font-mono">{fmt(inv.totalCGST)}</td>
                  <td className="px-3 py-2 text-right font-mono">{fmt(inv.totalSGST)}</td>
                  <td className="px-3 py-2 text-right font-mono">{fmt(inv.totalIGST)}</td>
                  <td className="px-3 py-2 text-right font-mono font-semibold">{fmt(inv.total)}</td>
                </tr>
                );
              })}
              {allInvoices.length === 0 && (
                <tr><td colSpan={14} className="px-3 py-6 text-center text-muted-foreground">
                  {unlisted ? "The server didn't say which bills went in, so they can't be listed or totalled here: the Invoices list has them."
                    : "No bills were imported: what's above says why."}
                </td></tr>
              )}
            </tbody>
            <tfoot>
              <tr className="bg-primary/5 border-t-2 border-primary/20 font-semibold">
                <td colSpan={9} className="px-3 py-2.5 text-right">TOTAL</td>
                <td className="px-3 py-2.5 text-right font-mono">{fmt(grandTotals.taxable)}</td>
                <td className="px-3 py-2.5 text-right font-mono">{fmt(grandTotals.cgst)}</td>
                <td className="px-3 py-2.5 text-right font-mono">{fmt(grandTotals.sgst)}</td>
                <td className="px-3 py-2.5 text-right font-mono">{fmt(grandTotals.igst)}</td>
                <td className="px-3 py-2.5 text-right font-mono text-primary">{fmt(grandTotals.total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </motion.div>
    </motion.div>
  );
}
