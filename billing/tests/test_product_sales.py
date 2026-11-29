"""/api/products/:id/sales/: the product page's monthly chart, top buyers and recent bills (D-11).

The page added up line items from invoice list rows, which carry none, so it showed Rs 0 for every product. A line
names its product by text only: these find its lines as the product list's figures do, by name in any case, on bills
dated in the period asked for.
"""

from decimal import Decimal as D

from django.contrib.auth.models import Group, User
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.urls import reverse

from billing.constants import INVOICE_TYPE_INWARD, INVOICE_TYPE_OUTWARD
from billing.models import Customer, Invoice, LineItem, Product
from billing.tests.test_base import BaseAPITestCase

FY = {"start_date": "2026-04-01", "end_date": "2027-03-31"}


class ProductSalesTest(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.gold = Product.objects.create(name="Gold Ornaments 22K", hsn_code="71131910", gst_tax_rate=D("0.03"))
        self.asha = Customer.objects.create(name="ASHA DEVI", state_name="MAHARASHTRA")
        self.ramesh = Customer.objects.create(name="RAMESH JEWELLERS", state_name="MAHARASHTRA")
        self.supplier = Customer.objects.create(name="SURAT BULLION", state_name="MAHARASHTRA")
        self.numbers = iter(range(1, 100))

    def bill(self, date, customer, kind=INVOICE_TYPE_OUTWARD):
        return Invoice.objects.create(
            workspace_id=1, business=self.business, customer=customer, invoice_number=f"S-{next(self.numbers)}",
            invoice_date=date, type_of_invoice=kind, total_amount=0,
        )

    def line(self, invoice, qty, amount, name="Gold Ornaments 22K"):
        tax = (D(amount) * D("0.015")).quantize(D("0.01"))
        return LineItem.objects.create(
            workspace_id=1, customer=invoice.customer, invoice=invoice, product_name=name, hsn_code="71131910",
            gst_tax_rate=D("0.03"), quantity=D(qty), rate=D("7000"), cgst=tax, sgst=tax, igst=D("0"),
            amount=D(amount), unit="gms",
        )

    def sales(self, params=FY):
        resp = self.client.get(reverse("product-sales", args=[self.gold.id]), params)
        self.assertEqual(resp.status_code, 200, getattr(resp, "data", resp))
        return resp.data

    def test_finds_the_products_lines_by_name_in_any_case_within_the_dates(self):
        self.line(self.bill("2026-04-10", self.asha), "10", "70000")
        self.line(self.bill("2026-05-02", self.asha), "2.5", "17500", name="GOLD ORNAMENTS 22K")
        self.line(self.bill("2026-05-20", self.ramesh), "1", "7000", name="gold ornaments 22k")
        # Another product whose name holds this one's, and a bill of the year before.
        self.line(self.bill("2026-05-21", self.ramesh), "9", "63000", name="Gold Ornaments 22K Hallmarked")
        self.line(self.bill("2026-03-31", self.ramesh), "4", "28000")

        data = self.sales()
        self.assertEqual([(m["year"], m["month"], m["qty"], m["amount"]) for m in data["monthly"]],
                         [(2026, 4, D("10"), D("70000")), (2026, 5, D("3.5"), D("24500"))])
        # 1.5% CGST and 1.5% SGST of each line.
        self.assertEqual(data["tax"], D("2835.00"))
        self.assertEqual([m["tax"] for m in data["monthly"]], [D("2100.00"), D("735.00")])

    def test_sales_only_in_the_chart_and_the_buyers_and_purchases_too_in_the_recent_bills(self):
        self.line(self.bill("2026-06-01", self.asha), "2", "14000")
        self.line(self.bill("2026-06-02", self.supplier, INVOICE_TYPE_INWARD), "50", "350000")

        data = self.sales()
        self.assertEqual([m["qty"] for m in data["monthly"]], [D("2")])
        self.assertEqual(data["tax"], D("420.00"))
        self.assertEqual([c["name"] for c in data["top_customers"]], ["ASHA DEVI"])
        self.assertEqual([(r["customer_name"], r["type_of_invoice"]) for r in data["recent_invoices"]],
                         [("SURAT BULLION", INVOICE_TYPE_INWARD), ("ASHA DEVI", INVOICE_TYPE_OUTWARD)])

    def test_top_buyers_by_revenue_with_what_each_bought(self):
        self.line(self.bill("2026-04-10", self.asha), "1", "7000")
        self.line(self.bill("2026-04-11", self.ramesh), "5", "35000")
        self.line(self.bill("2026-04-12", self.asha), "2", "14000")

        buyers = self.sales()["top_customers"]
        self.assertEqual(buyers, [
            {"id": self.ramesh.id, "name": "RAMESH JEWELLERS", "qty": D("5"), "revenue": D("35000")},
            {"id": self.asha.id, "name": "ASHA DEVI", "qty": D("3"), "revenue": D("21000")},
        ])

    def test_at_most_six_buyers(self):
        for n in range(8):
            buyer = Customer.objects.create(name=f"BUYER {n}")
            self.line(self.bill("2026-04-10", buyer), "1", str(1000 * (n + 1)))
        self.assertEqual([c["name"] for c in self.sales()["top_customers"]],
                         ["BUYER 7", "BUYER 6", "BUYER 5", "BUYER 4", "BUYER 3", "BUYER 2"])

    def test_recent_bills_newest_first_each_with_the_products_quantity_and_amount(self):
        first = self.bill("2026-04-10", self.asha)
        self.line(first, "1", "7000")
        self.line(first, "0.5", "3500")
        self.line(first, "3", "900", name="Silver Payal")
        later = self.bill("2026-07-01", self.ramesh)
        self.line(later, "2", "14000")

        recent = self.sales()["recent_invoices"]
        self.assertEqual([(r["id"], r["invoice_number"], str(r["invoice_date"]), r["qty"], r["amount"]) for r in recent],
                         [(later.id, later.invoice_number, "2026-07-01", D("2"), D("14000")),
                          (first.id, first.invoice_number, "2026-04-10", D("1.5"), D("10500"))])
        self.assertEqual(recent[0]["customer_id"], self.ramesh.id)

    def test_at_most_eight_recent_bills(self):
        for day in range(1, 11):
            self.line(self.bill(f"2026-04-{day:02d}", self.asha), "1", "7000")
        recent = self.sales()["recent_invoices"]
        self.assertEqual([str(r["invoice_date"]) for r in recent], [f"2026-04-{day:02d}" for day in range(10, 2, -1)])

    def test_the_latest_sales_apart_when_the_latest_bills_are_purchases(self):
        # A phone lists sales only (round-2 review M-2): it filtered the latest 8 bills of both kinds, so after 8
        # restocks it said "No invoices yet" under the product's own sales.
        sale = self.bill("2026-09-10", self.asha)
        self.line(sale, "2", "14000")
        self.line(self.bill("2026-03-31", self.ramesh), "1", "7000")  # the year before
        for day in range(1, 9):
            self.line(self.bill(f"2026-10-{day:02d}", self.supplier, INVOICE_TYPE_INWARD), "50", "350000")
        data = self.sales()
        self.assertEqual([r["type_of_invoice"] for r in data["recent_invoices"]], [INVOICE_TYPE_INWARD] * 8)
        self.assertEqual(
            [(r["id"], r["invoice_number"], str(r["invoice_date"]), r["customer_id"], r["customer_name"], r["qty"],
              r["amount"]) for r in data["recent_sales"]],
            [(sale.id, sale.invoice_number, "2026-09-10", self.asha.id, "ASHA DEVI", D("2"), D("14000"))],
        )

    def test_at_most_eight_recent_sales_newest_first(self):
        for day in range(1, 11):
            self.line(self.bill(f"2026-04-{day:02d}", self.asha), "1", "7000")
        self.assertEqual([str(r["invoice_date"]) for r in self.sales()["recent_sales"]],
                         [f"2026-04-{day:02d}" for day in range(10, 2, -1)])

    def test_the_chart_adds_up_to_the_product_lists_figures(self):
        self.line(self.bill("2026-04-10", self.asha), "10", "70000")
        self.line(self.bill("2026-09-02", self.ramesh), "2.5", "17500", name="GOLD ORNAMENTS 22K")
        self.line(self.bill("2026-09-03", self.supplier, INVOICE_TYPE_INWARD), "50", "350000")

        listed = self.client.get(reverse("product-list"), {"search": self.gold.name, **FY}).data["results"]
        row = next(r for r in listed if r["id"] == self.gold.id)
        data = self.sales()
        monthly = data["monthly"]
        self.assertEqual(row["qty_sold"], float(sum(m["qty"] for m in monthly)))
        self.assertEqual(row["total_revenue"], float(sum(m["amount"] for m in monthly)))
        # The tiles' figures come with it, as the list counts them: the page asked the list too (review S2).
        self.assertEqual((data["total_revenue"], data["qty_sold"], data["usage_count"]), (D("87500"), D("12.5"), 3))
        self.assertEqual(row["usage_count"], data["usage_count"])

    def test_every_bill_without_dates(self):
        self.line(self.bill("2025-04-10", self.asha), "1", "7000")
        self.line(self.bill("2026-04-10", self.asha), "1", "7000")
        self.assertEqual(len(self.sales({})["recent_invoices"]), 2)

    def test_a_few_narrow_queries(self):
        for day in range(1, 6):
            self.line(self.bill(f"2026-04-{day:02d}", self.asha), "1", "7000")
        with CaptureQueriesContext(connection) as queries:
            self.sales()
        # The role, the product, then the chart, the buyers, the recent bills, the recent sales and the lines counted:
        # one query each, however many lines.
        self.assertLessEqual(len(queries), 7, [q["sql"] for q in queries])

    def test_a_viewer_can_read_it(self):
        viewer = User.objects.create_user(username="ro", password="x")
        viewer.groups.add(Group.objects.get_or_create(name="viewer")[0])
        self.client.force_authenticate(user=viewer)
        self.assertEqual(self.client.get(reverse("product-sales", args=[self.gold.id]), FY).status_code, 200)

    def test_no_one_signed_out_can(self):
        self.client.force_authenticate(user=None)
        self.assertIn(self.client.get(reverse("product-sales", args=[self.gold.id]), FY).status_code, (401, 403))

    def test_a_mistyped_date_is_refused_naming_it_on_both_product_endpoints(self):
        # A 500 before (review S1): Django's own date error, which DRF doesn't answer.
        self.client.raise_request_exception = False
        for url in (reverse("product-sales", args=[self.gold.id]), reverse("product-list")):
            for field, bad in (("start_date", "2026-13-01"), ("end_date", "31/03/2027"), ("start_date", "x")):
                resp = self.client.get(url, {field: bad})
                self.assertEqual(resp.status_code, 400, (url, field, bad))
                self.assertEqual(resp.data, {field: ["Use YYYY-MM-DD."]})
