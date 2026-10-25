import contextlib

from django.db.models import Exists, OuterRef, Sum
from django.db.models.functions import ExtractMonth, ExtractYear
from django.db.models.signals import post_delete, post_save
from django.dispatch import receiver

from billing.cache import invalidate
from billing.models import Business, Customer, FiledPeriod, Invoice, LineItem

# Safety net for one-off saves (admin edits, shell fixes). Every bulk path —
# invoice create/update_line_items, inward capture, CSV/AI/GSTR-2A imports —
# uses bulk_create/_raw_delete precisely so these never fire per line; they
# set total_amount themselves from totals they already hold.


def _resync_invoice_total(invoice):
    """Sum in SQL, write with .update() (no Invoice.save() side effects), and
    keep the in-memory instance in step — callers hold references to it and a
    later instance.save() must not write a stale total back."""
    total = (
        LineItem.objects.filter(invoice_id=invoice.id).aggregate(t=Sum("amount"))["t"]
        or 0
    )
    Invoice.objects.filter(id=invoice.id).update(total_amount=total)
    invoice.total_amount = total


@receiver(post_save, sender=LineItem)
def update_invoice_total_on_line_item_save(sender, instance, **kwargs):
    _resync_invoice_total(instance.invoice)


@receiver(post_delete, sender=LineItem)
def update_invoice_total_on_line_item_delete(sender, instance, **kwargs):
    # Cascade delete — the invoice went first.
    with contextlib.suppress(Invoice.DoesNotExist):
        _resync_invoice_total(instance.invoice)


@receiver(post_save, sender=Customer)
def follow_customer_edit(sender, instance, created, raw=False, **kwargs):
    """A customer's edit reaches its bills of months not filed and locked; a
    filed month keeps what it was filed with (B-27, C-23). Then cacheops'
    cached bill queries go: their join to the customer isn't invalidated by
    it, and the portal file filed the old GSTIN for up to an hour (C-02)."""
    if created or raw:
        return
    copy = {field: getattr(instance, source) or "" for field, source in Invoice.PARTY_FIELDS.items()}
    filed = FiledPeriod.objects.filter(business_id=OuterRef("business_id"), year=OuterRef("_year"), month=OuterRef("_month"))
    stale = (
        Invoice.objects.filter(customer=instance).exclude(**copy)
        .annotate(_year=ExtractYear("invoice_date"), _month=ExtractMonth("invoice_date"))
        .filter(~Exists(filed))
    )
    ids = list(stale.values_list("id", flat=True))
    if ids:
        Invoice.objects.filter(id__in=ids).update(**copy)
    invalidate(Invoice, LineItem)


@receiver(post_save, sender=Business)
def drop_bills_cached_with_firm(sender, instance, created, raw=False, **kwargs):
    """A firm's edit reaches the bills cached with it at once (C-02)."""
    if not (created or raw):
        invalidate(Invoice, LineItem)
