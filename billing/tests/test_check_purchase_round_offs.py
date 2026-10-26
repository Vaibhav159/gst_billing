"""check_purchase_round_offs: purchases whose round-off is more than rounding or TCS (review of PR 1).

The GSTR-2A import keeps one lot a bill, so a bill of two GST rates came in as
its first rate's taxable value and tax, the rest of its value beside them. Since
0046 that rest is the bill's round-off ("Other charges"), and the other rate's
input credit was never recorded. FY 2025-26's credit closes on 30 November 2026.
"""

from decimal import Decimal as D
from io import StringIO

from django.core.management import call_command

from billing.models import Customer, FiledPeriod, Invoice, LineItem
from billing.tests.test_base import BaseAPITestCase


class CheckPurchaseRoundOffsTest(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.supplier = Customer.objects.create(workspace_id=1, name="JAIPUR BULLION", gst_number="22BBBBB0000B1Z5",
                                                state_name="MAHARASHTRA")

    def _bill(self, number, day, lot, round_off, kind="inward"):
        inv = Invoice.objects.create(workspace_id=1, business=self.business, customer=self.supplier,
                                     invoice_number=number, invoice_date=day, type_of_invoice=kind,
                                     total_amount=D("0"))
        tax = (D(lot) * D("0.03")).quantize(D("0.01"))
        LineItem.objects.create(workspace_id=1, invoice=inv, customer=self.supplier, product_name="GSTR-2A import",
                                hsn_code="", gst_tax_rate=D("0.03"), quantity=D("1"), rate=D(lot), cgst=tax / 2,
                                sgst=tax / 2, igst=D("0"), amount=D(lot) + tax, unit="lot")
        Invoice.objects.filter(pk=inv.pk).update(round_off=D(round_off), total_amount=D(lot) + tax + D(round_off))
        return inv

    def _report(self, *args):
        out = StringIO()
        call_command("check_purchase_round_offs", *args, stdout=out)
        return out.getvalue()

    def test_a_two_rate_bills_other_rate_is_listed_with_its_credits_last_day(self):
        # A Rs 1,00,000 rate at 3% kept; the 18% row's Rs 17,000 beside it.
        self._bill("J-2RATE", "2025-12-10", "100000", "17000")
        out = self._report()
        self.assertIn("J-2RATE", out)
        self.assertIn("+17000.00", out)
        self.assertIn("credit closes 30 Nov 2026", out)
        # Keying the missing rate onto the bill kept the round-off that holds its value: the bill doubled it (re-review
        # of PR 1, N2). The month's GSTR-2A file, imported again, gives it its rates (PR 2); entered again from Inward
        # Bills, one line a rate, it keeps none.
        self.assertIn("import its month's GSTR-2A file again (import_gstr2a --apply): it adds the rates left out", out)
        self.assertIn("Or delete it and enter it again on Inward Bills, one line for each GST rate", out)
        # Entered again, a TCS or another charge would be dropped from the bill's total (re-review of PR 1, R3-2).
        self.assertIn("If the extra on the supplier's bill is TCS or another charge, not a second GST rate, leave the "
                      "bill as it is.", out)

    def test_a_round_off_just_past_one_percent_is_listed(self):
        # Rs 2,000 on a Rs 1,03,000 bill: past 1%, which a TCS at 0.1% never comes near.
        self._bill("J-PAST", "2025-12-10", "100000", "2000")
        self.assertIn("J-PAST", self._report())

    def test_a_small_second_rate_is_listed(self):
        # Rs 500 on a Rs 1,03,000 bill, under 1% of it: only a TCS (0.1%) or a rupee's rounding is let pass
        # (re-review of PR 1, N4).
        self._bill("J-SMALL", "2025-12-10", "100000", "500")
        self.assertIn("J-SMALL", self._report())

    def test_rounding_and_tcs_are_not_listed(self):
        self._bill("J-ROUND", "2025-12-10", "623456.78", "-0.48")
        self._bill("J-TCS", "2025-12-10", "623456.78", "641.68")  # 0.1% of the bill
        self.assertIn("No purchase has a round-off past", self._report())

    def test_a_tcs_on_the_taxable_value_is_not_listed(self):
        # Some suppliers charged the 0.1% on the taxable value alone: 100 of the reviewer's 104 seeded TCS bills were
        # listed (re-review of PR 1, R3-2).
        self._bill("J-TCS-TV", "2025-12-10", "623456.78", "623.46")
        self.assertIn("No purchase has a round-off past", self._report())

    def test_a_sale_is_not_a_purchase(self):
        self._bill("S-1", "2025-12-10", "100000", "17000", kind="outward")
        self.assertIn("No purchase has a round-off past", self._report())

    def test_a_filed_month_is_marked(self):
        self._bill("J-FILED", "2025-12-10", "100000", "17000")
        FiledPeriod.objects.create(business=self.business, year=2025, month=12)
        self.assertIn("FILED", self._report())

    def test_another_firm_is_left_out_when_asked(self):
        self._bill("J-2RATE", "2025-12-10", "100000", "17000")
        self.assertNotIn("J-2RATE", self._report("--business", str(self.business.pk + 1)))
