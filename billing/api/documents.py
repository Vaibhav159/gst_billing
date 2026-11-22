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
import uuid
from datetime import date
from decimal import Decimal, InvalidOperation

from django.db import IntegrityError, connection, transaction
from django.db.models import Count, Exists, Func, IntegerField, OuterRef, Q, Sum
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
    AuditLog,
    BillDraft,
    CreditNote,
    CreditNoteLine,
    DeliveryChallan,
    DeliveryChallanLine,
    Invoice,
)
from billing.party import PARTY_FIELDS
from billing.period_lock import assert_period_unlocked
from billing.services.credit_notes import credit_deadline, line_rest, line_share, note_total
from billing.services.gstr1 import document_series, stray_character
from billing.services.line_items import build_line_items
from billing.tax_rules import line_taxable, place_of_supply_problem

LINE_FIELDS = ("product_name", "hsn_code", "unit", "gst_tax_rate", "quantity", "rate", "cgst", "sgst", "igst", "amount")
DRAFT_LIMIT = 64 * 1024  # bytes of JSON: a bill of a few hundred lines
SIX_MONTHS = 6


class Conflict(APIException):
    status_code = 409
    default_code = "conflict"


class Locked(Conflict):
    """The lock's 409 (C1, I1), its lists as sent: ids stay numbers."""

    def __init__(self, data):
        super().__init__()
        self.detail = data


class DraftChanged(Conflict):
    """draft_changed (the root fix's S5), as sent: its ids, version and totals stay what they are."""

    def __init__(self, data):
        super().__init__()
        self.detail = data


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
    """A number from a request, or a 400 naming the field: NaN and infinity
    aren't numbers (R1-F8)."""
    try:
        number = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        number = None
    if number is None or not number.is_finite():
        raise ValidationError({field: f"{value!r} isn't a number."})
    return number


def _id(value, field):
    """An id from a request, or a 400 naming the field (R2-F7): "abc" was a 500."""
    try:
        if isinstance(value, bool):
            raise TypeError
        return int(str(value).strip())
    except (TypeError, ValueError):
        raise ValidationError({field: f"{value!r} isn't an id."}) from None


def _three_places(quantity):
    """Whether a quantity is to 3 decimals at most; one too big to say is not."""
    try:
        return quantity == quantity.quantize(Decimal("0.001"))
    except InvalidOperation:
        return False


def _today():
    """Today in IST: no note, and no piece back, is dated after it (R2-F10)."""
    return timezone.localdate()


def _line_snapshot(lines):
    return [{f: str(getattr(line, f)) for f in LINE_FIELDS} for line in lines]


# One intent, one record (walkthrough W-3, W-8, W-9; contract notes/pr2/walk-fixes/CONTRACT.md §1.2, §4): the key the
# page makes for a new challan, note or draft, a UUID or anything of this shape, sent with every send of it. PR 2's
# bills take this one rule: views.py imports it from here, and nothing here imports views.py.
INTENT_KEY = re.compile(r"[A-Za-z0-9-]{8,64}")


def _intent_key(request, what):
    """The key the page made for this create, or None. "" and null are no key, as none is (ruled 21 Nov): a page bug
    can never block a save. Any other shape is a 400."""
    key = request.data.get("intent_key")
    if key is None or key == "":
        return None
    if not (isinstance(key, str) and INTENT_KEY.fullmatch(key)):
        raise ValidationError({"error": f"intent_key: send the key the page made for this {what} (letters, digits "
                                        "and dashes, 8 to 64)."})
    return key


def _booked(queryset, key):
    """The record booked under an intent key, or None. These tables are outside CACHEOPS: a record booked a moment
    ago is found."""
    return queryset.filter(intent_key=key).first() if key else None


def _answer_booked(view, record, words):
    """A create sent again with its key (contract §1.3): the record on file as its GET gives it, a 200, nothing booked
    twice and nothing logged."""
    return Response({**view.get_serializer(record).data, "already_booked": True,
                     "detail": f"Already saved: {words}. Nothing was saved twice."})


def _number_on_file(model, number_field, date_field, business_id, number, day, exclude=None):
    """The firm's document of this number in the financial year of `day`, or None: what a number clash met."""
    start = fy_start(day)
    return (model.objects.select_related("customer")
            .filter(business_id=business_id, **{number_field: number, f"{date_field}__gte": start,
                                                f"{date_field}__lt": date(start.year + 1, 4, 1)})
            .exclude(pk=exclude).first())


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
                  "data", "total", "version", "intent_key", "created_by_name", "updated_by_name", "created_at",
                  "updated_at"]
        # The key is the draft's for good: a save never changes it, so the bill made from it carries it (§4).
        read_only_fields = ["version", "intent_key", "created_at", "updated_at"]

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


