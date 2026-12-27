"""A line's taxable value as stored, in every return figure (B-28, review of G6).

The bill's pages, PDF and exports read a line's taxable as its amount less its
tax, while the returns summed quantity x rate: a bill of two lines filed
45,843.58 against the 45,843.57 printed on it, and a document's line kept at
its taxable (B-12) filed rupees off. src/utils/lineTaxableParity.test.ts reads
the same fixture.
"""

import json
from decimal import Decimal as D
from pathlib import Path
from types import SimpleNamespace
from unittest import skipUnless

from django.db import connection
from django.test import SimpleTestCase
from django.urls import reverse

from billing.models import Customer, Invoice, LineItem
from billing.tax_rules import line_taxable, line_taxable_expr
from billing.tests.test_base import BaseAPITestCase

FIXTURE = Path(__file__).resolve().parents[2] / "sweet-rebuild-suite-main" / "src" / "test" / "fixtures" / "line-taxable.json"
CASES = json.loads(FIXTURE.read_text())


def _line(case):
    return SimpleNamespace(unit=case["unit"], **{k: D(case[k]) for k in ("quantity", "rate", "amount", "cgst", "sgst", "igst")})


class LineTaxableParityTest(SimpleTestCase):
    def test_every_line(self):
        for case in CASES["lines"]:
            with self.subTest(case=case["case"]):
                self.assertEqual(line_taxable(_line(case)), D(case["taxable"]))

    def test_every_bill(self):
        for bill in CASES["bills"]:
            with self.subTest(case=bill["case"]):
                lines = [_line(CASES["lines"][i]) for i in bill["lines"]]
                self.assertEqual(sum(line_taxable(li) for li in lines), D(bill["taxable"]))


@skipUnless(connection.vendor == "postgresql", "SQLite rounds in floats, a paisa off on the ties; production is Postgres")
class LineTaxableInSqlTest(BaseAPITestCase):
    """The query form gives each line what line_taxable does: the returns sum it in SQL (review of PR 1, M2)."""

    def test_every_line(self):
        bill = Invoice.objects.create(workspace_id=1, business=self.business, customer=self.customer, invoice_number="SQL-1",
                                      invoice_date="2026-07-15", type_of_invoice="inward", total_amount=D("0"))
        for case in CASES["lines"]:
            with self.subTest(case=case["case"]):
                line = LineItem.objects.create(workspace_id=1, invoice=bill, customer=self.customer, product_name="Gold",
                                               hsn_code="711319", gst_tax_rate=D("0.03"), unit=case["unit"],
                                               **{k: D(case[k]) for k in ("quantity", "rate", "amount", "cgst", "sgst", "igst")})
                taxable = LineItem.objects.filter(pk=line.pk).annotate(t=line_taxable_expr()).values_list("t", flat=True).get()
                self.assertEqual(D(taxable).quantize(D("0.01")), D(case["taxable"]))


class ReturnsReadStoredTaxableTest(BaseAPITestCase):
    """Each return figure files what the bill says."""

    def setUp(self):
        super().setUp()
        buyer = Customer.objects.create(name="LOCAL BUYER", state_name="MAHARASHTRA")
        bill = CASES["bills"][0]
        self.sale = Invoice.objects.create(workspace_id=1, business=self.business, customer=buyer, invoice_number="TX-1",
                                           invoice_date="2026-07-15", type_of_invoice="outward", total_amount=D(bill["total"]))
        for i in bill["lines"]:
            case = CASES["lines"][i]
            LineItem.objects.create(workspace_id=1, invoice=self.sale, customer=buyer, product_name="Gold Chain", hsn_code="711319",
                                    gst_tax_rate=D("0.03"), unit=case["unit"], **{k: D(case[k]) for k in ("quantity", "rate", "amount", "cgst", "sgst", "igst")})
        self.taxable = float(D(bill["taxable"]))

    def test_the_portal_file(self):
        data = self.client.get(reverse("invoice-gstr1-portal-json"), {"business_id": self.business.id, "month": 7, "year": 2026}).data
        self.assertEqual(sum(row["txval"] for row in data["file"]["b2cs"]), self.taxable)
        self.assertEqual(sum(row["txval"] for row in data["file"]["hsn"]["hsn_b2c"]), self.taxable)

    def test_the_gst_pages_export_and_3b(self):
        data = self.client.get(reverse("invoice-gstr-export"), {
            "business_id": self.business.id, "start_date": "2026-07-01", "end_date": "2026-07-31"}).data
        self.assertEqual(round(sum(row["txval"] for row in data["gstr1"]["b2cs"]), 2), self.taxable)
        self.assertEqual(round(sum(row["txval"] for row in data["gstr1"]["hsn"]["hsn_b2c"]), 2), self.taxable)
        self.assertEqual(round(data["gstr3b"]["sup_details"]["osup_det"]["txval"], 2), self.taxable)

    def test_the_gst_pages_rate_slabs_and_hsn(self):
        data = self.client.get(reverse("invoice-gst-summary"), {
            "business_id": self.business.id, "start_date": "2026-07-01", "end_date": "2026-07-31"}).data
        self.assertEqual([round(float(s["taxable"]), 2) for s in data["rate_slabs"]["outward"]], [self.taxable])
        self.assertEqual([round(float(h["taxable"]), 2) for h in data["hsn_summary"]], [self.taxable])


