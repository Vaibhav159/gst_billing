"""List bills in filed months whose party, as the bill keeps it, isn't what was filed (after migration 0044).

0044 gave each bill its own copy of its party's name, address, GSTIN and State
(B-27), filled from the customers as they were that day, filed months too. A
customer corrected after a month was filed had its new details copied onto
that month's bills, while the return holds the old ones. This lists those
bills from the audit log's customer edits: what a customer had before the
first edit after its month was marked filed is what the return was made with.
An entry from before edits kept their changes is read from its snapshot. A
merge between the filing and 0044 moved a record's bills to the one kept,
whose details 0044 then copied: those bills are listed apart, to check by
hand, as the log keeps no copy of what either record had. It can't see an
edit made in the Django admin, a detail filled in by an import, or a change
between filing a return and marking its month filed, and says so.

Read-only: it changes nothing. Check each bill against the GSTR-1 filed for its
month. The return carries the GSTIN (B2B) and the State (place of supply); a
name or an address differs on the bill only. The copy can't be edited, and a
customer edit doesn't reach a filed month: a difference that matters is
amended in a later month's GSTR-1.

    python manage.py check_filed_parties
    python manage.py check_filed_parties --business 1
"""

from django.core.management.base import BaseCommand
from django.db.migrations.recorder import MigrationRecorder
from django.utils import timezone

from billing import party
from billing.models import AuditLog, FiledPeriod, Invoice
from billing.party import PARTY_FIELDS

LABELS = {"party_name": "Name", "party_address": "Address", "party_gstin": "GSTIN", "party_state": "State"}

# What an all-clear can't speak for (re-review of G8, N4).
UNSEEN = ("It reads the customer edits and merges the app logged. It can't see an edit made in the Django admin, a "
          "detail filled in by an import, or a change between filing a return and marking its month filed. A month "
          "unlocked and locked again counts from its last locking.")


def _as_filed(entries):
    """{customer field: value} as the first of these entries (oldest first) to hold each one had it before."""
    found = {}
    for entry in entries:
        # An entry from before changes were kept holds the whole customer as it was, in its snapshot.
        before = ({k: v["old"] for k, v in entry.changes.items() if isinstance(v, dict) and "old" in v}
                  if entry.changes else entry.snapshot or {})
        for source in PARTY_FIELDS.values():
            if source in before and source not in found:
                found[source] = before[source] or ""
    return found


def _differs(field, filed, kept):
    filed, kept = (filed or "").strip(), (kept or "").strip()
    return filed != kept and not party.is_same(field, filed, kept)


class Command(BaseCommand):
    help = "Report bills in filed months whose party differs from what was filed (migration 0044; read-only)."

    def add_arguments(self, parser):
        parser.add_argument("--business", type=int, default=None, help="Limit to one business id.")

    def handle(self, *args, **opts):
        periods = FiledPeriod.objects.select_related("business").order_by("business_id", "year", "month")
        if opts["business"]:
            periods = periods.filter(business_id=opts["business"])
        # A merge before 0044 moved a record's bills to the one kept, whose details 0044 then copied onto them; a
        # merge since moves no bill's party (D-04).
        copied = (MigrationRecorder.Migration.objects.filter(app="billing", name="0044_invoice_party")
                  .values_list("applied", flat=True).first())
        listed, merged = [], []
        for period in periods:
            bills = list(Invoice.objects.nocache().filter(
                business_id=period.business_id, invoice_date__year=period.year, invoice_date__month=period.month,
            ).order_by("invoice_date", "id"))
            customers = {bill.customer_id for bill in bills}
            edits, merges = {}, {}
            for entry in AuditLog.objects.filter(
                entity="customer", action__in=("updated", "merged"), entity_id__in=customers,
                timestamp__gt=period.created_at,
            ).order_by("timestamp", "id"):
                if entry.action == "updated":
                    edits.setdefault(entry.entity_id, []).append(entry)
                elif copied is None or entry.timestamp < copied:
                    merges.setdefault(entry.entity_id, entry)
            as_filed = {customer: _as_filed(entries) for customer, entries in edits.items()}
            for bill in bills:
                filed = as_filed.get(bill.customer_id, {})
                found = [(field, filed[source], getattr(bill, field)) for field, source in PARTY_FIELDS.items()
                         if source in filed and _differs(field, filed[source], getattr(bill, field))]
                if found:
                    listed.append((period, bill, found))
                elif bill.customer_id in merges:
                    merged.append((period, bill, merges[bill.customer_id]))

        if listed:
            self.stdout.write(self.style.WARNING(
                f"{len(listed)} bill(s) in filed months whose party isn't what its customer had when the month was "
                "marked filed. Check each against the GSTR-1 filed for its month:\n"))
            for period, bill, found in listed:
                self._bill(period, bill)
                for field, filed, kept in found:
                    self.stdout.write(f"      {LABELS[field]}: filed with {filed or '(blank)'}, the bill has {kept or '(blank)'}")
        if merged:
            self.stdout.write(self.style.WARNING(
                f"\n{len(merged)} bill(s) in filed months whose customer took in another record after the month was "
                "marked filed, before 0044 copied its details onto them. They may carry the kept record's GSTIN and "
                "State, not those filed, and the log keeps no copy of either: check by hand.\n"))
            for period, bill, entry in merged:
                self._bill(period, bill)
                self.stdout.write(f"      {entry.details} on {timezone.localtime(entry.timestamp):%d %b %Y}")
        if not listed and not merged:
            self.stdout.write(self.style.SUCCESS(
                "No bill in a filed month has a party other than its customer had when the month was marked filed."))
        self.stdout.write(self.style.NOTICE(
            f"\n{UNSEEN} Read-only: nothing was changed. The return carries the GSTIN (B2B) and the State (place of "
            "supply); a name or an address differs on the bill only. Amend a difference that matters in a later "
            "month's GSTR-1."))

    def _bill(self, period, bill):
        marked = timezone.localtime(period.created_at).strftime("%d %b %Y")
        self.stdout.write(f"  #{str(bill.invoice_number)[:14]:<14} {bill.invoice_date}  {period.business.name[:24]:<24} "
                          f"{bill.invoice_date:%B %Y} (marked filed {marked})")
