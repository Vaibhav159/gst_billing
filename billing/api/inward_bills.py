"""Inward Bills module API.

Register (list/detail), AI-assisted extraction (pre-fill only), and create
(verify → save + store file). All over the existing ``Invoice`` model with
``type_of_invoice='inward'``. Tax/dedup/GSTIN rules live in
``inward_bills_service`` so they stay unit-testable.
"""

import json
import logging
from decimal import Decimal
from types import SimpleNamespace

from django.core.files.base import ContentFile
from django.db import IntegrityError, transaction
from django.db.models import Count, DecimalField, OuterRef, Q, Subquery, Sum
from django.db.models.functions import Coalesce
from rest_framework import status
from rest_framework.pagination import PageNumberPagination
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from billing.api.media import sign_media_path
from billing.constants import INVOICE_TYPE_INWARD, normalize_payment_mode
from billing.gstin import validate as gstin_valid
from billing.models import AuditLog, Business, Customer, Invoice, InwardCapture, LineItem
from billing.period_lock import assert_period_unlocked
from billing.services.ai_import import _printed_total, bill_on_file, firm_key, match_products, our_firm, spaceless
from billing.tax_rules import (
    GST_SLABS,
    gstin_problem,
    has_gstin,
    is_interstate,
    itc_refusal,
    no_quantity,
    no_quantity_words,
    line_taxable_expr,
    normalize_rate,
)
from billing.utils import AIInvoiceProcessingError, AIInvoiceProcessor

from .inward_bills_service import compute_lines, find_duplicate, gstin_conflict, gstin_matches, lock_firms
from .mixins import AuditLogMixin
from .permissions import RoleBasedPermission
from .serializers import InwardBillListSerializer, InwardBillSerializer
from .views import INTENT_KEY, INTENT_KEY_PROBLEM, _already_saved, _bill_for_key, _existing

logger = logging.getLogger(__name__)

WORKSPACE_ID = 1
# What the reader takes: a PDF is read as one too, it fell back to typing (A-33).
_IMAGE_TYPES = {
    "image/jpeg", "image/jpg", "image/png", "image/heic", "image/heif", "image/webp",
    "application/octet-stream",  # some browsers send .heic as this
}
_ALLOWED_TYPES = _IMAGE_TYPES | {"application/pdf"}
_NOT_READABLE = "This kind of file can't be read. Upload a photo (JPEG, PNG, HEIC, WebP) or a PDF."
_MAX_SIZE = 20 * 1024 * 1024


class InwardBillPagination(PageNumberPagination):
    page_size = 15
    page_size_query_param = "page_size"
    max_page_size = 500


def _inward_qs():
    return (
        Invoice.objects.filter(type_of_invoice=INVOICE_TYPE_INWARD)
        .select_related("business", "customer")
        .prefetch_related("lineitem_set")
        .order_by("-invoice_date", "-id")
    )


def _register_totals(qs):
    """The filtered bills' totals, every page of them, for the register's totals line (C-38): their count, taxable
    as the returns compute it, the heads and the bills' totals. One query: each bill's lines are summed in a subquery,
    as summing lines and bills over one join counts a bill's total once per line."""
    money = DecimalField(max_digits=24, decimal_places=6)
    lines = LineItem.objects.filter(invoice=OuterRef("pk")).order_by().values("invoice")

    def of_its_lines(expr):
        return Coalesce(Subquery(lines.annotate(v=Sum(expr)).values("v"), output_field=money), Decimal("0"),
                        output_field=money)

    sums = qs.annotate(
        _taxable=of_its_lines(line_taxable_expr()), _cgst=of_its_lines("cgst"), _sgst=of_its_lines("sgst"),
        _igst=of_its_lines("igst"),
    ).aggregate(
        count=Count("id"), taxable=Sum("_taxable"), cgst=Sum("_cgst"), sgst=Sum("_sgst"), igst=Sum("_igst"),
        total=Sum("total_amount"),
    )
    paisa = Decimal("0.01")
    return {"count": sums["count"], **{key: str((sums[key] or Decimal("0")).quantize(paisa))
                                       for key in ("taxable", "cgst", "sgst", "igst", "total")}}


