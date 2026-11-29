import contextlib
import csv
import logging
from datetime import date, datetime
from decimal import Decimal
from types import SimpleNamespace

from django.conf import settings
from django.contrib.auth.hashers import check_password
from django.db import IntegrityError, transaction
from django.db.models import (
    CharField,
    Count,
    Exists,
    F,
    IntegerField,
    OuterRef,
    ProtectedError,
    Q,
    Subquery,
    Sum,
    Value,
)
from django.db.models.functions import Cast, Coalesce, Concat, ExtractMonth, ExtractYear, Length, Trim
from django.http import HttpResponse
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_exempt
from num2words import num2words
from rest_framework import filters, permissions, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.pagination import PageNumberPagination
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView
from simple_history.utils import bulk_update_with_history

from billing.api.documents import (
    INTENT_KEY,
    bill_documents,
    bill_has_notes,
    bill_locked,
    consume_for_bill,
    drop_drafts_under,
    move_party_documents,
    relink_challan_lines,
)
from billing.cache import invalidate
from billing.constants import (
    GST_CODE,
    INVOICE_TYPE_INWARD,
    INVOICE_TYPE_OUTWARD,
    PAYMENT_MODE_VALUES,
)
from billing.csv_cells import spreadsheet_safe
from billing.models import AuditLog, Business, Customer, FiledPeriod, Invoice, LineItem, Product
from billing.period_lock import assert_period_unlocked
from billing.services import gstr1
from billing.services.ai_import import bill_on_file, create_from_ai, detect_firm, match_products
from billing.services.bulk_import import run_bulk_import
from billing.services.line_items import build_line_items
from billing.tax_rules import (
    GSTIN_SHAPE,
    HEADS,
    bill_total,
    clean_gstin,
    eway_required,
    itc_refusal,
    place_from_heads,
    place_unsettled,
    worked_out_place,
)
from billing.utils import (
    AIInvoiceProcessingError,
    AIInvoiceProcessor,
    CSVImportError,
    process_customer_csv,
    process_product_csv,
)

from .auth import fresh_tokens
from .inward_bills_service import find_duplicate, fy_start, lock_firms
from .mixins import AuditLogMixin, ProtectedDeleteMixin
from .password_sessions import end_sessions
from .permissions import AdminOnlyPermission, RoleBasedPermission, get_user_role
from .serializers import (
    AuditLogSerializer,
    BusinessSerializer,
    CustomerSerializer,
    EwayBillSerializer,
    FiledPeriodSerializer,
    InvoiceListSerializer,
    InvoiceSerializer,
    InvoiceSummarySerializer,
    LineItemSerializer,
    ProductSerializer,
)

# Money crosses the portal boundary at two decimals. Sums are accumulated as
# Decimal and quantized once here, rather than with `float +=`, which produced
# artifacts like 3.0000000000000004 in filing figures (audit A12).

logger = logging.getLogger(__name__)


# The bill form's key for one intent (walkthrough W-1): a UUID from the page, or anything of INTENT_KEY's shape, the
# one rule the documents' creates use too (documents.py).
INTENT_KEY_PROBLEM = "intent_key: send the key the page made for this bill (letters, digits and dashes, 8 to 64)."


def _bill_for_key(key):
    """The bill booked under an intent key, or None. Past cacheops: a bill booked a moment ago is the answer."""
    return Invoice.objects.nocache().select_related("customer", "business").filter(intent_key=key).first()


def _bill_party(bill):
    """A bill's party as on the bill: its record may have changed since (B-27)."""
    return bill.party_name or bill.customer.name


def _bill_words(bill):
    """A bill as the shop names it: "bill 81 of 14-09-2026 for Patel Diamonds", the party as on the bill."""
    return f"bill {bill.invoice_number} of {bill.invoice_date:%d-%m-%Y} for {_bill_party(bill)}"


def _already_saved(bill):
    """What a key sent again is told (contract §1.3), on every door that takes the key."""
    return f"Already saved: this is {_bill_words(bill)}. Nothing was saved twice."


def _existing(bill):
    """The bill on file a purchase's duplicate refusal names, on both purchase doors (contract §2): a page can link to
    it (W-2) and name it in full, its supplier and total too (the re-walk's RW-3)."""
    return {"id": bill.pk, "invoice_number": bill.invoice_number, "invoice_date": str(bill.invoice_date),
            "supplier": _bill_party(bill), "total_amount": f"{bill.total_amount:.2f}"}


def _party(model, value, field):
    """The firm or customer a request names by id, or a 400."""
    try:
        return model.objects.get(pk=int(value))
    except (TypeError, ValueError, model.DoesNotExist):
        raise ValidationError({field: f"{value!r} is not a {field} on file."}) from None


class StandardResultsSetPagination(PageNumberPagination):
    page_size = 15
    page_size_query_param = "page_size"
    max_page_size = 1000

    def get_page_size(self, request):
        limit = request.query_params.get("limit")
        if limit:
            try:
                return min(int(limit), self.max_page_size)
            except ValueError:
                pass
        return super().get_page_size(request)


@method_decorator(csrf_exempt, name="dispatch")
class BusinessViewSet(ProtectedDeleteMixin, AuditLogMixin, viewsets.ModelViewSet):
    audit_entity = "business"
    queryset = Business.objects.all().order_by("name")
    serializer_class = BusinessSerializer
    permission_classes = [RoleBasedPermission]
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    # The admin's and the owner's (D-16, decided 25 Oct): the GSTIN every bill
    # files under, the bank account every sales bill asks payment into, and the
    # credit the returns start from (C-06); and the name, address, PAN, e-mail
    # and signature every bill prints (decided 26 Oct). An editor could change
    # them all. Each field, with what the refusal calls it.
    ADMIN_FIELDS = {
        "name": "name", "address": "address", "gst_number": "GSTIN", "pan_number": "PAN", "email": "e-mail",
        "bank_name": "bank account", "bank_account_number": "bank account", "bank_ifsc_code": "bank account",
        "bank_branch_name": "bank account", "signature_image": "signature",
        "opening_credit_cgst": "starting credit", "opening_credit_sgst": "starting credit",
        "opening_credit_igst": "starting credit", "opening_credit_month": "starting credit",
    }

    def create(self, request, *args, **kwargs):
        if get_user_role(request.user) != "admin":
            raise PermissionDenied("Only an admin can add a firm: its GSTIN and bank account go on every bill.")
        return super().create(request, *args, **kwargs)

    def perform_update(self, serializer):
        if get_user_role(self.request.user) != "admin":
            data, firm = serializer.validated_data, serializer.instance
            # The firm form sends every field: one sent back as it was is no change.
            def same(field):
                sent, stored = data[field], getattr(firm, field)
                # A GSTIN stored before the form cleaned it ("22aaa…", "NA") comes back cleaned (review of G7).
                if field == "gst_number":
                    return clean_gstin(sent or "") == clean_gstin(stored or "")
                if field in ("name", "address"):
                    # Its spaces and line ends as a browser sends it back: an address saved through a signature
                    # upload comes back with other line ends.
                    return " ".join((sent or "").split()) == " ".join((stored or "").split())
                if field == "signature_image":
                    # A file sent is a new one, and none sent where one is kept takes it away.
                    return not sent and not stored
                return (sent or None) == (stored or None)

            changed = [field for field in self.ADMIN_FIELDS if field in data and not same(field)]
            if changed:
                from billing.party import listed

                named = list(dict.fromkeys(self.ADMIN_FIELDS[field] for field in changed))
                raise PermissionDenied(f"Only an admin can change the firm's {listed(named)}.")
            # What's left of these is as stored, and stays so byte for byte: saved as sent, other spaces and all, the
            # bills printed them and the log called them the editor's change (review of G9, I1).
            for field in self.ADMIN_FIELDS:
                data.pop(field, None)
        super().perform_update(serializer)

    def get_entity_name(self, instance):
        return instance.name
    filter_backends = [filters.SearchFilter, filters.OrderingFilter]
    search_fields = ["name", "gst_number"]
    ordering_fields = ["name", "created_at", "gst_number", "mobile_number", "address"]
    ordering = ["name"]
    pagination_class = StandardResultsSetPagination

    # Removed caching to ensure fresh data
    def list(self, request, *args, **kwargs):
        response = super().list(request, *args, **kwargs)
        # Each customer once, however many of the listed firms they buy from, over every firm listed, not this page
        # (D-27): the firms page added up each firm's own count under "unique customers". One query, and only when
        # asked (round-2 review S-7): about 25 screens list the firms, and only the firms page shows the count.
        if request.query_params.get("unique_customers") == "1":
            firms = self.filter_queryset(self.get_queryset()).order_by().values("pk")
            response.data["unique_customers"] = (
                Customer.objects.filter(businesses__in=firms).values("pk").distinct().count()
            )

        # Get business IDs from current page
        business_ids = [item["id"] for item in response.data.get("results", [])]
        if not business_ids:
            return response

        # Bulk fetch metrics to avoid N+1 subqueries
        # Total revenue (outward) and purchases (inward)
        invoices = Invoice.objects.filter(business_id__in=business_ids)

        # Apply date filters
        start_date = request.query_params.get("start_date")
        end_date = request.query_params.get("end_date")
        if start_date:
            invoices = invoices.filter(invoice_date__gte=start_date)
        if end_date:
            invoices = invoices.filter(invoice_date__lte=end_date)

        stats = invoices.values("business_id", "type_of_invoice").annotate(
            total=Sum("total_amount"), count=Count("id")
        )

        # Map stats for easy lookup
        stats_map = {}
        for s in stats:
            bid = s["business_id"]
            if bid not in stats_map:
                stats_map[bid] = {
                    "total_revenue": 0,
                    "total_purchases": 0,
                    "invoice_count": 0,
                }

            if s["type_of_invoice"] == INVOICE_TYPE_OUTWARD:
                stats_map[bid]["total_revenue"] = float(s["total"] or 0)
            else:
                stats_map[bid]["total_purchases"] = float(s["total"] or 0)

            stats_map[bid]["invoice_count"] += s["count"]

        # Inject metrics into response
        for item in response.data.get("results", []):
            biz_stats = stats_map.get(item["id"], {})
            item["total_revenue"] = biz_stats.get("total_revenue", 0)
            item["total_purchases"] = biz_stats.get("total_purchases", 0)
            item["invoice_count"] = biz_stats.get("invoice_count", 0)
            # customer_count is already in get_queryset (simple join)

        return response

    def get_queryset(self):
        queryset = super().get_queryset()

        # Filter by search term
        search_term = self.request.query_params.get("search", "")
        if search_term:
            queryset = queryset.filter(
                Q(name__icontains=search_term) | Q(gst_number__icontains=search_term)
            )

        # Only annotate customer_count here as it's a simple direct join and doesn't
        # multiply rows based on invoices
        queryset = queryset.annotate(customer_count=Count("customer", distinct=True))

        return queryset

    @action(detail=False, methods=["get"])
    def performance(self, request):
        """Get performance metrics for each business"""
        from django.db.models import Count, Q, Sum

        # Get query parameters
        start_date = request.query_params.get("start_date")
        end_date = request.query_params.get("end_date")

        # Base query
        query = Invoice.objects.all()

        # Apply filters
        if start_date:
            query = query.filter(invoice_date__gte=start_date)
        if end_date:
            query = query.filter(invoice_date__lte=end_date)

        # Group by business, calculate totals
        business_data = (
            query.values("business", "business__name")
            .annotate(
                outward_total=Sum("total_amount", filter=Q(type_of_invoice="outward")),
                inward_total=Sum("total_amount", filter=Q(type_of_invoice="inward")),
                outward_count=Count("id", filter=Q(type_of_invoice="outward")),
                inward_count=Count("id", filter=Q(type_of_invoice="inward")),
            )
            .order_by("-outward_total")
        )

        # Format the response
        result = []
        for business in business_data:
            result.append(
                {
                    "id": business["business"],
                    "name": business["business__name"],
                    "outward_total": business["outward_total"] or 0,
                    "inward_total": business["inward_total"] or 0,
                    "outward_count": business["outward_count"] or 0,
                    "inward_count": business["inward_count"] or 0,
                }
            )

        return Response(result)


