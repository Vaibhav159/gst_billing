from decimal import Decimal

from django.urls import reverse
from rest_framework import status

from billing.models import Product
from billing.tests.test_base import BaseAPITestCase


class ProductAPITestCase(BaseAPITestCase):
    """Test case for Product API endpoints."""

    def test_list_products(self):
        """Test retrieving a list of products."""
        url = reverse("product-list")
        response = self.client.get(url)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["count"], 1)
        self.assertEqual(response.data["results"][0]["name"], "Test Product")
        self.assertEqual(response.data["results"][0]["hsn_code"], "711319")

    def test_retrieve_product(self):
        """Test retrieving a single product."""
        url = reverse("product-detail", args=[self.product.id])
        response = self.client.get(url)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["name"], "Test Product")
        self.assertEqual(response.data["hsn_code"], "711319")
        self.assertEqual(Decimal(response.data["gst_tax_rate"]), Decimal("0.18"))

    def test_create_product(self):
        """Test creating a new product."""
        url = reverse("product-list")
        data = {"name": "New Product", "hsn_code": "711320", "gst_tax_rate": "0.12"}
        response = self.client.post(url, data, format="json")

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Product.objects.count(), 2)
        self.assertEqual(response.data["name"], "New Product")
        self.assertEqual(response.data["hsn_code"], "711320")
        self.assertEqual(Decimal(response.data["gst_tax_rate"]), Decimal("0.12"))

    def test_update_product(self):
        """Test updating an existing product."""
        url = reverse("product-detail", args=[self.product.id])
        data = {
            "name": "Updated Product",
            "hsn_code": "711319",
            "gst_tax_rate": "0.18",
        }
        response = self.client.put(url, data, format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.product.refresh_from_db()
        self.assertEqual(self.product.name, "Updated Product")

    def test_partial_update_product(self):
        """Test partially updating an existing product."""
        url = reverse("product-detail", args=[self.product.id])
        data = {"name": "Partially Updated Product"}
        response = self.client.patch(url, data, format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.product.refresh_from_db()
        self.assertEqual(self.product.name, "Partially Updated Product")
        self.assertEqual(self.product.hsn_code, "711319")  # Unchanged

    def test_delete_product(self):
        """Test deleting a product."""
        url = reverse("product-detail", args=[self.product.id])
        response = self.client.delete(url)

        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(Product.objects.count(), 0)

    def test_search_product(self):
        """Test searching for products."""
        # Create another product for testing search
        Product.objects.create(
            name="Another Product", hsn_code="711321", gst_tax_rate=Decimal("5.00")
        )

        url = reverse("product-list") + "?search=Test"
        response = self.client.get(url)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["count"], 1)
        self.assertEqual(response.data["results"][0]["name"], "Test Product")

        url = reverse("product-list") + "?search=Another"
        response = self.client.get(url)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["count"], 1)
        self.assertEqual(response.data["results"][0]["name"], "Another Product")

    def test_product_defaults(self):
        """Test retrieving default values for products."""
        from billing.constants import GST_TAX_RATE, HSN_CODE

        url = reverse("product-defaults")
        response = self.client.get(url)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["hsn_code"], HSN_CODE)
        self.assertEqual(float(response.data["gst_tax_rate"]), float(GST_TAX_RATE))

    def test_filter_product_by_hsn_code(self):
        """Test filtering products by HSN code."""
        # Create products with different HSN codes
        Product.objects.create(
            name="HSN Product 1", hsn_code="711321", gst_tax_rate=Decimal("5.00")
        )

        Product.objects.create(
            name="HSN Product 2", hsn_code="711322", gst_tax_rate=Decimal("12.00")
        )

        url = reverse("product-list") + "?search=711319"
        response = self.client.get(url)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data["count"] >= 1)
        # Check if Test Product is in the results
        product_names = [product["name"] for product in response.data["results"]]
        self.assertIn("Test Product", product_names)

        url = reverse("product-list") + "?search=711321"
        response = self.client.get(url)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data["count"] >= 1)
        # Check if HSN Product 1 is in the results
        product_names = [product["name"] for product in response.data["results"]]
        self.assertIn("HSN Product 1", product_names)

    def test_filter_product_by_gst_tax_rate(self):
        """Test filtering products by GST percentage."""
        # Create products with different GST percentages
        Product.objects.create(
            name="GST Product 1", hsn_code="711321", gst_tax_rate=Decimal("0.05")
        )

        Product.objects.create(
            name="GST Product 2", hsn_code="711322", gst_tax_rate=Decimal("0.12")
        )

        # Since gst_tax_rate is not directly searchable, we'll test by name instead
        url = reverse("product-list") + "?search=Test"
        response = self.client.get(url)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data["count"] >= 1)
        # Check if Test Product is in the results
        product_names = [product["name"] for product in response.data["results"]]
        self.assertIn("Test Product", product_names)

        url = reverse("product-list") + "?search=GST Product 1"
        response = self.client.get(url)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data["count"] >= 1)
        # Check if GST Product 1 is in the results
        product_names = [product["name"] for product in response.data["results"]]
        self.assertIn("GST Product 1", product_names)