class BillDraftListSerializer(BillDraftSerializer):
    """A draft in the list: its form left out, its lines counted (R2-F19)."""

    item_count = serializers.IntegerField(read_only=True)

    class Meta(BillDraftSerializer.Meta):
        fields = [f for f in BillDraftSerializer.Meta.fields if f != "data"] + ["item_count"]


class ItemCount(Func):
    """How many lines a draft's form holds (`data.items`), counted in the
    database: the list never reads a draft's form from it."""

    template = ("COALESCE(CASE WHEN json_type(%(expressions)s, '$.items') = 'array' "
                "THEN json_array_length(%(expressions)s, '$.items') END, 0)")
    output_field = IntegerField()

    def as_postgresql(self, compiler, connection, **extra):
        return self.as_sql(compiler, connection, **extra, template=(
            "COALESCE(CASE WHEN jsonb_typeof(%(expressions)s -> 'items') = 'array' "
            "THEN jsonb_array_length(%(expressions)s -> 'items') END, 0)"))


DRAFT_GONE = {"error": "draft_gone",
              "detail": "This draft is gone: someone made it into a bill or deleted it. Check the bills first."}


def key_lock(key):
    """One key, one lock, for the rest of the transaction (the root fix's S2): a Save draft and a Create of one key at
    the same moment look and write one after the other, so they end as one bill and no draft, in either order. Postgres
    only: SQLite takes one writer at a time anyway."""
    if key and connection.vendor == "postgresql":
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", [key])


def draft_changed(draft, how="opened"):
    """A draft saved since the form that sends it opened it, or since its own Save draft (the root fix's S5): who and
    when, and what it holds now, so the page can show it beside what the form holds (DR-4). Nothing is saved over it and
    no bill is made from the older typing."""
    when = timezone.localtime(draft.updated_at).strftime("%-I:%M %p, %-d %b").replace("AM", "am").replace("PM", "pm")
    who = _who(draft.updated_by) or "Someone"
    return {
        "error": "draft_changed",
        # A Create that doesn't name the draft never opened it: its own Save draft did, and someone saved over it (DR-5);
        # or it sent none, and another form's Save draft is under its key (CHECK-2's fixes, 10.3: a derived key).
        "detail": (f"{who} saved a draft under this bill's save key at {when}." if how == "key"
                   else f"{who} saved this draft at {when}, " + ("after it was opened here." if how == "opened"
                                                                 else "after this bill's own Save draft.")),
        "version": draft.version,
        "draft": {"id": draft.pk, "version": draft.version, "label": draft.label, "customer": draft.customer_id,
                  "invoice_date": draft.invoice_date.isoformat() if draft.invoice_date else None,
                  "total": f"{draft.total:.2f}", "updated_by_name": who,
                  "updated_at": draft.updated_at.isoformat()},
    }


