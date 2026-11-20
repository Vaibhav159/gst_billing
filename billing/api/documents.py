"""The documents beside the bills: saved drafts, delivery challans and credit notes.

Each lives in its own tables and is read only here, so a draft or a challan
can't reach a total, a return, a report or the CA's Excel. A credit note is
filed: `billing/services/gstr1.py` reads it into GSTR-1 and the summaries.
A bill made from a draft or from a challan's pieces goes through the invoice
API as any bill; `consume_for_bill` does the rest in the same transaction.
"""

from __future__ import annotations

import json
import re
from datetime import date
from decimal import Decimal, InvalidOperation

from django.db import IntegrityError, transaction
from django.db.models import Exists, OuterRef, Q, Sum
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import APIException, ValidationError
from rest_framework.pagination import PageNumberPagination
from rest_framework.permissions import BasePermission
from rest_framework.response import Response

from billing.api.mixins import AuditLogMixin
from billing.api.permissions import RoleBasedPermission, get_user_role
from billing.constants import INVOICE_TYPE_OUTWARD
from billing.models import (
    BillDraft,
    CreditNote,
    CreditNoteLine,
    DeliveryChallan,
    DeliveryChallanLine,
    Invoice,
)
from billing.party import PARTY_FIELDS
from billing.period_lock import assert_period_unlocked
from billing.services.credit_notes import credit_deadline, line_share, note_total
from billing.services.gstr1 import document_series
from billing.services.line_items import build_line_items
from billing.tax_rules import line_taxable, place_of_supply_problem

LINE_FIELDS = ("product_name", "hsn_code", "unit", "gst_tax_rate", "quantity", "rate", "cgst", "sgst", "igst", "amount")
DRAFT_LIMIT = 64 * 1024  # bytes of JSON: a bill of a few hundred lines
SIX_MONTHS = 6


class Conflict(APIException):
    status_code = 409
    default_code = "conflict"


class Pages(PageNumberPagination):
    page_size = 50
    page_size_query_param = "page_size"
    max_page_size = 500


def _day(value, field):
    """A date from a request, or a 400 naming the field."""
    if isinstance(value, date):
        return value
    parsed = parse_date(str(value or "").strip()) if value else None
    if parsed is None:
        raise ValidationError({field: "Give a date (YYYY-MM-DD)."})
    return parsed


def fy_start(day: date) -> date:
    return date(day.year if day.month >= 4 else day.year - 1, 4, 1)


def next_number(model, number_field, date_field, business_id, day, code):
    """The next number of the app's own series for a firm's FY: `DC/2026-27/15`.
    A typed paper number of another shape is its own series and moves nothing."""
    start = fy_start(day)
    fy = f"{start.year}-{str(start.year + 1)[2:]}"
    pattern = re.compile(rf"^{code}/{fy}/(\d+)$")
    numbers = model.objects.filter(
        business_id=business_id, **{f"{date_field}__gte": start, f"{date_field}__lt": date(start.year + 1, 4, 1)}
    ).values_list(number_field, flat=True)
    top = max((int(m.group(1)) for n in numbers if (m := pattern.match((n or "").strip()))), default=0)
    return f"{code}/{fy}/{top + 1}"


