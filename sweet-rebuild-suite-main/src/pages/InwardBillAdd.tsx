import { useId, useMemo, useRef, useState, useEffect } from "react";
import { isIntraState } from "@/utils/taxRules";
import { useGstinLookup } from "@/hooks/useGstinLookup";
import GstinStatus from "@/components/GstinStatus";
import { Link, useSearchParams, useNavigate } from "react-router-dom";
import {
  Upload, Loader2, AlertTriangle, Trash2, Plus, ArrowLeft, Save, FileCheck, PenLine, X } from "lucide-react";
import Breadcrumbs from "@/components/Breadcrumbs";
import UnsavedChangesDialog from "@/components/UnsavedChangesDialog";
import { useUnsavedChanges } from "@/hooks/useUnsavedChanges";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { ToastAction } from "@/components/ui/toast";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { useBusinesses } from "@/hooks/useDataStore";
import { useIsMobile } from "@/hooks/use-mobile";
import { useToast } from "@/hooks/use-toast";
import { formatCurrency, formatDate, itemUnits } from "@/utils/mockData";
import { itcCutoff, todayLocal } from "@/utils/localDate";
import { GST_SLABS, aiRateChoice, percentToRate } from "@/utils/gstRate";
import { formatMoney, formatRoundOff, isRounding, purchaseLine, round2 } from "@/utils/money";
import { hasGstin } from "@/utils/gstin";
import { typedNumber } from "@/utils/invoiceDraft";
import { cn, pluralize } from "@/utils/utils";
import { newIntentKey } from "@/utils/intentKey";
import { fyOf } from "@/utils/pdfFileName";
import { keyBeside, linesDiffer, type BillLine } from "@/utils/billIntent";
import {
  extractInwardBill, createInwardBill, extractInwardCapture, getCapture,
  type ExtractResult, type InwardBillOnFile, type InwardBillSaved, type InwardCaptureRow,
} from "@/hooks/useInwardBills";

interface FormLine {
  product_name: string;
  hsn_code: string;
  quantity: string;
  rate: string;
  // The slab picked, as a percent ("0.25", "3"). "" until someone picks: the
  // rate is the line's input credit, and the 3% this used to default to booked
  // diamonds at twelve times their ITC.
  gst_percent: string;
  unit: string;
}

const emptyLine: FormLine = {
  product_name: "", hsn_code: "", quantity: "", rate: "", gst_percent: "", unit: "gms",
};

/** The most the server takes (inward_bills' 20 MB), and what a file past it is told, here and at nginx's 413 (R2-S5). */
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const TOO_BIG = "This file is too big: the most is 20 MB.";

/** A line's Unit choices: the bill form's units, and a unit read off a photo that they haven't, as AI import offers. */
const unitOptions = (unit: string): string[] => (unit && !itemUnits.includes(unit as never) ? [unit, ...itemUnits] : itemUnits);

/** The Payment box's choices, as the server keeps a bill's payment mode. */
const PAYMENT_MODES = ["bank", "cash", "credit", "mixed"];