def _store_file_and_preview(invoice, source_file):
    """Attach the original file + a browser-safe JPEG preview (best-effort)."""
    if source_file is None:
        return
    invoice.source_file.save(source_file.name, source_file, save=True)
    try:
        source_file.seek(0)
        jpeg_bytes, _ = AIInvoiceProcessor._normalize_image(
            source_file.read(), source_file.content_type or "image/jpeg"
        )
        base = source_file.name.rsplit(".", 1)[0] or "preview"
        invoice.source_preview.save(f"{base}.jpg", ContentFile(jpeg_bytes), save=True)
    except Exception as e:  # PDFs and odd formats can't be PIL-opened — fine
        logger.warning("inward-bill preview skipped for invoice %s: %s", invoice.pk, e)


class InwardBillListCreateView(APIView):
    permission_classes = [RoleBasedPermission]
    parser_classes = [MultiPartParser, FormParser]
    pagination_class = InwardBillPagination

    def get(self, request):
        qs = _inward_qs()
        business = request.query_params.get("business")
        if business:
            qs = qs.filter(business_id=business)
        date_from = request.query_params.get("date_from")
        if date_from:
            qs = qs.filter(invoice_date__gte=date_from)
        date_to = request.query_params.get("date_to")
        if date_to:
            qs = qs.filter(invoice_date__lte=date_to)
        q = request.query_params.get("q")
        if q:
            qs = qs.filter(
                Q(customer__name__icontains=q)
                | Q(customer__gst_number__icontains=q)
                | Q(invoice_number__icontains=q)
            )
        paginator = self.pagination_class()
        page = paginator.paginate_queryset(qs, request, view=self)
        ser = InwardBillListSerializer(page, many=True, context={"request": request})
        response = paginator.get_paginated_response(ser.data)
        # Over every filtered bill, not the page of 15 (C-38): the register showed a count only.
        response.data["totals"] = _register_totals(qs)
        return response

    @transaction.atomic
    def post(self, request):
        # One purchase being typed, one bill (the re-walk's RW-3; contract §7): a save whose answer was lost, saved
        # again, met the duplicate's refusal, and its "Record anyway" booked the purchase and its credit twice. The
        # page's key for it, as the bill form's (§1.2: "" is no key), and a key on file is its bill, whatever else this
        # send carries: before the firm is resolved.
        key = request.data.get("intent_key") or None
        # This door's data holds its files too: a key sent as one was a 500 (the re-check's RWC-3).
        if key is not None and not (isinstance(key, str) and INTENT_KEY.fullmatch(key)):
            return Response({"error": INTENT_KEY_PROBLEM}, status=status.HTTP_400_BAD_REQUEST)
        if key and (booked := _bill_for_key(key)):
            return self._already_booked(booked)
        # Its firm locked before its duplicate check, as every purchase door
        # locks it: AI import's lock didn't stop this door, and one purchase
        # saved here while AI import created it was booked twice, its credit
        # twice (full review of PR 2, R1-I4).
        firm_id = request.data.get("business_id") or request.data.get("business")
        business = next(iter(lock_firms([firm_id])), None) if str(firm_id or "").isdigit() else None
        if business is None:
            return Response({"error": "Unknown business."}, status=status.HTTP_400_BAD_REQUEST)
        # The same purchase sent at once waited on the lock while the first booked it: that bill, not a duplicate.
        if key and (booked := _bill_for_key(key)):
            return self._already_booked(booked)

        invoice_number = (request.data.get("invoice_number") or "").strip()
        invoice_date = (request.data.get("invoice_date") or "").strip()
        if not invoice_number or not invoice_date:
            return Response(
                {"error": "invoice_number and invoice_date are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            lines_in = json.loads(request.data.get("lines") or "[]")
        except (ValueError, TypeError):
            return Response({"error": "lines must be valid JSON."}, status=status.HTTP_400_BAD_REQUEST)
        if not lines_in:
            return Response({"error": "At least one line item is required."}, status=status.HTTP_400_BAD_REQUEST)
        # A line's GST rate is its input credit, so it is never guessed. A
        # blank or 0 rate used to become 3%: every manually entered purchase
        # (the form had no rate field) and every AI-read 0 claimed 3% ITC,
        # diamonds at 0.25% included. The slab allowlist resolves either shape,
        # so an AI-read 0.25 is 0.25%, not 25%, and anything off the list is
        # refused: "0.5" was stored as 50%, "0.125" (half of 0.25%) as 12.5%.
        # Checked before the supplier is resolved, so a refused bill creates
        # nothing.
        rates, unrated, figures = [], [], []
        for n, ln in enumerate(lines_in, start=1):
            try:
                rate = normalize_rate(ln.get("gst_tax_rate"), "fraction")
            except (ArithmeticError, ValueError, TypeError):  # missing, blank or not a number
                rate = None
            if rate is None or not rate.is_finite() or rate * 100 not in GST_SLABS:
                unrated.append(str(n))
            rates.append(rate)
            # Typed text like "1,000" or "10.5g" was a 500, where the form's
            # preview read 1 and 10.5 (review of G8): named, before anything
            # is made.
            line_figures = []
            for field in ("quantity", "rate"):
                raw = ln.get(field)
                try:
                    figure = Decimal(str(raw or "0"))
                except (ArithmeticError, ValueError):
                    figure = None
                if figure is None or not figure.is_finite():
                    return Response(
                        {"error": f"Line {n}'s {field} '{raw}' isn't a number: type digits and a decimal point only."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                line_figures.append(figure)
            figures.append(line_figures)
        if unrated:
            return Response(
                {"error": f"Pick a GST rate from the slab list for line {', '.join(unrated)} "
                          "(0% if the bill charges no GST)."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # A line of -1 was booked with negative tax, cutting the purchase's credit, and a 0 as a Rs 0 line: neither
        # matched the supplier's GSTR-1 (walkthrough W-12). Nor did 0.0004, stored as 0.000 beside its money (WK-6).
        # Before the supplier is resolved, so nothing is made.
        if unweighed := [n for n, (qty, _) in enumerate(figures, start=1) if no_quantity(qty)]:
            return Response({"error": no_quantity_words(unweighed)}, status=status.HTTP_400_BAD_REQUEST)
        # A negative rate gave negative tax, as W-12's quantity did (its twin). A rate of 0 stays: a free item, no tax.
        if below := [str(n) for n, (_, price) in enumerate(figures, start=1) if price < 0]:
            return Response({"error": f"Line {', '.join(below)}: the rate can't be less than 0."},
                            status=status.HTTP_400_BAD_REQUEST)
        # The bill's printed total, if sent, read as the lines' figures are: "5,73,800" was a 500 (review of P2-G1, S7).
        raw_total = request.data.get("bill_total")
        try:
            bill_total = Decimal(str(raw_total)) if raw_total not in (None, "") else None
        except (ArithmeticError, ValueError):
            bill_total = Decimal("NaN")
        if bill_total is not None and not bill_total.is_finite():
            return Response(
                {"error": f"The bill's total '{raw_total}' isn't a number: type digits and a decimal point only."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        supplier_gstin = (request.data.get("supplier_gstin") or "").strip().upper()
        # A typo isn't "no GSTIN", which would refuse the credit for the wrong reason.
        if problem := gstin_problem(supplier_gstin):
            return Response({"error": problem}, status=status.HTTP_400_BAD_REQUEST)
        if not has_gstin(supplier_gstin):
            # "NA", "URP" and the like: not a GSTIN to store on the supplier,
            # or to look one up by.
            supplier_gstin = ""
        # A firm doesn't buy from itself, as AI import refuses it (A-13; review of
        # P2-G2, M6).
        if supplier_gstin and spaceless(supplier_gstin) == spaceless(business.gst_number):
            return Response({"error": f"The supplier's GSTIN {supplier_gstin} is {business.name}'s own: a firm doesn't "
                                      "buy from itself."}, status=status.HTTP_400_BAD_REQUEST)
        supplier_name = (request.data.get("supplier_name") or "").strip()
        if not supplier_name and not supplier_gstin:
            return Response(
                {"error": "A supplier name or GSTIN is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # Nor named as the firm with no valid GSTIN: the mirror's record of the
        # firm was found, and the firm booked as its own supplier (re-review of
        # P2-G2, S-d).
        if not gstin_valid(supplier_gstin)[0] and firm_key(supplier_name) == firm_key(business.name):
            return Response({"error": f"The supplier is {business.name} itself: a firm doesn't buy from itself."},
                            status=status.HTTP_400_BAD_REQUEST)
        # No GSTIN on the bill, no input tax on it (C1b). Before the supplier
        # is resolved, so a refused bill creates nothing.
        problem = itc_refusal(supplier_gstin, lines_in)
        if problem:
            return Response({"error": problem}, status=status.HTTP_400_BAD_REQUEST)
        try:
            # Under a savepoint: one key sent at once for two firms, each adding the supplier, and the second meets the
            # first's name once the first is booked (the re-check's RWC-2). That is the key's bill, as at the create.
            with transaction.atomic():
                supplier, added = self._resolve_supplier(business, supplier_gstin, supplier_name, request.data)
        except SupplierGstinConflict as conflict:
            return Response({"error": "supplier_gstin_conflict", "detail": str(conflict)},
                            status=status.HTTP_400_BAD_REQUEST)
        except IntegrityError:
            if key and (booked := _bill_for_key(key)):
                answer = self._already_booked(booked)
                transaction.set_rollback(True)
                return answer
            return Response(
                {"error": "supplier_name_conflict", "detail":
                 f"A different customer is already named '{supplier_name}'. Adjust the name."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # A record found under the firm's own GSTIN, whatever its name (S-d),
        # unlinked again: resolving it made the firm its own supplier (N5).
        if spaceless(supplier.gst_number) and spaceless(supplier.gst_number) == spaceless(business.gst_number):
            transaction.set_rollback(True)
            return Response({"error": f"The supplier is {business.name} itself: a firm doesn't buy from itself."},
                            status=status.HTTP_400_BAD_REQUEST)

        # Dup check AFTER the supplier is known, so the key is
        # (business, supplier, number) — the same bill number from two
        # different suppliers is not a duplicate.
        override = str(request.data.get("override_warnings", "")).lower() in ("true", "1")
        on_file = find_duplicate(business, invoice_number, supplier, invoice_date)
        if on_file and not override:
            # The bill on file, so a page can link to it (walkthrough W-2) and name it in full (RW-3). Read first: after
            # the rollback below, the block runs no query.
            existing = _existing(on_file)
            # Refused: the supplier just added, or the GSTIN just written, goes too (review of G7, round 2).
            transaction.set_rollback(True)
            return Response(
                {"error": "duplicate", "detail":
                 f"An inward bill #{invoice_number} from {supplier.name} already exists "
                 f"for {on_file.business.name}.",
                 "existing": existing},
                status=status.HTTP_409_CONFLICT,
            )

        # Shared rule with the invoice write paths. The old inline check was
        # `bool(supplier_gstin) and codes match`, so a supplier with no GSTIN
        # fell through to interstate and the whole bill was taxed IGST. The
        # supplier is the one the bill is booked on, as is_igst_applicable
        # reads it: the GSTIN typed on the form could differ from it (M26).
        # The bill's state only stands in when the record has neither.
        supplier_for_rule = SimpleNamespace(
            gst_number=supplier.gst_number or "",
            state_name=supplier.state_name or request.data.get("supplier_state") or "",
        )
        intra = not is_interstate(business, supplier_for_rule)
        service_lines = []
        for ln, gst_rate, (qty, price) in zip(lines_in, rates, figures, strict=True):
            # Quantity x rate, never a taxable as sent: a script sent 1 x Rs 10,000 with a taxable of
            # Rs 97,086.41 and stored Rs 2,912.60 of credit (C-34, review of G7). The form sends none.
            taxable = qty * price
            service_lines.append({
                "product_name": (ln.get("product_name") or "").strip(),
                "hsn_code": (ln.get("hsn_code") or "").strip(),
                # Cut to its column (R2-M1): a script's longer one was a 500 on Postgres.
                "unit": ((ln.get("unit") or "pcs").strip() or "pcs")[:20],
                "quantity": qty,
                "price_rate": price,
                "gst_tax_rate": gst_rate,
                "taxable": taxable,
                "rate": gst_rate,
            })
        # The supplier's rounding is all a total may add: a script stored a
        # Rs 10,300 bill at Rs 99,999, ITC and all (C-34).
        computed, lines_total = compute_lines(service_lines, intra=intra)
        if bill_total is not None and abs(bill_total - lines_total) > 1:
            transaction.set_rollback(True)
            return Response({"error": f"The bill's total Rs {bill_total:.2f} is more than Rs 1 from its lines' "
                                      f"Rs {lines_total:.2f}. Check the lines or the total."},
                            status=status.HTTP_400_BAD_REQUEST)
        # The supplier's rounding is the bill's round-off; the lines stay exact (B-42).
        round_off = bill_total - lines_total if bill_total is not None else Decimal("0")
        total = lines_total + round_off

        assert_period_unlocked(business.id, invoice_date, "create")
        try:
            # The key in the INSERT, under a savepoint: two sends of one key at once, each for another firm, wait on no
            # lock of the other's, so both pass its checks, and its unique rule stops the second.
            with transaction.atomic():
                invoice = Invoice.objects.create(
                    workspace_id=WORKSPACE_ID, business=business, customer=supplier,
                    invoice_number=invoice_number, invoice_date=invoice_date,
                    type_of_invoice=INVOICE_TYPE_INWARD, total_amount=Decimal("0"), round_off=round_off,
                    payment_mode=normalize_payment_mode(request.data.get("payment_mode")), intent_key=key,
                )
        except IntegrityError:
            if not (key and (booked := _bill_for_key(key))):
                raise
            # That send's bill, never a 500 or a second one. Read before the rollback, which takes back the supplier
            # this send added, or the GSTIN it wrote.
            answer = self._already_booked(booked)
            transaction.set_rollback(True)
            return answer
        # bulk_create skips the per-line signal; the total is the lines and the
        # round-off, so store that instead of re-summing.
        LineItem.objects.bulk_create(
            [
                LineItem(
                    workspace_id=WORKSPACE_ID, customer=supplier, invoice=invoice,
                    product_name=c["product_name"], hsn_code=c["hsn_code"],
                    gst_tax_rate=c["gst_tax_rate"], quantity=c["quantity"], rate=c["price_rate"],
                    cgst=c["cgst"], sgst=c["sgst"], igst=c["igst"], amount=c["amount"], unit=c["unit"],
                )
                for c in computed
            ],
            batch_size=100,
        )
        # In-memory too: _store_file_and_preview saves the instance (file
        # field), and a stale 0 here would clobber the total just written.
        invoice.total_amount = total
        Invoice.objects.filter(pk=invoice.pk).update(total_amount=total)
        _store_file_and_preview(invoice, request.FILES.get("file"))

        # Converting a phone capture: attach its stored photo as the bill's
        # source file and retire the capture from the inbox.
        capture_id = request.data.get("capture_id")
        if capture_id:
          # Row-locked: two concurrent converts of the same capture both read
          # status="new" and created two inward invoices for one bill.
          with transaction.atomic():
              cap = InwardCapture.objects.select_for_update().filter(id=capture_id, status="new").first()
              if cap and cap.image and not request.FILES.get("file"):
                  class _StoredUpload:
                      def __init__(self, f, name):
                          self._f = f
                          self.name = name.rsplit("/", 1)[-1]
                          self.content_type = "image/jpeg"
                      def read(self, *a): return self._f.read(*a)
                      def seek(self, *a): return self._f.seek(*a)
                  with cap.image.open("rb") as fh:
                      _store_file_and_preview(invoice, _StoredUpload(fh, cap.image.name))
              if cap:
                  cap.status = "converted"
                  cap.invoice = invoice
                  cap.save(update_fields=["status", "invoice", "updated_at"])
        invoice.refresh_from_db()
        # Written down, as a sale from the bill form is (C-25), and so is a
        # supplier it added; undoing the purchase takes it back.
        user = request.user if request.user.is_authenticated else None
        if added:
            AuditLog.objects.create(action="created", entity="customer", entity_id=supplier.pk, entity_name=supplier.name,
                                    user=user, details=f"Added with purchase {invoice.invoice_number}",
                                    snapshot=AuditLogMixin()._full_snapshot(supplier))
        AuditLog.objects.create(action="created", entity="invoice", entity_id=invoice.pk, entity_name=invoice.invoice_number,
                                user=user, details=f"Purchase from {supplier.name}, entered on Inward Bills",
                                snapshot=AuditLogMixin()._full_snapshot(invoice))
        return Response(
            InwardBillSerializer(invoice, context={"request": request}).data,
            status=status.HTTP_201_CREATED,
        )

    def _already_booked(self, bill):
        """The purchase on file for a key sent again, as GET inward-bills/<id>/ gives it: nothing is booked twice."""
        return Response({**InwardBillSerializer(bill, context={"request": self.request}).data, "already_booked": True,
                         "detail": _already_saved(bill)})

    def _resolve_supplier(self, business, gstin, name, data):
        """The supplier on file, or a new one: (supplier, whether it was added)."""
        supplier, added = None, False
        if gstin:
            supplier = Customer.objects.filter(gst_number=gstin).first()
        if supplier is None and name:
            supplier = Customer.objects.filter(name=name).first()
            if supplier is not None and (problem := gstin_conflict(supplier, gstin)):
                raise SupplierGstinConflict(problem)
            # The bill carries a GSTIN the supplier on file lacks (the no-GSTIN
            # hint asks for exactly this): keep it there too, or later edits
            # and GSTR-2B matching see no GSTIN behind a bill claiming credit.
            # A GSTIN already on file is never overwritten.
            if supplier is not None and gstin and not has_gstin(supplier.gst_number):
                before = AuditLogMixin()._full_snapshot(supplier)
                old = supplier.gst_number or ""
                supplier.gst_number = gstin
                supplier.save(update_fields=["gst_number"])
                # The party's tax identity changed: written down, and undone like any edit (review of G7).
                AuditLog.objects.create(
                    action="updated", entity="customer", entity_id=supplier.pk, entity_name=supplier.name,
                    user=self.request.user if self.request.user.is_authenticated else None,
                    details=f"GSTIN {gstin} taken from a purchase", changes={"gst_number": {"old": old, "new": gstin}},
                    snapshot=before)
        if supplier is None:
            supplier = Customer.objects.create(
                workspace_id=WORKSPACE_ID, name=name or gstin,
                gst_number=gstin or None,
                pan_number=(data.get("supplier_pan") or (gstin[2:12] if len(gstin) >= 12 else "")) or None,
                address=(data.get("supplier_address") or "") or None,
                mobile_number=(data.get("supplier_mobile") or "") or None,
                state_name=(data.get("supplier_state") or "") or None,
            )
            added = True
            # Registry fills whatever the bill didn't carry (address, state,
            # PAN) — empty fields only, quiet on failure.
            from billing.gstin import enrich_customer

            transaction.on_commit(lambda sup=supplier: enrich_customer(sup))
        if not supplier.businesses.filter(id=business.id).exists():
            supplier.businesses.add(business)
        return supplier, added


class SupplierGstinConflict(Exception):
    """The supplier named on the bill is on file under another GSTIN."""


class InwardBillDetailView(APIView):
    permission_classes = [RoleBasedPermission]

    def get(self, request, pk):
        invoice = _inward_qs().filter(pk=pk).first()
        if invoice is None:
            return Response({"error": "Inward bill not found."}, status=status.HTTP_404_NOT_FOUND)
        return Response(InwardBillSerializer(invoice, context={"request": request}).data)


class InwardBillExtractView(APIView):
    """AI pre-fill only — never writes to the DB."""

    permission_classes = [RoleBasedPermission]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        file = request.FILES.get("file") or request.FILES.get("image")
        capture_id = request.data.get("capture_id")
        if file is None and capture_id:
            cap = InwardCapture.objects.filter(id=capture_id).first()
            if cap is None or not cap.image:
                return Response({"error": "Capture not found.", "retry": False}, status=status.HTTP_404_NOT_FOUND)
            from django.core.files.uploadedfile import SimpleUploadedFile
            with cap.image.open("rb") as fh:
                file = SimpleUploadedFile(
                    cap.image.name.rsplit("/", 1)[-1], fh.read(), content_type="image/jpeg")
        # Each refusal says whether trying again can help: never, for these (review of P2-G4, S-5).
        if file is None:
            return Response({"error": "No file provided.", "retry": False}, status=status.HTTP_400_BAD_REQUEST)
        if file.content_type not in _ALLOWED_TYPES:
            return Response(
                {"error": _NOT_READABLE, "retry": False},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if file.size > _MAX_SIZE:
            return Response({"error": "File too large. Maximum size is 20MB.", "retry": False},
                            status=status.HTTP_400_BAD_REQUEST)

        business = Business.objects.filter(id=request.data.get("business_id")).first()

        blank = {
            "supplier": {"name": "", "gstin": "", "address": "", "pan": "", "mobile": ""},
            "invoice_number": "", "invoice_date": "", "line_items": [], "total_amount": None,
            "tax_type": "cgst_sgst",
            "warnings": {"gstin_mismatch": False, "duplicate": False, "extraction_failed": True},
        }
        try:
            data = AIInvoiceProcessor().process_invoice_image(
                file, business_id=(business.id if business else None)
            )
        except Exception as e:
            # Why, in the reader's plain words: "try again in a minute" and "type
            # it in" read the same, "Couldn't auto-read this file" (A-29).
            logger.warning("inward-bill extraction failed: %s", e)
            reason = str(e) if isinstance(e, AIInvoiceProcessingError) else "The bill couldn't be read."
            # Whether reading it again can help: "Read again" was offered after "isn't set up", "used up" and
            # "couldn't be opened" (review of P2-G4, S-5).
            return Response({**blank, "reason": reason, "retry": isinstance(e, AIInvoiceProcessingError) and e.retry})

        # The buyer as read: the customer fields are the other party, here the
        # supplier (the prompt's rule 7): their GSTIN was flagged as not this
        # firm's (re-review of P2-G2, S-f).
        buyer_gstin = (data.get("buyer_gst_number") or "").strip().upper()
        buyer_name = data.get("buyer_name") or ""
        seller_gstin = (data.get("seller_gst_number") or "").strip().upper()
        seller_name = data.get("seller_name") or ""
        # On an inward bill our firm is the buyer; the supplier is the seller.
        # If the model only filled the "Bill To" customer_* block, fall back to
        # it, unless it holds the firm itself (review of P2-G2, M6).
        if not seller_gstin and not seller_name and (
                business is None or our_firm([business], spaceless(data.get("customer_gst_number")),
                                             data.get("customer_name"))[0] is None):
            seller_gstin = (data.get("customer_gst_number") or "").strip().upper()
            seller_name = data.get("customer_name") or ""

        firm_gstin = business.gst_number if business else ""
        # Same rule as create(), so the preview and the saved bill agree.
        intra = bool(business) and not is_interstate(
            business, SimpleNamespace(gst_number=seller_gstin, state_name="")
        )
        invoice_number = data.get("invoice_number") or ""
        # The read is paid for: a failure matching it is logged, the read kept (review of P2-G4, S-11).
        try:
            # As the product list has its goods, each unit the app's way (A-15, A-16).
            lines = match_products(data.get("line_items") or [])
            # The supplier's own bill of that number and year: it took any
            # supplier's, of any year, walking every purchase (A-33).
            duplicate = bool(business and bill_on_file(business.id, INVOICE_TYPE_INWARD, {
                "invoice_number": invoice_number, "invoice_date": data.get("invoice_date"),
                "customer_gst_number": seller_gstin, "customer_name": seller_name}))
        except Exception:
            logger.exception("inward-bill extract: matching a paid read failed; the read is kept")
            lines, duplicate = data.get("line_items") or [], False

        return Response({
            "supplier": {
                "name": seller_name, "gstin": seller_gstin,
                "address": "", "pan": (seller_gstin[2:12] if len(seller_gstin) >= 12 else ""),
                "mobile": "",
            },
            "invoice_number": invoice_number,
            "invoice_date": data.get("invoice_date") or "",
            "line_items": lines,
            # The bill's total as printed, for the form's "Total as printed on the bill": as AI import keeps a
            # purchase's (A-40), to the paisa, None when the reader gave none (board 5, I5). Nothing is stored here.
            "total_amount": _printed_total(data.get("total_amount")),
            # How the bill was paid, as the reader reads it and AI import books it: bank, cash, credit, mixed, or ""
            # when it shows none. Left out, a "Cash" bill was saved "Not recorded" here (full review of PR 2, R2-I2).
            "payment_mode": normalize_payment_mode(data.get("payment_mode")),
            "tax_type": "cgst_sgst" if intra else "igst",
            "warnings": {
                # Only flag a mismatch when the AI actually read a buyer GSTIN
                # that differs from the firm's — not when it simply failed to
                # extract one (empty), which would false-positive on clean bills.
                # Our firm as AI import finds it: its GSTIN spaces aside, else its
                # name beside a misread GSTIN (review of P2-G2, M6).
                "gstin_mismatch": bool(business) and bool(buyer_gstin)
                and not gstin_matches(buyer_gstin, firm_gstin)
                and our_firm([business], spaceless(buyer_gstin), buyer_name)[0] is None,
                "duplicate": duplicate,
                "extraction_failed": False,
            },
        })


class InwardCaptureListCreateView(APIView):
    """The capture inbox: snap now, sort later."""

    permission_classes = [RoleBasedPermission]
    parser_classes = [MultiPartParser, FormParser]

    def get(self, request):
        qs = InwardCapture.objects.select_related("business").order_by("-created_at")
        status_f = request.query_params.get("status", "new")
        if status_f and status_f != "all":
            qs = qs.filter(status=status_f)
        rows = [
            {
                "id": c.id,
                "status": c.status,
                "business": c.business_id,
                "business_name": c.business.name if c.business_id else "",
                "supplier_hint": c.supplier_hint,
                "note": c.note,
                "image_url": sign_media_path(c.image.name) if c.image else "",
                "invoice": c.invoice_id,
                "created_at": c.created_at.isoformat(),
            }
            for c in qs[:100]
        ]
        return Response({"results": rows, "count": qs.count()})

    def post(self, request):
        image = request.FILES.get("image") or request.FILES.get("file")
        if image is None:
            return Response({"error": "No image provided."}, status=status.HTTP_400_BAD_REQUEST)
        # The same allowlist the extract endpoint enforces. This one took any
        # file: upload evil.html, open its signed URL, and the script ran at
        # the app origin where the JWT lives.
        if image.content_type not in _ALLOWED_TYPES:
            return Response(
                {"error": _NOT_READABLE},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if image.size > _MAX_SIZE:
            return Response({"error": "File too large. Maximum size is 20MB."}, status=status.HTTP_400_BAD_REQUEST)
        business = None
        biz_id = request.data.get("business_id")
        if biz_id:
            business = Business.objects.filter(id=biz_id).first()
        cap = InwardCapture.objects.create(
            workspace_id=WORKSPACE_ID,
            business=business,
            supplier_hint=(request.data.get("supplier_hint") or "").strip()[:255],
            note=(request.data.get("note") or "").strip()[:255],
        )
        cap.image.save(image.name, image, save=True)
        return Response({"id": cap.id, "status": cap.status}, status=status.HTTP_201_CREATED)


class InwardCaptureDetailView(APIView):
    permission_classes = [RoleBasedPermission]

    def get(self, request, pk):
        c = InwardCapture.objects.filter(pk=pk).select_related("business").first()
        if c is None:
            return Response({"error": "Capture not found."}, status=status.HTTP_404_NOT_FOUND)
        return Response({
            "id": c.id, "status": c.status, "business": c.business_id,
            "business_name": c.business.name if c.business_id else "",
            "supplier_hint": c.supplier_hint, "note": c.note,
            "image_url": sign_media_path(c.image.name) if c.image else "",
            "invoice": c.invoice_id, "created_at": c.created_at.isoformat(),
        })

    def delete(self, request, pk):
        c = InwardCapture.objects.filter(pk=pk).first()
        if c is None:
            return Response({"error": "Capture not found."}, status=status.HTTP_404_NOT_FOUND)
        if c.image:
            c.image.delete(save=False)
        # Written down: a photo of a bill, gone (C-25).
        AuditLog.objects.create(action="deleted", entity="inward_capture", entity_id=c.pk, entity_name=f"Phone capture #{c.pk}",
                                user=request.user if request.user.is_authenticated else None,
                                details=f"Supplier: {c.supplier_hint or 'not given'}; note: {c.note or 'none'}; {c.status}")
        c.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
