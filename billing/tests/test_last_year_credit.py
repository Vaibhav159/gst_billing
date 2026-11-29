"""Filing readiness reminds, from 1 October to 30 November, of last year's purchases carrying GST in months not
marked filed: their input credit closes on 30 November (Sec 16(4)). Asked for on 26 Oct 2026, mockup approved.

The readiness checks looked at the period on screen only, so a September purchase whose credit was never claimed
went unmentioned until it was lost (review of G4).
"""

from datetime import date
from decimal import Decimal as D
from unittest import mock

from django.urls import reverse

from billing.models import Business, Customer, FiledPeriod, Invoice, LineItem
from billing.services.gstr1 import last_year_credit
from billing.tests.test_base import BaseAPITestCase

OCTOBER = date(2026, 10, 26)


class LastYearCreditTest(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.supplier = Customer.objects.create(workspace_id=1, name="JAIPUR BULLION", gst_number="22BBBBB0000B1Z5",
                                                state_name="CHHATTISGARH")
        self.other_firm = Business.objects.create(name="OTHER FIRM", gst_number="22CCCCC0000C1Z5", state_name="CHHATTISGARH")

    def _bill(self, number, day, kind="inward", tax="150", business=None):
        inv = Invoice.objects.create(workspace_id=1, business=business or self.business, customer=self.supplier,
                                     invoice_number=number, invoice_date=day, type_of_invoice=kind, total_amount=D("10300"))
        LineItem.objects.create(workspace_id=1, invoice=inv, customer=self.supplier, product_name="Gold Bar",
                                hsn_code="710813", gst_tax_rate=D("0.03"), quantity=D("1"), rate=D("10000"),
                                cgst=D(tax), sgst=D(tax), igst=D("0"), amount=D("10000") + 2 * D(tax), unit="gms")
        return inv

    def test_it_counts_last_years_taxed_purchases_in_months_not_marked_filed(self):
        self._bill("P-MAY", "2025-05-10")
        self._bill("P-FEB", "2026-02-10")
        self._bill("P-JUN", "2025-06-10")
        FiledPeriod.objects.create(business=self.business, year=2025, month=6)  # marked filed: taken as claimed
        self._bill("P-APR26", "2026-04-10")  # this year's
        self._bill("P-MAR25", "2025-03-10")  # the year before's: its credit closed on 30 Nov 2025
        self._bill("S-MAY", "2025-05-10", kind="outward")
        self._bill("P-NOTAX", "2025-05-12", tax="0")
        self._bill("P-OTHER", "2025-05-10", business=self.other_firm)
        self.assertEqual(last_year_credit(self.business.pk, OCTOBER), {"fy": "2025-26", "closes": "2026-11-30", "purchases": 2})
        # Across firms, each firm's own filed months.
        self.assertEqual(last_year_credit(None, OCTOBER)["purchases"], 3)

    def test_a_purchase_carrying_igst_only_counts(self):
        # Bullion bought from another State (review of G9, I3).
        inv = self._bill("P-IGST", "2025-05-10", tax="0")
        LineItem.objects.filter(invoice=inv).update(igst=D("300"))
        self.assertEqual(last_year_credit(self.business.pk, OCTOBER)["purchases"], 1)

    def test_a_month_counts_as_filed_only_for_its_own_firm_and_year(self):
        self._bill("P-JUN", "2025-06-10")
        FiledPeriod.objects.create(business=self.other_firm, year=2025, month=6)
        FiledPeriod.objects.create(business=self.business, year=2026, month=6)
        self.assertEqual(last_year_credit(self.business.pk, OCTOBER)["purchases"], 1)
        self.assertEqual(last_year_credit(None, OCTOBER)["purchases"], 1)

    def test_the_year_runs_from_1_april_to_31_march(self):
        for number, day in (("P-1APR", "2025-04-01"), ("P-31MAR", "2026-03-31"), ("P-OUT1", "2025-03-31"), ("P-OUT2", "2026-04-01")):
            self._bill(number, day)
        self.assertEqual(last_year_credit(self.business.pk, OCTOBER)["purchases"], 2)

    def test_it_is_said_only_in_october_and_november(self):
        self._bill("P-MAY", "2025-05-10")
        for day in (date(2026, 9, 30), date(2026, 12, 1), date(2027, 3, 31)):
            self.assertIsNone(last_year_credit(self.business.pk, day), day)
        self.assertEqual(last_year_credit(self.business.pk, date(2026, 11, 30))["purchases"], 1)
        self.assertEqual(last_year_credit(self.business.pk, date(2026, 10, 1))["fy"], "2025-26")

    def test_none_left_is_said_too(self):
        self.assertEqual(last_year_credit(self.business.pk, OCTOBER)["purchases"], 0)

    def test_the_gst_summary_carries_it(self):
        self._bill("P-MAY", "2025-05-10")
        params = {"business_id": self.business.pk, "start_date": "2026-10-01", "end_date": "2026-10-31"}
        with mock.patch("billing.services.gstr1.timezone.localdate", return_value=OCTOBER):
            data = self.client.get(reverse("invoice-gst-summary"), params).data
        self.assertEqual(data["last_year_credit"], {"fy": "2025-26", "closes": "2026-11-30", "purchases": 1})
        with mock.patch("billing.services.gstr1.timezone.localdate", return_value=date(2026, 12, 1)):
            data = self.client.get(reverse("invoice-gst-summary"), params).data
        self.assertIsNone(data["last_year_credit"])
