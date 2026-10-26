"""Find (and optionally re-sum) invoice headers whose total isn't their lines' sum.

An invoice's total is the sum of its line amounts and its round-off (B-42):
dashboards read the header, the GSTR tables read the lines. Two paths broke that. Undo of an
"updated" invoice copied a stale total back over changed lines (M9), and a
line-item PATCH could move a line to another invoice, leaving the source's
total behind (H5). Both are fixed; this measures what they left.

Read-only by default. Nothing is written without --apply.

    python manage.py fix_invoice_totals                  # report only
    python manage.py fix_invoice_totals --business 1     # scope to one firm
    python manage.py fix_invoice_totals --apply          # re-sum the headers

Only headers change, to the sum of their lines and their round-off; no line
moves. A sale that carries a round-off is rounded again from its lines, as an
edit of its lines rounds it: the image before this release, if it is ever
rolled back to, edits such a sale's lines and leaves its round-off behind
(re-review of PR 1, N3). A sale with none may be from before round-off, and
keeps its total to the paisa. An invoice
with no lines but a total is listed and never zeroed: which is wrong there,
the header or the missing lines, is for a person to decide.
"""

from decimal import Decimal

from django.core.management.base import BaseCommand
from django.db import transaction
from django.db.models import Count, DecimalField, Exists, F, OuterRef, Subquery, Sum
from django.db.models.functions import Coalesce

from billing.constants import INVOICE_TYPE_OUTWARD
from billing.management.commands._repair import add_scope_arguments, filed_months, invalidate, log_repair, scope
from billing.models import Invoice, LineItem
from billing.tax_rules import rounded_bill


def has_lines():
    return Exists(LineItem.objects.filter(invoice=OuterRef("pk")))


def hold(ids):
    """The listed bills, held until the repair commits."""
    return list(Invoice.objects.nocache().select_for_update().filter(pk__in=ids).values_list("pk", flat=True))


class Command(BaseCommand):
    help = "Report or re-sum invoice totals that disagree with their line items (M9, H5)."

    def add_arguments(self, parser):
        add_scope_arguments(parser, "each total as the sum of its lines")

    def handle(self, *args, **opts):
        line_sum = (LineItem.objects.filter(invoice=OuterRef("pk")).values("invoice")
                    .annotate(s=Sum("amount")).values("s"))
        qs = scope(Invoice.objects.select_related("business"), opts).annotate(
            lines_total=Coalesce(Subquery(line_sum, output_field=DecimalField()), Decimal("0"),
                                 output_field=DecimalField()),
            line_count=Coalesce(Subquery(
                LineItem.objects.filter(invoice=OuterRef("pk")).values("invoice")
                .annotate(c=Count("id")).values("c")), 0),
        ).exclude(total_amount=F("lines_total") + F("round_off")).order_by("invoice_date", "id")
        stale = list(qs)  # compared in SQL: a production book is too big to load whole
        if not stale:
            self.stdout.write(self.style.SUCCESS("No invoice totals disagree with their lines."))
            return

        filed = filed_months()
        fixable = [inv for inv in stale if inv.line_count]
        empty = [inv for inv in stale if not inv.line_count]
        if fixable:
            self.stdout.write(self.style.WARNING(f"\n{len(fixable)} invoice(s) whose total isn't their lines' sum and round-off:\n"))
        for inv in fixable:
            mark = "  FILED" if (inv.business_id, inv.invoice_date.year, inv.invoice_date.month) in filed else ""
            self.stdout.write(
                f"  #{str(inv.invoice_number)[:14]:<14} {inv.invoice_date}  {inv.business.name[:24]:<24} "
                f"header {inv.total_amount}  lines {inv.lines_total}"
                f"{f'  round-off {inv.round_off}' if inv.round_off else ''}{mark}"
            )
        if empty:
            self.stdout.write(self.style.ERROR(
                f"\n{len(empty)} invoice(s) carry a total but no lines. They are listed, not changed:"
            ))
            for inv in empty:
                self.stdout.write(f"  #{str(inv.invoice_number)[:14]:<14} {inv.invoice_date}  header {inv.total_amount}")

        if not opts["apply"]:
            self.stdout.write(self.style.NOTICE("\nDry run. Re-run with --apply to re-sum these headers."))
            return
        rounded = {inv.pk for inv in fixable if inv.type_of_invoice == INVOICE_TYPE_OUTWARD and inv.round_off}
        with transaction.atomic():
            # The rows are held and their lines read as the database has them when it writes, not as they were
            # listed. Each write asks whether a bill still has lines, and one whose lines all went is left as it is:
            # one with no lines is never zeroed. On Postgres a check made with the hold would read the lines as they
            # were before it waited on a lock.
            ids = hold([inv.pk for inv in fixable])
            Invoice.objects.filter(has_lines(), pk__in=ids).exclude(pk__in=rounded).update(
                total_amount=Coalesce(Subquery(line_sum, output_field=DecimalField()), Decimal("0"),
                                      output_field=DecimalField()) + F("round_off")
            )
            # Rounded in Python, as a sale is made: SQLite rounds in floats.
            sums = dict(LineItem.objects.nocache().filter(invoice_id__in=[pk for pk in ids if pk in rounded])
                        .values("invoice_id").annotate(s=Sum("amount")).values_list("invoice_id", "s"))
            sales = [Invoice(pk=pk) for pk in sums]
            for sale in sales:
                sale.round_off, sale.total_amount = rounded_bill(sums[sale.pk])
            Invoice.objects.bulk_update(sales, ["round_off", "total_amount"], batch_size=500)
            # The bills written, for the log: not those held whose lines went.
            written = sorted([*Invoice.objects.nocache().filter(has_lines(), pk__in=ids).exclude(pk__in=rounded)
                              .values_list("pk", flat=True), *sums])
            if written:
                log_repair("fix_invoice_totals", "invoice",
                           f"re-summed {len(written)} invoice total(s), {len(sales)} sale(s) rounded again",
                           invoices=written)
        invalidate(Invoice)
        self.stdout.write(self.style.SUCCESS(
            f"\nRe-summed {len(written)} invoice total(s)"
            f"{f'; {len(sales)} sale(s) carrying a round-off were rounded again' if sales else ''}."))
