/**
 * The full backup (UX1): every business, customer, product and invoice on
 * file, each invoice with its lines (inward bills are invoices of type
 * "inward"), whatever financial year, firm or type the Backup page shows.
 *
 * "JSON Backup" sent the page's FY filter and "Export All Data" saved the
 * invoice list's first page, so a "full backup" held 149 of 435 invoices, or
 * the latest 50, while its toast counted 197 records.
 *
 * Rows are saved as the API returns them, which is what restoreBackup reads:
 * invoices through backupInvoiceToImportRow (invoice_number, line_items),
 * products with their stored gst_tax_rate fraction.
 *
 * Delivery challans and credit notes are saved in lists of their own (C-30),
 * never among the invoices: a restore sends `invoices` to the bulk import,
 * which books any row not marked inward as a sale. Saved drafts and practice
 * bills are working papers and are not backed up.
 */
import { fetchAllPagesCounted } from "@/hooks/useDataStore";
import api from "@/utils/api";
import type { DjangoChallan, DjangoCreditNote } from "@/types/api";
import { todayLocal } from "@/utils/localDate";

export interface BackupCounts {
  businesses: number;
  customers: number;
  products: number;
  invoices: number;
  inwardBills: number;
  /** Version 4.2 on: each in its own list. Older files have neither. */
  challans?: number;
  creditNotes?: number;
}

export interface FullBackup {
  businesses: any[];
  customers: any[];
  products: any[];
  invoices: any[];
  /** Delivery challans (delivery-challans/), as the API returns them. */
  challans: DjangoChallan[];
  /** Credit notes (credit-notes/), as the API returns them, each with its bill's id and its lines. */
  creditNotes: DjangoCreditNote[];
  exportedAt: string;
  version: string;
  scope: "everything";
  counts: BackupCounts;
  totalRecords: number;
  /** A list that came back short of (or over) the server's count; empty when all match. */
  warnings: string[];
}

/** What a backup file holds (an older one too: "type" is the app's own shape). */
export function backupCounts(data: { businesses?: any[]; customers?: any[]; products?: any[]; invoices?: any[]; challans?: unknown[]; creditNotes?: unknown[] }): BackupCounts {
  const invoices = data.invoices || [];
  return {
    businesses: (data.businesses || []).length,
    customers: (data.customers || []).length,
    products: (data.products || []).length,
    invoices: invoices.length,
    inwardBills: invoices.filter((i) => String(i?.type_of_invoice ?? i?.type ?? "").toLowerCase() === "inward").length,
    challans: (data.challans || []).length,
    creditNotes: (data.creditNotes || []).length,
  };
}

const LISTS = {
  businesses: "businesses/?page_size=200",
  customers: "customers/?page_size=1000",
  products: "products/?page_size=1000",
  invoices: "invoices/?page_size=200&include_items=true",
  challans: "delivery-challans/?page_size=200",
  creditNotes: "credit-notes/?page_size=200",
} as const;
// A list's name in a shortfall warning.
const WORDS: Partial<Record<keyof typeof LISTS, string>> = { challans: "delivery challans", creditNotes: "credit notes" };

// ponytail: a walk over the list pages, not a snapshot. An invoice deleted
// while it runs can move the next one past a page boundary unseen; each list
// is checked against the server's own count (R1) and a shortfall is written
// into the file and toasted. A server-side export would close it if it matters.
export async function buildFullBackup(): Promise<FullBackup> {
  const names = Object.keys(LISTS) as (keyof typeof LISTS)[];
  const walked = await Promise.all(names.map((name) => fetchAllPagesCounted<any>(LISTS[name])));
  const [businesses, customers, products, invoices, challans, creditNotes] = walked.map((w) => w.rows);
  const warnings = names.flatMap((name, i) => {
    const { rows, count } = walked[i];
    return count == null || count === rows.length ? []
      : [`${WORDS[name] ?? name}: ${rows.length.toLocaleString("en-IN")} saved, but the server counted ${count.toLocaleString("en-IN")}. Records changed while the backup ran; take another.`];
  });
  const counts = backupCounts({ businesses, customers, products, invoices, challans, creditNotes });
  return {
    businesses,
    customers,
    products,
    invoices,
    challans,
    creditNotes,
    exportedAt: new Date().toISOString(),
    // 4.2: delivery challans and credit notes, each in its own list.
    version: "4.2",
    scope: "everything",
    counts,
    totalRecords: counts.businesses + counts.customers + counts.products + counts.invoices + challans.length + creditNotes.length,
    warnings,
  };
}