class BillDraftViewSet(AuditLogMixin, viewsets.ModelViewSet):
    """Bills saved part-made by the Save draft button, shared by the shop.
    A save sends the version it opened: one made over someone else's is a 409."""

    queryset = BillDraft.objects.select_related("business", "created_by", "updated_by")
    serializer_class = BillDraftSerializer
    permission_classes = [DraftPermission]
    pagination_class = None
    audit_entity = "bill_draft"

    def get_queryset(self):
        if self.action == "list":
            qs = super().get_queryset().defer("data").annotate(item_count=ItemCount("data"))
            # A device copy whose Save draft went unanswered is looked up by its key (the root fix's P5, DR-13): exact,
            # and a key of another shape finds none.
            if "intent_key" in self.request.query_params:
                key = self.request.query_params["intent_key"]
                qs = qs.filter(intent_key=key) if INTENT_KEY.fullmatch(key) else qs.none()
            return qs
        return super().get_queryset()

    def get_serializer_class(self):
        return BillDraftListSerializer if self.action == "list" else BillDraftSerializer

    def create(self, request, *args, **kwargs):
        key = _intent_key(request, "draft")
        # PR 2's look-up and words; here, since views.py imports this module.
        from billing.api.views import _bill_for_key, _bill_words

        try:
            with transaction.atomic():
                # Under the key's lock (S2): a Create of this key at the same moment is either done (its bill seen
                # here) or waits for this draft (and takes it with its bill).
                key_lock(key)
                # A bill under the key is this draft's sale (the root fix's rule: one key, one intent; the scoped
                # review's RW-7, the re-walk's RW-4): the draft isn't kept, and one left under the key goes (a net).
                if key and (bill := _bill_for_key(key)):
                    drop_drafts_under(bill, request.user)
                    return Response({"error": "already_billed", "detail": f"Already saved: this is {_bill_words(bill)}. "
                                                                          "The draft wasn't kept.",
                                     "bill": {"id": bill.pk, "invoice_number": bill.invoice_number,
                                              "invoice_date": bill.invoice_date.isoformat(),
                                              "party": bill.party_name or bill.customer.name,
                                              "customer": bill.customer_id,
                                              "total_amount": f"{bill.total_amount:.2f}"}}, status=409)
                # One intent, one draft (W-9): Save draft sent again after a lost answer gets the draft on file, with its
                # version; the page saves over it only at version 1, its own lost create (S4).
                if booked := _booked(self.get_queryset(), key):
                    return self._already_booked(booked)
                return super().create(request, *args, **kwargs)
        except IntegrityError:
            # Two sends of one intent at once (SQLite, or no key lock): the other saved it, and its key stopped this one.
            if booked := _booked(self.get_queryset(), key):
                return self._already_booked(booked)
            raise

    def perform_create(self, serializer):
        # Every draft has a key to pass on to the bill made from it (contract §4): the page's, or one made here.
        key = _intent_key(self.request, "draft") or str(uuid.uuid4())
        serializer.validated_data.update(created_by=self.request.user, updated_by=self.request.user, intent_key=key)
        super().perform_create(serializer)

    def _already_booked(self, draft):
        words = f"this is the draft for {draft.label.strip()}" if draft.label.strip() else "this draft"
        return _answer_booked(self, draft, words)

    def perform_update(self, serializer):
        sent = self.request.data.get("version")
        if sent in (None, ""):
            raise ValidationError({"version": "Send the version of the draft you opened."})
        with transaction.atomic():
            # Billed or deleted since it was opened (R2-F14): the 409 a Create gets, not a 500.
            current = BillDraft.objects.select_for_update(of=("self",)).select_related("updated_by").filter(
                pk=serializer.instance.pk).first()
            if current is None:
                raise Conflict(DRAFT_GONE)
            if str(sent) != str(current.version):
                raise DraftChanged(draft_changed(current))
            serializer.validated_data.update(updated_by=self.request.user, version=current.version + 1)
            super().perform_update(serializer)


def use_draft(draft_id, version=None, bill=None, user=None):
    """The draft a bill was made from goes, in the bill's transaction. One
    already gone was billed or deleted by someone else: stop, so a draft is
    never billed twice. One saved since the form opened it (the root fix's
    S3) is a draft_changed: the newer save never goes without a word. No
    version sent (a tab from before): as before. Its removal is in the Audit log, as one under the key is (CHECK-2's
    review, FC-12: "Create mine" takes another place's draft)."""
    draft = BillDraft.objects.select_for_update(of=("self",)).select_related("updated_by").filter(
        pk=_id(draft_id, "draft_id")).first()
    if draft is None:
        raise Conflict(DRAFT_GONE)
    if version not in (None, "") and str(version) != str(draft.version):
        raise DraftChanged(draft_changed(draft))
    remove_draft(draft, user, f"it is bill {bill.invoice_number}, made from it" if bill else "a bill was made from it")


def remove_draft(draft, user, why):
    """A draft removed by the server, in the Audit log as the page's Delete is, with what it held (FV-1, FC-12)."""
    name, pk = str(draft), draft.pk
    snapshot = {f.name: (None if (v := getattr(draft, f.attname)) is None else str(v)) for f in draft._meta.concrete_fields}
    draft.delete()
    AuditLog.objects.create(action="deleted", entity="bill_draft", entity_id=pk, entity_name=name,
                            user=user if user and user.is_authenticated else None,
                            details=f"Deleted bill_draft: {name}: {why}", snapshot=snapshot)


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

    # A piece is a position: a part billed splits its line, the rest keeping
    # the piece's position, and the piece is with the buyer while any part of
    # it is (R2-F11).
    def get_pieces(self, obj):
        return len({line.position for line in obj.lines.all()})

    def get_with_buyer(self, obj):
        return len({line.position for line in obj.lines.all() if line.state == "with_buyer"})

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


def _challan_words(challan):
    """A challan as the shop names it: "challan DC/2026-27/14 of 18-11-2026 for Mehta Jewels", the party as on it."""
    return (f"challan {challan.challan_number} of {challan.challan_date:%d-%m-%Y} for "
            f"{challan.party_name or challan.customer.name}")


