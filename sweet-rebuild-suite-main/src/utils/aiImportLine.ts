/**
 * What an AI-read line will be booked at, for the review screen (M19).
 *
 * The rate box rounded to one decimal, so 0.25% showed as "0.3", and wrote
 * value / 100 back, outside the slab list. Amount and Total were editable,
 * but the server recomputes every AI line from quantity x rate x (1 + r), so
 * a bill with making charges showed 1,05,000 in review and stored 1,03,000.
 */
import { validateGstin } from "./gstin";
import { aiRateChoice, GST_SLABS, percentToRate, rateToPercent } from "./gstRate";
import { aiLine, round2, roundedBill } from "./money";
import { defaultPlaceOfSupply, isIntraState, placeFromHeads, stateCodeOf, workedOutPlace } from "./taxRules";

type Line = { quantity: number; rate: number; gst_tax_rate: number | null };

/** Which of a line's unit and HSN the server's match filled from the product list (match_products' `from_list`). */
export type FromList = Array<"unit" | "hsn_code">;
type ReadLine = Pick<Line, "gst_tax_rate"> & { unit?: string; hsn_code?: string; hsn_as_read?: string; from_list?: FromList };

/**
 * The AI's reading, with each rate as the slab it is, or unchosen (null).
 *
 * Gemini has to answer a number and answers 0 when a bill prints no per-line
 * rate (the usual jewellery bill, CGST/SGST @1.5% in its footer). Since M19 a 0
 * is booked as 0%, so a 0 the AI read went in tax-free. A 0, a missing rate and
 * one off the slab list start unchosen, as on the inward form (aiRateChoice),
 * and Create waits until a person picks (review of M19).
 *
 * What the server's match filled from the list is kept as a pick's is (`picked`), so a pick of another product
 * replaces it: taken for the bill's own, gold picked over a line read as diamonds was booked in carats under 710239
 * (re-check RC2-2).
 */
export function fromAiReading<T extends { line_items: ReadLine[] }>(extracted: T): T {
  return {
    ...extracted,
    line_items: extracted.line_items.map(({ from_list: fromList, ...li }) => {
      const slab = aiRateChoice(li.gst_tax_rate);
      const line = { ...li, gst_tax_rate: slab ? percentToRate(slab) : null };
      return fromList ? matched(line, fromList) : line;
    }),
  };
}

/**
 * A line the server's match named as one of the list's goods, what it filled kept as a pick's: before it, the line held
 * the bill's own, no unit and no HSN or the short one printed.
 */
function matched<L extends Omit<ReadLine, "from_list">>(li: L, fromList: FromList): L & { picked: { before: PickFields; filled: PickFields } } {
  const filled: PickFields = { unit: li.unit || "", gst_tax_rate: li.gst_tax_rate ?? null, hsn_code: li.hsn_code || "" };
  const before: PickFields = { ...filled, ...(fromList.includes("unit") ? { unit: "" } : {}),
    ...(fromList.includes("hsn_code") ? { hsn_code: li.hsn_as_read || "" } : {}) };
  return { ...li, picked: { before, filled } };
}

/**
 * A line on a card read before the server said what its match filled (RC2-2's stand-in): named as one of the list's
 * goods, with that product's unit and HSN and no short HSN read, both are taken as the match's. A line read since says
 * so, and one picked on the card has its pick's; either is left as it is.
 * ponytail: a bill that printed exactly its product's unit and HSN loses them to a later pick, on such a card only.
 */
export function asMatched<L extends Omit<ReadLine, "from_list"> & { product_name: string; picked?: unknown }>(
  li: L, products: Array<{ name: string; hsn?: string | null; defaultUnit?: string | null }>,
): L {
  if (li.picked || li.hsn_as_read) return li;
  const p = products.find((pr) => goodsKey(pr.name) === goodsKey(li.product_name));
  const hsn = (p?.hsn || "").trim();
  if (!p || !hsn || !p.defaultUnit || (li.hsn_code || "").trim() !== hsn || li.unit !== p.defaultUnit) return li;
  return matched(li, ["unit", "hsn_code"]);
}

/** Lines still waiting for a rate. A picked 0% is a rate. */
export function linesWithoutRate(lines: Pick<Line, "gst_tax_rate">[]): number {
  return lines.filter((li) => li.gst_tax_rate === null || li.gst_tax_rate === undefined).length;
}

/**
 * The lines, by number from 1, with no product: one added on the card and given none was booked as "Item" with no HSN,
 * missed by the product counts and, on a sale, an HSN-less row in GSTR-1's summary (review R4-6).
 */
