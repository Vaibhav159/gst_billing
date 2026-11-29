from django.urls import reverse
from rest_framework import status

from billing.models import Business
from billing.tests.test_base import BaseAPITestCase


class BusinessAPITestCase(BaseAPITestCase):
    """Test case for Business API endpoints."""

    def test_list_businesses(self):
        """Test retrieving a list of businesses."""
        url = reverse("business-list")
        response = self.client.get(url)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["count"], 1)
        self.assertEqual(response.data["results"][0]["name"], "Test Business")
        self.assertEqual(response.data["results"][0]["gst_number"], "22AAAAA0000A1Z5")

    def test_retrieve_business(self):
        """Test retrieving a single business."""
        url = reverse("business-detail", args=[self.business.id])
        response = self.client.get(url)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["name"], "Test Business")
        self.assertEqual(response.data["gst_number"], "22AAAAA0000A1Z5")
        self.assertEqual(response.data["state_name"], "MAHARASHTRA")
        self.assertEqual(response.data["mobile_number"], "9876543210")

    def test_create_business(self):
        """Test creating a new business."""
        url = reverse("business-list")
        data = {
            "name": "New Business",
            "address": "789 New Street",
            "gst_number": "22CCCCC0000C1Z5",
            "state_name": "GUJARAT",
            "mobile_number": "9876543212",
            "pan_number": "FGHIJ5678K",
            "bank_name": "New Bank",
            "bank_account_number": "0987654321",
            "bank_ifsc_code": "NEW0001234",
            "bank_branch_name": "New Branch",
        }
        response = self.client.post(url, data, format="json")

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, msg=response.json())
        self.assertEqual(Business.objects.count(), 2)
        self.assertEqual(response.data["name"], "New Business")
        self.assertEqual(response.data["gst_number"], "22CCCCC0000C1Z5")

    def test_update_business(self):
        """Test updating an existing business."""
        url = reverse("business-detail", args=[self.business.id])
        data = {
            "name": "Updated Business",
            "address": "123 Test Street",
            "gst_number": "22AAAAA0000A1Z5",
            "state_name": "DELHI",
            "mobile_number": "9876543210",
        }
        response = self.client.put(url, data, format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK, msg=response.json())
        self.business.refresh_from_db()
        self.assertEqual(self.business.name, "Updated Business")
        self.assertEqual(self.business.state_name, "DELHI")

    def test_partial_update_business(self):
        """Test partially updating an existing business."""
        url = reverse("business-detail", args=[self.business.id])
        data = {"name": "Partially Updated Business"}
        response = self.client.patch(url, data, format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.business.refresh_from_db()
        self.assertEqual(self.business.name, "Partially Updated Business")
        self.assertEqual(self.business.gst_number, "22AAAAA0000A1Z5")  # Unchanged

    def test_delete_business(self):
        """A business with invoices is protected (audit C3); an empty one deletes."""
        url = reverse("business-detail", args=[self.business.id])
        response = self.client.delete(url)
        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(Business.objects.count(), 1)

        self.invoice.delete()
        response = self.client.delete(url)
        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(Business.objects.count(), 0)

    def test_search_business(self):
        """Test searching for businesses."""
        # Create another business for testing search
        Business.objects.create(
            name="Another Business",
            address="456 Another Street",
            gst_number="22DDDDD0000D1Z5",
        )

        url = reverse("business-list") + "?search=Test"
        response = self.client.get(url)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["count"], 1)
        self.assertEqual(response.data["results"][0]["name"], "Test Business")

        url = reverse("business-list") + "?search=Another"
        response = self.client.get(url)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["count"], 1)
        self.assertEqual(response.data["results"][0]["name"], "Another Business")


class UniqueCustomersTest(BaseAPITestCase):
    """The firms list's "Customers" tile counts each customer once (D-27): it added up each firm's own count, so a
    customer who buys from two firms counted twice under "unique customers"."""

    def setUp(self):
        super().setUp()
        from billing.models import Business, Customer

        self.second = Business.objects.create(name="Second Firm", address="Jaipur", gst_number="08BBBBB0000B1Z5",
                                              mobile_number="9876543219")
        both = Customer.objects.create(name="BUYS FROM BOTH")
        both.businesses.add(self.business, self.second)
        Customer.objects.create(name="SECOND ONLY").businesses.add(self.second)
        # On file but linked to no firm: no firm's customer.
        Customer.objects.create(name="NO FIRM")

    ASK = {"unique_customers": "1"}

    def listed(self, **params):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        with CaptureQueriesContext(connection) as queries:
            resp = self.client.get(reverse("business-list"), params)
        self.assertEqual(resp.status_code, 200)
        # A count read from the customers themselves; the page's own query counts each firm's from the firms.
        counted = [q["sql"] for q in queries if 'FROM "billing_customer" ' in q["sql"] and "COUNT(" in q["sql"].upper()]
        return resp.data, len(queries), counted

    def test_each_customer_once_across_the_firms(self):
        data = self.client.get(reverse("business-list"), self.ASK).data
        # The fixture's customer is the first firm's.
        self.assertEqual(sorted(r["customer_count"] for r in data["results"]), [2, 2])
        self.assertEqual(data["unique_customers"], 3)

    def test_over_every_firm_listed_not_the_page(self):
        data = self.client.get(reverse("business-list"), {"page_size": 1, **self.ASK}).data
        self.assertEqual(len(data["results"]), 1)
        self.assertEqual(data["unique_customers"], 3)

    def test_the_firms_the_search_finds(self):
        data = self.client.get(reverse("business-list"), {"search": "Second", **self.ASK}).data
        self.assertEqual(data["unique_customers"], 2)

    def test_in_one_query(self):
        _, _, counted = self.listed(**self.ASK)
        self.assertEqual(len(counted), 1, counted)

    def test_only_when_asked(self):
        # About 25 screens list the firms, and only the firms page shows the count (round-2 review S-7): each paid for
        # it with one more query.
        plain, plain_queries, plain_counted = self.listed()
        asked, asked_queries, asked_counted = self.listed(**self.ASK)
        self.assertNotIn("unique_customers", plain)
        self.assertEqual(plain_counted, [])
        self.assertEqual((asked["unique_customers"], len(asked_counted)), (3, 1))
        self.assertEqual(asked_queries, plain_queries + 1)
        self.assertEqual(plain["results"], asked["results"])
