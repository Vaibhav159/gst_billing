"""List purchases whose round-off is neither a rupee's rounding nor a 0.1% TCS.

The GSTR-2A import keeps one lot a bill: a bill of two GST rates came in as
its first rate's taxable value and tax, and the rest of its value beside them.
Since migration 0046 that rest is the bill's round-off, shown as "Other
charges", and the other rate's input tax credit was never recorded (review of
PR 1). A rupee's rounding, or the supplier's TCS at 0.1% of the bill or of
its taxable value, is let pass; anything else is listed, however small
(re-review, N4). A TCS on another base, only the part past Rs 50 lakh say, is
listed too: such a bill, or one whose extra is another charge rather than a
second GST rate, is left as it is (re-review, R3-2).

Read-only: it changes nothing. A listed bill is put right before its year's
credit closes, 30 November after the year ends (Sec 16(4)), so FY 2025-26's
on 30 November 2026: by importing its month's GSTR-2A file again, which now
gives a bill the rates an earlier import left out (PR 2), or by deleting it
and entering it again on Inward Bills, one line for each GST rate. A line
keyed onto the bill as it stands would count the other rate twice, as its
round-off still holds that value (re-review, N2). A filed month is unlocked
first.

    python manage.py check_purchase_round_offs
    python manage.py check_purchase_round_offs --business 1 --from 2025-04-01
"""

from datetime import date
from decimal import Decimal

from django.core.management.base import BaseCommand
from django.db.models import DecimalField, F, OuterRef, Subquery, Sum
from django.db.models.functions import Coalesce

from billing.constants import INVOICE_TYPE_INWARD
from billing.management.commands._repair import filed_months, scope
from billing.models import Invoice, LineItem


def tcs(round_off, base):
    """Whether a round-off is the supplier's TCS at 0.1% of `base`, to the rupee."""
    return abs(round_off - base / 1000) <= 1


def credit_closes(day):
    """The last day a bill's input credit can be claimed: 30 November after its year (Sec 16(4))."""
    return date((day.year if day.month >= 4 else day.year - 1) + 1, 11, 30)


class Command(BaseCommand):
    help = "Report purchases whose round-off is neither rounding nor a 0.1% TCS: a GSTR-2A bill's other rates (read-only)."

    def add_arguments(self, parser):
        parser.add_argument("--business", type=int, default=None, help="Limit to one business id.")
        parser.add_argument("--from", dest="date_from", default=None, help="Bill date >= YYYY-MM-DD.")
        parser.add_argument("--to", dest="date_to", default=None, help="Bill date <= YYYY-MM-DD.")

    def handle(self, *args, **opts):
        tax = (LineItem.objects.filter(invoice=OuterRef("pk")).values("invoice")
               .annotate(t=Sum(F("cgst") + F("sgst") + F("igst"))).values("t"))
        bills = list(
            scope(Invoice.objects.select_related("business", "customer"), opts)
            .filter(type_of_invoice=INVOICE_TYPE_INWARD)
            .exclude(round_off=0)
            .annotate(lines=F("total_amount") - F("round_off"),
                      tax=Coalesce(Subquery(tax, output_field=DecimalField()), Decimal("0"), output_field=DecimalField()))
            .order_by("invoice_date", "id")
        )
        # The lines' taxable value is their amounts less their tax: a 2A lot's is its rate.
        past = [bill for bill in bills if abs(bill.round_off) > 1 and not tcs(bill.round_off, bill.lines)
                and not tcs(bill.round_off, bill.lines - bill.tax)]
        if not past:
            self.stdout.write(self.style.SUCCESS(
                "No purchase has a round-off past a rupee's rounding, other than a 0.1% TCS."))
            return
        filed = filed_months()
        self.stdout.write(self.style.WARNING(
            f"{len(past)} purchase(s) whose round-off is neither a rupee's rounding nor a 0.1% TCS. A GSTR-2A bill of "
            "more than one GST rate keeps its other rates' value here, and their input credit isn't recorded. Before "
            "its credit closes, import its month's GSTR-2A file again (import_gstr2a --apply): it adds the rates left "
            "out. Or delete it and enter it again on Inward Bills, one line for each GST rate. Unlock a filed month "
            "first. A line added to the bill as it stands would count that value twice. If the extra on the "
            "supplier's bill is TCS or another charge, not a second GST rate, leave the bill as it is.\n"))
        for bill in past:
            mark = "  FILED" if (bill.business_id, bill.invoice_date.year, bill.invoice_date.month) in filed else ""
            self.stdout.write(
                f"  #{str(bill.invoice_number)[:14]:<14} {bill.invoice_date}  {bill.business.name[:20]:<20} "
                f"{bill.customer.name[:20]:<20} lines {bill.lines:.2f}  round-off {bill.round_off:+.2f}  "
                f"credit closes {credit_closes(bill.invoice_date):%d %b %Y}{mark}"
            )
        self.stdout.write(self.style.NOTICE("\nRead-only: nothing was changed."))
