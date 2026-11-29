/**
 * Tally-style GST tax invoice PDF: one A4 page per copy asked for, each marked at the top right (CGST Rule 48). A long
 * bill wraps onto more pages, which repeat the mark and the items table's headings. The same page prints a delivery
 * challan, a credit note or a practice bill (`kind`), in the words printDocument.ts gives each.
 */
import {
  Document,
  Font,
  Page,
  Text,
  View,
  Image,
  StyleSheet,
} from "@react-pdf/renderer";
import type { Invoice } from "@/utils/mockData";
import type { Business, Customer } from "@/hooks/useDataStore";
import { amountToWords, paymentModeLabel } from "@/utils/mockData";
import { isRounding, lineTaxable, round2 } from "@/utils/money";
import { storedShowsIGST } from "@/utils/taxRules";
import { STATE_CODES, stateInfo } from "@/utils/taxRules";
import {
  bankDetailRows, copyMarks, documentTitle, partyLabels, declarationText, isInwardDocument, PRINT_WORDS,
  type InvoiceCopy, type PrintKind, type PrintMeta,
} from "@/utils/printDocument";
import rupeeSignFont from "@/assets/fonts/rupeeSignFont";
import { withoutEmojiDeep } from "@/utils/pdfText";

// The built-in Times fonts are WinAnsi-encoded and have no ₹: the PDF writer
// cut U+20B9 down to the byte 0xB9, which printed as "¹". This font is Tinos
// Bold (Times metrics) reduced to that one glyph, as a data: URL.
Font.register({ family: "RupeeSign", src: rupeeSignFont });

// ── Helpers ──────────────────────────────────────────────


function formatINR(n: number): string {
  const fixed = Math.abs(n).toFixed(2);
  const [intPart, decPart] = fixed.split(".");
  const lastThree = intPart.slice(-3);
  const rest = intPart.slice(0, -3);
  const formatted = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + (rest ? "," : "") + lastThree;
  return formatted + "." + decPart;
}

function formatQty(qty: number): string {
  // Show up to 5 decimals but trim trailing zeros (min 3 decimals)
  const fixed5 = qty.toFixed(5);
  const trimmed = fixed5.replace(/0+$/, "");
  const parts = trimmed.split(".");
  if (!parts[1] || parts[1].length < 3) return qty.toFixed(3);
  return trimmed;
}

function formatRounding(n: number): string {
  if (n < 0) return `(-)${formatINR(Math.abs(n))}`;
  if (n > 0) return `(+)${formatINR(n)}`;
  return "0.00";
}

function formatDate(dateStr: string): string {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  try {
    const [y, m, d] = dateStr.split("-");
    return `${d}-${months[parseInt(m) - 1]}-${y.slice(-2)}`;
  } catch {
    return dateStr;
  }
}

// ── Styles ──────────────────────────────────────────────

const B = "1pt solid #000";
const B_THIN = "0.5pt solid #999";
// The tax table's CGST and SGST rate cells, headings, rows and total alike, so their borders line up (review S-4).
// "0.125%", half the 0.25% diamond slab, is 28 pt of 9 pt Times; in 30 it printed "0.125-" over "%" (B-11).
const HALF_RATE_W = 36;

