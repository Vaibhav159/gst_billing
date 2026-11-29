"""Find (and optionally repair) line items filed under the wrong GST head.

Interstate sales created through the V2 invoice form were saved as CGST+SGST
because the form's business/customer lookup compared a number id against a
string id and silently failed, so the auto-IGST switch never fired. The grand
total was always right, which is why nothing looked wrong on screen — but
GSTR-1 and GSTR-3B report the wrong heads and the buyer's ITC won't match.

Read-only by default. Nothing is written without --apply.

    python manage.py fix_tax_heads                      # report only
    python manage.py fix_tax_heads --business 1         # scope to one firm
    python manage.py fix_tax_heads --from 2026-04-01    # scope to an FY
    python manage.py fix_tax_heads --apply              # write the fix
    python manage.py fix_tax_heads --apply --include-filed   # filed months too

The repair preserves each line's total tax and its amount — only the column
changes — so invoice totals never move. A line in a filed month is marked
FILED and left as filed unless --include-filed is given: its heads are in a
return already, and a GSTIN corrected after filing reaches a filed bill's
copy through 0044 (review of PR 1, I1).
"""

from decimal import Decimal

from django.core.management.base import BaseCommand
from django.db import transaction

from billing.management.commands._repair import filed_months, fresh_lines, invalidate, log_repair
from billing.models import Invoice, LineItem
from billing.tax_rules import normalize_tax_heads, place_unsettled, supply_interstate


class Command(BaseCommand):
    help = "Report or repair line items whose CGST/SGST/IGST split contradicts the supply direction."

    def add_arguments(self, parser):
        parser.add_argument("--apply", action="store_true",
                            help="Write the corrected heads. Without this, reports only.")
        parser.add_argument("--business", type=int, default=None, help="Limit to one business id.")
        parser.add_argument("--from", dest="date_from", default=None, help="Invoice date >= YYYY-MM-DD.")
        parser.add_argument("--to", dest="date_to", default=None, help="Invoice date <= YYYY-MM-DD.")
        parser.add_argument("--include-filed", action="store_true",
                            help="With --apply, re-file lines in filed months too. Without it they are left as filed.")

    def handle(self, *args, **opts):
        # Past cacheops, as every repair reads (_repair.scope).
        qs = Invoice.objects.nocache().select_related("business", "customer").prefetch_related(fresh_lines())
        if opts["business"]:
            qs = qs.filter(business_id=opts["business"])
        if opts["date_from"]:
            qs = qs.filter(invoice_date__gte=opts["date_from"])
        if opts["date_to"]:
            qs = qs.filter(invoice_date__lte=opts["date_to"])

        wrong, unsure = [], []
        for inv in qs:
            # The sale's own place of supply when it records one (B-05).
            interstate = supply_interstate(inv)
            # A walk-in from another State with no place recorded: the bill can't say. Listed to check, never moved.
            open_question = place_unsettled(inv)
            for li in inv.lineitem_set.all():
                total = (li.cgst or 0) + (li.sgst or 0) + (li.igst or 0)
                if total == 0:
                    continue
                filed_interstate = (li.igst or 0) > 0 and (li.cgst or 0) == 0 and (li.sgst or 0) == 0
                if filed_interstate != interstate:
                    (unsure if open_question else wrong).append((inv, li, interstate, Decimal(total)))

        if unsure:
            self.stdout.write(self.style.WARNING(
                f"{len(unsure)} line item(s) the bill can't tell about: CGST + SGST to a buyer from another State, with "
                "no place of supply recorded. Right if they bought at the counter, IGST if the goods were sent to them. "
                "Set the place of supply on the bill; its tax follows. Never changed here:\n"))
            for inv, _li, _interstate, total in unsure:
                self.stdout.write(f"  #{inv.invoice_number:<18} {inv.invoice_date}  {inv.party_name[:24]:<24} "
                                  f"{(inv.party_state or '--')[:16]:<16} tax {total:>10}")
            self.stdout.write("")

        if not wrong:
            self.stdout.write(self.style.SUCCESS("No mis-filed tax heads found."))
            return

        self.stdout.write(
            self.style.WARNING(f"{len(wrong)} line item(s) filed under the wrong head:\n")
        )
        filed = filed_months()

        def in_filed(inv):
            return (inv.business_id, inv.invoice_date.year, inv.invoice_date.month) in filed

        seen_invoices = set()
        for inv, li, interstate, total in wrong:
            seen_invoices.add(inv.id)
            should = "IGST" if interstate else "CGST+SGST"
            now = "IGST" if (li.igst or 0) > 0 else "CGST+SGST"
            # The State the bill decides by: its own copy, not the record as it is now (review of PR 1, M4).
            self.stdout.write(
                f"  #{inv.invoice_number:<18} {inv.business.gst_number[:2]}→"
                f"{(inv.party_gstin or '--')[:2]}  {inv.invoice_date}  "
                f"{li.product_name[:22]:<22} tax {total:>10}  filed {now:<9} should be {should}"
                + ("  FILED" if in_filed(inv) else "")
            )

        self.stdout.write(
            f"\n{len(wrong)} line item(s) across {len(seen_invoices)} invoice(s). "
            "Totals will not change — only which column the tax sits in."
        )

        if not opts["apply"]:
            self.stdout.write(self.style.NOTICE("\nDry run. Re-run with --apply to write these changes."))
            return

        if not opts["include_filed"]:
            held = [entry for entry in wrong if in_filed(entry[0])]
            wrong = [entry for entry in wrong if not in_filed(entry[0])]
            if held:
                self.stdout.write(self.style.WARNING(
                    f"\n{len(held)} line item(s) in filed months left as filed: amend them in a later month's "
                    "GSTR-1, or add --include-filed."))
            if not wrong:
                return
        with transaction.atomic():
            for _inv, li, interstate, _total in wrong:
                li.cgst, li.sgst, li.igst = normalize_tax_heads(
                    li.cgst, li.sgst, li.igst, interstate
                )
                LineItem.objects.filter(pk=li.pk).update(
                    cgst=li.cgst, sgst=li.sgst, igst=li.igst
                )
            log_repair("fix_tax_heads", "invoice", f"re-filed {len(wrong)} line(s) under the head for their direction",
                       lines=[li.pk for _inv, li, _inter, _total in wrong])
        invalidate(LineItem)  # update() sends no signal: the app served the old heads for 30 minutes
        self.stdout.write(self.style.SUCCESS(f"\nRepaired {len(wrong)} line item(s)."))
