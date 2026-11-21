from datetime import datetime
from decimal import Decimal
from types import SimpleNamespace

from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.db.models import Count, F, IntegerField, Sum
from django.db.models.functions import (
    Cast,
    Coalesce,
    ExtractYear,
)
from django.utils import timezone
from simple_history.models import HistoricalRecords

from billing.cache import invalidate
from billing.constants import (
    BILLING_DECIMAL_PLACE_PRECISION,
    GST_TAX_RATE,
    HSN_CODE,
    INVOICE_TYPE_CHOICES,
    INVOICE_TYPE_OUTWARD,
    STATE_CHOICES,
    UNIT_CHOICES,
    UNIT_GMS,
)
from billing.party import PARTY_FIELDS
from billing.tax_rules import (
    bill_total,
    line_taxable,
    line_taxable_expr,
    normalize_tax_heads,
    rate_as_percent,
    state_name_code,
    supply_direction_known,
    supply_interstate,
)


class AbstractBaseModel(models.Model):
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    workspace_id = models.IntegerField(default=1)

    class Meta:
        abstract = True


def get_state_code_from_state_name(state_name):
    # invert the GST_CODE dict, on one spelling per name ("&" as "AND",
    # whitespace collapsed) so "JAMMU & KASHMIR" is a state too (M16), and
    # an older name as today's ("ORISSA" is Odisha's 21, NEW 10)
    state_code = state_name_code(state_name)
    return int(state_code) if state_code else ""


class Business(AbstractBaseModel):
    name = models.CharField(
        max_length=255,
        unique=True,
        verbose_name="Business Name",
        help_text="Name of the business",
    )
    address = models.CharField(
        max_length=255,
        verbose_name="Business Address",
        help_text="Address of the business where it is located.",
    )
    gst_number = models.CharField(
        max_length=255,
        verbose_name="GST Number",
        help_text="GST Number of the business.",
    )
    mobile_number = models.CharField(
        max_length=255,
        verbose_name="Mobile Number",
        help_text="Mobile Number of the business.",
    )
    email = models.EmailField(
        max_length=255,
        verbose_name="Email",
        help_text="Email address of the business.",
        blank=True,
        null=True,
    )
    pan_number = models.CharField(
        max_length=10,
        verbose_name="PAN Number",
        help_text="PAN Number of the business.",
        blank=True,
        null=True,
    )
    bank_name = models.CharField(
        max_length=255,
        verbose_name="Bank Name",
        help_text="Bank Name of the business.",
        blank=True,
        null=True,
    )
    bank_account_number = models.CharField(
        max_length=255,
        verbose_name="A/c. No.",
        help_text="Bank Account Number of the business.",
        blank=True,
        null=True,
    )
    bank_ifsc_code = models.CharField(
        max_length=255,
        verbose_name="IFSC Code",
        help_text="IFSC Code of the Bank Account.",
        blank=True,
        null=True,
    )
    bank_branch_name = models.CharField(
        max_length=255,
        verbose_name="Branch Name",
        help_text="Branch Name of the Bank Account.",
        blank=True,
        null=True,
    )
    state_name = models.CharField(
        max_length=255,
        verbose_name="State Name",
        help_text="State Name of the business.",
        blank=True,
        null=True,
        choices=STATE_CHOICES,
    )
    invoice_prefix = models.CharField(
        max_length=20,
        verbose_name="Invoice Prefix",
        help_text="Prefix for invoice numbers (e.g. SGJ, LJ). Leave blank for plain numbers.",
        blank=True,
        default="",
    )
    primary_color_theme = models.CharField(
        default="#d04e00",
        verbose_name="Primary Color Theme",
        help_text="Primary Color Theme of the business.",
        max_length=15,
    )
    signature_image = models.ImageField(
        upload_to="signatures/",
        verbose_name="Signature Image",
        help_text="Authorised signatory signature for invoices.",
        blank=True,
        null=True,
    )
    # The credit the GST portal's Electronic Credit Ledger showed when the firm
    # started with the app, as at the start of opening_credit_month. Counted
    # once, there; after it the app carries unused credit forward by itself
    # (C-01, C-06). Not the ECRRS balance: credit reversed and not yet
    # reclaimed can't pay tax.
    opening_credit_cgst = models.DecimalField(
        max_digits=14, decimal_places=2, default=Decimal("0.00"), db_default=Decimal("0.00"),
        validators=[MinValueValidator(Decimal("0"))],
        help_text="Electronic Credit Ledger CGST at the start of opening_credit_month.",
    )
    opening_credit_sgst = models.DecimalField(
        max_digits=14, decimal_places=2, default=Decimal("0.00"), db_default=Decimal("0.00"),
        validators=[MinValueValidator(Decimal("0"))],
        help_text="Electronic Credit Ledger SGST at the start of opening_credit_month.",
    )
    opening_credit_igst = models.DecimalField(
        max_digits=14, decimal_places=2, default=Decimal("0.00"), db_default=Decimal("0.00"),
        validators=[MinValueValidator(Decimal("0"))],
        help_text="Electronic Credit Ledger IGST at the start of opening_credit_month.",
    )
    opening_credit_month = models.DateField(
        null=True, blank=True,
        help_text="First day of the month whose opening balance the opening credit is; blank = none entered.",
    )

    class Meta:
        verbose_name = "Business"
        verbose_name_plural = "Businesses"

    def __str__(self):
        return self.name

    def clean(self):
        # A starting credit counts at the start of its month (C-06): the admin
        # mustn't store one without it.
        from django.core.exceptions import ValidationError

        amounts = (self.opening_credit_cgst, self.opening_credit_sgst, self.opening_credit_igst)
        if not self.opening_credit_month and any((amount or 0) > 0 for amount in amounts):
            raise ValidationError({"opening_credit_month": "Choose the month whose start the balance is for."})

    def get_bank_details(self):
        return {
            "bank_name": self.bank_name,
            "bank_account_number": self.bank_account_number,
            "bank_ifsc_code": self.bank_ifsc_code,
            "bank_branch_name": self.bank_branch_name,
        }

    @property
    def clean_state_name(self):
        return self.state_name.upper() if self.state_name else ""

    @property
    def state_code(self):
        return get_state_code_from_state_name(self.state_name)