def _duplicate_challan(challan):
    """The number clash's 409, naming the challan on file (W-8): after a lost answer, that is the one just saved."""
    clash = _number_on_file(DeliveryChallan, "challan_number", "challan_date", challan.business_id,
                            challan.challan_number, challan.challan_date, exclude=challan.pk)
    return Conflict({"error": "duplicate_challan_number",
                     "detail": "A challan with this number already exists for this firm in the same financial year"
                               + (f": {_challan_words(clash)}." if clash else ".")})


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
            qs = qs.filter(business_id=_id(p["business"], "business"))
        if p.get("customer"):
            qs = qs.filter(customer_id=_id(p["customer"], "customer"))
        if p.get("date_from"):
            qs = qs.filter(challan_date__gte=_day(p["date_from"], "date_from"))
        if p.get("date_to"):
            qs = qs.filter(challan_date__lte=_day(p["date_to"], "date_to"))
        if p.get("search"):
            term = p["search"].strip()
            qs = qs.filter(Q(challan_number__icontains=term) | Q(party_name__icontains=term))
        if "intent_key" in p:
            # The page's look-up of a challan it sent and heard no answer to (the re-walk's RW-2), as PR 2's for bills
            # (contract §6): the exact key; a malformed one finds nothing. Challans are outside CACHEOPS.
            key = p["intent_key"]
            qs = qs.filter(intent_key=key) if INTENT_KEY.fullmatch(key) else qs.none()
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

    def _refuse_settled(self, challan, detail):
        """Inside the write's transaction, with its pieces locked: a bill made
        for one between a check and the write lost its link (R2-F14)."""
        if any(line.state != "with_buyer"
               for line in DeliveryChallanLine.objects.select_for_update().filter(challan=challan)):
            raise Conflict({"error": "challan_settled", "detail": detail})

    def create(self, request, *args, **kwargs):
        # One intent, one challan (W-8): a key on file is its challan, asked first, whatever else the request carries.
        key = _intent_key(request, "challan")
        if booked := _booked(self.get_queryset(), key):
            return self._already_booked(booked)
        header = ChallanHeaderSerializer(data=request.data)
        header.is_valid(raise_exception=True)
        try:
            with transaction.atomic():
                challan = DeliveryChallan(**header.validated_data, created_by=request.user, intent_key=key)
                challan.save()
                DeliveryChallanLine.objects.bulk_create(_challan_lines(challan, request.data.get("lines") or []))
        except IntegrityError:
            # Two sends of one intent at once: the other booked it, and its key stopped this one.
            if booked := _booked(self.get_queryset(), key):
                return self._already_booked(booked)
            raise _duplicate_challan(challan) from None
        self._log("created", challan, request.user, snapshot=self._full_snapshot(challan))
        return Response(ChallanSerializer(self.get_queryset().get(pk=challan.pk)).data, status=201)

    def _already_booked(self, challan):
        return _answer_booked(self, challan, f"this is {_challan_words(challan)}")

    def update(self, request, *args, **kwargs):
        challan = self.get_object()
        header = ChallanHeaderSerializer(challan, data=request.data, partial=kwargs.get("partial", False))
        header.is_valid(raise_exception=True)
        before = self._full_snapshot(challan)
        try:
            with transaction.atomic():
                self._refuse_settled(challan, "A piece on this challan is billed or came back, so it can't be "
                                              "changed. Make a new challan for anything else.")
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
            raise _duplicate_challan(challan) from None
        self._log("updated", challan, request.user, details="Updated the challan", snapshot=before)
        return Response(ChallanSerializer(self.get_queryset().get(pk=challan.pk)).data)

    def perform_destroy(self, instance):
        with transaction.atomic():
            self._refuse_settled(instance, "A piece on this challan is billed or came back, so the challan stays "
                                           "on file.")
            super().perform_destroy(instance)

    @action(detail=False, methods=["get"])
    def next_number(self, request):
        business_id = request.query_params.get("business_id")
        if not business_id:
            raise ValidationError({"business_id": "Pick the firm."})
        day = _day(request.query_params.get("date") or timezone.localdate(), "date")
        return Response({"next_number": next_number(DeliveryChallan, "challan_number", "challan_date",
                                                    _id(business_id, "business_id"), day, "DC")})

    @action(detail=True, methods=["post"])
    def return_lines(self, request, pk=None):
        """Pieces that came back: `all`, or `line_ids`, on `returned_on`. A
        `returned_on` of null puts pieces marked back with the buyer again."""
        challan = self.get_object()
        raw = request.data.get("returned_on", "missing")
        undo = raw is None
        returned_on = None if undo else _day(raw if raw != "missing" else _today(), "returned_on")
        if returned_on and returned_on < challan.challan_date:
            raise ValidationError({"returned_on": f"Pieces can't come back before the challan's date, "
                                                  f"{challan.challan_date:%d %b %Y}."})
        if returned_on and returned_on > _today():
            raise ValidationError({"returned_on": f"Pieces can't come back after today, {_today():%d %b %Y}."})
        with transaction.atomic():
            lines = DeliveryChallanLine.objects.select_for_update().filter(challan=challan, invoice__isnull=True)
            if not request.data.get("all"):
                sent = request.data.get("line_ids") or []
                if not isinstance(sent, list):
                    raise ValidationError({"line_ids": "Send the pieces as a list of ids."})
                ids = [_id(i, "line_ids") for i in sent]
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
        firm = DeliveryChallan.objects.filter(business_id=_id(business_id, "business"))
        p = request.query_params
        first = _day(p["date_from"], "date_from") if p.get("date_from") else None
        last = _day(p["date_to"], "date_to") if p.get("date_to") else None
        qs = firm.filter(**({"challan_date__gte": first} if first else {}),
                         **({"challan_date__lte": last} if last else {}))
        numbers = list(qs.order_by("challan_date", "id").values_list("challan_number", flat=True))
        # The FY's other challans, as the portal file's series take its other
        # months: a back-dated one isn't a cancelled number here (R1-F12).
        elsewhere = ()
        if first or last:
            start = fy_start(first or last)
            elsewhere = (firm.filter(challan_date__gte=start, challan_date__lt=date(start.year + 1, 4, 1))
                         .exclude(id__in=qs.values("id")).values_list("challan_number", flat=True))
        return Response({"count": len(numbers), "series": document_series(numbers, elsewhere)})