export function linesWithoutProduct(lines: Array<{ product_name?: string | null }>): number[] {
  return lines.flatMap((li, i) => ((li.product_name || "").trim() ? [] : [i + 1]));
}

/** "line 2", "lines 2 and 3", "lines 1, 2 and 4". */
const lineNumbers = (n: number[]) => `${n.length === 1 ? "line" : "lines"} ${n.length === 1 ? n[0] : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`}`;

/** "Pick a product for line 2", "… for lines 2 and 3": what Create and Ready wait for, or "". */
export function pickProductWords(lines: Array<{ product_name?: string | null }>): string {
  const n = linesWithoutProduct(lines);
  if (!n.length) return "";
  return `Pick a product for ${lineNumbers(n)}`;
}

/**
 * What a bill needs when a line's rate is exactly half a GST slab (1.5%, half of 3%) and the bill shows no tax and no
 * total to check it, or "" (rerun NEW 2). The CA's half-rate rule doubles a rate only when the bill proves it, else books
 * it as read, flagged, and Create All leaves it: with nothing read to compare, gold read at its CGST alone was Ready and
 * booked half its credit. A person picks the rate on its card, and its own Create books it as it then stands.
 */
export function halfRateWords(ex: { line_items: Array<Pick<Line, "gst_tax_rate">>; cgst_total?: number | null;
  sgst_total?: number | null; igst_total?: number | null; total_amount?: number | null }): string {
  if ((ex.cgst_total || 0) + (ex.sgst_total || 0) + (ex.igst_total || 0) > 0 || (Number(ex.total_amount) || 0) > 0) return "";
  const half = (li: Pick<Line, "gst_tax_rate">) => {
    const pct = li.gst_tax_rate === null || li.gst_tax_rate === undefined ? 0 : rateToPercent(li.gst_tax_rate);
    return pct > 0 && GST_SLABS.some((slab) => Math.abs(slab - 2 * pct) < 1e-9);
  };
  const n = ex.line_items.flatMap((li, i) => (half(li) ? [i + 1] : []));
  if (!n.length) return "";
  const pct = rateToPercent(ex.line_items[n[0] - 1].gst_tax_rate);
  return `GST ${pct}%${ex.line_items.length > 1 ? ` on ${lineNumbers(n)}` : ""} is half of ${2 * pct}%, and the bill shows `
    + "no tax or total to check it: pick the rate";
}

/** The slab picker's value for a line: the slab as text, or "" when none was read. */
export function rateChoice(li: Pick<Line, "gst_tax_rate">): string {
  return li.gst_tax_rate === null || li.gst_tax_rate === undefined ? "" : String(rateToPercent(li.gst_tax_rate));
}

/** A picked slab back as the stored fraction; "" stays unread. */
export function rateFromChoice(value: string): number | null {
  return value === "" ? null : percentToRate(value);
}

/**
 * A line's rate as the server books it: through the slab list, read as a
 * fraction (normalize_rate), so 0.25 is 0.25% and 3 is 3%. Taken raw, a
 * Rs 1,00,000 line at "3" showed Rs 4,00,000 (review of M19). An unread rate
 * is 3% on a sale (the server's default) and nothing on a purchase.
 */
function bookedRate(li: Line, type: "inward" | "outward"): number {
  if (li.gst_tax_rate === null || li.gst_tax_rate === undefined) return type === "inward" ? 0 : 0.03;
  return percentToRate(li.gst_tax_rate, "fraction");
}

/** A line as the server books it, in whole paise (money.ts's aiLine): in floats 1 gold-like line in 60 was a paisa off (R4-4). */
const booked = (li: Pick<Line, "quantity" | "rate"> & Partial<Line>, rate: number) => aiLine(li.quantity ?? 0, li.rate ?? 0, rate);

/** The line's taxable value as the server books it: quantity × rate to the paisa. */
export function bookedTaxable(li: Pick<Line, "quantity" | "rate">): number {
  return booked(li, 0).taxable;
}

/** The tax the server will book on a line, to the paisa, as build_line_items does for AI lines. */
export function bookedTax(li: Line, type: "inward" | "outward"): number {
  return booked(li, bookedRate(li, type)).tax;
}

/** The amount the server will store: taxable and tax, each to the paisa. */
export function bookedAmount(li: Line, type: "inward" | "outward"): number {
  return booked(li, bookedRate(li, type)).amount;
}

/**
 * Whether a bill's booked tax differs from the tax it shows by more than ₹1 (A-01). Read at half its rate, a gold bill
 * booked half its credit. The card then shows the bill's own heads, and "Create All" leaves the bill for a person.
 */
export function taxDiffers(
  ex: { line_items: Line[]; cgst_total?: number | null; sgst_total?: number | null; igst_total?: number | null },
  type: "inward" | "outward",
): boolean {
  const cgst = ex.cgst_total || 0, sgst = ex.sgst_total || 0, igst = ex.igst_total || 0;
  // Within one State CGST and SGST come as a pair, alike: half of it unread, gold at 1.5% looked right (review of
  // P2-G1, M2c).
  if (!igst && (cgst || sgst) && Math.abs(cgst - sgst) > 1) return true;
  const onBill = cgst + sgst + igst;
  const booked = ex.line_items.reduce((s, li) => s + bookedTax(li, type), 0);
  return onBill > 0 && Math.abs(onBill - booked) > 1;
}

/**
 * Whether the total to be stored differs from the bill's own by more than ₹1 (A-06): bill #26's CGST and SGST rows,
 * read as goods, tripled it, and nothing compared it with the total the bill shows. The card then shows the bill's
 * total, and "Create All" leaves the bill for a person.
 */
export function totalDiffers(ex: { line_items: Line[]; total_amount?: number | null }, type: "inward" | "outward"): boolean {
  const onBill = Number(ex.total_amount) || 0;
  const stored = ex.line_items.reduce((s, li) => s + bookedAmount(li, type), 0);
  return onBill > 0 && Math.abs(onBill - stored) > 1;
}

/**
 * Whether the other party's GSTIN, as read, fails its check digit (A-11): a purchase from a misread GSTIN claimed its
 * credit there, and the reader misread the firm's own 4 times in 9. Blank is no GSTIN, not a misread one.
 */
export function gstinMisread(ex: { customer_gst_number?: string | null }): boolean {
  const gstin = (ex.customer_gst_number || "").trim();
  return !!gstin && !validateGstin(gstin).ok;
}

/** What's wrong with a misread GSTIN, in the check's own words, or "" (review of P2-G1, S1). */
export function gstinWarning(ex: { customer_gst_number?: string | null }): string {
  return gstinMisread(ex) ? `${validateGstin(ex.customer_gst_number || "").reason} Check it against the bill.` : "";
}

/** A name as goods are compared: case and spacing aside. */
const goodsKey = (name?: string | null) => (name || "").split(/\s+/).filter(Boolean).join(" ").toLowerCase();

/**
 * What the product list replaced on a line, for its note under it (A-16, board 1): 'Read as "22K Gold Ornaments (916)"
 * with HSN 7113: the list's name and full HSN taken', or "As on the bill". "" when the bill's own words weren't read.
 * `listed`: whether the line's name is one of the list's. A name that isn't is the bill's own short description, and
 * the note says only what was read: "the list's name taken" told the user a line was the list's when it wasn't, the
 * very thing A-16's product counts need (review of P2-G5a, M-12).
 */
export function lineNote(li: { product_name: string; printed_name?: string; hsn_code: string; hsn_as_read?: string },
  listed: boolean): string {
  const printed = (li.printed_name || "").trim();
  const read = (li.hsn_as_read || "").trim();
  const name = !!printed && goodsKey(printed) !== goodsKey(li.product_name);
  const hsn = !!read && read !== (li.hsn_code || "").trim();
  const which = (li.hsn_code || "").trim().startsWith(read) ? "full HSN" : "HSN";
  if (name && hsn) return `Read as "${printed}" with HSN ${read}: the list's ${listed ? "name and " : ""}${which} taken`;
  if (name) return listed ? `Read as "${printed}": the list's name taken` : `Read as "${printed}"`;
  if (hsn) return `Read with HSN ${read}: the list's ${which} taken`;
  return printed ? "As on the bill" : "";
}

