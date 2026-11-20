"""Sales reconciliation endpoint — thin ORM adapter over billing.reconciliation."""

import re

from django.utils.dateparse import parse_date
from rest_framework.response import Response
from rest_framework.views import APIView

from billing.models import CreditNote, Invoice
from billing.reconciliation import QUARTER_LABELS, fy_bounds, payment_split, reconcile
from billing.tax_rules import line_taxable

from .permissions import RoleBasedPermission

_FY_RE = re.compile(r"^(20\d{2})-(\d{2})$")


def _rows(qs):
    """Each outward invoice as the reconciliation service reads it."""
    return [
        {
            "id": inv.id,
            "invoice_number": inv.invoice_number,
            "invoice_date": inv.invoice_date,
            # As on the bill: a filed month reconciles as it was filed (C-23).
            "customer_gstin": inv.party_gstin,
            "payment_mode": inv.payment_mode or "",
            "total_amount": inv.total_amount or 0,
            "round_off": inv.round_off or 0,
            "lines": [
                {
                    # As stored, as every return reads it (review of G6).
                    "taxable": line_taxable(li),
                    "cgst": li.cgst or 0,
                    "sgst": li.sgst or 0,
                    "igst": li.igst or 0,
                    "rate": li.gst_tax_rate or 0,
                }
                for li in inv.lineitem_set.all()
            ],
        }
        for inv in qs.prefetch_related("lineitem_set")
    ]


def _note_rows(qs):
    """Each credit note as the reconciliation reads it: by its own date, in
    the B2B or B2C of the bill it credits, as it is filed (I5, C2)."""
    return [
        {
            "note_date": note.note_date,
            "customer_gstin": note.invoice.party_gstin,
            "lines": [
                {"taxable": line_taxable(li), "cgst": li.cgst or 0, "sgst": li.sgst or 0, "igst": li.igst or 0,
                 "rate": li.gst_tax_rate or 0}
                for li in note.lines.all()
            ],
        }
        for note in qs.select_related("invoice").prefetch_related("lines")
    ]


class ReconciliationView(APIView):
    permission_classes = [RoleBasedPermission]

    def get(self, request):
        fy = (request.query_params.get("fy") or "").strip()
        m = _FY_RE.match(fy)
        if not m or (int(m.group(1)) + 1) % 100 != int(m.group(2)):
            return Response({"error": "fy must look like 2025-26."}, status=400)
        start, end = fy_bounds(fy)

        sales = Invoice.objects.filter(type_of_invoice="outward")
        notes = CreditNote.objects.filter(note_date__gte=start, note_date__lte=end)
        business_id = request.query_params.get("business_id")
        if business_id:
            sales = sales.filter(business_id=business_id)
            notes = notes.filter(business_id=business_id)

        result = reconcile(fy, _rows(sales.filter(invoice_date__gte=start, invoice_date__lte=end)), _note_rows(notes))
        # The cash/bank split of the dates asked for, when they are, whatever
        # the year: the GST page's monthly CSV carried the whole year's (C-22).
        # The year's figures and checks stay the year's.
        modes = result.modes
        split_start, split_end = request.query_params.get("start_date"), request.query_params.get("end_date")
        if split_start and split_end:
            try:
                first, last = parse_date(split_start), parse_date(split_end)
            except ValueError:  # a day the month hasn't got
                first = last = None
            if not (first and last):
                return Response({"error": "start_date and end_date must look like 2025-09-01."}, status=400)
            modes = payment_split(_rows(sales.filter(invoice_date__gte=first, invoice_date__lte=last)))

        def cell(c):
            d = c.as_dict()
            return {k: str(v) for k, v in d.items()}

        # GSTR-3B is net of the credit notes, the rows that take them off
        # beside it: in all, and against B2B and B2C bills (I5).
        def cells(period):
            return {sec: cell(result.rollup[sec][period]) for sec in result.rollup}

        quarters = [
            {
                "label": f"{QUARTER_LABELS[q]} {str(start.year)[2:] if q < 4 else str(end.year)[2:]}",
                **cells(q),
                "invoice_count": result.invoice_counts[q]["in"],
            }
            for q in (1, 2, 3, 4)
        ]

        return Response({
            "fy": fy,
            "quarters": quarters,
            "total": {**cells("FY"), "invoice_count": result.invoice_counts["FY"]["in"]},
            "payment_split": [
                {
                    "mode": b.mode,
                    "gross": str(b.gross),
                    "taxable": str(b.taxable),
                    "cgst": str(b.cgst),
                    "sgst": str(b.sgst),
                    "igst": str(b.igst),
                    "round_off": str(b.round_off),
                    "invoice_count": b.invoice_count,
                    "share_pct": str(b.share_pct),
                }
                for b in modes
            ],
            "checks": [
                {
                    "id": c.id,
                    "label": c.label,
                    "period": c.period,
                    "expected": str(c.expected),
                    "actual": str(c.actual),
                    "difference": str(c.difference),
                    "status": c.status,
                }
                for c in result.checks
            ],
        })
