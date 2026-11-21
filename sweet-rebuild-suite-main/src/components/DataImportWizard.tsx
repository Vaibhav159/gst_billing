import { useState, useCallback } from "react";
import { formatApiError } from "@/utils/apiError";
import { Upload, FileText, CheckCircle2, AlertTriangle, ArrowRight, ArrowLeft, X } from "lucide-react";
import { cn, pluralize } from "@/utils/utils";
import { useToast } from "@/hooks/use-toast";
import { useCustomers, useProducts, useBusinesses, generateId } from "@/hooks/useDataStore";
import { motion, AnimatePresence } from "framer-motion";
import { todayLocal } from "@/utils/localDate";
import { findHeader } from "@/utils/importHeaders";
import { gstStateName, hsnProblem } from "@/utils/taxRules";
import { mobileProblem, phoneDigits } from "@/utils/phone";
import { fileText } from "@/utils/csv";
import { clashWords, firmOfGstin, hasGstin, neitherOf, sameFirmName, sharedGstinWords, validateGstin } from "@/utils/gstin";

type ImportStep = "upload" | "preview" | "mapping" | "result";
type ImportEntity = "customers" | "products" | "businesses";

interface DataImportWizardProps {
  entity: ImportEntity;
  onComplete: () => void;
}

interface ParsedRow {
  [key: string]: string;
}

const entityColumns: Record<ImportEntity, { key: string; label: string; required: boolean; aliases?: string[] }[]> = {
  customers: [
    { key: "name", label: "Name", required: true },
    { key: "gst", label: "GST Number", required: false },
    { key: "pan", label: "PAN", required: false },
    // The server needs a name only (A-27).
    { key: "mobile", label: "Mobile", required: false },
    { key: "email", label: "Email", required: false },
    { key: "state", label: "State", required: false },
    { key: "address", label: "Address", required: false },
  ],
  products: [
    { key: "name", label: "Product Name", required: true },
    // As the app's own backup names them (A-28).
    { key: "hsn", label: "HSN Code", required: true, aliases: ["hsn_code"] },
    { key: "gstRate", label: "GST Rate (%)", required: true, aliases: ["gst_tax_rate"] },
    { key: "description", label: "Description", required: false },
  ],
  // Required as the firm serializer requires them: Business's name, address, gst_number and mobile_number aren't
  // blank=True, so a row without one was refused whole (review of P2-G3b, M-4; of its fix round, S-a).
  businesses: [
    { key: "name", label: "Business Name", required: true },
    { key: "gst", label: "GST Number", required: true },
    { key: "pan", label: "PAN", required: false },
    { key: "state", label: "State", required: false },
    { key: "address", label: "Address", required: true },
    { key: "mobile", label: "Mobile", required: true },
    { key: "email", label: "Email", required: false },
    { key: "bankName", label: "Bank Name", required: false },
    { key: "accountNo", label: "Account No", required: false },
    { key: "ifsc", label: "IFSC", required: false },
    { key: "branch", label: "Branch", required: false },
  ],
};

// A CSV's records, as RFC 4180 reads one: a quoted cell may hold commas, "" for a quote, and line breaks. Split into
// lines first, a quoted address with a line break was two rows, the first saved as "Shop 4," (A-27). A quote opens a
// quoted cell only at the cell's start, as SheetJS and Python's csv read it: opened anywhere, an inch mark in
// 'Chain 18",7113,3' took in the rows after it (review of P2-G3b, M-2).
function parseCsvRows(text: string): string[][] {
  const src = text.replace(/\r\n?/g, "\n");  // its byte-order mark dropped by fileText
  const records: string[][] = [];
  let record: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else if (ch === '"' && !cell.trim()) { cell = ""; inQuotes = true; }
    else if (ch === ",") { record.push(cell.trim()); cell = ""; }
    else if (ch === "\n") { record.push(cell.trim()); records.push(record); record = []; cell = ""; }
    else cell += ch;
  }
  if (cell || record.length) { record.push(cell.trim()); records.push(record); }
  return records;
}

// An email as the server's validate_email takes one, near enough: "raj@mail", with no dot in its domain, is none.
const isEmail = (text: string) => /^[^\s@]+@([a-z0-9-]+\.)+[a-z]{2,63}$/i.test(text);

