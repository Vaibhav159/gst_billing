import contextlib

from django.db.models import Sum
from django.db.models.signals import post_delete, post_save, pre_delete, pre_save
from django.dispatch import receiver

from billing import party
from billing.cache import invalidate
from billing.models import Business, Customer, Invoice, InwardCapture, LineItem

# Safety net for one-off saves (admin edits, shell fixes). Every bulk path —
# invoice create/update_line_items, inward capture, CSV/AI/GSTR-2A imports —
# uses bulk_create/_raw_delete precisely so these never fire per line; they
# set total_amount themselves from totals they already hold.


def _resync_invoice_total(invoice):
    """Sum in SQL, write with .update() (no Invoice.save() side effects), and
    keep the in-memory instance in step — callers hold references to it and a
    later instance.save() must not write a stale total back."""
    # The lines and the round-off kept (B-42): a line saved on its own doesn't
    # round the bill again, nor does an undo bringing its lines back.
    # Past cacheops, and dropping it after: it never sees update(), so the
    # bill's cached reads kept the old total, and a second line edit within
    # their 30 minutes the old round-off (review of PR 1, M1).
    round_off = Invoice.objects.nocache().filter(id=invoice.id).values_list("round_off", flat=True).first() or 0
    total = (
        LineItem.objects.nocache().filter(invoice_id=invoice.id).aggregate(t=Sum("amount"))["t"]
        or 0
    ) + round_off
    Invoice.objects.filter(id=invoice.id).update(total_amount=total)
    invoice.total_amount = total
    invalidate(Invoice)


@receiver(pre_delete, sender=Invoice)
def free_capture(sender, instance, **kwargs):
    """A purchase made from a phone capture, deleted or undone: its photo goes
    back to the inbox. The link was set null and the capture stayed
    "converted", seen nowhere (review of G7)."""
    InwardCapture.objects.filter(invoice=instance).update(status="new", invoice=None)


@receiver(post_save, sender=LineItem)
def update_invoice_total_on_line_item_save(sender, instance, **kwargs):
    _resync_invoice_total(instance.invoice)


@receiver(post_delete, sender=LineItem)
def update_invoice_total_on_line_item_delete(sender, instance, **kwargs):
    # Cascade delete — the invoice went first.
    with contextlib.suppress(Invoice.DoesNotExist):
        _resync_invoice_total(instance.invoice)


@receiver(pre_save, sender=Customer)
def remember_customer(sender, instance, raw=False, **kwargs):
    """The details as stored before this save, past cacheops: an edit reaches
    bills field by field, old value to new (review of D-04)."""
    if raw or not instance.pk:
        return
    instance._party_before = Customer.objects.nocache().filter(pk=instance.pk).values(*party.PARTY_FIELDS.values()).first()


@receiver(post_save, sender=Customer)
def follow_customer_edit(sender, instance, created, raw=False, **kwargs):
    """A customer's edit reaches its bills of months not filed and locked,
    where they still carry the old value; a filed month keeps what it was
    filed with (B-27, C-23). A fill-in reaches them by itself; a real change
    only when the form says it was a mistake (billing.party). Then cacheops'
    cached bill queries go: their join to the customer isn't invalidated by
    it, and the portal file filed the old GSTIN for up to an hour (C-02)."""
    before = getattr(instance, "_party_before", None)
    reach, instance._reach_bills = getattr(instance, "_reach_bills", None), None
    if created or raw or before is None:
        return
    found = party.changes(before, instance)
    if not found:
        return
    if getattr(instance, "_leave_bills", False):
        # An undo: it puts back exactly the bills its edit reached
        # (party.undo_reach). As a fill-in, a GSTIN typed back reached a sale
        # made since without one (review of B-27).
        instance._leave_bills = False
        invalidate(Invoice, LineItem)
        return
    bills = party.open_bills(instance)
    reached = {}
    for field, (old, new) in found.items():
        # A fill-in, or the same detail written another way, reaches them
        # whatever the answer: "a change from now on", meaning a new address,
        # stopped a GSTIN put right in the same save (review of B-27).
        if reach is not True and not party.needs_no_asking(field, old, new):
            continue
        ids = list(bills.filter(**{field: old}).values_list("id", flat=True))
        if ids:
            Invoice.objects.filter(id__in=ids).update(**{field: new})
            reached[field] = ids
    # For the edit's audit entry: its undo puts back exactly these.
    instance._reached_bills = reached
    invalidate(Invoice, LineItem)


@receiver(post_save, sender=Business)
def drop_bills_cached_with_firm(sender, instance, created, raw=False, **kwargs):
    """A firm's edit reaches the bills cached with it at once (C-02)."""
    if not (created or raw):
        invalidate(Invoice, LineItem)