/** What a product picked from the list can fill on a line: its unit, GST rate and HSN. */
export type PickFields = { unit: string; gst_tax_rate: number | null; hsn_code: string };

/**
 * A line given a product from the list (A-16): its name, and its unit, GST rate and HSN only where the bill showed none,
 * the HSN also over the bill's in short (7113 of 711319), as the server's match_products takes them. What the bill
 * showed is kept apart from what a pick filled (`picked`), so a later pick replaces only what a pick filled: a second
 * pick kept the first's rate and unit, and gold went in at 0.25% in carats; and it always took the list's HSN, the
 * bill's own different one replaced (review of P2-G5a, M-9, triaged by R4). A field put right by hand since is kept.
 */
export function withProduct<L extends { product_name: string; unit?: string; gst_tax_rate: number | null; hsn_code: string;
  picked?: { before: PickFields; filled: PickFields } }>(
  li: L, product: { name: string; hsn?: string | null; gstRate?: number | null; defaultUnit?: string | null },
): L {
  const now: PickFields = { unit: li.unit || "", gst_tax_rate: li.gst_tax_rate ?? null, hsn_code: li.hsn_code || "" };
  // A field still as the last pick filled it goes back to what the line held before that pick.
  const before = (Object.keys(now) as Array<keyof PickFields>).reduce((was, key) => ({
    ...was, [key]: li.picked && now[key] === li.picked.filled[key] ? li.picked.before[key] : now[key],
  }), now);
  const hsn = (product.hsn || "").trim();
  const filled: PickFields = {
    unit: before.unit || product.defaultUnit || "",
    gst_tax_rate: before.gst_tax_rate ?? (product.gstRate !== null && product.gstRate !== undefined ? percentToRate(product.gstRate) : null),
    hsn_code: hsn && hsn.startsWith(before.hsn_code.trim()) ? hsn : before.hsn_code,
  };
  return { ...li, product_name: product.name, ...filled, picked: { before, filled } };
}