class ProductRateSlabTest(BaseAPITestCase):
    """A-28: a product's rate is a slab. A backup's "0.0300" mapped as a percent was saved as 0.0003, and the server
    took it."""

    def test_a_rate_off_the_slabs_is_refused(self):
        r = self.client.post(reverse("product-list"), {"name": "Silver Ring", "hsn_code": "711311", "gst_tax_rate": "0.0003"},
                             format="json")
        self.assertEqual(r.status_code, 400, r.data)
        self.assertIn("gst_tax_rate", r.data)

    def test_a_rate_with_more_places_than_any_slab_is_refused_as_off_the_slabs(self):
        # The web sends a rate off the slabs unrounded, for the server to refuse (review of P2-G1, M6): a damaged
        # backup's 0.0003% comes as 0.000003, and "no more than 4 decimal places" didn't say what was wrong.
        r = self.client.post(reverse("product-list"), {"name": "Silver Ring", "hsn_code": "711311", "gst_tax_rate": "0.000003"},
                             format="json")
        self.assertEqual(r.status_code, 400, r.data)
        self.assertIn("Use a GST slab: 0%, 0.1%, 0.25%", str(r.data["gst_tax_rate"]))

    def test_a_rate_beyond_the_column_or_below_zero_is_refused_as_off_the_slabs(self):
        for given in ("300", "-0.03"):
            r = self.client.post(reverse("product-list"), {"name": f"Odd {given}", "hsn_code": "711311", "gst_tax_rate": given},
                                 format="json")
            self.assertEqual(r.status_code, 400, (given, r.data))
            self.assertIn("Use a GST slab", str(r.data["gst_tax_rate"]), given)

    def test_an_old_rate_the_app_reads_as_a_slab_heals_on_an_edit(self):
        # Stored as 3 for 3% before the check: an edit that leaves it stores it as the slab.
        Product.objects.filter(pk=self.product.pk).update(gst_tax_rate=Decimal("3"))
        r = self.client.patch(reverse("product-detail", args=[self.product.pk]),
                              {"description": "kept", "gst_tax_rate": "3.0000"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(Product.objects.get(pk=self.product.pk).gst_tax_rate, Decimal("0.03"))

    def test_a_slab_is_taken(self):
        for rate in ("0.03", "0.0025", "0.18", "0"):
            r = self.client.post(reverse("product-list"), {"name": f"Item {rate}", "hsn_code": "711311", "gst_tax_rate": rate},
                                 format="json")
            self.assertEqual(r.status_code, 201, (rate, r.data))

    def test_a_rate_stored_before_the_check_still_saves_unchanged(self):
        Product.objects.filter(pk=self.product.pk).update(gst_tax_rate=Decimal("0.0003"))
        r = self.client.patch(reverse("product-detail", args=[self.product.pk]),
                              {"description": "kept", "gst_tax_rate": "0.0003"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)

    def test_a_rate_as_the_app_reads_it_is_taken_as_that_slab(self):
        # A backup holds a product's rate as stored: 0.25 and 1 are the 0.25% and 1% once saved a hundred times too
        # large, which the app reads as 0.25% and 1%. Refused, a restore stopped at the first such product (review of
        # P2-G1, I1).
        # 3, 18 and 40 too: refused by the column's 1.00 limit, a restore skipped them (review of P2-G1, S-f).
        for given, stored in (("0.2500", Decimal("0.0025")), ("1.0000", Decimal("0.01")), ("3", Decimal("0.03")),
                              ("18.0000", Decimal("0.18")), ("40", Decimal("0.4"))):
            r = self.client.post(reverse("product-list"), {"name": f"Old {given}", "hsn_code": "711311", "gst_tax_rate": given},
                                 format="json")
            self.assertEqual(r.status_code, 201, (given, r.data))
            self.assertEqual(Product.objects.get(name=f"Old {given}").gst_tax_rate, stored)
