"""The review's gap tests for the product page's figures (D-11, review of P3-G6 part 1, M4), as the reviewer wrote
them: each fails under a change the other tests let through (dropping the year's end bound, or the IGST from the tax).
"""

from decimal import Decimal as D

from django.urls import reverse

from billing.constants import INVOICE_TYPE_OUTWARD
from billing.models import Customer, Invoice, LineItem, Product
from billing.tests.test_base import BaseAPITestCase

FY = {"start_date": "2026-04-01", "end_date": "2027-03-31"}


class ReviewG6Gaps(BaseAPITestCase):
    """Two tests the PR could take as they are: each fails under a mutation that the PR's tests let through."""

    def setUp(self):
        super().setUp()
        self.gold = Product.objects.create(name="Gold Ornaments 22K", hsn_code="71131910", gst_tax_rate=D("0.03"))
        self.asha = Customer.objects.create(name="ASHA DEVI", state_name="MAHARASHTRA")
        self.n = iter(range(1, 100))

    def bill(self, date):
        return Invoice.objects.create(workspace_id=1, business=self.business, customer=self.asha,
                                      invoice_number=f"G-{next(self.n)}", invoice_date=date,
                                      type_of_invoice=INVOICE_TYPE_OUTWARD, total_amount=0)

    def line(self, invoice, qty, amount, cgst="0", sgst="0", igst="0"):
        return LineItem.objects.create(workspace_id=1, customer=invoice.customer, invoice=invoice,
                                       product_name="Gold Ornaments 22K", hsn_code="71131910", gst_tax_rate=D("0.03"),
                                       quantity=D(qty), rate=D("7000"), cgst=D(cgst), sgst=D(sgst), igst=D(igst),
                                       amount=D(amount), unit="gms")

    def test_the_years_last_day_counts_and_the_next_years_first_doesnt(self):
        self.line(self.bill("2027-03-31"), "1", "7000")
        self.line(self.bill("2027-04-01"), "5", "35000")
        data = self.client.get(reverse("product-sales", args=[self.gold.id]), FY).data
        self.assertEqual([(m["year"], m["month"], m["qty"]) for m in data["monthly"]], [(2027, 3, D("1"))])
        row = next(r for r in self.client.get(reverse("product-list"), {"search": self.gold.name, **FY}).data["results"]
                   if r["id"] == self.gold.id)
        self.assertEqual((row["qty_sold"], row["usage_count"]), (1.0, 1))

    def test_an_interstate_sales_igst_is_tax_collected_too(self):
        self.line(self.bill("2026-06-01"), "1", "7000", igst="210")
        self.line(self.bill("2026-06-02"), "1", "7000", cgst="105", sgst="105")
        self.assertEqual(self.client.get(reverse("product-sales", args=[self.gold.id]), FY).data["tax"], D("420"))
