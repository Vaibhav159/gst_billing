import base64
import re
from decimal import Decimal

from rest_framework import serializers
from rest_framework_simplejwt.serializers import TokenObtainPairSerializer

from billing.api.media import sign_media_path
from billing.models import Business, Customer, FiledPeriod, Invoice, ITCReclaimLedger, LineItem, Product
from billing.services.bulk_import import MAX_DISTANCE_KM
from billing.tax_rules import line_taxable, slab_names, slab_rate


def signed_url(file):
    """A stored file -> its signed, expiring /api/media/ URL (or None).

    Never the FileField's own /media/ path: production nginx answers 404 for
    it, since bill scans became private.
    """
    return sign_media_path(file.name) if file else None


def _gst_number(value):
    """A party's or firm's GSTIN as stored: refused if mistyped, blank for a placeholder."""
    from billing.tax_rules import clean_gstin, gstin_problem

    if problem := gstin_problem(value):
        raise serializers.ValidationError(problem)
    return clean_gstin(value) if value else value


class BusinessSerializer(serializers.ModelSerializer):
    total_revenue = serializers.DecimalField(
        max_digits=12, decimal_places=2, read_only=True
    )
    total_purchases = serializers.DecimalField(
        max_digits=12, decimal_places=2, read_only=True
    )
    customer_count = serializers.IntegerField(read_only=True)
    invoice_count = serializers.IntegerField(read_only=True)
    signature_image_base64 = serializers.SerializerMethodField()
    signature_image_url = serializers.SerializerMethodField()

    class Meta:
        model = Business
        fields = "__all__"
        # Upload-only: read it back through signature_image_url.
        extra_kwargs = {"signature_image": {"write_only": True}}

    def get_signature_image_url(self, obj):
        return signed_url(obj.signature_image)

    def get_signature_image_base64(self, obj):
        if not obj.signature_image:
            return None
        try:
            img_path = obj.signature_image.path
            with open(img_path, "rb") as f:
                data = f.read()
            # Detect actual mime type from file magic bytes, not extension
            if data[:3] == b"\xff\xd8\xff":
                mime = "image/jpeg"
            elif data[:8] == b"\x89PNG\r\n\x1a\n":
                mime = "image/png"
            else:
                mime = "image/png"  # fallback
            encoded = base64.b64encode(data).decode("utf-8")
            return f"data:{mime};base64,{encoded}"
        except Exception:
            return None

    def validate_gst_number(self, value):
        # The firm's own GSTIN, by the rule the parties' follow.
        return _gst_number(value)

    def validate_opening_credit_month(self, value):
        # The balance at the start of a month (C-06): kept as its first day.
        return value.replace(day=1) if value else value

    def validate(self, attrs):
        # A starting credit counts at the start of its month: without one it
        # would count nowhere (review of C-06). Only when the edit is to the
        # credit: the firm form's own edits aren't held up by it.
        fields = ("opening_credit_month", "opening_credit_cgst", "opening_credit_sgst", "opening_credit_igst")
        if any(name in attrs for name in fields):
            def value(name):
                return attrs[name] if name in attrs else getattr(self.instance, name, None)

            if not value("opening_credit_month") and any((value(name) or 0) > 0 for name in fields[1:]):
                raise serializers.ValidationError({"opening_credit_month": "Choose the month whose start the balance is for."})
        return super().validate(attrs)

    def validate_invoice_prefix(self, value):
        # It goes before "/2026-27/1" (D-15). The next-number count can't read
        # a number whose prefix holds a slash or a space, so it stayed at 1. A
        # prefix stored before this check stays saveable while it's unchanged.
        if self.instance is not None and value == (self.instance.invoice_prefix or ""):
            return value
        if not re.fullmatch(r"[A-Za-z0-9-]*", value or ""):
            raise serializers.ValidationError(
                "Use letters, digits and dashes only. The app adds the year and number after it, as in SGJ/2026-27/1."
            )
        return value


class CustomerSerializer(serializers.ModelSerializer):
    total_revenue = serializers.DecimalField(
        max_digits=12, decimal_places=2, read_only=True
    )
    invoice_count = serializers.IntegerField(read_only=True)

    class Meta:
        model = Customer
        fields = "__all__"
        # M2M to Business is optional on create — many customers are added
        # without immediately linking to a business
        extra_kwargs = {"businesses": {"required": False}}

    def validate_gst_number(self, value):
        # "NA", "URP" and the like are stored as no GSTIN: kept, they were
        # read as a state code and as B2B (H12). A typo is refused: stored
        # blank, the buyer turned B2C. The forms already refuse anything that
        # isn't GSTIN-shaped; this covers the API.
        return _gst_number(value)


