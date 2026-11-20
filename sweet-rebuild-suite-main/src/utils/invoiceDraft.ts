/**
 * A line as the invoice form edits it, carrying its own product (H17).
 *
 * Line items have no product link, and the form used each line's own id as
 * its "product id". Where that id matched a catalog product, saving the
 * invoice (even just to change the payment mode) rewrote the line's name, HSN
 * and rate from that product. Duplicates were saved as "Item" at 0%, and an
 * amount-only line (quantity x rate of 0) was zeroed by any edit. So each draft
 * holds the stored name, HSN and rate, and only picking a product replaces them.
 */
import { lineItemToStoredRate, rateToPercent } from "./gstRate";
import type { ItemUnit } from "./mockData";
import { halveTax, round2 } from "./money";
import type { LinePayload } from "@/hooks/useDocuments";

/** The bill form's header, as it edits, autosaves and keeps a saved draft or a practice bill. */
export type BillHeader = {
  businessId: string;
  customerId: string;
  invoiceNumber: string;
  date: string;
  type: string;
  paymentMode: string;
  isIGST: boolean;
  placeOfSupply: string;
};

/** The challan a bill is made from: its pieces are marked billed when the bill is made. */
export type ChallanSource = { challanId: number; challanNumber: string };

/**
 * The form as the local autosave keeps it, and as a saved draft's `data` holds it, so one restore serves both. The
 * challan a bill is made from, and the saved draft it was opened from, go with it: restored without them, the bill
 * would be made while the pieces stayed with the buyer, or the draft stayed to be billed twice.
 */
export type SavedForm = {
  form?: Partial<BillHeader>;
  items?: Array<Omit<Partial<DraftLine>, "qty" | "rate"> & { qty?: string | number; rate?: string | number }>;
  numberTyped?: boolean;
  fromChallan?: ChallanSource;
  serverDraft?: { id: number; version: number; by: string; at: string };
};

export type DraftLine = {
  _key: string;
  /** The dropdown's value: a catalog product's id, or storedLineKey() for a stored line. */
  productId: string;
  productName: string;
  hsn: string;
  /** Percent, as the form shows it. */
  gstRate: number;
  /**
   * As typed (UX7). They were numbers in inputs that began at "1" and "0", so
   * typing "10.5" into a fresh quantity gave "10.51", a rate "06543.21", and
   * clearing a field put the 0 back. Read through lineQty / lineRate.
   */
  qty: string;
  rate: string;
  unit: ItemUnit;
  /**
   * A stored line's money, kept while its figures stay as loaded (review of B-12). A supplier's bill read with a
   * 4-decimal weight is stored at the bill's taxable while its weight column rounds to 3 decimals; worked out again
   * from the rounded weight, any edit of the bill (even its payment mode) moved it off the supplier's GSTR-1.
   */
  kept?: {
    qty: string; rate: string; gstRate: number; taxable: number; tax: number; lineId: string;
    cgst: number; sgst: number; igst: number;
    // The amount as stored, to the thousandth the server keeps (review of G8, M1). A draft saved before has none.
    amount?: number;
  };
  /** A challan's piece this line bills: Create marks it billed, at the line's quantity then. */
  challanLineId?: number;
};

/** A stored line's dropdown key. Never equal to a catalog product's id. */
export const storedLineKey = (lineId: string | number) => `line:${lineId}`;

// Commas that group digits: international (123,456) or Indian (1,23,456).
const GROUPED = /^(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d*)?$/;

// A comma is only ever digit grouping (M2): "10,5" from a comma-decimal
// keypad is refused, not read as 105.
const unreadable = (s: string) => s.includes(",") && !GROUPED.test(s);

/**
 * Why a typed figure can't go on the bill, or null. Unreadable (M2), or more
 * than the 3 decimals a line's quantity and rate keep (B-12): 10.1235 g was
 * stored as 10.124 while the amount and tax kept 10.1235, so the printed line
 * no longer added up to the total. A minus (W-14, review R2-1): refused at the
 * key with words gone at the next one, "-2" typed became 2 without a word; it
 * stays in the box, flagged as a comma-decimal is, in the field's own words.
 */
export function figureProblem(text: string | number | null | undefined, field: "qty" | "rate" = "qty"): string | null {
  const s = String(text ?? "").trim();
  if (s.includes("-")) return field === "rate" ? "A rate can't be below 0." : "A quantity can't be below 0. Goods that came back go on a credit note.";
  if (unreadable(s)) return "Use a point for decimals (10.5); a comma only groups digits (1,23,456).";
  if ((s.split(".")[1] ?? "").replace(/0+$/, "").length > 3) return "Use at most 3 digits after the point (10.125). The bill keeps 3.";
  return null;
}