class Customer(AbstractBaseModel):
    name = models.CharField(
        max_length=255,
        verbose_name="Customer Name",
        help_text="Name of the customer",
        unique=True,
    )
    address = models.CharField(
        max_length=255,
        verbose_name="Customer Address",
        help_text="Address of the customer.",
        null=True,
        blank=True,
    )
    gst_number = models.CharField(
        max_length=255,
        verbose_name="GST Number",
        help_text="GST Number of the customer.",
        null=True,
        blank=True,
    )
    businesses = models.ManyToManyField(
        Business,
        verbose_name="Businesses",
        help_text="Businesses associated of the customer.",
    )
    pan_number = models.CharField(
        max_length=10,
        verbose_name="PAN Number",
        help_text="PAN Number of the customer.",
        blank=True,
        null=True,
    )
    mobile_number = models.CharField(
        max_length=12,
        verbose_name="Mobile Number",
        help_text="Mobile Number of the customer.",
        blank=True,
        null=True,
    )
    email = models.EmailField(
        max_length=255,
        verbose_name="Email",
        help_text="Email address of the customer.",
        blank=True,
        null=True,
    )

    state_name = models.CharField(
        max_length=255,
        verbose_name="State Name",
        help_text="State Name of the business.",
        blank=True,
        null=True,
        choices=STATE_CHOICES,
    )

    def __str__(self):
        return self.name

    @property
    def clean_state_name(self):
        return self.state_name.upper() if self.state_name else ""

    @property
    def state_code(self):
        return get_state_code_from_state_name(self.state_name)