def challan_misfit(invoice, challan):
    """Why a bill can't bill a piece of this challan, or "": the same firm
    and party, a sale, dated on or after the challan. A new bill and a
    restored one both ask (N4)."""
    if (challan.business_id, challan.customer_id) != (invoice.business_id, invoice.customer_id):
        return f"Challan {challan.challan_number} is {challan.party_name}'s, from its own firm: the bill must be the same."
    if invoice.type_of_invoice != INVOICE_TYPE_OUTWARD:
        return "Pieces on a challan are billed by a sale."
    if invoice.invoice_date < challan.challan_date:
        return f"The bill can't be dated before challan {challan.challan_number} ({challan.challan_date:%d %b %Y})."
    return ""


def bill_challan_lines(invoice, wanted):
    """Mark the pieces a bill was made for as billed, in the bill's
    transaction. Part of a piece kept splits it: the kept part is billed, the
    rest stays with the buyer, their money adding up to the piece's."""
    if not isinstance(wanted, list) or not all(isinstance(w, dict) and "id" in w for w in wanted):
        raise ValidationError({"challan_lines": "Each piece needs its id."})
    ids = [_id(w["id"], "challan_lines") for w in wanted]
    found = {line.id: line for line in
             DeliveryChallanLine.objects.select_for_update().select_related("challan").filter(id__in=ids)}
    for line_id, want in zip(ids, wanted, strict=True):
        line = found.get(line_id)
        if line is None:
            raise ValidationError({"challan_lines": "A piece on the challan is no longer on file. Reload the challan."})
        challan = line.challan
        if line.invoice_id or line.returned_on:
            raise Conflict({"error": "challan_piece_taken",
                            "detail": f'"{line.product_name}" on challan {challan.challan_number} is already billed '
                                      "or came back. Reload the challan."})
        if problem := challan_misfit(invoice, challan):
            raise ValidationError({"challan_lines": problem})
        # None sent bills the whole piece; a 0 is refused, not taken as all of it (R2-F7).
        sent = want.get("quantity")
        kept = line.quantity if sent in (None, "") else _decimal(sent, "challan_lines")
        if kept <= 0 or kept > line.quantity or not _three_places(kept):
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


def relink_challan_lines(invoice, pieces):
    """A deleted bill, restored, takes back the challan pieces it billed
    (its delete snapshot's `challan_lines`), in the restore's transaction.
    One billed, marked back or gone since stops the restore: a piece would
    be on two bills, or billed though it came back (I2). So does a challan
    moved to another party or redated after the bill since: a new bill
    couldn't bill it either (N4)."""
    ids = [piece["id"] for piece in pieces]
    found = {line.id: line for line in
             DeliveryChallanLine.objects.select_for_update().select_related("challan").filter(id__in=ids)}
    stored = Invoice.objects.nocache().get(pk=invoice.pk)  # as saved: the restore built it from its snapshot's text
    for piece in pieces:
        line = found.get(piece["id"])
        problem = line and line.state == "with_buyer" and challan_misfit(stored, line.challan)
        if line is None or line.state != "with_buyer" or problem:
            since = ("is no longer on the challan" if line is None else "was billed again since" if line.invoice_id
                     else "came back since" if line.returned_on else "doesn't fit the bill since")
            why = f" ({problem.rstrip('.')})" if problem else ""
            raise Conflict({"error": "challan_piece_taken",
                            "detail": f'"{piece["product_name"]}" on challan {piece["challan"]} {since}{why}, so bill '
                                      f"{invoice.invoice_number} can't come back as it was. Make a new bill for what "
                                      "the buyer kept."})
    DeliveryChallanLine.objects.filter(id__in=ids).update(invoice=invoice, updated_at=timezone.now())