const s = StyleSheet.create({
  page: {
    fontFamily: "Times-Roman",
    fontSize: 9,
    paddingTop: 14,
    paddingBottom: 14,
    paddingHorizontal: 20,
  },
  outer: { border: B, flex: 1 },
  bold: { fontFamily: "Times-Bold" },
  italic: { fontFamily: "Times-Italic" },
  boldItalic: { fontFamily: "Times-BoldItalic" },
  small: { fontSize: 7.5 },
  tiny: { fontSize: 7 },

  // ── Title ──
  // In the page's top margin, so it takes no line from the bill.
  copyMark: { position: "absolute", top: 3, right: 20, fontSize: 7.5, fontFamily: "Times-Italic" },
  // A practice bill's mark across the middle of every page, under the ink: it is drawn first.
  watermark: {
    position: "absolute", top: 360, left: 0, right: 0, textAlign: "center",
    fontSize: 100, fontFamily: "Times-Bold", letterSpacing: 4, color: "#e3e3e3", transform: "rotate(-35deg)",
  },
  titleRow: { flexDirection: "row", borderBottom: B, minHeight: 22 },
  titleText: { fontSize: 12, fontFamily: "Times-Bold", textAlign: "center", flex: 1, paddingVertical: 4 },
  subtitle: { fontSize: 7.5, fontFamily: "Times-Roman" },
  eInvoiceBox: { borderLeft: B, width: 80, alignItems: "center", justifyContent: "center", padding: 4 },

  // ── IRN ──
  irnSection: { borderBottom: B, paddingHorizontal: 10, paddingVertical: 4 },
  irnRow: { flexDirection: "row", marginBottom: 1 },
  irnLabel: { width: 60, fontFamily: "Times-Bold", fontSize: 8 },
  irnColon: { width: 10, fontSize: 8 },
  irnValue: { flex: 1, fontSize: 8, fontFamily: "Times-Bold" },

  // ── Combined Info Section ──
  infoSection: { flexDirection: "row", borderBottom: B },
  infoLeft: { flex: 1, borderRight: B },
  infoRight: { width: 240 },

  bizBlock: { padding: 5, borderBottom: B },
  shipBlock: { padding: 5, borderBottom: B },
  billBlock: { padding: 5 },

  metaRow: { flexDirection: "row", borderBottom: B, minHeight: 22 },
  metaRowLast: { flexDirection: "row", minHeight: 22 },
  metaCellLeft: { flex: 1, borderRight: B, padding: 3 },
  metaCellRight: { flex: 1, padding: 3 },
  metaCellFull: { flex: 1, padding: 3 },
  metaLabel: { fontSize: 7, color: "#555", marginBottom: 1 },
  metaValue: { fontSize: 9, fontFamily: "Times-Bold" },

  // ── Items Table ──
  tableHeader: { flexDirection: "row", borderBottom: B, backgroundColor: "#f5f5f5" },
  row: { flexDirection: "row", borderBottom: B_THIN, minHeight: 18 },
  rowNoBorder: { flexDirection: "row", minHeight: 18 },

  colSl: { width: 24, padding: 3, borderRight: B, textAlign: "center" },
  colDesc: { flex: 1, padding: 3, borderRight: B },
  colHSN: { width: 50, padding: 3, borderRight: B, textAlign: "center" },
  colQty: { width: 62, padding: 3, borderRight: B, textAlign: "right" },
  colRate: { width: 58, padding: 3, borderRight: B, textAlign: "right" },
  colPer: { width: 30, padding: 3, borderRight: B, textAlign: "center" },
  colAmt: { width: 80, padding: 3, textAlign: "right" },

  // ── Total row ──
  totalRow: { flexDirection: "row", borderTop: B, borderBottom: B },

  // ── Amount in words ──
  wordsSection: { borderBottom: B, paddingHorizontal: 5, paddingVertical: 3 },
  wordsRow: { flexDirection: "row", justifyContent: "space-between" },

  // ── Tax Summary ──
  taxHeader: { flexDirection: "row", borderBottom: B, backgroundColor: "#f5f5f5" },
  taxRow: { flexDirection: "row", borderBottom: B_THIN },
  taxRowBold: { flexDirection: "row", borderBottom: B },
  taxCell: { padding: 3, borderRight: B, textAlign: "right" },
  taxCellLast: { padding: 3, textAlign: "right" },

  // ── Footer ──
  panRow: { borderBottom: B, padding: 4, flexDirection: "row" },
  bankBlock: { width: 240 },
  bankLabel: { width: 62 },
  footerRow: { flexDirection: "row", borderBottom: B },
  declaration: { flex: 1, padding: 5, borderRight: B, fontSize: 7.5 },
  receipt: { width: 150, padding: 5, borderRight: B, fontSize: 7, justifyContent: "space-between" },
  signatory: { width: 180, padding: 5, textAlign: "right" },
  jurisdiction: { textAlign: "center", fontSize: 7.5, paddingVertical: 3, borderBottom: B },
  computerGen: { textAlign: "center", fontSize: 7, color: "#666", paddingVertical: 3 },
});

// ── Types ──────────────────────────────────────────────

interface TallyInvoicePDFProps {
  invoice: Invoice & Record<string, any>;
  business: Business;
  customer: Customer;
  qrDataUrl?: string;
  /** The copies to print, a page each. A purchase record ignores it and prints once, unmarked; so does a practice bill, under its own mark. */
  copies?: InvoiceCopy[];
  /** "bill" (the default) is a sale or a purchase, as `invoice.type` says. */
  kind?: PrintKind;
  meta?: PrintMeta;
}