class Invoice(AbstractBaseModel):
    # PROTECT, not CASCADE: one admin-role delete of a customer used to destroy
    # their entire invoice history, filed months included, with only a header
    # snapshot surviving and the line items unrecoverable.
    customer = models.ForeignKey(
        Customer,
        on_delete=models.PROTECT,
        verbose_name="Customer",
        help_text="Customer of the invoice.",
    )
    business = models.ForeignKey(
        Business,
        on_delete=models.PROTECT,
        verbose_name="Business",
        help_text="Business of the invoice.",
    )
    invoice_number = models.CharField(
        max_length=255,
        verbose_name="Invoice Number",
        help_text="Invoice Number of the invoice.",
    )
    total_amount = models.DecimalField(
        max_digits=12,
        decimal_places=BILLING_DECIMAL_PLACE_PRECISION,
        default=0,
        verbose_name="Total Amount",
        help_text="Total Amount of the invoice.",
    )
    # What is added to the lines' amounts to make the total (B-42): a sale's
    # rounding to the rupee, a purchase's as its supplier billed it. The lines'
    # taxable value and tax stay exact.
    round_off = models.DecimalField(
        max_digits=12,
        decimal_places=BILLING_DECIMAL_PLACE_PRECISION,
        default=0,
        db_default=Decimal("0"),
        verbose_name="Round Off",
        help_text="Added to the line amounts to make the total: a sale's rounding to the rupee, a purchase's as billed.",
    )
    invoice_date = models.DateField(help_text="Date at which invoice was raised.")
    type_of_invoice = models.CharField(
        max_length=255,
        verbose_name="Type of Invoice",
        help_text="Type of Invoice.",
        choices=INVOICE_TYPE_CHOICES,
        default=INVOICE_TYPE_OUTWARD,
    )

    # E-way Bill fields
    eway_bill_number = models.CharField(max_length=20, blank=True, default="", verbose_name="E-way Bill Number")
    transporter_name = models.CharField(max_length=255, blank=True, default="", verbose_name="Transporter Name")
    transporter_gstin = models.CharField(max_length=15, blank=True, default="", verbose_name="Transporter GSTIN")
    vehicle_number = models.CharField(max_length=20, blank=True, default="", verbose_name="Vehicle Number")
    vehicle_type = models.CharField(max_length=10, blank=True, default="Regular", choices=[("Regular", "Regular"), ("ODC", "Over Dimensional Cargo")])
    transport_mode = models.CharField(max_length=10, blank=True, default="Road", choices=[("Road", "Road"), ("Rail", "Rail"), ("Air", "Air"), ("Ship", "Ship")])
    distance_km = models.IntegerField(blank=True, null=True, verbose_name="Distance (KM)")
    payment_mode = models.CharField(
        max_length=10,
        blank=True,
        default="",
        choices=[("bank", "Bank"), ("cash", "Cash"), ("credit", "Credit"), ("mixed", "Mixed")],
        verbose_name="Payment Mode",
        help_text="How the invoice was settled; blank = not recorded.",
    )
    # A sale's place of supply as a 2-digit State code (B-05): the shop's State
    # for goods handed over at the counter, the buyer's when they are sent.
    # Blank on bills from before it was recorded, which follow the buyer's
    # State as they always did.
    # The columns this release adds keep a default in the database too, so the
    # image before it can still save a bill or a firm if it is rolled back to
    # (review of PR 1, I2): Django drops a column's default once it's added.
    place_of_supply = models.CharField(
        max_length=2,
        blank=True,
        default="",
        db_default="",
        verbose_name="Place of Supply",
        help_text="2-digit State code where a sale is supplied; blank = the buyer's State.",
    )

    # The party as the bill was made out to them (B-27, C-23): reprints and the
    # returns read these, not the customer as it is today. An edit to the
    # customer reaches the bills of months not filed and locked (signals); a
    # filed month keeps what it was filed with.
    party_name = models.CharField(max_length=255, blank=True, default="", db_default="",
                                    help_text="The party's name, as on the bill.")
    party_address = models.CharField(max_length=255, blank=True, default="", db_default="",
                                    help_text="The party's address, as on the bill.")
    party_gstin = models.CharField(max_length=255, blank=True, default="", db_default="",
                                    help_text="The party's GSTIN, as on the bill.")
    party_state = models.CharField(max_length=255, blank=True, default="", db_default="",
                                    help_text="The party's State, as on the bill.")

    # Source image — primarily populated by AI Import (the original
    # invoice photo the user uploaded for extraction) so we have an
    # audit trail of what the OCR actually saw. Nothing else writes
    # this today but the field is generic — any upload flow (manual
    # scan, e-invoice attachment, etc.) could populate it later.
    # Stored under MEDIA_ROOT/invoice_sources/YYYY/MM/ to keep the
    # directory tree shallow as the corpus grows.
    source_file = models.FileField(
        upload_to="invoice_sources/%Y/%m/",
        null=True, blank=True,
        verbose_name="Source File",
        help_text="Original invoice image/PDF (audit trail for AI imports).",
    )
    # JPEG-rendered preview of source_file, for inline browser display.
    # Browsers can't render HEIC inline (Chrome/Firefox); this is the
    # browser-safe version. AI Import generates it from source_file
    # using PIL+pillow-heif. For JPEG/PNG uploads it's a recompressed
    # copy at the OCR-friendly quality we already use for Gemini.
    source_preview = models.ImageField(
        upload_to="invoice_sources/%Y/%m/previews/",
        null=True, blank=True,
        verbose_name="Source Preview",
        help_text="JPEG preview of source_file for in-browser display.",
    )

    # One intent, one bill (breaker walkthrough W-1, W-8): the key the bill form made when this bill began to be typed.
    # A create sent again with it (a lost answer, a restored device copy, a second tab) finds this bill instead of
    # booking another. Unique where set, which decides two at once; bills from before it, and from other doors, have
    # none. Nullable with no default, so the image before it still saves a bill (the rollback rule of 0047).
    intent_key = models.CharField(
        max_length=64,
        null=True,
        blank=True,
        unique=True,
        editable=False,
        help_text="The bill form's key for the intent this bill was saved from; blank on bills from other doors.",
    )

    history = HistoricalRecords()

    class Meta:
        # Every report filters on some combination of these three, and the
        # table had no indexes at all beyond the implicit FK ones.
        indexes = [
            models.Index(fields=["invoice_date"]),
            models.Index(fields=["type_of_invoice", "invoice_date"]),
            models.Index(fields=["business", "invoice_number"]),
        ]
        constraints = [
            # One outward number per business per financial year. Scoped to:
            #   - OUTWARD only: inward numbers belong to suppliers, and two
            #     suppliers both issuing an "001" is ordinary.
            #   - the FY (Apr-Mar): plain numeric series legitimately restart
            #     at 1 every April, so (business, number) alone would reject
            #     next year's first invoice.
            #   - non-empty numbers: imports can land drafts without numbers.
            # next_invoice_number is read-then-write, so two simultaneous saves
            # could take the same number; this turns that race from silent
            # duplicate data into an IntegrityError the API maps to a 409.
            # Production data was verified duplicate-free on 19 Aug 2026
            # (the single #61 collision was renumbered to the gap at #62),
            # so this migration now applies cleanly.
            models.UniqueConstraint(
                models.F("business"),
                models.F("invoice_number"),
                models.expressions.ExpressionWrapper(
                    ExtractYear("invoice_date")
                    - models.Case(
                        models.When(invoice_date__month__lt=4, then=models.Value(1)),
                        default=models.Value(0),
                        output_field=IntegerField(),
                    ),
                    output_field=IntegerField(),
                ),
                condition=models.Q(type_of_invoice="outward") & ~models.Q(invoice_number=""),
                name="uniq_outward_number_per_business_fy",
            ),
        ]

    def __str__(self):
        return f"{self.invoice_number}_{self.customer.name}"

    # What decides where a supply is taxed. Another firm, buyer or place of
    # supply re-files the lines (H6, M14, B-05). A sale made a purchase loses
    # its place (save), so the type needs no place here.
    DIRECTION_FIELDS = ("business_id", "customer_id", "place_of_supply")

    # Each copied field of the party, and the customer's field it copies (B-27).
    PARTY_FIELDS = PARTY_FIELDS

    def copy_party(self):
        """Take the customer's details as they are now, for the bill to keep."""
        for field, source in self.PARTY_FIELDS.items():
            setattr(self, field, getattr(self.customer, source, "") or "")

    @property
    def party(self):
        """The party as on the bill, in the customer's shape, for the tax rules."""
        return SimpleNamespace(**{source: getattr(self, field) for field, source in self.PARTY_FIELDS.items()})

    @classmethod
    def from_db(cls, db, field_names, values):
        instance = super().from_db(db, field_names, values)
        loaded = instance.__dict__
        if all(field in loaded for field in cls.DIRECTION_FIELDS):
            instance._loaded_direction = tuple(loaded[field] for field in cls.DIRECTION_FIELDS)
        return instance

    def _follow_parties(self):
        """The lines follow a new firm, customer or place of supply.

        A header PATCH, the Django admin and undo all change these without
        touching the lines. Each line now names the invoice's customer
        (H6: a line left on the old one was deleted with it). Its heads are
        re-filed for the new direction (M14: a sale moved to an out-of-state
        buyer stayed CGST+SGST), totals unchanged; when nothing says where the
        supply goes, the heads on file stay, as bulk import keeps a file's
        heads for an unknown direction. save(), not update(), so cacheops
        drops the cached lines.
        """
        known = supply_direction_known(self)
        interstate = supply_interstate(self)
        for li in self.lineitem_set.all():
            changed = []
            if li.customer_id != self.customer_id:
                li.customer_id = self.customer_id
                changed.append("customer")
            heads = normalize_tax_heads(li.cgst, li.sgst, li.igst, interstate)
            if known and heads != (li.cgst, li.sgst, li.igst):
                li.cgst, li.sgst, li.igst = heads
                changed += ["cgst", "sgst", "igst"]
            if changed:
                li.save(update_fields=[*changed, "updated_at"])

    # Past cacheops, and dropping it after: it never sees update(), so a second
    # line edit within its 30 minutes read the old round-off (review of PR 1, M1).
    def lines_total(self):
        return LineItem.objects.nocache().filter(invoice=self).aggregate(t=Sum("amount"))["t"] or Decimal("0")

    def rebill(self, before):
        """After a line is added, changed or removed on its own (the line API,
        the admin), given the lines' total before: a sale whose lines' money
        moved is rounded again, as the bill form's edit rounds it (B-42;
        review of G8, S1). A purchase, or a sale whose money stayed, keeps the
        round-off stored. update(), as the line signals write the total; it moves updated_at, the version a bill
        form opened, which update() doesn't (W-5)."""
        self.round_off = Invoice.objects.nocache().filter(pk=self.pk).values_list("round_off", flat=True).first() or 0
        self.round_off, self.total_amount = bill_total(self, self.lines_total(), before=before)
        self.updated_at = timezone.now()
        Invoice.objects.filter(pk=self.pk).update(round_off=self.round_off, total_amount=self.total_amount,
                                                  updated_at=self.updated_at)
        invalidate(Invoice)

    def book_lots(self):
        """A GSTR-2A purchase's one lot holds its taxable value and tax; the
        rest of the portal's invoice value (the supplier's rounding, TCS or
        cess) is the bill's round-off, its total unchanged (B-42; migration
        0046 repaired those stored before). For a lot from before that comes
        back: an undo of a delete (review of G8, M6)."""
        if self.type_of_invoice == INVOICE_TYPE_OUTWARD:
            return
        round_off = Invoice.objects.nocache().filter(pk=self.pk).values_list("round_off", flat=True).get()
        for line in LineItem.objects.nocache().filter(invoice=self, unit="lot", quantity=1, rate__gt=0):
            amount = line.rate + line.cgst + line.sgst + line.igst
            if amount != line.amount:
                LineItem.objects.filter(pk=line.pk).update(amount=amount)
                round_off += line.amount - amount
        # Kept in step: a later save() writes the instance's round-off back.
        Invoice.objects.filter(pk=self.pk).update(round_off=round_off)
        self.round_off = round_off
        invalidate(Invoice, LineItem)

    def save(self, *args, **kwargs):
        # The post_save / post_delete signals on LineItem keep self.total_amount
        # in sync (see billing/signals.py). Re-summing on every Invoice.save()
        # was redundant and added a SELECT round-trip even on plain PATCHes that
        # didn't touch line items. Callers that need a hard recalculation can
        # pass `recalc_total=True` (e.g. data-fix scripts).
        # NOTE: pop the kwarg UNCONDITIONALLY before the if — otherwise on a
        # fresh-create (self.pk falsy), short-circuit eval skips the pop and
        # the unknown kwarg leaks into super().save() → TypeError.
        recalc = kwargs.pop("recalc_total", False)
        # A purchase has no place of supply: the supplier's State decides (B-05).
        if self.type_of_invoice != INVOICE_TYPE_OUTWARD:
            self.place_of_supply = ""
        direction = tuple(getattr(self, field) for field in self.DIRECTION_FIELDS)
        loaded = getattr(self, "_loaded_direction", None)
        if loaded is None and self.pk:
            # Built without a load, as the admin's history Revert builds a
            # version: it moves from what is stored now, and its total is the
            # lines' and the round-off stored with them, which a version
            # doesn't bring back (reverted to its creation, a bill kept a
            # total of 0 beside lines of 10,300, and a rounded sale lost its
            # round-off). With no lines there is nothing to re-sum it from:
            # it keeps the total stored, as fix_invoice_totals does.
            stored = Invoice.objects.nocache().filter(pk=self.pk).values_list(
                *self.DIRECTION_FIELDS, "round_off", "total_amount").first()
            if stored is not None:
                loaded, (self.round_off, stored_total) = stored[:-2], stored[-2:]
                amounts = list(LineItem.objects.nocache().filter(invoice=self).values_list("amount", flat=True))
                self.total_amount = sum(amounts) + self.round_off if amounts else stored_total
        if self.pk and recalc:
            self.total_amount = sum(
                LineItem.objects.filter(invoice=self).values_list("amount", flat=True)
            ) + (self.round_off or 0)
        # As text: an id assigned from a request ("5") is the 5 loaded, not a move.
        moved = loaded is not None and tuple(map(str, loaded)) != tuple(map(str, direction))
        # A new bill, or one moved to another party, takes the party's details
        # as they are now; any other save keeps the bill's own (B-27). A bill
        # with no copy takes one: every party has a name, so a blank one is
        # none (a revert to a version from before the copy, say).
        if self._state.adding or (moved and str(loaded[1]) != str(self.customer_id)) or not self.party_name:
            self.copy_party()
            if kwargs.get("update_fields") is not None:
                kwargs["update_fields"] = [*kwargs["update_fields"], *self.PARTY_FIELDS]
        super().save(*args, **kwargs)
        self._loaded_direction = direction
        if moved:
            self._follow_parties()

    @property
    def is_igst_applicable(self):
        """Whether this supply is interstate (-> IGST).

        Was a GSTIN-prefix comparison that returned falsy whenever the customer
        had no GSTIN — so every unregistered interstate buyer was billed
        CGST+SGST. That is the defect the fix_tax_heads repair pass exists for,
        and four import paths read this property, so each import re-planted it.

        Delegates to the shared rule, which falls back to state_name for
        unregistered parties. The invoice form and the inward-bill service
        already used it; this makes the property agree with them. A sale that
        records its place of supply goes by it (B-05).
        """
        return supply_interstate(self)

    @classmethod
    def get_next_invoice_number(cls, business_id):
        # Naive now() reads the container clock (UTC), so between midnight and
        # 05:30 IST this picked the previous FY and issued a number from the
        # old series.
        today = timezone.localdate()
        # Get financial year start date (April 1st)
        start_date = (
            datetime(today.year - 1, 4, 1).date()
            if today.month < 4
            else datetime(today.year, 4, 1).date()
        )

        # Only consider invoices whose invoice_number is *purely* numeric.
        # Without this filter, an invoice like "COMBINED-TEST-1778345121" or
        # "INV/2024-25/100" gets cast as an int by PostgreSQL (which extracts
        # the trailing digits) and becomes the "max" — leaking a giant or
        # nonsensical number into the next-invoice-number suggestion.
        last_invoice = (
            cls.objects.filter(
                business_id=business_id,
                invoice_date__gte=start_date,
                type_of_invoice=INVOICE_TYPE_OUTWARD,
                invoice_number__regex=r"^\d+$",
            )
            .annotate(invoice_number_int=Cast("invoice_number", IntegerField()))
            .order_by("-invoice_number_int")
            .first()
        )

        if last_invoice:
            try:
                return int(last_invoice.invoice_number) + 1
            except ValueError:
                # Defensive: regex above should make this unreachable.
                return 1
        return 1

    @classmethod
    def get_financial_years(cls):
        # Get the earliest invoice date or default to current year
        earliest_date = cls.objects.order_by("invoice_date").first()
        start_year = (
            earliest_date.invoice_date.year
            if earliest_date
            else timezone.localdate().year
        )

        current_year = timezone.localdate().year
        financial_years = []

        for year in range(start_year, current_year):
            fy = f"{year}-{str(year+1)[2:]}"  # Format: "2020-21"
            financial_years.append((fy, fy))

        return financial_years


