"""Regression tests for /api/invoices/stats/ (the dashboard headline figures).

The endpoint mixes invoice-level sums with line-item tax sums. Doing that in a
single .aggregate() joins billing_lineitem and multiplies invoice rows, so a
multi-line invoice gets counted once per line. Every assertion here is written
against an invoice with TWO line items — with one line item the bug is
invisible, which is how it survived.
"""

from decimal import Decimal as D

from django.urls import reverse

from billing.constants import INVOICE_TYPE_INWARD, INVOICE_TYPE_OUTWARD
from billing.models import Invoice, LineItem
from billing.tests.test_base import BaseAPITestCase


class DashboardStatsTest(BaseAPITestCase):
    def _invoice(self, number, inv_type, lines):
        """lines: list of (qty, rate, gst_rate) — intra-state, so CGST+SGST."""
        inv = Invoice.objects.create(
            workspace_id=1, business=self.business, customer=self.customer,
            invoice_number=number, invoice_date="2026-05-01",
            type_of_invoice=inv_type, total_amount=0,
        )
        for qty, rate, gst in lines:
            taxable = D(str(qty)) * D(str(rate))
            tax = taxable * D(str(gst))
            LineItem.objects.create(
                workspace_id=1, customer=self.customer, invoice=inv,
                product_name="Item", hsn_code="711319", gst_tax_rate=D(str(gst)),
                quantity=D(str(qty)), rate=D(str(rate)),
                cgst=tax / 2, sgst=tax / 2, igst=D("0"),
                amount=taxable + tax, unit="gms",
            )
        inv.refresh_from_db()
        return inv

    def _stats(self):
        resp = self.client.get(reverse("invoice-stats"))
        self.assertEqual(resp.status_code, 200)
        return resp.data["totals"]

    def _db_total(self, inv_type):
        return sum(
            (i.total_amount for i in Invoice.objects.filter(type_of_invoice=inv_type)), D("0")
        )

    def test_multi_line_invoice_counted_once_in_outward_total(self):
        self._invoice("MULTI-1", INVOICE_TYPE_OUTWARD, [(10, 100, "0.03"), (5, 200, "0.03")])
        totals = self._stats()
        self.assertAlmostEqual(
            float(totals["outward"]), float(self._db_total(INVOICE_TYPE_OUTWARD)), places=2
        )

    def test_multi_line_invoice_counted_once_in_inward_total(self):
        self._invoice("MULTI-2", INVOICE_TYPE_INWARD,
                      [(10, 100, "0.03"), (5, 200, "0.03"), (1, 50, "0.03")])
        totals = self._stats()
        self.assertAlmostEqual(
            float(totals["inward"]), float(self._db_total(INVOICE_TYPE_INWARD)), places=2
        )

    def test_invoice_count_is_invoices_not_line_items(self):
        self._invoice("MULTI-3", INVOICE_TYPE_OUTWARD, [(1, 10, "0.03"), (1, 20, "0.03")])
        self._invoice("MULTI-4", INVOICE_TYPE_OUTWARD, [(1, 30, "0.03")])
        self.assertEqual(self._stats()["count"], Invoice.objects.count())

    def test_tax_totals_sum_every_line_exactly_once(self):
        self._invoice("MULTI-5", INVOICE_TYPE_OUTWARD, [(10, 100, "0.03"), (5, 200, "0.03")])
        expected = sum(
            (li.cgst + li.sgst + li.igst
             for li in LineItem.objects.filter(invoice__type_of_invoice=INVOICE_TYPE_OUTWARD)),
            D("0"),
        )
        self.assertAlmostEqual(float(self._stats()["tax"]), float(expected), places=2)

    def test_net_is_outward_minus_inward(self):
        self._invoice("MULTI-6", INVOICE_TYPE_OUTWARD, [(10, 100, "0.03"), (2, 50, "0.03")])
        self._invoice("MULTI-7", INVOICE_TYPE_INWARD, [(4, 25, "0.03")])
        totals = self._stats()
        expected = self._db_total(INVOICE_TYPE_OUTWARD) - self._db_total(INVOICE_TYPE_INWARD)
        self.assertAlmostEqual(float(totals["net"]), float(expected), places=2)

    def test_search_narrows_the_cards_as_it_narrows_the_list(self):
        """The invoice list's search box narrows the list (DRF's SearchFilter); the cards must cover the same bills, or
        "Avg Invoice" divides every bill's total by the searched count."""
        hit = self._invoice("SRCH-1", INVOICE_TYPE_OUTWARD, [(10, 100, "0.03")])
        self._invoice("OTHER-1", INVOICE_TYPE_OUTWARD, [(5, 200, "0.03")])
        listed = self.client.get(reverse("invoice-list"), {"search": "SRCH"}).data
        rows = listed["results"] if isinstance(listed, dict) else listed
        self.assertEqual([r["invoice_number"] for r in rows], ["SRCH-1"])
        resp = self.client.get(reverse("invoice-stats"), {"search": "SRCH"})
        self.assertEqual(resp.status_code, 200)
        totals = resp.data["totals"]
        self.assertEqual(totals["count"], 1)
        self.assertAlmostEqual(float(totals["outward"]), float(hit.total_amount), places=2)