interface HSNSummary {
  hsn: string;
  taxableValue: number;
  gstRate: number;
  cgst: number;
  sgst: number;
  igst: number;
  totalTax: number;
}

function buildHSNSummary(invoice: Invoice): HSNSummary[] {
  const map = new Map<string, HSNSummary>();
  for (const item of invoice.items) {
    const key = `${item.hsn}-${item.gstRate}`;
    const existing = map.get(key);
    if (existing) {
      existing.taxableValue = round2(existing.taxableValue + lineTaxable(item));
      existing.cgst += item.cgst;
      existing.sgst += item.sgst;
      existing.igst += item.igst;
      existing.totalTax += item.cgst + item.sgst + item.igst;
    } else {
      map.set(key, {
        hsn: item.hsn,
        taxableValue: lineTaxable(item),
        gstRate: item.gstRate,
        cgst: item.cgst,
        sgst: item.sgst,
        igst: item.igst,
        totalTax: item.cgst + item.sgst + item.igst,
      });
    }
  }
  return Array.from(map.values());
}

// ── Shared Sub-Components ──────────────────────────────

function InfoBlock({ invoice, business, customer, bizState, custState, shipState, place, kind, meta }: {
  invoice: Invoice; business: Business; customer: Customer;
  bizState: { name: string; code: string }; custState: { name: string; code: string }; shipState: { name: string; code: string };
  place: { name: string; code: string }; kind: PrintKind; meta?: PrintMeta;
}) {
  // A challan's one party is the consignee: goods on approval have no buyer yet.
  const challan = kind === "challan";
  const placeLine = <Text>Place of Supply : {place.name || "-"}{place.code ? ` (${place.code})` : ""}</Text>;
  const against = [meta?.againstNumber, meta?.againstDate && `dated ${formatDate(meta.againstDate)}`].filter(Boolean).join(" ");
  return (
    <View style={s.infoSection}>
      {/* LEFT: Business + Consignee + Buyer */}
      <View style={s.infoLeft}>
        <View style={s.bizBlock}>
          <Text style={[s.bold, { fontSize: 11, marginBottom: 2 }]}>{business.name}</Text>
          <Text>{business.address}</Text>
          {bizState.code && <Text>{bizState.name} - Code-{bizState.code}</Text>}
          <Text>GSTIN/UIN: {business.gst_number}</Text>
          {bizState.code && <Text>State Name : {bizState.name}, Code : {bizState.code}</Text>}
          {business.email && <Text>E-Mail : {business.email}</Text>}
        </View>
        <View style={challan ? s.billBlock : s.shipBlock}>
          <Text style={s.small}>{partyLabels(invoice).shipTo}</Text>
          <Text style={[s.bold, { marginTop: 1 }]}>{invoice.shippingName || customer.name}</Text>
          <Text>{invoice.shippingAddress || customer.address}</Text>
          <Text style={s.bold}>GSTIN/UIN : {invoice.shippingGst || customer.gst_number || "-"}</Text>
          {shipState.code && <Text>State Name : {shipState.name}, Code : {shipState.code}</Text>}
          {challan && placeLine}
        </View>
        {!challan && (
          <View style={s.billBlock}>
            <Text style={s.small}>{partyLabels(invoice).billTo}</Text>
            <Text style={[s.bold, { marginTop: 1 }]}>{customer.name}</Text>
            <Text>{customer.address}</Text>
            <Text style={s.bold}>GSTIN/UIN : {customer.gst_number || "-"}</Text>
            {custState.code ? <Text>State Name : {custState.name}, Code : {custState.code}</Text> : null}
            {/* CGST Rule 46: place of supply and the reverse-charge position are
                mandatory particulars; neither was printed anywhere before. */}
            {placeLine}
            <Text>Reverse Charge : No</Text>
          </View>
        )}
      </View>

      {/* RIGHT: 7 metadata rows */}
      <View style={s.infoRight}>
        <View style={s.metaRow}>
          <View style={s.metaCellLeft}>
            <Text style={s.metaLabel}>{PRINT_WORDS[kind].numberLabel}</Text>
            <Text style={s.metaValue}>{invoice.invoiceNumber}</Text>
          </View>
          <View style={s.metaCellRight}>
            <Text style={s.metaLabel}>Dated</Text>
            <Text style={s.metaValue}>{formatDate(invoice.invoice_date)}</Text>
          </View>
        </View>
        {/* CGST Rule 53(1A): a credit note names the invoice it reduces, in place of the delivery and payment rows. */}
        {kind === "credit_note" ? (
          <>
            <View style={s.metaRow}>
              <View style={s.metaCellFull}>
                <Text style={s.metaLabel}>Against Tax Invoice</Text>
                <Text style={s.metaValue}>{against}</Text>
              </View>
            </View>
            <View style={s.metaRow}>
              <View style={s.metaCellFull}>
                <Text style={s.metaLabel}>Reason</Text>
                <Text style={s.metaValue}>{meta?.reason || ""}</Text>
              </View>
            </View>
          </>
        ) : (
          <>
            <View style={s.metaRow}>
              <View style={s.metaCellLeft}>
                <Text style={s.metaLabel}>Delivery Note</Text>
                <Text>{invoice.deliveryNote || ""}</Text>
              </View>
              <View style={s.metaCellRight}>
                <Text style={s.metaLabel}>Mode/Terms of Payment</Text>
                <Text>{paymentModeLabel(invoice.paymentMode)}</Text>
              </View>
            </View>
            <View style={s.metaRow}>
              <View style={s.metaCellLeft}>
                <Text style={s.metaLabel}>Reference No. & Date.</Text>
                <Text>{invoice.referenceNo || ""}</Text>
              </View>
              <View style={s.metaCellRight}>
                <Text style={s.metaLabel}>Other References</Text>
                <Text>{invoice.referenceDate || ""}</Text>
              </View>
            </View>
          </>
        )}
        <View style={s.metaRow}>
          <View style={s.metaCellLeft}>
            <Text style={s.metaLabel}>Buyer's Order No.</Text>
            <Text>{invoice.buyersOrderNo || ""}</Text>
          </View>
          <View style={s.metaCellRight}>
            <Text style={s.metaLabel}>Dated</Text>
            <Text>{invoice.buyersOrderDate || ""}</Text>
          </View>
        </View>
        <View style={s.metaRow}>
          <View style={s.metaCellLeft}>
            <Text style={s.metaLabel}>Dispatch Doc No.</Text>
            <Text>{invoice.dispatchDocNo || ""}</Text>
          </View>
          <View style={s.metaCellRight}>
            <Text style={s.metaLabel}>Delivery Note Date</Text>
            <Text>{invoice.deliveryNoteDate || ""}</Text>
          </View>
        </View>
        <View style={s.metaRow}>
          <View style={s.metaCellLeft}>
            <Text style={s.metaLabel}>Dispatched through</Text>
            <Text>{invoice.dispatchedThrough || meta?.note || ""}</Text>
          </View>
          <View style={s.metaCellRight}>
            <Text style={s.metaLabel}>Destination</Text>
            <Text>{invoice.destination || ""}</Text>
          </View>
        </View>
        <View style={s.metaRowLast}>
          <View style={s.metaCellFull}>
            <Text style={s.metaLabel}>Terms of Delivery</Text>
            <Text>{invoice.termsOfDelivery || ""}</Text>
          </View>
        </View>
      </View>
    </View>
  );
}