class LineItem(AbstractBaseModel):
    # PROTECT, like Invoice.customer, and always the invoice's customer
    # (Invoice.save re-points the lines). As CASCADE, deleting a customer whose
    # invoices had moved to someone else deleted those invoices' lines, filed
    # months included, with no snapshot of them (H6).
    customer = models.ForeignKey(
        Customer,
        on_delete=models.PROTECT,
        verbose_name="Customer",
        help_text="Customer of the line item.",
    )

    invoice = models.ForeignKey(
        Invoice,
        on_delete=models.CASCADE,
        verbose_name="Invoice",
        help_text="Invoice of the line item.",
    )

    product_name = models.CharField(
        max_length=255, verbose_name="Product Name", help_text="Name of the product."
    )
    hsn_code = models.CharField(
        max_length=255, verbose_name="HSN Code", help_text="HSN Code of the product."
    )
    gst_tax_rate = models.DecimalField(
        max_digits=13,
        # 4 places, not the money-wide 3: the diamond/stone rate is 0.25%
        # (0.0025), which numeric(12,3) silently rounds to 0.003.
        decimal_places=4,
        default=GST_TAX_RATE,
        verbose_name="GST Tax Rate",
        help_text="GST Tax Rate of the product.",
    )
    quantity = models.DecimalField(
        max_digits=10,
        decimal_places=BILLING_DECIMAL_PLACE_PRECISION,
        verbose_name="Quantity",
        help_text="Quantity of the product.",
    )
    rate = models.DecimalField(
        max_digits=12,
        decimal_places=BILLING_DECIMAL_PLACE_PRECISION,
        verbose_name="Rate",
        help_text="Rate of the product.",
    )
    cgst = models.DecimalField(
        max_digits=10,
        decimal_places=BILLING_DECIMAL_PLACE_PRECISION,
        verbose_name="CGST",
        help_text="CGST of the product.",
        default=0,
    )
    sgst = models.DecimalField(
        max_digits=10,
        decimal_places=BILLING_DECIMAL_PLACE_PRECISION,
        verbose_name="SGST",
        help_text="SGST of the product.",
        default=0,
    )
    igst = models.DecimalField(
        max_digits=10,
        decimal_places=BILLING_DECIMAL_PLACE_PRECISION,
        verbose_name="IGST",
        help_text="IGST of the product.",
        default=0,
    )
    amount = models.DecimalField(
        max_digits=12,
        decimal_places=BILLING_DECIMAL_PLACE_PRECISION,
        verbose_name="Amount",
        help_text="Amount of the product.",
    )
    unit = models.CharField(
        max_length=20,
        default="gms",
        blank=True,
        verbose_name="Unit",
        help_text="Unit of measurement (e.g., gms, pcs, kg, nos, etc.)",
    )

    def __str__(self):
        return self.product_name

    def save(self, *args, **kwargs):
        # A line's customer is its invoice's, whoever saves it: the API, the
        # Django admin, undo (H6). update_fields saves leave it to the caller.
        if self.invoice_id and not kwargs.get("update_fields"):
            self.customer_id = self.invoice.customer_id
        super().save(*args, **kwargs)

    @property
    def gst_tax_in_percentage(self):
        # int() truncated the two slabs with a fraction in them: 0.25% printed
        # as "0%" and 1.5% as "1%". Format the resolved percent instead and
        # drop only trailing zeros, so 3 stays "3%" and 0.25 stays "0.25%".
        percent = rate_as_percent(self.gst_tax_rate)
        text = f"{percent:f}".rstrip("0").rstrip(".") or "0"
        return f"{text}%"

    @property
    def amount_without_tax(self):
        return line_taxable(self)

    @classmethod
    def create_line_item_for_invoice(cls, product_name, quantity, rate, invoice_id):
        """One line from the product master, through the shared builder (F1)."""
        from billing.services.line_items import build_line_items, rate_for_product

        invoice = Invoice.objects.select_related("business", "customer").get(id=invoice_id)
        product = Product.objects.filter(name=product_name).last()
        lines, _total = build_line_items(
            invoice,
            [{
                "product_name": product_name,
                "quantity": quantity,
                "rate": rate,
                "hsn_code": product.hsn_code if product else HSN_CODE,
                "gst_tax_rate": rate_for_product(product),
            }],
            source="api",
        )
        line_item = lines[0]
        line_item.save()
        return line_item
    @classmethod
    def get_invoice_summary(cls, invoice_id):
        invoice_summary_data = cls.objects.filter(invoice_id=invoice_id).aggregate(
            total_amount=Coalesce(Sum("amount"), Decimal(0)),
            total_cgst_tax=Sum("cgst"),
            total_sgst_tax=Sum("sgst"),
            total_igst_tax=Sum("igst"),
            total_items=Count("id"),
            total_tax=Sum(F("cgst") + F("sgst") + F("igst")),
            amount_without_tax=Sum(line_taxable_expr()),
        )

        # The bill's own total and round-off: worked out here from the lines,
        # a bill filed at Rs 64,173.32 printed as Rs 64,173 (review of G8, M10).
        round_off, total = Invoice.objects.filter(pk=invoice_id).values_list("round_off", "total_amount").first()
        invoice_summary_data["round_off"] = f"{round_off:+.2f}"
        invoice_summary_data["total_amount"] = total

        return invoice_summary_data