/** A line as Create sends it: without what the card keeps of its picks. */
export function sentLine<L extends { picked?: unknown }>(li: L): Omit<L, "picked"> {
  const { picked: _picked, ...line } = li;
  return line;
}

/**
 * The bill's total as the server stores it (review of P2-G1, S2), with its round-off: a purchase keeps the total it
 * prints when that is within ₹1 of its lines, the difference its round-off (A-40; ai_import's _printed_total); a sale
 * rounds its lines to the rupee (B-42; tax_rules.bill_total). `asShown` when that total is the one the bill prints.
 */
export function storedTotal(
  ex: { line_items: Line[]; total_amount?: number | null },
  type: "inward" | "outward",
): { total: number; roundOff: number; asShown: boolean } {
  const amounts = ex.line_items.map((li) => bookedAmount(li, type));
  const lines = round2(amounts.reduce((s, a) => s + a, 0));
  const printed = round2(Number(ex.total_amount) || 0);
  let total = lines;
  let roundOff = 0;
  if (type === "outward") {
    ({ total, roundOff } = roundedBill(amounts));
  } else if (printed > 0 && Math.abs(printed - lines) <= 1) {
    total = printed;
    roundOff = round2(printed - lines);
  }
  return { total, roundOff, asShown: printed > 0 && Math.abs(total - printed) < 0.005 };
}

/** The tax heads the server books on these lines: each line's tax all IGST, or halved, CGST the half rounded up (split_tax). */
export function taxHeads(lines: Line[], type: "inward" | "outward", igst: boolean): { cgst: number; sgst: number; igst: number } {
  const heads = { cgst: 0, sgst: 0, igst: 0 };
  for (const li of lines) {
    const line = booked(li, bookedRate(li, type));
    if (igst) {
      heads.igst += line.tax;
    } else {
      heads.cgst += line.cgst;
      heads.sgst += line.sgst;
    }
  }
  return { cgst: round2(heads.cgst), sgst: round2(heads.sgst), igst: round2(heads.igst) };
}

/**
 * Whether the server books this bill's tax as IGST (tax_rules.supply_interstate). A sale goes by its place of supply:
 * the one its own heads give, else the one it prints, else where the goods were handed over (create_from_ai's order);
 * a purchase by its supplier's State against the firm's, each by its GSTIN, else its State. Unknown is local. A sale's
 * place worked out as 99 is none, the parties deciding, as the server stores it (the place-99 ruling): checked at the
 * chain's end.
 */
export function booksIgst(
  type: "inward" | "outward",
  ex: { customer_gst_number?: string | null; customer_state_name?: string | null; place_of_supply?: string | null;
    cgst_total?: number | null; sgst_total?: number | null; igst_total?: number | null },
  firm: { gst_number?: string | null; state_name?: string | null },
): boolean {
  const firmCode = stateCodeOf(firm.gst_number, firm.state_name);
  const partyCode = stateCodeOf(ex.customer_gst_number, ex.customer_state_name);
  if (type === "outward") {
    const place = workedOutPlace(
      placeFromHeads([{ cgst: ex.cgst_total || 0, sgst: ex.sgst_total || 0, igst: ex.igst_total || 0 }], firmCode, partyCode)
      || (ex.place_of_supply || "")
      || defaultPlaceOfSupply(ex.customer_gst_number, partyCode, firmCode));
    if (place) return !!firmCode && place !== firmCode;
  }
  return !isIntraState(ex.customer_gst_number, firm.gst_number, ex.customer_state_name, firm.state_name);
}