function parseCSV(text: string): { headers: string[]; rows: ParsedRow[] } {
  const [headers = [], ...body] = parseCsvRows(text);
  const rows = body.filter((values) => values.some(Boolean)).map((values) => {
    const row: ParsedRow = {};
    headers.forEach((h, i) => { row[h] = values[i] || ""; });
    return row;
  });
  return { headers, rows };
}

export default function DataImportWizard({ entity, onComplete }: DataImportWizardProps) {
  const { toast } = useToast();
  const { create: createCustomer } = useCustomers();
  const { create: createProduct } = useProducts();
  const { items: firms, create: createBusiness } = useBusinesses();

  const [step, setStep] = useState<ImportStep>("upload");
  const [file, setFile] = useState<File | null>(null);
  const [csvHeaders, setCsvHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<ParsedRow[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  // What failed, row by row, and what was saved with a caveat: "2 of 4 imported" showed under a green tick, the rows by
  // number only (A-27).
  const [importResult, setImportResult] = useState<{ success: number; failures: string[]; notes: string[] }>({ success: 0, failures: [], notes: [] });
  const [dragOver, setDragOver] = useState(false);
  // How many rows are done while it imports, its button off: live, a second press sent every row again, and that run's
  // "already exists" became the result (full review of PR 2, R3-M5).
  const [progress, setProgress] = useState<number | null>(null);
  // The firm the customers are linked to: imported, none was in any firm's list (A-27). The only one, when there is one.
  const [firmId, setFirmId] = useState("");
  const linkFirm = firmId || (firms.length === 1 ? String(firms[0].id) : "");

  const columns = entityColumns[entity];

  const handleFile = useCallback(async (f: File) => {
    // In any case: "CUSTOMERS.CSV" was refused, as the invoice page refused "BILLS.CSV" (review of P2-G3b, S-6).
    if (!/\.(csv|json)$/i.test(f.name)) {
      toast({ title: "Invalid File", description: "Please upload a CSV or JSON file.", variant: "destructive" });
      return;
    }
    setFile(f);
    const text = fileText(await f.arrayBuffer());

    if (/\.json$/i.test(f.name)) {
      try {
        const data = JSON.parse(text);
        const arr = Array.isArray(data) ? data : data[entity] || [];
        if (arr.length > 0) {
          const headers = Object.keys(arr[0]);
          setCsvHeaders(headers);
          setRows(arr.map((item: any) => {
            const row: ParsedRow = {};
            headers.forEach((h) => { row[h] = String(item[h] ?? ""); });
            return row;
          }));
          // Auto-map matching columns
          const autoMap: Record<string, string> = {};
          columns.forEach((col) => {
            const match = findHeader(headers, col, (h) => h.toLowerCase().replace(/[^a-z]/g, "") === col.key.toLowerCase() || h.toLowerCase().includes(col.label.toLowerCase()));
            if (match) autoMap[col.key] = match;
          });
          setMapping(autoMap);
          setStep("preview");
        }
      } catch {
        toast({ title: "Invalid JSON", variant: "destructive" });
      }
      return;
    }

    const { headers, rows: parsed } = parseCSV(text);
    setCsvHeaders(headers);
    setRows(parsed);

    // Auto-map
    const autoMap: Record<string, string> = {};
    columns.forEach((col) => {
      const match = findHeader(headers, col, (h) =>
        h.toLowerCase().replace(/[^a-z0-9]/g, "").includes(col.key.toLowerCase()) ||
        h.toLowerCase().includes(col.label.toLowerCase().replace(/[^a-z0-9]/g, ""))
      );
      if (match) autoMap[col.key] = match;
    });
    setMapping(autoMap);
    setStep("preview");
  }, [entity, columns, toast]);

  const handleImport = async () => {
    if (progress !== null) return;
    setProgress(0);
    let success = 0;
    let errors = 0;
    const failures: string[] = [];
    const notes: string[] = [];

    // The firms on file and those this file adds, for each firm row's GSTIN (the audit rerun's O-1).
    const knownFirms: Array<{ name?: string | null; gst_number?: string | null }> = [...firms];

    // One row at a time, each create awaited. This used to fire every request
    // without waiting and count `success++` unconditionally, so "42 records
    // imported" appeared before a single response came back — including when
    // all 42 had been rejected (E2).
    for (const [idx, row] of rows.entries()) {
      const mapped: any = {};
      columns.forEach((col) => {
        const csvCol = mapping[col.key];
        mapped[col.key] = csvCol ? row[csvCol] || "" : "";
      });

      // Validate required fields
      const missingRequired = columns.filter((c) => c.required && !mapped[c.key]);
      if (missingRequired.length > 0) {
        errors++;
        failures.push(`Row ${idx + 2}: missing ${missingRequired.map((c) => c.label).join(", ")}`);
        setProgress(idx + 1);
        continue;
      }
      const rowNotes: string[] = [];
      // A customer's or a firm's State as the GST list spells it, and its email only when it is one: the server refused
      // the whole row for either. Left out, and said (A-27; review of P2-G3b, M-4).
      const state = gstStateName(mapped.state, mapped.gst);
      if (mapped.state && !state) rowNotes.push(`Row ${idx + 2}: the State '${mapped.state}' isn't in the GST list; saved without it.`);
      const email = isEmail(mapped.email || "") ? mapped.email : "";
      if (mapped.email && !email) rowNotes.push(`Row ${idx + 2}: the email '${mapped.email}' isn't an email address; saved without it.`);
      // A GSTIN whose check digit fails was saved without a word, and every B2B bill to the party filed under it (full
      // review of PR 2, R3-I4). A placeholder ("URP") is no GSTIN.
      const gstinCheck = hasGstin(mapped.gst) ? validateGstin(mapped.gst) : { ok: true, reason: "" };
      if (!gstinCheck.ok) rowNotes.push(`Row ${idx + 2}: the GSTIN '${mapped.gst}' looks misread (${gstinCheck.reason}); saved as typed: check it against their bill.`);

      try {
        const id = generateId(entity.slice(0, 3) + "-");
        const now = todayLocal();

        if (entity === "customers") {
          // API field names. These used to be posted as gst/pan/mobile/state,
          // which the serializer ignores — every imported customer arrived with
          // a name and nothing else, silently.
          // The mobile as the customer form takes it; one it wouldn't is left out, and said (A-27).
          const mobile = phoneDigits(mapped.mobile || "");
          if (mobileProblem(mobile)) rowNotes.push(`Row ${idx + 2}: the mobile '${mapped.mobile}' isn't a 10-digit mobile number; saved without it.`);
          await createCustomer({
            name: mapped.name,
            gst_number: mapped.gst || "",
            pan_number: mapped.pan || "",
            mobile_number: mobileProblem(mobile) ? "" : mobile,
            email,
            state_name: state,
            address: mapped.address || "",
            businesses: [linkFirm],
          });
        } else if (entity === "products") {
          // A code GSTR-1 won't take (C-19), saved without a word, filed every sale of the product so. Saved and said, as
          // a misread GSTIN is: this is how an old book's products come back (PR 1's hand-on to PR 2).
          const hsn = hsnProblem(mapped.hsn);
          if (hsn) rowNotes.push(`Row ${idx + 2}: ${hsn}; saved as typed: correct it in Products.`);
          await createProduct({
            id, name: mapped.name, hsn: mapped.hsn, gstRate: parseFloat(mapped.gstRate) || 0,
            description: mapped.description || "", createdAt: now,
          });
        } else if (entity === "businesses") {
          // By its GSTIN first, in capitals with the spaces out (O-1): a firm of it, under another name too, is that firm,
          // nothing added and its name kept; of two, the one the row names. Posted, a second firm of one GSTIN split the
          // book, as the restore's firm step did.
          const { firm: same, sharing, clash } = firmOfGstin(knownFirms, mapped.gst, mapped.name);
          if (same || sharing.length || clash) {
            const why = clash ? clashWords(mapped.gst, clash)
              : !same ? `${sharedGstinWords(mapped.gst, sharing)}, and this row names ${neitherOf(sharing)}`
              : sameFirmName(same.name, mapped.name) ? `${mapped.name} is on file already (same GSTIN)`
              : `${mapped.name} is your firm ${same.name} (same GSTIN)`;
            (same ? notes : failures).push(`Row ${idx + 2}: ${why}; nothing added.`);
            if (!same) errors++;
            setProgress(idx + 1);
            continue;
          }
          await createBusiness({
            name: mapped.name,
            gst_number: mapped.gst || "",
            pan_number: mapped.pan || "",
            state_name: state,
            address: mapped.address || "",
            mobile_number: mapped.mobile || "",
            email,
            bank_name: mapped.bankName || "",
            bank_account_number: mapped.accountNo || "",
            bank_ifsc_code: mapped.ifsc || "",
            bank_branch_name: mapped.branch || "",
          });
          knownFirms.push({ name: mapped.name, gst_number: mapped.gst });
        }
        success++;
        notes.push(...rowNotes);
      } catch (e) {
        // ponytail: a customer on file, under another firm, fails here as "already exists" and isn't linked to the firm
        // picked; the customer page's CSV import links one and says so. Upgrade: on that reply, add the firm to the
        // customer on file and note it (review of P2-G3b, M-4).
        errors++;
        failures.push(`Row ${idx + 2}: ${formatApiError(e, "rejected by the server")}`);
      }
      setProgress(idx + 1);
    }

    setProgress(null);
    setImportResult({ success, failures, notes });
    setStep("result");
    toast({
      title: errors ? "Import finished with errors" : "Import Complete",
      description: `${success} of ${rows.length} records imported${errors ? `, ${errors} failed. ${failures.slice(0, 3).join(" · ")}` : ""}`,
      variant: errors ? "destructive" : undefined,
    });
  };

  return (
    <div className="space-y-5">
      {/* Progress */}
      <div className="flex items-center gap-2">
        {(["upload", "preview", "mapping", "result"] as ImportStep[]).map((s, i) => (
          <div key={s} className="flex items-center gap-2 flex-1">
            <div className={cn(
              "w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-bold",
              step === s ? "bg-primary text-primary-foreground" :
              (["upload", "preview", "mapping", "result"].indexOf(step) > i) ? "bg-success text-success-foreground" :
              "bg-secondary/40 text-muted-foreground"
            )}>{i + 1}</div>
            {i < 3 && <div className={cn("flex-1 h-0.5 rounded", step === s || ["upload", "preview", "mapping", "result"].indexOf(step) > i ? "bg-primary/30" : "bg-border/30")} />}
          </div>
        ))}
      </div>

      <AnimatePresence mode="wait">
        {step === "upload" && (
          <motion.div key="upload" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
            <div
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => { e.preventDefault(); setDragOver(false); if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]); }}
              onClick={() => document.getElementById("import-wizard-input")?.click()}
              className={cn(
                "border-2 border-dashed rounded-2xl p-14 text-center cursor-pointer transition-all",
                dragOver ? "border-primary bg-primary/5" : "border-border/60 hover:border-primary/40 hover:bg-secondary/10"
              )}
            >
              <Upload className="w-12 h-12 text-muted-foreground/40 mx-auto mb-3" />
              <p className="text-[14px] font-semibold text-foreground">Drop your CSV or JSON file</p>
              <p className="text-[12px] text-muted-foreground mt-1">Supports CSV and JSON formats · Max 500 rows</p>
            </div>
            {/* Cleared after each pick, so a refused one ("Invalid JSON", "Invalid File") can be picked again: a browser
                sends no change for the file the box holds (review of P2-G3b's fix round, S-b). */}
            <input id="import-wizard-input" type="file" accept=".csv,.json" className="hidden"
              onChange={(e) => { if (e.target.files?.[0]) handleFile(e.target.files[0]); e.target.value = ""; }} />
          </motion.div>
        )}

        {step === "preview" && (
          <motion.div key="preview" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-[13px] font-semibold text-foreground flex items-center gap-2">
                  <FileText className="w-4 h-4 text-primary" /> {file?.name}
                </p>
                <p className="text-[11px] text-muted-foreground">{rows.length} rows · {csvHeaders.length} columns</p>
              </div>
              <button onClick={() => { setStep("upload"); setFile(null); }} className="text-[11px] text-muted-foreground hover:text-foreground">
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Preview table */}
            <div className="overflow-x-auto max-h-[250px] rounded-xl border border-border/30">
              <table className="w-full text-[11px]">
                <thead className="bg-card border-b border-border/60 sticky top-0">
                  <tr>{csvHeaders.map((h) => <th key={h} className="px-3 py-2 text-left font-semibold text-foreground whitespace-nowrap">{h}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-border/20">
                  {rows.slice(0, 5).map((row, i) => (
                    <tr key={i}>{csvHeaders.map((h) => <td key={h} className="px-3 py-2 text-muted-foreground whitespace-nowrap">{row[h]}</td>)}</tr>
                  ))}
                </tbody>
              </table>
              {rows.length > 5 && <p className="text-center text-[10px] text-muted-foreground py-2">...and {rows.length - 5} more rows</p>}
            </div>

            <div className="flex gap-3">
              <button onClick={() => setStep("upload")} className="premium-btn-ghost flex-1"><ArrowLeft className="w-3.5 h-3.5" /> Back</button>
              <button onClick={() => setStep("mapping")} className="premium-btn-primary flex-1">Map Columns <ArrowRight className="w-3.5 h-3.5" /></button>
            </div>
          </motion.div>
        )}

        {step === "mapping" && (
          <motion.div key="mapping" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} className="space-y-4">
            <p className="text-[13px] font-semibold text-foreground">Map CSV columns to fields</p>
            <div className="space-y-2.5">
              {columns.map((col) => (
                <div key={col.key} className="flex items-center gap-3">
                  <div className="w-36">
                    <p className="text-[12px] font-semibold text-foreground">
                      {col.label}{col.required && <span className="text-destructive ml-0.5">*</span>}
                    </p>
                  </div>
                  <ArrowRight className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                  <select
                    value={mapping[col.key] || ""}
                    onChange={(e) => setMapping((m) => ({ ...m, [col.key]: e.target.value }))}
                    className="premium-select flex-1"
                  >
                    <option value="">— Skip —</option>
                    {csvHeaders.map((h) => <option key={h} value={h}>{h}</option>)}
                  </select>
                </div>
              ))}
              {entity === "customers" && (
                <div className="flex items-center gap-3">
                  <div className="w-36">
                    <p className="text-[12px] font-semibold text-foreground">Firm<span className="text-destructive ml-0.5">*</span></p>
                  </div>
                  <ArrowRight className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                  <select aria-label="Link the customers to" value={linkFirm} onChange={(e) => setFirmId(e.target.value)} className="premium-select flex-1">
                    <option value="">— Pick the firm they belong to —</option>
                    {firms.map((b) => <option key={b.id} value={String(b.id)}>{b.name}</option>)}
                  </select>
                </div>
              )}
            </div>

            <div className="flex gap-3">
              <button onClick={() => setStep("preview")} className="premium-btn-ghost flex-1"><ArrowLeft className="w-3.5 h-3.5" /> Back</button>
              <button
                onClick={handleImport}
                disabled={progress !== null || !columns.filter((c) => c.required).every((c) => mapping[c.key])
                  || (entity === "customers" && !linkFirm)}
                className="premium-btn-primary flex-1 disabled:opacity-40"
              >
                {progress !== null ? `Importing ${progress} of ${rows.length}…` : `Import ${pluralize(rows.length, "Record")}`}
                {progress === null && <ArrowRight className="w-3.5 h-3.5" />}
              </button>
            </div>
          </motion.div>
        )}

        {step === "result" && (
          <motion.div key="result" initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} className="text-center space-y-4 py-6">
            {importResult.failures.length
              ? <AlertTriangle className={cn("w-16 h-16 mx-auto", importResult.success ? "text-amber-500" : "text-destructive")} />
              : <CheckCircle2 className="w-16 h-16 text-success mx-auto" />}
            <div>
              <p className="text-lg font-display font-bold text-foreground">
                {!importResult.failures.length ? "Import Complete!" : importResult.success ? "Import finished with errors" : "Nothing imported"}
              </p>
              <p className="text-[13px] text-muted-foreground mt-1">{importResult.success} of {rows.length} imported</p>
            </div>
            {importResult.failures.length > 0 && (
              <div className="flex items-start gap-2 text-[12px] text-destructive bg-destructive/5 rounded-xl p-4 text-left mx-auto max-w-md">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="font-semibold">{pluralize(importResult.failures.length, "row")} failed</p>
                  <ul className="text-[11px] opacity-80 mt-1 space-y-0.5 max-h-32 overflow-y-auto">
                    {importResult.failures.map((f, i) => <li key={i}>{f}</li>)}
                  </ul>
                </div>
              </div>
            )}
            {importResult.notes.length > 0 && (
              <ul className="text-[11px] text-muted-foreground bg-secondary/20 rounded-xl p-4 text-left mx-auto max-w-md space-y-0.5 max-h-32 overflow-y-auto">
                {importResult.notes.map((n, i) => <li key={i}>{n}</li>)}
              </ul>
            )}
            <button onClick={onComplete} className="premium-btn-primary">Done</button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