class Product(AbstractBaseModel):
    name = models.CharField(
        max_length=255,
        verbose_name="Product Name",
        help_text="Name of the product",
        unique=True,
    )

    hsn_code = models.CharField(
        max_length=255,
        verbose_name="HSN Code",
        help_text="HSN Code of the product.",
        default=HSN_CODE,
    )

    gst_tax_rate = models.DecimalField(
        max_digits=13,
        # 4 places so 0.25% (0.0025) survives — see LineItem.gst_tax_rate.
        decimal_places=4,
        validators=[
            MinValueValidator(Decimal("0.00")),
            MaxValueValidator(Decimal("1.00")),
        ],
        default=GST_TAX_RATE,
        verbose_name="GST Tax Rate",
        help_text="GST Tax Rate of the product.",
    )

    description = models.TextField(
        blank=True,
        default="",
        help_text="Free-text note shown on the product page.",
    )

    default_unit = models.CharField(
        max_length=20,
        choices=UNIT_CHOICES,
        default=UNIT_GMS,
        verbose_name="Default Unit",
        help_text="Unit a new invoice line starts with when this product is picked.",
    )


class UserPreference(models.Model):
    """Per-user app preferences (default business, invoice defaults, UI
    toggles), stored as one JSON blob so the Settings page roams across
    devices instead of living in one browser's localStorage.

    Shape is owned by the frontend; the API only enforces that it stays a
    reasonably-sized JSON object. Device-local concerns (theme, mobile mode)
    deliberately stay in localStorage.
    """

    user = models.OneToOneField(
        "auth.User", on_delete=models.CASCADE, related_name="preference"
    )
    data = models.JSONField(default=dict, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"preferences<{self.user.username}>"


class AuditLog(models.Model):
    ACTION_CHOICES = [
        ("created", "Created"),
        ("updated", "Updated"),
        ("deleted", "Deleted"),
        ("imported", "Imported"),
        ("printed", "Printed"),
        ("exported", "Exported"),
        ("merged", "Merged"),
    ]
    ENTITY_CHOICES = [
        ("invoice", "Invoice"),
        ("customer", "Customer"),
        ("product", "Product"),
        ("business", "Business"),
        ("itc_ledger", "ECRRS ledger"),
        ("inward_capture", "Phone capture"),
        ("bill_draft", "Saved draft"),
        ("challan", "Delivery challan"),
        ("credit_note", "Credit note"),
    ]

    action = models.CharField(max_length=10, choices=ACTION_CHOICES)
    entity = models.CharField(max_length=20, choices=ENTITY_CHOICES)
    entity_id = models.IntegerField()
    entity_name = models.CharField(max_length=255)
    user = models.ForeignKey(
        "auth.User",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
    )
    details = models.TextField(blank=True, default="")
    changes = models.JSONField(null=True, blank=True)
    snapshot = models.JSONField(null=True, blank=True)  # Full object state before change (for undo)
    timestamp = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ["-timestamp"]
        indexes = [
            models.Index(fields=["entity", "entity_id"]),
            models.Index(fields=["action"]),
        ]

    def __str__(self):
        return f"{self.action} {self.entity} #{self.entity_id}"


class ITCReclaimLedger(AbstractBaseModel):
    """
    Tracks the Electronic Credit Reversal & Reclaimed Statement (ECRRS)
    opening balance per business — i.e., cumulative ITC reversed under
    GSTR-3B Table 4(B)(2) in earlier periods that has not yet been reclaimed
    via 4(D)(1).

    The closing balance is computed live from current-period reversals/reclaims;
    only the *opening* balance lives in the DB (per GSTN portal convention —
    each taxpayer declares their opening once, then the running ledger is
    derived).
    """
    business = models.OneToOneField(
        Business,
        on_delete=models.CASCADE,
        related_name="itc_reclaim_ledger",
        help_text="Business this ledger belongs to.",
    )
    opening_cgst = models.DecimalField(
        max_digits=14, decimal_places=2, default=Decimal("0.00"),
        help_text="Opening reclaimable CGST balance (cumulative 4(B)(2) reversals not yet reclaimed).",
    )
    opening_sgst = models.DecimalField(
        max_digits=14, decimal_places=2, default=Decimal("0.00"),
        help_text="Opening reclaimable SGST balance.",
    )
    opening_igst = models.DecimalField(
        max_digits=14, decimal_places=2, default=Decimal("0.00"),
        help_text="Opening reclaimable IGST balance.",
    )
    opening_as_of = models.DateField(
        null=True, blank=True,
        help_text="Date the opening balance was last set / amended (for audit trail).",
    )

    def __str__(self):
        return f"ITC Ledger — {self.business.name}"


class FiledPeriod(AbstractBaseModel):
    """A month whose GST return has been filed — its invoices are locked.

    Once the CA files GSTR-1/3B for (business, month), the figures on the
    portal are the figures. Any later edit to an invoice in that month makes
    the books silently disagree with the filed return — the exact drift the
    user re-checks Excel to catch. Locking is enforced at the API write
    paths (see billing/period_lock.py); deliberate corrections go through
    an explicit, audit-logged unlock first.
    """

    business = models.ForeignKey(
        Business,
        on_delete=models.CASCADE,
        verbose_name="Business",
        help_text="Business whose return was filed.",
    )
    year = models.IntegerField(help_text="Calendar year of the period (e.g. 2026).")
    month = models.IntegerField(help_text="Calendar month of the period (1-12).")
    note = models.CharField(
        max_length=255, blank=True, default="",
        help_text="Optional filing reference (ARN, date filed, remarks).",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["business", "year", "month"], name="uniq_filed_period"
            )
        ]

    def __str__(self):
        return f"{self.business.name} — {self.month:02d}/{self.year} (filed)"


