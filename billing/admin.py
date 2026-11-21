from django.contrib import admin
from django.contrib.auth.admin import UserAdmin
from django.contrib.auth.models import User
from django.core.exceptions import PermissionDenied
from django.db import router, transaction
from django.utils.safestring import mark_safe
from rest_framework.exceptions import APIException
from simple_history.admin import SimpleHistoryAdmin

from billing.api.documents import bill_locked
from billing.api.password_sessions import end_sessions
from billing.period_lock import assert_period_unlocked


def _words(error):
    detail = error.detail
    return str(detail["detail"]) if isinstance(detail, dict) and "detail" in detail else str(detail)


class PeriodLockAdminMixin:
    """The admin bypassed the filed-period lock entirely — invoice and line
    edits in filed months, and history reverts, all went straight through.
    It went past the bill lock too (N1): a bill with credit notes, or one
    that billed challan pieces, changes here only as it does through the API."""

    # What a locked bill may still change, as the header PATCH lets through
    # (C1, I1). The total and the round-off are the lines': a history Revert
    # brings its version's back, and Invoice.save puts the stored ones over them.
    UNLOCKED_FIELDS = frozenset({"payment_mode", "created_at", "updated_at", "total_amount", "round_off"})

    def _invoice_of(self, obj):
        return obj if obj.__class__.__name__ == "Invoice" else getattr(obj, "invoice", None)

    def _assert(self, obj, action, changes=None):
        """The filed month; then, when `changes(stored)` says the write
        changes an existing bill, the bill lock, under the row lock a credit
        note's create takes first (I4, N3). Each refuses in its own words."""
        inv = self._invoice_of(obj)
        if inv is None:
            return
        try:
            assert_period_unlocked(inv.business_id, inv.invoice_date, action)
            if changes is not None and inv.pk:
                stored = Invoice.objects.select_for_update().filter(pk=inv.pk).first()
                if stored is not None and changes(stored):
                    bill_locked(stored)
        except APIException as e:
            raise PermissionDenied(_words(e)) from e

    def _edits_bill(self, obj, form, change):
        """Whether a save changes its bill: a line added or changed, or any of
        the bill's own fields but its payment mode, against what is stored (a
        history Revert's form holds the version, so its form can't say)."""
        if obj.__class__.__name__ != "Invoice":
            return lambda stored: not change or form is None or form.has_changed()
        if not change:
            return None  # a new bill: nothing is filed against it yet
        return lambda stored: any(getattr(obj, f.attname) != getattr(stored, f.attname)
                                  for f in Invoice._meta.concrete_fields if f.name not in self.UNLOCKED_FIELDS)

    @staticmethod
    def _deletes_lines(obj):
        # A line's delete changes its bill. A bill's own delete is the API's:
        # PROTECT keeps one with notes, and a challan bill's pieces go back with the buyer.
        return None if obj.__class__.__name__ == "Invoice" else (lambda stored: True)

    def save_model(self, request, obj, form, change):
        with transaction.atomic(using=router.db_for_write(self.model)):
            self._assert(obj, "edit" if change else "create", self._edits_bill(obj, form, change))
            super().save_model(request, obj, form, change)

    def delete_model(self, request, obj):
        with transaction.atomic(using=router.db_for_write(self.model)):
            self._assert(obj, "delete", self._deletes_lines(obj))
            super().delete_model(request, obj)

    def delete_queryset(self, request, queryset):
        # "Delete selected": it went past the lock, which only the one-at-a-time delete asked (re-review of G8, N2).
        with transaction.atomic(using=router.db_for_write(self.model)):
            for obj in queryset:
                self._assert(obj, "delete", self._deletes_lines(obj))
            super().delete_queryset(request, queryset)

    def save_formset(self, request, form, formset, change):
        # Its lines inline, any added, changed or deleted: Save sends the formset unchanged too.
        with transaction.atomic(using=router.db_for_write(self.model)):
            self._assert(form.instance, "edit", lambda stored: formset.has_changed())
            super().save_formset(request, form, formset, change)

from billing.models import Business, Customer, Invoice, LineItem

# Saving a new password blacklists the person's refresh tokens (billing.api.password_sessions). Django's password form
# saved in autocommit, so a sweep that failed left the new password set and the sessions going (R4, M1).
admin.site.unregister(User)


@admin.register(User)
class AllOrNothingUserAdmin(UserAdmin):
    def user_change_password(self, request, id, form_url=""):  # noqa: A002 - Django's name, passed by keyword
        # Django's own view, its sensitive_post_parameters included, in one transaction with the sweep.
        with transaction.atomic(using=router.db_for_write(self.model)):
            return super().user_change_password(request, id, form_url)

    def save_model(self, request, obj, form, change):
        super().save_model(request, obj, form, change)
        # The Active box, either way, ends every session the person has, as Deactivate and Activate on the users page do
        # (R4, S6): unticked and ticked again, it brought back the stolen phone the account was turned off for (review
        # "wave", W4). In the change view's transaction, with the save.
        if change and "is_active" in form.changed_data:
            end_sessions(obj)