class TopProductsGroupingTest(BaseAPITestCase):
    """One product must be one row, even when its HSN drifted over time."""

    def _line(self, invoice, name, hsn, qty, rate, unit="gms"):
        taxable = D(str(qty)) * D(str(rate))
        tax = taxable * D("0.03")
        LineItem.objects.create(
            workspace_id=1, customer=self.customer, invoice=invoice, product_name=name,
            hsn_code=hsn, gst_tax_rate=D("0.03"), quantity=D(str(qty)), rate=D(str(rate)),
            cgst=tax / 2, sgst=tax / 2, igst=D("0"), amount=taxable + tax, unit=unit,
        )

    def _invoice_with(self, number, lines):
        inv = Invoice.objects.create(
            workspace_id=1, business=self.business, customer=self.customer,
            invoice_number=number, invoice_date="2026-05-01",
            type_of_invoice=INVOICE_TYPE_OUTWARD, total_amount=0,
        )
        for name, hsn, qty, rate in lines:
            self._line(inv, name, hsn, qty, rate)
        return inv

    def _top(self):
        resp = self.client.get(reverse("invoice-stats"))
        self.assertEqual(resp.status_code, 200)
        return resp.data["top_products"]

    def test_same_product_under_two_hsn_codes_is_one_row(self):
        self._invoice_with("HSN-1", [("Silver Payal", "711311", 100, 90)])
        self._invoice_with("HSN-2", [("Silver Payal", "711319", 50, 90)])
        rows = [r for r in self._top() if r["name"] == "Silver Payal"]
        self.assertEqual(len(rows), 1)
        self.assertAlmostEqual(float(rows[0]["qty"]), 150.0, places=3)

    def test_row_flags_how_many_hsn_codes_it_merged(self):
        self._invoice_with("HSN-3", [("Bangle", "711311", 10, 100)])
        self._invoice_with("HSN-4", [("Bangle", "711319", 10, 100)])
        row = [r for r in self._top() if r["name"] == "Bangle"][0]
        self.assertEqual(row["hsn_variants"], 2)

    def test_row_carries_the_line_unit(self):
        inv = self._invoice_with("UNIT-2", [])
        self._line(inv, "Anklet Pair", "711311", 3, 500, unit="pcs")
        row = [r for r in self._top() if r["name"] == "Anklet Pair"][0]
        self.assertEqual(row["unit"], "pcs")

    def test_row_says_how_many_units_its_quantity_adds_up(self):
        """Review of C-36, M-2: "Gold Ring" sold as 12.5 gms and as 1 pcs came back as 13.5 "pcs"; the row says it
        added two units, so Reports can say "units"."""
        inv = self._invoice_with("UNIT-3", [])
        self._line(inv, "Gold Ring", "711319", "12.5", 6000, unit="gms")
        self._line(inv, "Gold Ring", "711319", 1, 9000, unit="pcs")
        self._line(inv, "Anklet Pair", "711311", 3, 500, unit="pcs")
        rows = {r["name"]: r for r in self._top()}
        self.assertEqual((rows["Gold Ring"]["unit_variants"], rows["Gold Ring"]["qty"]), (2, 13.5))
        self.assertEqual(rows["Anklet Pair"]["unit_variants"], 1)

    def test_a_row_names_its_product_on_file_and_only_one_on_file(self):
        """A row opens its product's page (B-32): the dashboard linked every row to a made-up id ("p-0"), which showed
        "Product not found". A line names its product by text, matched as the product list matches it, in any case."""
        from billing.models import Product

        payal = Product.objects.create(name="Silver Payal", hsn_code="711311", gst_tax_rate=D("0.03"))
        self._invoice_with("ID-1", [("Silver Payal", "711311", 10, 90), ("SILVER CHAIN", "711311", 2, 900),
                                    ("Loose Stones", "7103", 1, 100)])
        chain = Product.objects.create(name="Silver Chain", hsn_code="711311", gst_tax_rate=D("0.03"))
        rows = {r["name"]: r for r in self._top()}
        self.assertEqual(rows["Silver Payal"]["id"], payal.id)
        self.assertEqual(rows["SILVER CHAIN"]["id"], chain.id)
        # Not in the catalogue: no product to open.
        self.assertIsNone(rows["Loose Stones"]["id"])

    def test_a_row_names_the_product_of_its_exact_spelling_first(self):
        """Round-2 review S-2, S5: with "Silver Payal" and "SILVER PAYAL" both on file, a row of "SILVER PAYAL" lines
        opens "SILVER PAYAL", not the first of them on file by any case."""
        from billing.models import Product

        Product.objects.create(name="Silver Payal", hsn_code="711311", gst_tax_rate=D("0.03"))
        upper = Product.objects.create(name="SILVER PAYAL", hsn_code="711311", gst_tax_rate=D("0.03"))
        self._invoice_with("EXACT-1", [("SILVER PAYAL", "711311", 10, 90)])
        rows = [r for r in self._top() if r["name"].lower() == "silver payal"]
        self.assertEqual([(r["name"], r["id"]) for r in rows], [("SILVER PAYAL", upper.id)])

    def test_one_row_for_a_product_in_any_case_with_the_product_pages_total(self):
        """Round-2 review M-4: grouped by the exact name, "Silver Payal" and "SILVER PAYAL" were two rows opening one
        product, each with part of what its page says; a product split so could rank low or drop out of the five."""
        from billing.models import Product

        payal = Product.objects.create(name="Silver Payal", hsn_code="711311", gst_tax_rate=D("0.03"))
        self._invoice_with("CASE-1", [("Silver Payal", "711311", 100, 90), ("SILVER PAYAL", "711311", 10, 100)])
        self._invoice_with("CASE-2", [("silver payal", "711311", 5, 100)])
        rows = [r for r in self._top() if r["name"].lower() == "silver payal"]
        self.assertEqual(len(rows), 1, rows)
        page = self.client.get(reverse("product-sales", args=[payal.id])).data
        # 9270 + 1030 + 515, every spelling, as the product's page counts it.
        self.assertEqual((rows[0]["id"], rows[0]["total"]), (payal.id, 10815.0))
        self.assertEqual(rows[0]["total"], float(page["total_revenue"]))
        self.assertAlmostEqual(rows[0]["qty"], 115.0, places=3)

    def test_the_names_are_looked_up_in_one_query(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        self._invoice_with("ID-2", [("A", "7113", 1, 1), ("B", "7113", 1, 1), ("C", "7113", 1, 1)])
        with CaptureQueriesContext(connection) as queries:
            self._top()
        lookups = [q["sql"] for q in queries if 'FROM "billing_product"' in q["sql"]]
        self.assertEqual(len(lookups), 1, lookups)


class MonthlyTaxTest(BaseAPITestCase):
    """The monthly rollup must carry per-month output tax, summed on LineItem
    directly — a 2-line invoice counts once, and only its own month."""

    def _mk(self, number, lines):
        inv = Invoice.objects.create(
            workspace_id=1, business=self.business, customer=self.customer,
            invoice_number=number, invoice_date="2026-05-01",
            type_of_invoice=INVOICE_TYPE_OUTWARD, total_amount=0,
        )
        for qty, rate, gst in lines:
            taxable = D(str(qty)) * D(str(rate))
            tax = taxable * D(str(gst))
            LineItem.objects.create(
                workspace_id=1, customer=self.customer, invoice=inv,
                product_name="Item", hsn_code="711319", gst_tax_rate=D(str(gst)),
                quantity=D(str(qty)), rate=D(str(rate)),
                cgst=tax / 2, sgst=tax / 2, igst=D("0"),
                amount=taxable + tax, unit="gms",
            )
        return inv

    def test_monthly_outward_tax_is_join_safe_and_month_scoped(self):
        self._mk("MAY-1", [(10, 100, "0.03"), (5, 200, "0.03")])
        resp = self.client.get(reverse("invoice-stats"))
        months = {(m["year"], m["month"]): m for m in resp.data["monthly"]}
        may = months[(2026, 5)]
        # taxable 1000+1000=2000 → tax 60 across both lines, exactly once
        self.assertAlmostEqual(may["outward_tax"], 60.0, places=2)
        self.assertEqual(may["outward_count"], 1)
        # Global invariant: the monthly tax figures partition the outward
        # total exactly — every line counted once, none double-joined.
        # (The base fixture's invoice contributes to its own month, so
        # asserting "other months are zero" would be wrong.)
        db_total = sum(
            float(li.cgst + li.sgst + li.igst)
            for li in LineItem.objects.filter(invoice__type_of_invoice=INVOICE_TYPE_OUTWARD)
        )
        self.assertAlmostEqual(sum(m["outward_tax"] for m in months.values()), db_total, places=2)

    def test_monthly_inward_tax_is_the_months_input_credit(self):
        """C-13: the GST page's tax trend plotted invoice totals as tax; it
        needs each month's input credit beside its output tax."""
        self._mk("MAY-1", [(10, 100, "0.03")])
        inv = Invoice.objects.create(
            workspace_id=1, business=self.business, customer=self.customer, invoice_number="BUY-MAY",
            invoice_date="2026-05-20", type_of_invoice=INVOICE_TYPE_INWARD, total_amount=0)
        for _ in range(2):
            LineItem.objects.create(
                workspace_id=1, customer=self.customer, invoice=inv, product_name="Item", hsn_code="711319",
                gst_tax_rate=D("0.03"), quantity=D("10"), rate=D("100"), cgst=D("15"), sgst=D("15"), igst=D("0"),
                amount=D("1030"), unit="gms")
        months = {(m["year"], m["month"]): m for m in self.client.get(reverse("invoice-stats")).data["monthly"]}
        self.assertAlmostEqual(months[(2026, 5)]["inward_tax"], 60.0, places=2)
        self.assertAlmostEqual(months[(2026, 5)]["outward_tax"], 30.0, places=2)

    def test_the_tax_distribution_is_of_sales_only(self):
        """C-14: the Reports pie added input credit to the tax collected."""
        self._mk("MAY-2", [(10, 100, "0.03")])
        inv = Invoice.objects.create(
            workspace_id=1, business=self.business, customer=self.customer, invoice_number="BUY-IGST",
            invoice_date="2026-05-20", type_of_invoice=INVOICE_TYPE_INWARD, total_amount=0)
        LineItem.objects.create(
            workspace_id=1, customer=self.customer, invoice=inv, product_name="Item", hsn_code="711319",
            gst_tax_rate=D("0.03"), quantity=D("100"), rate=D("100"), cgst=D("0"), sgst=D("0"), igst=D("300"),
            amount=D("10300"), unit="gms")
        dist = self.client.get(reverse("invoice-stats")).data["tax_distribution"]
        sales = LineItem.objects.filter(invoice__type_of_invoice=INVOICE_TYPE_OUTWARD)
        self.assertEqual(dist["igst"], 0.0)
        self.assertAlmostEqual(dist["cgst"], float(sum(li.cgst for li in sales)), places=2)

    def test_per_direction_counts_match_total(self):
        """Cards pair full-period money with counts — same base, or they lie."""
        r = self.client.get(reverse("invoice-stats"))
        t = r.data["totals"]
        self.assertEqual(t["outward_count"] + t["inward_count"], t["count"])
        self.assertGreaterEqual(t["outward_count"], 0)