class InwardCapture(AbstractBaseModel):
    """A supplier bill photographed in the moment, sorted out later.

    Exhibition workflow: snap the bill on the phone in seconds, keep
    selling; the capture waits in an inbox until someone fills in the
    lines on a laptop. Converting attaches the photo to the created
    inward invoice and marks the capture done.
    """

    STATUS_CHOICES = [("new", "New"), ("converted", "Converted")]

    business = models.ForeignKey(
        Business, on_delete=models.SET_NULL, null=True, blank=True,
        help_text="Best guess at the buying firm; confirmed at conversion.",
    )
    image = models.FileField(
        upload_to="inward_captures/%Y/%m/",
        help_text="The photographed supplier bill.",
    )
    supplier_hint = models.CharField(
        max_length=255, blank=True, default="",
        help_text="Optional supplier name jotted at capture time.",
    )
    note = models.CharField(max_length=255, blank=True, default="")
    status = models.CharField(
        max_length=12, choices=STATUS_CHOICES, default="new",
    )
    invoice = models.ForeignKey(
        Invoice, on_delete=models.SET_NULL, null=True, blank=True,
        help_text="The inward invoice this capture became.",
    )

    def __str__(self):
        return f"Capture #{self.pk} ({self.status})"


# ── Documents beside the bills ─────────────────────────────────────────────
# Saved drafts, delivery challans and credit notes live in their own tables,
# never as a new type_of_invoice: every return reader treats an invoice that
# isn't a sale as a purchase (gstr1._months counts its tax as input credit) and
# a restore makes any other type a sale. A challan or a draft is read by its own
# API alone, so it can't reach a total, a return, a report or the CA's Excel.