def drop_drafts_under(bill, user=None, at_create=False, own=True):
    """Every draft saved under a bill's key goes with it (the re-walk's RW-4; the root fix's D3 and S1): one key is one
    intent, so its drafts are the bill's sale. Save draft's answer lost, the form never knew the draft's id and Create
    sent none; the draft stayed in Drafts and was billed again. Each removal is in the Audit log, as the page's own
    Delete is. At a Create that doesn't name the draft (`at_create`), a draft saved since its first save (version 2 or
    more: someone opened it from Drafts and saved a change) isn't the owner's own lost save: the Create is a
    draft_changed, nothing booked (DR-5). Nor is one of any version when the page says it sent no Save draft under
    the key (`own` false; CHECK-2's fixes, 10.3): two forms on one derived key, the other's draft named, not taken."""
    if not bill.intent_key:
        return
    # Its own transaction when it isn't in one already (an already_booked answer, outside the create's).
    with transaction.atomic():
        for draft in BillDraft.objects.select_for_update(of=("self",)).select_related("updated_by").filter(
                intent_key=bill.intent_key):
            if at_create and not own:
                raise DraftChanged(draft_changed(draft, how="key"))
            if at_create and draft.version > 1:
                raise DraftChanged(draft_changed(draft, how="own"))
            remove_draft(draft, user, f"it is bill {bill.invoice_number}, saved under its key")