class ProductSerializer(serializers.ModelSerializer):
    total_revenue = serializers.DecimalField(
        max_digits=12, decimal_places=2, read_only=True
    )
    qty_sold = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    usage_count = serializers.IntegerField(read_only=True)

    class Meta:
        model = Product
        fields = "__all__"
        # Every slab fits the column, so a rate that doesn't is off the slabs: the web sends one unrounded for this
        # refusal, and "no more than 4 decimal places" didn't say what was wrong (review of P2-G1, M6).
        # Nor the column's 0-1 limits: an old 3 for 3% is that slab, as 0.25 and
        # 1 are, and the slab check refuses the rest (review of P2-G1, S-f).
        extra_kwargs = {"gst_tax_rate": {"min_value": None, "max_value": None, "error_messages": {
            key: f"Use a GST slab: {slab_names()}." for key in ("max_digits", "max_decimal_places", "max_whole_digits")}}}

    def validate_gst_tax_rate(self, value):
        # A slab, as a fraction (A-28): a backup's "0.0300" mapped as a percent
        # came as 0.0003, and was saved. A rate the app reads as a slab is that
        # slab (a restore sends 0.25 for 0.25% as stored before the fix), and
        # one stored before this check stays saveable while it's unchanged.
        if value is None:
            return value
        rate = slab_rate(value)
        if rate is None and not (self.instance is not None and value == self.instance.gst_tax_rate):
            raise serializers.ValidationError(f"Use a GST slab: {slab_names()}.")
        return value if rate is None else rate


class LineItemSerializer(serializers.ModelSerializer):
    # Keep item_name for backward compatibility
    item_name = serializers.CharField(source="product_name", read_only=True)

    class Meta:
        model = LineItem
        fields = "__all__"
        # The invoice's, always (the views set it). A line filed under another
        # party stays behind when the invoice changes hands (H5, H6).
        read_only_fields = ("customer",)

    def validate_invoice(self, invoice):
        # Moving a line doubled a filed month's total and left the source
        # invoice's stale; the lock only ever looked at the source (H5).
        if self.instance is not None and invoice != self.instance.invoice:
            raise serializers.ValidationError(
                "A line can't move to another invoice. Delete it here and add it there."
            )
        return invoice

    def validate(self, attrs):
        from billing.tax_rules import check_line_money

        qty = attrs.get("quantity", getattr(self.instance, "quantity", 1) or 1)
        rate = attrs.get("rate", getattr(self.instance, "rate", 0) or 0)
        amount = attrs.get("amount", getattr(self.instance, "amount", None))
        if amount is not None:
            merged = {k: attrs.get(k, getattr(self.instance, k, 0) if self.instance else 0) for k in ("cgst", "sgst", "igst")}
            merged["product_name"] = attrs.get("product_name", getattr(self.instance, "product_name", ""))
            check_line_money(merged, qty, rate, amount)
        return attrs

    def to_representation(self, instance):
        # Ensure product_name is always included in the response
        ret = super().to_representation(instance)
        # Make sure product_name is present
        if "product_name" not in ret or ret["product_name"] is None:
            ret["product_name"] = ""
        return ret


class EwayBillSerializer(serializers.ModelSerializer):
    """A bill's e-way details, each as its column holds it (P1-a), for the e-way form and a PATCH of the bill alike.

    POST invoices/<id>/eway_bill/ stored whatever came: a negative distance, any vehicle type or transport mode, any
    transporter GSTIN; "abc", a null, or text or a distance past its column was a 500. Each is a 400 naming the field.
    """

    distance_km = serializers.IntegerField(
        min_value=0, max_value=MAX_DISTANCE_KM, allow_null=True, required=False,
        error_messages={"invalid": "A distance is a whole number of km.", "min_value": "A distance can't be below 0 km.",
                        "max_value": "That distance is too large."},
    )

    class Meta:
        model = Invoice
        fields = ["eway_bill_number", "transporter_name", "transporter_gstin", "vehicle_number", "vehicle_type",
                  "transport_mode", "distance_km"]

    def validate_transporter_gstin(self, value):
        # As a party's GSTIN: a typo refused, "NA" kept as none.
        return _gst_number(value)


