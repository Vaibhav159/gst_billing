import { useState } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import { ArrowLeft, Download, Loader2, FileWarning, Pencil, Trash2 } from "lucide-react";
import Breadcrumbs from "@/components/Breadcrumbs";
import DeleteConfirmDialog from "@/components/DeleteConfirmDialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { useInwardBill } from "@/hooks/useInwardBills";
import { useIsMobile } from "@/hooks/use-mobile";
import { usePermission } from "@/hooks/usePermission";
import { useToast } from "@/hooks/use-toast";
import api from "@/utils/api";
import { deleteWithFeedback, invoiceDeleteName } from "@/utils/deleteFeedback";
import { rateToPercent } from "@/utils/gstRate";
import { formatDate } from "@/utils/mockData";
import { cn } from "@/utils/utils";
import { formatMoney, formatRate, formatRoundOff, roundOffLabel } from "@/utils/money";

export default function InwardBillDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const { toast } = useToast();
  // Who may edit and delete, as on the bill page (C-24): this page had neither.
  const { canEdit, canDelete } = usePermission();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { bill, loading, error } = useInwardBill(id);

  if (loading) {
    return <div className="py-20 text-center text-muted-foreground"><Loader2 className="h-6 w-6 animate-spin inline" /></div>;
  }
  if (error || !bill) {
    return (
      <div className="py-20 text-center text-muted-foreground">
        <FileWarning className="h-8 w-8 mx-auto mb-2 opacity-50" />
        {error || "Inward bill not found."}
        <div className="mt-3"><Button variant="outline" onClick={() => navigate("/billing/inward-bills")}>Back to list</Button></div>
      </div>
    );
  }

  const fileUrl = bill.source_file_url;
  const isPdf = !!fileUrl && /\.pdf(\?|$)/i.test(fileUrl);
  // Named in full, as the bill page names a bill it deletes (UX5).
  const deleteName = invoiceDeleteName({
    businessName: bill.business_name, invoiceNumber: bill.invoice_number, invoice_date: bill.invoice_date,
    customerName: bill.supplier?.name, total: parseFloat(bill.total_amount) || 0,
  });
  // A refusal (a filed month) toasts the server's reason and stays here; done, back to the register.
  const handleDelete = async () => {
    setConfirmDelete(false);
    if (await deleteWithFeedback(() => api.delete(`invoices/${bill.id}/`), toast, { label: "Purchase", name: deleteName })) {
      navigate("/billing/inward-bills");
    }
  };

  return (
    // The page margin every other page has (UX6): without it, and with the
    // implicit grid column below, a phone cut the totals at the screen edge.
    <div className={cn("space-y-5", isMobile ? "p-4 pb-24" : "p-6 lg:p-8")}>
      <Breadcrumbs items={[{ label: "Inward Bills", href: "/billing/inward-bills" }, { label: `#${bill.invoice_number}` }]} />
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon" onClick={() => navigate("/billing/inward-bills")}><ArrowLeft className="h-4 w-4" /></Button>
          <div>
            <h1 className="text-xl font-semibold">#{bill.invoice_number}</h1>
            <p className="text-sm text-muted-foreground">{bill.supplier?.name || "—"} → {bill.business_name}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {fileUrl && (
            <a href={fileUrl} target="_blank" rel="noreferrer">
              <Button variant="outline"><Download className="h-4 w-4 mr-1.5" /> Download original</Button>
            </a>
          )}
          {/* The form the bill page's Edit opens (C-24), which comes back here after a save or Cancel. */}
          {canEdit && (
            <Button variant="outline" asChild className="border-primary/50 text-primary hover:text-primary">
              <Link to={`/billing/invoice/edit/${bill.id}`} state={{ fromPurchase: true }}><Pencil className="h-4 w-4 mr-1.5" /> Edit</Link>
            </Button>
          )}
          {canDelete && (
            <Button variant="outline" onClick={() => setConfirmDelete(true)} className="border-destructive/40 text-destructive hover:text-destructive">
              <Trash2 className="h-4 w-4 mr-1.5" /> Delete
            </Button>
          )}
        </div>
      </div>

      {/* grid-cols-1: an implicit column grew to the line table's width, so
          the table's own scroll never engaged and the page scrolled instead. */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Recorded data */}
        <div className="space-y-4">
          <div className="rounded-lg border bg-card p-4 grid grid-cols-2 gap-y-2 text-sm">
            <Meta label="Supplier" value={bill.supplier?.name || "—"} />
            <Meta label="Supplier GSTIN" value={bill.supplier?.gst_number || "—"} />
            <Meta label="Firm" value={bill.business_name} />
            <Meta label="Date" value={formatDate(bill.invoice_date)} />
            <Meta label="Tax type" value={bill.is_igst_applicable ? "Inter-state (IGST)" : "Intra-state (CGST+SGST)"} />
          </div>

          {/* Phones get one row per line, as the register gets cards: the
              five-column table hid each line's Amount past the card's edge. */}
          {isMobile ? (
            <div className="rounded-lg border bg-card divide-y text-sm">
              {bill.line_items.map((l) => (
                <div key={l.id} className="p-3 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium">{l.product_name}</p>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      HSN {l.hsn_code || "—"} · {parseFloat(l.quantity)} {l.unit} × {formatRate(parseFloat(l.rate))} · GST {rateToPercent(l.gst_tax_rate)}%
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="font-medium tabular-nums">{formatMoney(parseFloat(l.amount))}</p>
                    <p className="text-[10px] text-muted-foreground">incl. GST</p>
                  </div>
                </div>
              ))}
            </div>
          ) : (
          <div className="rounded-lg border bg-card overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Item</TableHead>
                  <TableHead>HSN</TableHead>
                  <TableHead className="text-right">Qty</TableHead>
                  <TableHead className="text-right">Rate</TableHead>
                  {/* The line's rate as stored, and that its amount holds the GST (C-24). */}
                  <TableHead className="text-right">GST %</TableHead>
                  <TableHead className="text-right">Amount (incl. GST)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {bill.line_items.map((l) => (
                  <TableRow key={l.id}>
                    <TableCell>{l.product_name}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{l.hsn_code}</TableCell>
                    <TableCell className="text-right tabular-nums">{parseFloat(l.quantity)} {l.unit}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatRate(parseFloat(l.rate))}</TableCell>
                    <TableCell className="text-right tabular-nums">{rateToPercent(l.gst_tax_rate)}%</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(parseFloat(l.amount))}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          )}

          <div className="rounded-lg border bg-card p-4 space-y-1 text-sm">
            <SumRow label="Taxable" value={bill.taxable} />
            {bill.is_igst_applicable ? (
              <SumRow label="IGST" value={bill.igst} />
            ) : (
              <>
                <SumRow label="CGST" value={bill.cgst} />
                <SumRow label="SGST" value={bill.sgst} />
              </>
            )}
            {/* The supplier's rounding, as on their bill (B-42): a GSTR-2A purchase's value holds it. */}
            {parseFloat(bill.round_off ?? "0") ? (
              <div className="flex justify-between text-muted-foreground">
                <span>{roundOffLabel(parseFloat(bill.round_off ?? "0"))}</span>
                <span className="tabular-nums">{formatRoundOff(parseFloat(bill.round_off ?? "0"))}</span>
              </div>
            ) : null}
            <div className="flex justify-between font-semibold text-base pt-1.5 border-t">
              <span>Total</span>
              <span className="tabular-nums">{formatMoney(parseFloat(bill.total_amount))}</span>
            </div>
          </div>
        </div>

        {/* Original file */}
        <div className="rounded-lg border bg-card p-2 min-h-[400px] flex flex-col">
          <div className="px-2 py-1.5 text-xs text-muted-foreground flex items-center justify-between">
            <span>Original bill</span>
            {bill.has_file && <Badge variant="outline" className="text-[10px]">on file</Badge>}
          </div>
          <div className="flex-1 flex items-center justify-center overflow-auto">
            {!fileUrl ? (
              <span className="text-sm text-muted-foreground">No file attached.</span>
            ) : isPdf ? (
              <iframe title="bill" src={fileUrl} className="w-full h-[560px] rounded" />
            ) : (
              <img src={bill.source_preview_url || fileUrl} alt="bill" className="max-w-full max-h-[560px] rounded object-contain" />
            )}
          </div>
        </div>
      </div>

      <DeleteConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        itemName={deleteName}
        itemType="Purchase"
        onConfirm={() => void handleDelete()}
      />
    </div>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-medium">{value}</div>
    </div>
  );
}

function SumRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between text-muted-foreground">
      <span>{label}</span>
      <span className="tabular-nums">{formatMoney(parseFloat(value))}</span>
    </div>
  );
}
