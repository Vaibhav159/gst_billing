import { logger } from "@/utils/logger";
import { Link, useNavigate } from "react-router-dom";
import {
  Upload, Download, FileText, ArrowLeft, CheckCircle2, AlertTriangle,
  FileSpreadsheet, Info, Package, Users, Receipt, Eye,
  UserPlus, X, Plus, AlertCircle, Check, Copy, Pencil,
} from "lucide-react";
import { useState, useEffect, useMemo, useCallback } from "react";
import { useBusinesses, useCustomers, useProducts, fetchAllInvoices } from "@/hooks/useDataStore";
import type { Business, Customer, Invoice } from "@/hooks/useDataStore";
import Breadcrumbs from "@/components/Breadcrumbs";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/utils/utils";
import { useToast } from "@/hooks/use-toast";
import { matchFirm, parseInvoiceExcel, toImportReadyInvoices } from "@/utils/parseInvoiceExcel";
import { hasGstin } from "@/utils/gstin";
import { applyRowEdit } from "@/utils/importRowEdit";
import { csvImportSummary } from "@/utils/csvImportSummary";
import type { ImportReadyInvoice } from "@/utils/parseInvoiceExcel";
import { indianStates } from "@/utils/mockData";
import { downloadSampleExcel } from "@/utils/generateSampleExcel";
import { formatApiError, errorTag } from "@/utils/apiError";
import { mobileProblem, phoneDigits } from "@/utils/phone";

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

// ─── Validation types ───
interface ValidationResult {
  invoice: ImportReadyInvoice;
  businessMatch: Business | null;
  customerMatch: Customer | null;
  isDuplicate: boolean;
  status: "ready" | "missing_business" | "missing_customer" | "duplicate";
}

// ─── Rounding: below .5 down, above .5 up (standard Math.round) ───
function roundAmount(val: number): number {
  return Math.round(val * 100) / 100;
}

