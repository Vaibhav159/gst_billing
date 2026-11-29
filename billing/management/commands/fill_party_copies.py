"""Give each bill with no copy of its party one, from its customer as they are now (B-27).

Every bill keeps its party's name, address, GSTIN and State (migration 0044),
and the returns and prints read that copy. A bill saved by the image before
this release, if it is ever rolled back to, has none: such a dealer's sale
files as B2C, and its print names no buyer. Run this after coming forward again
(review of PR 1, I2). A party always has a name, so a bill with a blank one has
no copy.

With --customer and --field, it does what one edit made while rolled back
would have done in this release: that customer's bills in months not filed
that still carry the detail's old value (--was, blank unless given) take the
customer's value now, as the customer form gives it them for a fill-in, or for
a change answered "it was a mistake". A customer edited while rolled back
reaches no bill, and the form can't always carry the edit there now: it saves
a GSTIN "NA" as blank and refuses a State it can't read (re-review of PR 1,
R3-1). A bill that carries another value, one a merge moved or an earlier
"from now on" kept, is left as the edit's own rule leaves it (round 4). A
filed month keeps what it was filed with.

Report-only by default. Nothing is written without --apply.

    python manage.py fill_party_copies
    python manage.py fill_party_copies --apply
    python manage.py fill_party_copies --customer 42 --field gstin --was NA [--apply]
"""

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.db.models import OuterRef, Subquery, Value
from django.db.models.functions import Coalesce

from billing.management.commands._repair import filed_months, invalidate, log_repair
from billing.models import Customer, Invoice
from billing.party import NAMES, PARTY_FIELDS, open_bills

# --field's names for the bill's copied details.
DETAILS = {"name": "party_name", "address": "party_address", "gstin": "party_gstin", "state": "party_state"}


def shown(value):
    return value or "(blank)"


class Command(BaseCommand):
    help = ("Report or fill the bills that hold no copy of their party, or one customer's old detail, after a rollback "
            "to the image before 0044.")

    def add_arguments(self, parser):
        parser.add_argument("--apply", action="store_true", help="Copy each customer's details onto its bills with none.")
        parser.add_argument("--customer", type=int, default=None,
                            help="Instead: give this customer's bills in months not filed that still carry --was "
                                 "the customer's --field as it is now.")
        parser.add_argument("--field", choices=sorted(DETAILS), default=None, help="The detail, with --customer.")
        parser.add_argument("--was", default=None, help="The old value the bills still carry (blank unless given).")

    def handle(self, *args, **opts):
        if opts["customer"] is not None:
            if opts["field"] is None:
                raise CommandError("Name the detail to give the bills with --field (name, address, gstin or state).")
            return self._one_customer(opts["customer"], DETAILS[opts["field"]], opts["was"] or "", opts["apply"])
        if opts["field"] is not None or opts["was"] is not None:
            raise CommandError("--field and --was go with --customer.")
        bare = list(Invoice.objects.nocache().filter(party_name="").select_related("business", "customer")
                    .order_by("invoice_date", "id"))
        if not bare:
            self.stdout.write(self.style.SUCCESS("Every bill holds its party's details."))
            return
        filed = filed_months()
        self.stdout.write(self.style.WARNING(f"{len(bare)} bill(s) hold no copy of their party:\n"))
        for inv in bare:
            mark = "  FILED" if (inv.business_id, inv.invoice_date.year, inv.invoice_date.month) in filed else ""
            self.stdout.write(f"  #{str(inv.invoice_number)[:14]:<14} {inv.invoice_date}  {inv.business.name[:24]:<24} "
                              f"{inv.customer.name[:24]}{mark}")
        if not opts["apply"]:
            self.stdout.write(self.style.NOTICE(
                "\nDry run. Re-run with --apply to copy each customer's details, as they are now, onto these bills."))
            return
        copy = {
            field: Coalesce(Subquery(Customer.objects.filter(pk=OuterRef("customer_id")).values(source)[:1]), Value(""))
            for field, source in PARTY_FIELDS.items()
        }
        with transaction.atomic():
            Invoice.objects.filter(pk__in=[inv.pk for inv in bare]).update(**copy)
            log_repair("fill_party_copies", "invoice", f"gave {len(bare)} bill(s) their party's details",
                       invoices=[inv.pk for inv in bare])
        invalidate(Invoice)  # update() sends no signal
        self.stdout.write(self.style.SUCCESS(f"\nFilled {len(bare)} bill(s)."))

    def _one_customer(self, pk, field, was, apply):
        customer = Customer.objects.nocache().filter(pk=pk).first()
        if customer is None:
            raise CommandError(f"No customer with id {pk}.")
        detail, now = NAMES[field], getattr(customer, PARTY_FIELDS[field]) or ""
        if now == was:
            self.stdout.write(self.style.SUCCESS(
                f"{customer.name}'s {detail} is {shown(now)}: there is nothing to give the bills."))
            return
        bills = list(open_bills(customer).filter(**{field: was}).order_by("invoice_date", "id"))
        if not bills:
            self.stdout.write(self.style.SUCCESS(
                f"No bill of {customer.name} in a month not filed carries {detail} {shown(was)}."))
            return
        self.stdout.write(self.style.WARNING(
            f"{len(bills)} bill(s) of {customer.name} in months not filed carry {detail} {shown(was)}:\n"))
        for inv in bills:
            self.stdout.write(f"  #{str(inv.invoice_number)[:14]:<14} {inv.invoice_date}  {detail} {shown(was)} → {shown(now)}")
        if not apply:
            self.stdout.write(self.style.NOTICE(
                f"\nDry run. Re-run with --apply to give these bills {customer.name}'s {detail} as it is now."))
            return
        with transaction.atomic():
            Invoice.objects.filter(pk__in=[inv.pk for inv in bills]).update(**{field: now})
            log_repair("fill_party_copies", "invoice",
                       f"gave {len(bills)} bill(s) of {customer.name} its {detail} as it is now, for {shown(was)}",
                       invoices=[inv.pk for inv in bills])
        invalidate(Invoice)  # update() sends no signal
        self.stdout.write(self.style.SUCCESS(f"\nGave {len(bills)} bill(s) {customer.name}'s {detail} as it is now."))
