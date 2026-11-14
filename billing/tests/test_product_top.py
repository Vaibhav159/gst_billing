"""products/top/ for one customer and year: the customer page's Top Products card (D-11).

The card added up line items from invoice list rows, which carry none, so it never showed, and its rows linked to a
line's own id. It asks the server now: that customer's sales lines in the dates asked for, grouped by product name,
each with the product on file of that name, found in one query.
"""

from decimal import Decimal as D

from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.urls import reverse

from billing.constants import INVOICE_TYPE_INWARD, INVOICE_TYPE_OUTWARD
from billing.models import Customer, Invoice, LineItem, Product
from billing.tests.test_base import BaseAPITestCase

YEAR = {"start_date": "2026-04-01", "end_date": "2027-03-31"}


class CustomerTopProductsTest(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.asha = Customer.objects.create(name="ASHA DEVI")
        self.other = Customer.objects.create(name="RAMESH JEWELLERS")
        self.numbers = iter(range(1, 100))

    def bill(self, customer, date="2026-06-01", kind=INVOICE_TYPE_OUTWARD, lines=()):
        invoice = Invoice.objects.create(
            workspace_id=1, business=self.business, customer=customer, invoice_number=f"TP-{next(self.numbers)}",
            invoice_date=date, type_of_invoice=kind, total_amount=0,
        )
        for name, qty, amount in lines:
            LineItem.objects.create(
                workspace_id=1, customer=customer, invoice=invoice, product_name=name, hsn_code="711319",
                gst_tax_rate=D("0.03"), quantity=D(qty), rate=D("1000"), cgst=D("0"), sgst=D("0"), igst=D("0"),
                amount=D(amount), unit="gms",
            )
        return invoice

    def top(self, customer, **params):
        resp = self.client.get(reverse("product-top"), {"customer": customer.id, **YEAR, **params})
        self.assertEqual(resp.status_code, 200, getattr(resp, "data", resp))
        return resp.data

    def test_the_customers_sales_in_the_year_by_amount(self):
        self.bill(self.asha, lines=(("Gold Ornaments 22K", "10", "70000"), ("Silver Payal", "100", "9000")))
        self.bill(self.asha, date="2026-09-01", lines=(("Gold Ornaments 22K", "2", "14000"),))
        # Another customer's sale, her purchase from us as a supplier, and a bill of the year before.
        self.bill(self.other, lines=(("Diamond Ring", "1", "500000"),))
        self.bill(self.asha, kind=INVOICE_TYPE_INWARD, lines=(("Old Gold", "50", "300000"),))
        self.bill(self.asha, date="2026-03-31", lines=(("Silver Payal", "1", "99999"),))

        rows = [(r["name"], r["total_amount"], r["total_quantity"]) for r in self.top(self.asha)]
        self.assertEqual(rows, [("Gold Ornaments 22K", D("84000"), D("12")), ("Silver Payal", D("9000"), D("100"))])

    def test_each_row_names_its_product_on_file_in_any_case(self):
        gold = Product.objects.create(name="Gold Ornaments 22K", hsn_code="71131910", gst_tax_rate=D("0.03"))
        payal = Product.objects.create(name="Silver Payal", hsn_code="711311", gst_tax_rate=D("0.03"))
        self.bill(self.asha, lines=(("Gold Ornaments 22K", "10", "70000"), ("SILVER PAYAL", "100", "9000"),
                                    ("Loose Stones", "1", "100")))
        ids = {r["name"]: r["id"] for r in self.top(self.asha)}
        self.assertEqual(ids, {"Gold Ornaments 22K": gold.id, "SILVER PAYAL": payal.id, "Loose Stones": None})

    def test_one_row_for_every_spelling_of_a_name_as_the_product_page_counts_it(self):
        payal = Product.objects.create(name="Silver Payal", hsn_code="711311", gst_tax_rate=D("0.03"))
        self.bill(self.asha, lines=(("Silver Payal", "100", "9000"), ("SILVER PAYAL", "10", "1000")))
        rows = self.top(self.asha)
        self.assertEqual([(r["id"], r["total_amount"], r["total_quantity"]) for r in rows], [(payal.id, D("10000"), D("110"))])

    def test_every_year_without_dates(self):
        self.bill(self.asha, date="2025-06-01", lines=(("Silver Payal", "1", "500"),))
        self.bill(self.asha, date="2026-06-01", lines=(("Silver Payal", "1", "700"),))
        resp = self.client.get(reverse("product-top"), {"customer": self.asha.id, "limit": 5})
        self.assertEqual([(r["name"], r["total_amount"]) for r in resp.data], [("Silver Payal", D("1200"))])

    def test_at_most_the_limit(self):
        self.bill(self.asha, lines=[(f"Item {n}", "1", str(1000 * n)) for n in range(1, 8)])
        self.assertEqual([r["name"] for r in self.top(self.asha, limit=5)], ["Item 7", "Item 6", "Item 5", "Item 4", "Item 3"])

    def test_a_few_queries_however_many_rows(self):
        for n in range(1, 6):
            Product.objects.create(name=f"Item {n}", hsn_code="7113", gst_tax_rate=D("0.03"))
        self.bill(self.asha, lines=[(f"Item {n}", "1", str(1000 * n)) for n in range(1, 6)])
        with CaptureQueriesContext(connection) as queries:
            self.top(self.asha, limit=5)
        products = [q["sql"] for q in queries if 'FROM "billing_product"' in q["sql"]]
        self.assertEqual(len(products), 1, products)
        # The role, the lines, the products.
        self.assertLessEqual(len(queries), 3, [q["sql"] for q in queries])

    def test_a_mistyped_date_is_refused_naming_it(self):
        # As the product list and a product's page refuse one (review S1); it was Django's own date error, a 500
        # (round-2 review S-8). No screen sends products/top/ a typed date today.
        self.client.raise_request_exception = False
        for field, bad in (("start_date", "2026-13-01"), ("end_date", "31/03/2027"), ("start_date", "x")):
            resp = self.client.get(reverse("product-top"), {field: bad})
            self.assertEqual(resp.status_code, 400, (field, bad))
            self.assertEqual(resp.data, {field: ["Use YYYY-MM-DD."]})