def consume_for_bill(data, invoice, user=None):
    """What a new bill was made from, settled in its transaction, under its
    key's lock (S2): the draft it was finished from goes, at the version it
    was opened at (S3), any other draft under its key too (S1), and the
    challan pieces it bills are marked."""
    key_lock(invoice.intent_key)
    if data.get("draft_id"):
        use_draft(data["draft_id"], data.get("draft_version"), invoice, user)
    # `draft_own` false: the page sent no Save draft under this key, so a draft under it is another form's (10.3).
    # Absent, as from a page before it: as before.
    said = data.get("draft_own")
    drop_drafts_under(invoice, user, at_create=True, own=not (said is False or str(said).lower() in ("false", "0")))
    if data.get("challan_lines"):
        bill_challan_lines(invoice, data["challan_lines"])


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
                qs = qs.filter(**{field: _id(p[param], param)})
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
        # One intent, one note (W-3): a key on file is its note, asked before any other check, so a retry after a
        # lost answer gets it, not "more than billed" or a number clash.
        key = _intent_key(request, "credit note")
        if booked := _booked(self.get_queryset(), key):
            return self._already_booked(booked)
        sent = data.get("invoice")
        invoice = (Invoice.objects.filter(pk=_id(sent, "invoice"), type_of_invoice=INVOICE_TYPE_OUTWARD).first()
                   if sent not in (None, "") else None)
        if invoice is None:
            raise ValidationError({"invoice": "Pick the sale the goods came back from."})
        note_date = _day(data.get("note_date"), "note_date")
        self._bill_takes(invoice, note_date)
        typed = str(data.get("note_number") or "").strip()
        if len(typed) > 16:
            raise ValidationError({"note_number": "A credit note's number is at most 16 characters (Rule 53(1A))."})
        if char := stray_character(typed):
            # As the portal file checks a bill's (I6): the upload refuses any other.
            raise ValidationError({"note_number": f'The number has {char}; the portal takes letters, digits, "-" '
                                                  'and "/" only (CGST Rule 46(b)).'})
        wanted = self._wanted(data.get("lines") or [])
        try:
            with transaction.atomic():
                # The bill first, then what its earlier notes took: two notes
                # at once both read none before them (I4).
                invoice = (Invoice.objects.select_for_update(of=("self",)).select_related("business", "customer")
                           .filter(pk=invoice.pk).first())
                # The same intent sent at once waited on this lock while the first booked it: that note.
                if booked := _booked(self.get_queryset(), key):
                    return self._already_booked(booked)
                # Asked again of the bill as locked: a header edit or an undo
                # that committed since the first asking made it a purchase,
                # redated it or moved its firm (N3).
                self._bill_takes(invoice, note_date)
                # Two tabs make two keys (W-3): the same pieces of this bill are credited again only when the person
                # says so. Under the lock, so two at once can't both miss the other; before "more than billed", so a
                # full return's twin is named too, and that check still applies after "record it anyway".
                if str(data.get("override_warnings", "")).lower() not in ("true", "1") and (
                        twin := self._same_return(invoice, wanted)):
                    return Response({
                        "error": "duplicate_credit_note",
                        "detail": f"Credit note {twin.note_number} of {twin.note_date:%d-%m-%Y} already credits these "
                                  f"pieces of bill {invoice.invoice_number}. If this is another return of the same "
                                  "pieces, record it anyway.",
                        "existing": {"id": twin.pk, "note_number": twin.note_number, "note_date": str(twin.note_date)},
                    }, status=409)
                rows = self._rows(invoice, wanted)
                round_off, total = note_total(row.amount for row in rows)
                earlier = CreditNote.objects.filter(invoice=invoice).aggregate(t=Sum("total_amount"), n=Count("id"))
                # Each note rounds to the rupee on its own: 50 paise of leeway
                # a note, this one included (R1-F6).
                if (earlier["t"] or 0) + total > (invoice.total_amount or 0) + Decimal("0.50") * (earlier["n"] + 1):
                    raise ValidationError({"lines": f"With the notes before it, this would credit more than bill "
                                                    f"{invoice.invoice_number}'s total."})
                number = typed or next_number(CreditNote, "note_number", "note_date", invoice.business_id,
                                              note_date, "CN")
                note = CreditNote(business=invoice.business, customer=invoice.customer, invoice=invoice,
                                  note_number=number, note_date=note_date, reason="returned", intent_key=key,
                                  place_of_supply=invoice.place_of_supply, round_off=round_off,
                                  total_amount=total, created_by=request.user, workspace_id=invoice.workspace_id,
                                  **{field: getattr(invoice, field) for field in PARTY_FIELDS})
                note.save()
                for row in rows:
                    row.note = note
                CreditNoteLine.objects.bulk_create(rows)
        except IntegrityError:
            # Two sends of one intent at once: the other booked it, and its key stopped this one.
            if booked := _booked(self.get_queryset(), key):
                return self._already_booked(booked)
            # Named, as a sale's clash names its bill (W-8).
            clash = _number_on_file(CreditNote, "note_number", "note_date", invoice.business_id, number, note_date)
            raise Conflict({"error": "duplicate_credit_note_number",
                            "detail": "A credit note with this number already exists for this firm in the same "
                                      "financial year" + (f": {_note_words(clash)}." if clash else ".")}) from None
        self._log("created", note, request.user, snapshot=self._full_snapshot(note))
        return Response(CreditNoteSerializer(self.get_queryset().get(pk=note.pk)).data, status=201)

    def _already_booked(self, note):
        return _answer_booked(self, note, f"this is {_note_words(note)}")

    @staticmethod
    def _bill_takes(invoice, note_date):
        """Refuse a note its bill can't take: a sale's, dated on or after
        it, within s.34(2), not after today, in an open month of its firm."""
        if invoice is None or invoice.type_of_invoice != INVOICE_TYPE_OUTWARD:
            raise ValidationError({"invoice": "Pick the sale the goods came back from."})
        if note_date < invoice.invoice_date:
            raise ValidationError({"note_date": f"A credit note can't be dated before its bill "
                                                f"({invoice.invoice_date:%d %b %Y})."})
        deadline = credit_deadline(invoice.invoice_date)
        if note_date > deadline:
            raise ValidationError({"note_date": f"GST on a sale of {invoice.invoice_date:%d %b %Y} can't be reduced "
                                                f"after {deadline:%d %b %Y} (CGST Act s.34(2)). Ask your CA about "
                                                "a credit note outside GST."})
        if note_date > _today():
            # A year typed wrong filed it in another year's GSTR-1 (R2-F10).
            raise ValidationError({"note_date": f"A credit note can't be dated after today ({_today():%d %b %Y})."})
        assert_period_unlocked(invoice.business_id, note_date, "credit note")

    @staticmethod
    def _wanted(items):
        """{bill line id: [quantities back]} from the request, the lines of none left out."""
        if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
            raise ValidationError({"lines": "Send the bill's lines, each with how much of it came back."})
        wanted = {}
        for item in items:
            back = _decimal(item.get("quantity") or 0, "lines")
            if back == 0:
                continue
            try:
                line_id = int(item.get("source_line_id") or 0)
            except (TypeError, ValueError):
                line_id = None
            wanted.setdefault(line_id, []).append(back)
        return wanted

    @staticmethod
    def _same_return(invoice, wanted):
        """The note on file for this bill crediting just these pieces, or None: the same set of bill lines, each with
        the same quantity back, as `_rows` would make them. Their money follows: a note's line is worked out from its
        bill line and quantity, and a bill with a note against it can't change (bill_locked)."""
        asked = {(line_id, sum(backs, Decimal("0"))) for line_id, backs in wanted.items()}
        for note in CreditNote.objects.filter(invoice=invoice).prefetch_related("lines"):
            if {(line.source_line_id, line.quantity) for line in note.lines.all()} == asked:
                return note
        return None

    @staticmethod
    def _rows(invoice, wanted):
        """The note's lines, each checked against what is left of its bill
        line. A line listed twice is one line back, added up (I4)."""
        bill_lines = {line.id: line for line in invoice.lineitem_set.all()}
        credited = {}
        for earlier in CreditNoteLine.objects.filter(note__invoice=invoice):
            credited.setdefault(earlier.source_line_id, []).append(earlier)
        rows = []
        for line_id, backs in wanted.items():
            line = bill_lines.get(line_id)
            if line is None:
                raise ValidationError({"lines": "The bill changed since the form opened. Reload it."})
            before = credited.get(line.id, [])
            taken = sum((c.quantity for c in before), Decimal("0"))
            left, back = line.quantity - taken, sum(backs, Decimal("0"))
            if back > left or any(b < 0 or not _three_places(b) for b in backs):
                earlier = f", {taken.quantize(Decimal('0.001'))} on earlier notes" if before else ""
                raise ValidationError({"lines": f'"{line.product_name}": at most {left} {line.unit} can come back '
                                                f"({line.quantity} billed{earlier}), to 3 decimals."})
            money = line_rest(line, before) if back == left else line_share(line, back)
            rows.append(CreditNoteLine(
                source_line_id=line.id, position=len(rows), workspace_id=invoice.workspace_id,
                product_name=line.product_name, hsn_code=line.hsn_code, unit=line.unit,
                gst_tax_rate=line.gst_tax_rate, quantity=back, rate=line.rate,
                cgst=money["cgst"], sgst=money["sgst"], igst=money["igst"], amount=money["amount"],
            ))
        if not rows:
            raise ValidationError({"lines": "Say how much came back of at least one line."})
        return rows

    def perform_destroy(self, instance):
        assert_period_unlocked(instance.business_id, instance.note_date, "delete")
        super().perform_destroy(instance)

    @action(detail=False, methods=["get"])
    def next_number(self, request):
        business_id = request.query_params.get("business_id")
        if not business_id:
            raise ValidationError({"business_id": "Pick the firm."})
        day = _day(request.query_params.get("date") or timezone.localdate(), "date")
        return Response({"next_number": next_number(CreditNote, "note_number", "note_date",
                                                    _id(business_id, "business_id"), day, "CN")})


