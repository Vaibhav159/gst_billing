/**
 * A delivery challan or a credit note as TallyInvoicePDF and the phone preview take a bill: its own number, date,
 * party as on the document, and lines with their stored money (render stored heads, never predicted ones).
 */
import type { Invoice, InvoiceItem, ItemUnit } from "@/utils/mockData";
import type { DjangoChallan, DjangoCreditNote, DocumentLine } from "@/types/api";
import { rateToPercent } from "@/utils/gstRate";
import { lineTaxable, round2 } from "@/utils/money";
import { PRINT_WORDS, type InvoiceCopy, type PrintKind, type PrintMeta } from "@/utils/printDocument";

const thou = (n: number) => Math.round(n * 1000);
const total = (values: number[]) => values.reduce((s, v) => s + thou(v), 0) / 1000;

function items(lines: DocumentLine[]): InvoiceItem[] {
  return [...lines].sort((a, b) => a.position - b.position).map((l) => ({
    productId: "", productName: l.product_name, hsn: l.hsn_code, gstRate: rateToPercent(l.gst_tax_rate),
    qty: Number(l.quantity) || 0, rate: Number(l.rate) || 0, unit: (l.unit || "gms") as ItemUnit,
    amount: Number(l.amount) || 0, cgst: Number(l.cgst) || 0, sgst: Number(l.sgst) || 0, igst: Number(l.igst) || 0,
  }));
}

function asBill(doc: DjangoChallan | DjangoCreditNote, number: string, date: string, money: { total?: number; roundOff: number }): Invoice {
  const lines = items(doc.lines);
  const totalCGST = round2(total(lines.map((l) => l.cgst)));
  const totalSGST = round2(total(lines.map((l) => l.sgst)));
  const totalIGST = round2(total(lines.map((l) => l.igst)));
  return {
    id: String(doc.id), invoiceNumber: number, invoice_date: date,
    customerId: String(doc.customer), customerName: doc.party_name,
    businessId: String(doc.business), businessName: doc.business_name,
    type: "OUTWARD", isIGST: lines.some((l) => l.igst > 0), items: lines,
    subtotal: round2(total(lines.map(lineTaxable))), totalCGST, totalSGST, totalIGST,
    totalTax: round2(totalCGST + totalSGST + totalIGST),
    // A challan's value of goods is its lines' amounts, unrounded: it is no bill.
    total: money.total ?? round2(total(lines.map((l) => l.amount))),
    roundedOff: money.roundOff,
    placeOfSupply: doc.place_of_supply || "",
    party: { name: doc.party_name, address: doc.party_address, gst_number: doc.party_gstin, state_name: doc.party_state },
    financialYear: "", createdAt: "", updatedAt: "",
  };
}

export function challanForPrint(c: DjangoChallan): Invoice {
  return asBill(c, c.challan_number, c.challan_date, { roundOff: 0 });
}

export function creditNoteForPrint(n: DjangoCreditNote): Invoice {
  return asBill(n, n.note_number, n.note_date, { total: Number(n.total_amount) || 0, roundOff: Number(n.round_off) || 0 });
}

/** What the print's header box says beside the number: the bill a note is against and why; a challan's courier note. */
export function printMeta(kind: "challan" | "credit_note", doc: DjangoChallan | DjangoCreditNote): PrintMeta {
  if (kind === "credit_note") {
    const n = doc as DjangoCreditNote;
    return { againstNumber: n.invoice_number, againstDate: n.invoice_date, reason: "Goods returned" };
  }
  return { note: (doc as DjangoChallan).note || "" };
}

export type CopyChoice = InvoiceCopy | "all";

/** The copy picker's choices for a kind: each copy it is made out in (PRINT_WORDS), then all of them. */
export function copyChoices(kind: PrintKind): Array<{ value: CopyChoice; label: string; short: string }> {
  const marks = PRINT_WORDS[kind].copies;
  const copies = copiesOf(kind);
  return [
    ...copies.map((c) => {
      const mark = marks[c] as string;
      return { value: c as CopyChoice, label: mark.charAt(0) + mark.slice(1).toLowerCase(), short: c.charAt(0).toUpperCase() + c.slice(1) };
    }),
    ...(copies.length > 1 ? [{ value: "all" as const, label: copies.length === 3 ? "All three" : "Both", short: copies.length === 3 ? "All three" : "Both" }] : []),
  ];
}

/** The copies a kind is made out in, in order. */
export function copiesOf(kind: PrintKind): InvoiceCopy[] {
  const marks = PRINT_WORDS[kind].copies;
  return (["original", "duplicate", "triplicate"] as InvoiceCopy[]).filter((c) => marks[c]);
}
