"""invoices/totals/ and invoices/monthly_totals/ for one firm's year: the firm page's tiles and chart (D-11).

The page added up the latest 50 bills of every year. It now asks these for the firm and the year picked: they count
that firm's bills dated in the year, 1 April to 31 March, and no one else's.
"""

from decimal import Decimal as D

from django.urls import reverse

from billing.constants import INVOICE_TYPE_INWARD, INVOICE_TYPE_OUTWARD
from billing.models import Business, Invoice
from billing.tests.test_base import BaseAPITestCase

YEAR = {"start_date": "2026-04-01", "end_date": "2027-03-31"}


class FirmYearTotalsTest(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.other = Business.objects.create(name="Other Firm", address="Jaipur", gst_number="08BBBBB0000B1Z5",
                                             mobile_number="9876543219")
        self.numbers = iter(range(1, 100))
        self.bill(self.business, "2026-04-01", INVOICE_TYPE_OUTWARD, "1000.00")
        self.bill(self.business, "2027-03-31", INVOICE_TYPE_OUTWARD, "500.50")
        self.bill(self.business, "2027-01-15", INVOICE_TYPE_INWARD, "300.00")
        # The year before, and another firm's.
        self.bill(self.business, "2026-03-31", INVOICE_TYPE_OUTWARD, "9999.00")
        self.bill(self.other, "2026-05-10", INVOICE_TYPE_OUTWARD, "7777.00")

    def bill(self, firm, date, kind, total):
        invoice = Invoice.objects.create(
            workspace_id=1, business=firm, customer=self.customer, invoice_number=f"Y-{next(self.numbers)}",
            invoice_date=date, type_of_invoice=kind, total_amount=0,
        )
        Invoice.objects.filter(pk=invoice.pk).update(total_amount=D(total))

    def ask(self, name):
        resp = self.client.get(reverse(name), {"business_id": self.business.id, **YEAR})
        self.assertEqual(resp.status_code, 200, getattr(resp, "data", resp))
        return resp.data

    def test_the_tiles_total_the_firms_bills_of_the_year(self):
        totals = self.ask("invoice-totals")
        self.assertEqual(totals["outward_total"], D("1500.50"))
        self.assertEqual(totals["inward_total"], D("300.00"))
        self.assertEqual(totals["net_total"], D("1200.50"))

    def test_the_list_counts_the_same_bills(self):
        self.assertEqual(self.ask("invoice-list")["count"], 3)

    def test_the_chart_has_the_years_months_and_adds_up_to_the_tiles(self):
        months = [(m["year"], m["month"], m["outward_total"], m["inward_total"]) for m in self.ask("invoice-monthly-totals")]
        self.assertEqual(months, [
            (2026, 4, D("1000.00"), None),
            (2027, 1, None, D("300.00")),
            (2027, 3, D("500.50"), None),
        ])

    def test_the_top_customers_are_the_firms_buyers_of_the_year_by_sales(self):
        """customers/top, behind the firm page's Top Customers card (D-11): sales only, this firm's, the year's."""
        from billing.models import Customer

        asha = Customer.objects.create(name="ASHA DEVI")
        walk_in = Customer.objects.create(name="WALK-IN BUYER")  # linked to no firm
        for customer, total in ((asha, "5000.00"), (asha, "2500.00"), (walk_in, "300.00")):
            invoice = Invoice.objects.create(workspace_id=1, business=self.business, customer=customer,
                                             invoice_number=f"Y-{next(self.numbers)}", invoice_date="2026-06-01",
                                             type_of_invoice=INVOICE_TYPE_OUTWARD, total_amount=0)
            Invoice.objects.filter(pk=invoice.pk).update(total_amount=D(total))
        # Another firm's sale to her, and her purchase: neither counts.
        for firm, kind in ((self.other, INVOICE_TYPE_OUTWARD), (self.business, INVOICE_TYPE_INWARD)):
            invoice = Invoice.objects.create(workspace_id=1, business=firm, customer=asha,
                                             invoice_number=f"Y-{next(self.numbers)}", invoice_date="2026-06-02",
                                             type_of_invoice=kind, total_amount=0)
            Invoice.objects.filter(pk=invoice.pk).update(total_amount=D("99999"))

        resp = self.client.get(reverse("customer-top"), {"business": self.business.id, **YEAR, "limit": 6})
        self.assertEqual(resp.status_code, 200, resp.data)
        rows = [(r["name"], r["total_amount"], r["invoice_count"]) for r in resp.data]
        # The fixture's customer bought 1500.50 from the firm in the year (setUp's two sales).
        self.assertEqual(rows, [("ASHA DEVI", D("7500.00"), 2), ("Test Customer", D("1500.50"), 2), ("WALK-IN BUYER", D("300.00"), 1)])