def financial_year_of(field):
    """The FY (its starting year) of a date column, for a unique constraint."""
    return models.expressions.ExpressionWrapper(
        ExtractYear(field)
        - models.Case(
            models.When(**{f"{field}__month__lt": 4}, then=models.Value(1)),
            default=models.Value(0),
            output_field=IntegerField(),
        ),
        output_field=IntegerField(),
    )


class PartyCopy(models.Model):
    """The party as the document was made out to them, as a bill keeps it (B-27)."""

    party_name = models.CharField(max_length=255, blank=True, default="")
    party_address = models.CharField(max_length=255, blank=True, default="")
    party_gstin = models.CharField(max_length=255, blank=True, default="")
    party_state = models.CharField(max_length=255, blank=True, default="")
    place_of_supply = models.CharField(
        max_length=2, blank=True, default="",
        help_text="2-digit State code where the goods are supplied; blank = the buyer's State.",
    )

    # A document sent to a buyer is a sale's for the tax rules (supply_interstate).
    type_of_invoice = INVOICE_TYPE_OUTWARD
    PARTY_FIELDS = PARTY_FIELDS

    class Meta:
        abstract = True

    def copy_party(self):
        for field, source in self.PARTY_FIELDS.items():
            setattr(self, field, getattr(self.customer, source, "") or "")

    @property
    def party(self):
        return SimpleNamespace(**{source: getattr(self, field) for field, source in self.PARTY_FIELDS.items()})


class DocumentLine(models.Model):
    """A line's goods and money, as a bill's line holds them."""

    product_name = models.CharField(max_length=255)
    hsn_code = models.CharField(max_length=255, blank=True, default="")
    unit = models.CharField(max_length=20, blank=True, default="gms")
    gst_tax_rate = models.DecimalField(max_digits=13, decimal_places=4, default=GST_TAX_RATE)
    quantity = models.DecimalField(max_digits=10, decimal_places=BILLING_DECIMAL_PLACE_PRECISION)
    rate = models.DecimalField(max_digits=12, decimal_places=BILLING_DECIMAL_PLACE_PRECISION)
    cgst = models.DecimalField(max_digits=10, decimal_places=BILLING_DECIMAL_PLACE_PRECISION, default=0)
    sgst = models.DecimalField(max_digits=10, decimal_places=BILLING_DECIMAL_PLACE_PRECISION, default=0)
    igst = models.DecimalField(max_digits=10, decimal_places=BILLING_DECIMAL_PLACE_PRECISION, default=0)
    amount = models.DecimalField(max_digits=12, decimal_places=BILLING_DECIMAL_PLACE_PRECISION)
    position = models.PositiveIntegerField(default=0)

    class Meta:
        abstract = True