class InvoiceSerializer(EwayBillSerializer):
    line_items = LineItemSerializer(many=True, read_only=True, source="lineitem_set")
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    business_name = serializers.CharField(source="business.name", read_only=True)
    is_igst_applicable = serializers.BooleanField(read_only=True)
    # The AI-import scan, read back through signed links (the raw fields are
    # write-only), as InwardBillSerializer does.
    source_file_url = serializers.SerializerMethodField()
    source_preview_url = serializers.SerializerMethodField()

    class Meta:
        model = Invoice
        # The intent key is the server's, never sent back or edited (walkthrough W-1).
        exclude = ("intent_key",)
        # The total is derived from the lines; a PATCH used to persist any
        # figure at all, breaking the invariant every export and GSTR table
        # depends on.
        # The party as on the bill is copied, never written: a PATCH stored any
        # GSTIN there unchecked, and the portal file filed it (review of B-27).
        read_only_fields = ("total_amount", "round_off", "workspace_id", "party_name", "party_address", "party_gstin",
                            "party_state")
        extra_kwargs = {"source_file": {"write_only": True}, "source_preview": {"write_only": True}}

    def get_source_file_url(self, obj):
        return signed_url(obj.source_file)

    def get_source_preview_url(self, obj):
        return signed_url(obj.source_preview)

    def validate_place_of_supply(self, value):
        # A State's 2-digit code (B-05), or blank for the buyer's State.
        from billing.tax_rules import place_of_supply_problem

        value = (value or "").strip()
        if problem := place_of_supply_problem(value):
            raise serializers.ValidationError(problem)
        return value


class InvoiceListSerializer(serializers.ModelSerializer):
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    business_name = serializers.CharField(source="business.name", read_only=True)
    is_igst_applicable = serializers.BooleanField(read_only=True)
    # Annotated fields
    total_tax = serializers.DecimalField(
        max_digits=12, decimal_places=2, read_only=True, required=False
    )
    line_item_count = serializers.IntegerField(read_only=True, required=False)

    class Meta:
        model = Invoice
        fields = [
            "id",
            "invoice_number",
            "invoice_date",
            "total_amount",
            # Taxable is the total less tax and round-off (B-42): the Reports CSV works it out from the list.
            "round_off",
            "type_of_invoice",
            "payment_mode",
            # A duplicate made from the list keeps the sale's place (review of B-05).
            "place_of_supply",
            # The party as on the bill: exports and prints read the list (B-27).
            "party_name",
            "party_address",
            "party_gstin",
            "party_state",
            "customer",
            "customer_name",
            "business",
            "business_name",
            "is_igst_applicable",
            "total_tax",
            "line_item_count",
            "created_at",
            "updated_at",
        ]


class InwardBillListSerializer(serializers.ModelSerializer):
    """Register row for an inward bill: header + tax breakup + preview URL."""

    business_name = serializers.CharField(source="business.name", read_only=True)
    business_gstin = serializers.CharField(source="business.gst_number", read_only=True)
    supplier = serializers.SerializerMethodField()
    is_igst_applicable = serializers.BooleanField(read_only=True)
    taxable = serializers.SerializerMethodField()
    cgst = serializers.SerializerMethodField()
    sgst = serializers.SerializerMethodField()
    igst = serializers.SerializerMethodField()
    has_file = serializers.SerializerMethodField()
    source_preview_url = serializers.SerializerMethodField()

    class Meta:
        model = Invoice
        fields = [
            "id",
            "invoice_number",
            "invoice_date",
            "total_amount",
            "round_off",
            "payment_mode",
            "business",
            "business_name",
            "business_gstin",
            "customer",
            "supplier",
            "is_igst_applicable",
            "taxable",
            "cgst",
            "sgst",
            "igst",
            "has_file",
            "source_preview_url",
            "created_at",
            "updated_at",
        ]

    def get_supplier(self, obj):
        # As on the bill (B-27): the record may have changed since.
        c = obj.customer
        return {"id": c.id, "name": obj.party_name or c.name, "gst_number": obj.party_gstin} if c else None

    def _lines(self, obj):
        return obj.lineitem_set.all()

    def _sum(self, values):
        return str(sum(values, Decimal("0")).quantize(Decimal("0.01")))

    def get_taxable(self, obj):
        return self._sum([line_taxable(li) for li in self._lines(obj)])

    def get_cgst(self, obj):
        return self._sum([li.cgst for li in self._lines(obj)])

    def get_sgst(self, obj):
        return self._sum([li.sgst for li in self._lines(obj)])

    def get_igst(self, obj):
        return self._sum([li.igst for li in self._lines(obj)])

    def get_has_file(self, obj):
        return bool(obj.source_file)

    def _abs(self, url):
        # Deliberately RELATIVE ("/media/…"), not build_absolute_uri().
        #
        # The SPA is same-origin with the API in every environment, so a
        # relative URL always resolves: nginx serves /media/ from the shared
        # volume in production, and the Vite dev server proxies it to Django
        # locally. An absolute URL would be built from the proxied request,
        # which reaches Django over plain http (nginx overwrites
        # X-Forwarded-Proto with its own $scheme and SECURE_PROXY_SSL_HEADER
        # isn't set), so it would come back as http:// on an https:// page —
        # mixed content, and the browser blocks the iframe/img outright.
        return url

    def get_source_preview_url(self, obj):
        return signed_url(obj.source_preview)