class DocumentLineInEveryReturnTest(BaseAPITestCase):
    """A document's line kept at its taxable (B-12): weight x rate is Rs 3.07 more."""

    DOC = CASES["lines"][2]

    def _bill(self, party, kind, number):
        inv = Invoice.objects.create(workspace_id=1, business=self.business, customer=party, invoice_number=number,
                                     invoice_date="2026-07-15", type_of_invoice=kind, total_amount=D(self.DOC["amount"]))
        LineItem.objects.create(workspace_id=1, invoice=inv, customer=party, product_name="Gold Bar", hsn_code="710813",
                                gst_tax_rate=D("0.03"), unit="gms",
                                **{k: D(self.DOC[k]) for k in ("quantity", "rate", "amount", "cgst", "sgst", "igst")})
        return inv

    def setUp(self):
        super().setUp()
        self.taxable = float(D(self.DOC["taxable"]))
        self.dealer = Customer.objects.create(name="SURAT DEALER", gst_number="24AAAAA0000A1Z5", state_name="GUJARAT")
        self.supplier = Customer.objects.create(name="SURAT REFINERY", gst_number="24CCCCC0000C1Z5", state_name="GUJARAT")
        self._bill(self.dealer, "outward", "D-1")
        self.purchase = self._bill(self.supplier, "inward", "P-1")

    def test_a_dealers_sale_files_it(self):
        portal = self.client.get(reverse("invoice-gstr1-portal-json"), {"business_id": self.business.id, "month": 7, "year": 2026}).data
        self.assertEqual(portal["file"]["b2b"][0]["inv"][0]["itms"][0]["itm_det"]["txval"], self.taxable)
        export = self.client.get(reverse("invoice-gstr-export"), {
            "business_id": self.business.id, "start_date": "2026-07-01", "end_date": "2026-07-31"}).data
        self.assertEqual(export["gstr1"]["b2b"][0]["inv"][0]["itms"][0]["itm_det"]["txval"], self.taxable)

    def test_the_gst_page_the_export_and_3b_file_it(self):
        period = {"business_id": self.business.id, "start_date": "2026-07-01", "end_date": "2026-07-31"}
        page = self.client.get(reverse("invoice-gst-summary"), period).data
        self.assertEqual([float(s["taxable"]) for s in page["rate_slabs"]["outward"]], [self.taxable])
        self.assertEqual([h["taxable"] for h in page["hsn_summary"]], [self.taxable])
        export = self.client.get(reverse("invoice-gstr-export"), period).data
        self.assertEqual(export["gstr3b"]["sup_details"]["osup_det"]["txval"], self.taxable)
        self.assertEqual([r["txval"] for r in export["gstr1"]["hsn"]["hsn_b2b"]], [self.taxable])

    def test_the_reconciliation_ties_to_the_export(self):
        # Round 2: the reconciliation still summed quantity x rate, and its own checks failed.
        recon = self.client.get(reverse("reconciliation"), {"fy": "2026-27"}).data
        self.assertEqual(recon["total"]["gstr3b"]["taxable"], self.DOC["taxable"])
        self.assertEqual([c for c in recon["checks"] if c["status"] == "fail"], [])

    def test_a_purchase_shows_it_on_the_2b_list_and_the_purchase_list(self):
        export = self.client.get(reverse("invoice-gstr-export"), {
            "business_id": self.business.id, "start_date": "2026-07-01", "end_date": "2026-07-31"}).data
        self.assertEqual([row["taxable_value"] for row in export["gstr2b"]["inward_invoices"]], [self.taxable])
        from billing.api.serializers import InwardBillListSerializer

        self.assertEqual(InwardBillListSerializer(Invoice.objects.get(pk=self.purchase.pk)).data["taxable"], self.DOC["taxable"])

    def test_a_line_kept_with_no_amount_counts_its_weight_times_rate(self):
        old = CASES["lines"][3]
        inv = Invoice.objects.create(workspace_id=1, business=self.business, customer=self.dealer, invoice_number="OLD-1",
                                     invoice_date="2026-08-15", type_of_invoice="outward", total_amount=D("0"))
        LineItem.objects.create(workspace_id=1, invoice=inv, customer=self.dealer, product_name="Silver", hsn_code="711311",
                                gst_tax_rate=D("0"), unit="gms", **{k: D(old[k]) for k in ("quantity", "rate", "amount", "cgst", "sgst", "igst")})
        data = self.client.get(reverse("invoice-gst-summary"), {
            "business_id": self.business.id, "start_date": "2026-08-01", "end_date": "2026-08-31"}).data
        self.assertEqual([float(s["taxable"]) for s in data["rate_slabs"]["outward"]], [float(D(old["taxable"]))])


