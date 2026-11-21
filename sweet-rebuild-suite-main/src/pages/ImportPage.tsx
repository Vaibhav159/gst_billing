import { logger } from "@/utils/logger";
import { Link, useNavigate } from "react-router-dom";
import {
  Upload, Download, FileText, ArrowLeft, CheckCircle2, AlertTriangle,
  FileSpreadsheet, Info, Package, Users, Receipt, Plus,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useBusinesses, useProducts } from "@/hooks/useDataStore";
import Breadcrumbs from "@/components/Breadcrumbs";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/utils/utils";
import { useToast } from "@/hooks/use-toast";
import { matchFirm, parseInvoiceExcel, toImportReadyInvoices } from "@/utils/parseInvoiceExcel";
import { hasGstin } from "@/utils/gstin";
import { csvImportSummary } from "@/utils/csvImportSummary";
import { downloadSampleExcel } from "@/utils/generateSampleExcel";
import { formatApiError, errorTag } from "@/utils/apiError";

// Firms aren't imported: the page never worked, and the user chose on 26 Oct to remove it (A-09).
interface ImportPageProps { type: "customer" | "product" | "invoice" }

const configs = {
  customer: {
    title: "Import Customers",
    back: "/billing/customer/list",
    breadcrumb: [{ label: "Customers", href: "/billing/customer/list" }, { label: "Import" }],
    columns: [
      { name: "Name", required: true, example: "Rajesh Kumar" },
      // The PAN tax forms give as their example: the GSTIN shown failed its check digit, as the template's did (A-25).
      { name: "GST Number", required: false, example: "27ABCDE1234F1Z0" },
      { name: "PAN", required: false, example: "ABCDE1234F" },
      // The server needs a name only (A-27).
      { name: "Mobile", required: false, example: "9876543210" },
      { name: "Email", required: false, example: "raj@mail.com" },
      { name: "State", required: false, example: "Maharashtra" },
      { name: "Address", required: false, example: "123 Main St" },
    ],
    showBusiness: true,
    icon: Users,
    color: "text-primary",
    bg: "bg-primary/10",
  },
  product: {
    title: "Import Products",
    back: "/billing/product/list",
    breadcrumb: [{ label: "Products", href: "/billing/product/list" }, { label: "Import" }],
    columns: [
      { name: "Product Name", required: true, example: "Diamond Ring" },
      { name: "HSN Code", required: true, example: "71131910" },
      { name: "GST Rate (%)", required: true, example: "3" },
      { name: "Description", required: false, example: "22K gold ring" },
    ],
    showBusiness: false,
    icon: Package,
    color: "text-chart-3",
    bg: "bg-chart-3/10",
  },
  invoice: {
    title: "Import Invoices",
    back: "/billing/invoice/list",
    breadcrumb: [{ label: "Invoices", href: "/billing/invoice/list" }, { label: "Import" }],
    columns: [
      // 7 required columns \u2014 no silent defaults; HSN + GST rate are resolved
      // from the Product master via the Commodity name.
      { name: "Bill No.", required: true, example: "100", note: "" },
      { name: "Invoice Date", required: true, example: "06-02-2026", note: "DD-MM-YYYY" },
      { name: "Party Name", required: true, example: "Rajesh Kumar", note: "" },
      { name: "GST Number", required: false, example: "08ABCDE1234F1Z0", note: "blank cell allowed (= unregistered)" },
      { name: "Commodity", required: true, example: "Gold Ornaments", note: "must match a product in your Product list" },
      // In each line's own unit, its product's (A-15): "Qty (gm)" and "Rate (₹/gm)" said grams for every line.
      { name: "Qty", required: true, example: "37.740", note: "in its product's unit" },
      { name: "Rate (\u20b9 per unit)", required: true, example: "16397.00", note: "" },
      // Auto-derived (won't be shown as required in UI, but parser reads them
      // if the file does include them \u2014 useful when re-importing existing exports)
      { name: "HSN Code", required: false, example: "711319", note: "from Product list" },
      { name: "GST Rate", required: false, example: "3%", note: "from Product list" },
      // As the example's Qty x Rate makes them: 618661.80 isn't 37.740 x 16397, a row the import refuses (review of P2-G3a, M8).
      { name: "Taxable Value (\u20b9)", required: false, example: "618822.78", note: "= Qty \u00d7 Rate" },
      { name: "CGST (\u20b9)", required: false, example: "9282.34", note: "computed" },
      { name: "SGST (\u20b9)", required: false, example: "9282.34", note: "computed" },
      { name: "IGST (\u20b9)", required: false, example: "0.00", note: "computed (inter-state)" },
      { name: "Total Invoice Value (\u20b9)", required: false, example: "637387.46", note: "= Taxable + tax" },
    ],
    showBusiness: true,
    icon: Receipt,
    color: "text-chart-1",
    bg: "bg-chart-1/10",
  },
};

