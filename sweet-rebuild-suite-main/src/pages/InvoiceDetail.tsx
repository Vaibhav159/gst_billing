import { useParams, Link, useNavigate } from "react-router-dom";
import { formatDate } from "@/utils/mockData";
import { formatMoney, formatRoundOff, roundOffLabel } from "@/utils/money";
import { ewayRequired, gstTypeOf, placeLabel } from "@/utils/taxRules";
import { hasGstin } from "@/utils/gstin";
import { useInvoice, useInvoices, useBusiness, useCustomer, businessSlug } from "@/hooks/useDataStore";
import Breadcrumbs from "@/components/Breadcrumbs";
// Tally format is the only invoice print format

import { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft, Pencil, Printer, Copy, Plus, Clock, Package, IndianRupee,
  Receipt, TrendingUp, Building2, User, MapPin, Hash,
  FileText, Share2, Download, MessageCircle, Truck, AlertTriangle, Link as LinkIcon, Check, Loader2,
  Image as ImageIcon, MoreHorizontal, Trash2, Undo2, PackageCheck,
} from "lucide-react";
import EwayBillForm from "@/components/EwayBillForm";
import DeleteConfirmDialog from "@/components/DeleteConfirmDialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
  AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import BillLock from "@/components/documents/BillLock";
import { usePermission } from "@/hooks/usePermission";
import { deleteWithFeedback, invoiceDeleteName } from "@/utils/deleteFeedback";
import { cn, pluralize } from "@/utils/utils";
import { useToast } from "@/hooks/use-toast";
import { motion } from "framer-motion";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import { useIsMobile } from "@/hooks/use-mobile";
import { billedTo } from "@/utils/billedTo";
import { creditNotesApi, useLoaded } from "@/hooks/useDocuments";
import { billLocked, signedIn } from "@/components/documents/documentWords";

// A line's weight with its unit: the page showed "10.125" beside a figure that includes the tax (B-28).
const withUnit = (item: { qty: number; unit?: string }) => (item.unit ? `${item.qty} ${item.unit}` : String(item.qty));