@method_decorator(csrf_exempt, name="dispatch")
class CustomerViewSet(ProtectedDeleteMixin, AuditLogMixin, viewsets.ModelViewSet):
    audit_entity = "customer"
    queryset = Customer.objects.all().prefetch_related("businesses").order_by("name")
    serializer_class = CustomerSerializer
    permission_classes = [RoleBasedPermission]
    filter_backends = [filters.SearchFilter, filters.OrderingFilter]

    def update(self, request, *args, **kwargs):
        try:
            return super().update(request, *args, **kwargs)
        except _AskFirst as ask:
            return Response(ask.payload, status=status.HTTP_409_CONFLICT)

    def perform_update(self, serializer):
        """A real change to what bills copy (a valid GSTIN or a known State for
        another, a new name or address) may be a correction or a move: when it
        would reach bills not yet filed, the form says which, as reach_bills
        (review of B-27). A fill-in needs no asking (billing.party)."""
        from billing import party

        instance = serializer.instance
        reach = self.request.data.get("reach_bills")
        reach = None if reach is None else reach in (True, "true", "True", "1", 1)
        if reach is None:
            before = Customer.objects.nocache().filter(pk=instance.pk).values(*party.PARTY_FIELDS.values()).first() or {}
            proposed = SimpleNamespace(**{source: serializer.validated_data.get(source, before.get(source))
                                          for source in party.PARTY_FIELDS.values()})
            open_bills = party.open_bills(instance)
            # Only details a bill not yet filed still carries, each named with
            # what it was and is to be, so the shop knows what it answers for.
            carried = {field: [old, new] for field, (old, new) in party.changes(before, proposed).items()
                       if open_bills.filter(**{field: old}).exists()}
            real = {field: change for field, change in carried.items() if not party.needs_no_asking(field, *change)}
            if real:
                carrying = Q()
                for field, (old, _new) in real.items():
                    carrying |= Q(**{field: old})
                bills = open_bills.filter(carrying).count()
                raise _AskFirst({
                    "error": f"{bills} bill{' not yet filed carries' if bills == 1 else 's not yet filed carry'} the old "
                             f"{party.listed([party.NAMES[field] for field in real])}. Say whether it was a mistake "
                             "(they take the new details) or a change from now on (they keep theirs).",
                    "needs_choice": True,
                    "bills": bills,
                    "changes": {party.PARTY_FIELDS[field]: change for field, change in real.items()},
                    # Filled in or put right: these reach the bills whatever the
                    # answer. Not the same detail written another way, which the
                    # shop didn't change ("Maharashtra" saved as "MAHARASHTRA").
                    "fills": {party.PARTY_FIELDS[field]: change for field, change in carried.items()
                              if field not in real and party.is_fill(field, change[0])},
                })
        instance._reach_bills = reach
        super().perform_update(serializer)

    def audit_extra(self, instance):
        # The bills this edit reached, for its undo to put back (review of B-27).
        reached = getattr(instance, "_reached_bills", None)
        return {"_reached_bills": reached} if reached else {}

    def perform_create(self, serializer):
        super().perform_create(serializer)
        # Registry completes whatever the form left blank (address/state/PAN)
        # — the frontend autofills too, but this covers raw API creates and
        # anything the user skipped. Empty fields only; quiet on failure.
        from billing.gstin import enrich_customer

        # After commit, not inside the request's transaction: the lookup is a
        # blocking network call and used to hold the row open for its
        # duration on every customer create.
        transaction.on_commit(lambda inst=serializer.instance: enrich_customer(inst))

    def get_entity_name(self, instance):
        return instance.name
    search_fields = ["name", "gst_number", "mobile_number"]
    ordering_fields = ["name", "gst_number", "mobile_number", "pan_number"]
    ordering = ["name"]
    pagination_class = StandardResultsSetPagination

    # Removed caching to ensure fresh data
    def list(self, request, *args, **kwargs):
        response = super().list(request, *args, **kwargs)

        # Get customer IDs from current page
        customer_ids = [item["id"] for item in response.data.get("results", [])]
        if not customer_ids:
            return response

        # Bulk fetch metrics for all customers on the page
        invoices = Invoice.objects.filter(customer_id__in=customer_ids)

        # Apply date filters
        start_date = request.query_params.get("start_date")
        end_date = request.query_params.get("end_date")
        if start_date:
            invoices = invoices.filter(invoice_date__gte=start_date)
        if end_date:
            invoices = invoices.filter(invoice_date__lte=end_date)

        stats = invoices.values("customer_id", "type_of_invoice").annotate(
            total=Sum("total_amount"), count=Count("id")
        )

        # Map stats for easy lookup
        stats_map = {}
        for s in stats:
            cid = s["customer_id"]
            if cid not in stats_map:
                stats_map[cid] = {"total_revenue": 0, "invoice_count": 0}

            if s["type_of_invoice"] == INVOICE_TYPE_OUTWARD:
                stats_map[cid]["total_revenue"] = float(s["total"] or 0)

            stats_map[cid]["invoice_count"] += s["count"]

        # Inject metrics into response
        for item in response.data.get("results", []):
            cust_stats = stats_map.get(item["id"], {})
            item["total_revenue"] = cust_stats.get("total_revenue", 0)
            item["invoice_count"] = cust_stats.get("invoice_count", 0)

        return response

    def get_queryset(self):
        queryset = super().get_queryset()

        # Apply search filter manually for more control
        search_term = self.request.query_params.get("search", "")
        if search_term:
            queryset = queryset.filter(
                Q(name__icontains=search_term)
                | Q(gst_number__icontains=search_term)
                | Q(mobile_number__icontains=search_term)
            )

        # Filter by business_id
        business_id = self.request.query_params.get("business_id")
        if business_id:
            queryset = queryset.filter(businesses__id=business_id)

        return queryset

    @action(detail=False, methods=["get"])
    def search(self, request):
        """Search customers by name"""
        query = request.query_params.get("customer_name", "")
        if query and len(query) >= 2:
            customers = Customer.objects.filter(name__icontains=query).prefetch_related(
                "businesses"
            )[:10]
            serializer = self.get_serializer(customers, many=True)
            return Response(serializer.data)
        return Response([])

    @action(detail=False, methods=["get"])
    def top(self, request):
        """Get top customers by revenue"""
        from django.db.models import Count, F, Sum

        # Get query parameters
        start_date = request.query_params.get("start_date")
        end_date = request.query_params.get("end_date")
        business_id = request.query_params.get("business")
        limit = int(request.query_params.get("limit", 5))

        # Base query - focus on outward invoices (sales)
        query = Invoice.objects.filter(type_of_invoice="outward")

        # Apply filters
        if start_date:
            query = query.filter(invoice_date__gte=start_date)
        if end_date:
            query = query.filter(invoice_date__lte=end_date)
        if business_id:
            query = query.filter(business_id=business_id)

        # Group by customer, calculate totals
        top_customers = (
            query.values("customer", "customer__name")
            .annotate(
                total_amount=Sum("total_amount"),
                invoice_count=Count("id"),
                type_of_invoice=F("type_of_invoice"),
            )
            .order_by("-total_amount")[:limit]
        )

        # Format the response
        result = []
        for customer in top_customers:
            result.append(
                {
                    "id": customer["customer"],
                    "name": customer["customer__name"],
                    "total_amount": customer["total_amount"],
                    "invoice_count": customer["invoice_count"],
                    "type_of_invoice": customer["type_of_invoice"],
                }
            )

        return Response(result)

    @action(detail=False, methods=["get"])
    def export_csv(self, request):
        """Export customers to CSV"""
        # Get filter parameters from request
        search_term = request.query_params.get("search", "")
        business_id = request.query_params.get("business_id", "")

        # Build filter kwargs
        filter_kwargs = {}
        if search_term:
            filter_kwargs["name__icontains"] = search_term
        if business_id:
            filter_kwargs["businesses"] = business_id

        # Get customers with related businesses
        customers = (
            Customer.objects.filter(**filter_kwargs)
            .prefetch_related("businesses")
            .order_by("id")
        )

        # Create HTTP response with CSV content type
        response = HttpResponse(content_type="text/csv")
        response["Content-Disposition"] = 'attachment; filename="customers_export.csv"'

        # Marked UTF-8, so a spreadsheet reads ₹ and Hindi names (B-43, review of G7).
        response.write("\ufeff")
        # Create CSV writer
        writer = csv.writer(response)

        # Write header row
        writer.writerow(
            [
                "Customer Name",
                "Address",
                "GST Number",
                "PAN Number",
                "Mobile Number",
                "State Name",
                "Associated Businesses",
                "Created At",
                "Updated At",
            ]
        )

        # Write customer data
        for customer in customers:
            # Get associated business names
            business_names = ", ".join(
                [business.name for business in customer.businesses.all()]
            )

            writer.writerow([spreadsheet_safe(cell) for cell in
                [
                    customer.name,
                    customer.address or "",
                    customer.gst_number or "",
                    customer.pan_number or "",
                    customer.mobile_number or "",
                    customer.state_name or "",
                    business_names,
                    customer.created_at.strftime("%Y-%m-%d %H:%M:%S"),
                    customer.updated_at.strftime("%Y-%m-%d %H:%M:%S"),
                ]
            ])

        # Log export
        with contextlib.suppress(Exception):
            AuditLog.objects.create(
                action="exported",
                entity="customer",
                entity_id=0,
                entity_name=f"Customer CSV ({customers.count()} records)",
                user=request.user if request.user and request.user.is_authenticated else None,
                details=f"Exported {customers.count()} customers to CSV",
            )

        return response

    @action(detail=False, methods=["post"], permission_classes=[AdminOnlyPermission])
    def merge(self, request):
        """Merge source customer into target customer.
        Transfers all invoices and line items from source to target, then deletes source.
        """
        source_id = request.data.get("source_id")
        target_id = request.data.get("target_id")

        if not source_id or not target_id:
            return Response(
                {"error": "Both source_id and target_id are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if str(source_id) == str(target_id):
            return Response(
                {"error": "Source and target must be different customers."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            source = Customer.objects.get(id=source_id)
            target = Customer.objects.get(id=target_id)
        except Customer.DoesNotExist:
            return Response(
                {"error": "Customer not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        # Nothing here was transactional: invoice update -> line update ->
        # delete, and a failure midway left invoices on a customer whose lines
        # had moved. It also never asked whether any of those invoices sat in
        # a filed month.
        for biz_id, inv_date in (
            Invoice.objects.filter(customer=source)
            .values_list("business_id", "invoice_date").distinct()
        ):
            assert_period_unlocked(biz_id, inv_date, "edit")

        # Two records that differ in GSTIN or State may be two parties: asked
        # first, as the pop-up shows them (D-04).
        differences = _merge_differences(source, target)
        if differences and not request.data.get("confirm"):
            return Response(
                {
                    "error": f"'{source.name}' and '{target.name}' differ in "
                             f"{' and '.join('GSTIN' if k == 'gst_number' else 'State' for k in differences)}. "
                             "Their bills keep the details they were made with; confirm to merge.",
                    "needs_confirm": True,
                    "differences": differences,
                },
                status=status.HTTP_409_CONFLICT,
            )

        with transaction.atomic():
            # The target keeps its details and takes the source's where it has
            # none, so nothing is lost. By update(): its own bills were made out
            # without them and stay so (D-04).
            filled = _merge_fills(source, target)
            if filled:
                Customer.objects.filter(pk=target.pk).update(**filled)
            # A merge changes no bill (D-04): each keeps the party it was made
            # out to (B-27) and its heads. By update(), so save() neither copies
            # the target's details nor re-files the heads for its State, as M14
            # did: a dealer's sale turned B2C, an IGST sale CGST + SGST.
            # By a bulk update with history (review of D-04): each bill gets a
            # version and its time, as an edit does, so an admin Revert brings
            # back the target, not the source this deletes.
            moving = list(Invoice.objects.nocache().filter(customer=source))
            moved_at = timezone.now()
            for inv in moving:
                inv.customer, inv.updated_at = target, moved_at
            bulk_update_with_history(moving, Invoice, ["customer", "updated_at"], batch_size=500,
                                     default_user=request.user if request.user.is_authenticated else None)
            invoices_transferred = len(moving)
            # Every line follows its own invoice (H6). Moving lines by their
            # customer field left a drifted line on the source's invoice behind
            # and dragged another invoice's stray line along.
            LineItem.objects.filter(Q(customer=source) | Q(invoice__customer=target)).update(
                customer_id=Subquery(Invoice.objects.filter(pk=OuterRef("invoice_id")).values("customer_id")[:1])
            )
            for business in source.businesses.all():
                target.businesses.add(business)
            move_party_documents(source, target)
            source_name = source.name
            source_id = source.pk
            source.delete()
        invalidate(Customer, Invoice, LineItem)  # the updates above send no signal

        # Log merge
        with contextlib.suppress(Exception):
            AuditLog.objects.create(
                action="merged",
                entity="customer",
                entity_id=target.pk,
                entity_name=target.name,
                user=request.user if request.user and request.user.is_authenticated else None,
                details=f"Merged '{source_name}' (#{source_id}) into '{target.name}' ({invoices_transferred} invoices transferred)"
                        + (f"; took {', '.join(MERGE_FILLS[field] for field in sorted(filled))}" if filled else ""),
            )

        return Response(
            {
                "message": f"Successfully merged '{source_name}' into '{target.name}'.",
                "invoices_transferred": invoices_transferred,
                "target_id": target.id,
                "filled": sorted(filled),
            }
        )



def _products_named(names):
    """The product on file for each of these line names, as {name: id or None}: by name in any case, as the product
    list matches its lines, an exact-case match first (B-32, D-11). One query, however many names."""
    from django.db.models.functions import Lower

    exact, any_case = {}, {}
    if names:
        for pid, name in (Product.objects.annotate(name_lower=Lower("name"))
                          .filter(name_lower__in={name.lower() for name in names})
                          .order_by("id").values_list("id", "name")):
            exact[name] = pid
            any_case.setdefault(name.lower(), pid)
    return {name: exact.get(name) or any_case.get(name.lower()) for name in names}


def _date_bound(field, value):
    """A YYYY-MM-DD bound from the address, or a 400 naming it (review S1): a mistyped one was a 500."""
    from django.utils.dateparse import parse_date

    if not value:
        return None
    try:
        parsed = parse_date(value)
    except ValueError:  # the shape of a date, not a date: "2026-13-01"
        parsed = None
    if parsed is None:
        raise ValidationError({field: ["Use YYYY-MM-DD."]})
    return parsed


def _product_lines(names, start_date=None, end_date=None):
    """The lines that name one of these products, in any case, on bills dated in the range: how a product's figures
    are counted, the list's and its own page's alike (D-11). A line names its product by text only."""
    from django.db.models.functions import Lower

    start_date, end_date = _date_bound("start_date", start_date), _date_bound("end_date", end_date)
    lines = LineItem.objects.annotate(product_name_lower=Lower("product_name")).filter(
        product_name_lower__in=[name.lower() for name in names]
    )
    if start_date:
        lines = lines.filter(invoice__invoice_date__gte=start_date)
    if end_date:
        lines = lines.filter(invoice__invoice_date__lte=end_date)
    return lines


@method_decorator(csrf_exempt, name="dispatch")
class ProductViewSet(AuditLogMixin, viewsets.ModelViewSet):
    audit_entity = "product"
    queryset = Product.objects.all().order_by("name")
    serializer_class = ProductSerializer
    permission_classes = [RoleBasedPermission]
    filter_backends = [filters.SearchFilter, filters.OrderingFilter]

    def get_entity_name(self, instance):
        return instance.name
    search_fields = ["name", "hsn_code"]
    ordering_fields = ["name", "hsn_code", "gst_tax_rate"]
    ordering = ["name"]
    pagination_class = StandardResultsSetPagination

    def list(self, request, *args, **kwargs):
        response = super().list(request, *args, **kwargs)

        # Get product names from current page
        product_names = [item["name"] for item in response.data.get("results", [])]
        if not product_names:
            return response

        # Bulk fetch metrics from LineItem grouping by product_name
        line_items = _product_lines(product_names, request.query_params.get("start_date"),
                                    request.query_params.get("end_date"))

        stats = line_items.values("product_name_lower", "invoice__type_of_invoice").annotate(
            total_rev=Sum("amount"),
            total_qty=Sum("quantity"),
            total_usage=Count("id"),
        )

        # Map stats for easy lookup (keyed by lowercase name)
        stats_map = {}
        for s in stats:
            name = s["product_name_lower"]
            if name not in stats_map:
                stats_map[name] = {"total_revenue": 0, "qty_sold": 0, "usage_count": 0}

            if s["invoice__type_of_invoice"] == INVOICE_TYPE_OUTWARD:
                stats_map[name]["total_revenue"] = float(s["total_rev"] or 0)
                stats_map[name]["qty_sold"] = float(s["total_qty"] or 0)

            stats_map[name]["usage_count"] += s["total_usage"]

        # Inject metrics into response (lookup by lowercase name)
        for item in response.data.get("results", []):
            prod_stats = stats_map.get(item["name"].lower(), {})
            item["total_revenue"] = prod_stats.get("total_revenue", 0)
            item["qty_sold"] = prod_stats.get("qty_sold", 0)
            item["usage_count"] = prod_stats.get("usage_count", 0)

        return response

    def get_queryset(self):
        queryset = super().get_queryset()

        # Apply search filter manually for more control
        search_term = self.request.query_params.get("search", "")
        if search_term:
            queryset = queryset.filter(
                Q(name__icontains=search_term) | Q(hsn_code__icontains=search_term)
            )

        return queryset

    @action(detail=False, methods=["get"])
    def search(self, request):
        """Search products by name"""
        query = request.query_params.get("product_name", "")

        # If query is empty or too short, return all products (limited to 20)
        if not query:
            products = Product.objects.all().order_by("name")[:20]
            serializer = self.get_serializer(products, many=True)
            return Response(serializer.data)
        # If query is provided and at least 2 characters, filter by it
        elif len(query) >= 2:
            products = Product.objects.filter(name__icontains=query).order_by("name")[
                :20
            ]
            serializer = self.get_serializer(products, many=True)
            return Response(serializer.data)
        # If query is too short, return empty list
        return Response([])

    @action(detail=False, methods=["get"])
    def top(self, request):
        """Get top products by sales volume or amount"""
        from django.db.models import Count, Sum

        # Get query parameters; a mistyped date is refused by name, as the product list refuses one (round-2 review
        # S-8): it was a 500.
        start_date = _date_bound("start_date", request.query_params.get("start_date"))
        end_date = _date_bound("end_date", request.query_params.get("end_date"))
        business_id = request.query_params.get("business")
        # One customer's, for the customer page's Top Products (D-11).
        customer_id = request.query_params.get("customer")
        limit = int(request.query_params.get("limit", 5))
        sort_by = request.query_params.get(
            "sort_by", "amount"
        )  # 'amount' or 'quantity'

        # Base query - focus on outward invoices (sales)
        query = LineItem.objects.filter(invoice__type_of_invoice="outward")

        # Apply filters
        if start_date:
            query = query.filter(invoice__invoice_date__gte=start_date)
        if end_date:
            query = query.filter(invoice__invoice_date__lte=end_date)
        if business_id:
            query = query.filter(invoice__business_id=business_id)
        if customer_id:
            query = query.filter(invoice__customer_id=customer_id)

        # Group by product name ALONE. Grouping by (name, hsn, rate) split one
        # product across several rows whenever historical line items carried a
        # different HSN or rate — the same "Silver Payal" appearing twice in a
        # Top Products list reads as a bug. hsn_variants tells the UI when the
        # underlying data disagrees so it can say so instead of hiding it.
        # In any case, as a product's own page counts its lines (D-11): "SILVER PAYAL" was a row of its own.
        from django.db.models import Max
        from django.db.models.functions import Lower
        top_products = query.annotate(name_lower=Lower("product_name")).values("name_lower").annotate(
            name_pick=Max("product_name"),
            total_amount=Sum("amount"),
            total_quantity=Sum("quantity"),
            invoice_count=Count("invoice", distinct=True),
            hsn_pick=Max("hsn_code"),
            rate_pick=Max("gst_tax_rate"),
            unit_pick=Max("unit"),
            hsn_variants=Count("hsn_code", distinct=True),
        )

        # Sort by the requested field
        if sort_by == "quantity":
            top_products = top_products.order_by("-total_quantity")[:limit]
        else:  # Default to 'amount'
            top_products = top_products.order_by("-total_amount")[:limit]

        # Format the response; each row's product on file, all in one query (D-11): it asked once a row, and only
        # for the exact name.
        top_products = list(top_products)
        on_file = _products_named([p["name_pick"] for p in top_products])
        result = []
        for product in top_products:
            result.append(
                {
                    "id": on_file[product["name_pick"]],
                    "name": product["name_pick"],
                    "hsn_code": product["hsn_pick"],
                    "gst_tax_rate": product["rate_pick"],
                    "total_amount": product["total_amount"],
                    "total_quantity": product["total_quantity"],
                    "invoice_count": product["invoice_count"],
                    # Real unit off the line items — the UI printed "units" for
                    # everything, including grams.
                    "unit": product.get("unit_pick") or "",
                    "hsn_variants": product.get("hsn_variants", 1),
                }
            )

        return Response(result)

    @action(detail=False, methods=["get"])
    def defaults(self, request):
        """Get default values for products"""
        from billing.constants import GST_TAX_RATE, HSN_CODE

        defaults = {"hsn_code": HSN_CODE, "gst_tax_rate": float(GST_TAX_RATE)}

        return Response(defaults)

    @action(detail=True, methods=["get"])
    def hsn_usage(self, request, pk=None):
        """How this product's name actually appears on invoice lines, grouped
        by HSN code — the drill-down behind Top Products' "+N more" flag.

        Line items store product_name as text, so when the catalog HSN
        changes (or an import carried its own code) the history drifts
        silently. Each variant is named with its usage window so the drift
        can be repaired: new lines follow the catalog automatically, old
        lines are fixed by editing their invoices.
        """
        from django.db.models import Max, Min

        product = self.get_object()
        rows = (
            LineItem.objects.filter(product_name=product.name)
            .values("hsn_code")
            .annotate(
                lines=Count("id"),
                quantity=Sum("quantity"),
                amount=Sum("amount"),
                first_used=Min("invoice__invoice_date"),
                last_used=Max("invoice__invoice_date"),
            )
            .order_by("-lines")
        )
        catalog = (product.hsn_code or "").strip()
        return Response(
            {
                "catalog_hsn": catalog,
                "variants": [
                    {
                        **r,
                        "matches_catalog": (r["hsn_code"] or "").strip() == catalog,
                    }
                    for r in rows
                ],
            }
        )

    @action(detail=True, methods=["get"], permission_classes=[RoleBasedPermission])
    def sales(self, request, pk=None):
        """The product's page (D-11): its figures as the list counts them, its sales by month with their tax, its top
        six buyers, its eight latest bills (purchases too) and its eight latest sales, each with this product's quantity
        and amount on it. Its lines are found as the list's figures are (_product_lines), in the dates asked for. One
        query for each."""
        product = self.get_object()
        lines = _product_lines([product.name], request.query_params.get("start_date"),
                               request.query_params.get("end_date"))
        sold = lines.filter(invoice__type_of_invoice=INVOICE_TYPE_OUTWARD)
        monthly = list(
            sold.annotate(year=ExtractYear("invoice__invoice_date"), month=ExtractMonth("invoice__invoice_date"))
            .values("year", "month")
            .annotate(qty=Sum("quantity"), amount=Sum("amount"), tax=Sum(F("cgst") + F("sgst") + F("igst")))
            .order_by("year", "month")
        )
        buyers = (
            sold.values("invoice__customer_id", "invoice__customer__name")
            .annotate(qty=Sum("quantity"), revenue=Sum("amount"))
            .order_by("-revenue", "invoice__customer__name")[:6]
        )

        def latest(of):
            """The eight latest bills among these lines, newest first, each with this product's quantity and amount."""
            bills = (
                of.values("invoice_id", "invoice__invoice_number", "invoice__invoice_date", "invoice__customer_id",
                          "invoice__customer__name", "invoice__type_of_invoice")
                .annotate(qty=Sum("quantity"), amount=Sum("amount"))
                .order_by("-invoice__invoice_date", "-invoice_id")[:8]
            )
            return [
                {"id": b["invoice_id"], "invoice_number": b["invoice__invoice_number"],
                 "invoice_date": b["invoice__invoice_date"], "customer_id": b["invoice__customer_id"],
                 "customer_name": b["invoice__customer__name"], "type_of_invoice": b["invoice__type_of_invoice"],
                 "qty": b["qty"], "amount": b["amount"]}
                for b in bills
            ]

        return Response({
            # The page's tiles, as the product list counts them (review S2): sales' revenue and quantity, and every
            # line naming it, purchases too. The page asked the list for them as well.
            "total_revenue": sum((m["amount"] for m in monthly), Decimal("0")),
            "qty_sold": sum((m["qty"] for m in monthly), Decimal("0")),
            "usage_count": lines.count(),
            "tax": sum((m["tax"] for m in monthly), Decimal("0")),
            "monthly": monthly,
            "top_customers": [
                {"id": b["invoice__customer_id"], "name": b["invoice__customer__name"], "qty": b["qty"],
                 "revenue": b["revenue"]}
                for b in buyers
            ],
            "recent_invoices": latest(lines),
            # Its sales apart, for a phone, which lists sales only (round-2 review M-2): filtered from the latest bills
            # of both kinds, eight restocks left "No invoices yet" under the product's own sales. One query more.
            "recent_sales": latest(sold),
        })


def _bad_hsn_lines():
    """Sales lines whose HSN code isn't 4, 6 or 8 digits (C-19); a blank code is
    "no HSN", counted apart. GSTR-1's HSN summary is of sales: a supplier's
    code on a purchase blocks no filing of the firm's."""
    return (LineItem.objects.filter(invoice__type_of_invoice=INVOICE_TYPE_OUTWARD)
            .exclude(hsn_code__isnull=True).exclude(hsn_code="")
            .exclude(hsn_code__regex=r"^ *([0-9]{4}|[0-9]{6}|[0-9]{8}) *$"))


class _AskFirst(Exception):
    """A customer edit that needs the form's word first; its 409 answer."""

    def __init__(self, payload):
        super().__init__(payload.get("error"))
        self.payload = payload


# What a merge's target takes from its source when it has none (D-04), as the audit log names it.
MERGE_FILLS = {"gst_number": "GSTIN", "pan_number": "PAN", "address": "address", "state_name": "State",
               "mobile_number": "mobile number", "email": "email"}


def _merge_differences(source, target):
    """Where two customers to merge disagree: a GSTIN or a State both have and
    don't share (D-04). A GSTIN's State counts, as the tax rules read it."""
    from billing.tax_rules import state_code

    differences = {}
    gstins = clean_gstin(source.gst_number), clean_gstin(target.gst_number)
    if all(gstins) and gstins[0] != gstins[1]:
        differences["gst_number"] = list(gstins)
    states = state_code(source), state_code(target)
    if all(states) and states[0] != states[1]:
        differences["state"] = [GST_CODE.get(code, code).upper() for code in states]
    return differences


def _merge_fills(source, target):
    """The source's details a merge's target has none of. None that would
    contradict its record: a placeholder for a GSTIN, a GSTIN of another State
    or PAN than the target's, or a State or PAN the GSTIN it ends with doesn't
    have, its own or the one it takes (review of D-04)."""
    from billing.tax_rules import state_code

    filled = {field: getattr(source, field) for field in MERGE_FILLS
              if (getattr(source, field) or "").strip() and not (getattr(target, field) or "").strip()}
    pan = (target.pan_number or "").strip().upper()
    if "gst_number" in filled:
        gstin = clean_gstin(filled["gst_number"])
        if not gstin or (state_code(target) and gstin[:2] != state_code(target)) or (pan and gstin[2:12] != pan):
            del filled["gst_number"]
    if own := clean_gstin(target.gst_number) or clean_gstin(filled.get("gst_number")):
        if "state_name" in filled and state_code(SimpleNamespace(state_name=filled["state_name"])) != own[:2]:
            del filled["state_name"]
        if "pan_number" in filled and filled["pan_number"].strip().upper() != own[2:12]:
            del filled["pan_number"]
    return filled


def _supplier_for_credit(invoice, moved):
    """Whose GSTIN a purchase's input tax rests on: the supplier as on the
    bill, while it keeps them (B-27); a supplier it moves to, as the save
    copies them then. A supplier "changed from now on" refused the bill its
    own credit (review of B-27). None without a supplier."""
    from billing import party

    return invoice.customer if moved else party.on_bill(invoice)


def _supplier_key():
    """A purchase's supplier, for telling duplicates: two suppliers may both
    number a bill "1" (C-33). By GSTIN, or the record when it has none, as
    inward_bills_service.supplier_key has it: one registration on two records
    is one supplier (review of C-33). None for a sale, whose number is the firm's."""
    from django.db.models import Case, When
    from django.db.models.functions import Upper
    from django.db.models.lookups import Regex

    # The supplier as on the bill (B-27).
    gstin = Trim("party_gstin")
    by_gstin = Case(When(Regex(gstin, GSTIN_SHAPE), then=Upper(gstin)),
                    default=Concat(Value("id:"), Cast("customer_id", CharField())), output_field=CharField())
    return Case(When(type_of_invoice=INVOICE_TYPE_INWARD, then=by_gstin), default=None, output_field=CharField())


def _number_place(invoice):
    """(firm, FY start year, type): where an invoice number has to be unique."""
    day = invoice.invoice_date
    if not hasattr(day, "month"):
        day = datetime.strptime(str(day), "%Y-%m-%d").date()
    return invoice.business_id, day.year if day.month >= 4 else day.year - 1, invoice.type_of_invoice


def _keeps_padded_twin(invoice, number, stored_place):
    """Whether an edit keeps a number stored with spaces around it (review of B-35).

    A bill stored as "108 " may sit beside a "108" from before numbers were
    trimmed. Trimmed, it would collide on every edit of the bill, so it keeps
    its spelling while it stays in that firm, year and type. Anywhere else, or
    with no twin, it is saved trimmed: GSTR-1 sends the number as stored, and
    the portal refuses spaces.
    """
    if number == invoice.invoice_number or number != (invoice.invoice_number or "").strip():
        return False
    place = _number_place(invoice)
    if place != stored_place:
        return False
    firm, fy, kind = place
    return Invoice.objects.filter(
        business_id=firm, invoice_number=number, type_of_invoice=kind,
        invoice_date__gte=f"{fy}-04-01", invoice_date__lte=f"{fy + 1}-03-31",
    ).exclude(pk=invoice.pk).exists()


def _changed_since(invoice, sent):
    """The 409's body when the bill was changed since the form opened it at version `sent`, else None (W-5).

    The version is the bill's updated_at as the API serves it, which each change of the bill moves: its save(), and
    the line API's rebill. Who changed it is the change's own audit entry, which each writer logs just after its save:
    the earliest at or after updated_at. A change none records gives the time alone: the bill's last entry since the
    version named someone beside another change's time, e.g. an edit's user at a GSTR-2A repair's (review R2-3). A
    request with no version goes on as before: the other callers, and a tab opened before this, send none.
    """
    if sent in (None, ""):
        return None
    try:
        opened = parse_datetime(str(sent))
    except ValueError:
        opened = None
    if opened is not None and opened == invoice.updated_at:
        return None
    entry = (AuditLog.objects.filter(entity="invoice", entity_id=invoice.pk, timestamp__gte=invoice.updated_at)
             .select_related("user").order_by("timestamp").first())
    who = entry.user.get_full_name() or entry.user.username if entry and entry.user else ""
    at = timezone.localtime(invoice.updated_at)
    when = f"{at.hour % 12 or 12}:{at:%M} {'am' if at.hour < 12 else 'pm'}, {at.day} {at:%b}"
    return {
        "error": "bill_changed",
        "detail": f"This bill was changed since you opened it ({f'by {who} ' if who else ''}at {when}). "
                  "Reload it to see the change; your edits are still on this form.",
    }


class InvoiceOrdering(filters.OrderingFilter):
    """The list's sort, on every bill rather than the page loaded (B-14).

    Each order ends on the id, as the default does: a sale's total is whole
    rupees since the round-off (B-42), so bills tie on Amount, and a tie has no
    fixed place under LIMIT/OFFSET: a page repeated one bill and skipped
    another. A bill number sorts by its length first, so 2 comes before 10 and
    KGH/2026-27/9 before KGH/2026-27/10.
    """

    def filter_queryset(self, request, queryset, view):
        ordering = self.get_ordering(request, queryset, view)
        if not ordering:
            return queryset
        terms = []
        for term in ordering:
            if term.lstrip("-") == "invoice_number":
                length = Length("invoice_number")
                terms.append(length.desc() if term.startswith("-") else length.asc())
            terms.append(term)
        if not any(term.lstrip("-") == "id" for term in ordering):
            terms.append("-id" if ordering[0].startswith("-") else "id")
        return queryset.order_by(*terms)


@method_decorator(csrf_exempt, name="dispatch")
class InvoiceViewSet(AuditLogMixin, viewsets.ModelViewSet):
    audit_entity = "invoice"
    permission_classes = [RoleBasedPermission]
    queryset = (
        Invoice.objects.all()
        .select_related("customer", "business")
        .order_by("-invoice_date")
    )
    serializer_class = InvoiceSerializer

    def get_entity_name(self, instance):
        cust = getattr(instance, "customer", None)
        return f"#{instance.invoice_number} - {cust.name if cust else 'Unknown'}"

    def get_serializer_class(self):
        if self.action == "list":
            # Allow export to request full serializer with line items
            if self.request.query_params.get("include_items") == "true":
                return InvoiceSerializer
            return InvoiceListSerializer
        return InvoiceSerializer

    filter_backends = [filters.SearchFilter, InvoiceOrdering]
    search_fields = [
        "invoice_number",
        "customer__name",
        "business__name",
    ]
    ordering_fields = [
        "invoice_date",
        "created_at",
        "invoice_number",
        "total_amount",
        "type_of_invoice",
        "customer__name",
        "business__name",
    ]
    # Ends on the id so every page is cut from one fixed order: rows imported
    # together can tie on date and created_at, and a tie has no fixed place
    # under LIMIT/OFFSET (the full backup walks every page).
    ordering = ["-invoice_date", "-created_at", "-id"]
    pagination_class = StandardResultsSetPagination

    # Removed caching to ensure fresh data
    def list(self, request, *args, **kwargs):
        return super().list(request, *args, **kwargs)

    def retrieve(self, request, *args, **kwargs):
        """The bill, and what is filed against it (C1, I1): its credit notes
        and the challans whose pieces it billed. Either locks it. The bill's
        page only: no list pays for it."""
        return Response(self._on_file(self.get_object()))

    def _on_file(self, invoice):
        """The bill as GET invoices/<id>/ gives it, what is filed against it included: the retrieve's body, and the
        body a key sent again is answered with (contract §1.3)."""
        return {**self.get_serializer(invoice).data, "documents": bill_documents(invoice)}

    def get_queryset(self):
        queryset = super().get_queryset()

        # Prefetch line items when full serializer is requested (for export)
        if self.request.query_params.get("include_items") == "true":
            queryset = queryset.prefetch_related("lineitem_set")

        # Filter by invoice number: that number, whole (UX8). A substring
        # match also found 10, 21, 101…, and a shared link's lookup (30 newest)
        # missed #1 of an older month. ?search= finds part of a number.
        invoice_number = self.request.query_params.get("invoice_number")
        if invoice_number:
            queryset = queryset.filter(invoice_number=invoice_number)

        # One intent's bill (W-1): has a device copy's save become a bill? In
        # any year, with the other filters; a malformed key finds none, never
        # a 400, so a lookup can't fail a page. So does an empty or blank one:
        # read as no filter, it gave the whole list, whose rows carry no key,
        # and a page could take another bill for its copy's (WK-4). Past
        # cacheops, as the create's own check is: a lookup that raced the
        # create kept "not on file" for the cache's 30 minutes (PR 3's review).
        intent_key = self.request.query_params.get("intent_key")
        if intent_key is not None:
            queryset = (queryset.nocache().filter(intent_key=intent_key) if INTENT_KEY.fullmatch(intent_key)
                        else queryset.none())

        # Filter by business
        business_id = self.request.query_params.get("business_id")
        if business_id:
            queryset = queryset.filter(business_id=business_id)

        # Filter by customer
        customer_id = self.request.query_params.get("customer_id")
        if customer_id:
            queryset = queryset.filter(customer_id=customer_id)

        # Filter by date range
        start_date = self.request.query_params.get("start_date")
        end_date = self.request.query_params.get("end_date")
        if start_date and end_date:
            queryset = queryset.filter(invoice_date__range=[start_date, end_date])

        # Filter by invoice type
        invoice_type = self.request.query_params.get("type_of_invoice")
        if invoice_type:
            queryset = queryset.filter(type_of_invoice=invoice_type)

        # Reconciliation drill-down: invoices whose lines carry a given GST
        # slab (percent, e.g. 3). Rates are stored as fractions (0.03), so
        # accept both spellings. distinct() because the join can multiply.
        gst_rate = self.request.query_params.get("gst_rate")
        if gst_rate:
            try:
                pct = Decimal(str(gst_rate))
                frac = pct / 100
                queryset = queryset.filter(
                    Q(lineitem__gst_tax_rate=frac) | Q(lineitem__gst_tax_rate=pct)
                ).distinct()
            except Exception:
                pass

        # Reconciliation drill-down: B2B (customer holds a GSTIN) vs B2C, by
        # the rollup's own test (has_gstin): "NA" or "URP" isn't a GSTIN. The
        # GSTIN as on the bill, as reconciliation reads it (C-23).
        segment = self.request.query_params.get("segment")
        if segment in ("b2b", "b2c"):
            queryset = queryset.annotate(segment_gstin=Coalesce(Trim("party_gstin"), Value("")))
            registered = Q(segment_gstin__regex=GSTIN_SHAPE)
            queryset = queryset.filter(registered) if segment == "b2b" else queryset.exclude(registered)

        # Filter by payment mode; "none" selects rows where it was never set.
        payment_mode = self.request.query_params.get("payment_mode")
        if payment_mode == "none":
            queryset = queryset.filter(payment_mode="")
        elif payment_mode:
            queryset = queryset.filter(payment_mode=payment_mode)

        # Data-hygiene filters used by DataQualityBanner drill-down URLs:
        #   ?empty=1      → invoices with zero line items
        #   ?no_hsn=1     → invoices with at least one HSN-less line item
        #   ?dups=1       → invoices whose (business, number, FY, type)
        #                   collides with another row
        if self.request.query_params.get("empty") == "1":
            queryset = queryset.filter(lineitem__isnull=True)

        if self.request.query_params.get("no_hsn") == "1":
            # An invoice qualifies if it has at least one line item whose
            # hsn_code is empty/null. The lineitem__isnull=False guard is
            # critical: without it, the LEFT JOIN makes invoices with ZERO
            # line items match `lineitem__hsn_code__isnull=True` and they'd
            # bleed in. distinct() collapses any row duplication.
            queryset = queryset.filter(
                lineitem__isnull=False,
            ).filter(
                Q(lineitem__hsn_code__isnull=True) | Q(lineitem__hsn_code="")
            ).distinct()

        if self.request.query_params.get("bad_hsn") == "1":
            # A sale with an HSN code that isn't 4, 6 or 8 digits (C-19).
            queryset = queryset.filter(id__in=_bad_hsn_lines().values("invoice_id"))

        if self.request.query_params.get("dups") == "1":
            # Bucket by (business, number, FY, type) and keep only invoices in
            # buckets of size > 1. Done in Python because the FY needs Apr-Mar
            # math we can't easily express in SQL without a CASE expression.
            # A purchase repeats only from its own supplier (C-33).
            from collections import defaultdict
            buckets = defaultdict(list)
            for inv in queryset.values("id", "business_id", "invoice_number", "invoice_date", "type_of_invoice",
                                       "customer_id", "party_gstin"):
                d = inv["invoice_date"]
                if not d or not inv["invoice_number"]:
                    continue
                fy = d.year if d.month >= 4 else d.year - 1
                # By GSTIN, or the record without one, as the count (review of C-33).
                supplier = (clean_gstin(inv["party_gstin"]) or f"id:{inv['customer_id']}"
                            if inv["type_of_invoice"] == INVOICE_TYPE_INWARD else None)
                key = (inv["business_id"], inv["invoice_number"], fy, inv["type_of_invoice"], supplier)
                buckets[key].append(inv["id"])
            dup_ids = [i for ids in buckets.values() if len(ids) > 1 for i in ids]
            queryset = queryset.filter(id__in=dup_ids)

        # Annotate via correlated Subqueries instead of a JOIN+GROUP BY.
        #
        # The previous version chained
        #     .annotate(total_tax=Sum(F("lineitem__cgst")+...),
        #               line_item_count=Count("lineitem"))
        # which:
        #   (a) returned WRONG numbers — joining lineitem once and then
        #       both Sum-ing and Count-ing across that same join causes
        #       row-multiplication: total_tax = real_tax × line_item_count.
        #   (b) baked the join into every consumer of get_queryset()
        #       (stats / gst_summary / gstr_export / etc.), so even
        #       endpoints that don't need these annotations paid for the
        #       join. With dev DB at ~900 invoices that's tolerable; at
        #       prod scale it gets noticeable.
        #
        # Subqueries are independent per-row, no row inflation, and
        # downstream actions that don't reference total_tax / line_item_count
        # don't pay for them at all (Postgres skips uncorrelated
        # subqueries that aren't selected).
        from django.db.models import DecimalField, OuterRef, Subquery
        line_items_per_invoice = LineItem.objects.filter(invoice=OuterRef("pk"))
        tax_sum = (
            line_items_per_invoice
            .values("invoice")
            .annotate(t=Sum(F("cgst") + F("sgst") + F("igst")))
            .values("t")
        )
        item_count = (
            line_items_per_invoice
            .values("invoice")
            .annotate(c=Count("id"))
            .values("c")
        )
        queryset = queryset.annotate(
            total_tax=Coalesce(Subquery(tax_sum, output_field=DecimalField()), Decimal("0.00")),
            line_item_count=Coalesce(Subquery(item_count, output_field=IntegerField()), 0),
        )

        return queryset

    def create(self, request, *args, **kwargs):
        """
        Create an invoice + its line items in a single round-trip.

        Pass `line_items` in the request body alongside the invoice fields and
        we'll bulk-create them inside the same transaction as the invoice, then
        update total_amount. Saves the previous "POST /invoices/ then POST
        /invoices/{id}/update_line_items/" pair (was 2 round-trips, ~1s; now
        one ~500ms call).

        `intent_key`, the key the bill form made for this bill, ties every
        send of one intent to one bill (walkthrough W-1, W-8): a key on file
        answers 200 with its bill, whatever else the request carries.
        """
        key = request.data.get("intent_key")
        # "" is no key, as null and none are (contract §1.2, ruled 21 Nov): a page bug can never block a save.
        if key == "":
            key = None
        if key is not None and not (isinstance(key, str) and INTENT_KEY.fullmatch(key)):
            return Response({"error": INTENT_KEY_PROBLEM}, status=status.HTTP_400_BAD_REQUEST)
        if key and (booked := _bill_for_key(key)):
            return self._already_booked(booked)
        line_items_data = request.data.get("line_items") or []

        # Strip line_items from the payload that goes into InvoiceSerializer —
        # the serializer doesn't know about them, and DRF would 400 on extras
        # if we ever turn on strict validation.
        payload = {k: v for k, v in request.data.items() if k != "line_items"}
        assert_period_unlocked(payload.get("business"), payload.get("invoice_date"), "create")
        serializer = self.get_serializer(data=payload)
        serializer.is_valid(raise_exception=True)
        # C1b: a purchase from a supplier with no GSTIN carries no input tax.
        if serializer.validated_data.get("type_of_invoice") == INVOICE_TYPE_INWARD:
            supplier = serializer.validated_data.get("customer")
            problem = itc_refusal(getattr(supplier, "gst_number", ""), line_items_data)
            if problem:
                return Response({"error": problem}, status=status.HTTP_400_BAD_REQUEST)

        bill = serializer.validated_data
        try:
            with transaction.atomic():
                # One supplier bill, one purchase (walkthrough W-2): this door booked a purchase with no check, so a
                # lost answer, two tabs or a restored copy booked it again, its credit again. The rule and the lock
                # are every purchase door's, the firm locked first; override_warnings books it anyway, as on Add
                # Inward Bill.
                if bill.get("type_of_invoice") == INVOICE_TYPE_INWARD:
                    lock_firms([bill["business"].pk])
                    # The same intent sent at once waited on the lock while the first booked it: that bill, not a
                    # duplicate.
                    if key and (booked := _bill_for_key(key)):
                        return self._already_booked(booked)
                    on_file = find_duplicate(bill["business"], bill["invoice_number"], bill["customer"],
                                             bill["invoice_date"])
                    if on_file and str(request.data.get("override_warnings", "")).lower() not in ("true", "1"):
                        return Response(
                            {"error": "duplicate",
                             "detail": f"An inward bill #{bill['invoice_number']} from {bill['customer'].name} "
                                       f"already exists for {on_file.business.name}.",
                             "existing": _existing(on_file)},
                            status=status.HTTP_409_CONFLICT,
                        )
                if key:
                    # In the INSERT: its unique rule decides two at once, and cacheops clears the reads it matches.
                    bill["intent_key"] = key
                self.perform_create(serializer)  # saves invoice + writes audit log
                invoice = serializer.instance

                if line_items_data:
                    new_lis, new_total = build_line_items(invoice, line_items_data, source="form")
                    LineItem.objects.bulk_create(new_lis, batch_size=100)
                    # Bypass save()'s sum() roundtrip — we already know the total,
                    # a sale's to the rupee (B-42).
                    invoice.round_off, invoice.total_amount = bill_total(invoice, new_total)
                    Invoice.objects.filter(pk=invoice.pk).update(total_amount=invoice.total_amount,
                                                                 round_off=invoice.round_off)
                # The draft it was finished from, the challan pieces it bills.
                consume_for_bill(request.data, invoice, request.user)

        except IntegrityError:
            # Two sends of one intent at once: the other booked it, and its key stopped this one (W-1).
            if key and (booked := _bill_for_key(key)):
                return self._already_booked(booked)
            # The DB-level guard (uniq_outward_number_per_business_fy) caught a
            # duplicate the read-then-write suggestion raced past. Same shape
            # as the pre-save duplicate check so the frontend shows its normal
            # duplicate dialog instead of a generic failure. It names the bill
            # on file: after a lost answer, that is the one just saved (W-8).
            start = fy_start(bill.get("invoice_date"))
            clash = start and Invoice.objects.nocache().select_related("customer").filter(
                business=bill.get("business"), invoice_number=bill.get("invoice_number"),
                type_of_invoice=INVOICE_TYPE_OUTWARD, invoice_date__range=(start, date(start.year + 1, 3, 31)),
            ).first()
            return Response(
                {
                    "error": "duplicate_invoice_number",
                    "detail": (
                        "An outward invoice with this number already exists for "
                        "this business in the same financial year"
                        + (f": {_bill_words(clash)}." if clash else ".")
                    ),
                },
                status=status.HTTP_409_CONFLICT,
            )

        # Re-serialize so the response includes the persisted total + line items.
        invoice.refresh_from_db()
        out = self.get_serializer(invoice)
        headers = self.get_success_headers(out.data)
        return Response(out.data, status=status.HTTP_201_CREATED, headers=headers)

    def _already_booked(self, bill):
        """The bill on file for a key sent again, as GET invoices/<id>/ gives it: nothing is booked twice. A draft of
        its sale still saved under its key goes (the re-walk's RW-4; FV-1): a race left it, or a time before the bill
        took it."""
        drop_drafts_under(bill, self.request.user)
        return Response({**self._on_file(bill), "already_booked": True, "detail": _already_saved(bill)})

    def perform_update(self, serializer):
        inst = serializer.instance
        assert_period_unlocked(inst.business_id, inst.invoice_date, "edit")
        vd = serializer.validated_data
        # A bill something is filed against changes its payment mode only (C1, I1).
        locked = any(field != "payment_mode" and getattr(inst, field) != value for field, value in vd.items())
        assert_period_unlocked(
            getattr(vd.get("business"), "id", None) or inst.business_id,
            vd.get("invoice_date") or inst.invoice_date,
            "edit",
        )
        # C1b on a header-only edit (the plain PATCH the SPA sends when no line
        # changed): making the bill a purchase, or changing its supplier, puts
        # the lines on file under a new supplier's GSTIN. Other edits to a bill
        # recorded before C1b go through; check_inward_rates lists those.
        new_type = vd.get("type_of_invoice", inst.type_of_invoice)
        moved = getattr(vd.get("customer", inst.customer), "pk", None) != inst.customer_id
        if new_type == INVOICE_TYPE_INWARD and (new_type != inst.type_of_invoice or moved):
            supplier = vd["customer"] if moved else _supplier_for_credit(inst, False)
            lines = inst.lineitem_set.values("gst_tax_rate", "cgst", "sgst", "igst")
            problem = itc_refusal(getattr(supplier, "gst_number", ""), list(lines))
            if problem:
                raise ValidationError({"error": problem})
        with transaction.atomic():
            if locked:
                # Under the row lock a note's create takes first (I4).
                Invoice.objects.select_for_update().filter(pk=inst.pk).first()
                bill_locked(inst)
            super().perform_update(serializer)

    def perform_destroy(self, instance):
        assert_period_unlocked(instance.business_id, instance.invoice_date, "delete")
        bill_has_notes(instance)
        super().perform_destroy(instance)

    _LINE_SNAPSHOT_FIELDS = (
        "product_name", "hsn_code", "gst_tax_rate", "quantity", "rate",
        "cgst", "sgst", "igst", "amount", "unit",
    )

    def _full_snapshot(self, instance):
        # The header alone is not an invoice. Line items cascade away on delete
        # and were never recorded, so undoing a deleted invoice recreated a row
        # with the old total and zero lines — an "empty invoice" that counted
        # in dashboards but vanished from GSTR rate and HSN tables.
        data = super()._full_snapshot(instance)
        data["line_items"] = [
            {f: (str(getattr(li, f)) if getattr(li, f) is not None else None)
             for f in self._LINE_SNAPSHOT_FIELDS}
            for li in instance.lineitem_set.all()
        ]
        # The challan pieces it billed, which a delete puts back with the
        # buyer: a restore takes them again (I2).
        pieces = list(instance.challan_lines.select_related("challan"))
        if pieces:
            data["challan_lines"] = [{"id": p.id, "challan": p.challan.challan_number, "product_name": p.product_name}
                                     for p in pieces]
        return data

    @action(detail=True, methods=["post"])
    def update_line_items(self, request, pk=None):
        """
        Replace all line items for an invoice in ONE round trip.
        Optionally also patches invoice-level fields (customer, business,
        invoice_number, invoice_date, type_of_invoice, payment_mode) — pass
        them under the "invoice" key — so the front-end can skip the separate
        PATCH call.

        Optimized: bulk_create line items, compute total from incoming data
        (skip the sum() query in Invoice.save()), single transaction, single
        audit-log entry.
        """
        invoice = self.get_object()
        assert_period_unlocked(invoice.business_id, invoice.invoice_date, "edit")
        _incoming = request.data.get("invoice") or {}
        # The SPA sends the parties as strings. Assigned raw, "5" never equalled
        # the 5 the invoice was loaded with, so every edit looked like a move
        # and re-saved each line; a bad id was a 500.
        parties = {
            field: _party(model, _incoming[field], field)
            for field, model in (("customer", Customer), ("business", Business))
            if _incoming.get(field)
        }
        assert_period_unlocked(
            parties["business"].pk if "business" in parties else invoice.business_id,
            _incoming.get("invoice_date") or invoice.invoice_date,
            "edit",
        )
        # Blank is "not recorded"; anything else must be one of the modes, as
        # on create and PATCH. Edits were saved here without the mode at all.
        mode = _incoming.get("payment_mode", "")
        if not isinstance(mode, str) or mode not in PAYMENT_MODE_VALUES | {""}:
            return Response(
                {"error": "Unknown payment mode. Use bank, cash, credit or mixed, or leave it blank."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # The number is read as create reads it: trimmed, never blank (B-35).
        # Kept as typed, "108 " was stored beside "108", which the per-FY
        # number constraint counts as another number.
        number = None
        if "invoice_number" in _incoming:
            try:
                number = InvoiceSerializer().fields["invoice_number"].run_validation(_incoming["invoice_number"])
            except ValidationError as e:
                return Response(
                    {"error": f"Invoice number: {' '.join(map(str, e.detail))}"},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if number == invoice.invoice_number:
                number = None
        # The sale's place of supply, read as create reads it (B-05).
        place = None
        if "place_of_supply" in _incoming:
            checks = InvoiceSerializer()
            try:
                place = checks.validate_place_of_supply(
                    checks.fields["place_of_supply"].run_validation(_incoming["place_of_supply"]))
            except ValidationError as e:
                return Response(
                    {"error": f"Place of supply: {' '.join(map(str, e.detail))}"},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        line_items_data = request.data.get("line_items", [])
        invoice_data = request.data.get("invoice", {})

        old_total = invoice.total_amount
        old_inv_number = invoice.invoice_number
        old_inv_date = invoice.invoice_date
        old_payment_mode = invoice.payment_mode
        old_place = invoice.place_of_supply

        with transaction.atomic():
            # Two concurrent replaces persisted BOTH line sets under one total;
            # the row lock serialises them.
            invoice = Invoice.objects.select_for_update().get(pk=invoice.pk)
            # Every line row is replaced: a bill with credit notes or billed
            # challan pieces is refused whole, its payment mode too (C1, I1).
            # Under the row lock a note's create takes first (I4).
            bill_locked(invoice)
            # Saved since the form opened it, in another tab or on another device: the second save took the bill
            # whole, and the first change was lost while both said "Updated" (W-5). Under the lock, so two at once
            # can't both pass; nothing is written yet.
            changed = _changed_since(invoice, request.data.get("version"))
            if changed:
                return Response(changed, status=status.HTTP_409_CONFLICT)
            stored_place = _number_place(invoice)
            stored_customer, stored_business = invoice.customer_id, invoice.business_id
            # 1. Patch invoice-level fields if provided (in-memory only)
            if invoice_data:
                if "customer" in parties:
                    invoice.customer = parties["customer"]
                if "business" in parties:
                    invoice.business = parties["business"]
                if "invoice_date" in invoice_data:
                    invoice.invoice_date = invoice_data["invoice_date"]
                if "type_of_invoice" in invoice_data:
                    invoice.type_of_invoice = invoice_data["type_of_invoice"]
                if "payment_mode" in invoice_data:
                    invoice.payment_mode = invoice_data["payment_mode"]
                if place is not None:
                    invoice.place_of_supply = place
                # Last, against the firm, year and type as patched.
                if number is not None and not _keeps_padded_twin(invoice, number, stored_place):
                    invoice.invoice_number = number

            # C1b, as on create, against the supplier as patched. Nothing has
            # been written yet, so returning here leaves the invoice as it was.
            if invoice.type_of_invoice == INVOICE_TYPE_INWARD:
                supplier = _supplier_for_credit(invoice, invoice.customer_id != stored_customer)
                problem = itc_refusal(getattr(supplier, "gst_number", ""), line_items_data)
                if problem:
                    return Response({"error": problem}, status=status.HTTP_400_BAD_REQUEST)

            # 2. Delete old line items + bulk-create new ones.
            # _raw_delete bypasses the post_delete signal in billing/signals.py
            # that would otherwise re-sum line items + UPDATE invoice each time.
            # We're already setting total_amount explicitly below.
            old_lis_qs = LineItem.objects.filter(invoice=invoice)
            # The lines as stored, for those the edit left as they were.
            kept = {str(li.pk): li for li in old_lis_qs}
            lines_before = sum((li.amount for li in kept.values()), Decimal("0"))
            # An old walk-in sale from another State, edited with no place sent
            # and its parties kept: the bill can't say where the goods went, but
            # its heads say how it was billed, as the form reads them (G2's N2).
            # Left to the buyer's State, an unrelated edit re-filed it IGST.
            if (place is None and (invoice.customer_id, invoice.business_id) == (stored_customer, stored_business)
                    and place_unsettled(invoice)):
                # The Centre's 99 is stored as none, the parties deciding (the place-99 ruling, full review of PR 2).
                invoice.place_of_supply = worked_out_place(place_from_heads(invoice.business, invoice.party, *(
                    sum((getattr(li, head) or 0 for li in kept.values()), Decimal("0")) for head in HEADS)))
            old_lis_qs._raw_delete(old_lis_qs.db)

            # After the in-memory patch above, so a changed customer, business or
            # place of supply is reflected in the interstate decision.
            new_lis, new_total = build_line_items(invoice, line_items_data, source="form", kept=kept)
            if new_lis:
                LineItem.objects.bulk_create(new_lis, batch_size=100)

            # 3. Save the header through save(): a queryset update() skipped
            #    simple-history (this is the hot edit path, so the history table
            #    missed most real total changes) and surfaced a duplicate number
            #    as a raw 500 instead of the create path's clean 409.
            # A sale rounds again only when the edit changed its lines' money (B-42).
            invoice.round_off, invoice.total_amount = bill_total(invoice, new_total, before=lines_before)
            try:
                with transaction.atomic():
                    invoice.save()
            except IntegrityError:
                # The lines were already replaced above; a 409 must undo that
                # too, or the invoice keeps the new lines under the old number.
                transaction.set_rollback(True)
                return Response(
                    {"error": f"Invoice number {invoice.invoice_number} already exists for this business in this financial year.",
                     "code": "duplicate_invoice_number"},
                    status=status.HTTP_409_CONFLICT,
                )
            # bulk_create and _raw_delete send no signals, so cacheops never
            # heard about the new lines — prod could serve the deleted ones
            # for up to 30 minutes.
            # Only when cacheops is really on. It defers invalidation inside
            # atomic() and flushes at commit — outside any try here — so in
            # FAKE mode (CI) or with cacheops off, the call just booked a Redis
            # connection failure for later.
            cacheops_live = getattr(settings, "CACHEOPS_ENABLED", True) and not getattr(settings, "CACHEOPS_FAKE", False)
            try:
                if cacheops_live:
                    from cacheops import invalidate_model, invalidate_obj
                    invalidate_model(LineItem)
                    invalidate_obj(invoice)
            except Exception:
                # cacheops opens a Redis connection to invalidate; without one
                # (CI's Postgres job, a Redis restart) that raised out of the
                # request after the lines were already replaced.
                logger.warning("cacheops invalidation failed after line-item replace", exc_info=True)

            # 4. Single audit log entry
            try:
                changes = {}
                # The total as stored, its round-off in it (B-42), to the column's places.
                stored_total = Decimal(invoice.total_amount).quantize(Decimal("0.001"))
                if old_total != stored_total:
                    changes["total_amount"] = {"old": str(old_total), "new": str(stored_total)}
                if old_inv_number != invoice.invoice_number:
                    changes["invoice_number"] = {"old": str(old_inv_number), "new": str(invoice.invoice_number)}
                if str(old_inv_date) != str(invoice.invoice_date):
                    changes["invoice_date"] = {"old": str(old_inv_date), "new": str(invoice.invoice_date)}
                if old_payment_mode != invoice.payment_mode:
                    changes["payment_mode"] = {"old": old_payment_mode, "new": invoice.payment_mode}
                if old_place != invoice.place_of_supply:
                    changes["place_of_supply"] = {"old": old_place, "new": invoice.place_of_supply}
                details = f"Updated line items ({len(line_items_data)} items)"
                if changes:
                    details += f" + {', '.join(changes.keys())}"
                AuditLog.objects.create(
                    action="updated",
                    entity="invoice",
                    entity_id=invoice.pk,
                    entity_name=self.get_entity_name(invoice),
                    user=request.user if request.user and request.user.is_authenticated else None,
                    details=details,
                    changes=changes or None,
                )
            except Exception:
                logger.exception("Failed to log line items update")

        # Return updated invoice with line items, customer, business in 2 queries.
        # (1 select_related for invoice+customer+business, 1 prefetch for line_items)
        invoice = (
            Invoice.objects
            .select_related("customer", "business")
            .prefetch_related("lineitem_set")
            .get(pk=invoice.pk)
        )
        return Response(InvoiceSerializer(invoice).data)

    @action(detail=True, methods=["get"])
    def summary(self, request, pk=None):
        """Get invoice summary"""
        invoice = self.get_object()
        summary = LineItem.get_invoice_summary(invoice_id=invoice.id)
        serializer = InvoiceSummarySerializer(summary)
        return Response(serializer.data)

    @action(detail=True, methods=["get"])
    def print(self, request, pk=None):
        """Get printable invoice data"""
        invoice = self.get_object()
        line_items = LineItem.objects.filter(invoice_id=invoice.id)
        summary = LineItem.get_invoice_summary(invoice_id=invoice.id)

        # Convert amount to words using num2words
        total_amount = summary.get("total_amount", 0)
        try:
            # Convert to integer rupees for cleaner output
            rupees = int(total_amount)
            # Convert to words and capitalize first letter
            amount_in_words = num2words(rupees, lang="en_IN").title() + " Rupees Only"
        except Exception:
            # Fallback if num2words fails
            amount_in_words = f"{total_amount} Rupees Only"

        data = {
            "invoice": InvoiceSerializer(invoice).data,
            "line_items": LineItemSerializer(line_items, many=True).data,
            "amount_in_words": amount_in_words,
            **summary,
        }

        # Log print action
        with contextlib.suppress(Exception):
            AuditLog.objects.create(
                action="printed",
                entity="invoice",
                entity_id=invoice.pk,
                entity_name=f"#{invoice.invoice_number} - {invoice.customer.name}",
                user=request.user if request.user and request.user.is_authenticated else None,
                details=f"Printed invoice (total: {invoice.total_amount})",
            )

        return Response(data)

    @action(detail=True, methods=["get", "post"])
    def eway_bill(self, request, pk=None):
        """Get or update e-way bill details for an invoice."""
        invoice = self.get_object()

        if request.method == "GET":
            return Response({
                "invoice_id": invoice.id,
                "invoice_number": invoice.invoice_number,
                "total_amount": float(invoice.total_amount),
                "eway_bill_number": invoice.eway_bill_number,
                "transporter_name": invoice.transporter_name,
                "transporter_gstin": invoice.transporter_gstin,
                "vehicle_number": invoice.vehicle_number,
                "vehicle_type": invoice.vehicle_type,
                "transport_mode": invoice.transport_mode,
                "distance_km": invoice.distance_km,
                # A sale's goods outside Chapter 71 over Rs 50,000 (B-31), as the bill page's prompt.
                "requires_eway": eway_required(invoice.type_of_invoice, invoice.lineitem_set.all()),
            })

        # POST — save e-way bill details, each checked as its column holds it: a 400 names the field (P1-a). Not
        # refused on a bill that needs none: one can be made by choice.
        assert_period_unlocked(invoice.business_id, invoice.invoice_date, "edit")
        serializer = EwayBillSerializer(invoice, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()

        with contextlib.suppress(Exception):
            AuditLog.objects.create(
                action="updated", entity="invoice", entity_id=invoice.pk,
                entity_name=f"#{invoice.invoice_number} - E-way Bill",
                user=request.user if request.user.is_authenticated else None,
                details=f"E-way bill updated: {invoice.eway_bill_number or 'pending'}",
            )

        return Response({"message": "E-way bill details saved", "eway_bill_number": invoice.eway_bill_number})

    @action(detail=False, methods=["get"])
    def totals(self, request):
        """Get total amounts for invoices with the same filters as list"""
        queryset = self.get_queryset()

        # Calculate totals
        inward_total = (
            queryset.filter(type_of_invoice="inward").aggregate(Sum("total_amount"))[
                "total_amount__sum"
            ]
            or 0
        )
        outward_total = (
            queryset.filter(type_of_invoice="outward").aggregate(Sum("total_amount"))[
                "total_amount__sum"
            ]
            or 0
        )

        data = {
            "inward_total": inward_total,
            "outward_total": outward_total,
            "net_total": outward_total - inward_total,
        }

        return Response(data)

    @action(detail=False, methods=["get"])
    def all_ids(self, request):
        """Get all invoice IDs matching the current filters"""
        queryset = self.get_queryset()

        # Get only the IDs to minimize data transfer
        invoice_ids = list(queryset.values_list("id", flat=True))

        data = {"ids": invoice_ids, "count": len(invoice_ids)}

        return Response(data)

    @action(detail=False, methods=["get"])
    def monthly_totals(self, request):
        """Get monthly totals for invoices (outward and inward)"""
        from django.db.models.functions import ExtractMonth, ExtractYear

        # Use the same queryset as list to apply filters
        queryset = self.get_queryset()

        # Annotate with month and year
        queryset = queryset.annotate(
            month=ExtractMonth("invoice_date"), year=ExtractYear("invoice_date")
        )

        # Group by month and year, calculate totals
        from django.db.models import Count, Q

        monthly_data = (
            queryset.values("month", "year")
            .annotate(
                outward_total=Sum("total_amount", filter=Q(type_of_invoice="outward")),
                inward_total=Sum("total_amount", filter=Q(type_of_invoice="inward")),
                outward_count=Count("id", filter=Q(type_of_invoice="outward")),
                inward_count=Count("id", filter=Q(type_of_invoice="inward")),
            )
            .order_by("year", "month")
        )

        return Response(monthly_data)

    @action(detail=False, methods=["get"])
    def distribution(self, request):
        """Get distribution of invoices by type"""
        # Use the same queryset as list to apply filters
        queryset = self.get_queryset()

        # Calculate totals by type
        from django.db.models import Count

        outward_total = queryset.filter(type_of_invoice="outward").aggregate(
            total=Sum("total_amount"), count=Count("id")
        )

        inward_total = queryset.filter(type_of_invoice="inward").aggregate(
            total=Sum("total_amount"), count=Count("id")
        )

        other_total = queryset.exclude(
            type_of_invoice__in=["outward", "inward"]
        ).aggregate(total=Sum("total_amount"), count=Count("id"))

        distribution = {
            "outward_total": outward_total["total"] or 0,
            "outward_count": outward_total["count"] or 0,
            "inward_total": inward_total["total"] or 0,
            "inward_count": inward_total["count"] or 0,
            "other_total": other_total["total"] or 0,
            "other_count": other_total["count"] or 0,
        }

        return Response(distribution)

    @action(detail=False, methods=["get"])
    def stats(self, request):
        """Get consolidated dashboard stats"""
        # filter_queryset as list() does, so the list's search box narrows the cards too: SearchFilter runs only there.
        queryset = self.filter_queryset(self.get_queryset())

        results = {}
        # 1. Totals
        #
        # Invoice-level sums and line-item tax sums MUST come from separate
        # aggregates. Putting them in one .aggregate() makes Django join
        # billing_lineitem, so an invoice with N line items appears N times and
        # Sum("total_amount") / Count("id") count it N times — a 2-line invoice
        # was inflating dashboard sales by its own value. (Same row-
        # multiplication trap already documented in get_queryset(); it survived
        # here.) The tax sums are correct over the joined rows, since one row
        # per line item is exactly what they want.
        totals = queryset.aggregate(
            outward=Coalesce(
                Sum("total_amount", filter=Q(type_of_invoice="outward")),
                Decimal("0.00"),
            ),
            inward=Coalesce(
                Sum("total_amount", filter=Q(type_of_invoice="inward")),
                Decimal("0.00"),
            ),
            count=Count("id"),
            outward_count=Count("id", filter=Q(type_of_invoice="outward")),
            inward_count=Count("id", filter=Q(type_of_invoice="inward")),
        )
        tax_totals = LineItem.objects.filter(
            invoice_id__in=queryset.values("id")
        ).aggregate(
            outward_tax=Coalesce(
                Sum(
                    F("cgst") + F("sgst") + F("igst"),
                    filter=Q(invoice__type_of_invoice="outward"),
                ),
                Decimal("0.00"),
            ),
            inward_tax=Coalesce(
                Sum(
                    F("cgst") + F("sgst") + F("igst"),
                    filter=Q(invoice__type_of_invoice="inward"),
                ),
                Decimal("0.00"),
            ),
        )
        totals.update(tax_totals)

        # 2. Monthly summary
        monthly_raw = (
            queryset.annotate(
                month=ExtractMonth("invoice_date"), year=ExtractYear("invoice_date")
            )
            .values("month", "year")
            .annotate(
                outward_total=Coalesce(
                    Sum("total_amount", filter=Q(type_of_invoice="outward")),
                    Decimal("0.00"),
                ),
                inward_total=Coalesce(
                    Sum("total_amount", filter=Q(type_of_invoice="inward")),
                    Decimal("0.00"),
                ),
                outward_count=Count("id", filter=Q(type_of_invoice="outward")),
                inward_count=Count("id", filter=Q(type_of_invoice="inward")),
            )
            .order_by("-year", "-month")
        )

        results["totals"] = {
            "outward": float(totals["outward"]),
            "inward": float(totals["inward"]),
            "net": float(totals["outward"] - totals["inward"]),
            "tax": float(totals["outward_tax"]),
            "inward_tax": float(totals["inward_tax"]),
            "count": totals["count"],
            "outward_count": totals["outward_count"],
            "inward_count": totals["inward_count"],
        }
        # Per-month output tax and input credit, aggregated on LineItem
        # directly — joining the tax into monthly_raw's invoice-level query
        # would re-introduce the row-multiplication bug fixed in `totals`
        # above. The Easy-mode GST tile needs the output tax to show a real
        # month; the GST page's tax trend plots both (C-13).
        monthly_tax = {
            (t["y"], t["m"], t["invoice__type_of_invoice"]): float(t["tax"] or 0)
            for t in LineItem.objects.filter(invoice_id__in=queryset.values("id"))
            .annotate(m=ExtractMonth("invoice__invoice_date"),
                      y=ExtractYear("invoice__invoice_date"))
            .values("y", "m", "invoice__type_of_invoice")
            .annotate(tax=Sum(F("cgst") + F("sgst") + F("igst")))
        }
        results["monthly"] = [
            {
                "month": m["month"],
                "year": m["year"],
                "outward_total": float(m["outward_total"]),
                "inward_total": float(m["inward_total"]),
                "outward_count": m["outward_count"],
                "inward_count": m["inward_count"],
                "outward_tax": monthly_tax.get((m["year"], m["month"], "outward"), 0.0),
                "inward_tax": monthly_tax.get((m["year"], m["month"], "inward"), 0.0),
            }
            for m in monthly_raw
        ]

        # 3. Top Customers
        top_customers = (
            queryset.filter(type_of_invoice="outward")
            .values("customer_id", "customer__name")
            .annotate(total=Sum("total_amount"))
            .order_by("-total")[:5]
        )
        results["top_customers"] = [
            {
                "id": c["customer_id"],
                "name": c["customer__name"],
                "total": float(c["total"] or 0),
            }
            for c in top_customers
        ]

        # 4. Top Products — grouped by name only. Grouping by (name, hsn) split
        # one product into several rows whenever historical line items carried a
        # different HSN, so the same product appeared twice in the widget. `unit`
        # comes off the line items; the widget used to print "units" for
        # everything, grams included.
        # In any case, as products/top and the product's own page count its lines (round-2 review M-4): "Silver Payal"
        # and "SILVER PAYAL" were two rows opening one product. A row shows one of its lines' spellings.
        from django.db.models import Max as _Max
        from django.db.models.functions import Lower as _Lower
        top_products = (
            LineItem.objects.filter(
                invoice__in=queryset, invoice__type_of_invoice="outward"
            )
            .annotate(name_lower=_Lower("product_name"))
            .values("name_lower")
            .annotate(
                name_pick=_Max("product_name"),
                total_rev=Sum("amount"),
                total_qty=Sum("quantity"),
                # aliases must not shadow the field names, or Count() below
                # resolves to the aggregate instead of the column
                hsn_pick=_Max("hsn_code"),
                unit_pick=_Max("unit"),
                hsn_variants=Count("hsn_code", distinct=True),
                # A name sold in grams and in pieces adds them up: the row then says "units", not one of them
                # (review of C-36, M-2).
                unit_variants=Count("unit", distinct=True),
            )
            .order_by("-total_rev")[:5]
        )
        # Each row's product on file, so the row opens it (B-32): the dashboard linked rows to made-up ids ("Product
        # not found"). One query; none on file, no id.
        top_products = list(top_products)
        on_file = _products_named([p["name_pick"] for p in top_products])
        results["top_products"] = [
            {
                "id": on_file[p["name_pick"]],
                "name": p["name_pick"],
                "total": float(p["total_rev"] or 0),
                "qty": float(p["total_qty"] or 0),
                "hsn": p["hsn_pick"] or "",
                "unit": p["unit_pick"] or "",
                "unit_variants": p["unit_variants"],
                "hsn_variants": p["hsn_variants"],
            }
            for p in top_products
        ]

        # 5. Recent Invoices
        recent_invoices = InvoiceListSerializer(
            queryset.order_by("-created_at")[:5], many=True
        ).data
        results["recent_invoices"] = recent_invoices

        # 6. Tax Distribution (CGST/SGST/IGST breakdown) of the tax on sales:
        # the purchases' input credit was added to it (C-14).
        tax_agg = LineItem.objects.filter(invoice__in=queryset, invoice__type_of_invoice="outward").aggregate(
            cgst=Coalesce(Sum("cgst"), Decimal("0.00")),
            sgst=Coalesce(Sum("sgst"), Decimal("0.00")),
            igst=Coalesce(Sum("igst"), Decimal("0.00")),
        )
        results["tax_distribution"] = {
            "cgst": float(tax_agg["cgst"]),
            "sgst": float(tax_agg["sgst"]),
            "igst": float(tax_agg["igst"]),
        }

        return Response(results)

    @action(detail=False, methods=["get"])
    def check_duplicate(self, request):
        """Check if an invoice number already exists for a business in a given
        financial year + invoice type.

        Previously only checked (business, invoice_number, current-FY-by-today).
        That missed:
          - duplicates on the SAME number in the SAME FY but a *different type*
            (an outward "12" can legitimately coexist with an inward "12")
          - back-dated entry into a *past* FY — the today-based check would
            misreport "no duplicate" because the past FY wasn't even in scope.
        A real audit of the prod DB found 6 same-(business, number, FY, type)
        collisions that slipped through the old check.

        Now the FY is derived from the supplied invoice_date when provided
        (falls back to today's FY), and type_of_invoice gates the lookup.
        """
        # Stored numbers are trimmed, so " 108 " is checked as "108".
        invoice_number = request.query_params.get("invoice_number", "").strip()
        business_id = request.query_params.get("business_id", "")
        exclude_id = request.query_params.get("exclude_id", "")
        customer_id = request.query_params.get("customer_id", "")
        type_of_invoice = (request.query_params.get("type_of_invoice") or "").lower()
        invoice_date_str = request.query_params.get("invoice_date", "")

        if not invoice_number or not business_id:
            return Response({"exists": False})

        # Resolve the FY from the supplied invoice_date when present; fall
        # back to "this FY by wall-clock today" for backward compat.
        target_date = None
        if invoice_date_str:
            try:
                target_date = datetime.strptime(invoice_date_str, "%Y-%m-%d").date()
            except (TypeError, ValueError):
                target_date = None
        if target_date is None:
            target_date = timezone.localdate()
        fy_start = datetime(
            target_date.year if target_date.month >= 4 else target_date.year - 1,
            4, 1,
        ).date()
        fy_end = datetime(fy_start.year + 1, 3, 31).date()

        qs = Invoice.objects.filter(
            invoice_number=invoice_number,
            business_id=business_id,
            invoice_date__gte=fy_start,
            invoice_date__lte=fy_end,
        )
        if type_of_invoice in ("outward", "inward"):
            qs = qs.filter(type_of_invoice=type_of_invoice)
        if exclude_id:
            qs = qs.exclude(id=exclude_id)

        # A purchase named with its supplier goes by the one inward rule
        # (find_duplicate): the supplier by GSTIN, so one supplier on two
        # records is one supplier; the number spelt one way; that FY. Two
        # suppliers may both number a bill "1".
        supplier = Customer.objects.filter(pk=customer_id).first() if type_of_invoice == "inward" and customer_id else None
        # Under any firm of its GSTIN, named when it is another (WK-2).
        firm = "this business"
        if supplier is not None:
            from billing.api.inward_bills_service import find_duplicate
            business = Business.objects.filter(pk=business_id).first()
            on_file = business is not None and find_duplicate(
                business, invoice_number, supplier, target_date, exclude_id=exclude_id or None)
            exists = bool(on_file)
            if on_file and on_file.business_id != business.pk:
                firm = on_file.business.name
        else:
            exists = qs.exists()
        return Response({
            "exists": exists,
            "message": (
                f"Invoice #{invoice_number} already exists for {firm} "
                f"in FY {fy_start.year}-{str(fy_start.year + 1)[2:]}"
                + (f" ({type_of_invoice})" if type_of_invoice in ("outward", "inward") else "")
                if exists else ""
            ),
        })

    @action(detail=False, methods=["get"])
    def data_quality(self, request):
        """Snapshot of common data-hygiene issues that will bite at filing time.

        Surfaces:
          - invoices_no_line_items   : invoices with zero LineItems (won't
                                       appear on GSTR-1 rate-slab tables)
          - line_items_missing_hsn   : line items with empty hsn_code
                                       (unfilable in GSTR-1 HSN summary)
          - line_items_bad_hsn       : sales lines whose HSN code isn't
                                       4, 6 or 8 digits (C-19)
          - duplicate_invoice_groups : same (business, number, FY, type)
                                       collisions — GST portal rejects these
                                       on filing. A purchase repeats only
                                       from its own supplier (C-33).

        Counts only — drill-downs come from existing list APIs (filterable).
        """
        from django.db.models import Case, When
        from django.db.models.functions import ExtractYear
        empty_inv = Invoice.objects.filter(lineitem__isnull=True).count()
        no_hsn = LineItem.objects.filter(
            Q(hsn_code__isnull=True) | Q(hsn_code="")
        ).count()
        bad_hsn = _bad_hsn_lines().count()

        # Same-(business, number, FY, type) collisions.
        # FY math (Apr-Mar) used to be done in a Python loop streaming
        # every Invoice row to the application — ~1000 rows = ~50ms over
        # a remote DB. Push it to SQL: derive `fy` as a CASE expression
        # on the year of invoice_date, then GROUP BY in the database.
        fy_year = Case(
            When(invoice_date__month__gte=4, then=ExtractYear("invoice_date")),
            default=ExtractYear("invoice_date") - 1,
        )
        dup_groups = (
            Invoice.objects
            .exclude(invoice_date__isnull=True)
            .exclude(invoice_number__isnull=True)
            .exclude(invoice_number="")
            .annotate(_fy=fy_year, _supplier=_supplier_key())
            .values("business_id", "invoice_number", "_fy", "type_of_invoice", "_supplier")
            .annotate(c=Count("id"))
            .filter(c__gt=1)
            .count()
        )

        return Response({
            "invoices_no_line_items": empty_inv,
            "line_items_missing_hsn": no_hsn,
            "line_items_bad_hsn": bad_hsn,
            "duplicate_invoice_groups": dup_groups,
            "has_issues": (empty_inv + no_hsn + bad_hsn + dup_groups) > 0,
        })

    @action(detail=False, methods=["get"])
    def gst_summary(self, request):
        return gstr1.gst_summary(self, request)

    @action(detail=False, methods=["get"])
    def gstr_export(self, request):
        return gstr1.gstr_export(self, request)

    @action(detail=False, methods=["get"], url_path="gstr1-portal-json")
    def gstr1_portal_json(self, request):
        return gstr1.gstr1_portal_json(self, request)

    @action(detail=False, methods=["get"])
    def next_invoice_number(self, request):
        """Get the next invoice number for a business.

        Accepts optional `invoice_date` (YYYY-MM-DD) so back-dated entries get
        the next number for the *date's* FY, not today's FY. Without it,
        defaults to today (legacy behaviour).
        """
        business_id = request.query_params.get("business_id")
        invoice_type = request.query_params.get("type_of_invoice", INVOICE_TYPE_OUTWARD)
        invoice_date_str = request.query_params.get("invoice_date")

        if not business_id:
            return Response(
                {"error": "Business ID is required"}, status=status.HTTP_400_BAD_REQUEST
            )

        # Get the financial year
        from datetime import datetime

        ref_date = None
        if invoice_date_str:
            try:
                ref_date = datetime.strptime(invoice_date_str, "%Y-%m-%d").date()
            except ValueError:
                ref_date = None
        if not ref_date:
            ref_date = timezone.localdate()
        # Get financial year start date (April 1st)
        start_date = (
            datetime(ref_date.year - 1, 4, 1).date()
            if ref_date.month < 4
            else datetime(ref_date.year, 4, 1).date()
        )

        # Only numbers whose shape we recognize count: pure digits ("100"), or
        # PREFIX/FY/digits ("SGJ/2024-25/108", "KGH2/2024-25/108": the firm form
        # allows digits and dashes in the prefix). Without this filter, an
        # invoice with a programmatically-generated body like "P1778291284"
        # would extract the timestamp suffix and become the "max", leaking
        # 1.7-billion as the suggested next number.
        import re

        recognized = r"^(?:\d+|[A-Za-z0-9-]+/\d{4}-\d{2}/\d+)\s*$"

        # Scope to the chosen FY (start_date .. start_date + 1 year - 1 day),
        # so a back-dated entry in FY 2024-25 doesn't get its next-number
        # inferred from FY 2025-26 invoices.
        fy_end = datetime(start_date.year + 1, 3, 31).date()

        # The series: the firm's own prefix. With none set, the series of the
        # firm's newest bill of this type in that year, by date, plain numbers
        # included; a year with none yet starts in the series of the newest bill
        # before it. A supplier's "SRT/2026-27/0099" typed in as a purchase made
        # the next sale "SRT/2026-27/22" when every type was read; a stray older
        # series, or a paper bill entered late, switched a firm's series.
        try:
            biz = Business.objects.get(id=business_id)
            prefix = biz.invoice_prefix.strip() if biz.invoice_prefix else ""
        except Business.DoesNotExist:
            prefix = ""
        if not prefix:
            mine = Invoice.objects.filter(
                business_id=business_id, type_of_invoice=invoice_type, invoice_number__regex=recognized,
            ).order_by("-invoice_date", "-id")
            newest = (
                mine.filter(invoice_date__gte=start_date, invoice_date__lte=fy_end).first()
                or mine.filter(invoice_date__lt=start_date).first()
                or mine.first()
            )
            if newest and "/" in newest.invoice_number:
                prefix = newest.invoice_number.split("/", 1)[0]

        fy_numbers = Invoice.objects.filter(
            business_id=business_id,
            invoice_date__gte=start_date,
            invoice_date__lte=fy_end,
            type_of_invoice=invoice_type,
            invoice_number__regex=recognized,
        ).values_list("invoice_number", flat=True)

        # The series counts on from its own highest number this year. A series
        # with none yet (a prefix set mid-year) carries on from the year's
        # highest number of any series, as the paper book does (re-review of D-15).
        in_series = re.compile(rf"^{re.escape(prefix)}/\d{{4}}-\d{{2}}/\d+\s*$") if prefix else re.compile(r"^\d+\s*$")
        series_max = year_max = 0
        for number in fy_numbers:
            n = int(re.search(r"(\d+)\s*$", number).group(1))
            year_max = max(year_max, n)
            if in_series.match(number):
                series_max = max(series_max, n)
        next_number = (series_max or year_max) + 1

        # Build the next invoice number
        fy_start = start_date.year
        fy_str = f"{fy_start}-{str(fy_start + 1)[2:]}"
        next_invoice_number_str = f"{prefix}/{fy_str}/{next_number}" if prefix else str(next_number)

        return Response({"next_invoice_number": next_invoice_number_str})


def _locked_bills(*bills):
    """Lock the bills' rows, in id order, then refuse any something is filed
    against. Call it in a transaction that holds through the write: a credit
    note's create takes the same lock first, so a note and a line write
    can't pass each other (I4, N3)."""
    list(Invoice.objects.select_for_update().filter(pk__in={bill.pk for bill in bills}).order_by("pk"))
    for bill in bills:
        bill_locked(bill)


@method_decorator(csrf_exempt, name="dispatch")
class LineItemViewSet(viewsets.ModelViewSet):
    queryset = LineItem.objects.all().select_related("invoice")
    serializer_class = LineItemSerializer
    pagination_class = StandardResultsSetPagination
    permission_classes = [RoleBasedPermission]

    def get_queryset(self):
        queryset = super().get_queryset()

        # Filter by invoice if provided in URL path or query params
        invoice_id = self.kwargs.get("invoice_id") or self.request.query_params.get(
            "invoice_id"
        )
        if invoice_id:
            queryset = queryset.filter(invoice_id=invoice_id)

        return queryset

    _BUILT_FIELDS = ("gst_tax_rate", "cgst", "sgst", "igst", "amount")

    @staticmethod
    def _built(invoice, data, instance=None):
        """The money fields as the invoice paths would write them (M14): rate
        through the slab allowlist, heads by direction in whole paise, the
        amount and the tax checked against qty x rate and the rate."""
        fields = ("product_name", "hsn_code", "gst_tax_rate", "quantity", "rate", "cgst", "sgst", "igst", "amount", "unit")
        item = {f: data[f] if f in data else getattr(instance, f, None) for f in fields}
        (line,), _ = build_line_items(invoice, [item], source="form")
        return {f: getattr(line, f) for f in LineItemViewSet._BUILT_FIELDS}

    # A line added, changed or removed here rounds a sale again when its
    # lines' money moves (Invoice.rebill; review of G8, S1).
    # None of them on a bill something is filed against (C1, I1), asked
    # under the bill's row lock (N3).
    def perform_create(self, serializer):
        invoice = serializer.validated_data["invoice"]
        with transaction.atomic():
            _locked_bills(invoice)
            before = invoice.lines_total()
            serializer.save(customer=invoice.customer, **self._built(invoice, serializer.validated_data))
            invoice.rebill(before)

    def perform_update(self, serializer):
        inv = serializer.instance.invoice
        assert_period_unlocked(inv.business_id, inv.invoice_date, "edit")
        with transaction.atomic():
            _locked_bills(inv, serializer.validated_data.get("invoice", inv))
            before = inv.lines_total()
            serializer.save(customer=inv.customer, **self._built(inv, serializer.validated_data, serializer.instance))
            inv.rebill(before)

    def perform_destroy(self, instance):
        inv = instance.invoice
        assert_period_unlocked(inv.business_id, inv.invoice_date, "edit")
        with transaction.atomic():
            _locked_bills(inv)
            before = inv.lines_total()
            super().perform_destroy(instance)
            inv.rebill(before)

    def create(self, request, *args, **kwargs):
        # Get invoice_id from URL path if available
        invoice_id = self.kwargs.get("invoice_id")
        if invoice_id:
            with transaction.atomic():
                _inv = Invoice.objects.filter(id=invoice_id).only("business_id", "invoice_date").first()
                if _inv:
                    assert_period_unlocked(_inv.business_id, _inv.invoice_date, "edit")
                    _locked_bills(_inv)  # before the try: its 409 isn't a 400
                try:
                    # Its own savepoint: a failure caught below leaves nothing written.
                    with transaction.atomic():
                        before = _inv.lines_total() if _inv else Decimal("0")
                        # Use the LineItem.create_line_item_for_invoice method directly
                        # This method handles all the calculations and validations
                        line_item = LineItem.create_line_item_for_invoice(
                            product_name=request.data.get("product_name"),
                            quantity=request.data.get("quantity"),
                            rate=request.data.get("rate"),
                            invoice_id=invoice_id,
                        )
                        Invoice.objects.get(id=invoice_id).rebill(before)

                    # Return the serialized line item
                    serializer = self.get_serializer(line_item)
                    return Response(serializer.data, status=status.HTTP_201_CREATED)

                except Invoice.DoesNotExist:
                    return Response(
                        {"error": f"Invoice with ID {invoice_id} does not exist"},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                except Exception as e:
                    return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)

        # Plain POST /line-items/ with the invoice in the body: the guard above
        # only ran for URL-kwarg creates, and the post-save signal then rewrote
        # a filed invoice's total.
        body_invoice_id = request.data.get("invoice")
        if body_invoice_id:
            _inv = Invoice.objects.filter(id=body_invoice_id).only("business_id", "invoice_date").first()
            if _inv is None:
                return Response({"error": f"Invoice with ID {body_invoice_id} does not exist"}, status=status.HTTP_404_NOT_FOUND)
            assert_period_unlocked(_inv.business_id, _inv.invoice_date, "edit")
        return super().create(request, *args, **kwargs)

    @action(detail=False, methods=["post"])
    def create_for_invoice(self, request):
        """Create a line item for an invoice"""
        invoice_id = request.data.get("invoice_id")
        product_name = request.data.get("item_name")
        qty = request.data.get("qty")
        rate = request.data.get("rate")

        if not all([invoice_id, product_name, qty, rate]):
            return Response(
                {"error": "Missing required fields"}, status=status.HTTP_400_BAD_REQUEST
            )

        # Had no lock check at all, and a bad id 500ed inside the model helper.
        target = Invoice.objects.filter(id=invoice_id).only("business_id", "invoice_date").first()
        if target is None:
            return Response({"error": f"Invoice with ID {invoice_id} does not exist"}, status=status.HTTP_404_NOT_FOUND)
        assert_period_unlocked(target.business_id, target.invoice_date, "edit")
        with transaction.atomic():
            _locked_bills(target)
            before = target.lines_total()

            line_item = LineItem.create_line_item_for_invoice(
                invoice_id=invoice_id,
                product_name=product_name,
                rate=rate,
                quantity=qty,
            )
            # Wrote the bare line sum over a rounded sale's total (review of G8, M2).
            target.rebill(before)

        return Response(LineItemSerializer(line_item).data)


class CSVImportView(APIView):
    """
    API endpoint for importing data from CSV files.
    Supports importing customers and products. Invoices come in through bulk
    import, as an .xlsx's do (review of P2-G3a, R0).
    """
    permission_classes = [RoleBasedPermission]

    parser_classes = [MultiPartParser]

    def get(self, request):
        # Just return a simple response
        return Response({"message": "CSV Import API ready"})

    def post(self, request):
        # Check if file is provided
        if "file" not in request.FILES:
            return Response(
                {"error": "No file provided"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Get the import type. The app's import screen sends it as `type`:
        # read only as `import_type`, every product or customer CSV uploaded
        # from the app was processed as invoices.
        import_type = request.data.get("import_type") or request.data.get("type")
        if import_type not in ["customer", "product"]:
            return Response(
                {
                    "error": "Invalid import type. Must be one of: customer, product"
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        # The firm, for customers, asked for in plain words (A-09).
        business_id = request.data.get("business_id")
        if import_type == "customer" and not business_id:
            return Response(
                {"error": "Pick the firm these customers belong to."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Get the uploaded file. Its name, size and counts are all that's
        # logged: the whole file went in, names and GSTINs (A-44).
        csv_file = request.FILES["file"]
        logger.info("CSV import of %s: %s, %s bytes", import_type, csv_file.name, csv_file.size)

        # CSV, or Excel as the import pages say it may be (A-09). An .xls
        # can't be read here, and was refused in its codec's words (review of
        # P2-G3a, M6).
        if csv_file.name.lower().endswith(".xls"):
            return Response(
                {"error": "Save it as .xlsx or CSV, then upload it."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not csv_file.name.lower().endswith((".csv", ".xlsx")):
            return Response(
                {"error": "The file must be a CSV or an Excel (.xlsx) file."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Process the CSV file
        try:
            file_content = csv_file.read()

            # Process the CSV file based on import type
            if import_type == "customer":
                result = process_customer_csv(file_content, int(business_id))
            else:
                result = process_product_csv(file_content)

            # Counts only: the errors and notes name the parties (A-44; review of P2-G3a, M5).
            logger.info("CSV import of %s: %s", import_type,
                        {key: (len(value) if isinstance(value, list) else value) for key, value in result.items()})

            return Response(result, status=status.HTTP_201_CREATED)
        except CSVImportError as e:
            logger.error(f"CSV import error: {e}")
            return Response(
                {"error": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except Exception as e:
            logger.error(f"Unexpected error during import: {e}", exc_info=True)
            return Response(
                {"error": "An unexpected error occurred during import"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )


class BulkInvoiceImportView(APIView):
    """
    API endpoint for bulk importing invoices from parsed Excel data.
    Accepts JSON with invoice data (parsed on the frontend from Excel files).

    Optimized: pre-fetches businesses/customers/duplicates in batches and uses
    bulk_create for line items, dropping ~200 round-trips for a 23-invoice import
    down to ~10. Wrapped in a single transaction for atomicity.
    """
    permission_classes = [RoleBasedPermission]

    def post(self, request):
        return run_bulk_import(request)

@method_decorator(csrf_exempt, name="dispatch")
class AIInvoiceProcessingView(APIView):
    """
    API endpoint for AI-powered invoice processing using Google Gemini.
    Processes invoice images and extracts structured data.
    """
    permission_classes = [RoleBasedPermission]

    parser_classes = [MultiPartParser]

    def post(self, request):
        """Process an invoice image and extract data"""
        try:
            # Validate request
            if "image" not in request.FILES:
                return Response(
                    {"error": "No image file provided", "retry": False},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            image_file = request.FILES["image"]

            # HEIC added for iPhone photo uploads — pillow-heif registered
            # an opener on Pillow, and AIInvoiceProcessor._normalize_image
            # always re-encodes to JPEG before going to Gemini (which only
            # accepts JPEG/PNG inline). Browsers send `image/heic` or
            # `image/heif`; some HEIC files come through as
            # `application/octet-stream` because the browser couldn't
            # sniff them — we let those through and rely on PIL to
            # validate during normalization.
            # WebP decodes as the others; a PDF is read as one (A-33).
            allowed_types = [
                "image/jpeg", "image/jpg", "image/png",
                "image/heic", "image/heif", "image/webp", "application/pdf",
                "application/octet-stream",  # fallback for .heic from some browsers
            ]
            if image_file.content_type not in allowed_types:
                return Response(
                    {"error": "This kind of file can't be read. Upload a photo (JPEG, PNG, HEIC, WebP) or a PDF.",
                     "retry": False},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            # Validate file size (max 20MB — bumped from 10MB to handle
            # modern iPhone HEIC photos which routinely hit 10-15MB).
            if image_file.size > 20 * 1024 * 1024:
                return Response(
                    {
                        "error": "File too large. Maximum size is 20MB.", "retry": False,
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

            # business_id is OPTIONAL — when omitted, the AI extracts the
            # recipient GSTIN from the invoice and the frontend looks up
            # the matching Business after extraction. When provided, the
            # prompt is scoped to that business's customers for better
            # match accuracy on suppliers we already know.
            business_id = request.data.get("business_id") or None

            # Process the image with AI
            processor = AIInvoiceProcessor()
            extracted_data = processor.process_invoice_image(
                image_file, business_id=business_id
            )
            # The read is paid for: what follows only adds to it, and a failure
            # there is logged, the read kept, where it was lost to a 500 (review
            # of P2-G4, S-11).
            found = {"matched_business": None, "detected_type": None, "inter_firm_buyer": None, "firm_match": {}}
            already_on_file = None
            try:
                # Goods named, coded and measured as the product list has them (A-16).
                match_products(extracted_data.get("line_items") or [])

                # Which of our firms the bill is for, and its direction, the other
                # party promoted into the customer_* fields the review binds: by a
                # firm's name too, its GSTIN often misread (A-04).
                found = detect_firm(extracted_data)
                firm, buyer = found["matched_business"], found["inter_firm_buyer"]
                already_on_file = bill_on_file(firm and firm["id"], found["detected_type"], extracted_data,
                                               buyer and buyer["id"])
            except Exception:
                logger.exception("AI invoice processing: matching a paid read failed; the read is kept")
            matched_business, detected_type = found["matched_business"], found["detected_type"]
            inter_firm_buyer = found["inter_firm_buyer"]

            # Strip internal-only fields before responding. _key_index
            # / _key_total are re-surfaced at the top level so the UI
            # can show "Gemini #2/3" during a bulk import.
            extracted_data.pop("_provider", None)
            preview = extracted_data.pop("_preview", None)
            key_index = extracted_data.pop("_key_index", None)  # 1-indexed
            key_total = extracted_data.pop("_key_total", None)

            return Response(
                {
                    "success": True,
                    "data": extracted_data,
                    "matched_business": matched_business,  # null if no DB match
                    "detected_type": detected_type,        # "inward" / "outward" / null
                    # Inter-firm: both GSTINs on the bill are OUR firms.
                    # matched_business is the seller (outward side);
                    # this is the buyer firm that gets the inward mirror.
                    "inter_firm": inter_firm_buyer is not None,
                    "inter_firm_buyer_business": inter_firm_buyer,
                    # How each side was known as ours: its GSTIN or its name (review of P2-G2, S5).
                    "firm_match": found["firm_match"],
                    # Our firms that share our side's GSTIN, the bill naming none of them, for the card to ask (RR-6).
                    "shared_firms": found.get("shared_firms") or [],
                    # Which of the N rotated Gemini keys handled this
                    # request. Lets the UI show "Gemini #2/3" so the
                    # user can see when they're burning through the
                    # key pool.
                    "key_index": key_index,
                    "key_total": key_total,
                    # Said once read, not after the review and Create (A-33).
                    "already_on_file": already_on_file,
                    # A HEIC's JPEG, for the card to show (A-31).
                    "preview": preview,
                    "message": "Invoice data extracted successfully",
                }
            )

        except AIInvoiceProcessingError as e:
            logger.error(f"AI invoice processing error: {e}")
            # Whether reading it again can help, for the page to say (review of P2-G4, S-5).
            return Response({"error": str(e), "retry": e.retry}, status=status.HTTP_400_BAD_REQUEST)
        except Exception as e:
            logger.error(
                f"Unexpected error during AI invoice processing: {e}", exc_info=True
            )
            return Response(
                {"error": "An unexpected error occurred while processing the invoice", "retry": False},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )


@method_decorator(csrf_exempt, name="dispatch")
class AIInvoiceCreateView(APIView):
    """
    API endpoint for creating invoices from AI-extracted data.
    """
    permission_classes = [RoleBasedPermission]

    # Accept both JSON (legacy / non-AI flows) and multipart (AI Import
    # which now ships the original source image alongside the extracted
    # data so we can store an audit-trail copy).
    parser_classes = [MultiPartParser, JSONParser]

    # One transaction: invoice -> files -> lines -> total -> inter-firm mirror.
    # A mid-flight failure (a Decimal like "1,250") used to leave a stub
    # invoice carrying the AI's total and zero lines.
    @transaction.atomic
    def post(self, request):
        return create_from_ai(request)


class AIInvoiceOnFileView(APIView):
    """Whether a read bill is on file, as its read says it (bill_on_file), with no read and nothing written. A tab
    closed mid-Create left its card held on the device, the bill booked, and the page opened again said "Being created
    in another tab" (walkthrough W-17). The process answers this only with a paid read, and Create by booking; so this
    one asks. The card's fields as the read's: `invoice_number`, `invoice_date`, `customer_name`,
    `customer_gst_number`; and `business_id`, `type_of_invoice`, `inter_firm_buyer_business_id`."""

    permission_classes = [RoleBasedPermission]

    def get(self, request):
        q = request.query_params
        firm, kind = q.get("business_id", ""), q.get("type_of_invoice")
        buyer = q.get("inter_firm_buyer_business_id", "")
        if not (kind in (INVOICE_TYPE_OUTWARD, INVOICE_TYPE_INWARD) and firm.isdigit() and (buyer or "0").isdigit()):
            return Response({"error": "Send the bill's firm and whether it is a sale or a purchase."},
                            status=status.HTTP_400_BAD_REQUEST)
        return Response({"already_on_file": bill_on_file(int(firm), kind, q, int(buyer) if buyer else None)})


def _restore_logs(entity, entity_id):
    """The log an undo of a delete writes for the record it restores.

    Undos run before H7's marker existed left only this, so it is how they
    are told apart from deletes nobody has undone yet.
    """
    detail = Concat(Value("Restored via undo (was #"), Cast(entity_id, CharField()), Value(")"))
    return AuditLog.objects.filter(entity=entity, action="created", details=detail)


class AuditLogViewSet(viewsets.ReadOnlyModelViewSet):
    """Read-only viewset for audit log entries with undo support."""
    permission_classes = [RoleBasedPermission]

    queryset = AuditLog.objects.all().select_related("user")
    serializer_class = AuditLogSerializer
    pagination_class = StandardResultsSetPagination

    def get_queryset(self):
        queryset = super().get_queryset().annotate(
            restored_before=Exists(_restore_logs(OuterRef("entity"), OuterRef("entity_id")))
        )
        # The users page's changes are an admin's to read, as users/ is (review "wave", W1): every role reads this log,
        # and the Dashboard's Recent Activity, so a viewer read who was made an admin or given a new password, by whom.
        if not AdminOnlyPermission().has_permission(self.request, self):
            queryset = queryset.exclude(entity="user")

        action_filter = self.request.query_params.get("action")
        if action_filter and action_filter != "all":
            queryset = queryset.filter(action=action_filter)

        entity = self.request.query_params.get("entity")
        if entity and entity != "all":
            queryset = queryset.filter(entity=entity)

        entity_id = self.request.query_params.get("entity_id")
        if entity_id:
            queryset = queryset.filter(entity_id=entity_id)

        search = self.request.query_params.get("search")
        if search:
            queryset = queryset.filter(
                Q(entity_name__icontains=search) | Q(details__icontains=search)
            )

        return queryset

    @action(detail=False, methods=["post"], permission_classes=[permissions.IsAuthenticated])
    def log(self, request):
        # A viewer printing or exporting is a legitimate event to record; the
        # only write here is the log row itself.
        """Allow frontend to log actions (print, export, batch operations)."""
        action_type = request.data.get("action", "")
        entity = request.data.get("entity", "invoice")
        entity_id = request.data.get("entity_id", 0)
        entity_name = request.data.get("entity_name", "")
        details = request.data.get("details", "")

        # Only what happens in the browser: a merge or an import the server
        # records itself, and anyone could post one, a viewer included (D-31).
        ALLOWED_ACTIONS = {"printed", "exported"}
        if action_type not in ALLOWED_ACTIONS:
            return Response({"error": f"Action must be one of: {ALLOWED_ACTIONS}"}, status=400)
        # About a record that exists, by its own name, or about none (id 0):
        # a print of a bill that doesn't exist, or one named anyhow.
        model = {"invoice": Invoice, "customer": Customer, "product": Product, "business": Business}.get(entity)
        if model is None:
            return Response({"error": "Unknown record type."}, status=400)
        try:
            entity_id = int(entity_id or 0)
        except (TypeError, ValueError):
            return Response({"error": "entity_id must be a number."}, status=400)
        if entity_id:
            record = model.objects.filter(pk=entity_id).first()
            if record is None:
                return Response({"error": "No such record."}, status=400)
            entity_name = record.invoice_number if model is Invoice else record.name
        entity_name, details = str(entity_name)[:255], str(details)[:1000]

        try:
            AuditLog.objects.create(
                action=action_type,
                entity=entity,
                entity_id=entity_id,
                entity_name=entity_name,
                user=request.user if request.user and request.user.is_authenticated else None,
                details=details,
            )
            return Response({"status": "logged"})
        except Exception as e:
            return Response({"error": str(e)}, status=500)

    @action(detail=True, methods=["post"], permission_classes=[AdminOnlyPermission])
    def undo(self, request, pk=None):
        # Undo is a full write primitive — undoing a "created" entry deletes the
        # object — so it is delete-class: admin only. It used to fall through to
        # bare IsAuthenticated, and a viewer deleted a customer through it.
        """Undo an audit log entry by restoring the previous state."""
        entry = self.get_object()

        MODEL_MAP = {
            "invoice": Invoice,
            "customer": Customer,
            "product": Product,
            "business": Business,
        }

        model = MODEL_MAP.get(entry.entity)
        if not model:
            return Response({"error": f"Unknown entity: {entry.entity}"}, status=400)

        def _resolve_fk(field, raw_value):
            """Resolve an FK snapshot value to an integer PK, even if older
            audit entries stored the related object's __str__ (a name) rather
            than the ID."""
            if raw_value is None or raw_value == "None" or raw_value == "":
                return None
            try:
                return int(raw_value)
            except (TypeError, ValueError):
                pass
            # Older snapshots may have stored the __str__ — try a name lookup
            related = field.related_model
            for cand in ("name", "invoice_number", "username"):
                if hasattr(related, cand):
                    obj = related.objects.filter(**{cand: raw_value}).first()
                    if obj:
                        return obj.pk
            return None

        def _undone(response, log):
            # Recorded on the entry, in the same transaction, so the undo can't
            # be used twice (H7). In the snapshot, which the browser never sees,
            # under a key no model field has, so the restore loops skip it.
            entry.snapshot = {**(entry.snapshot or {}), "_undo": {
                "at": timezone.localtime().isoformat(), "by": request.user.pk, "log": log.pk}}
            entry.save(update_fields=["snapshot"])
            return response

        try:
            # Every branch is one transaction: a restore that recreates the header
            # and then fails on a line must leave nothing behind.
            with transaction.atomic():
                # Locked, so two clicks at once can't both pass the check. Only
                # the outward-number constraint used to stop a repeat: a deleted
                # purchase or a blank-number draft came back once per click.
                entry = AuditLog.objects.select_for_update().get(pk=entry.pk)
                used = (entry.snapshot or {}).get("_undo")
                if used:
                    return Response(
                        {"error": "already_undone", "detail": f"This change was already undone ({used['at'][:16]})."},
                        status=status.HTTP_409_CONFLICT,
                    )
                if entry.action == "deleted" and _restore_logs(entry.entity, Value(entry.entity_id)).exists():
                    return Response(
                        {"error": "already_undone", "detail": "This delete was already undone."},
                        status=status.HTTP_409_CONFLICT,
                    )
                if entry.action == "deleted" and entry.snapshot:
                    # Recreate the deleted object
                    snap = entry.snapshot
                    field_names = {f.name for f in model._meta.concrete_fields}
                    kwargs = {}
                    for k, v in snap.items():
                        if k not in field_names or k == "id":
                            continue
                        field = model._meta.get_field(k)
                        if v is None or v == "None":
                            kwargs[k] = None if field.null else ""
                        elif hasattr(field, "related_model") and field.related_model:
                            # FK field — resolve to integer PK (handles new + legacy snapshots)
                            kwargs[k + "_id"] = _resolve_fk(field, v)
                        else:
                            kwargs[k] = v
                    if model is Invoice:
                        assert_period_unlocked(kwargs.get("business_id"), kwargs.get("invoice_date"), "create")
                    try:
                        with transaction.atomic():
                            obj = model.objects.create(**kwargs)
                            # Back with the party it was made out to (B-27): created, it took today's record over
                            # the snapshot's copy (review of PR 1, M3). A snapshot from before the copy has none.
                            kept = {f: kwargs[f] for f in Invoice.PARTY_FIELDS if f in kwargs} if model is Invoice else {}
                            if kept:
                                for field, value in kept.items():
                                    setattr(obj, field, value)
                                obj.save(update_fields=[*kept, "updated_at"])
                    except IntegrityError:
                        # Its save booked again under its key since the delete (a lost answer retried, W-1): one
                        # intent is one bill, so it stays deleted, said so with the bill on file. It said "the delete
                        # was undone before", which wasn't true (the walkthrough re-check's WK-7).
                        again = model is Invoice and kwargs.get("intent_key") and _bill_for_key(kwargs["intent_key"])
                        if again:
                            return Response(
                                {"error": "already_restored",
                                 "detail": f"This bill can't come back: its save was booked again as bill "
                                           f"{again.invoice_number}. Open that bill instead.",
                                 "existing": {"id": again.pk, "invoice_number": again.invoice_number,
                                              "invoice_date": str(again.invoice_date)}},
                                status=status.HTTP_409_CONFLICT,
                            )
                        # Undone once already (or the number was reused since):
                        # the unique outward-number guard fires. A 409, not a 500.
                        return Response(
                            {"error": "already_restored", "detail": "A record with this number already exists; the delete was undone before."},
                            status=status.HTTP_409_CONFLICT,
                        )
                    for line in snap.get("line_items") or []:
                        LineItem.objects.create(
                            invoice=obj, customer_id=obj.customer_id, workspace_id=1,
                            **{k: (None if v in (None, "None") else v) for k, v in line.items()},
                        )
                    if snap.get("line_items"):
                        if model is Invoice:
                            obj.book_lots()  # a 2A lot deleted before round-off (review of G8, M6)
                        obj.save()  # re-sums total_amount from the restored lines
                    if model is Invoice and snap.get("challan_lines"):
                        relink_challan_lines(obj, snap["challan_lines"])  # or a 409, and nothing comes back (I2)
                    log = AuditLog.objects.create(
                        action="created",
                        entity=entry.entity,
                        entity_id=obj.pk,
                        entity_name=str(obj),
                        user=request.user if request.user.is_authenticated else None,
                        details=f"Restored via undo (was #{entry.entity_id})",
                    )
                    return _undone(Response({"message": f"Restored {entry.entity}: {entry.entity_name}", "new_id": obj.pk}), log)

                elif entry.action == "updated" and entry.snapshot:
                    # Revert to the snapshot state
                    try:
                        # A bill under its row lock, which a credit note's create takes first (N3).
                        obj = (model.objects.select_for_update() if model is Invoice else model.objects).get(
                            pk=entry.entity_id)
                    except model.DoesNotExist:
                        return Response({"error": "Record no longer exists"}, status=404)

                    snap = entry.snapshot
                    if model is Invoice:
                        assert_period_unlocked(obj.business_id, obj.invoice_date, "edit")
                        assert_period_unlocked(snap.get("business"), snap.get("invoice_date"), "edit")
                        # A bill something is filed against changes its payment mode only (C1, I1).
                        if set(entry.changes or {"all": None}) - {"payment_mode"}:
                            bill_locked(obj)
                    field_names = {f.name for f in model._meta.concrete_fields}
                    # The total is the lines' sum, and the lines may have
                    # changed since the snapshot: copying it back left a header
                    # of 1,030 over lines of 2,060 (M9). Re-summed below.
                    skip = {"id", "total_amount", "round_off"} if model is Invoice else {"id"}
                    # Only what this edit changed. The snapshot holds every
                    # field: copied back whole, it undid later edits too, a
                    # firm's starting credit among them (review of C-06).
                    changed = set(entry.changes) if entry.changes else None
                    for k, v in snap.items():
                        if k not in field_names or k in skip or (changed is not None and k not in changed):
                            continue
                        field = model._meta.get_field(k)
                        if hasattr(field, "related_model") and field.related_model:
                            setattr(obj, k + "_id", _resolve_fk(field, v))
                        else:
                            if v is None or v == "None":
                                setattr(obj, k, None if field.null else "")
                            else:
                                setattr(obj, k, v)
                    # A customer's bills: only those its edit reached, put back
                    # below, and nothing its own save would reach (review of B-27).
                    obj._leave_bills = model is Customer
                    obj.save(**({"recalc_total": True} if model is Invoice else {}))
                    put_back = 0
                    if model is Customer:
                        from billing import party

                        put_back = party.undo_reach(obj, snap.get("_reached_bills") or {}, entry.changes or {})
                    log = AuditLog.objects.create(
                        action="updated",
                        entity=entry.entity,
                        entity_id=obj.pk,
                        entity_name=str(obj),
                        user=request.user if request.user.is_authenticated else None,
                        details=f"Reverted via undo to state before: {entry.details}",
                    )
                    put_back_note = f"; {put_back} bill{'' if put_back == 1 else 's'} put back" if put_back else ""
                    return _undone(Response({"message": f"Reverted {entry.entity}: {entry.entity_name}{put_back_note}"}), log)

                elif entry.action == "created":
                    # Delete the created object
                    try:
                        obj = (model.objects.select_for_update() if model is Invoice else model.objects).get(
                            pk=entry.entity_id)
                        if model is Invoice:
                            assert_period_unlocked(obj.business_id, obj.invoice_date, "delete")
                            # Its notes' PROTECT said "It's still on a bill" (R1-F14): the lock's words.
                            bill_locked(obj)
                        name = str(obj)
                        try:
                            with transaction.atomic():
                                obj.delete()
                        except ProtectedError:
                            # A supplier added with a purchase is still on that bill (review of G7).
                            transaction.set_rollback(True)
                            return Response({"error": "It's still on a bill. Undo the bill first."}, status=409)
                        log = AuditLog.objects.create(
                            action="deleted",
                            entity=entry.entity,
                            entity_id=entry.entity_id,
                            entity_name=name,
                            user=request.user if request.user.is_authenticated else None,
                            details=f"Deleted via undo (was created at {entry.timestamp})",
                        )
                        return _undone(Response({"message": f"Deleted {entry.entity}: {name}"}), log)
                    except model.DoesNotExist:
                        return Response({"error": "Record already deleted"}, status=404)

                else:
                    return Response({"error": "Cannot undo this action (no snapshot available)"}, status=400)

        except APIException:
            raise  # a filed-period refusal is a 4xx, not an undo failure
        except Exception as e:
            logger.exception(f"Undo failed for audit entry {pk}")
            return Response({"error": str(e)}, status=500)


# An account's @, or a lookalike, in a typed name read as that account on the audit page, "OWNER (@owner)" (review of
# G7, rounds 2 and 3). The account's own username, an email say, impersonates no one.
_AT_SIGNS = ("@", "\uff20", "\ufe6b")


def _name_problem(value, username):
    name = str(value or "")
    if any(sign in name for sign in _AT_SIGNS) and name != username:
        return "A name can't hold @: the audit log uses it for the account."
    return ""


@method_decorator(csrf_exempt, name="dispatch")
class ITCReclaimLedgerView(APIView):
    """
    GET  /api/itc-ledger/<business_id>/  — fetch the ECRRS opening balance for a
                                            business; auto-creates a zero row on
                                            first access so the frontend always
                                            gets a valid object.
    PATCH /api/itc-ledger/<business_id>/ — update opening_cgst/sgst/igst.

    The closing balance is computed live elsewhere (gst_summary) — this endpoint
    only owns the *opening* declaration that GSTN expects taxpayers to seed once.
    """

    permission_classes = [RoleBasedPermission]
    audit_entity = "itc_ledger"

    def _get_or_create(self, business_id):
        try:
            business = Business.objects.get(id=business_id)
        except Business.DoesNotExist:
            return None, Response(
                {"error": f"Business {business_id} not found"},
                status=status.HTTP_404_NOT_FOUND,
            )
        from billing.models import ITCReclaimLedger
        ledger, _ = ITCReclaimLedger.objects.get_or_create(
            business=business,
            defaults={"workspace_id": getattr(business, "workspace_id", 1) or 1},
        )
        return ledger, None

    def get(self, request, business_id):
        # Reading writes nothing (C-31): a GET created the row, and the GST
        # page then said the balance had been set.
        business = Business.objects.filter(id=business_id).first()
        if business is None:
            return Response({"error": f"Business {business_id} not found"}, status=status.HTTP_404_NOT_FOUND)
        from billing.models import ITCReclaimLedger

        from .serializers import ITCReclaimLedgerSerializer
        ledger = ITCReclaimLedger.objects.filter(business=business).first() or ITCReclaimLedger(business=business)
        return Response(ITCReclaimLedgerSerializer(ledger).data)

    def patch(self, request, business_id):
        # The admin's and the owner's, as the firm's starting credit is (D-16, decided 26 Oct).
        if get_user_role(request.user) != "admin":
            raise PermissionDenied("Only an admin can change the ECRRS opening balance.")
        ledger, err = self._get_or_create(business_id)
        if err:
            return err
        from .serializers import ITCReclaimLedgerSerializer
        serializer = ITCReclaimLedgerSerializer(ledger, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        fields = ("opening_cgst", "opening_sgst", "opening_igst", "opening_as_of")
        before = {field: getattr(ledger, field) for field in fields}
        # Auto-stamp opening_as_of when the user mutates an opening_* field but
        # doesn't supply an explicit date — saves them a click on every edit.
        if "opening_as_of" not in request.data and any(
            k in request.data for k in ("opening_cgst", "opening_sgst", "opening_igst")
        ):
            serializer.save(opening_as_of=timezone.localdate())
        else:
            serializer.save()
        # Written down, as a firm's starting credit is (C-25): what changed, from and to.
        changes = {field: {"old": None if old is None else str(old), "new": None if new is None else str(new)}
                   for field in fields if (old := before[field]) != (new := getattr(ledger, field))}
        if changes:
            AuditLog.objects.create(
                action="updated", entity="itc_ledger", entity_id=ledger.business_id,
                entity_name=f"{ledger.business.name}: ECRRS opening balance",
                user=request.user if request.user.is_authenticated else None,
                details=f"Updated {', '.join(changes)}", changes=changes,
                snapshot={field: None if value is None else str(value) for field, value in before.items()},
            )
        return Response(serializer.data)


@method_decorator(csrf_exempt, name="dispatch")
class ProfileView(APIView):
    """Get/update user profile."""
    # Self-scoped writes (a user editing their own profile) must stay open to
    # viewers, so this is IsAuthenticated on purpose — explicitly, not by
    # falling through to the default.
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        user = request.user
        return Response({
            "id": user.id,
            "username": user.username,
            "email": user.email,
            "first_name": user.first_name,
            "last_name": user.last_name,
            "full_name": user.get_full_name() or user.username,
            "date_joined": user.date_joined.isoformat(),
            # The role as it is now, not as the login token has it (D-32).
            "role": get_user_role(user),
            "is_owner": user.is_superuser,
        })

    def patch(self, request):
        user = request.user
        problem = next(filter(None, (_name_problem(request.data.get(f), user.username) for f in ("first_name", "last_name"))), "")
        if problem:
            return Response({"error": problem}, status=400)
        # Your own password, with the current one (D-24): only an admin could set it before. A session left open on the
        # shop counter isn't enough to take the account. Checked before anything is saved.
        new_password = str(request.data.get("new_password") or "") if "new_password" in request.data else None
        if new_password is not None:
            # hashers.check_password, not user.check_password: that one rehashes and saves a hash Django wants redone,
            # which changed the mark and signed this device out even when the new password was refused (review).
            if not check_password(str(request.data.get("current_password") or ""), user.password):
                return Response({"error": "Your current password isn't right."}, status=400)
            if problem := _password_problem(new_password, user):
                return Response({"error": problem}, status=400)
        # Only what this request changes (review of D-24): a full save wrote every column as loaded when the request
        # was signed in, so a name saved across a password change on another device wrote the old password back, and
        # could undo a deactivation made meanwhile.
        changed = [field for field in ("first_name", "last_name", "email") if field in request.data]
        for field in changed:
            setattr(user, field, request.data[field])
        if new_password is not None:
            user.set_password(new_password)
            changed.append("password")
        # Saving a new password ends every session the person has (password_sessions); this device goes on with the
        # fresh pair the answer carries. All or nothing (review of D-24): a failure making the pair left the password
        # changed and every session ended, this one's too, while the page said it couldn't change it.
        with transaction.atomic():
            user.save(update_fields=changed)
            tokens = fresh_tokens(user) if new_password is not None else {}
        return Response({
            "id": user.id,
            "username": user.username,
            "email": user.email,
            "first_name": user.first_name,
            "last_name": user.last_name,
            "full_name": user.get_full_name() or user.username,
            **tokens,
        })


def _password_problem(password, user):
    """AUTH_PASSWORD_VALIDATORS' verdict on a new password, or None if it passes.

    Users created or reset through this API skipped the validators entirely;
    only Django's own forms ran them.
    """
    from django.contrib.auth.password_validation import validate_password
    from django.core.exceptions import ValidationError

    try:
        validate_password(password, user)
    except ValidationError as e:
        return " ".join(e.messages)
    return None


@method_decorator(csrf_exempt, name="dispatch")
class UserManagementView(APIView):
    """Admin-only endpoint to list, create, and manage users with roles."""
    permission_classes = [AdminOnlyPermission]

    def get(self, request):
        from django.contrib.auth.models import User
        users = User.objects.all().prefetch_related("groups").order_by("username")
        return Response([
            {
                "id": u.id,
                "username": u.username,
                "email": u.email,
                "first_name": u.first_name,
                "last_name": u.last_name,
                "full_name": u.get_full_name() or u.username,
                "role": get_user_role(u),
                "is_active": u.is_active,
                # The owner's account is the owner's to change (D-03), and so is a Django admin login (R4, S4).
                "is_owner": u.is_superuser,
                "is_staff": u.is_staff,
                "date_joined": u.date_joined.isoformat(),
                "last_login": u.last_login.isoformat() if u.last_login else None,
            }
            for u in users
        ])

    def post(self, request):
        """Create a new user with a role."""
        from django.contrib.auth.models import Group, User
        username = request.data.get("username", "").strip()
        password = request.data.get("password", "")
        email = request.data.get("email", "")
        role = request.data.get("role", "editor")
        first_name = request.data.get("first_name", "")
        last_name = request.data.get("last_name", "")

        if not username or not password:
            return Response({"error": "Username and password required"}, status=400)
        if problem := next(filter(None, (_name_problem(n, username) for n in (first_name, last_name))), ""):
            return Response({"error": problem}, status=400)

        if User.objects.filter(username=username).exists():
            return Response({"error": f"User '{username}' already exists"}, status=400)

        if role not in ("admin", "editor", "viewer"):
            return Response({"error": "Role must be admin, editor, or viewer"}, status=400)

        problem = _password_problem(
            password, User(username=username, email=email, first_name=first_name, last_name=last_name)
        )
        if problem:
            return Response({"error": problem}, status=400)

        # Written down with it, as the changes below are: who made whom, and as what, never the password (review "wave",
        # W3). A staff admin made an admin, worked under it and turned it off, and nothing said who made it.
        with transaction.atomic():
            user = User.objects.create_user(
                username=username, password=password, email=email,
                first_name=first_name, last_name=last_name,
            )
            group = Group.objects.get(name=role)
            user.groups.add(group)
            AuditLog.objects.create(action="created", entity="user", entity_id=user.pk, entity_name=user.username,
                                    user=request.user, details=f"Created the account as {role}")

        return Response({
            "id": user.id,
            "username": user.username,
            "role": role,
            "message": f"User '{username}' created with role '{role}'",
        }, status=201)

    def patch(self, request):
        """Update a user's role or status."""
        from django.contrib.auth.models import Group, User
        user_id = request.data.get("user_id")
        if not user_id:
            return Response({"error": "user_id required"}, status=400)

        try:
            user = User.objects.get(id=user_id)
        except User.DoesNotExist:
            return Response({"error": "User not found"}, status=404)

        # A staff admin reset the owner's password and locked the owner out of
        # the app, Django admin and the SQL explorer (D-03). A Django admin login (is_staff) too: a staff admin could
        # set its password and sign in to the Django admin as that person (R4, S4).
        if (user.is_superuser or user.is_staff) and not request.user.is_superuser:
            whose = "the owner's account" if user.is_superuser else "a Django admin login"
            return Response({"error": f"Only the owner can change {whose}."}, status=403)
        # Deactivating yourself, or demoting yourself as the last admin, left
        # the shop with no one to manage it (D-03).
        new_role = request.data.get("role")
        # Read as it will be saved: bool("False") is True, so the guard took a string for no change (review of G7).
        active = None
        if "is_active" in request.data:
            try:
                active = serializers.BooleanField().to_internal_value(request.data["is_active"])
            except ValidationError:
                return Response({"error": "Status must be active or inactive."}, status=400)
        if user.pk == request.user.pk and (
            (new_role and new_role != get_user_role(user))
            or (active is not None and active != user.is_active)
        ):
            return Response({"error": "Another admin has to change your own role or status."}, status=400)
        # Nor your own password: here it needs no current password, so anyone at an admin's or the owner's open session
        # could set it and lock them out. Profile asks for the current one (review of D-24; PR 1 allowed it before
        # Profile could change a password).
        if user.pk == request.user.pk and request.data.get("password"):
            return Response({"error": "Change your own password on Profile."}, status=400)
        # An owner is an admin whatever their groups (get_user_role): setting one to viewer left him an admin, while the
        # log said he was made a viewer (review "wave", W2). Their password and status are the owner's to change.
        if user.is_superuser and new_role and new_role != get_user_role(user):
            return Response({"error": "An owner's role can't be changed here."}, status=400)

        # Before any change, so a refused password leaves the role and status as they were.
        problem = request.data.get("password") and _password_problem(request.data["password"], user)
        if problem:
            return Response({"error": problem}, status=400)

        # Written down with the change, one entry each: who did what to whom, never the password (R4, S5).
        done, old_role, was_active = [], get_user_role(user), user.is_active
        # All or nothing (review of D-24): a failure ending the person's sessions left their new password set.
        with transaction.atomic():
            # Update role
            if new_role and new_role in ("admin", "editor", "viewer"):
                user.groups.clear()
                user.groups.add(Group.objects.get(name=new_role))
                if new_role != old_role:
                    done.append((f"Changed the role from {old_role} to {new_role}",
                                 {"role": {"old": old_role, "new": new_role}}))

            # Update active status
            if active is not None:
                user.is_active = active
                user.save(update_fields=["is_active"])
                if active != was_active:
                    done.append(("Activated" if active else "Deactivated", None))
                # Deactivate ends every session the person has, so Activate brings none back (R4, S6). Activate ends
                # them too, for an account turned off before this, whose sessions nothing ended; an account sent as on
                # while it is on keeps its sessions.
                if not (active and was_active):
                    end_sessions(user)

            # Update password: it ends every session the person has (D-24, password_sessions); the admin's own is
            # untouched.
            if request.data.get("password"):
                user.set_password(request.data["password"])
                user.save(update_fields=["password"])
                done.append(("Set a new password", None))

            AuditLog.objects.bulk_create([
                AuditLog(action="updated", entity="user", entity_id=user.pk, entity_name=user.username,
                         user=request.user, details=details, changes=changes)
                for details, changes in done
            ])

        return Response({
            "id": user.id,
            "username": user.username,
            "role": get_user_role(user),
            "is_active": user.is_active,
            "message": "User updated",
        })


class FiledPeriodViewSet(viewsets.ModelViewSet):
    """Lock/unlock filed months. Every transition is audit-logged —
    the unlock trail is the whole point."""

    queryset = FiledPeriod.objects.select_related("business").order_by(
        "business__name", "-year", "-month"
    )
    serializer_class = FiledPeriodSerializer
    permission_classes = [RoleBasedPermission]
    http_method_names = ["get", "post", "delete", "head", "options"]

    def get_queryset(self):
        qs = super().get_queryset()
        business_id = self.request.query_params.get("business_id")
        if business_id:
            qs = qs.filter(business_id=business_id)
        year = self.request.query_params.get("year")
        if year:
            qs = qs.filter(year=year)
        return qs

    def perform_create(self, serializer):
        period = serializer.save(workspace_id=1)
        AuditLog.objects.create(
            action="locked", entity="period", entity_id=period.id,
            entity_name=f"{period.business.name} {period.month:02d}/{period.year}",
            user=self.request.user if self.request.user.is_authenticated else None,
            details=f"Month marked as filed & locked. {('Note: ' + period.note) if period.note else ''}".strip(),
        )

    def perform_destroy(self, instance):
        label = f"{instance.business.name} {instance.month:02d}/{instance.year}"
        pid = instance.id
        instance.delete()
        AuditLog.objects.create(
            action="unlocked", entity="period", entity_id=pid, entity_name=label,
            user=self.request.user if self.request.user.is_authenticated else None,
            details="Filed month unlocked for corrections — re-lock after editing.",
        )
