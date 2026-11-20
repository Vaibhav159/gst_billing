"""The CSV import of products: the type the screen sends (review of M27), and a rate as a slab (P2-G1).

M27's invoice half (the file's own rate and HSN, bill numbers as written, no empty invoice) went with the CSV invoice
route: invoices come in through bulk import, as an .xlsx's do, which keeps those rules (review of P2-G3a, R0).
"""

from decimal import Decimal as D

from django.test import TestCase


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