/** Typed text (or a number from an older draft) as an amount; anything not above zero, or unreadable, is 0. */
export function typedNumber(text: string | number | null | undefined): number {
  if (typeof text !== "number" && unreadable(String(text ?? "").trim())) return 0;
  const n = typeof text === "number" ? text : parseFloat(String(text ?? "").replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// A line's figure; one with a minus anywhere bills nothing, as "-2" does, while the box flags it (W-14): parseFloat read
// "10-2", typed on the end of an edit's 10, as 10.
const lineFigure = (text: string | number) => (String(text ?? "").includes("-") ? 0 : typedNumber(text));

/** The quantity a line bills. An empty field is the 1 its placeholder shows. */
export const lineQty = (line: { qty: string | number }) => (String(line.qty ?? "").trim() === "" ? 1 : lineFigure(line.qty));
export const lineRate = (line: { rate: string | number }) => lineFigure(line.rate);

/**
 * Quantity and rate for a line that may be amount-only: imports stored a gross
 * figure as 0 x 0 (or a weight x 0), which a form edit then saved as 0. Its
 * taxable value (amount less tax) comes back as quantity x rate, keeping the
 * weight when the rate, to 3 decimals, rounds back to the same paisa, as
 * tax_rules.unit_split does on the server; otherwise one unit at the taxable value.
 */
function qtyAndRate(qty: number, rate: number, amount: number, tax: number): { qty: string; rate: string } {
  const typed = (q: number, r: number) => ({ qty: String(q), rate: String(r) });
  if (qty * rate === 0 && amount > 0) {
    const taxable = round2(amount - tax);
    const perUnit = qty > 0 ? Math.round((taxable / qty) * 1000) / 1000 : 0;
    if (qty > 0 && round2(qty * perUnit) === taxable) return typed(qty, perUnit);
    return typed(1, taxable);
  }
  return typed(qty || 1, rate);
}

type StoredLine = {
  id: string | number; product_name?: string; item_name?: string; hsn_code?: string; gst_tax_rate: unknown;
  quantity: string | number; rate: string | number; amount: string | number;
  cgst?: string | number; sgst?: string | number; igst?: string | number; unit?: string;
};

/** A line as the API returned it, for editing. */
export function draftFromStored(li: StoredLine, key: string): DraftLine {
  const tax = (Number(li.cgst) || 0) + (Number(li.sgst) || 0) + (Number(li.igst) || 0);
  const figures = qtyAndRate(Number(li.quantity) || 0, Number(li.rate) || 0, Number(li.amount) || 0, tax);
  const gstRate = rateToPercent(li.gst_tax_rate);
  return {
    _key: key,
    productId: storedLineKey(li.id),
    productName: li.product_name || li.item_name || "",
    hsn: li.hsn_code || "",
    gstRate,
    ...figures,
    unit: (li.unit || "gms") as ItemUnit,
    kept: {
      ...figures, gstRate, taxable: round2((Number(li.amount) || 0) - tax), tax: round2(tax), lineId: String(li.id),
      cgst: Number(li.cgst) || 0, sgst: Number(li.sgst) || 0, igst: Number(li.igst) || 0, amount: Number(li.amount) || 0,
    },
  };
}

/**
 * The stored line's kept money, while the line's figures are still as loaded, and only for the gap a weight's 4th
 * decimal leaves (at most half a thousandth of the rate off quantity x rate, the tax at the line's rate). Any other
 * gap is worked out again, as before; tax_rules.within_weight_rounding is the server's twin (re-review of B-12).
 */
function keptMoney(draft: Pick<DraftLine, "qty" | "rate" | "gstRate" | "kept">) {
  const k = draft.kept;
  if (!k || draft.qty !== k.qty || draft.rate !== k.rate || draft.gstRate !== k.gstRate) return undefined;
  const rate = lineRate(draft);
  if (Math.abs(k.taxable - lineQty(draft) * rate) > rate * 0.0005 + 0.01) return undefined;
  return Math.abs(k.tax - round2((k.taxable * k.gstRate) / 100)) <= 1 ? k : undefined;
}

type DuplicateItem = {
  productName?: string; hsn?: string; gstRate?: number; qty?: number; quantity?: number; rate?: number; unit?: string;
  amount?: number; cgst?: number; sgst?: number; igst?: number;
};

/** A line of the invoice being duplicated (useDataStore's mapped shape). */
export function draftFromDuplicate(it: DuplicateItem, key: string): DraftLine {
  const tax = (it.cgst || 0) + (it.sgst || 0) + (it.igst || 0);
  return {
    _key: key,
    productId: storedLineKey(key),
    productName: it.productName || "",
    hsn: it.hsn || "",
    gstRate: it.gstRate || 0,
    ...qtyAndRate(it.qty || it.quantity || 0, it.rate || 0, it.amount || 0, tax),
    unit: (it.unit || "gms") as ItemUnit,
  };
}

type ChallanLine = {
  id: number; product_name: string; hsn_code: string; gst_tax_rate: unknown; quantity: string; rate: string; unit: string;
};

/**
 * A piece kept from a challan, as a new bill's line: its name, HSN, unit, rate and GST rate, at the quantity kept. Its
 * money is worked out as for any typed line, and the line remembers the piece it bills.
 */
export function draftFromChallanLine(li: ChallanLine, kept: string | number | undefined, key: string): DraftLine {
  return {
    _key: key,
    productId: storedLineKey(`dc-${li.id}`),
    productName: li.product_name,
    hsn: li.hsn_code || "",
    gstRate: rateToPercent(li.gst_tax_rate),
    qty: String(Number(kept ?? li.quantity) || Number(li.quantity) || ""),
    rate: String(Number(li.rate) || ""),
    unit: (li.unit || "gms") as ItemUnit,
    challanLineId: li.id,
  };
}

/** A line as the bill form saves it (lineToSave), in the shape a challan's lines are sent in. */
export function linePayload(line: ReturnType<typeof lineToSave>): LinePayload {
  return {
    product_name: line.productName,
    hsn_code: line.hsn,
    gst_tax_rate: lineItemToStoredRate(line),
    quantity: line.qty,
    rate: line.rate,
    unit: line.unit,
    cgst: line.cgst,
    sgst: line.sgst,
    igst: line.igst,
    amount: line.amount,
  };
}

type CatalogProduct = { id: string; name: string; hsn: string; gstRate: number; defaultUnit?: ItemUnit };

/**
 * A line of a draft the form saved locally, back for editing. Drafts saved
 * before H17 held only each line's product id (the form looked the rest up
 * when it saved); restored as they were, they were saved as "Item", no HSN,
 * 0%. Such a line takes its product's name, HSN and rate (review of H17).
 */
export function draftFromSaved(
  saved: Omit<Partial<DraftLine>, "qty" | "rate"> & { qty?: string | number; rate?: string | number },
  catalog: CatalogProduct[],
): DraftLine {
  // Drafts saved before UX7 hold qty and rate as numbers.
  const line = { ...saved, qty: String(saved.qty ?? ""), rate: String(saved.rate ?? "") } as DraftLine;
  if (line.productName) return line;
  const product = catalog.find((p) => p.id === line.productId);
  return product ? withProduct(line, product) : line;
}

/** The line once the user picks a product: its name, HSN, rate and unit. */
export function withProduct(draft: DraftLine, product: CatalogProduct): DraftLine {
  return { ...draft, productId: product.id, productName: product.name, hsn: product.hsn, gstRate: product.gstRate,
           unit: product.defaultUnit || draft.unit };
}

/** Taxable value and tax as the form shows them, in paise: a stored line's own while its figures are as loaded. */
export function lineMoney(draft: Pick<DraftLine, "qty" | "rate" | "gstRate"> & { kept?: DraftLine["kept"] }): { amount: number; tax: number } {
  const kept = keptMoney(draft);
  if (kept) return { amount: kept.taxable, tax: kept.tax };
  const amount = round2(lineQty(draft) * lineRate(draft));
  return { amount, tax: round2((amount * draft.gstRate) / 100) };
}

/** The line as the form saves it: its own name, HSN and rate; heads in whole paise. */
export function lineToSave(draft: DraftLine, isIGST: boolean) {
  const { amount: net, tax } = lineMoney(draft);
  const kept = keptMoney(draft);
  // A kept line's own heads while the direction stays, to the paisa (an odd split read from a file stays odd).
  const { cgst, sgst, igst } = kept && (isIGST ? kept.igst === kept.tax : kept.igst === 0)
    ? { cgst: kept.cgst, sgst: kept.sgst, igst: kept.igst }
    : isIGST ? { cgst: 0, sgst: 0, igst: tax } : { ...halveTax(tax), igst: 0 };
  return {
    productId: draft.productId,
    productName: draft.productName,
    hsn: draft.hsn,
    gstRate: draft.gstRate,
    qty: lineQty(draft),
    rate: lineRate(draft),
    unit: draft.unit,
    // GROSS (net + tax): Invoice.total_amount is the sum of the lines' amounts. A kept line's as stored, which the
    // server keeps: worked out to the paisa, 64,163.817 was 64,163.82, a change of money that rounded the bill (M1).
    amount: kept?.amount ?? round2(net + cgst + sgst + igst),
    cgst,
    sgst,
    igst,
    // The server keeps this stored line's money when its figures still match it.
    ...(keptMoney(draft) ? { storedLineId: draft.kept!.lineId } : {}),
  };
}