@admin.register(Business)
class BusinessAdmin(admin.ModelAdmin):
    list_display = ("name", "address", "gst_number")
    list_filter = ("name", "address", "gst_number")
    search_fields = ("name", "address", "gst_number")
    ordering = ("name", "address", "gst_number")


@admin.register(Customer)
class CustomerAdmin(admin.ModelAdmin):
    list_display = ("name", "address", "gst_number", "businesses_linked")
    list_filter = ("name", "address", "gst_number", "businesses")
    search_fields = ("name", "address", "gst_number", "businesses__name")
    ordering = (
        "name",
        "address",
        "gst_number",
    )

    def businesses_linked(self, obj):
        businesses_linked_to_customer = obj.businesses.values_list("name", flat=True)

        html_text = ""
        for business_name in businesses_linked_to_customer:
            html_text += f"<li>{business_name}</li>"

        html_text = f"<ol>{html_text}</ol>" if html_text else "No Businesses linked"

        return mark_safe(html_text)


@admin.register(LineItem)
class LineItemAdmin(PeriodLockAdminMixin, admin.ModelAdmin):
    # The customer is the invoice's (LineItem.save), and a line stays on its
    # invoice (H5): editable here, they made the drift H6 removed.
    readonly_fields = ("customer",)

    def get_readonly_fields(self, request, obj=None):
        return (*super().get_readonly_fields(request, obj), *(("invoice",) if obj else ()))

    # A sale whose lines' money moves here is rounded again (Invoice.rebill; review of G8, S1),
    # in the transaction the bill's row lock is held in (N1): "Delete selected" has none of its own.
    def save_model(self, request, obj, form, change):
        with transaction.atomic(using=router.db_for_write(self.model)):
            before = obj.invoice.lines_total()
            super().save_model(request, obj, form, change)
            obj.invoice.rebill(before)

    def delete_model(self, request, obj):
        with transaction.atomic(using=router.db_for_write(self.model)):
            before = obj.invoice.lines_total()
            super().delete_model(request, obj)
            obj.invoice.rebill(before)

    def delete_queryset(self, request, queryset):
        # "Delete selected" too: each bill a line went from (re-review of G8, N2).
        with transaction.atomic(using=router.db_for_write(self.model)):
            bills = {line.invoice_id: line.invoice for line in queryset.select_related("invoice")}
            before = {pk: bill.lines_total() for pk, bill in bills.items()}
            super().delete_queryset(request, queryset)
            for pk, bill in bills.items():
                bill.rebill(before[pk])

    list_display = (
        "customer",
        "product_name",
        "hsn_code",
        "quantity",
        "rate",
        "cgst",
        "sgst",
        "amount",
    )
    list_filter = (
        "customer",
        "product_name",
        "hsn_code",
        "quantity",
        "rate",
        "cgst",
        "sgst",
        "amount",
    )
    search_fields = (
        "customer",
        "product_name",
        "hsn_code",
        "quantity",
        "rate",
        "cgst",
        "sgst",
        "amount",
    )
    ordering = (
        "customer",
        "product_name",
        "hsn_code",
        "quantity",
        "rate",
        "cgst",
        "sgst",
        "amount",
    )


class LineInline(admin.TabularInline):
    model = LineItem
    extra = 1
    readonly_fields = ("customer",)  # the invoice's (LineItem.save)


@admin.register(Invoice)
class InvoiceAdmin(PeriodLockAdminMixin, SimpleHistoryAdmin):
    list_display = ("invoice_number", "invoice_date", "customer", "business", "total_amount")
    list_filter = ("business", "type_of_invoice", "invoice_date")
    # FK and datetime names here raised FieldError the moment anyone typed in
    # the search box; these are the text lookups that were meant.
    search_fields = ("invoice_number", "customer__name", "business__name")
    ordering = ("-invoice_date", "-id")
    # total_amount is derived from the lines; it was hand-editable here. The
    # round-off is the server's too (B-42).
    readonly_fields = ("created_at", "updated_at", "total_amount", "round_off")
    exclude = ("created_at", "updated_at")
    date_hierarchy = "created_at"
    raw_id_fields = ("customer", "business")
    autocomplete_fields = ("customer", "business")
    fieldsets = (
        ("Invoice", {"fields": ("customer", "business")}),
        (
            "Meta Data",
            {"classes": ("collapse",), "fields": ("created_at", "updated_at")},
        ),
        (
            "Bill Info",
            {
                # invoice_date was missing, so creating an invoice here failed
                # outright on the NOT NULL column.
                "fields": (
                    "invoice_number",
                    "invoice_date",
                    "type_of_invoice",
                    "total_amount",
                    "round_off",
                )
            },
        ),
    )
    inlines = [LineInline]

    def save_formset(self, request, form, formset, change):
        # A sale whose lines' money moves here is rounded again (Invoice.rebill; review of G8, S1).
        before = form.instance.lines_total()
        super().save_formset(request, form, formset, change)
        if formset.model is LineItem:
            form.instance.rebill(before)