export default function InwardBillAdd() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const isMobile = useIsMobile();
  const { items: businesses } = useBusinesses();

  const [searchParams] = useSearchParams();
  const captureId = searchParams.get("capture") || "";
  const [capture, setCapture] = useState<InwardCaptureRow | null>(null);

  const [business, setBusiness] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);

  const [supplierName, setSupplierName] = useState("");
  const [supplierGstin, setSupplierGstin] = useState("");
  const [supplierAddress, setSupplierAddress] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [paymentMode, setPaymentMode] = useState("");
  // Whether Payment holds a mode picked by hand: a read's mode is the read's, replaced by the next (re-check RC2-3).
  const paymentByHand = useRef(false);
  const [lines, setLines] = useState<FormLine[]>([{ ...emptyLine }]);

  const [warnings, setWarnings] = useState<ExtractResult["warnings"]>({
    gstin_mismatch: false, duplicate: false, extraction_failed: false,
  });
  const [ackMismatch, setAckMismatch] = useState(false);
  // One key for the purchase being typed, made when the page opens and sent with every Save of it (the re-walk's RW-3;
  // contract §7): a Save whose answer was lost (a proxy's 502 page), saved again, is answered with the purchase on file,
  // not booked twice. In memory only, as W-6 keeps nothing on the device: a refresh is a new purchase, met by the
  // duplicate's refusal naming the bill on file. Never changed on an error; the page leaves once it is on file.
  const intentKey = useRef<string | null>(null);
  if (intentKey.current === null) intentKey.current = newIntentKey();
  // A duplicate warning, a refusal's or a read's, and the firm, supplier, number and date it was shown for (RW-5): any of
  // them changed, it is gone, and the next Save is checked again. Derived from the fields: an effect clearing it on a
  // change would clear a read's own warning as the read fills them.
  const [duplicate, setDuplicate] = useState<{ fields: string; detail?: string; existing?: InwardBillOnFile } | null>(null);
  const fields = fieldsOf(business, supplierName, supplierGstin, invoiceNumber, invoiceDate);
  const shownDuplicate = duplicate?.fields === fields ? duplicate : null;
  // The supplier's printed total (board 5, I5): the read's figure, the box as typed, and whether the box is as read.
  const [readTotal, setReadTotal] = useState<number | null>(null);
  const [printedTyped, setPrintedTyped] = useState("");
  const [asRead, setAsRead] = useState(false);
  const printedField = useId();
  const printedHelp = useId();

  // A purchase typed or read onto the form, the firm and a capture's own hint aside: the tab bar, Back, Cancel or a
  // refresh dropped it without a word (walkthrough W-6). Any way off asks first, as every other form does (B-03), and
  // nothing is kept on the device: a device copy outliving its save is W-1's double booking. Saved, leave().
  const dirty = !!(supplierGstin || supplierAddress || invoiceNumber || invoiceDate || paymentMode || printedTyped)
    || supplierName !== (capture?.supplier_hint || "")
    || lines.some((l) => (Object.keys(emptyLine) as (keyof FormLine)[]).some((k) => l[k] !== emptyLine[k]));
  const { blocker, leave } = useUnsavedChanges(dirty);

  // The failed-read toast, while it stands, and whether the page does: the toast outlived the page and a later good
  // read, and its "Read again" then spent a paid read whose answer went nowhere (R2-M2).
  const failure = useRef<{ dismiss: () => void } | null>(null);
  // A Save's words that stay until closed or the next Save (the re-check's RWC-1): no answer or a lost one (RW-3). Said
  // on the page, just above the Save button they name: a toast sat over that button on a laptop (the final check's
  // CK-3; the root fix's review, RF-6).
  const [unheard, setUnheard] = useState<Said | null>(null);
  // The bill on file under `key`, from this page's earlier Save, as a later Save under that key was answered with it
  // (`already_booked`) while the form held what it doesn't (CHECK-2's DR2-7; CHECK-3's C3-2). Its words are worked out
  // from it and the form as it stands, on each change (the review's C3R-3): `box`, below the totals.
  const [onFile, setOnFile] = useState<{ key: string; bill: InwardBillSaved } | null>(null);
  // The first Save sent under the form's key, the one a bill on file under it was made from: what it sent, so a field
  // left out of the comparison and typed since is said not to be kept (C3R-5).
  const firstSent = useRef<{ key: string; body: InwardBody } | null>(null);
  // "Save as another purchase" chosen: the bill on file it goes beside, said above Save until the next Save (C3R-6).
  const [beside, setBeside] = useState<string | null>(null);
  const mounted = useRef(true);
  const clearFailure = () => {
    failure.current?.dismiss();
    failure.current = null;
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearFailure();
    };
  }, []);

  const firm = useMemo(() => businesses.find((b) => String(b.id) === business), [businesses, business]);
  const firmGstin = firm?.gst_number || "";
  // Same rule as billing/tax_rules.py, so this preview and the saved bill agree.
  const gstinState = useGstinLookup(supplierGstin);
  useEffect(() => {
    if (gstinState.status !== "done" || !gstinState.data.valid) return;
    const d = gstinState.data;
    // Autofill only what's still empty — AI extraction may have filled these.
    if (!supplierName && (d.trade_name || d.legal_name)) setSupplierName(d.trade_name || d.legal_name || "");
    if (!supplierAddress && d.address) setSupplierAddress(d.address);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gstinState]);

  // A bill without the supplier's GSTIN carries no input tax credit (C1b),
  // so until one is entered every line is 0%. The line keeps its own pick for
  // when a GSTIN arrives.
  const registered = hasGstin(supplierGstin);
  // "URP" is no state code: the server drops placeholders before deciding the
  // head, so the preview does too.
  // The firm's state name too, as the server reads it (M16).
  const intra = isIntraState(registered ? supplierGstin : "", firmGstin, "", firm?.state_name);
  const lineRate = (l: FormLine) => (registered ? l.gst_percent : "0");
  // Past Sec 16(4)'s cutoff a credit not claimed by then is lost: the form says so and saves anyway, as the credit
  // may have been claimed in time (C-35). The cutoff day itself can still be claimed. A supplier with no GSTIN gives
  // no credit to lose (review of G8, M8).
  const cutoff = itcCutoff(invoiceDate);
  const pastCutoff = registered && !!cutoff && cutoff < todayLocal();
  const cutoffNote = useId();
  const dateField = useId();

  // Each line as the server books it, each head to the paisa: summed as floats, five lines of Rs 1,000.30 at 3% said
  // Rs 5,151.55 for a bill the server stores at Rs 5,151.50 (review of G8, I5).
  const computed = useMemo(() => {
    // As typed: the server books quantity x rate from the text, to every decimal (re-review of G8, N1).
    const booked = lines.map((l) => purchaseLine(worked(l.quantity), worked(l.rate), percentToRate(lineRate(l)), intra));
    const sum = (key: "taxable" | "cgst" | "sgst" | "igst" | "amount") => round2(booked.reduce((s, b) => s + b[key], 0));
    return { taxable: sum("taxable"), cgst: sum("cgst"), sgst: sum("sgst"), igst: sum("igst"), total: sum("amount") };
  }, [lines, intra, registered]);

  // The total as printed on the bill, its rounding the bill's round-off (board 5, I5). As read, the read's total while
  // it is within the server's rupee of the lines; past it the box stays blank and says what the bill shows, as AI import
  // keeps the lines' total then (A-40). Typed, as typed: past the rupee the server refuses it in its own words (C-34).
  const readFits = readTotal !== null && isRounding(round2(readTotal - computed.total));
  const printedText = asRead ? (readFits ? figureText(readTotal) : "") : printedTyped;
  const printedSent = printedText.replace(/[\s,₹]/g, "");
  const printedFigure = /^(\d+\.?\d*|\.\d+)$/.test(printedSent) ? Number(printedSent) : null;
  const roundOff = printedFigure === null ? null : round2(printedFigure - computed.total);
  const savedTotal = !printedSent ? computed.total : roundOff !== null && isRounding(roundOff) ? printedFigure : null;
  // The bill on file's words while the form's key is still the one it is under, from the form as it stands (C3R-3):
  // none once the form holds all it does, and Save is on again, its answer "Already saved". Save is off while they
  // stand, as it would only be answered with that bill again; with no Close, so Save being off is never unexplained.
  const box = onFile && onFile.key === intentKey.current
    ? onFileBox(onFile.bill, inwardBody({ business, supplierName, supplierGstin, supplierAddress, invoiceNumber,
      invoiceDate, paymentMode, printedSent, lines, registered, override: !!shownDuplicate, key: onFile.key, file, captureId }))
    : null;
  const heldBack = !!box;
  const shown = box ?? unheard;
  const readGap = readTotal === null ? 0 : round2(readTotal - computed.total);
  const readOff = !printedSent && readTotal !== null && !readFits
    ? `The bill shows ${formatMoney(readTotal)}, ${formatMoney(Math.abs(readGap))} ${readGap > 0
      ? "more than its lines: a TCS line, or a weight or rate misread?" : "less than its lines: a weight or rate misread?"}`
    : null;

  // Converting a phone capture: pull the stored photo through the same AI
  // extract the upload path uses, and carry capture_id into the save so the
  // photo rides onto the invoice and the capture leaves the inbox.
  useEffect(() => {
    if (!captureId) return;
    let alive = true;
    (async () => {
      try {
        const cap = await getCapture(captureId);
        if (!alive) return;
        setCapture(cap);
        if (cap.business) setBusiness(String(cap.business));
        if (cap.supplier_hint) setSupplierName(cap.supplier_hint);
        // Named, so a failed read can be tried again from its message (A-29).
        const readCapture = async () => {
          clearFailure();
          setExtracting(true);
          try {
            const res = await extractInwardCapture(captureId, cap.business ? String(cap.business) : "");
            if (!alive) return;
            applyExtract(res, { firm: cap.business ? String(cap.business) : "", hint: cap.supplier_hint }, () => void readCapture());
            if (cap.supplier_hint && !res.supplier.name) setSupplierName(cap.supplier_hint);
          } catch (e) {
            // Left meanwhile: nothing to say it to (G5c's concern 3).
            if (!alive) return;
            // The form opens for typing all the same; the capture's card says its photo attaches on save.
            setReady(true);
            readFailed(failureOf(e), () => void readCapture());
          } finally {
            if (alive) setExtracting(false);
          }
        };
        await readCapture();
      } catch {
        toast({ title: "Capture not found", variant: "destructive" });
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captureId]);

  // `readFor`: the firm the read was asked for, and a capture's hint, the name the form takes when the read has none.
  function applyExtract(res: ExtractResult, readFor: { firm: string; hint?: string }, readAgain?: () => void) {
    setSupplierName(res.supplier.name || "");
    setSupplierGstin((res.supplier.gstin || "").toUpperCase());
    setSupplierAddress(res.supplier.address || "");
    setInvoiceNumber(res.invoice_number || "");
    setInvoiceDate(normalizeDate(res.invoice_date));
    // How it was paid, as read: a bill with "Cash" circled was saved "Not recorded" here and booked cash through AI
    // import (R2-I2, A-30's twin). As the rest of the form, a read's mode is the bill's: blank when it marks none, or
    // one the box doesn't offer; a second photo's credit bill kept the first's "Cash" (re-check RC2-3). One picked by
    // hand stays.
    if (!paymentByHand.current) setPaymentMode(PAYMENT_MODES.includes(res.payment_mode || "") ? res.payment_mode! : "");
    setLines(
      res.line_items.length
        ? res.line_items.map((li) => ({
            product_name: li.product_name || "",
            hsn_code: li.hsn_code || "",
            quantity: li.quantity ? String(li.quantity) : "",
            rate: li.rate ? String(li.rate) : "",
            gst_percent: aiRateChoice(li.gst_tax_rate),
            // As read, or its product's: every line read went in grams (A-15).
            unit: li.unit || "gms",
          }))
        : [{ ...emptyLine }],
    );
    // The bill's printed total as read, the box as read again (board 5, I5).
    setReadTotal(res.total_amount ?? null);
    setAsRead(true);
    setPrintedTyped("");
    setWarnings(res.warnings);
    // The read's duplicate warning is for what it read (RW-5), as the form now holds it.
    setDuplicate(res.warnings.duplicate ? { fields: fieldsOf(readFor.firm, res.supplier.name || readFor.hint || "",
      (res.supplier.gstin || "").toUpperCase(), res.invoice_number || "", normalizeDate(res.invoice_date)) } : null);
    setAckMismatch(false);
    setReady(true);
    // "Read again" only when trying again can help: not for reads used up for the day (review of P2-G4, S-5).
    if (res.warnings.extraction_failed) readFailed({ reason: res.reason, retry: res.retry !== false }, readAgain);
  }

  // Every failed read says one thing, board 5's: why, and a way to try again. "Try again in a minute" and "type it in"
  // read the same (A-29), and a refused upload or a capture that couldn't be read had words of their own.
  function readFailed({ reason, retry, byHand = true }: ReadFailure, readAgain?: () => void) {
    const why = reason || "The bill couldn't be read.";
    // Never for a page that's gone (R2-M2).
    const again = retry && readAgain ? () => { if (mounted.current) readAgain(); } : undefined;
    // What to do next, unless the reason says it already: "…fill it in by hand. Fill the details in by hand…" (review
    // of P2-G4, S-5); none for a viewer, who can't record the bill either. ponytail: read off the reason's words; a
    // flag beside the reason could say it instead.
    const next = !byHand || /by hand/i.test(why) ? ""
      : again ? " Fill the details in by hand, or read it again." : " Fill the details in by hand.";
    clearFailure();
    failure.current = toast({
      title: "Couldn't read this bill",
      description: `${why}${next}`,
      ...(again ? { action: <ToastAction altText="Read again" onClick={again}>Read again</ToastAction> } : {}),
      // Until it is used or closed: gone after the toasts' 5 seconds, it took "Read again" with it, while the reason
      // said to try again in a minute (review of P2-G4, I-2).
      duration: Infinity,
    });
  }

  async function handleFile(f: File | null) {
    setFile(f);
    if (!f) return;
    if (!business) {
      toast({ title: "Pick a firm first", description: "Choose which firm is buying, then upload.", variant: "destructive" });
      return;
    }
    // A read under way or done says for itself whether this one failed (R2-M2).
    clearFailure();
    // Refused before it's uploaded whole: the server refuses it, and past 25 MB nginx did, read as "couldn't be read".
    if (f.size > MAX_FILE_BYTES) {
      // Nor sent on Save.
      setFile(null);
      readFailed({ reason: TOO_BIG, retry: false });
      return;
    }
    setExtracting(true);
    try {
      const res = await extractInwardBill(f, business);
      if (!mounted.current) return;
      // A read keeps the key, whatever it reads (the review's C3R-1). A new key here took the bill's own photo, read "P-15"
      // where "15" was typed, as another bill, and its Save booked the purchase twice under "Save again is safe". Before
      // any Save nothing is under the key, so a new one changed nothing; after one, the next Save meets the bill on file
      // under it, and the page asks: that bill corrected, or another bill's photo (RWC-1), "Save as another purchase".
      applyExtract(res, { firm: business }, () => void handleFile(f));
      return;
    } catch (e) {
      if (mounted.current) readFailed(failureOf(e), () => void handleFile(f));
      return;
    } finally {
      setExtracting(false);
    }
  }

  function setLine(i: number, patch: Partial<FormLine>) {
    setLines((ls) => ls.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  }

  // What of this Save's record (inwardBody) the purchase on file doesn't hold, none when it holds it all (CHECK-2's
  // DR2-7; CHECK-3's C3-1): each field it sends, compared or left out as INWARD_FIELDS says, as the server keeps it, so a
  // purchase saved again as typed holds. The firm; the supplier by GSTIN when the form has one, as the server finds it
  // and keeps that record's name, else by name; the number, date and payment; the total to the paisa; and the lines as a
  // set (billIntent's linesDiffer: each line's product, HSN, unit, quantity, rate and GST rate), each line as the inward
  // create keeps it (asKept). A field either side lacks isn't shown to match, so it differs. Each named as the words say
  // it ("date, 21-10-2026,"), and the lines in linesDiffer's words (the review's CF-4).
  function differsFromForm(bill: InwardBillSaved, body: InwardBody): Differs {
    const paise = (n: unknown) => Math.round(Number(n) * 100);
    const spaceless = (s: string | null | undefined) => (s || "").replace(/\s/g, "").toUpperCase();
    // Blank is "not recorded", as the server keeps it (normalize_payment_mode); one the answer lacks isn't known.
    const mode = (m: string | null | undefined) => (m === undefined ? undefined : (m ?? "").trim().toLowerCase());
    const byGstin = hasGstin(body.supplier_gstin);
    // The total the server keeps for this Save: the printed one to its 3 places, else the lines'. A printed one past the
    // rupee from the lines is set against the bill's total all the same (C3R-4): the bill may hold it, and the lines are
    // what differ then. One that isn't a figure can't be.
    const total = body.bill_total === undefined ? savedTotal : printedFigure === null ? null : Number(places3(body.bill_total));
    const differs: Record<Difference, boolean> = {
      firm: String(bill.business) !== body.business_id,
      supplier: byGstin ? spaceless(bill.supplier?.gst_number) !== spaceless(body.supplier_gstin)
        : (bill.supplier?.name ?? "").trim() !== body.supplier_name.trim(),
      number: bill.invoice_number !== body.invoice_number.trim(),
      date: bill.invoice_date !== body.invoice_date.trim(),
      payment: mode(bill.payment_mode) === undefined || mode(bill.payment_mode) !== mode(body.payment_mode),
      total: total === null || paise(bill.total_amount) !== paise(total),
    };
    const named: Record<Difference, string> = {
      firm: `firm, ${firm?.name || "the one picked"},`,
      supplier: byGstin ? `supplier's GSTIN, ${body.supplier_gstin.trim()},` : `supplier, ${body.supplier_name.trim() || "none"},`,
      number: `number, ${body.invoice_number.trim()},`,
      date: `date, ${dayWords(body.invoice_date.trim())},`,
      payment: `payment, ${PAYMENT_WORDS[mode(body.payment_mode)!] ?? body.payment_mode.trim()},`,
      // A printed total past the rupee saves as nothing: the total as printed is what the form holds then.
      total: savedTotal !== null && total !== null ? `total, ${formatMoney(total)},`
        : `total as printed, ${printedFigure !== null ? formatMoney(printedFigure) : printedText.trim()},`,
    };
    // A field sent that is neither compared nor left out: never taken as held.
    const unknown = Object.keys(body).filter((k) => !(k in INWARD_FIELDS)).map((k) => `${k}, not compared,`);
    const theirs = Array.isArray(bill.line_items) ? bill.line_items.map((l): BillLine => ({ ...l })) : undefined;
    return {
      named: [...unknown, ...DIFFERENCES.filter((d) => differs[d]).map((d) => named[d])],
      lines: linesDiffer(theirs, body.lines.map(asKept)),
    };
  }

  // "This form's date, 21-10-2026, isn't on it.", or several in one sentence: "This form's date, 21-10-2026, its total,
  // ₹78,516.90, and its lines aren't on it: the line's rate (₹7,622.00 on file, ₹7,623.00 here)." Each as the form
  // holds it; the lines last, and what of them differs in linesDiffer's words.
  function notOnItWords({ named, lines: ofLines }: Differs): string {
    const all = ofLines.length ? [...named, "lines"] : named;
    const parts = all.map((d, i) => `${i === 0 ? "This form's" : i === all.length - 1 ? "and its" : "its"} ${d}`);
    return `${parts.join(" ")} ${all.length > 1 || ofLines.length ? "aren't" : "isn't"} on it`
      + `${ofLines.length ? `: ${ofLines.join("; ")}` : ""}.`;
  }

  // The words for the bill on file under the form's key, from the form as it stands (C3R-3), or null when it holds all
  // the form does. Another number, supplier or financial year than the bill on file's is most likely that purchase
  // corrected, or another bill's photo read over it (CHECK-3's C3-2; RWC-1): not known, so asked, both named and what
  // differs, that bill the main way, another purchase the lesser (`another`, the bill on file's number). The same
  // supplier bill is never another purchase (W-2): it is corrected on the bill (DR2-7). `open`: the bill in a new tab,
  // as leaving for it would lose the typing these words keep (the page keeps no copy, W-6).
  function onFileBox(bill: InwardBillSaved, body: InwardBody): Said | null {
    const differs = differsFromForm(bill, body);
    if (!differs.named.length && !differs.lines.length) return null;
    const onFileWords = `Bill #${bill.invoice_number} of ${dayWords(bill.invoice_date)} from `
      + `${bill.supplier?.name || "its supplier"} is on file from this page's earlier Save: ${formatMoney(Number(bill.total_amount))}.`;
    const open = `/billing/inward-bills/${bill.id}`;
    if (anotherBill(billIdOf(bill), { gstin: body.supplier_gstin, name: body.supplier_name, number: body.invoice_number,
      date: body.invoice_date })) {
      const supplier = body.supplier_name.trim() || body.supplier_gstin.trim() || "no supplier";
      return {
        title: "Is this the bill on file, corrected?", open, another: bill.invoice_number,
        words: `${onFileWords} This form holds bill #${body.invoice_number.trim()} of ${dayWords(body.invoice_date.trim())} `
          + `from ${supplier}${savedTotal !== null ? `, ${formatMoney(savedTotal)}` : ""}, which isn't saved. `
          + `${notOnItWords(differs)} If it is that purchase corrected, open that bill and make the change there.`,
      };
    }
    return {
      title: "Already saved, without the change", open,
      words: [onFileWords, notOnItWords(differs), "Open the bill to make the change there.", notKeptWords(bill, body)]
        .filter(Boolean).join(" "),
    };
  }

  // What a Save sends that the bill on file doesn't keep and a bill's page can't take, said with "Already saved" but not
  // holding the page (C3R-5): a photo, the bill having none (its answer's has_file), and a supplier's address filled in
  // since the first Save under this key (by a read or the GSTIN's look-up), which the server keeps only on a supplier it
  // adds.
  function notKeptWords(bill: InwardBillSaved, body: InwardBody): string {
    const first = firstSent.current?.key === body.intent_key ? firstSent.current.body : undefined;
    return [
      body.file && bill.has_file === false
        ? first?.file ? "The photo isn't kept with it." : "The photo picked since isn't kept with it." : "",
      first && first.supplier_address.trim() !== body.supplier_address.trim()
        ? "The supplier's address filled in since isn't kept with it: a supplier's address is changed in Customers." : "",
    ].filter(Boolean).join(" ");
  }

  // "It is another purchase" (C3-2's lesser way): a key beside this one, as the bill form's "Save as a new bill" takes
  // (keyBeside), the typing kept. The words go and Save is on, said to book the form beside that bill (C3R-6).
  const saveAsAnother = (number: string) => {
    intentKey.current = keyBeside(intentKey.current!);
    setBeside(number);
  };

  async function save(override = false) {
    if (!business || !invoiceNumber || !invoiceDate) {
      toast({ title: "Missing details", description: "Firm, invoice number and date are required.", variant: "destructive" });
      return;
    }
    if (warnings.gstin_mismatch && !ackMismatch) {
      toast({ title: "GSTIN doesn't match this firm", description: "Tick 'Record anyway' to save a bill not addressed to your firm's GSTIN.", variant: "destructive" });
      return;
    }
    const unrated = lines.flatMap((l, i) => (lineRate(l) ? [] : [i + 1]));
    if (unrated.length) {
      toast({ title: "Pick the GST rate", description: `Line ${unrated.join(", ")} has no GST rate. Choose 0% if the bill charges no GST.`, variant: "destructive" });
      return;
    }
    // A quantity of -1 was booked with negative tax, cutting the credit, and a 0 as a ₹0 line (walkthrough W-12); so
    // was 0.0004, kept as 0.000 beside its money: the line keeps 3 decimals (WK-6). The server refuses them in the
    // same words (tax_rules.no_quantity). One that isn't a figure is left to the server's own words.
    const noQuantity = lines.flatMap((l, i) => (Number(sent(l.quantity) || "0") * 1000 <= 0.5 ? [i + 1] : []));
    if (noQuantity.length) {
      toast({ title: "Check the quantity", description: `Line ${noQuantity.join(", ")}: the quantity must be more than 0.`, variant: "destructive" });
      return;
    }
    // A negative rate gave negative tax, as the quantity did (W-12's twin); a rate of 0 is a free item, no tax.
    const belowZero = lines.flatMap((l, i) => (Number(sent(l.rate) || "0") < 0 ? [i + 1] : []));
    if (belowZero.length) {
      toast({ title: "Check the rate", description: `Line ${belowZero.join(", ")}: the rate can't be less than 0.`, variant: "destructive" });
      return;
    }
    setSaving(true);
    setUnheard(null);
    setBeside(null);
    // The key this Save went with: the answer is for it, whatever the form's key is by then.
    const key = intentKey.current!;
    const body = inwardBody({
      business, supplierName, supplierGstin, supplierAddress, invoiceNumber, invoiceDate, paymentMode, printedSent,
      lines, registered, override, key, file, captureId,
    });
    // The first Save under this key that may have booked: what a bill on file under it was sent (C3R-5).
    if (firstSent.current?.key !== key) firstSent.current = { key, body };
    try {
      const bill = await createInwardBill(formDataOf(body));
      if (bill.already_booked) {
        // Saved by an earlier Save of this purchase, whose answer was lost: nothing was booked now. The server keeps it
        // as first sent, so a change made since isn't on it.
        const changed = onFileBox(bill, body) !== null;
        if (changed && mounted.current) {
          // The page stays with the change, which leaving for the bill dropped (CHECK-2's DR2-7), and no new key: Save
          // is off for this key while the form holds what the bill doesn't. Said on the page, by the button it names
          // (the root fix's review, RF-6), and worked out afresh as the form changes (C3R-3).
          setOnFile({ key, bill });
          return;
        }
        // The bill on file opens; once the page is gone, a toast says the change isn't on it, as nothing is left to stay.
        // What it can't keep is said with it (C3R-5), as long as it takes to read.
        const words = bill.detail || `#${bill.invoice_number} was saved before. Nothing was saved twice.`;
        const notKept = notKeptWords(bill, body);
        toast(changed
          ? { title: "Already saved", description: `${words} ${CHANGE_NOT_ON_IT}`, duration: Infinity }
          : notKept ? { title: "Already saved", description: `${words} ${notKept}`, duration: Infinity }
          : { title: "Already saved", description: words });
      } else toast({ title: "Inward bill saved", description: `#${bill.invoice_number} recorded.` });
      leave(`/billing/inward-bills/${bill.id}`);
    } catch (e: any) {
      const status: number | undefined = e?.response?.status;
      // A refusal: the server found nothing under the key, so a later Save under it is the first that may book.
      if (status && status < 500 && firstSent.current?.key === key) firstSent.current = null;
      if (status === 409) {
        // For the fields sent, as this Save's render held them (RW-5), naming the bill on file where the server does (RW-3).
        const refusal = e.response.data && typeof e.response.data === "object" ? e.response.data : {};
        setDuplicate({ fields, detail: refusal.detail, existing: refusal.existing });
        // Said in the page's own box, by the number, with Record anyway on the button: a toast sat over it (RF-6).
      } else if (!status || status >= 500) {
        // No answer, or the server's or its proxy's own failure (RW-3: a 502 page after the purchase was booked): it may
        // be on file. Not "check the fields": under the same key, Save again is safe.
        // Until closed: the person moving on to the next bill still has it (RWC-1). On the page, by the button (CK-3);
        // once the page is left, in a toast, as there is no button to sit over (RF-6).
        const title = status ? `The server's answer was lost (${status})` : "No answer from the server";
        if (mounted.current) setUnheard({ title, words: MAY_BE_SAVED });
        else toast({ title, description: MAY_BE_SAVED, duration: Infinity });
      } else {
        toast({ title: "Could not save", description: e?.response?.data?.detail || e?.response?.data?.error || "Please check the fields.", variant: "destructive" });
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    // The page margin every other page has (UX6). A bill is typed here without
    // a <form>, so the letter shortcuts are off (review of D-20). As wide as a
    // laptop's line needs: in 896 px its product box cut "Gold Ornaments 22K
    // Hallmarked" at 1280 px (D-08).
    // data-unsaved (review R2-2, W-10): a session that ends here on a read says the purchase typed wasn't saved, as the
    // other forms do; only a stopped Save said so.
    <div data-shortcuts="off" data-unsaved={dirty || undefined} className={cn("space-y-5 max-w-6xl", isMobile ? "p-4 pb-24" : "p-6 lg:p-8")}>
      <Breadcrumbs items={[{ label: "Inward Bills", href: "/billing/inward-bills" }, { label: "Add" }]} />
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon" onClick={() => navigate("/billing/inward-bills")}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <h1 className="text-xl font-semibold">Add Inward Bill</h1>
      </div>

      {/* Step 1: firm + file */}
      <div className="rounded-lg border bg-card p-4 space-y-4">
        {/* One column on a phone, which a long line can't widen: the implicit column grew to the capture's note, and
            the form ran off the screen (C-26). */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 [&>*]:min-w-0">
          <div className="space-y-1.5">
            <Label>Buying firm</Label>
            <Select value={business} onValueChange={setBusiness}>
              <SelectTrigger><SelectValue placeholder="Which firm is buying?" /></SelectTrigger>
              <SelectContent>
                {businesses.map((b) => (
                  <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            {capture && (
              <div className="flex items-center gap-3 rounded-xl border border-border/50 bg-secondary/20 p-2.5">
                <a href={capture.image_url} target="_blank" rel="noreferrer" title="Open the captured photo">
                  <img src={capture.image_url} alt="Captured bill" className="w-14 h-14 rounded-lg object-cover border border-border/50" />
                </a>
                <div className="min-w-0 text-[12px]">
                  <p className="font-medium">Converting capture #{capture.id}</p>
                  <p className="text-muted-foreground truncate" title={capture.note || undefined}>
                    {capture.supplier_hint || "No supplier hint"}{capture.note ? ` · ${capture.note}` : ""} — the photo attaches to this bill on save.
                  </p>
                </div>
              </div>
            )}
            <Label>Bill file (PDF / image / HEIC)</Label>
            <label className="flex items-center gap-2 border rounded-md px-3 h-10 cursor-pointer hover:bg-accent text-sm">
              {extracting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
              <span className="truncate text-muted-foreground">{file ? file.name : "Choose a file…"}</span>
              <input
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/heic,image/heif,image/webp"
                className="hidden"
                // Emptied after each pick, as AI import's is (A-35): a box still holding the file sends no change when
                // the same photo is picked again (review of P2-G4, I-2). Off while a read is under way: picked again
                // then, a photo was read twice, the later answer winning (R2-M3).
                disabled={extracting}
                onChange={(e) => { void handleFile(e.target.files?.[0] || null); e.target.value = ""; }}
              />
            </label>
          </div>
        </div>
        {/* Manual path: setReady only ever fired inside the file handler, so a
            user recording a bill WITHOUT a file (paper in hand, no photo) hit a
            dead end after picking the firm — found by the money-path E2E. */}
        {!ready && (
          <button
            type="button"
            disabled={!business || extracting}
            onClick={() => setReady(true)}
            className="mt-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground disabled:opacity-50 underline underline-offset-4"
          >
            <PenLine className="h-3.5 w-3.5" /> Enter details manually
          </button>
        )}
      </div>

      {ready && (
        <>
          {/* Warnings */}
          {warnings.gstin_mismatch && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm flex gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <div className="font-medium">Not addressed to this firm's GSTIN</div>
                <div className="text-muted-foreground">This bill's buyer GSTIN doesn't match {firmGstin || "the selected firm"}. It won't reconcile as this firm's input credit.</div>
                <label className="mt-1.5 flex items-center gap-2">
                  <input type="checkbox" checked={ackMismatch} onChange={(e) => setAckMismatch(e.target.checked)} />
                  Record anyway
                </label>
              </div>
            </div>
          )}
          {shownDuplicate && (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm flex gap-2">
              <AlertTriangle className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
              <div className="space-y-1">
                {/* Its heading, which the toast said before it went (the root fix's review, RF-6). */}
                <p className="font-semibold">Possible duplicate</p>
                {shownDuplicate.existing ? (
                  // The refusal's bill on file, named in full, and a way to it inside the app, so the typing isn't left
                  // without the question (RW-3; W-6).
                  <div>
                    <div>{shownDuplicate.detail || "An inward bill with this number already exists for this firm."} Saving will record a second copy.</div>
                    <div className="mt-1 text-muted-foreground">
                      On file: bill {shownDuplicate.existing.invoice_number} of {dayWords(shownDuplicate.existing.invoice_date)} from{" "}
                      {shownDuplicate.existing.supplier}, {formatMoney(Number(shownDuplicate.existing.total_amount))}.{" "}
                      <Link to={`/billing/inward-bills/${shownDuplicate.existing.id}`} className="font-medium text-foreground underline underline-offset-4">Open</Link>
                    </div>
                  </div>
                ) : (
                  <span>An inward bill with this number already exists for this firm. Saving will record a second copy.</span>
                )}
              </div>
            </div>
          )}

          {/* Step 2: verify form */}
          <div className="rounded-lg border bg-card p-4 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 [&>*]:min-w-0">
              <Field label="Supplier name" value={supplierName} onChange={setSupplierName} />
              <div>
                <Field label="Supplier GSTIN" value={supplierGstin} onChange={(v) => setSupplierGstin(v.toUpperCase())} />
                <GstinStatus state={gstinState} />
              </div>
              <Field label="Invoice #" value={invoiceNumber} onChange={setInvoiceNumber} />
              <div className="space-y-1.5">
                {/* Named, and the note in a live region there before it, so a screen reader in the date hears it arrive
                    (re-review of G8, N5). */}
                <Label htmlFor={dateField}>Invoice date</Label>
                <Input id={dateField} type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} className={cn(pastCutoff && "border-warning")}
                  aria-describedby={pastCutoff ? cutoffNote : undefined} />
                <div aria-live="polite">
                  {pastCutoff && (
                    // The theme's warning colour: raw amber at 11px was about 2.1:1 in the light theme (review of G8, M8).
                    <p id={cutoffNote} role="note" aria-label="Past the ITC cutoff" className="text-[11px] text-warning flex items-start gap-1">
                      <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                      <span>
                        <span className="font-medium">Past the ITC cutoff.</span> A bill dated {formatDate(invoiceDate)} could have its credit
                        claimed until {formatDate(cutoff)}, or the annual return for its year if that was filed sooner (Sec 16(4)). It
                        still saves: a credit claimed in time stays good.
                      </span>
                    </p>
                  )}
                </div>
                <div className="mt-3 space-y-1.5">
                  <label className="text-[11px] font-semibold text-foreground uppercase tracking-wider">Payment</label>
                  <select value={paymentMode} className="premium-select w-full"
                    onChange={(e) => { setPaymentMode(e.target.value); paymentByHand.current = !!e.target.value; }}>
                    <option value="">— Not recorded</option>
                    <option value="bank">Bank</option>
                    <option value="cash">Cash</option>
                    <option value="credit">Credit (udhaar)</option>
                    <option value="mixed">Mixed</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between">
              <Label>Line items</Label>
              <Badge variant="outline">{intra ? "Intra-state · CGST + SGST" : "Inter-state · IGST"}</Badge>
            </div>
            {/* On a tablet each line is two rows, so lines sit further apart than a line's own rows (stage B). */}
            <div className="space-y-2 sm:space-y-4 lg:space-y-2">
              {/* One card per line on phones. The 5-column desktop grid squeezed
                  HSN, Qty and Rate into ~45px boxes with clipped placeholders —
                  unusable for typing a rate like 7186.75 on a handset. On a
                  tablet the product takes its own row, the numbers under it; from
                  lg one row, the product taking what the numbers leave (D-08). */}
              {lines.map((l, i) => (
                <div
                  key={i}
                  className="rounded-xl border p-3 space-y-2 sm:border-0 sm:p-0 sm:space-y-0 sm:grid sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1.1fr)_minmax(0,1.3fr)_auto] lg:grid-cols-[minmax(0,1fr)_5.5rem_6rem_5rem_6.5rem_5.5rem_7rem_auto] sm:gap-2 sm:items-center"
                >
                  <div className="sm:col-span-full lg:col-span-1">
                    <Label className="text-[11px] text-muted-foreground sm:hidden">Product</Label>
                    <Input placeholder="Product" value={l.product_name} onChange={(e) => setLine(i, { product_name: e.target.value })} />
                  </div>
                  {/* On a phone HSN takes its row, Qty and its Unit the next, Rate and GST the last. */}
                  <div className="grid grid-cols-2 gap-2 sm:contents">
                    <div className="col-span-2 sm:col-span-1">
                      <Label className="text-[11px] text-muted-foreground sm:hidden">HSN</Label>
                      <Input placeholder="HSN" value={l.hsn_code} onChange={(e) => setLine(i, { hsn_code: e.target.value })} />
                    </div>
                    <div>
                      <Label className="text-[11px] text-muted-foreground sm:hidden">Qty</Label>
                      <Input placeholder="Qty" inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} />
                    </div>
                    <div>
                      {/* A line typed in went in grams, a carat of diamonds too (C-43). */}
                      <Label className="text-[11px] text-muted-foreground sm:hidden">Unit</Label>
                      <select aria-label="Unit" value={l.unit} onChange={(e) => setLine(i, { unit: e.target.value })}
                        className="premium-select w-full px-2.5">
                        {unitOptions(l.unit).map((u) => <option key={u} value={u}>{u}</option>)}
                      </select>
                    </div>
                    <div>
                      <Label className="text-[11px] text-muted-foreground sm:hidden">Rate</Label>
                      <Input placeholder="Rate" inputMode="decimal" value={l.rate} onChange={(e) => setLine(i, { rate: e.target.value })} />
                    </div>
                    <div>
                      <Label className="text-[11px] text-muted-foreground sm:hidden">GST</Label>
                      <select
                        aria-label="GST rate"
                        value={lineRate(l)}
                        onChange={(e) => setLine(i, { gst_percent: e.target.value })}
                        className={cn("premium-select w-full", !lineRate(l) && "text-muted-foreground")}
                      >
                        <option value="" disabled>GST %</option>
                        {GST_SLABS.map((r) => <option key={r} value={String(r)} disabled={!registered && r !== 0}>{r}%</option>)}
                      </select>
                    </div>
                  </div>
                  <div className="flex items-center justify-between sm:contents">
                    <div className="text-sm tabular-nums text-muted-foreground sm:text-right">
                      <span className="sm:hidden text-[11px] mr-1">Line total</span>
                      {formatCurrency((parseFloat(worked(l.quantity)) || 0) * (parseFloat(worked(l.rate)) || 0))}
                    </div>
                    <Button variant="ghost" size="icon" onClick={() => setLines((ls) => ls.filter((_, idx) => idx !== i))} disabled={lines.length === 1}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ))}
              {!registered && (
                <p className="text-[12px] text-muted-foreground">
                  No supplier GSTIN, so this bill carries no input tax credit and every line is 0%. Add the supplier's GSTIN to claim GST.
                </p>
              )}
              <Button variant="outline" size="sm" onClick={() => setLines((ls) => [...ls, { ...emptyLine }])}>
                <Plus className="h-4 w-4 mr-1" /> Add line
              </Button>
            </div>

            {/* The totals at the form's width, the total as printed on the bill with them (board 5, I5). */}
            <div className="border-t pt-3 space-y-3 text-sm">
              <h2 className="text-base font-semibold">Totals</h2>
              <div className="space-y-1">
                <Row label={`Taxable value (${pluralize(lines.length, "line")})`} value={formatMoney(computed.taxable)} />
                {intra ? (
                  <>
                    <Row label="CGST" value={formatMoney(computed.cgst)} />
                    <Row label="SGST" value={formatMoney(computed.sgst)} />
                  </>
                ) : (
                  <Row label="IGST" value={formatMoney(computed.igst)} />
                )}
                <Row label="Worked out from the lines" value={formatMoney(computed.total)} />
              </div>
              <div className="border-t" />
              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_220px] sm:gap-4 sm:items-center">
                <div className="space-y-1">
                  <Label htmlFor={printedField} className="font-normal leading-normal">Total as printed on the bill</Label>
                  <p id={printedHelp} className={cn("text-xs", readOff ? "text-warning" : "text-muted-foreground")}>
                    {readOff ?? "Read from the bill; type it if it wasn't. Blank: the lines' total."}
                  </p>
                </div>
                <div className="flex flex-col gap-1.5">
                  {/* "read from the bill", and the gold edge, while the figure is as read; typing takes both away. */}
                  <Input id={printedField} inputMode="decimal" value={printedText} aria-describedby={printedHelp}
                    onChange={(e) => { setPrintedTyped(e.target.value); setAsRead(false); }}
                    className={cn("h-[42px] text-right tabular-nums", asRead && readFits && "border-primary/55")} />
                  {asRead && readFits && (
                    <span className="self-end rounded-full bg-primary/[0.12] px-2.5 py-0.5 text-[11px] font-semibold text-primary">read from the bill</span>
                  )}
                </div>
              </div>
              <div className="space-y-1">
                {printedSent && (
                  <Row label="Round-off, the printed total less the lines" value={roundOff === null ? "—" : formatRoundOff(roundOff)} className="text-warning" />
                )}
                <div className="flex justify-between gap-4 font-semibold">
                  <span>Saved as the bill's total</span>
                  <span className="tabular-nums text-base font-bold">{savedTotal === null ? "—" : formatMoney(savedTotal)}</span>
                </div>
              </div>
            </div>

            {shown && (
              <div role="status" className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-warning flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="flex-1 space-y-1">
                  <p className="font-semibold">{shown.title}</p>
                  <p>{shown.words}</p>
                  {shown.open && (
                    <a href={shown.open} target="_blank" rel="noopener" className="font-semibold underline underline-offset-4">
                      {shown.another ? "Open that bill" : "Open"}<span className="sr-only"> in a new tab</span>
                    </a>
                  )}
                  {shown.another && (
                    // The lesser way, a link beneath the main one, so habit doesn't press it, a phone's height to tap
                    // (as the bill form's DR2-4).
                    <p>
                      <button type="button" onClick={() => saveAsAnother(shown.another!)}
                        className={cn("text-left underline underline-offset-4", isMobile && "min-h-11")}>
                        Not bill #{shown.another} corrected? Save as another purchase
                      </button>
                    </p>
                  )}
                </div>
                {/* None while the words say why Save is off (DR2-7). */}
                {!heldBack && (
                  <button type="button" aria-label="Close" onClick={() => setUnheard(null)} className="p-1 rounded hover:bg-warning/15">
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}
            {/* What Save does now, after "Save as another purchase" (C3R-6): one press books it. */}
            {beside && (
              <p role="status" className="text-sm text-warning">Save books this as its own purchase, beside bill #{beside}.</p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => navigate("/billing/inward-bills")}>Cancel</Button>
              <Button onClick={() => save(!!shownDuplicate)} disabled={saving || heldBack}>
                {saving ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : shownDuplicate ? <FileCheck className="h-4 w-4 mr-1.5" /> : <Save className="h-4 w-4 mr-1.5" />}
                {shownDuplicate ? "Record anyway" : "Save inward bill"}
              </Button>
            </div>
          </div>
        </>
      )}
      <UnsavedChangesDialog blocker={blocker} />
    </div>
  );
}

function Field({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Input value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

/** A label and its figure in one row, so a row is found by its label: the label muted, the figure as it says. */
function Row({ label, value, className }: { label: string; value: string; className?: string }) {
  return (
    <div className="flex justify-between gap-4">
      <span className="text-muted-foreground">{label}</span><span className={cn("tabular-nums text-right", className)}>{value}</span>
    </div>
  );
}

/** A failed read: why, whether reading it again can help, and whether filling it in by hand can. */
interface ReadFailure { reason?: string; retry: boolean; byHand?: boolean }

/** The server's own words for a reader that gave up waiting, as AI import's readError says it too. */
const NO_ANSWER_IN_TIME = "The bill reader didn't answer in time. Try again in a minute.";

/**
 * Why a read was refused or got no answer (A-29; review of P2-G4, S-6): the server's words where it gave them, a
 * viewer's refusal and a lost connection in their own, as AI import's readError says them. A file refused for its kind
 * or size, or a capture gone, is refused again: nothing to read again then.
 */
function failureOf(e: unknown): ReadFailure {
  const err = e as { code?: string; response?: { status?: number; data?: unknown } };
  if (!err?.response) {
    return err?.code === "ECONNABORTED" ? { reason: NO_ANSWER_IN_TIME, retry: true }
      : { reason: "The bill reader couldn't be reached: check the internet connection.", retry: true };
  }
  const { status = 0, data } = err.response;
  if (status === 403) return { reason: "You can view bills but not import them.", retry: false, byHand: false };
  // nginx's own page, past its 25 MB: "The bill couldn't be read" (R2-S5).
  if (status === 413) return { reason: TOO_BIG, retry: false };
  // The server in front gave up waiting: nginx answers 504 at 95 s, before the app's own time-out (review of P2-G4, S-7).
  if (status === 502 || status === 504) return { reason: NO_ANSWER_IN_TIME, retry: true };
  const said = data && typeof data === "object" ? (data as { error?: unknown; detail?: unknown }) : {};
  const words = said.error || said.detail;
  return { reason: typeof words === "string" ? words : undefined, retry: status < 400 || status >= 500 };
}

/**
 * A line's figure as the preview works it, a comma read as the bill form reads it (invoiceDraft's typedNumber): only as
 * digit grouping. A pasted "1,23,456.50" was read as 1, the preview saying ₹2.06 for the bill (walkthrough W-15); a
 * comma that groups nothing ("10,5") is no figure, 0.
 */
function worked(text: string): string {
  return text.includes(",") ? String(typedNumber(text)) : text;
}

/** A line's figure as sent: grouped, its commas taken out, as the printed total's are; else as typed, for the server to name. */
function sent(text: string): string {
  return text.includes(",") && typedNumber(text) > 0 ? text.replace(/,/g, "") : text;
}

/** The form as a Save reads it, for inwardBody. */
interface InwardForm {
  business: string; supplierName: string; supplierGstin: string; supplierAddress: string; invoiceNumber: string;
  invoiceDate: string; paymentMode: string; printedSent: string; lines: FormLine[]; registered: boolean;
  override: boolean; key: string; file: File | null; captureId: string;
}

/** A line as a Save sends it, its fields named as billIntent's LINE_FIELDS names them. */
type InwardLine = { product_name: string; hsn_code: string; quantity: string; rate: string; gst_tax_rate: number; unit: string };

/**
 * What a Save sends, every field and line, as a plain record (CHECK-3's C3-1): the FormData is built from it, in its
 * order (formDataOf), and the purchase on file is compared with it (differsFromForm). A field a Save leaves out is
 * absent here too.
 */
function inwardBody(f: InwardForm) {
  return {
    business_id: f.business,
    supplier_name: f.supplierName,
    supplier_gstin: f.supplierGstin,
    supplier_address: f.supplierAddress,
    invoice_number: f.invoiceNumber,
    invoice_date: f.invoiceDate,
    payment_mode: f.paymentMode,
    // The total as printed on the bill, read or typed, its commas, spaces and ₹ taken out: the server keeps its
    // rounding as the bill's round-off (board 5, I5). Never the form's own sum, which the server kept the difference
    // of as a round-off (review of G8, I5): a blank box sends none, and the purchase is its lines.
    ...(f.printedSent ? { bill_total: f.printedSent } : {}),
    lines: f.lines.map((l): InwardLine => ({
      product_name: l.product_name,
      hsn_code: l.hsn_code,
      quantity: sent(l.quantity) || "0",
      rate: sent(l.rate) || "0",
      // No supplier GSTIN, every line 0% (C1b), as the form shows it.
      gst_tax_rate: percentToRate(f.registered ? l.gst_percent : "0"),
      unit: l.unit || "gms",
    })),
    // Only the duplicate's own Record anyway, for the fields it was shown for (RW-5): the GSTIN mismatch's tick sent it
    // too, and it skips the server's duplicate check. That tick is the page's alone.
    ...(f.override ? { override_warnings: "true" } : {}),
    intent_key: f.key,
    ...(f.file ? { file: f.file } : {}),
    ...(f.captureId ? { capture_id: f.captureId } : {}),
  };
}
type InwardBody = ReturnType<typeof inwardBody>;

/** The record as the create's FormData, each field in its order: the lines as JSON, the photo with its name. */
function formDataOf(body: InwardBody): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(body)) {
    if (v instanceof File) fd.append(k, v, v.name);
    else fd.append(k, typeof v === "string" ? v : JSON.stringify(v));
  }
  return fd;
}

/**
 * Each field a Save sends (inwardBody): compared with the purchase on file (true), or left out on purpose, with why
 * (CHECK-3's C3-1: the payment was left out unsaid, and a correction to it dropped as "Already saved"). A field the
 * record gains that is neither is named as differing, never taken as held (InwardBillAdd.c3.test.tsx fails on it too).
 */
const INWARD_FIELDS: Record<string, true | string> = {
  business_id: true,
  // The supplier: by GSTIN when the form has one, as the server finds it by GSTIN and keeps that record's name (a name
  // typed beside a GSTIN isn't kept), else by name.
  supplier_gstin: true, supplier_name: true,
  invoice_number: true, invoice_date: true, payment_mode: true,
  // With the lines, as the purchase's total: blank, the lines' total is the total.
  bill_total: true,
  lines: true,
  // These two are said, where they changed since, as not kept with the bill on file (notKeptWords, C3R-5).
  supplier_address: "kept only on a supplier the Save adds, never on one found, and the answer doesn't carry it",
  intent_key: "the key the purchase on file was found under: the same, by how it was found",
  override_warnings: "the choice to record a purchase over the duplicate warning: not on the bill",
  file: "the bill's photo: not one of its figures, the answer has only a link to it, and a bill's page can't add one",
  capture_id: "the phone capture the photo came from: not on the bill",
};

/**
 * A line as the inward create keeps it (billing/api/inward_bills.py's post builds its own lines, not through
 * build_line_items): its product and HSN stripped, its unit stripped, "pcs" when blank and cut to 20, its quantity and
 * rate to their columns' 3 places. So a line saved as typed holds, a space typed after a product's name too (C3-1).
 */
function asKept(line: InwardLine): BillLine {
  const text = (v: string) => v.trim();
  return {
    ...line, product_name: text(line.product_name), hsn_code: text(line.hsn_code),
    unit: Array.from(text(line.unit) || "pcs").slice(0, 20).join(""), quantity: places3(line.quantity), rate: places3(line.rate),
  };
}

/**
 * A figure as a 3-place column keeps it: rounded a half away from zero, as Postgres's numeric rounds, "2.0035" is
 * "2.004" (as floats, 2.0035 × 1000 rounds to 2003). Text that isn't a plain figure is left as sent.
 */
function places3(v: string): string {
  const m = /^\s*([+-]?)(\d*)(?:\.(\d*))?\s*$/.exec(v);
  if (!m || !(m[2] || m[3])) return v;
  const fraction = (m[3] || "").padEnd(4, "0");
  const units = (BigInt(`${m[2] || "0"}${fraction.slice(0, 3)}`) + (fraction[3] >= "5" ? 1n : 0n)).toString().padStart(4, "0");
  return `${m[1] === "-" ? "-" : ""}${units.slice(0, -3)}.${units.slice(-3)}`;
}

/** A figure as the box shows it, "2,16,299.60": the Indian grouping, to the paisa. */
function figureText(n: number | null): string {
  return n === null ? "" : new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
}

/** What of the form a purchase on file may not hold (DR2-7, CF-4), in the order its words name them; the lines after. */
const DIFFERENCES = ["firm", "supplier", "number", "date", "payment", "total"] as const;
type Difference = (typeof DIFFERENCES)[number];
/** What differs: each field named as the words name it, and the lines' own words (linesDiffer's). */
type Differs = { named: string[]; lines: string[] };

/** A payment as the Payment box words it. */
const PAYMENT_WORDS: Record<string, string> = { "": "not recorded", bank: "Bank", cash: "Cash", credit: "Credit", mixed: "Mixed" };

/** Words said on the page by the Save button: a lost answer's, or the bill on file's (`open`, and `another`, its number,
 * when another purchase is a way). */
interface Said { title: string; words: string; open?: string; another?: string }

/** What tells one supplier bill from another on this page: its supplier's GSTIN and name, its number and its date. */
interface BillId { gstin: string; name: string; number: string; date: string }

/** A purchase on file as told from another (BillId): its supplier as on the bill, its number and date. */
function billIdOf(bill: InwardBillSaved): BillId {
  return { gstin: bill.supplier?.gst_number || "", name: bill.supplier?.name || "", number: bill.invoice_number,
    date: bill.invoice_date };
}

/**
 * Whether two bills are another supplier's, carry another number, or are of another financial year (the re-check's
 * RWC-1; the review's C3R-8: a supplier's series restarts in April, and the server's duplicate check reads the year as
 * find_duplicate does): the supplier by GSTIN where both have one, else by name; a side that has none of a figure isn't
 * compared on it. ponytail: case and spaces aside, as typed; the server's number rule (SJ-101 is SJ/101) isn't
 * mirrored, so a number spelt another way is another bill.
 */
function anotherBill(a: BillId, b: BillId): boolean {
  const differ = (x: string, y: string) => !!x && !!y && x !== y;
  const number = (n: string) => n.trim().toUpperCase();
  const name = (n: string) => n.trim().toLowerCase();
  const gstin = (g: string) => g.replace(/\s/g, "").toUpperCase();
  return differ(number(a.number), number(b.number)) || differ(fyOf(a.date.trim()), fyOf(b.date.trim()))
    || (hasGstin(a.gstin) && hasGstin(b.gstin) ? gstin(a.gstin) !== gstin(b.gstin) : differ(name(a.name), name(b.name)));
}

/** What a duplicate warning was shown for (RW-5): the firm, the supplier's name and GSTIN, the number and the date. */
function fieldsOf(...values: string[]): string {
  return JSON.stringify(values);
}

/** A date as the server words it, 02-10-2026. */
function dayWords(date: string): string {
  return date.split("-").reverse().join("-");
}

/** A Save with no answer, or the server's or its proxy's failure (RW-3): the purchase may be on file, and the key it was
 * sent with makes Save again safe. True as long as the key changes only by "Save as another purchase", a choice made
 * once the bill on file is named: a photo read keeps it (the review's C3R-1). */
const MAY_BE_SAVED = "The purchase may already be saved. Save again is safe: if it was saved, the app says so and saves nothing twice.";
/** PR 3's words for a change made after a lost answer, which the bill on file, kept as first sent, doesn't carry: said in
 * a toast once the page is gone (on the page, DR2-7's words say it). */
const CHANGE_NOT_ON_IT = "The change made since isn't on it: open the bill and edit it.";

/** AI may return "14-05-2026" or "2026-05-14"; the date input needs YYYY-MM-DD. */
function normalizeDate(raw: string): string {
  if (!raw) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const m = raw.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return "";
}