class TwoALotPurchaseTest(BaseAPITestCase):
    """A GSTR-2A purchase (review of G6, round 2): one lot whose value holds the supplier's rounding."""

    LOT = CASES["lines"][4]

    def setUp(self):
        super().setUp()
        supplier = Customer.objects.create(name="SURAT REFINERY", gst_number="24CCCCC0000C1Z5", state_name="GUJARAT")
        self.purchase = Invoice.objects.create(workspace_id=1, business=self.business, customer=supplier, invoice_number="2A-1",
                                               invoice_date="2026-07-15", type_of_invoice="inward", total_amount=D(self.LOT["amount"]))
        LineItem.objects.create(workspace_id=1, invoice=self.purchase, customer=supplier, product_name="GSTR-2A import", hsn_code="",
                                gst_tax_rate=D("0.03"), unit="lot",
                                **{k: D(self.LOT[k]) for k in ("quantity", "rate", "amount", "cgst", "sgst", "igst")})

    def test_its_taxable_is_the_2as(self):
        period = {"business_id": self.business.id, "start_date": "2026-07-01", "end_date": "2026-07-31"}
        taxable = float(D(self.LOT["taxable"]))
        page = self.client.get(reverse("invoice-gst-summary"), period).data
        self.assertEqual([float(s["taxable"]) for s in page["rate_slabs"]["inward"]], [taxable])
        export = self.client.get(reverse("invoice-gstr-export"), period).data
        self.assertEqual([row["taxable_value"] for row in export["gstr2b"]["inward_invoices"]], [taxable])
        from billing.api.serializers import InwardBillListSerializer

        self.assertEqual(InwardBillListSerializer(Invoice.objects.get(pk=self.purchase.pk)).data["taxable"], self.LOT["taxable"])


@skipUnless(connection.vendor == "postgresql", "SQLite's ROUND rounds the double: 28.165 comes out 28.16")
class ReturnsRoundLikeTheBillTest(BaseAPITestCase):
    """The returns' SQL rounds each line as line_taxable does, ties half up (review of G6, round 3). Postgres rounds
    the exact numeric, as CircleCI runs it; SQLite, where these tests run locally, can't show it."""

    def setUp(self):
        super().setUp()
        buyer = Customer.objects.create(name="LOCAL BUYER", state_name="MAHARASHTRA")
        self.sale = Invoice.objects.create(workspace_id=1, business=self.business, customer=buyer, invoice_number="TIE-1",
                                           invoice_date="2026-07-15", type_of_invoice="outward", total_amount=D("0"))
        for case in CASES["lines"]:
            LineItem.objects.create(workspace_id=1, invoice=self.sale, customer=buyer, product_name=case["case"][:255], hsn_code="711319",
                                    gst_tax_rate=D("0.03"), unit=case["unit"],
                                    **{k: D(case[k]) for k in ("quantity", "rate", "amount", "cgst", "sgst", "igst")})

    def test_each_line(self):
        rows = LineItem.objects.filter(invoice=self.sale).annotate(taxable=line_taxable_expr()).order_by("id")
        self.assertEqual([(r.product_name, r.taxable) for r in rows], [(c["case"], D(c["taxable"])) for c in CASES["lines"]])

    def test_the_gst_page(self):
        data = self.client.get(reverse("invoice-gst-summary"), {
            "business_id": self.business.id, "start_date": "2026-07-01", "end_date": "2026-07-31"}).data
        self.assertEqual([D(str(s["taxable"])) for s in data["rate_slabs"]["outward"]], [sum(D(c["taxable"]) for c in CASES["lines"])])