// ─── Quick Add Customer Modal (inline) ───
export function InlineQuickAddCustomer({
  defaultName,
  defaultGST,
  businessIds,
  allCustomers,
  onCreated,
  onCancel,
}: {
  defaultName: string;
  defaultGST: string;
  businessIds: string[];
  allCustomers: Customer[];
  onCreated: (c: Customer) => void;
  onCancel: () => void;
}) {
  const { create: createCustomer } = useCustomers();
  const { toast } = useToast();
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [form, setForm] = useState({
    name: defaultName,
    gst: defaultGST.includes("(PAN)") ? "" : defaultGST === "-" ? "" : defaultGST,
    pan: defaultGST.includes("(PAN)") ? defaultGST.replace("(PAN)", "").trim() : "",
    mobile: "",
    state: "Rajasthan",
    address: "",
  });
  const [submitting, setSubmitting] = useState(false);
  // Checked as the other forms check it: with the 10-character cut gone (D-23), an 11-digit typo was saved (M9).
  const [mobileRefused, setMobileRefused] = useState(false);
  const [selectedExistingId, setSelectedExistingId] = useState<string>("");
  const [existingSearch, setExistingSearch] = useState(defaultName);

  const gstStateMap: Record<string, string> = {
    "27": "Maharashtra", "24": "Gujarat", "29": "Karnataka",
    "07": "Delhi", "08": "Rajasthan", "36": "Telangana", "33": "Tamil Nadu",
    "09": "Uttar Pradesh", "19": "West Bengal", "32": "Kerala",
  };

  useEffect(() => {
    if (form.gst.length >= 2) {
      const prefix = form.gst.substring(0, 2);
      if (gstStateMap[prefix] && !form.state) {
        setForm(p => ({ ...p, state: gstStateMap[prefix] }));
      }
    }
  }, [form.gst]);

  const handleSubmit = async () => {
    if (!form.name.trim()) return;
    const mobile = mobileProblem(form.mobile);
    setMobileRefused(!!mobile);
    if (mobile) {
      toast({ title: "Check the mobile number", description: mobile, variant: "destructive" });
      return;
    }
    setSubmitting(true);
    try {
      const payload = {
        name: form.name,
        gst_number: form.gst,
        pan_number: form.pan,
        mobile_number: form.mobile,
        state_name: form.state ? form.state.toUpperCase() : "",
        address: form.address,
        businesses: businessIds,
      };
      const created = await createCustomer(payload);
      toast({ title: "Customer Created", description: form.name });
      onCreated(created as Customer);
    } catch (err: any) {
      toast({ title: `Creation Failed ${errorTag(err)}`, description: formatApiError(err, "Could not create customer."), variant: "destructive", duration: 12000 });
    }
    setSubmitting(false);
  };

  const handleLinkExisting = () => {
    const customer = allCustomers.find(c => String(c.id) === selectedExistingId);
    if (customer) {
      toast({ title: "Customer Linked", description: customer.name });
      onCreated(customer);
    }
  };

  const filteredCustomers = allCustomers.filter(c => {
    const q = existingSearch.toLowerCase();
    return c.name.toLowerCase().includes(q) ||
      c.gst_number?.toLowerCase().includes(q) ||
      c.pan_number?.toLowerCase().includes(q) ||
      c.mobile_number?.includes(q);
  });

  return (
    <motion.div
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: "auto" }}
      exit={{ opacity: 0, height: 0 }}
      className="border border-primary/30 rounded-xl p-4 bg-primary/5 space-y-3"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <UserPlus className="w-4 h-4 text-primary" />
          <span className="text-[12px] font-semibold text-foreground">
            {defaultName}
          </span>
        </div>
        <button onClick={onCancel} className="p-1 rounded hover:bg-secondary/50">
          <X className="w-3.5 h-3.5 text-muted-foreground" />
        </button>
      </div>

      {/* Mode toggle */}
      <div className="flex gap-1 p-0.5 rounded-lg bg-secondary/30 w-fit">
        <button
          onClick={() => setMode("new")}
          className={cn(
            "px-3 py-1 rounded-md text-[11px] font-medium transition-all",
            mode === "new"
              ? "bg-primary text-primary-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          <UserPlus className="w-3 h-3 inline mr-1" />
          Create New
        </button>
        <button
          onClick={() => setMode("existing")}
          className={cn(
            "px-3 py-1 rounded-md text-[11px] font-medium transition-all",
            mode === "existing"
              ? "bg-primary text-primary-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          <Users className="w-3 h-3 inline mr-1" />
          Link Existing
        </button>
      </div>

      {mode === "new" ? (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            <input
              value={form.name}
              onChange={e => setForm(p => ({ ...p, name: e.target.value }))}
              placeholder="Customer Name *"
              className="premium-input text-[12px] h-8 col-span-2 sm:col-span-1"
            />
            <input
              value={form.gst}
              onChange={e => setForm(p => ({ ...p, gst: e.target.value.toUpperCase() }))}
              placeholder="GST Number"
              maxLength={15}
              className="premium-input text-[12px] h-8 font-mono uppercase"
            />
            <input
              value={form.pan}
              onChange={e => setForm(p => ({ ...p, pan: e.target.value.toUpperCase() }))}
              placeholder="PAN"
              maxLength={10}
              className="premium-input text-[12px] h-8 font-mono uppercase"
            />
            <input
              value={form.mobile}
              onChange={e => { setMobileRefused(false); setForm(p => ({ ...p, mobile: phoneDigits(e.target.value) })); }}
              placeholder="Mobile"
              aria-invalid={mobileRefused || undefined}
              className={cn("premium-input text-[12px] h-8 tabular-nums", mobileRefused && "border-destructive/50")}
            />
            <select
              value={form.state}
              onChange={e => setForm(p => ({ ...p, state: e.target.value }))}
              className="premium-select text-[12px] h-8"
            >
              <option value="">State</option>
              {indianStates.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
            <input
              value={form.address}
              onChange={e => setForm(p => ({ ...p, address: e.target.value }))}
              placeholder="Address"
              className="premium-input text-[12px] h-8"
            />
          </div>
          <div className="flex gap-2 justify-end">
            <button onClick={onCancel} className="premium-btn-ghost text-[11px] h-7 px-3">Cancel</button>
            <button
              onClick={handleSubmit}
              disabled={!form.name.trim() || submitting}
              className="premium-btn-primary text-[11px] h-7 px-3"
            >
              {submitting ? "Creating..." : "Create & Link"}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="space-y-2">
            <input
              value={existingSearch}
              onChange={e => { setExistingSearch(e.target.value); setSelectedExistingId(""); }}
              placeholder="Search by name, GST, PAN, or mobile..."
              className="premium-input text-[12px] h-8 w-full"
            />
            <div className="max-h-36 overflow-y-auto rounded-lg border border-border/30 divide-y divide-border/20">
              {filteredCustomers.length === 0 ? (
                <div className="p-3 text-center text-[11px] text-muted-foreground">
                  No matching customers found
                </div>
              ) : (
                filteredCustomers.slice(0, 20).map(c => (
                  <button
                    key={c.id}
                    onClick={() => setSelectedExistingId(String(c.id))}
                    className={cn(
                      "w-full text-left px-3 py-2 flex items-center justify-between gap-2 transition-colors text-[11px]",
                      selectedExistingId === String(c.id)
                        ? "bg-primary/15 border-l-2 border-l-primary"
                        : "hover:bg-secondary/30"
                    )}
                  >
                    <div className="min-w-0">
                      <p className={cn(
                        "font-medium truncate",
                        selectedExistingId === String(c.id) ? "text-primary" : "text-foreground"
                      )}>
                        {c.name}
                      </p>
                      <p className="text-[10px] text-muted-foreground truncate">
                        {[c.gst_number, c.pan_number, c.mobile_number, c.state_name]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </div>
                    {selectedExistingId === String(c.id) && (
                      <Check className="w-3.5 h-3.5 text-primary shrink-0" />
                    )}
                  </button>
                ))
              )}
            </div>
            {filteredCustomers.length > 20 && (
              <p className="text-[10px] text-muted-foreground text-center">
                Showing 20 of {filteredCustomers.length} — type more to narrow down
              </p>
            )}
          </div>
          <div className="flex gap-2 justify-end">
            <button onClick={onCancel} className="premium-btn-ghost text-[11px] h-7 px-3">Cancel</button>
            <button
              onClick={handleLinkExisting}
              disabled={!selectedExistingId}
              className="premium-btn-primary text-[11px] h-7 px-3"
            >
              Link Customer
            </button>
          </div>
        </>
      )}
    </motion.div>
  );
}

export default function ImportPage({ type }: ImportPageProps) {
  const config = configs[type];
  const { toast } = useToast();
  const navigate = useNavigate();
  const { items: businesses } = useBusinesses();
  const { items: customers, refetch: refetchCustomers } = useCustomers();
  // Duplicate detection against every invoice on file, not the first page of
  // 50 — with more than 50 invoices a re-import sailed through unflagged (A16).
  const [existingInvoices, setExistingInvoices] = useState<Invoice[]>([]);
  const refetchInvoices = useCallback(async () => {
    if (type !== "invoice") return;
    try { setExistingInvoices(await fetchAllInvoices()); }
    catch (e) { logger.error("Could not load existing invoices for the duplicate check", e); }
  }, [type]);
  useEffect(() => { void refetchInvoices(); }, [refetchInvoices]);
  // Products fetched only when generating the import template (invoice flow)
  const { items: productsForTemplate } = useProducts(undefined, undefined, type === "invoice");
  const [dragOver, setDragOver] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [bizFilter, setBizFilter] = useState("all");
  const [importing, setImporting] = useState(false);
  const [importDone, setImportDone] = useState(false);
  const [importResult, setImportResult] = useState<{ created: number; skipped: number; errors: string[] } | null>(null);
  const [excelPreview, setExcelPreview] = useState<ImportReadyInvoice[] | null>(null);
  const [showPreview, setShowPreview] = useState(false);

  // For inline customer creation
  const [addingCustomerFor, setAddingCustomerFor] = useState<string | null>(null);
  // Track newly created customers during this session
  const [newlyCreatedCustomers, setNewlyCreatedCustomers] = useState<Customer[]>([]);
  // Track manual name→customer mappings (for "Link Existing" where names differ)
  const [customerNameMap, setCustomerNameMap] = useState<Record<string, Customer>>({});
  // Selected invoices for import (checked ones)
  const [selectedInvoices, setSelectedInvoices] = useState<Set<string>>(new Set());
  // Inline editing state: index of row being edited, null if none
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<{ date: string; party: string; gst: string; qty: string; rate: string }>({ date: "", party: "", gst: "", qty: "", rate: "" });

  const startEditing = (idx: number) => {
    const inv = excelPreview?.[idx];
    if (!inv) return;
    setEditingIdx(idx);
    setEditForm({
      date: inv.invoice_date,
      party: inv.customerName,
      gst: inv.customerGST,
      qty: inv.items[0]?.qty?.toString() || "0",
      rate: inv.items[0]?.rate?.toString() || "0",
    });
  };

  const saveEditing = () => {
    if (editingIdx === null || !excelPreview) return;
    const updated = [...excelPreview];
    const inv = { ...updated[editingIdx] };
    inv.invoice_date = editForm.date;
    inv.customerName = editForm.party;
    inv.customerGST = editForm.gst;
    // Recalculate amounts if qty/rate changed
    const newQty = parseFloat(editForm.qty) || 0;
    const newRate = parseFloat(editForm.rate) || 0;
    if (inv.items.length > 0) {
      // The review page's edit (ImportReview), not a copy of it: this one put
      // the net in the gross amount and rounded each half of the tax (H13).
      Object.assign(inv, applyRowEdit(inv as any, { qty: newQty, rate: newRate }));
    }
    updated[editingIdx] = inv;
    setExcelPreview(updated);
    setEditingIdx(null);
  };

  const cancelEditing = () => setEditingIdx(null);

  const Icon = config.icon;

  // In any case: "BILLS.CSV" was refused, and "BILLS.XLSX" would be taken for a CSV.
  const isExcelFile = (f: File) => /\.xlsx?$/i.test(f.name);

  // ─── Validate parsed invoices against existing data ───
  const validationResults: ValidationResult[] = useMemo(() => {
    if (!excelPreview || excelPreview.length === 0) return [];

    const allCustomers = [...customers, ...newlyCreatedCustomers];

    return excelPreview.map((inv) => {
      // Match business by GSTIN or name
      let businessMatch: Business | null = null;
      if (inv.firmGSTIN) {
        businessMatch = businesses.find(
          b => b.gst_number?.toUpperCase() === inv.firmGSTIN.toUpperCase()
        ) || null;
      }
      if (!businessMatch && inv.firmName) {
        businessMatch = businesses.find(
          b => b.name.toLowerCase().includes(inv.firmName.toLowerCase()) ||
               inv.firmName.toLowerCase().includes(b.name.toLowerCase())
        ) || null;
      }
      // If user selected a specific business, use that
      if (!businessMatch && bizFilter !== "all") {
        businessMatch = businesses.find(b => String(b.id) === bizFilter) || null;
      }

      // Match customer by GST/PAN or name
      let customerMatch: Customer | null = null;
      const custGst = inv.customerGST?.replace("(PAN)", "").trim();
      if (custGst && custGst !== "-" && custGst !== "") {
        const isPan = inv.customerGST?.includes("(PAN)");
        if (isPan) {
          customerMatch = allCustomers.find(
            c => c.pan_number?.toUpperCase() === custGst.toUpperCase()
          ) || null;
        } else {
          customerMatch = allCustomers.find(
            c => c.gst_number?.toUpperCase() === custGst.toUpperCase()
          ) || null;
        }
      }
      if (!customerMatch && inv.customerName) {
        customerMatch = allCustomers.find(
          c => c.name.toLowerCase() === inv.customerName.toLowerCase()
        ) || null;
      }
      // Check manual name→customer mappings (from "Link Existing")
      if (!customerMatch && inv.customerName && customerNameMap[inv.customerName.toLowerCase()]) {
        customerMatch = customerNameMap[inv.customerName.toLowerCase()];
      }

      // Check for duplicate invoice (same invoice number + same business + same date)
      let isDuplicate = false;
      if (businessMatch) {
        isDuplicate = existingInvoices.some(
          existing =>
            existing.invoiceNumber === inv.invoiceNumber &&
            String(existing.businessId) === String(businessMatch!.id) &&
            existing.invoice_date === inv.invoice_date
        );
      }

      // Determine status
      let status: ValidationResult["status"] = "ready";
      if (isDuplicate) status = "duplicate";
      else if (!businessMatch) status = "missing_business";
      else if (!customerMatch) status = "missing_customer";

      return { invoice: inv, businessMatch, customerMatch, isDuplicate, status };
    });
  }, [excelPreview, businesses, customers, newlyCreatedCustomers, existingInvoices, bizFilter, customerNameMap]);

  // ─── Stats ───
  const readyCount = validationResults.filter(v => v.status === "ready").length;
  const missingBizCount = validationResults.filter(v => v.status === "missing_business").length;
  const missingCustCount = validationResults.filter(v => v.status === "missing_customer").length;
  const duplicateCount = validationResults.filter(v => v.status === "duplicate").length;

  // Auto-select all importable invoices when validation results change
  useEffect(() => {
    if (validationResults.length > 0) {
      const importableKeys = new Set(
        validationResults
          .filter(v => v.status === "ready" || v.status === "missing_customer")
          .map(v => `${v.invoice.firmName}-${v.invoice.invoiceNumber}`)
      );
      setSelectedInvoices(importableKeys);
    }
  }, [validationResults]);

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
    setImportDone(false);
    setImportResult(null);
    setExcelPreview(null);
    setShowPreview(false);
    setNewlyCreatedCustomers([]);
    setAddingCustomerFor(null);

    // Invoices, from a sheet or a CSV, are parsed for the review
    if (f && type === "invoice") {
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
          toast({ title: "Parse Error", description: "Could not read this file. Check the format.", variant: "destructive" });
        }
      };
      reader.readAsArrayBuffer(f);
    }
  };

  const handleImport = async () => {
    if (!file) return;
    setImporting(true);
    try {
      // For Excel invoice import, send only selected & ready invoices
      if (isExcelFile(file) && type === "invoice" && excelPreview && excelPreview.length > 0) {
        const toImport = validationResults
          .filter(v =>
            selectedInvoices.has(`${v.invoice.firmName}-${v.invoice.invoiceNumber}`) &&
            (v.status === "ready" || v.status === "missing_customer") // missing_customer → backend will create
          )
          .map(v => {
            const inv = { ...v.invoice };
            // Round amounts before sending
            inv.subtotal = roundAmount(inv.subtotal);
            inv.totalCGST = roundAmount(inv.totalCGST);
            inv.totalSGST = roundAmount(inv.totalSGST);
            inv.totalIGST = roundAmount(inv.totalIGST);
            inv.total = roundAmount(inv.total);
            inv.items = inv.items.map(item => ({
              ...item,
              amount: roundAmount(item.amount),
              cgst: roundAmount(item.cgst),
              sgst: roundAmount(item.sgst),
              igst: roundAmount(item.igst),
            }));
            return inv;
          });

        if (toImport.length === 0) {
          toast({ title: "Nothing to Import", description: "No valid invoices selected.", variant: "destructive" });
          setImporting(false);
          return;
        }

        const { default: api } = await import("@/utils/api");
        const res = await api.post("invoices/bulk-import/", {
          invoices: toImport,
          business_id: bizFilter !== "all" ? bizFilter : undefined,
        });
        const result = res.data;
        setImportDone(true);
        setImportResult(result);
        toast({
          title: "Import Complete",
          description: `${result.created} imported, ${result.skipped} skipped.`,
        });
        // Refresh data
        refetchInvoices();
        refetchCustomers();
        // Navigate to preview page with import results
        navigate("/billing/import/preview", {
          state: {
            invoices: toImport,
            result,
            businessName: businesses.find(b => String(b.id) === bizFilter)?.name || "All Businesses",
          },
        });
      } else {
        // CSV import (original flow)
        const formData = new FormData();
        formData.append("file", file);
        formData.append("type", type);
        if (bizFilter !== "all") formData.append("business_id", bizFilter);
        const { default: api } = await import("@/utils/api");
        const res = await api.post("csv/import/", formData, {
          headers: { "Content-Type": "multipart/form-data" },
        });
        setImportDone(true);
        // What the server did, refused rows included (review of M27).
        const summary = csvImportSummary(res.data ?? {}, file.name);
        toast({ title: summary.title, description: summary.description,
                ...(summary.ok ? {} : { variant: "destructive" as const, duration: 15000 }) });
      }
    } catch (err: any) {
      logger.error("Import error:", err?.response?.status, err?.response?.data);
      toast({ title: `Import Failed ${errorTag(err)}`, description: formatApiError(err, "Import failed. Check your file format."), variant: "destructive", duration: 15000 });
    }
    setImporting(false);
  };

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

  const toggleInvoice = (key: string) => {
    setSelectedInvoices(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleAll = () => {
    const importable = validationResults
      .filter(v => v.status === "ready" || v.status === "missing_customer")
      .map(v => `${v.invoice.firmName}-${v.invoice.invoiceNumber}`);
    if (selectedInvoices.size === importable.length) {
      setSelectedInvoices(new Set());
    } else {
      setSelectedInvoices(new Set(importable));
    }
  };

  // Get unique missing customers
  const missingCustomers = useMemo(() => {
    const seen = new Set<string>();
    return validationResults
      .filter(v => v.status === "missing_customer")
      .filter(v => {
        const key = v.invoice.customerName.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }, [validationResults]);

  const handleCustomerCreated = (customer: Customer, importName?: string) => {
    setNewlyCreatedCustomers(prev => [...prev, customer]);
    // Store manual name mapping if the import name differs from the linked customer name
    const nameToMap = importName || addingCustomerFor;
    if (nameToMap && customer.name.toLowerCase() !== nameToMap.toLowerCase()) {
      setCustomerNameMap(prev => ({ ...prev, [nameToMap.toLowerCase()]: customer }));
    }
    setAddingCustomerFor(null);
    // The validation will re-run due to dependency on newlyCreatedCustomers / customerNameMap
  };

  const statusIcon = (s: ValidationResult["status"]) => {
    switch (s) {
      case "ready": return <Check className="w-3.5 h-3.5 text-success" />;
      case "duplicate": return <Copy className="w-3.5 h-3.5 text-amber-500" />;
      case "missing_business": return <AlertCircle className="w-3.5 h-3.5 text-destructive" />;
      case "missing_customer": return <UserPlus className="w-3.5 h-3.5 text-blue-500" />;
    }
  };

  const statusLabel = (s: ValidationResult["status"]) => {
    switch (s) {
      case "ready": return "Ready";
      case "duplicate": return "Duplicate";
      case "missing_business": return "No Business";
      case "missing_customer": return "New Customer";
    }
  };

  return (
    // Rows are edited here without a <form>, so the letter shortcuts are off (re-review of D-20).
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
                <li className="flex items-start gap-2"><span className="w-1 h-1 rounded-full bg-chart-3 mt-1.5 shrink-0" />Missing customers can be added inline on the review screen.</li>
                <li className="flex items-start gap-2"><span className="w-1 h-1 rounded-full bg-chart-3 mt-1.5 shrink-0" />Nothing is committed until you confirm on the preview.</li>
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
              <div className="flex items-center gap-3">
                <span className="w-7 h-7 rounded-full bg-primary/15 text-primary flex items-center justify-center text-[12px] font-bold shrink-0">1</span>
                <div className="flex-1 min-w-0">
                  <label className="text-[11px] font-semibold text-foreground uppercase tracking-wider block">Target Business</label>
                  <p className="text-[10px] text-muted-foreground">Auto-detect matches by GSTIN in the file; override to force one business.</p>
                </div>
                <select value={bizFilter} onChange={(e) => setBizFilter(e.target.value)} className="premium-select w-auto min-w-[260px] text-[12px]">
                  <option value="all">Auto-detect (match GSTIN)</option>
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
                <p className="text-[10px] text-muted-foreground">CSV or Excel · Max 5MB · We'll preview before anything is saved.</p>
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
                file ? "border-success/40 bg-success/3" :
                "border-border/60 hover:border-primary/40 hover:bg-secondary/10"
              )}
            >
              <AnimatePresence mode="wait">
                {importDone ? (
                  <motion.div key="done" initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="space-y-2">
                    <CheckCircle2 className="w-10 h-10 text-success mx-auto" />
                    <p className="text-[14px] font-semibold text-success">Import Complete!</p>
                    {importResult && (
                      <p className="text-[12px] text-muted-foreground">
                        {importResult.created} imported, {importResult.skipped} skipped
                      </p>
                    )}
                    <p className="text-[11px] text-muted-foreground">Click to upload another file</p>
                  </motion.div>
                ) : file ? (
                  <motion.div key="file" initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="space-y-1.5">
                    <FileText className="w-10 h-10 text-success/70 mx-auto" />
                    <p className="text-[14px] font-semibold text-foreground">{file.name}</p>
                    <p className="text-[12px] text-muted-foreground">{(file.size / 1024).toFixed(1)} KB · Click to swap</p>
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

          {/* ─── Validation Summary ─── */}
          {validationResults.length > 0 && (
            <div className="elevated-card rounded-2xl p-5 space-y-4">
              <div className="flex items-center gap-2.5">
                <div className="w-7 h-7 rounded-lg bg-chart-1/10 flex items-center justify-center">
                  <Eye className="w-3.5 h-3.5 text-chart-1" />
                </div>
                <h2 className="text-[11px] font-display font-semibold text-muted-foreground uppercase tracking-wider">
                  Validation Summary
                </h2>
              </div>

              {/* Status badges */}
              <div className="flex flex-wrap gap-2">
                <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-success/10 border border-success/20">
                  <Check className="w-3.5 h-3.5 text-success" />
                  <span className="text-[11px] font-semibold text-success">{readyCount} Ready</span>
                </div>
                {duplicateCount > 0 && (
                  <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/20">
                    <Copy className="w-3.5 h-3.5 text-amber-500" />
                    <span className="text-[11px] font-semibold text-amber-500">{duplicateCount} Duplicate</span>
                  </div>
                )}
                {missingCustCount > 0 && (
                  <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-500/10 border border-blue-500/20">
                    <UserPlus className="w-3.5 h-3.5 text-blue-500" />
                    <span className="text-[11px] font-semibold text-blue-500">{missingCustCount} New Customer</span>
                  </div>
                )}
                {missingBizCount > 0 && (
                  <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-destructive/10 border border-destructive/20">
                    <AlertCircle className="w-3.5 h-3.5 text-destructive" />
                    <span className="text-[11px] font-semibold text-destructive">{missingBizCount} No Business</span>
                  </div>
                )}
              </div>

              {/* Missing Business Warning */}
              {missingBizCount > 0 && (
                <div className="flex items-start gap-3 px-4 py-3 rounded-xl border border-destructive/20 bg-destructive/5">
                  <AlertCircle className="w-4 h-4 text-destructive shrink-0 mt-0.5" />
                  <div className="text-[11px] text-muted-foreground">
                    <p className="font-semibold text-destructive mb-1">Business not found</p>
                    <p>
                      {Array.from(new Set(
                        validationResults.filter(v => v.status === "missing_business").map(v => `${v.invoice.firmName} (${v.invoice.firmGSTIN})`)
                      )).join(", ")}
                    </p>
                    <p className="mt-1">Select a Target Business above, or add the business first from the Businesses page.</p>
                  </div>
                </div>
              )}

              {/* Missing Customers - inline add */}
              {missingCustomers.length > 0 && (
                <div className="space-y-3">
                  <div className="flex items-start gap-3 px-4 py-3 rounded-xl border border-blue-500/20 bg-blue-500/5">
                    <UserPlus className="w-4 h-4 text-blue-500 shrink-0 mt-0.5" />
                    <div className="text-[11px] text-muted-foreground flex-1">
                      <p className="font-semibold text-blue-600 mb-1">New customers detected</p>
                      <p className="mb-2">These customers don't exist yet. Add them now or they'll be auto-created during import.</p>
                      <div className="flex flex-wrap gap-1.5">
                        {missingCustomers.map(v => {
                          const key = v.invoice.customerName;
                          return (
                            <button
                              key={key}
                              onClick={() => setAddingCustomerFor(addingCustomerFor === key ? null : key)}
                              className={cn(
                                "inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors",
                                addingCustomerFor === key
                                  ? "bg-primary text-primary-foreground"
                                  : "bg-secondary/50 hover:bg-secondary text-foreground"
                              )}
                            >
                              <Plus className="w-3 h-3" />
                              {key}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  <AnimatePresence>
                    {addingCustomerFor && (
                      <InlineQuickAddCustomer
                        defaultName={addingCustomerFor}
                        defaultGST={
                          validationResults.find(
                            v => v.invoice.customerName === addingCustomerFor
                          )?.invoice.customerGST || ""
                        }
                        allCustomers={customers}
                        businessIds={businesses.map(b => String(b.id))}
                        onCreated={handleCustomerCreated}
                        onCancel={() => setAddingCustomerFor(null)}
                      />
                    )}
                  </AnimatePresence>
                </div>
              )}
            </div>
          )}

          {/* ─── Detailed Preview Table ─── */}
          {validationResults.length > 0 && (
            <div className="elevated-card rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-7 h-7 rounded-lg bg-chart-3/10 flex items-center justify-center">
                    <FileSpreadsheet className="w-3.5 h-3.5 text-chart-3" />
                  </div>
                  <h2 className="text-[11px] font-display font-semibold text-muted-foreground uppercase tracking-wider">
                    Invoice Preview ({validationResults.length})
                  </h2>
                </div>
                <button onClick={() => setShowPreview(!showPreview)} className="text-[11px] text-primary hover:underline flex items-center gap-1">
                  <Eye className="w-3.5 h-3.5" /> {showPreview ? "Hide" : "Show"}
                </button>
              </div>

              {showPreview && (
                <div className="max-h-[500px] overflow-auto rounded-xl border border-border/40">
                  <table className="w-full text-[11px]">
                    <thead className="bg-card border-b border-border/60 sticky top-0 z-10">
                      <tr>
                        <th className="px-2 py-2 text-left w-8">
                          <input
                            type="checkbox"
                            checked={selectedInvoices.size === (readyCount + missingCustCount) && (readyCount + missingCustCount) > 0}
                            onChange={toggleAll}
                            className="rounded"
                          />
                        </th>
                        <th className="px-2 py-2 text-left font-semibold text-muted-foreground">Status</th>
                        <th className="px-2 py-2 text-left font-semibold text-muted-foreground">Bill No.</th>
                        <th className="px-2 py-2 text-left font-semibold text-muted-foreground">Date</th>
                        <th className="px-2 py-2 text-left font-semibold text-muted-foreground">Party</th>
                        <th className="px-2 py-2 text-left font-semibold text-muted-foreground">GST</th>
                        <th className="px-2 py-2 text-left font-semibold text-muted-foreground">Firm</th>
                        <th className="px-2 py-2 text-left font-semibold text-muted-foreground">Items</th>
                        <th className="px-2 py-2 text-right font-semibold text-muted-foreground">Taxable</th>
                        <th className="px-2 py-2 text-right font-semibold text-muted-foreground">CGST</th>
                        <th className="px-2 py-2 text-right font-semibold text-muted-foreground">SGST</th>
                        <th className="px-2 py-2 text-right font-semibold text-muted-foreground">Total</th>
                        <th className="px-2 py-2 text-center font-semibold text-muted-foreground w-8"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {validationResults.map((v, idx) => {
                        const inv = v.invoice;
                        const key = `${inv.firmName}-${inv.invoiceNumber}`;
                        const isSelected = selectedInvoices.has(key);
                        const canSelect = v.status === "ready" || v.status === "missing_customer";

                        return (
                          <tr
                            key={idx}
                            className={cn(
                              "transition-colors",
                              v.status === "duplicate" && "bg-amber-500/5 text-muted-foreground line-through",
                              v.status === "missing_business" && "bg-destructive/5",
                              v.status === "missing_customer" && "bg-blue-500/5",
                              v.status === "ready" && (idx % 2 === 0 ? "bg-background" : "bg-secondary/10"),
                            )}
                          >
                            <td className="px-2 py-1.5">
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => canSelect && toggleInvoice(key)}
                                disabled={!canSelect}
                                className="rounded"
                              />
                            </td>
                            <td className="px-2 py-1.5">
                              <span className="inline-flex items-center gap-1">
                                {statusIcon(v.status)}
                                <span className="text-[10px]">{statusLabel(v.status)}</span>
                              </span>
                            </td>
                            <td className="px-2 py-1.5 font-medium text-primary">{inv.invoiceNumber}</td>
                            <td className="px-2 py-1.5 tabular-nums whitespace-nowrap">
                              {editingIdx === idx ? (
                                <input type="date" value={editForm.date} onChange={(e) => setEditForm(p => ({ ...p, date: e.target.value }))}
                                  className="w-[110px] px-1 py-0.5 rounded bg-input border border-border text-[11px]" />
                              ) : (
                                <span className={inv.invoice_date.length > 10 || inv.invoice_date.startsWith("4") ? "text-destructive font-bold" : ""}>{inv.invoice_date}</span>
                              )}
                            </td>
                            <td className="px-2 py-1.5 truncate max-w-[120px]" title={inv.customerName}>
                              {editingIdx === idx ? (
                                <input type="text" value={editForm.party} onChange={(e) => setEditForm(p => ({ ...p, party: e.target.value }))}
                                  className="w-full px-1 py-0.5 rounded bg-input border border-border text-[11px]" />
                              ) : (
                                <span className="inline-flex items-center gap-1 min-w-0">
                                  <span className="truncate">{inv.customerName}</span>
                                  {v.customerMatch && <Check className="w-3 h-3 text-success shrink-0" aria-label="Matched to an existing customer" />}
                                </span>
                              )}
                            </td>
                            <td className="px-2 py-1.5 font-mono text-[10px] whitespace-nowrap">
                              {editingIdx === idx ? (
                                <input type="text" value={editForm.gst} onChange={(e) => setEditForm(p => ({ ...p, gst: e.target.value }))}
                                  className="w-full px-1 py-0.5 rounded bg-input border border-border text-[10px] font-mono" placeholder="GST Number" />
                              ) : (
                                inv.customerGST || "-"
                              )}
                            </td>
                            <td className="px-2 py-1.5 max-w-[100px]" title={inv.firmName}>
                              <span className="inline-flex items-center gap-1 min-w-0">
                                <span className="truncate">{inv.firmName}</span>
                                {v.businessMatch && <Check className="w-3 h-3 text-success shrink-0" aria-label="Firm matched" />}
                              </span>
                            </td>
                            <td className="px-2 py-1.5 text-center">
                              {editingIdx === idx ? (
                                <div className="flex items-center gap-1">
                                  <input type="number" value={editForm.qty} onChange={(e) => setEditForm(p => ({ ...p, qty: e.target.value }))}
                                    className="w-[50px] px-1 py-0.5 rounded bg-input border border-border text-[11px] tabular-nums" step="0.01" />
                                  <span className="text-[9px] text-muted-foreground">@</span>
                                  <input type="number" value={editForm.rate} onChange={(e) => setEditForm(p => ({ ...p, rate: e.target.value }))}
                                    className="w-[60px] px-1 py-0.5 rounded bg-input border border-border text-[11px] tabular-nums" step="0.01" />
                                </div>
                              ) : (
                                (() => {
                                  const totalQty = inv.items.reduce((q, i) => q + (i.qty || 0), 0);
                                  const units = Array.from(new Set(inv.items.map(i => i.unit || "gms")));
                                  const qtyLabel = units.length === 1 ? `${roundAmount(totalQty)} ${units[0]}` : `${inv.items.length} units`;
                                  return (
                                    <span className="whitespace-nowrap" title={inv.items.map(i => `${i.qty} ${i.unit || "gms"} @ ₹${i.rate}`).join("\n")}>
                                      {inv.items.length} · <span className="text-muted-foreground">{qtyLabel}</span>
                                    </span>
                                  );
                                })()
                              )}
                            </td>
                            <td className="px-2 py-1.5 text-right tabular-nums">
                              {"\u20b9"}{roundAmount(inv.subtotal).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                            </td>
                            <td className="px-2 py-1.5 text-right tabular-nums">
                              {"\u20b9"}{roundAmount(inv.totalCGST).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                            </td>
                            <td className="px-2 py-1.5 text-right tabular-nums">
                              {"\u20b9"}{roundAmount(inv.totalSGST).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                            </td>
                            <td className="px-2 py-1.5 text-right font-semibold tabular-nums">
                              {"\u20b9"}{roundAmount(inv.total).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                            </td>
                            <td className="px-2 py-1.5 text-center">
                              {editingIdx === idx ? (
                                <div className="flex items-center gap-0.5">
                                  <button onClick={saveEditing} className="w-6 h-6 rounded flex items-center justify-center hover:bg-success/20 text-success" title="Save">
                                    <Check className="w-3.5 h-3.5" />
                                  </button>
                                  <button onClick={cancelEditing} className="w-6 h-6 rounded flex items-center justify-center hover:bg-destructive/20 text-destructive" title="Cancel">
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              ) : (
                                <button onClick={() => startEditing(idx)} className="w-6 h-6 rounded flex items-center justify-center hover:bg-primary/20 text-muted-foreground hover:text-primary transition-colors" title="Edit">
                                  <Pencil className="w-3 h-3" />
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    {/* Totals row */}
                    <tfoot className="bg-secondary/40 border-t border-border/40">
                      <tr className="font-semibold">
                        <td colSpan={9} className="px-2 py-2 text-right text-[11px] text-muted-foreground uppercase">
                          Selected Total ({selectedInvoices.size} invoices)
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums text-[11px]">
                          {"\u20b9"}{roundAmount(
                            validationResults
                              .filter(v => selectedInvoices.has(`${v.invoice.firmName}-${v.invoice.invoiceNumber}`))
                              .reduce((s, v) => s + v.invoice.subtotal, 0)
                          ).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums text-[11px]">
                          {"\u20b9"}{roundAmount(
                            validationResults
                              .filter(v => selectedInvoices.has(`${v.invoice.firmName}-${v.invoice.invoiceNumber}`))
                              .reduce((s, v) => s + v.invoice.totalCGST, 0)
                          ).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums text-[11px]">
                          {"\u20b9"}{roundAmount(
                            validationResults
                              .filter(v => selectedInvoices.has(`${v.invoice.firmName}-${v.invoice.invoiceNumber}`))
                              .reduce((s, v) => s + v.invoice.totalSGST, 0)
                          ).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums text-[11px] font-bold">
                          {"\u20b9"}{roundAmount(
                            validationResults
                              .filter(v => selectedInvoices.has(`${v.invoice.firmName}-${v.invoice.invoiceNumber}`))
                              .reduce((s, v) => s + v.invoice.total, 0)
                          ).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Import Result Details */}
          {importResult && importResult.errors.length > 0 && (
            <div className="elevated-card rounded-2xl p-5 space-y-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-500" />
                <h3 className="text-[12px] font-semibold text-foreground">Import Warnings</h3>
              </div>
              <div className="max-h-[150px] overflow-auto space-y-1">
                {importResult.errors.map((err, i) => (
                  <p key={i} className="text-[11px] text-muted-foreground flex items-start gap-2">
                    <span className="w-1 h-1 rounded-full bg-amber-500 mt-1.5 shrink-0" />
                    {err}
                  </p>
                ))}
              </div>
            </div>
          )}

          {/* Actions */}
          {file && !importDone && (
            <div className="elevated-card rounded-2xl p-5">
              <div className="flex items-center gap-3">
                <Link to={config.back} className="premium-btn-ghost text-[13px] h-10 flex-1">
                  <ArrowLeft className="w-4 h-4" /> Cancel
                </Link>
                <button
                  onClick={handleImport}
                  disabled={
                    // Invoices import from the review page only, a CSV's too.
                    !file || importing || importDone || type === "invoice"
                  }
                  className={cn(
                    "flex-1 h-10 rounded-xl text-[13px] font-semibold flex items-center justify-center gap-2 transition-all",
                    file && !importing && !importDone && selectedInvoices.size > 0
                      ? "bg-primary text-primary-foreground hover:brightness-110"
                      : "bg-secondary/40 text-muted-foreground cursor-not-allowed"
                  )}
                >
                  {importing ? (
                    <motion.div animate={{ rotate: 360 }} transition={{ duration: 1, repeat: Infinity, ease: "linear" }}
                      className="w-4 h-4 border-2 border-current border-t-transparent rounded-full" />
                  ) : (
                    <Plus className="w-4 h-4" />
                  )}
                  {importing
                    ? "Importing..."
                    : excelPreview
                      ? `Add ${selectedInvoices.size} Invoice${selectedInvoices.size !== 1 ? "s" : ""} to Data`
                      : "Import Records"}
                </button>
              </div>
            </div>
          )}

          {/* Post-import actions */}
          {importDone && (
            <div className="elevated-card rounded-2xl p-5">
              <div className="flex items-center gap-3">
                <Link to="/billing/invoice/list" className="premium-btn-primary text-[13px] h-10 flex-1">
                  <Receipt className="w-4 h-4" /> View Invoices
                </Link>
                <button
                  onClick={() => {
                    setFile(null);
                    setExcelPreview(null);
                    setImportDone(false);
                    setImportResult(null);
                    setShowPreview(false);
                    setNewlyCreatedCustomers([]);
                  }}
                  className="premium-btn-outline text-[13px] h-10 flex-1"
                >
                  <Upload className="w-4 h-4" /> Import More
                </button>
              </div>
            </div>
          )}

          {/* Preview hint */}
          {file && !importDone && !excelPreview && (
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