const fadeUp = {
  hidden: { opacity: 0, y: 16 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.4, ease: "easeOut" as const } },
};
const stagger = { hidden: {}, visible: { transition: { staggerChildren: 0.06 } } };

export default function ImportPage({ type }: ImportPageProps) {
  const config = configs[type];
  const { toast } = useToast();
  const navigate = useNavigate();
  const { items: businesses } = useBusinesses();
  // Products fetched only when generating the import template (invoice flow)
  const { items: productsForTemplate, isLoading: productsLoading } = useProducts(undefined, undefined, type === "invoice");
  // A file dropped while the product list loads, read once it is in: read before, it took nothing from the list, and a
  // blank HSN the server books as its product's was "none" in the review, its rate and unit none too (HSN review, HSN-4).
  const [waiting, setWaiting] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [bizFilter, setBizFilter] = useState("all");
  const [importing, setImporting] = useState(false);
  // What the customer or product import did: "Import Complete!" under a green tick, and "View Invoices", showed after
  // an import that refused every row. Titled as the Backup wizard's result is (A-27; full review of PR 2, R3-I3).
  const [outcome, setOutcome] = useState<{ made: boolean; failed: boolean; first: string } | null>(null);
  const importDone = outcome !== null;
  const complete = !!outcome?.made && !outcome.failed;

  const Icon = config.icon;

  // In any case: "BILLS.CSV" was refused, and "BILLS.XLSX" would be taken for a CSV.
  const isExcelFile = (f: File) => /\.xlsx?$/i.test(f.name);

  const handleFile = (f: File | null) => {
    if (f && !/\.csv$/i.test(f.name) && !isExcelFile(f)) {
      toast({ title: "Invalid File", description: "Please upload a CSV or Excel (.xlsx) file.", variant: "destructive" });
      return;
    }
    // A CSV of invoices is reviewed as a sheet is, under the firm picked: it names none (review of P2-G3a, R0).
    const picked = businesses.find(b => String(b.id) === bizFilter);
    if (f && type === "invoice" && !isExcelFile(f) && !picked) {
      toast({ title: "Pick the firm these invoices are for", description: "A CSV names no firm: pick it above, then upload the file again.", variant: "destructive" });
      return;
    }
    setFile(f);
    setOutcome(null);
    setWaiting(f && type === "invoice" && productsLoading ? f : null);

    // Invoices, from a sheet or a CSV, are parsed for the review
    if (f && type === "invoice" && !productsLoading) {
      const reader = new FileReader();
      reader.onload = (e) => {
        try {
          const data = e.target?.result as ArrayBuffer;
          const result = parseInvoiceExcel(data);
          // A sheet that names a GSTIN not the firm picked's is refused, a CSV's "GSTIN:" row too: the server books
          // every bill under the firm picked, and the review showed the sheet's firm, ticked, with its State's heads. A
          // bill is the seller's named on it, whatever the file type (review of P2-G3b's fix round, M-a).
          if (picked) {
            const own = (gstin: string) => gstin.trim().toUpperCase();
            const other = result.firms.find(sheet => hasGstin(sheet.gstin) && own(sheet.gstin) !== own(picked.gst_number || ""));
            if (other) {
              toast({ title: "This file is for another firm", variant: "destructive", duration: 15000,
                      description: `Its sheet ${other.firmName} is for GSTIN ${other.gstin}, not ${picked.name} (${picked.gst_number}). `
                        + `Pick that firm, or "Auto-detect (match GSTIN)" to import each sheet under its own firm, then upload the file again.` });
              return;
            }
          }
          // Each sheet's firm goes on it before the heads are worked out against its State: on a CSV, and on a sheet
          // that names no GSTIN, the firm picked, else the one the review matches by the sheet's name (its tab, or a
          // title row). Put on after, or under "Auto-detect" not at all, a sale to another State's buyer was CGST +
          // SGST, and the server takes the place of supply from the heads (review of P2-G3b, C-1; of its fix round,
          // I-a). A sheet that names its GSTIN keeps it.
          result.firms.forEach(sheet => {
            if (isExcelFile(f) && hasGstin(sheet.gstin)) return;
            const firm = matchFirm(businesses, sheet.firmName, sheet.gstin, bizFilter);
            if (firm) { sheet.firmName = firm.name; sheet.gstin = firm.gst_number || ""; }
          });
          // mapDjangoProduct in useDataStore renames the API fields to
          // `hsn` (string) and `gstRate` (percentage form, e.g. 3 = 3%).
          // toImportReadyInvoices accepts either name shape, but passing the
          // raw camelCase fields here keeps things explicit.
          const invoices = toImportReadyInvoices(
            result,
            (productsForTemplate || []).map((p: any) => ({
              name: p.name,
              hsn: p.hsn,
              gstRate: p.gstRate,
              // Its lines' unit, which the preview shows and the server stores (A-15).
              defaultUnit: p.defaultUnit,
            })),
          );
          // "File", not "Excel file", here and below: a CSV comes this way too (review of P2-G3b, S-3).
          if (invoices.length > 0) {
            toast({ title: "File Read", description: `Found ${invoices.length} invoices from ${result.firms.length} firm(s)` });
            // Navigate to full-screen review page
            navigate("/billing/import/review", {
              state: {
                parsedInvoices: invoices,
                fileName: f.name,
                bizFilter: bizFilter !== "all" ? bizFilter : undefined,
              },
            });
          } else {
            // A file that reads as nothing (UTF-16 with no byte-order mark, say) is said to be unreadable (review of
            // P2-G3b, S-4).
            toast({ title: "No Invoices Found", description: "Couldn't read any invoices from this file. Save it from Excel as "
                    + ".xlsx or CSV, with the template's headings.", variant: "destructive" });
          }
        } catch (err) {
          logger.error("Excel parse error:", err);
          // A workbook locked with a password is said so, with what to do, as the server says it for the customer and
          // product files: "Check the format" said nothing of it (full review of PR 2, R3-M1).
          const locked = /password/i.test(String((err as Error)?.message ?? err));
          toast({ title: "Parse Error", variant: "destructive", description: locked
            ? "This workbook is locked with a password. Remove its password, or save it as .xlsx or CSV, then upload it."
            : "Could not read this file. Check the format." });
        }
      };
      reader.readAsArrayBuffer(f);
    }
  };
  useEffect(() => {
    if (!waiting || productsLoading) return;
    setWaiting(null);
    if (file === waiting) handleFile(waiting);  // not when it was removed meanwhile
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, productsLoading]);

  // Customers and products: invoices, a sheet's or a CSV's, are imported from the review page.
  const handleImport = async () => {
    if (!file) return;
    setImporting(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("type", type);
      if (bizFilter !== "all") formData.append("business_id", bizFilter);
      const { default: api } = await import("@/utils/api");
      const res = await api.post("csv/import/", formData, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      // What the server did, refused rows included (review of M27).
      const summary = csvImportSummary(res.data ?? {}, file.name);
      const made = (Number(res.data?.customers_created) || 0) + (Number(res.data?.products_created) || 0);
      setOutcome({ made: made > 0, failed: !summary.ok, first: [...(res.data?.errors ?? []), ...(res.data?.notes ?? [])][0] ?? "" });
      toast({ title: summary.title, description: summary.description,
              ...(summary.ok ? {} : { variant: "destructive" as const, duration: 15000 }) });
    } catch (err: any) {
      logger.error("Import error:", err?.response?.status, err?.response?.data);
      toast({ title: `Import Failed ${errorTag(err)}`, description: formatApiError(err, "Import failed. Check your file format."), variant: "destructive", duration: 15000 });
    }
    setImporting(false);
  };

  // Invoices import from the review page only, a CSV's too.
  const importOff = !file || importing || importDone || type === "invoice";

  const handleSampleDownload = () => {
    const headers = config.columns.map((c) => c.name).join(",");
    const sampleRow = config.columns.map((c) => c.example).join(",");
    const csv = `${headers}\n${sampleRow}`;
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `${type}-import-sample.csv`; a.click();
    URL.revokeObjectURL(url);
    toast({ title: "Sample Downloaded", description: `${type}-import-sample.csv` });
  };

  return (
    // The letter shortcuts are off, as they are on the review page where the rows are edited (re-review of D-20).
    <div data-shortcuts="off" className="p-6 lg:p-10 space-y-7 max-w-[1440px] mx-auto">
      <Breadcrumbs items={config.breadcrumb} />

      {/* Header */}
      <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}
        className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className={cn("w-12 h-12 rounded-2xl border flex items-center justify-center",
            `${config.bg} border-current/20`)}>
            <Icon className={cn("w-5 h-5", config.color)} />
          </div>
          <div>
            <h1 className="text-3xl font-display font-bold text-foreground tracking-tight">{config.title}</h1>
            <p className="text-sm text-muted-foreground mt-0.5">Upload a CSV or Excel file to bulk import records</p>
          </div>
        </div>
        <Link to={config.back} className="premium-btn-ghost text-[13px] h-9"><ArrowLeft className="w-4 h-4" /> Back</Link>
      </motion.div>

      <motion.div variants={stagger} initial="hidden" animate="visible"
        className="grid grid-cols-1 lg:grid-cols-12 gap-6">

        {/* CSV Format Reference — compact two-column table + a single
            collapsible tips block instead of two stacked cards. Used to be
            15+ vertical rows that dwarfed the upload area; now fits in
            roughly the same height as the drop zone itself. */}
        <motion.div variants={fadeUp} className="lg:col-span-4 space-y-4">
          <div className="elevated-card rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className={cn("w-7 h-7 rounded-lg flex items-center justify-center", config.bg)}>
                  <FileSpreadsheet className={cn("w-3.5 h-3.5", config.color)} />
                </div>
                <h2 className="text-[11px] font-display font-semibold text-muted-foreground uppercase tracking-wider">Column Reference</h2>
              </div>
              <span className="text-[10px] text-muted-foreground tabular-nums">
                {config.columns.filter((c) => c.required).length} required · {config.columns.length} total
              </span>
            </div>

            {/* Single compact table: field · example.  required rows pinned
                first and tinted; optional rows follow with a muted tone. */}
            <div className="rounded-lg border border-border/40 overflow-hidden">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="bg-secondary/30 text-muted-foreground">
                    <th className="px-3 py-1.5 text-left font-semibold uppercase tracking-wider text-[10px]">Field</th>
                    <th className="px-3 py-1.5 text-left font-semibold uppercase tracking-wider text-[10px]">Example</th>
                  </tr>
                </thead>
                <tbody>
                  {[...config.columns.filter((c) => c.required), ...config.columns.filter((c) => !c.required)].map((col) => (
                    <tr key={col.name} className={cn("border-t border-border/20", col.required ? "bg-primary/[0.03]" : "")}>
                      <td className="px-3 py-1.5 text-foreground/90 font-medium">
                        {col.name}{col.required && <span className="text-destructive ml-0.5">*</span>}
                      </td>
                      <td className="px-3 py-1.5 text-muted-foreground font-mono truncate max-w-[160px]">
                        {col.example || (col as any).note || "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {type === "invoice" ? (
              <div className="space-y-2">
                <button
                  onClick={() => {
                    downloadSampleExcel({
                      businesses: businesses.map((b: any) => ({ name: b.name, gst_number: b.gst_number })),
                      products: (productsForTemplate || []).map((p: any) => ({ name: p.name })),
                      includeInward: false,
                      withSamples: true,
                    });
                    toast({ title: "Smart Template Downloaded", description: `Pre-filled with your ${businesses.length} business(es) and ${(productsForTemplate || []).length} product(s)` });
                  }}
                  className="premium-btn-primary w-full text-[12px] h-10"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" /> Download Smart Template
                </button>
                <button
                  onClick={() => {
                    downloadSampleExcel({
                      businesses: businesses.map((b: any) => ({ name: b.name, gst_number: b.gst_number })),
                      products: (productsForTemplate || []).map((p: any) => ({ name: p.name })),
                      includeInward: true,
                      withSamples: true,
                    });
                    toast({ title: "Full Template Downloaded", description: "Includes both Outward + Inward sheets per business" });
                  }}
                  className="premium-btn-outline w-full text-[11px] h-9"
                >
                  <Download className="w-3.5 h-3.5" /> + Inward sheets too
                </button>
                <p className="text-[10px] text-muted-foreground text-center">Pre-filled with your real businesses, GSTINs, and product list dropdowns.</p>
              </div>
            ) : (
              <button onClick={handleSampleDownload} className="premium-btn-outline w-full text-[12px] h-10">
                <Download className="w-3.5 h-3.5" /> Sample CSV
              </button>
            )}

            {/* Tips fold inline so they're visible without scroll, but a
                two-column grid keeps them tight. */}
            <details className="rounded-lg border border-border/30 bg-secondary/10 group">
              <summary className="flex items-center gap-2 px-3 py-2 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                <Info className="w-3.5 h-3.5 text-chart-3" />
                <span className="text-[11px] font-semibold text-foreground/80 uppercase tracking-wider">Tips</span>
                <span className="ml-auto text-[10px] text-muted-foreground group-open:rotate-90 transition-transform">›</span>
              </summary>
              <ul className="px-3 pb-3 grid grid-cols-1 gap-1.5 text-[11px] text-muted-foreground">
                <li className="flex items-start gap-2"><span className="w-1 h-1 rounded-full bg-chart-3 mt-1.5 shrink-0" />* fields are required; the rest get sensible defaults.</li>
                <li className="flex items-start gap-2"><span className="w-1 h-1 rounded-full bg-chart-3 mt-1.5 shrink-0" />CSV and Excel (.xlsx) both work — one sheet per firm or all-in-one.</li>
                {type === "invoice" && <li className="flex items-start gap-2"><span className="w-1 h-1 rounded-full bg-chart-3 mt-1.5 shrink-0" />Qty and Rate are in each line's own unit, its product's (gms, ct, pcs…).</li>}
                <li className="flex items-start gap-2"><span className="w-1 h-1 rounded-full bg-chart-3 mt-1.5 shrink-0" />Duplicates (same Bill No. + Business + FY) are detected automatically.</li>
                {/* The review's, the invoice page's alone: the customer and product pages commit at once, and there is no
                    inline add (full review of PR 2, R3-S2). */}
                {type === "invoice" && <>
                  <li className="flex items-start gap-2"><span className="w-1 h-1 rounded-full bg-chart-3 mt-1.5 shrink-0" />New customers are added when you import; a near match is offered to pick.</li>
                  <li className="flex items-start gap-2"><span className="w-1 h-1 rounded-full bg-chart-3 mt-1.5 shrink-0" />Nothing is committed until you confirm on the review.</li>
                </>}
              </ul>
            </details>
          </div>
        </motion.div>

        {/* Upload Area — numbered step pattern so the workflow is obvious
            even to first-time users. Step 1 (Target Business) is tighter
            and sits as a compact card; Step 2 (Drop Zone) is the visual
            hero. The previous version put the business filter in its own
            full-width card stacked above the drop zone, which doubled the
            vertical space without communicating sequence. */}
        <motion.div variants={fadeUp} className="lg:col-span-8 space-y-5">

          {/* Step 1 · Business filter */}
          {config.showBusiness && (
            <div className="elevated-card rounded-2xl p-4">
              {/* On a phone the select goes under its label: beside a 260 px select, the label and its help wrapped a
                  word a line in what was left (full review of PR 2, R3-M9). */}
              <div className="flex flex-wrap items-center gap-3">
                <span className="w-7 h-7 rounded-full bg-primary/15 text-primary flex items-center justify-center text-[12px] font-bold shrink-0">1</span>
                <div className="flex-1 min-w-[12rem]">
                  <label className="text-[11px] font-semibold text-foreground uppercase tracking-wider block">Target Business</label>
                  {/* Customers are added to the firm picked: "Auto-detect" meant nothing there, and the server answered "Pick the
                      firm these customers belong to" (R3-S2). */}
                  <p className="text-[10px] text-muted-foreground">{type === "customer" ? "The firm these customers are added to."
                    : "Auto-detect matches by GSTIN in the file; override to force one business."}</p>
                </div>
                <select value={bizFilter} onChange={(e) => setBizFilter(e.target.value)} className="premium-select w-full sm:w-auto sm:min-w-[260px] text-[12px]">
                  <option value="all">{type === "customer" ? "Pick the firm these customers belong to…" : "Auto-detect (match GSTIN)"}</option>
                  {businesses.map((b) => <option key={b.id} value={b.id}>{b.name} — {b.gst_number}</option>)}
                </select>
              </div>
            </div>
          )}

          {/* Step 2 · Drop Zone */}
          <div className="elevated-card rounded-2xl p-5 space-y-4">
            <div className="flex items-center gap-3">
              <span className="w-7 h-7 rounded-full bg-primary/15 text-primary flex items-center justify-center text-[12px] font-bold shrink-0">2</span>
              <div className="flex-1">
                <h2 className="text-[11px] font-semibold text-foreground uppercase tracking-wider">Upload File</h2>
                <p className="text-[10px] text-muted-foreground">CSV or Excel · Max 5MB{type === "invoice" ? " · We'll preview before anything is saved." : ""}</p>
              </div>
              {file && !importDone && (
                <button
                  onClick={(e) => { e.stopPropagation(); setFile(null); }}
                  className="text-[11px] text-muted-foreground hover:text-destructive font-medium"
                >
                  Remove file
                </button>
              )}
            </div>

            <div
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => { e.preventDefault(); setDragOver(false); handleFile(e.dataTransfer.files[0]); }}
              onClick={() => document.getElementById("file-input")?.click()}
              className={cn(
                "border-2 border-dashed rounded-2xl p-10 text-center cursor-pointer transition-all duration-300",
                dragOver ? "border-primary bg-primary/5 scale-[1.01]" :
                file && (!importDone || complete) ? "border-success/40 bg-success/3" :
                "border-border/60 hover:border-primary/40 hover:bg-secondary/10"
              )}
            >
              <AnimatePresence mode="wait">
                {outcome ? (
                  <motion.div key="done" initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="space-y-2">
                    {complete
                      ? <CheckCircle2 className="w-10 h-10 text-success mx-auto" />
                      : <AlertTriangle className={cn("w-10 h-10 mx-auto", outcome.made || !outcome.failed ? "text-amber-500" : "text-destructive")} />}
                    <p className={cn("text-[14px] font-semibold", complete ? "text-success" : outcome.made || !outcome.failed ? "text-amber-500" : "text-destructive")}>
                      {complete ? "Import Complete!" : outcome.made ? "Import finished with errors" : "Nothing imported"}
                    </p>
                    {!complete && outcome.first && <p className="text-[11px] text-muted-foreground max-w-md mx-auto">{outcome.first}</p>}
                    <p className="text-[11px] text-muted-foreground">Click to upload another file</p>
                  </motion.div>
                ) : file ? (
                  <motion.div key="file" initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="space-y-1.5">
                    <FileText className="w-10 h-10 text-success/70 mx-auto" />
                    <p className="text-[14px] font-semibold text-foreground">{file.name}</p>
                    <p className="text-[12px] text-muted-foreground">{(file.size / 1024).toFixed(1)} KB · {waiting ? "Reading your product list first…" : "Click to swap"}</p>
                  </motion.div>
                ) : (
                  <motion.div key="empty" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-1.5">
                    <Upload className="w-10 h-10 text-muted-foreground/40 mx-auto" />
                    <p className="text-[14px] font-semibold text-foreground">Drag & drop your file</p>
                    <p className="text-[12px] text-muted-foreground">or click to browse · CSV or Excel (.xlsx)</p>
                  </motion.div>
                )}
              </AnimatePresence>
              {/* Cleared after each pick, so "Remove file" or a refused pick lets the same file be picked again: a browser
                  sends no change for the file the box holds (review of P2-G3b, M-1). */}
              <input id="file-input" type="file" accept=".csv,.xlsx,.xls" className="hidden"
                onChange={(e) => { handleFile(e.target.files?.[0] || null); e.target.value = ""; }} />
            </div>
          </div>

          {/* Actions */}
          {file && !importDone && (
            <div className="elevated-card rounded-2xl p-5">
              <div className="flex items-center gap-3">
                <Link to={config.back} className="premium-btn-ghost text-[13px] h-10 flex-1">
                  <ArrowLeft className="w-4 h-4" /> Cancel
                </Link>
                <button
                  onClick={handleImport}
                  disabled={importOff}
                  // Looks as it is: grey with a "not allowed" cursor, it worked for a CSV of customers or products (A-39).
                  className={cn(
                    "flex-1 h-10 rounded-xl text-[13px] font-semibold flex items-center justify-center gap-2 transition-all",
                    importOff
                      ? "bg-secondary/40 text-muted-foreground cursor-not-allowed"
                      : "bg-primary text-primary-foreground hover:brightness-110"
                  )}
                >
                  {importing ? (
                    <motion.div animate={{ rotate: 360 }} transition={{ duration: 1, repeat: Infinity, ease: "linear" }}
                      className="w-4 h-4 border-2 border-current border-t-transparent rounded-full" />
                  ) : (
                    <Plus className="w-4 h-4" />
                  )}
                  {importing ? "Importing..." : "Import Records"}
                </button>
              </div>
            </div>
          )}

          {/* Post-import actions */}
          {importDone && (
            <div className="elevated-card rounded-2xl p-5">
              <div className="flex items-center gap-3">
                {/* The page's own list: "View Invoices" showed after a customer or product import (R3-I3). */}
                <Link to={config.back} className="premium-btn-primary text-[13px] h-10 flex-1">
                  <Icon className="w-4 h-4" /> View {type === "product" ? "Products" : "Customers"}
                </Link>
                <button
                  onClick={() => {
                    setFile(null);
                    setOutcome(null);
                  }}
                  className="premium-btn-outline text-[13px] h-10 flex-1"
                >
                  <Upload className="w-4 h-4" /> Import More
                </button>
              </div>
            </div>
          )}

          {/* Preview hint */}
          {file && !importDone && (
            <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
              className="flex items-center gap-3 px-5 py-3.5 rounded-xl border border-chart-3/20 bg-chart-3/5 text-[12px] text-muted-foreground">
              <AlertTriangle className="w-4 h-4 text-chart-3 shrink-0" />
              <span>Records will be validated before import. Invalid rows will be skipped with a summary report.</span>
            </motion.div>
          )}
        </motion.div>
      </motion.div>
    </div>
  );
}