def _note_words(note):
    """A note as the shop names it: "credit note CN/2026-27/5 of 21-11-2026 on bill 535 for Mehta Jewels"."""
    return (f"credit note {note.note_number} of {note.note_date:%d-%m-%Y} on bill {note.invoice.invoice_number} for "
            f"{note.party_name or note.customer.name}")


def bill_has_notes(invoice):
    """A bill with credit notes stays: they are filed against it."""
    numbers = list(invoice.credit_notes.values_list("note_number", flat=True))
    if numbers:
        raise Conflict({"error": "bill_has_credit_notes",
                        "detail": f"Bill {invoice.invoice_number} has credit note(s) {', '.join(numbers)} against it. "
                                  "Delete them first."})


def bill_documents(invoice):
    """What is filed against a bill: its credit notes, and the challans whose
    pieces it billed. Either makes it locked (C1, I1)."""
    return {
        "credit_notes": list(CreditNote.objects.filter(invoice=invoice).order_by("note_date", "id")
                             .values("id", "note_number")),
        "challans": list(DeliveryChallan.objects.filter(
            id__in=DeliveryChallanLine.objects.filter(invoice=invoice).values("challan_id"))
            .order_by("challan_date", "id").values("id", "challan_number")),
    }


def bill_locked(invoice):
    """Refuse a change to a bill something is filed against (C1, I1): its
    lines, party, firm, type and date are what its notes credit and its
    pieces were billed by. The 409 names them and says how to go on."""
    documents = bill_documents(invoice)
    notes, challans = documents["credit_notes"], documents["challans"]
    if not (notes or challans):
        return
    why, how = [], []
    if notes:
        why.append(f"credit note(s) {', '.join(n['note_number'] for n in notes)} are filed against it")
        how.append("Delete its credit notes first.")
    if challans:
        why.append(f"it billed pieces of challan(s) {', '.join(c['challan_number'] for c in challans)}")
        how.append(f"{'Then delete' if notes else 'Delete'} the bill (its pieces go back with the buyer) "
                   "and bill them again from the challan.")
    raise Locked({"error": "bill_locked",
                  "detail": f"Bill {invoice.invoice_number} can't be changed: {' and '.join(why)}. {' '.join(how)}",
                  **documents})


def move_party_documents(source, target):
    """A customer merge takes the source's challans, credit notes and drafts
    along; each keeps the party it was made out to (D-04)."""
    DeliveryChallan.objects.filter(customer=source).update(customer=target)
    CreditNote.objects.filter(customer=source).update(customer=target)
    BillDraft.objects.filter(customer=source).update(customer=target)