def add_months(day: date, months: int) -> date:
    month = day.month - 1 + months
    year, month = day.year + month // 12, month % 12 + 1
    last = [31, 29 if year % 4 == 0 and (year % 100 or year % 400 == 0) else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    return date(year, month, min(day.day, last[month - 1]))


def _who(user):
    if not user:
        return ""
    return user.get_full_name() or user.username


def _decimal(value, field):
    try:
        return Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        raise ValidationError({field: f"{value!r} isn't a number."}) from None


def _line_snapshot(lines):
    return [{f: str(getattr(line, f)) for f in LINE_FIELDS} for line in lines]


# ── Saved drafts ───────────────────────────────────────────────────────────


class DraftPermission(BasePermission):
    """Editors and admins. A draft is working paper, not a record, so an
    editor may delete one too; a viewer sees none."""

    def has_permission(self, request, view):
        return get_user_role(request.user) in ("admin", "editor")


class BillDraftSerializer(serializers.ModelSerializer):
    created_by_name = serializers.SerializerMethodField()
    updated_by_name = serializers.SerializerMethodField()
    business_name = serializers.CharField(source="business.name", read_only=True, default="")

    class Meta:
        model = BillDraft
        fields = ["id", "business", "business_name", "customer", "label", "invoice_number", "invoice_date",
                  "data", "total", "version", "created_by_name", "updated_by_name", "created_at", "updated_at"]
        read_only_fields = ["version", "created_at", "updated_at"]

    def get_created_by_name(self, obj):
        return _who(obj.created_by)

    def get_updated_by_name(self, obj):
        return _who(obj.updated_by)

    def validate_data(self, value):
        if not isinstance(value, dict):
            raise ValidationError("A draft holds the bill form.")
        if len(json.dumps(value)) > DRAFT_LIMIT:
            raise ValidationError("This draft is too big to keep. Make the bill, or split it.")
        return value


class BillDraftViewSet(AuditLogMixin, viewsets.ModelViewSet):
    """Bills saved part-made by the Save draft button, shared by the shop.
    A save sends the version it opened: one made over someone else's is a 409."""

    queryset = BillDraft.objects.select_related("business", "created_by", "updated_by")
    serializer_class = BillDraftSerializer
    permission_classes = [DraftPermission]
    pagination_class = None
    audit_entity = "bill_draft"

    def perform_create(self, serializer):
        serializer.validated_data.update(created_by=self.request.user, updated_by=self.request.user)
        super().perform_create(serializer)

    def perform_update(self, serializer):
        sent = self.request.data.get("version")
        if sent in (None, ""):
            raise ValidationError({"version": "Send the version of the draft you opened."})
        with transaction.atomic():
            current = BillDraft.objects.select_for_update(of=("self",)).select_related("updated_by").get(
                pk=serializer.instance.pk)
            if str(sent) != str(current.version):
                when = timezone.localtime(current.updated_at).strftime("%-I:%M %p, %-d %b").replace("AM", "am").replace("PM", "pm")
                raise Conflict({
                    "error": "draft_changed",
                    "detail": f"{_who(current.updated_by) or 'Someone'} changed this draft at {when}. "
                              "Reload it, or save yours as a new draft.",
                    "version": current.version,
                })
            serializer.validated_data.update(updated_by=self.request.user, version=current.version + 1)
            super().perform_update(serializer)


def use_draft(draft_id):
    """The draft a bill was made from goes, in the bill's transaction. One
    already gone was billed or deleted by someone else: stop, so a draft is
    never billed twice."""
    draft = BillDraft.objects.select_for_update().filter(pk=draft_id).first()
    if draft is None:
        raise Conflict({"error": "draft_gone",
                        "detail": "This draft is gone: someone made it into a bill or deleted it. Check the bills first."})
    draft.delete()


# ── Delivery challans ──────────────────────────────────────────────────────


class ChallanLineSerializer(serializers.ModelSerializer):
    taxable = serializers.SerializerMethodField()
    state = serializers.CharField(read_only=True)
    invoice_number = serializers.CharField(source="invoice.invoice_number", read_only=True, default="")
    invoice_date = serializers.DateField(source="invoice.invoice_date", read_only=True, default=None)

    class Meta:
        model = DeliveryChallanLine
        fields = ["id", *LINE_FIELDS, "taxable", "position", "state", "invoice", "invoice_number",
                  "invoice_date", "returned_on"]

    def get_taxable(self, obj):
        return str(line_taxable(obj))


class ChallanSerializer(serializers.ModelSerializer):
    lines = ChallanLineSerializer(many=True, read_only=True)
    business_name = serializers.CharField(source="business.name", read_only=True)
    created_by_name = serializers.SerializerMethodField()
    pieces = serializers.SerializerMethodField()
    with_buyer = serializers.SerializerMethodField()
    value_with_buyer = serializers.SerializerMethodField()
    value = serializers.SerializerMethodField()
    status = serializers.SerializerMethodField()
    due_date = serializers.SerializerMethodField()

    class Meta:
        model = DeliveryChallan
        fields = ["id", "business", "business_name", "customer", *PARTY_FIELDS, "place_of_supply",
                  "challan_number", "challan_date", "note", "lines", "pieces", "with_buyer", "value",
                  "value_with_buyer", "status", "due_date", "created_by_name", "created_at", "updated_at"]

    def get_created_by_name(self, obj):
        return _who(obj.created_by)

    def get_pieces(self, obj):
        return len(obj.lines.all())

    def get_with_buyer(self, obj):
        return sum(1 for line in obj.lines.all() if line.state == "with_buyer")

    def get_value(self, obj):
        return str(sum((line_taxable(line) for line in obj.lines.all()), Decimal("0")))

    def get_value_with_buyer(self, obj):
        return str(sum((line_taxable(line) for line in obj.lines.all() if line.state == "with_buyer"), Decimal("0")))

    def get_status(self, obj):
        return "open" if self.get_with_buyer(obj) else "closed"

    def get_due_date(self, obj):
        # s.31(7): goods sent on approval and kept are supplied six months from removal at the latest.
        return add_months(obj.challan_date, SIX_MONTHS).isoformat()


class ChallanHeaderSerializer(serializers.ModelSerializer):
    class Meta:
        model = DeliveryChallan
        fields = ["business", "customer", "challan_number", "challan_date", "place_of_supply", "note"]

    def validate_challan_number(self, value):
        value = (value or "").strip()
        if not value:
            raise ValidationError("Give the challan a number: the app's next, or the paper challan's.")
        return value

    def validate_place_of_supply(self, value):
        problem = place_of_supply_problem((value or "").strip())
        if problem:
            raise ValidationError(problem)
        return (value or "").strip()


def _stand_in(challan):
    """An unsaved sale with the challan's firm, party and place, for the bill
    form's line builder: a challan's lines are worked out as a bill's are."""
    invoice = Invoice(business=challan.business, customer=challan.customer,
                      place_of_supply=challan.place_of_supply, type_of_invoice=INVOICE_TYPE_OUTWARD)
    for field in PARTY_FIELDS:
        setattr(invoice, field, getattr(challan, field))
    return invoice


def _challan_lines(challan, items):
    if not items:
        raise ValidationError({"lines": "Add at least one piece."})
    rows, _ = build_line_items(_stand_in(challan), items, source="form")
    return [DeliveryChallanLine(challan=challan, position=i, workspace_id=challan.workspace_id,
                                **{f: getattr(row, f) for f in LINE_FIELDS})
            for i, row in enumerate(rows)]


DUPLICATE_CHALLAN = {"error": "duplicate_challan_number",
                     "detail": "A challan with this number already exists for this firm in the same financial year."}


class DeliveryChallanViewSet(AuditLogMixin, viewsets.ModelViewSet):
    """Goods sent on approval. Not a sale and in no return: a piece reaches
    the books only when a bill is made for it. Editors make challans and mark
    pieces back; admins delete one with nothing billed or back."""

    serializer_class = ChallanSerializer
    permission_classes = [RoleBasedPermission]
    pagination_class = Pages
    audit_entity = "challan"
    queryset = DeliveryChallan.objects.all()

    def get_queryset(self):
        qs = DeliveryChallan.objects.select_related("business", "created_by").prefetch_related("lines__invoice")
        p = self.request.query_params
        if p.get("business"):
            qs = qs.filter(business_id=p["business"])
        if p.get("customer"):
            qs = qs.filter(customer_id=p["customer"])
        if p.get("date_from"):
            qs = qs.filter(challan_date__gte=_day(p["date_from"], "date_from"))
        if p.get("date_to"):
            qs = qs.filter(challan_date__lte=_day(p["date_to"], "date_to"))
        if p.get("search"):
            term = p["search"].strip()
            qs = qs.filter(Q(challan_number__icontains=term) | Q(party_name__icontains=term))
        open_line = DeliveryChallanLine.objects.filter(challan=OuterRef("pk"), invoice__isnull=True, returned_on__isnull=True)
        if p.get("status") == "open":
            qs = qs.filter(Exists(open_line))
        elif p.get("status") == "closed":
            qs = qs.filter(~Exists(open_line))
        return qs

    def get_entity_name(self, instance):
        return f"Challan {instance.challan_number} · {instance.party_name}"

    def _full_snapshot(self, instance):
        data = super()._full_snapshot(instance)
        data["lines"] = _line_snapshot(instance.lines.all())
        return data

    def _settled(self, challan):
        return any(line.state != "with_buyer" for line in challan.lines.all())

    def create(self, request, *args, **kwargs):
        header = ChallanHeaderSerializer(data=request.data)
        header.is_valid(raise_exception=True)
        try:
            with transaction.atomic():
                challan = DeliveryChallan(**header.validated_data, created_by=request.user)
                challan.save()
                DeliveryChallanLine.objects.bulk_create(_challan_lines(challan, request.data.get("lines") or []))
        except IntegrityError:
            raise Conflict(DUPLICATE_CHALLAN) from None
        self._log("created", challan, request.user, snapshot=self._full_snapshot(challan))
        return Response(ChallanSerializer(self.get_queryset().get(pk=challan.pk)).data, status=201)

    def update(self, request, *args, **kwargs):
        challan = self.get_object()
        if self._settled(challan):
            raise Conflict({"error": "challan_settled",
                            "detail": "A piece on this challan is billed or came back, so it can't be changed. "
                                      "Make a new challan for anything else."})
        header = ChallanHeaderSerializer(challan, data=request.data, partial=kwargs.get("partial", False))
        header.is_valid(raise_exception=True)
        before = self._full_snapshot(challan)
        try:
            with transaction.atomic():
                moved = "customer" in header.validated_data and header.validated_data["customer"].pk != challan.customer_id
                for field, value in header.validated_data.items():
                    setattr(challan, field, value)
                if moved:
                    challan.copy_party()
                challan.save()
                if "lines" in request.data:
                    challan.lines.all().delete()
                    DeliveryChallanLine.objects.bulk_create(_challan_lines(challan, request.data.get("lines") or []))
        except IntegrityError:
            raise Conflict(DUPLICATE_CHALLAN) from None
        self._log("updated", challan, request.user, details="Updated the challan", snapshot=before)
        return Response(ChallanSerializer(self.get_queryset().get(pk=challan.pk)).data)

    def perform_destroy(self, instance):
        if self._settled(instance):
            raise Conflict({"error": "challan_settled",
                            "detail": "A piece on this challan is billed or came back, so the challan stays on file."})
        super().perform_destroy(instance)

    @action(detail=False, methods=["get"])
    def next_number(self, request):
        business_id = request.query_params.get("business_id")
        if not business_id:
            raise ValidationError({"business_id": "Pick the firm."})
        day = _day(request.query_params.get("date") or timezone.localdate(), "date")
        return Response({"next_number": next_number(DeliveryChallan, "challan_number", "challan_date",
                                                    business_id, day, "DC")})

    @action(detail=True, methods=["post"])
    def return_lines(self, request, pk=None):
        """Pieces that came back: `all`, or `line_ids`, on `returned_on`. A
        `returned_on` of null puts pieces marked back with the buyer again."""
        challan = self.get_object()
        raw = request.data.get("returned_on", "missing")
        undo = raw is None
        returned_on = None if undo else _day(raw if raw != "missing" else timezone.localdate(), "returned_on")
        if returned_on and returned_on < challan.challan_date:
            raise ValidationError({"returned_on": f"Pieces can't come back before the challan's date, "
                                                  f"{challan.challan_date:%d %b %Y}."})
        with transaction.atomic():
            lines = DeliveryChallanLine.objects.select_for_update().filter(challan=challan, invoice__isnull=True)
            if not request.data.get("all"):
                ids = [int(i) for i in request.data.get("line_ids") or []]
                if not ids:
                    raise ValidationError({"line_ids": "Tick the pieces that came back."})
                lines = lines.filter(id__in=ids)
            lines = lines.filter(returned_on__isnull=not undo)
            count = lines.update(returned_on=returned_on, updated_at=timezone.now())
        if count:
            what = "with the buyer again" if undo else f"back on {returned_on:%d %b %Y}"
            self._log("updated", challan, request.user, details=f"{count} piece(s) marked {what}")
        return Response(ChallanSerializer(self.get_queryset().get(pk=challan.pk)).data)

    @action(detail=False, methods=["get"])
    def summary(self, request):
        """A firm's challan numbers for a period, as GSTR-1's Table 13 would
        list them. The app files no challan (the user's choice, 20 Nov 2026);
        this is for the CA to add the row by hand if they file one."""
        business_id = request.query_params.get("business")
        if not business_id:
            raise ValidationError({"business": "Pick the firm."})
        qs = DeliveryChallan.objects.filter(business_id=business_id)
        if request.query_params.get("date_from"):
            qs = qs.filter(challan_date__gte=_day(request.query_params["date_from"], "date_from"))
        if request.query_params.get("date_to"):
            qs = qs.filter(challan_date__lte=_day(request.query_params["date_to"], "date_to"))
        numbers = list(qs.order_by("challan_date", "id").values_list("challan_number", flat=True))
        return Response({"count": len(numbers), "series": document_series(numbers)})


def bill_challan_lines(invoice, wanted):
    """Mark the pieces a bill was made for as billed, in the bill's
    transaction. Part of a piece kept splits it: the kept part is billed, the
    rest stays with the buyer, their money adding up to the piece's."""
    try:
        ids = [int(w["id"]) for w in wanted]
    except (KeyError, TypeError, ValueError):
        raise ValidationError({"challan_lines": "Each piece needs its id."}) from None
    found = {line.id: line for line in
             DeliveryChallanLine.objects.select_for_update().select_related("challan").filter(id__in=ids)}
    for want in wanted:
        line = found.get(int(want["id"]))
        if line is None:
            raise ValidationError({"challan_lines": "A piece on the challan is no longer on file. Reload the challan."})
        challan = line.challan
        if line.invoice_id or line.returned_on:
            raise Conflict({"error": "challan_piece_taken",
                            "detail": f'"{line.product_name}" on challan {challan.challan_number} is already billed '
                                      "or came back. Reload the challan."})
        if (challan.business_id, challan.customer_id) != (invoice.business_id, invoice.customer_id):
            raise ValidationError({"challan_lines": f"Challan {challan.challan_number} is {challan.party_name}'s, "
                                                    "from its own firm: the bill must be the same."})
        if invoice.type_of_invoice != INVOICE_TYPE_OUTWARD:
            raise ValidationError({"challan_lines": "Pieces on a challan are billed by a sale."})
        if invoice.invoice_date < challan.challan_date:
            raise ValidationError({"challan_lines": f"The bill can't be dated before challan {challan.challan_number} "
                                                    f"({challan.challan_date:%d %b %Y})."})
        kept = _decimal(want.get("quantity") or line.quantity, "challan_lines")
        if kept <= 0 or kept > line.quantity or kept != kept.quantize(Decimal("0.001")):
            raise ValidationError({"challan_lines": f'"{line.product_name}": keep more than 0 and at most '
                                                    f"{line.quantity} {line.unit}, to 3 decimals."})
        if kept < line.quantity:
            share = line_share(line, kept)
            rest = DeliveryChallanLine(challan=challan, position=line.position, workspace_id=line.workspace_id,
                                       **{f: getattr(line, f) for f in LINE_FIELDS})
            rest.quantity = line.quantity - kept
            for money in ("cgst", "sgst", "igst", "amount"):
                setattr(rest, money, getattr(line, money) - share[money])
                setattr(line, money, share[money])
            line.quantity = kept
            rest.save()
        line.invoice = invoice
        line.save()


def consume_for_bill(data, invoice):
    """What a new bill was made from, settled in its transaction: the draft
    it was finished from goes, and the challan pieces it bills are marked."""
    if data.get("draft_id"):
        use_draft(data["draft_id"])
    if data.get("challan_lines"):
        bill_challan_lines(invoice, list(data["challan_lines"]))


# ── Credit notes ───────────────────────────────────────────────────────────


class CreditNoteLineSerializer(serializers.ModelSerializer):
    taxable = serializers.SerializerMethodField()

    class Meta:
        model = CreditNoteLine
        fields = ["id", "source_line_id", *LINE_FIELDS, "taxable", "position"]

    def get_taxable(self, obj):
        return str(line_taxable(obj))


class CreditNoteSerializer(serializers.ModelSerializer):
    lines = CreditNoteLineSerializer(many=True, read_only=True)
    business_name = serializers.CharField(source="business.name", read_only=True)
    invoice_number = serializers.CharField(source="invoice.invoice_number", read_only=True)
    invoice_date = serializers.DateField(source="invoice.invoice_date", read_only=True)
    created_by_name = serializers.SerializerMethodField()
    taxable = serializers.SerializerMethodField()
    cgst = serializers.SerializerMethodField()
    sgst = serializers.SerializerMethodField()
    igst = serializers.SerializerMethodField()

    class Meta:
        model = CreditNote
        fields = ["id", "business", "business_name", "customer", "invoice", "invoice_number", "invoice_date",
                  "note_number", "note_date", "reason", *PARTY_FIELDS, "place_of_supply", "round_off",
                  "total_amount", "taxable", "cgst", "sgst", "igst", "lines", "created_by_name", "created_at"]

    def get_created_by_name(self, obj):
        return _who(obj.created_by)

    def get_taxable(self, obj):
        return str(sum((line_taxable(line) for line in obj.lines.all()), Decimal("0")))

    def _head(self, obj, head):
        return str(sum((getattr(line, head) for line in obj.lines.all()), Decimal("0")))

    def get_cgst(self, obj):
        return self._head(obj, "cgst")

    def get_sgst(self, obj):
        return self._head(obj, "sgst")

    def get_igst(self, obj):
        return self._head(obj, "igst")


class CreditNoteViewSet(AuditLogMixin, viewsets.ModelViewSet):
    """Goods that came back after a sale. Made from the bill's lines and the
    amount of each that came back; the money is the bill's, pro rata. Not
    edited: an admin deletes one in an open month and it is made again."""

    serializer_class = CreditNoteSerializer
    permission_classes = [RoleBasedPermission]
    pagination_class = Pages
    audit_entity = "credit_note"
    http_method_names = ["get", "post", "delete", "head", "options"]
    queryset = CreditNote.objects.all()

    def get_queryset(self):
        qs = CreditNote.objects.select_related("business", "invoice", "created_by").prefetch_related("lines")
        p = self.request.query_params
        for param, field in (("business", "business_id"), ("customer", "customer_id"), ("invoice", "invoice_id")):
            if p.get(param):
                qs = qs.filter(**{field: p[param]})
        if p.get("date_from"):
            qs = qs.filter(note_date__gte=_day(p["date_from"], "date_from"))
        if p.get("date_to"):
            qs = qs.filter(note_date__lte=_day(p["date_to"], "date_to"))
        if p.get("search"):
            term = p["search"].strip()
            qs = qs.filter(Q(note_number__icontains=term) | Q(party_name__icontains=term)
                           | Q(invoice__invoice_number__icontains=term))
        return qs

    def get_entity_name(self, instance):
        return f"Credit note {instance.note_number} · {instance.party_name}"

    def _full_snapshot(self, instance):
        data = super()._full_snapshot(instance)
        data["lines"] = _line_snapshot(instance.lines.all())
        return data

    def create(self, request, *args, **kwargs):
        data = request.data
        invoice = (Invoice.objects.select_related("business", "customer")
                   .filter(pk=data.get("invoice") or 0, type_of_invoice=INVOICE_TYPE_OUTWARD).first())
        if invoice is None:
            raise ValidationError({"invoice": "Pick the sale the goods came back from."})
        note_date = _day(data.get("note_date"), "note_date")
        if note_date < invoice.invoice_date:
            raise ValidationError({"note_date": f"A credit note can't be dated before its bill "
                                                f"({invoice.invoice_date:%d %b %Y})."})
        deadline = credit_deadline(invoice.invoice_date)
        if note_date > deadline:
            raise ValidationError({"note_date": f"GST on a sale of {invoice.invoice_date:%d %b %Y} can't be reduced "
                                                f"after {deadline:%d %b %Y} (CGST Act s.34(2)). Ask your CA about "
                                                "a credit note outside GST."})
        assert_period_unlocked(invoice.business_id, note_date, "credit note")
        number = (data.get("note_number") or "").strip() or next_number(
            CreditNote, "note_number", "note_date", invoice.business_id, note_date, "CN")
        if len(number) > 16:
            raise ValidationError({"note_number": "A credit note's number is at most 16 characters (Rule 53(1A))."})

        bill_lines = {line.id: line for line in invoice.lineitem_set.all()}
        taken = dict(CreditNoteLine.objects.filter(note__invoice=invoice).values("source_line_id")
                     .annotate(q=Sum("quantity")).values_list("source_line_id", "q"))
        rows = []
        for item in data.get("lines") or []:
            back = _decimal(item.get("quantity") or 0, "lines")
            if back == 0:
                continue
            try:
                line = bill_lines.get(int(item.get("source_line_id") or 0))
            except (TypeError, ValueError):
                line = None
            if line is None:
                raise ValidationError({"lines": "The bill changed since the form opened. Reload it."})
            left = line.quantity - (taken.get(line.id) or 0)
            if back < 0 or back > left or back != back.quantize(Decimal("0.001")):
                earlier = f", {taken[line.id].quantize(Decimal('0.001'))} on earlier notes" if taken.get(line.id) else ""
                raise ValidationError({"lines": f'"{line.product_name}": at most {left} {line.unit} can come back '
                                                f"({line.quantity} billed{earlier}), to 3 decimals."})
            money = line_share(line, back)
            rows.append(CreditNoteLine(
                source_line_id=line.id, position=len(rows), workspace_id=invoice.workspace_id,
                product_name=line.product_name, hsn_code=line.hsn_code, unit=line.unit,
                gst_tax_rate=line.gst_tax_rate, quantity=back, rate=line.rate,
                cgst=money["cgst"], sgst=money["sgst"], igst=money["igst"], amount=money["amount"],
            ))
        if not rows:
            raise ValidationError({"lines": "Say how much came back of at least one line."})
        round_off, total = note_total(row.amount for row in rows)
        earlier = CreditNote.objects.filter(invoice=invoice).aggregate(t=Sum("total_amount"))["t"] or Decimal("0")
        # Each note rounds to the rupee on its own: a rupee's leeway each.
        if earlier + total > (invoice.total_amount or 0) + 1:
            raise ValidationError({"lines": f"With the notes before it, this would credit more than bill "
                                            f"{invoice.invoice_number}'s total."})
        try:
            with transaction.atomic():
                note = CreditNote(business=invoice.business, customer=invoice.customer, invoice=invoice,
                                  note_number=number, note_date=note_date, reason="returned",
                                  place_of_supply=invoice.place_of_supply, round_off=round_off,
                                  total_amount=total, created_by=request.user, workspace_id=invoice.workspace_id,
                                  **{field: getattr(invoice, field) for field in PARTY_FIELDS})
                note.save()
                for row in rows:
                    row.note = note
                CreditNoteLine.objects.bulk_create(rows)
        except IntegrityError:
            raise Conflict({"error": "duplicate_credit_note_number",
                            "detail": "A credit note with this number already exists for this firm "
                                      "in the same financial year."}) from None
        self._log("created", note, request.user, snapshot=self._full_snapshot(note))
        return Response(CreditNoteSerializer(self.get_queryset().get(pk=note.pk)).data, status=201)

    def perform_destroy(self, instance):
        assert_period_unlocked(instance.business_id, instance.note_date, "delete")
        super().perform_destroy(instance)

    @action(detail=False, methods=["get"])
    def next_number(self, request):
        business_id = request.query_params.get("business_id")
        if not business_id:
            raise ValidationError({"business_id": "Pick the firm."})
        day = _day(request.query_params.get("date") or timezone.localdate(), "date")
        return Response({"next_number": next_number(CreditNote, "note_number", "note_date", business_id, day, "CN")})


def bill_has_notes(invoice):
    """A bill with credit notes stays: they are filed against it."""
    numbers = list(invoice.credit_notes.values_list("note_number", flat=True))
    if numbers:
        raise Conflict({"error": "bill_has_credit_notes",
                        "detail": f"Bill {invoice.invoice_number} has credit note(s) {', '.join(numbers)} against it. "
                                  "Delete them first."})


def move_party_documents(source, target):
    """A customer merge takes the source's challans, credit notes and drafts
    along; each keeps the party it was made out to (D-04)."""
    DeliveryChallan.objects.filter(customer=source).update(customer=target)
    CreditNote.objects.filter(customer=source).update(customer=target)
    BillDraft.objects.filter(customer=source).update(customer=target)