/** The toast once the file is saved: what it holds, and any shortfall (R1). */
export function backupToast(backup: FullBackup) {
  const holds = `Everything on file, all years: ${describeCounts(backup.counts)}.`;
  return backup.warnings.length
    ? { title: "Backup Downloaded, with a warning", description: `${backup.warnings.join(" ")} ${holds}`, variant: "destructive" as const }
    : { title: "Backup Downloaded", description: holds };
}

/** Build the backup and save it as gst-backup-<date>.json. */
export async function saveFullBackup(): Promise<{ backup: FullBackup; bytes: number }> {
  const backup = await buildFullBackup();
  // No indentation (R2): the sandbox's backup is 526 KB, 764 KB indented.
  // Restore reads either.
  const blob = new Blob([JSON.stringify(backup)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `gst-backup-${todayLocal()}.json`;
  a.click();
  URL.revokeObjectURL(url);
  // In the audit log, as Bulk PDF records its downloads (M7); a log that
  // can't be written never fails the backup.
  void api.post("audit-logs/log/", {
    action: "exported",
    entity: "invoice",
    entity_id: 0,
    entity_name: `Full backup (${backup.totalRecords.toLocaleString("en-IN")} records)`,
    details: `${describeCounts(backup.counts)}; ${Math.round(blob.size / 1024).toLocaleString("en-IN")} KB`,
  }).catch(() => {});
  return { backup, bytes: blob.size };
}

const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;

/** "3 businesses, 35 customers, 10 products, 435 invoices (110 inward bills)", and the challans and credit notes when any. */
export function describeCounts(c: BackupCounts): string {
  const inward = c.inwardBills ? ` (${count(c.inwardBills, "inward bill", "inward bills")})` : "";
  return [
    count(c.businesses, "business", "businesses"),
    count(c.customers, "customer", "customers"),
    count(c.products, "product", "products"),
    count(c.invoices, "invoice", "invoices") + inward,
    ...(c.challans ? [count(c.challans, "delivery challan", "delivery challans")] : []),
    ...(c.creditNotes ? [count(c.creditNotes, "credit note", "credit notes")] : []),
  ].join(", ");
}

/**
 * The restore confirmation: what the file holds against what is on file now, and each firm it will add, with its GSTIN
 * and its bills (firmsToAdd): a firm of ours renamed and given a new GSTIN matches by neither, and its whole book was
 * booked again under the old one it added (the scoped re-check's RR-7).
 */
export function restorePrompt(fileName: string, inFile: BackupCounts, onFile: BackupCounts | null,
                              adding: { name: string; gstin: string; bills: number }[] = []): string {
  return [
    `Restore from "${fileName}"?`,
    `This backup holds: ${describeCounts(inFile)}.`,
    onFile ? `On file now: ${describeCounts(onFile)}.` : "",
    "Missing businesses, products and customers will be created, and invoices whose numbers are not already on file will be imported. Nothing is deleted.",
    adding.length ? `Firms to add: ${adding.map((f) => `${f.name}${f.gstin ? ` (${f.gstin})` : ""}, ${count(f.bills, "bill", "bills")}`).join("; ")}. `
      + "If one of them is a firm of yours under another name and GSTIN, cancel: its bills would be booked again." : "",
    inFile.creditNotes ? "Credit notes come back after their bills, each against its own bill." : "",
    inFile.challans ? "Delivery challans stay in the file: they are not restored." : "",
  ].filter(Boolean).join("\n\n");
}