function TableHeader() {
  // `fixed` repeats the column headings on every page a long invoice spills
  // onto; page 2+ used to carry rows with no headings at all.
  return (
    <View style={s.tableHeader} fixed>
      <Text style={[s.colSl, s.bold]}>Sl{"\n"}No.</Text>
      <Text style={[s.colDesc, s.bold]}>Description of Goods</Text>
      <Text style={[s.colHSN, s.bold]}>HSN/SAC</Text>
      <Text style={[s.colQty, s.bold]}>Quantity</Text>
      <Text style={[s.colRate, s.bold]}>Rate</Text>
      <Text style={[s.colPer, s.bold]}>per</Text>
      <Text style={[s.colAmt, s.bold]}>Amount</Text>
    </View>
  );
}

// ── Main Component ──────────────────────────────────────

export default function TallyInvoicePDF(props: TallyInvoicePDFProps) {
  // The Times fonts have no emoji: 💍 printed as "=•" (W-4). Left out of every name, address and note printed here, a
  // challan's, a credit note's and a practice bill's too.
  const { invoice, business, customer, qrDataUrl: qr, copies, kind = "bill", meta } = withoutEmojiDeep(props);
  const words = PRINT_WORDS[kind];
  const hsnSummary = buildHSNSummary(invoice);
  const totalHSNTax = hsnSummary.reduce((a, h) => a + h.totalTax, 0);
  const totalHSNTaxable = hsnSummary.reduce((a, h) => a + h.taxableValue, 0);
  const bizState = stateInfo(business.gst_number, business.state_name);
  const custState = stateInfo(customer.gst_number, customer.state_name);
  const shipState = invoice.shippingGst
    ? stateInfo(invoice.shippingGst, invoice.shippingState || customer.state_name)
    : custState;
  // The place the sale records (B-05); a bill from before it prints the ship-to or buyer's State, as it did.
  const place = invoice.type === "OUTWARD" && invoice.placeOfSupply
    ? { name: STATE_CODES[invoice.placeOfSupply] || "", code: invoice.placeOfSupply }
    : (shipState.code ? shipState : custState);

  const units = [...new Set(invoice.items.map((i) => i.unit || "pcs"))];
  const singleUnit = units.length === 1 ? units[0] : null;
  const totalQty = invoice.items.reduce((a, i) => a + i.qty, 0);

  const infoProps = { invoice, business, customer, bizState, custState, shipState, place, kind, meta };
  // A purchase record is the supplier's invoice: not ours to mark as a copy, or to print our bank on. A challan,
  // a credit note and a practice bill ask for no payment: no bank, no QR to pay or check against.
  const pages = copyMarks(invoice, copies, kind);
  const bank = isInwardDocument(invoice) || kind !== "bill" ? [] : bankDetailRows(business);
  const qrDataUrl = kind === "bill" ? qr : undefined;

  return (
    <Document title={`${words.name} ${invoice.invoiceNumber}`} author={business.name}>
      {/* ════════════════════ A PAGE PER COPY ════════════════════ */}
      {pages.map((mark, n) => (
      <Page key={`${n}-${mark}`} size="A4" style={s.page}>
        {words.watermark && <Text fixed style={s.watermark}>{words.watermark}</Text>}
        {mark ? <Text fixed style={s.copyMark}>({mark})</Text> : null}
        <View style={s.outer}>
          {/* TITLE */}
          <View style={s.titleRow}>
            <Text style={s.titleText}>
              {documentTitle(invoice, kind)}
              {words.subtitle && <Text style={s.subtitle}>{"\n"}{words.subtitle}</Text>}
            </Text>
            {(qrDataUrl || invoice.irn) && (
              <View style={s.eInvoiceBox}>
                {invoice.irn && <Text style={{ fontSize: 8, fontFamily: "Times-Bold" }}>e-Invoice</Text>}
                {qrDataUrl ? (
                  <Image src={qrDataUrl} style={{ marginTop: 3, width: 55, height: 55 }} />
                ) : null}
              </View>
            )}
          </View>

          {/* IRN / ACK */}
          {invoice.irn && (
            <View style={s.irnSection}>
              <View style={s.irnRow}>
                <Text style={s.irnLabel}>IRN</Text>
                <Text style={s.irnColon}>:</Text>
                <Text style={s.irnValue}>{invoice.irn}</Text>
              </View>
              {invoice.ackNo && (
                <View style={s.irnRow}>
                  <Text style={s.irnLabel}>Ack No.</Text>
                  <Text style={s.irnColon}>:</Text>
                  <Text style={s.irnValue}>{invoice.ackNo}</Text>
                </View>
              )}
              {invoice.ackDate && (
                <View style={s.irnRow}>
                  <Text style={s.irnLabel}>Ack Date</Text>
                  <Text style={s.irnColon}>:</Text>
                  <Text style={s.irnValue}>{invoice.ackDate}</Text>
                </View>
              )}
            </View>
          )}

          {/* BUSINESS / CONSIGNEE / BUYER + METADATA */}
          <InfoBlock {...infoProps} />

          {/* ITEMS TABLE HEADER */}
          <TableHeader />

          {/* ITEM ROWS */}
          {invoice.items.map((item, i) => (
            <View key={i} style={s.row} wrap={false}>
              <Text style={s.colSl}>{i + 1}</Text>
              <View style={s.colDesc}>
                <Text style={s.bold}>{item.productName}</Text>
                {item.description && (
                  <Text style={[s.small, s.italic]}>{item.description}</Text>
                )}
              </View>
              <Text style={s.colHSN}>{item.hsn}</Text>
              <Text style={s.colQty}>
                {formatQty(item.qty)} {item.unit || "pcs"}
              </Text>
              <Text style={s.colRate}>{formatINR(item.rate)}</Text>
              <Text style={s.colPer}>{item.unit || "pcs"}</Text>
              <Text style={[s.colAmt, s.bold]}>{formatINR(lineTaxable(item))}</Text>
            </View>
          ))}

          {/* TAX ROWS (IGST or CGST+SGST) */}
          {storedShowsIGST(invoice) ? (
            <View style={s.row} wrap={false}>
              <Text style={s.colSl}></Text>
              <Text style={[s.colDesc, s.boldItalic, { textAlign: "right" }]}>IGST</Text>
              <Text style={s.colHSN}></Text>
              <Text style={s.colQty}></Text>
              <Text style={s.colRate}></Text>
              <Text style={s.colPer}></Text>
              <Text style={[s.colAmt, s.bold]}>{formatINR(invoice.totalIGST)}</Text>
            </View>
          ) : (
            <>
              <View style={s.row} wrap={false}>
                <Text style={s.colSl}></Text>
                <Text style={[s.colDesc, s.boldItalic, { textAlign: "right" }]}>CGST</Text>
                <Text style={s.colHSN}></Text>
                <Text style={s.colQty}></Text>
                <Text style={s.colRate}></Text>
                <Text style={s.colPer}></Text>
                <Text style={[s.colAmt, s.bold]}>{formatINR(invoice.totalCGST)}</Text>
              </View>
              <View style={s.row} wrap={false}>
                <Text style={s.colSl}></Text>
                <Text style={[s.colDesc, s.boldItalic, { textAlign: "right" }]}>SGST</Text>
                <Text style={s.colHSN}></Text>
                <Text style={s.colQty}></Text>
                <Text style={s.colRate}></Text>
                <Text style={s.colPer}></Text>
                <Text style={[s.colAmt, s.bold]}>{formatINR(invoice.totalSGST)}</Text>
              </View>
            </>
          )}

          {/* ROUNDING ROW */}
          {invoice.roundedOff !== undefined && invoice.roundedOff !== 0 && (
            <View style={s.row} wrap={false}>
              <Text style={[s.colSl, s.italic]}>{invoice.roundedOff < 0 ? "Less :" : "Add :"}</Text>
              <Text style={[s.colDesc, s.boldItalic, { textAlign: "right" }]}>{isRounding(invoice.roundedOff) ? "Rounded Off" : "Other Charges"}</Text>
              <Text style={s.colHSN}></Text>
              <Text style={s.colQty}></Text>
              <Text style={s.colRate}></Text>
              <Text style={s.colPer}></Text>
              <Text style={[s.colAmt, s.bold]}>{formatRounding(invoice.roundedOff)}</Text>
            </View>
          )}

          {/* SPACER — fills remaining space with column borders */}
          <View style={{ flex: 1, flexDirection: "row", borderBottom: B_THIN }}>
            <View style={{ width: 24, borderRight: B }} />
            <View style={{ flex: 1, borderRight: B }} />
            <View style={{ width: 50, borderRight: B }} />
            <View style={{ width: 62, borderRight: B }} />
            <View style={{ width: 58, borderRight: B }} />
            <View style={{ width: 30, borderRight: B }} />
            <View style={{ width: 80 }} />
          </View>

          {/* TOTAL ROW */}
          <View style={s.totalRow} wrap={false}>
            <Text style={s.colSl}></Text>
            <Text style={[s.colDesc, s.bold, { textAlign: "right" }]}>{words.totalLabel}</Text>
            <Text style={s.colHSN}></Text>
            <Text style={[s.colQty, s.bold]}>
              {singleUnit ? `${formatQty(totalQty)} ${singleUnit}` : ""}
            </Text>
            <Text style={s.colRate}></Text>
            <Text style={s.colPer}></Text>
            <Text style={[s.colAmt, s.bold]}>
              <Text style={{ fontFamily: "RupeeSign" }}>{"\u20B9"}</Text> {formatINR(invoice.total)}
            </Text>
          </View>

          {/* AMOUNT CHARGEABLE (in words): a challan charges nothing */}
          {words.wordsLabel && (
            <View style={s.wordsSection} wrap={false}>
              <View style={s.wordsRow}>
                <Text style={s.small}>{words.wordsLabel}</Text>
                <Text style={[s.small, { textAlign: "right" }]}>E. & O.E</Text>
              </View>
              <Text style={[s.bold, { fontSize: 8, marginTop: 1 }]}>
                INR {amountToWords(Number(invoice.total) || 0)}
              </Text>
            </View>
          )}

          {/* HSN TAX SUMMARY TABLE — allowed to break across pages; wrap={false}
              on the whole block cannot render a summary taller than a page. */}
          <View>
            {storedShowsIGST(invoice) ? (
              <>
                <View style={s.taxHeader}>
                  <Text style={[s.taxCell, { width: 65, textAlign: "center" }]}>HSN/SAC</Text>
                  <Text style={[s.taxCell, { flex: 1, textAlign: "center" }]}>Taxable{"\n"}Value</Text>
                  <Text style={[s.taxCell, { width: 40, textAlign: "center" }]}>Rate</Text>
                  <Text style={[s.taxCell, { width: 70, textAlign: "center" }]}>IGST{"\n"}Amount</Text>
                  <Text style={[s.taxCellLast, { width: 70, textAlign: "center" }]}>Total{"\n"}Tax Amount</Text>
                </View>
                {hsnSummary.map((h, i) => (
                  <View key={i} style={s.taxRow}>
                    <Text style={[s.taxCell, { width: 65, textAlign: "left" }]}>{h.hsn}</Text>
                    <Text style={[s.taxCell, { flex: 1 }]}>{formatINR(h.taxableValue)}</Text>
                    <Text style={[s.taxCell, { width: 40, textAlign: "center" }]}>{h.gstRate}%</Text>
                    <Text style={[s.taxCell, { width: 70 }]}>{formatINR(h.igst)}</Text>
                    <Text style={[s.taxCellLast, { width: 70 }]}>{formatINR(h.totalTax)}</Text>
                  </View>
                ))}
                <View style={s.taxRowBold}>
                  <Text style={[s.taxCell, { width: 65, textAlign: "right" }, s.bold]}>Total</Text>
                  <Text style={[s.taxCell, { flex: 1 }, s.bold]}>{formatINR(totalHSNTaxable)}</Text>
                  <Text style={[s.taxCell, { width: 40 }]}></Text>
                  <Text style={[s.taxCell, { width: 70 }, s.bold]}>{formatINR(invoice.totalIGST)}</Text>
                  <Text style={[s.taxCellLast, { width: 70 }, s.bold]}>{formatINR(totalHSNTax)}</Text>
                </View>
              </>
            ) : (
              <>
                {/* The rate cells are HALF_RATE_W wide (B-11); the Taxable Value column gives up the room. */}
                <View style={s.taxHeader}>
                  <Text style={[s.taxCell, { width: 55, textAlign: "center" }]}>HSN/SAC</Text>
                  <Text style={[s.taxCell, { flex: 1, textAlign: "center" }]}>Taxable{"\n"}Value</Text>
                  <Text style={[s.taxCell, { width: HALF_RATE_W, textAlign: "center", fontSize: 7 }]}>Rate</Text>
                  <Text style={[s.taxCell, { width: 55, textAlign: "center", fontSize: 7 }]}>CGST{"\n"}Amount</Text>
                  <Text style={[s.taxCell, { width: HALF_RATE_W, textAlign: "center", fontSize: 7 }]}>Rate</Text>
                  <Text style={[s.taxCell, { width: 55, textAlign: "center", fontSize: 7 }]}>SGST{"\n"}Amount</Text>
                  <Text style={[s.taxCellLast, { width: 60, textAlign: "center", fontSize: 7 }]}>Total{"\n"}Tax Amount</Text>
                </View>
                {hsnSummary.map((h, i) => (
                  <View key={i} style={s.taxRow}>
                    <Text style={[s.taxCell, { width: 55, textAlign: "left" }]}>{h.hsn}</Text>
                    <Text style={[s.taxCell, { flex: 1 }]}>{formatINR(h.taxableValue)}</Text>
                    <Text style={[s.taxCell, { width: HALF_RATE_W, textAlign: "center" }]} hyphenationCallback={(word) => [word]}>{h.gstRate / 2}%</Text>
                    <Text style={[s.taxCell, { width: 55 }]}>{formatINR(h.cgst)}</Text>
                    <Text style={[s.taxCell, { width: HALF_RATE_W, textAlign: "center" }]} hyphenationCallback={(word) => [word]}>{h.gstRate / 2}%</Text>
                    <Text style={[s.taxCell, { width: 55 }]}>{formatINR(h.sgst)}</Text>
                    <Text style={[s.taxCellLast, { width: 60 }]}>{formatINR(h.totalTax)}</Text>
                  </View>
                ))}
                <View style={s.taxRowBold}>
                  <Text style={[s.taxCell, { width: 55, textAlign: "right" }, s.bold]}>Total</Text>
                  <Text style={[s.taxCell, { flex: 1 }, s.bold]}>{formatINR(totalHSNTaxable)}</Text>
                  <Text style={[s.taxCell, { width: HALF_RATE_W }]}></Text>
                  <Text style={[s.taxCell, { width: 55 }, s.bold]}>{formatINR(invoice.totalCGST)}</Text>
                  <Text style={[s.taxCell, { width: HALF_RATE_W }]}></Text>
                  <Text style={[s.taxCell, { width: 55 }, s.bold]}>{formatINR(invoice.totalSGST)}</Text>
                  <Text style={[s.taxCellLast, { width: 60 }, s.bold]}>{formatINR(totalHSNTax)}</Text>
                </View>
              </>
            )}
          </View>

          {/* TAX AMOUNT IN WORDS */}
          <View style={{ borderBottom: B, padding: 3, flexDirection: "row" }} wrap={false}>
            <Text style={s.tiny}>Tax Amount (in words) : </Text>
            <Text style={[s.tiny, s.bold, { flex: 1 }]}>
              INR {amountToWords(Number(invoice.totalTax) || 0)}
            </Text>
          </View>

          {/* COMPANY PAN, with the firm's bank beside it */}
          <View style={[s.panRow, { paddingVertical: 2 }]} wrap={false}>
            <View style={{ flex: 1, flexDirection: "row" }}>
              <Text style={s.tiny}>Company's PAN</Text>
              <Text style={[s.tiny, s.bold, { marginLeft: 20 }]}>: {business.pan_number}</Text>
            </View>
            {bank.length > 0 && (
              <View style={s.bankBlock}>
                <Text style={[s.tiny, s.bold]}>Company's Bank Details</Text>
                {bank.map(([label, value]) => (
                  <View key={label} style={{ flexDirection: "row" }}>
                    <Text style={[s.tiny, s.bankLabel]}>{label}</Text>
                    {/* A long bank name wraps between words, never "LIM-ITED". */}
                    <Text style={[s.tiny, s.bold, { flex: 1 }]} hyphenationCallback={(word) => [word]}>: {value}</Text>
                  </View>
                ))}
              </View>
            )}
          </View>

          {/* DECLARATION + SIGNATORY */}
          <View style={s.footerRow} wrap={false}>
            <View style={[s.declaration, { fontSize: 6.5 }]}>
              <Text style={[s.bold, { marginBottom: 1 }]}>Declaration</Text>
              <Text>
                {declarationText(invoice, invoice.declaration, kind)}
              </Text>
            </View>
            {words.receipt && (
              <View style={s.receipt}>
                <Text>{words.receipt[0]}</Text>
                <Text style={{ marginTop: 20 }}>{words.receipt[1]}</Text>
              </View>
            )}
            <View style={s.signatory}>
              <Text style={[s.bold, { fontSize: 7 }]}>for {business.name}</Text>
              {business.signature_image && String(business.signature_image).startsWith("data:") && (
                <Image src={business.signature_image} style={{ width: 80, height: 30, marginTop: 3, alignSelf: "flex-end" }} />
              )}
              <Text style={{ marginTop: business.signature_image ? 3 : 20, fontSize: 7 }}>Authorised Signatory</Text>
            </View>
          </View>

          {/* JURISDICTION */}
          <View style={s.jurisdiction}>
            <Text>SUBJECT TO {(invoice.jurisdictionCity || "Udaipur").toUpperCase()} JURISDICTION</Text>
          </View>

          {/* COMPUTER GENERATED */}
          <View style={s.computerGen}>
            <Text>{words.footer}</Text>
          </View>
        </View>
      </Page>
      ))}
    </Document>
  );
}
