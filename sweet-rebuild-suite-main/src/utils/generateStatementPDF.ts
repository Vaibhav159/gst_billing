import jsPDF from "jspdf";
import { withoutEmojiDeep } from "@/utils/pdfText";

interface StatementInvoice {
  invoiceNumber: string;
  date: string;
  businessName: string;
  type: string;
  amount: number;
  balance: number;
}

interface StatementOptions {
  customerName: string;
  customerGST?: string;
  customerAddress?: string;
  dateRange: { from: string; to: string };
  invoices: StatementInvoice[];
  /** `notes`: credit notes, for goods that came back (C-30); each row's type is "CREDIT_NOTE". */
  totals: { outward: number; inward: number; net: number; notes?: number };
  /** The firm it is from, or null for a statement of every firm's bills (C-29). */
  firm: { name: string; gstin?: string } | null;
}

function fmt(n: number): string {
  return new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(n));
}

// A running total of what was billed may fall below nothing when purchases outweigh sales.
const signed = (n: number) => `${n < 0 ? "-" : ""}${fmt(n)}`;

export function generateStatementPDF(opts: StatementOptions): Blob {
  // The PDF's fonts have no emoji: each is left out, as on the bill's PDF (W-4), and the rest of each name kept.
  opts = withoutEmojiDeep(opts);
  const pdf = new jsPDF("p", "mm", "a4");
  const w = 210;
  let y = 15;

  // Header
  pdf.setFontSize(16);
  pdf.setFont("helvetica", "bold");
  pdf.text("CUSTOMER STATEMENT", w / 2, y, { align: "center" });
  y += 6;

  // Whose statement it is, under the title (C-29): it named the customer and no firm.
  pdf.setFontSize(9);
  pdf.setFont("helvetica", "normal");
  const from = opts.firm ? `From: ${opts.firm.name}${opts.firm.gstin ? ` · GSTIN ${opts.firm.gstin}` : ""}` : "All firms";
  pdf.text(from, w / 2, y, { align: "center" });
  y += 8;

  // Customer info
  pdf.setFontSize(11);
  pdf.setFont("helvetica", "bold");
  pdf.text(opts.customerName, 14, y);
  y += 5;
  pdf.setFontSize(9);
  pdf.setFont("helvetica", "normal");
  if (opts.customerGST) { pdf.text(`GSTIN: ${opts.customerGST}`, 14, y); y += 4; }
  if (opts.customerAddress) { pdf.text(opts.customerAddress, 14, y); y += 4; }

  // Date range
  pdf.text(`Period: ${opts.dateRange.from} to ${opts.dateRange.to}`, w - 14, y - 8, { align: "right" });
  y += 4;

  // Divider
  pdf.setDrawColor(100);
  pdf.setLineWidth(0.3);
  pdf.line(14, y, w - 14, y);
  y += 6;

  // Table header. Each column its own x, the two figures right-aligned 36 mm
  // apart: "Dr/Cr" sat over "Amount", and every amount read like
  // "1,02,56Dr14" (C-09). What was billed, not what is owed: the app keeps no
  // payments, and Dr balances called paid bills receivable (C-08).
  const cols = { n: 14, date: 22, invoice: 44, business: 72, type: 118, amount: 160, total: w - 14 };
  const headers: [string, number, "left" | "right"][] = [
    ["#", cols.n, "left"], ["Date", cols.date, "left"], ["Invoice", cols.invoice, "left"], ["Business", cols.business, "left"],
    ["Type", cols.type, "left"], ["Amount", cols.amount, "right"], ["Running total", cols.total, "right"],
  ];

  pdf.setFillColor(40, 40, 40);
  pdf.rect(14, y - 4, w - 28, 7, "F");
  pdf.setTextColor(255, 255, 255);
  pdf.setFontSize(7);
  pdf.setFont("helvetica", "bold");
  headers.forEach(([h, x, align]) => pdf.text(h, x, y, { align }));
  y += 6;
  pdf.setTextColor(0, 0, 0);

  // Table rows
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(8);
  opts.invoices.forEach((inv, i) => {
    if (y > 270) { pdf.addPage(); y = 15; }
    const sale = inv.type === "OUTWARD";

    pdf.text(`${i + 1}`, cols.n, y);
    pdf.text(inv.date, cols.date, y);
    pdf.text(inv.invoiceNumber.length > 14 ? inv.invoiceNumber.slice(0, 14) + "..." : inv.invoiceNumber, cols.invoice, y);
    pdf.text(inv.businessName.length > 20 ? inv.businessName.slice(0, 20) + "..." : inv.businessName, cols.business, y);
    pdf.text(sale ? "Sale" : inv.type === "CREDIT_NOTE" ? "Credit note" : "Purchase", cols.type, y);
    pdf.text(fmt(inv.amount), cols.amount, y, { align: "right" });
    pdf.text(signed(inv.balance), cols.total, y, { align: "right" });
    y += 5;
  });

  // Totals
  y += 4;
  pdf.setDrawColor(100);
  pdf.line(14, y, w - 14, y);
  y += 6;

  pdf.setFontSize(9);
  const notes = opts.totals.notes || 0;
  const totals = [
    ["Total sales", fmt(opts.totals.outward)],
    ...(notes ? [["Less credit notes", fmt(notes)]] : []),
    ["Total purchases", fmt(opts.totals.inward)],
    [notes ? "Net billed (sales less credit notes and purchases)" : "Net billed (sales less purchases)", signed(opts.totals.net)],
  ];
  totals.forEach(([label, value], i) => {
    const last = i === totals.length - 1;
    pdf.setFont("helvetica", last ? "bold" : "normal");
    if (last) pdf.setFontSize(10);
    pdf.text(label, w - 110, y);
    pdf.text(value, w - 14, y, { align: "right" });
    y += 5;
  });
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(8);
  // The customer reads it: not "your payment wasn't recorded" (review of G6).
  pdf.text("Bills issued; payments aren't shown, so this isn't a statement of dues.", 14, y + 2);

  // Footer
  y += 10;
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(7);
  pdf.setTextColor(120, 120, 120);
  pdf.text(`Generated on ${new Date().toLocaleDateString("en-IN")}`, 14, 282);
  pdf.text("This is a computer-generated statement.", w - 14, 282, { align: "right" });

  return pdf.output("blob");
}

export function downloadStatementPDF(opts: StatementOptions, filename?: string) {
  const blob = generateStatementPDF(opts);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || `statement-${opts.customerName.replace(/\s+/g, "_")}.pdf`;
  a.click();
  URL.revokeObjectURL(url);
}