export default function InvoiceDetail() {
  // Route can be either /billing/invoice/:id  OR  /billing/invoice/:bizSlug/:fy/:slug
  const params = useParams<{ id?: string; slug?: string; bizSlug?: string; fy?: string }>();
  const slug = params.slug ?? params.id; // trailing identifier
  const bizSlug = params.bizSlug;
  const fy = params.fy;
  const navigate = useNavigate();
  const { toast } = useToast();
  const isMobile = useIsMobile();
  const [showEway, setShowEway] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // A viewer edits nothing, makes no bill and saves no e-way bill (a POST): none of those for one (D-14, B-34). A saved
  // e-way bill shows only in its form, so a viewer opens that read-only once there is one: its number, or the details
  // saved "pending" before it (review R-3).
  const { canDelete, canCreate, canEdit } = usePermission();
  // Edit on a locked bill says why instead of opening the form (C1, I1).
  const [lockShown, setLockShown] = useState(false);
  const { item: inv, isLoading, candidates, refetch: refetchInvoice } = useInvoice(slug, bizSlug, fy);
  const ewaySaved = !!(inv && (inv.eway_bill_number || inv.transporter_name || inv.transporter_gstin
    || inv.vehicle_number || inv.distance_km));
  const ewayOpens = canEdit || ewaySaved;
  // Six of the buyer's bills, for the five others listed below: one may be this bill (B-24). It read 50.
  const { items: invoices, remove: removeInvoice } = useInvoices(inv ? { customerId: inv.customerId } : undefined, !!inv, 6);
  const { item: biz } = useBusiness(inv?.businessId);
  const { item: customer } = useCustomer(inv?.customerId);

  // Render the heads that are actually STORED, not the ones is_igst_applicable
  // predicts. When a row was written under the wrong head (see the interstate
  // bug fixed in billing/tax_rules.py) the two disagree, and keying the display
  // off the prediction printed "IGST ₹0" and "Tax: ₹0" beside a non-zero Total
  // Tax. Flag the contradiction instead of quietly showing zero.
  const storedIsIGST = ((inv?.items ?? []) as any[]).some((it: any) => Number(it.igst) > 0);
  const storedIsSplit = ((inv?.items ?? []) as any[]).some(
    (it: any) => Number(it.cgst) > 0 || Number(it.sgst) > 0
  );
  const headsMismatch = !!inv && (storedIsIGST || storedIsSplit) && storedIsIGST !== !!inv.isIGST;
  // A walk-in from another State, from before the place of supply was recorded: CGST + SGST is right for a counter
  // sale, IGST for goods sent there, and the bill can't say which. The repair lists it and moves nothing; its place,
  // set on the bill, settles it (tax_rules.place_unsettled; review of G8, M7).
  const placeUnsettled = headsMismatch && inv?.type === "OUTWARD" && !!inv.isIGST && !inv.placeOfSupply
    && !hasGstin(inv.party?.gst_number);
  const showIGST = storedIsIGST || (!storedIsSplit && !!inv?.isIGST);

  // The loaded record's id. The URL slug is an id only on /billing/invoice/:id:
  // on /:firm/:fy/:number an all-digit number ("30") passed for one, and Edit
  // and Print opened the invoice whose database id is 30 (found with UX5,
  // whose Delete must hit the invoice on screen).
  const dbId = inv ? String(inv.id) : "";
  const printUrl = `/billing/invoice/${dbId}/print`;
  // A sale's credit notes (C-30): goods that came back after it. A purchase has none to ask for.
  const sale = inv?.type === "OUTWARD";
  const notes = useLoaded(() => creditNotesApi.list({ invoice: dbId }), [dbId], !!dbId && sale && signedIn());
  const noteRows = sale ? notes.data?.results ?? [] : [];
  const creditNoteUrl = `/billing/invoice/${dbId}/credit-note`;
  // A bill with credit notes, or one that billed challan pieces, is filed against: the server refuses its edits.
  const locked = billLocked(inv?.documents);
  const editUrl = `/billing/invoice/edit/${dbId}`;

  // Rewrite the URL bar to the most readable canonical form. We prefer
  // the fully-disambiguated path when the loaded record + its business +
  // FY are all known, so a copied link round-trips cleanly even when the
  // invoice number is shared across businesses or financial years.
  //
  //   Globally unique number → /billing/invoice/{number}
  //   Otherwise              → /billing/invoice/{bizSlug}/{fy}/{number}
  //
  // Skips invoice numbers that contain unsafe URL chars (slashes etc.)
  // — those keep the id-based URL we landed on.
  useEffect(() => {
    if (!inv || !inv.invoiceNumber) return;
    const num = inv.invoiceNumber;
    const isUrlSafe = /^[A-Za-z0-9._-]+$/.test(num);
    if (!isUrlSafe) return;

    const distinctBusinesses = new Set(candidates.map((c) => c.business_id));
    const distinctFysWithinBiz = new Set(
      candidates
        .filter((c) => c.business_id === String(inv.businessId))
        .map((c) => {
          const d = new Date(c.invoice_date);
          const y = d.getFullYear();
          const m = d.getMonth() + 1;
          return m >= 4 ? `${y}-${String(y + 1).slice(2)}` : `${y - 1}-${String(y).slice(2)}`;
        })
    );
    const isUnique = candidates.length <= 1 || (distinctBusinesses.size === 1 && distinctFysWithinBiz.size === 1);

    // An all-digit number is indistinguishable from a database id in
    // /billing/invoice/:id — the loader treats it as a pk — so "108" opened
    // (and printed) invoice pk 108 on reload. Numeric numbers always get the
    // disambiguated form, which the loader resolves by number.
    const looksLikeDbId = /^\d+$/.test(num);
    let target: string;
    if (isUnique && !looksLikeDbId) {
      target = `/billing/invoice/${num}`;
    } else {
      const bSlug = businessSlug(biz?.name || "") || String(inv.businessId);
      const d = new Date(inv.invoice_date || "");
      const y = d.getFullYear();
      const m = d.getMonth() + 1;
      const fyStr = m >= 4 ? `${y}-${String(y + 1).slice(2)}` : `${y - 1}-${String(y).slice(2)}`;
      target = `/billing/invoice/${bSlug}/${fyStr}/${num}`;
    }

    const current = window.location.pathname + window.location.search;
    if (current !== target) {
      // Keep the router's state on the entry. An empty one wiped its record of
      // where this entry sits, so Back could no longer be held for a form with
      // unsaved changes opened from here (review of B-03).
      window.history.replaceState(window.history.state, "", target);
    }
  }, [inv?.invoiceNumber, inv?.id, inv?.businessId, inv?.invoice_date, candidates, biz?.name]);

  // Tab title — easier to recognise "Invoice 040" in a stack of open tabs
  // than the same generic app title repeated 8 times.
  useEffect(() => {
    if (inv?.invoiceNumber) {
      const prev = document.title;
      document.title = `Invoice ${inv.invoiceNumber} · ${formatMoney(inv.total)} — GST Billing`;
      return () => { document.title = prev; };
    }
  }, [inv?.invoiceNumber, inv?.total]);

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 1500);
      toast({ title: "Link copied", description: window.location.href });
    } catch {
      toast({ title: "Couldn't copy", description: "Select the URL bar and copy manually.", variant: "destructive" });
    }
  };

  if (isLoading) {
    return (
      <div className={cn("animate-fade-in", isMobile ? "p-4" : "p-6 lg:p-8")}>
        <div className="flex items-center gap-3 text-muted-foreground">
          <Loader2 className="w-5 h-5 animate-spin text-primary" />
          <span className="text-[13px]">Loading invoice…</span>
        </div>
      </div>
    );
  }

  // Number-slug lookup found multiple matches — render a picker so the
  // user can pick which business they meant. Only happens when the URL
  // path is a number AND no `?b=` query param was supplied; once they
  // click into one, the canonical URL becomes `.../{number}?b={id}`.
  if (!inv && candidates.length > 1) {
    return (
      <div className={cn("space-y-5 animate-fade-in", isMobile ? "p-4 pb-24" : "p-6 lg:p-8 max-w-3xl mx-auto")}>
        <Breadcrumbs items={[{ label: "Invoices", href: "/billing/invoice/list" }, { label: slug || "Invoice" }]} />
        <div className="rounded-2xl p-5 bg-warning/5 border border-warning/20 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-warning shrink-0 mt-0.5" />
          <div className="flex-1">
            <p className="text-[14px] font-semibold text-foreground">Multiple invoices share number "{slug}"</p>
            <p className="text-[12px] text-muted-foreground mt-0.5">
              Found {candidates.length} matches across {new Set(candidates.map((c) => c.business_id)).size} businesses. Pick the one you meant.
            </p>
          </div>
        </div>
        <div className="elevated-card rounded-2xl divide-y divide-border/30 overflow-hidden">
          {candidates.map((c) => {
            // Link directly to the fully-disambiguated URL so the picker
            // → detail navigation skips the history.replaceState rewrite.
            const d = new Date(c.invoice_date);
            const y = d.getFullYear();
            const mo = d.getMonth() + 1;
            const fyStr = mo >= 4 ? `${y}-${String(y + 1).slice(2)}` : `${y - 1}-${String(y).slice(2)}`;
            const bSlug = businessSlug(c.business_name) || c.business_id;
            const targetUrl = `/billing/invoice/${bSlug}/${fyStr}/${encodeURIComponent(c.invoice_number)}`;
            return (
            <Link
              key={c.id}
              to={targetUrl}
              className="flex items-center gap-3 p-4 hover:bg-secondary/30 transition-colors group"
            >
              <div className="w-10 h-10 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0">
                <FileText className="w-4 h-4 text-primary" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-baseline gap-2 flex-wrap">
                  <p className="text-[14px] font-semibold text-foreground">{c.business_name}</p>
                  <span className={cn("premium-badge text-[9px]", c.type_of_invoice === "outward" ? "bg-success/12 text-success" : "bg-warning/12 text-warning")}>{(c.type_of_invoice || "").toUpperCase()}</span>
                </div>
                <p className="text-[11px] text-muted-foreground mt-0.5 truncate">
                  {c.customer_name} · {formatDate(c.invoice_date)} · {formatMoney(c.total)}
                </p>
              </div>
              <ArrowLeft className="w-4 h-4 text-muted-foreground rotate-180 opacity-0 group-hover:opacity-100 transition-opacity" />
            </Link>
            );
          })}
        </div>
        <button onClick={() => navigate(-1)} className="premium-btn-ghost text-[13px]">
          <ArrowLeft className="w-4 h-4" /> Back
        </button>
      </div>
    );
  }

  if (!inv) {
    // Dead-end "Invoice not found" cases:
    //   - User followed a stale Audit Log link (action on a deleted
    //     invoice). The audit entry stays even after the invoice is
    //     gone, so any "Updated" / "Printed" link on a since-deleted
    //     row lands here.
    //   - User typed an id-based URL that doesn't exist.
    //   - User opened a number-based URL whose number was renamed.
    //
    // The previous state was a flat single line of grey text — no way to
    // get back into the app. This branch tries to surface what we DO
    // know (the slug or candidate matches if the lookup found any),
    // and gives the user CTAs that lead somewhere useful.
    return (
      <div className={cn("space-y-5 animate-fade-in", isMobile ? "p-4 pb-24" : "p-6 lg:p-8 max-w-3xl mx-auto")}>
        <Breadcrumbs items={[{ label: "Invoices", href: "/billing/invoice/list" }, { label: slug || "Not found" }]} />
        <div className="elevated-card rounded-2xl p-8 flex flex-col items-center text-center gap-4">
          <div className="w-16 h-16 rounded-2xl bg-warning/10 border border-warning/20 flex items-center justify-center">
            <AlertTriangle className="w-7 h-7 text-warning" />
          </div>
          <div>
            <h2 className="text-[16px] font-display font-semibold text-foreground">Invoice not found</h2>
            <p className="text-[12px] text-muted-foreground mt-1 max-w-md">
              {/* Only /billing/invoice/:id carries a database id; on the
                  firm/FY/number address an all-digit slug is the number (UX8). */}
              {/^\d+$/.test(slug || "") && !bizSlug && !fy
                ? <>Internal id <span className="font-mono text-foreground">{slug}</span> doesn't exist. It may have been deleted, or the link is from an older database.</>
                : <>No invoice numbered <span className="font-mono text-foreground">{slug}</span>
                    {bizSlug && <> for <span className="font-mono text-foreground">{bizSlug}</span></>}
                    {fy && <> in FY <span className="font-mono text-foreground">{fy}</span></>}. Check the number or use the list / search.</>}
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap justify-center">
            <button onClick={() => navigate(-1)} className="premium-btn-ghost text-[13px]">
              <ArrowLeft className="w-4 h-4" /> Back
            </button>
            <Link to="/billing/invoice/list" className="premium-btn-outline text-[13px] border-primary/30 text-primary">
              <FileText className="w-4 h-4" /> All Invoices
            </Link>
            <Link to="/billing/audit-log" className="premium-btn-ghost text-[13px]">
              <Clock className="w-4 h-4" /> View Audit Log
            </Link>
          </div>
        </div>
      </div>
    );
  }


  const itemChartData = inv.items.map((item) => ({
    name: item.productName.length > 12 ? item.productName.slice(0, 12) + "…" : item.productName,
    amount: item.amount,
    tax: item.igst > 0 ? item.igst : item.cgst + item.sgst,
  }));

  const customerInvoices = invoices.filter((i) => String(i.customerId) === String(inv.customerId) && String(i.id) !== String(inv.id)).slice(0, 5);

  // Delete from the invoice itself (UX5): the phone had no way to delete at
  // all, the desktop only the list row's menu. Named in full in the dialog
  // and the toast; a refusal (a filed month) toasts the server's reason and
  // stays here.
  const deleteName = invoiceDeleteName(inv);
  const handleDelete = async () => {
    setConfirmDelete(false);
    if (await deleteWithFeedback(() => removeInvoice(dbId), toast, { label: "Invoice", name: deleteName })) {
      navigate("/billing/invoice/list");
    }
  };
  // ⋯ holds Delete, so only those who may delete (admins) get it.
  const duplicate = () => {
    navigate("/billing/invoice/add", { state: { duplicateFrom: inv } });
    toast({ title: "Duplicating", description: `Creating copy of ${inv.invoiceNumber}` });
  };
  // On a phone the ⋯ menu also starts the next bill, or a copy of this one (B-22): the next bill was 3-4 taps away.
  // The desktop header has both as buttons.
  const phoneNew = isMobile && canCreate;
  const moreMenu = (className: string) => (canDelete || phoneNew) && (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label="More actions" title="More actions" className={className}>
          <MoreHorizontal className="w-4 h-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        {phoneNew && (
          <>
            <DropdownMenuItem onClick={() => navigate("/billing/invoice/add")}><Plus className="w-4 h-4 mr-2" /> New bill</DropdownMenuItem>
            <DropdownMenuItem onClick={duplicate}><Copy className="w-4 h-4 mr-2" /> Duplicate</DropdownMenuItem>
            {sale && <DropdownMenuItem onClick={() => navigate(creditNoteUrl)}><Undo2 className="w-4 h-4 mr-2" /> Credit note</DropdownMenuItem>}
          </>
        )}
        {canDelete && (
          <DropdownMenuItem onClick={() => setConfirmDelete(true)} className="text-destructive focus:text-destructive">
            <Trash2 className="w-4 h-4 mr-2" /> Delete invoice
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  // The Grand Total says what it holds past the subtotal and tax, which no longer add up to it alone (B-42; review of
  // G8, S4).
  const summaryCards: { label: string; value: string; icon: typeof Package; color: string; note?: string }[] = [
    { label: "Subtotal", value: formatMoney(inv.subtotal), icon: Package, color: "text-foreground" },
    { label: "Total Tax", value: formatMoney(inv.totalTax), icon: Receipt, color: "text-chart-3" },
    { label: "Grand Total", value: formatMoney(inv.total), icon: IndianRupee, color: "text-primary",
      note: inv.roundedOff ? `incl. ${roundOffLabel(inv.roundedOff).toLowerCase()} ${formatRoundOff(inv.roundedOff)}` : undefined },
    { label: "Items", value: pluralize(inv.items.length, "product"), icon: TrendingUp, color: "text-success" },
  ];

  return (
    <div className={cn("space-y-6 animate-fade-in", isMobile ? "p-4 pb-24" : "p-6 lg:p-8")}>
      <Breadcrumbs items={[{ label: "Invoices", href: "/billing/invoice/list" }, { label: inv.invoiceNumber }]} />

      {/* Header */}
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <div className={cn("rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center", isMobile ? "w-11 h-11" : "w-14 h-14")}>
            <FileText className={cn("text-primary", isMobile ? "w-5 h-5" : "w-6 h-6")} />
          </div>
          <div>
            <h1 className={cn("font-display font-bold text-foreground tracking-tight", isMobile ? "text-xl" : "text-3xl")}>{inv.invoiceNumber}</h1>
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              <span className="text-xs text-muted-foreground flex items-center gap-1"><Clock className="w-3 h-3" />{formatDate(inv.invoice_date || "")}</span>
              <span className={cn("premium-badge text-[10px]", inv.type === "OUTWARD" ? "bg-success/12 text-success" : "bg-warning/12 text-warning")}>{inv.type}</span>
              {showIGST && <span className="premium-badge bg-warning/12 text-warning text-[10px]">IGST</span>}
            </div>
            {/* Where its pieces came from (R2-F20). */}
            {!!inv.documents?.challans.length && (
              <p className="text-[12px] text-muted-foreground mt-1 flex items-center gap-1.5 flex-wrap">
                <PackageCheck className="w-3.5 h-3.5 text-primary" /> <span>Billed pieces of challan</span>{" "}
                {inv.documents.challans.map((c, i) => (
                  <span key={c.id}>
                    <Link to={`/billing/challan/${c.id}`} className="font-mono font-semibold text-primary hover:underline">{c.challan_number}</Link>
                    {i < inv.documents!.challans.length - 1 ? "," : ""}
                  </span>
                ))}
              </p>
            )}
          </div>
        </div>
        {!isMobile && (
          <div className="flex items-center gap-2 flex-wrap">
            <button onClick={() => navigate(-1)} className="premium-btn-ghost text-[13px]"><ArrowLeft className="w-4 h-4" /> Back</button>
            <button onClick={handleCopyLink} className="premium-btn-ghost text-[13px]" title="Copy a shareable link to this invoice">
              {linkCopied ? <Check className="w-4 h-4 text-success" /> : <LinkIcon className="w-4 h-4" />} {linkCopied ? "Copied" : "Copy link"}
            </button>
            {canEdit && (locked ? (
              <button type="button" onClick={() => setLockShown(true)} className="premium-btn-outline text-[13px] border-primary/30 text-primary"><Pencil className="w-4 h-4" /> Edit</button>
            ) : (
              <Link to={editUrl} className="premium-btn-outline text-[13px] border-primary/30 text-primary"><Pencil className="w-4 h-4" /> Edit</Link>
            ))}
            {canCreate && <button onClick={duplicate} className="premium-btn-ghost text-[13px]"><Copy className="w-4 h-4" /> Duplicate</button>}
            {/* Goods that came back after the sale (board 4). */}
            {canCreate && sale && (
              <Link to={creditNoteUrl} className="premium-btn-outline text-[13px] !font-semibold border-primary/50 bg-primary/10 text-primary"><Undo2 className="w-4 h-4" /> Credit note</Link>
            )}
            {ewayOpens && <button onClick={() => setShowEway(!showEway)} className="premium-btn-ghost text-[13px]"><Truck className="w-4 h-4" /> E-way Bill</button>}
            <Link to={printUrl} className="premium-btn-primary text-[13px] bg-success"><Printer className="w-4 h-4" /> View Bill</Link>
            {canCreate && <Link to="/billing/invoice/add" className="premium-btn-primary text-[13px]"><Plus className="w-4 h-4" /> New</Link>}
            {moreMenu("premium-btn-ghost text-[13px] px-3")}
          </div>
        )}
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 gap-3">
        {summaryCards.map((card, i) => (
          <motion.div key={card.label} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.06 }}
            className="stat-card rounded-2xl p-4">
            <div className="flex items-center justify-between mb-1.5">
              <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">{card.label}</p>
              <card.icon className={cn("w-3.5 h-3.5", card.color)} />
            </div>
            <p className={cn("font-display font-bold", card.color, isMobile ? "text-base" : "text-xl")}>{card.value}</p>
            {card.note && <p className="text-[11px] text-muted-foreground mt-0.5 tabular-nums">{card.note}</p>}
          </motion.div>
        ))}
      </div>

      {/* Tax heads contradict the supply direction — the invoice was written
          before the interstate fix, or imported that way. Say so rather than
          rendering a confident ₹0. */}
      {headsMismatch && (
        <div className="flex items-center gap-3 px-5 py-3 rounded-xl border border-amber-500/30 bg-amber-500/5">
          <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
          <span className="text-[13px] text-foreground flex-1">
            {/* For the shop, not a developer (B-39). */}
            {placeUnsettled ? (
              <>
                This bill charges CGST + SGST to a buyer from another State, and records no place of supply: right if they
                bought at the counter, IGST if the goods were sent to them. Edit the bill and set its place of supply: its
                tax follows.
              </>
            ) : (
              <>
                This bill charges {storedIsIGST ? "IGST" : "CGST + SGST"}, but it's
                {inv?.isIGST ? " an inter-state supply, which takes IGST." : " a local supply, which takes CGST + SGST."} Check
                the buyer's GSTIN and State on this bill first: an edit to the customer can change them. If they're right,
                ask for the tax-head repair (fix_tax_heads) to be run on the server: it corrects bills like this.
              </>
            )}
          </span>
        </div>
      )}

      {/* E-way Bill Prompt: a sale's goods outside Chapter 71 over Rs 50,000, until its number is saved (B-31). */}
      {inv && ewayRequired(inv.type, inv.items) && !inv.eway_bill_number && !showEway && (
        <motion.div initial={{ opacity: 0, y: -5 }} animate={{ opacity: 1, y: 0 }}
          className="flex items-center gap-3 px-5 py-3 rounded-xl border border-amber-500/30 bg-amber-500/5">
          <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
          <span className="text-[13px] text-foreground flex-1">Invoice total exceeds Rs.50,000 — E-way bill may be required for transport.</span>
          {canEdit && (
            <button onClick={() => setShowEway(true)} className="premium-btn-outline text-[12px] h-8 border-amber-500/30 text-amber-500">
              <Truck className="w-3.5 h-3.5" /> Generate
            </button>
          )}
        </motion.div>
      )}

      {/* E-way Bill Form */}
      {showEway && dbId && (
        <EwayBillForm invoiceId={dbId} onClose={() => setShowEway(false)} onSaved={refetchInvoice} readOnly={!canEdit} />
      )}

      <div className={cn("grid gap-6", isMobile ? "grid-cols-1" : "grid-cols-1 lg:grid-cols-3")}>
        {/* Left: Parties + Items */}
        <div className={cn(isMobile ? "" : "lg:col-span-2", "space-y-6")}>
          {/* Parties — FROM/TO depend on direction.
              For OUTWARD (sale): we issued the invoice → FROM=us, TO=customer.
              For INWARD (purchase): supplier issued it → FROM=customer, TO=us.
              The icon also flips with the entity (Building2 = business,
              User = customer) so the visual stays consistent. */}
          {(() => {
            const isInward = inv.type === "INWARD";
            const businessCard = {
              entity: "business" as const,
              name: inv.businessName,
              gstin: biz?.gst_number,
              address: biz?.address,
              link: null,  // we don't link to business detail from invoice — same business throughout
            };
            // The buyer as on the bill (B-27); the record may have changed since.
            const billed = billedTo(inv, customer);
            const customerCard = {
              entity: "customer" as const,
              name: inv.party?.name || inv.customerName,
              gstin: billed?.gst_number,
              address: billed?.address,
              link: `/billing/customer/${inv.customerId}`,
            };
            const fromParty = isInward ? customerCard : businessCard;
            const toParty   = isInward ? businessCard : customerCard;
            // Either card can be passed in — typing the parameter as the business
            // card alone made the customer variant unassignable.
            const renderCard = (party: typeof businessCard | typeof customerCard, label: "From" | "To") => {
              const Icon = party.entity === "business" ? Building2 : User;
              const iconColor = party.entity === "business" ? "text-primary" : "text-chart-3";
              return (
                <div className="elevated-card rounded-2xl p-5 space-y-2">
                  <div className="flex items-center gap-2 mb-1">
                    <Icon className={cn("w-4 h-4", iconColor)} />
                    <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">{label}</p>
                  </div>
                  {party.link ? (
                    <Link to={party.link} className="text-[14px] font-display font-bold text-primary hover:underline block">{party.name}</Link>
                  ) : (
                    <p className="text-[14px] font-display font-bold text-foreground">{party.name}</p>
                  )}
                  {(party.gstin || party.address) && (
                    <div className="space-y-1 text-[12px] text-muted-foreground">
                      {party.gstin && <p className="flex items-center gap-1.5"><Hash className="w-3 h-3" /><span className="font-mono">{party.gstin}</span></p>}
                      {party.address && <p className="flex items-center gap-1.5"><MapPin className="w-3 h-3" />{party.address}</p>}
                    </div>
                  )}
                </div>
              );
            };
            return (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {renderCard(fromParty, "From")}
                {renderCard(toParty, "To")}
              </div>
            );
          })()}

          {/* Line Items */}
          <div className="elevated-card rounded-2xl overflow-hidden">
            <div className="px-5 py-3 border-b border-border/50 flex items-center justify-between">
              <h2 className="text-[13px] font-display font-semibold text-foreground">Line Items ({inv.items.length})</h2>
              <span className="text-[11px] text-muted-foreground">{showIGST ? "IGST" : "CGST+SGST"}</span>
            </div>
            {isMobile ? (
              <div className="divide-y divide-border/30">
                {inv.items.map((item, i) => (
                  <div key={i} className="p-4 space-y-2">
                    <div className="flex items-start justify-between">
                      <div>
                        <p className="text-[13px] font-semibold text-foreground">{item.productName}</p>
                        <p className="text-[11px] text-muted-foreground font-mono">HSN: {item.hsn}</p>
                      </div>
                      <span className="premium-badge bg-success/12 text-success text-[10px]">{item.gstRate}%</span>
                    </div>
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="text-muted-foreground">{`${withUnit(item)} × ${formatMoney(item.rate)}`}</span>
                      <span className="font-bold text-foreground">
                        {formatMoney(item.amount)} <span className="text-[10px] font-normal text-muted-foreground">incl. GST</span>
                      </span>
                    </div>
                    <div className="text-[11px] text-muted-foreground text-right">
                      Tax: {showIGST ? formatMoney(item.igst) : `${formatMoney(item.cgst)} + ${formatMoney(item.sgst)}`}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <table className="table-premium">
                <thead><tr>
                  <th>#</th><th>Product</th><th>HSN</th><th>GST%</th><th>Qty</th><th>Rate</th><th>Amount (incl. GST)</th><th>{showIGST ? "IGST" : "CGST/SGST"}</th>
                </tr></thead>
                <tbody>{inv.items.map((item, i) => (
                  <tr key={i}>
                    <td className="text-muted-foreground">{i + 1}</td>
                    <td className="font-medium text-foreground">{item.productName}</td>
                    <td className="font-mono text-muted-foreground text-[11px]">{item.hsn}</td>
                    <td><span className="premium-badge bg-success/12 text-success">{item.gstRate}%</span></td>
                    <td className="text-foreground font-medium">{withUnit(item)}</td>
                    <td className="text-foreground">{formatMoney(item.rate)}</td>
                    <td className="font-bold text-foreground">{formatMoney(item.amount)}</td>
                    <td className="text-muted-foreground">{showIGST ? formatMoney(item.igst) : `${formatMoney(item.cgst)} + ${formatMoney(item.sgst)}`}</td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </div>

          {/* Chart */}
          {inv.items.length > 1 && (
            <div className="elevated-card rounded-2xl p-5">
              <h2 className="text-[13px] font-display font-semibold text-foreground mb-3">Item Breakdown</h2>
              <div className="h-40">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={itemChartData}>
                    <XAxis dataKey="name" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} axisLine={false} tickLine={false} width={50} tickFormatter={(v) => `₹${(v / 1000).toFixed(0)}k`} />
                    <Tooltip contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: "12px", fontSize: "12px" }} formatter={(value: number) => formatMoney(value)} />
                    <Bar dataKey="amount" radius={[6, 6, 0, 0]} fill="hsl(var(--primary))" />
                    <Bar dataKey="tax" radius={[6, 6, 0, 0]} fill="hsl(var(--chart-3))" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </div>

        {/* Right Sidebar */}
        <div className="space-y-5">
          {/* Source image — populated by AI Import.
              `sourcePreview` is the JPEG-converted version we save
              alongside the original for browser-safe inline display
              (HEIC originals don't render in Chrome/Firefox).
              `sourceFile` is the untouched original — used for the
              Download button + the click-to-open-full-size link, so
              the audit trail stays bit-for-bit faithful. Falls back
              to sourceFile for the inline <img> on older imports
              that don't have a preview yet. */}
          {inv.sourceFile && (
            <div className="elevated-card rounded-2xl p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[13px] font-display font-semibold text-foreground flex items-center gap-2">
                  <ImageIcon className="w-4 h-4 text-chart-3" /> Source Image
                </h2>
                <a
                  href={inv.sourceFile}
                  download
                  className="text-[11px] text-primary font-semibold flex items-center gap-1 hover:underline"
                  title="Download original file"
                >
                  <Download className="w-3 h-3" /> Download
                </a>
              </div>
              <a href={inv.sourceFile} target="_blank" rel="noreferrer" className="block">
                <img
                  src={inv.sourcePreview || inv.sourceFile}
                  alt="Source invoice"
                  className="w-full rounded-lg border border-border/40 hover:border-primary/40 transition-colors"
                  onError={(e) => {
                    // Defensive fallback in case preview generation
                    // failed AND the original is HEIC — show the
                    // download CTA instead of a broken-image icon.
                    (e.target as HTMLImageElement).style.display = "none";
                    const fallback = (e.target as HTMLImageElement).nextElementSibling;
                    if (fallback) (fallback as HTMLElement).style.display = "flex";
                  }}
                />
                <div className="hidden flex-col items-center gap-2 py-8 text-muted-foreground text-[11px] text-center">
                  <ImageIcon className="w-10 h-10 opacity-40" />
                  <span>Preview unavailable — click "Download" above to view.</span>
                </div>
              </a>
              <p className="text-[10px] text-muted-foreground">
                Original uploaded for AI extraction · click image to open full size
              </p>
            </div>
          )}

          {/* Summary */}
          <div className="elevated-card rounded-2xl p-5 space-y-3">
            <h2 className="text-[13px] font-display font-semibold text-foreground">Financial Summary</h2>
            <div className="space-y-2 text-[13px]">
              {[
                { label: "Subtotal", value: formatMoney(inv.subtotal) },
                showIGST ? { label: "IGST", value: formatMoney(inv.totalIGST) } : null,
                !showIGST ? { label: "CGST", value: formatMoney(inv.totalCGST) } : null,
                !showIGST ? { label: "SGST", value: formatMoney(inv.totalSGST) } : null,
                { label: "Total Tax", value: formatMoney(inv.totalTax) },
                // The bill's rounding to its total (B-42).
                inv.roundedOff ? { label: roundOffLabel(inv.roundedOff), value: formatRoundOff(inv.roundedOff) } : null,
              ].filter(Boolean).map((row) => row && (
                <div key={row.label} className="flex justify-between"><span className="text-muted-foreground">{row.label}</span><span className="text-foreground">{row.value}</span></div>
              ))}
              <div className="border-t border-border/50 pt-3 flex justify-between font-bold">
                <span className="text-foreground">Grand Total</span>
                <span className="text-primary text-lg font-display">{formatMoney(inv.total)}</span>
              </div>
            </div>
          </div>

          {noteRows.length > 0 && (
            <div className="elevated-card rounded-2xl p-5 space-y-3">
              <h3 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">Credit notes on this bill</h3>
              <div className="space-y-2">
                {noteRows.map((n) => (
                  <Link key={n.id} to={`/billing/credit-note/${n.id}`} className="flex items-center justify-between p-2.5 rounded-xl hover:bg-secondary/30 transition-colors group">
                    <div>
                      <p className="text-[12px] font-semibold text-primary group-hover:underline font-mono">{n.note_number}</p>
                      <p className="text-[10px] text-muted-foreground">{formatDate(n.note_date)} · goods returned</p>
                    </div>
                    <span className="text-[12px] font-bold text-foreground tabular-nums">{formatMoney(Number(n.total_amount))}</span>
                  </Link>
                ))}
              </div>
            </div>
          )}

          {!isMobile && (
            <>
              <div className="elevated-card rounded-2xl p-5 space-y-2.5">
                <h3 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider mb-3">Quick Actions</h3>
                <Link to={printUrl} className="premium-btn-primary w-full text-[13px]"><Printer className="w-4 h-4" /> Print / PDF</Link>
                <Link to={`${printUrl}?share=1`} className="premium-btn-outline w-full text-[13px]"><Share2 className="w-4 h-4" /> Share PDF</Link>
                <button onClick={() => navigate(printUrl)} className="premium-btn-outline w-full text-[13px] border-success/30 text-success"><MessageCircle className="w-4 h-4" /> WhatsApp {customer?.mobile_number ? `(${customer.mobile_number})` : ""}</button>
                <Link to={printUrl} className="premium-btn-ghost w-full text-[13px]"><Download className="w-4 h-4" /> Download PDF</Link>
              </div>

              <div className="elevated-card rounded-2xl p-5 space-y-2 text-[13px]">
                <h3 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider mb-2">Details</h3>
                {[
                  { label: "Financial Year", value: inv.financialYear },
                  { label: "Type", value: inv.type },
                  // The tax the bill stores, not the prediction from its party (B-39).
                  { label: "GST Type", value: { IGST: "IGST (Interstate)", "CGST/SGST": "CGST/SGST (Intrastate)", "IGST and CGST/SGST": "IGST and CGST/SGST" }[gstTypeOf(inv)] },
                  // The place the sale records (B-05); none on a bill from before it was.
                  ...(inv.type === "OUTWARD" && inv.placeOfSupply ? [{ label: "Place of supply", value: placeLabel(inv.placeOfSupply) }] : []),
                  { label: "Items", value: pluralize(inv.items.length, "line item") },
                  { label: "Created", value: formatDate(inv.createdAt) },
                ].map((d) => (
                  <div key={d.label} className="flex justify-between"><span className="text-muted-foreground">{d.label}</span><span className="text-foreground font-medium">{d.value}</span></div>
                ))}
              </div>
            </>
          )}

          {customerInvoices.length > 0 && (
            <div className="elevated-card rounded-2xl p-5 space-y-3">
              <h3 className="text-[12px] font-semibold text-muted-foreground uppercase tracking-wider">Other invoices for {inv.customerName}</h3>
              <div className="space-y-2">
                {customerInvoices.map((ci) => (
                  <Link key={ci.id} to={`/billing/invoice/${ci.id}`} className="flex items-center justify-between p-2.5 rounded-xl hover:bg-secondary/30 transition-colors group">
                    <div>
                      <p className="text-[12px] font-semibold text-primary group-hover:underline">{ci.invoiceNumber}</p>
                      <p className="text-[10px] text-muted-foreground">{formatDate(ci.invoice_date || "")}</p>
                    </div>
                    <span className="text-[12px] font-bold text-foreground">{formatMoney(ci.total)}</span>
                  </Link>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Mobile Bottom Action Bar, at <body>: the page root animates in with
          a transform, which made it the bar's containing block (UX4). Just above the tab bar, as PR 3's save bars:
          at bottom-16 its buttons' lower edge sat 2 px under the tab bar, the inset's padding replacing py-3's. */}
      {isMobile && createPortal(
        <div className="fixed above-tab-bar left-0 right-0 z-40 bg-card/95 backdrop-blur-md border-t border-border/50 px-4 py-3">
          {/* Fits 320-390 px (D-37; review, m8): every button 12 px a side (!px-3: the premium buttons' px-4 and px-5
              beat a plain px-3, so the icon buttons were 48 px), 4 px gaps below 360 px, 6 from 360. Edit and Print
              still grow into any room. */}
          <div className="flex items-center gap-1 min-[360px]:gap-1.5">
            {canEdit && (locked ? (
              <button type="button" onClick={() => setLockShown(true)} className="premium-btn-outline flex-1 !px-3 text-[12px] h-10 border-primary/30 text-primary"><Pencil className="w-3.5 h-3.5" /> Edit</button>
            ) : (
              <Link to={editUrl} className="premium-btn-outline flex-1 !px-3 text-[12px] h-10 border-primary/30 text-primary"><Pencil className="w-3.5 h-3.5" /> Edit</Link>
            ))}
            <Link to={printUrl} className="premium-btn-primary flex-1 !px-3 text-[12px] h-10 bg-success"><Printer className="w-3.5 h-3.5" /> Print</Link>
            {ewayOpens && <button onClick={() => setShowEway(true)} className="premium-btn-outline h-10 !px-3 text-[12px] border-chart-2/30 text-chart-2" title="E-way Bill"><Truck className="w-3.5 h-3.5" /></button>}
            <button onClick={() => navigate(`${printUrl}?share=1`)} className="premium-btn-outline h-10 !px-3 text-[12px] border-success/30 text-success" title="WhatsApp"><MessageCircle className="w-3.5 h-3.5" /></button>
            {moreMenu("premium-btn-outline h-10 !px-3 text-[12px] border-border text-muted-foreground")}
          </div>
        </div>,
        document.body,
      )}

      {locked && (
        <AlertDialog open={lockShown} onOpenChange={setLockShown}>
          <AlertDialogContent className="glass-surface border-border/60 backdrop-blur-2xl rounded-2xl max-w-md">
            <AlertDialogHeader>
              <AlertDialogTitle className="text-foreground font-display text-lg">Bill {inv.invoiceNumber} can't be edited</AlertDialogTitle>
              <AlertDialogDescription asChild>
                <div className="text-muted-foreground text-[13px] leading-relaxed"><BillLock documents={inv.documents!} /></div>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="mt-2">
              <AlertDialogAction className="rounded-xl text-[13px] px-5 bg-primary text-primary-foreground hover:brightness-110">OK</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      <DeleteConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        itemName={deleteName}
        itemType="Invoice"
        onConfirm={() => void handleDelete()}
      />
    </div>
  );
}
