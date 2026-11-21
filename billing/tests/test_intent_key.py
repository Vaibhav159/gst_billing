"""One intent, one bill on `POST invoices/` (breaker walkthrough W-1 and W-8; contract notes/pr2/walk-fixes/CONTRACT.md).

A save whose answer was lost could be sent again, and nothing tied the two together: a restored device copy took the
next number and booked the sale again (W-1), and after a lost answer the 409 never said the bill went in (W-8).
"""

from django.urls import reverse

from billing.constants import INVOICE_TYPE_OUTWARD
from billing.models import Customer, Invoice
from billing.tests.test_base import BaseAPITestCase

LINE = {"product_name": "Gold Ring", "hsn_code": "711319", "gst_tax_rate": "0.03", "quantity": "1", "rate": "10000",
        "cgst": "150", "sgst": "150", "igst": "0", "amount": "10300", "unit": "gms"}


class IntentTestCase(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.patel = Customer.objects.create(name="Patel Diamonds", gst_number="22CCCCC0000C1Z5",
                                             state_name="MAHARASHTRA")
        self.patel.businesses.add(self.business)

    def _sale(self, number="81", day="2026-09-14", **extra):
        return {"business": self.business.id, "customer": self.patel.id, "invoice_number": number,
                "invoice_date": day, "type_of_invoice": INVOICE_TYPE_OUTWARD, "payment_mode": "cash",
                "line_items": [LINE], **extra}

    def _post(self, **extra):
        return self.client.post(reverse("invoice-list"), self._sale(**extra), format="json")


class SaleNumberClashWordsTest(IntentTestCase):
    """W-8: the sale's 409 names the bill on file, so a lost answer is seen to have gone in (contract §3)."""

    def test_the_409_names_the_bill_on_file(self):
        self.assertEqual(self._post().status_code, 201)
        resp = self._post(day="2026-10-01")
        self.assertEqual(resp.status_code, 409, resp.data)
        self.assertEqual(resp.data["error"], "duplicate_invoice_number")
        self.assertEqual(resp.data["detail"], "An outward invoice with this number already exists for this business "
                                              "in the same financial year: bill 81 of 14-09-2026 for Patel Diamonds.")

    def test_the_party_is_as_on_the_bill(self):
        first = self._post()
        Invoice.objects.filter(pk=first.data["id"]).update(party_name="PATEL DIAMONDS (KALBADEVI)")
        resp = self._post(day="2026-10-01")
        self.assertTrue(resp.data["detail"].endswith("for PATEL DIAMONDS (KALBADEVI)."), resp.data)