class BillDraft(AbstractBaseModel):
    """A new bill saved part-made by the Save draft button, for anyone in the
    shop to finish. Not a bill until someone creates it: no number is taken,
    and nothing but the drafts API reads it."""

    business = models.ForeignKey(Business, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    customer = models.ForeignKey(Customer, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    label = models.CharField(max_length=255, blank=True, default="", help_text="The party's name, for the list.")
    invoice_number = models.CharField(max_length=255, blank=True, default="")
    invoice_date = models.DateField(null=True, blank=True)
    data = models.JSONField(default=dict, help_text="The bill form and its lines, as the form saved them.")
    total = models.DecimalField(max_digits=12, decimal_places=BILLING_DECIMAL_PLACE_PRECISION, default=0,
                                help_text="The form's total, for the list only.")
    created_by = models.ForeignKey("auth.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    updated_by = models.ForeignKey("auth.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    version = models.PositiveIntegerField(default=1, help_text="Raised by each save, so a save over another's is refused.")
    # One intent, one draft (W-9; contract §4): a Save draft sent again with it finds this draft. Every draft has one,
    # the page's or one made at the create, to pass on to the bill made from it. Unique where set.
    intent_key = models.CharField(
        max_length=64, null=True, blank=True, unique=True, editable=False,
        help_text="The page's key for the intent this draft was saved from, or one made for it; a bill made from it "
                  "takes it.",
    )

    class Meta:
        ordering = ["-updated_at", "-id"]

    def __str__(self):
        return f"Draft {self.pk}: {self.label or 'no party yet'}"


class DeliveryChallan(PartyCopy, AbstractBaseModel):
    """Goods sent to a buyer on approval (CGST Rule 55, s.31(7)). Not a sale:
    a piece is billed only when the buyer keeps it, by a bill made from here."""

    business = models.ForeignKey(Business, on_delete=models.PROTECT, related_name="challans")
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="challans")
    challan_number = models.CharField(max_length=64)
    challan_date = models.DateField()
    note = models.CharField(max_length=255, blank=True, default="", help_text="Courier and AWB, or anything else.")
    created_by = models.ForeignKey("auth.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    # One intent, one challan (W-8; contract §4): a create sent again with it finds this challan. Unique where set.
    intent_key = models.CharField(
        max_length=64, null=True, blank=True, unique=True, editable=False,
        help_text="The page's key for the intent this challan was saved from; blank on challans saved without one.",
    )

    class Meta:
        ordering = ["-challan_date", "-id"]
        indexes = [models.Index(fields=["business", "challan_date"])]
        constraints = [
            models.UniqueConstraint(
                models.F("business"), models.F("challan_number"), financial_year_of("challan_date"),
                condition=~models.Q(challan_number=""),
                name="uniq_challan_number_per_business_fy",
            ),
        ]

    def __str__(self):
        return f"Challan {self.challan_number}"

    def save(self, *args, **kwargs):
        if self._state.adding or not self.party_name:
            self.copy_party()
        super().save(*args, **kwargs)


class DeliveryChallanLine(DocumentLine, AbstractBaseModel):
    """A piece on a challan: with the buyer, billed (it has a bill) or back
    (it has a date). Deleting the bill puts it back with the buyer."""

    challan = models.ForeignKey(DeliveryChallan, on_delete=models.CASCADE, related_name="lines")
    invoice = models.ForeignKey(Invoice, on_delete=models.SET_NULL, null=True, blank=True, related_name="challan_lines")
    returned_on = models.DateField(null=True, blank=True)

    class Meta:
        ordering = ["position", "id"]

    @property
    def state(self):
        return "billed" if self.invoice_id else "returned" if self.returned_on else "with_buyer"


class CreditNote(PartyCopy, AbstractBaseModel):
    """Goods that came back after a sale (C-30, CGST Act s.34): filed in
    GSTR-1 in its own month, against the bill it credits."""

    REASON_CHOICES = [("returned", "Goods returned")]

    business = models.ForeignKey(Business, on_delete=models.PROTECT, related_name="credit_notes")
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="credit_notes")
    invoice = models.ForeignKey(Invoice, on_delete=models.PROTECT, related_name="credit_notes")
    # Rule 53(1A): a serial number of at most 16 characters, unique in the FY.
    note_number = models.CharField(max_length=16)
    note_date = models.DateField()
    reason = models.CharField(max_length=20, choices=REASON_CHOICES, default="returned")
    round_off = models.DecimalField(max_digits=12, decimal_places=BILLING_DECIMAL_PLACE_PRECISION, default=0)
    total_amount = models.DecimalField(max_digits=12, decimal_places=BILLING_DECIMAL_PLACE_PRECISION, default=0)
    created_by = models.ForeignKey("auth.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    # One intent, one note (W-3; contract §4): a create sent again with it finds this note. Unique where set.
    intent_key = models.CharField(
        max_length=64, null=True, blank=True, unique=True, editable=False,
        help_text="The page's key for the intent this note was saved from; blank on notes saved without one.",
    )

    class Meta:
        ordering = ["-note_date", "-id"]
        indexes = [models.Index(fields=["business", "note_date"])]
        constraints = [
            models.UniqueConstraint(
                models.F("business"), models.F("note_number"), financial_year_of("note_date"),
                name="uniq_credit_note_number_per_business_fy",
            ),
        ]

    def __str__(self):
        return f"Credit note {self.note_number}"


class CreditNoteLine(DocumentLine, AbstractBaseModel):
    """What came back of one of the bill's lines, with its own copy of the
    goods and the money credited: editing a bill replaces its line rows."""

    note = models.ForeignKey(CreditNote, on_delete=models.CASCADE, related_name="lines")
    source_line_id = models.IntegerField(null=True, blank=True,
                                         help_text="The bill's line when the note was made (not a key).")

    class Meta:
        ordering = ["position", "id"]