class InwardBillSerializer(InwardBillListSerializer):
    """Full inward bill: register fields + line items + original file URL."""

    line_items = LineItemSerializer(many=True, read_only=True, source="lineitem_set")
    source_file_url = serializers.SerializerMethodField()

    class Meta(InwardBillListSerializer.Meta):
        fields = InwardBillListSerializer.Meta.fields + [
            "line_items",
            "source_file_url",
        ]

    def get_source_file_url(self, obj):
        return signed_url(obj.source_file)


class InvoiceSummarySerializer(serializers.Serializer):
    total_items = serializers.IntegerField()
    amount_without_tax = serializers.DecimalField(max_digits=10, decimal_places=2)
    total_cgst_tax = serializers.DecimalField(
        max_digits=10, decimal_places=2, required=False
    )
    total_sgst_tax = serializers.DecimalField(
        max_digits=10, decimal_places=2, required=False
    )
    total_igst_tax = serializers.DecimalField(
        max_digits=10, decimal_places=2, required=False
    )
    total_tax = serializers.DecimalField(
        max_digits=10, decimal_places=2, required=False
    )
    round_off = serializers.CharField(required=False)
    total_amount = serializers.DecimalField(max_digits=10, decimal_places=2)


class AuditLogSerializer(serializers.ModelSerializer):
    user_name = serializers.SerializerMethodField()
    user_username = serializers.SerializerMethodField()
    can_undo = serializers.SerializerMethodField()

    class Meta:
        from billing.models import AuditLog

        model = AuditLog
        fields = [
            "id", "action", "entity", "entity_id", "entity_name",
            "user", "user_name", "user_username", "details", "changes", "timestamp",
            "can_undo",
        ]
        read_only_fields = fields

    def get_user_name(self, obj):
        if obj.user:
            return obj.user.get_full_name() or obj.user.username
        return "System"

    def get_user_username(self, obj):
        # The account, which no one can rename: a name is anyone's to type (review of G7).
        return obj.user.username if obj.user else ""

    def get_can_undo(self, obj):
        if obj.entity not in ("invoice", "customer", "product", "business"):
            return False  # a ledger or a capture: undo restores neither (C-25)
        if (obj.snapshot or {}).get("_undo"):
            return False  # used already (H7)
        if obj.action == "deleted" and getattr(obj, "restored_before", False):
            return False  # undone before the marker existed
        if obj.action in ("deleted", "updated") and obj.snapshot:
            return True
        return obj.action == "created"


class ITCReclaimLedgerSerializer(serializers.ModelSerializer):
    """ECRRS opening balance for a business — editable per Table 4 ITC reclaim flow."""

    class Meta:
        model = ITCReclaimLedger
        fields = [
            "id", "business",
            "opening_cgst", "opening_sgst", "opening_igst",
            "opening_as_of",
            "created_at", "updated_at",
        ]
        # The firm is the URL's: a PATCH naming another moved the row to it (review of G9).
        read_only_fields = ["id", "business", "created_at", "updated_at"]


class CustomTokenObtainPairSerializer(TokenObtainPairSerializer):
    @classmethod
    def get_token(cls, user):
        from .password_sessions import stamp
        from .permissions import get_user_role
        token = super().get_token(user)
        token["username"] = user.username
        token["full_name"] = user.get_full_name() or user.username
        token["role"] = get_user_role(user)
        # The password it is issued under: a change of password ends it (D-24). Renewals copy it.
        return stamp(token, user)


class FiledPeriodSerializer(serializers.ModelSerializer):
    business_name = serializers.CharField(source="business.name", read_only=True)

    class Meta:
        model = FiledPeriod
        fields = ["id", "business", "business_name", "year", "month", "note", "created_at"]
        read_only_fields = ["id", "created_at"]

    def validate_month(self, v):
        if not 1 <= v <= 12:
            raise serializers.ValidationError("month must be 1-12")
        return v
