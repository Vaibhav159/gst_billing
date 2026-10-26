"""M27: the CSV invoice import books what its own columns say.

It ignored the file's gst_tax_rate and hsn_code and took the product master
(or the 3% / 711319 default): a loose diamond at 0.0025 for a product not in
the master was stored at 3% under 711319 (Rs 3,000 of tax instead of 250).
One blank number made pandas read the column as floats, so "101" became
"101.0", which GSTR-1 rejects and the duplicate check misses. An invoice
whose lines all failed was left behind empty.
"""

from decimal import Decimal as D

from django.test import TestCase

from billing.models import Business, Customer, Invoice
from billing.utils import process_invoice_csv

HEADER = "invoice_number,invoice_date,customer_name,product_name,quantity,rate,hsn_code,gst_tax_rate\n"


class CsvImportMoneyTest(TestCase):
    def setUp(self):
        self.biz = Business.objects.create(name="LODHA JEWELLERS", gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")
        self.buyer = Customer.objects.create(name="LOCAL BUYER", state_name="RAJASTHAN")
        self.buyer.businesses.add(self.biz)

    def _import(self, rows):
        return process_invoice_csv((HEADER + rows).encode(), self.biz.id)

    def test_the_rows_own_rate_and_hsn_are_used(self):
        self._import("D-1,2026-05-10,LOCAL BUYER,Loose diamond,1,100000,7102,0.0025\n")
        li = Invoice.objects.get(invoice_number="D-1").lineitem_set.get()
        self.assertEqual((li.gst_tax_rate, li.hsn_code), (D("0.0025"), "7102"))
        self.assertEqual(li.cgst + li.sgst, D("250"))

    def test_bill_numbers_stay_as_written_when_one_is_blank(self):
        result = self._import(
            "101,2026-05-10,LOCAL BUYER,Silver,1,1000,711311,0.03\n"
            ",2026-05-10,LOCAL BUYER,Silver,1,1000,711311,0.03\n"
            "102,2026-05-10,LOCAL BUYER,Silver,1,1000,711311,0.03\n"
        )
        self.assertEqual(sorted(Invoice.objects.values_list("invoice_number", flat=True)), ["101", "102"])
        self.assertTrue(result["errors"])  # the blank one is reported

    def test_an_invoice_whose_lines_all_fail_is_not_left_empty(self):
        result = self._import("E-1,2026-05-10,LOCAL BUYER,Silver,abc,1000,711311,0.03\n")
        self.assertFalse(Invoice.objects.filter(invoice_number="E-1").exists())
        self.assertTrue(any("E-1" in e for e in result["errors"]), result["errors"])


    def test_a_rate_written_as_a_percent_is_read(self):
        # Review of M27: "3%" failed each line with a raw "ConversionSyntax"
        # (the product CSV already read it).
        result = self._import("P-1,2026-05-10,LOCAL BUYER,Silver,1,1000,711311,3%\n"
                              "P-2,2026-05-10,LOCAL BUYER,Loose diamond,1,100000,7102,0.25%\n")
        self.assertEqual(result["errors"], [])
        self.assertEqual(Invoice.objects.get(invoice_number="P-1").lineitem_set.get().gst_tax_rate, D("0.03"))
        self.assertEqual(Invoice.objects.get(invoice_number="P-2").lineitem_set.get().gst_tax_rate, D("0.0025"))


class CsvImportScreenTypeTest(TestCase):
    """Review of M27: the import screen sends what it imports as `type`, but
    the view read `import_type`, defaulting to "invoice". A product or
    customer CSV uploaded from the app was processed as invoices: a 400 for
    want of a business, or rows of errors once one was picked."""

    def test_the_type_the_screen_sends_is_the_type_imported(self):
        from django.contrib.auth.models import Group, User
        from django.core.files.uploadedfile import SimpleUploadedFile
        from django.urls import reverse
        from rest_framework.test import APIClient

        from billing.models import Product

        user = User.objects.create_user(username="csv_editor", password="pw")
        user.groups.add(Group.objects.get_or_create(name="editor")[0])
        client = APIClient()
        client.force_authenticate(user=user)
        csv = b"name,hsn_code,gst_tax_rate,description\nCSV PRODUCT,711319,0.03,ok\n"
        r = client.post(reverse("csv-import"), {"type": "product",
                                               "file": SimpleUploadedFile("p.csv", csv, content_type="text/csv")},
                        format="multipart")
        self.assertEqual(r.status_code, 201, getattr(r, "data", None))
        self.assertTrue(Product.objects.filter(name="CSV PRODUCT").exists())


class ProductCsvSlabTest(TestCase):
    """A product CSV's rate is a slab (review of P2-G1, I3): 0.0003, 0.3 and "7%" were saved at 0.03%, 30% and 7%,
    and reached bills through the product's rate. The API refuses them."""

    def test_an_off_slab_rate_is_a_row_error_and_a_slab_is_taken(self):
        from billing.models import Product
        from billing.utils import process_product_csv

        csv = (b"name,hsn_code,gst_tax_rate\nTINY,711319,0.0003\nTHIRTY,711319,0.3\nSEVEN,711319,7%\n"
               b"GOLD,711319,0.03\nDIAMOND,710239,0.25\n")
        result = process_product_csv(csv)
        self.assertEqual(sorted(Product.objects.values_list("name", flat=True)), ["DIAMOND", "GOLD"])
        self.assertEqual(Product.objects.get(name="DIAMOND").gst_tax_rate, D("0.0025"))
        self.assertEqual(len(result["errors"]), 3, result["errors"])
        for name, raw in (("TINY", "0.0003"), ("THIRTY", "0.3"), ("SEVEN", "7%")):
            self.assertTrue(any(f"'{name}'" in e and f"'{raw}'" in e and "isn't a GST slab" in e for e in result["errors"]),
                            (name, result["errors"]))


class CsvInvoiceUnitQueriesTest(TestCase):
    """The CSV invoice import builds each line apart: the product-unit lookup ran once a line, though the import holds
    each line's product already (review of P2-G1, M5)."""

    def test_a_lines_unit_is_its_products_with_no_lookup_a_line(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        from billing.models import LineItem, Product

        biz = Business.objects.create(name="CSV FIRM", gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")
        buyer = Customer.objects.create(name="CSV BUYER", state_name="RAJASTHAN")
        buyer.businesses.add(biz)
        Product.objects.create(name="Diamond", hsn_code="710239", gst_tax_rate=D("0.0025"), default_unit="ct")
        rows = "".join(f"C-1,2026-07-15,CSV BUYER,Diamond,{n},50000,710239,0.0025\n" for n in range(1, 7))
        csv = ("invoice_number,invoice_date,customer_name,product_name,quantity,rate,hsn_code,gst_tax_rate\n" + rows).encode()
        with CaptureQueriesContext(connection) as queries:
            process_invoice_csv(csv, biz.id)
        self.assertEqual(set(LineItem.objects.values_list("unit", flat=True)), {"ct"})
        lookups = [q["sql"] for q in queries.captured_queries if "billing_product" in q["sql"] and "LOWER" in q["sql"].upper()]
        self.assertEqual(lookups, [])

    def test_a_row_naming_its_product_in_another_case_takes_its_unit(self):
        # Found by its exact name only, "diamond" for "Diamond" took grams again (review of P2-G1, N4).
        from billing.models import LineItem, Product

        biz = Business.objects.create(name="CSV FIRM", gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")
        buyer = Customer.objects.create(name="CSV BUYER", state_name="RAJASTHAN")
        buyer.businesses.add(biz)
        Product.objects.create(name="Diamond", hsn_code="710239", gst_tax_rate=D("0.0025"), default_unit="ct")
        csv = (b"invoice_number,invoice_date,customer_name,product_name,quantity,rate,hsn_code,gst_tax_rate\n"
               b"C-2,2026-07-15,CSV BUYER,diamond,1,50000,710239,0.0025\n")
        process_invoice_csv(csv, biz.id)
        self.assertEqual(list(LineItem.objects.values_list("unit", flat=True)), ["ct"])
