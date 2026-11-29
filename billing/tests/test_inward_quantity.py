"""Add Inward Bill refuses a line of no quantity, or less (breaker walkthrough W-12).

A line of -1 was booked with negative tax, lowering the purchase from Rs 15,244 to Rs 7,622 and its credit with it,
and a 0 was kept as a Rs 0 line: the purchase no longer matched the supplier's GSTR-1, and nothing was said.
"""

import json
from decimal import Decimal

from django.urls import reverse

from billing.constants import INVOICE_TYPE_INWARD
from billing.models import Customer, Invoice
from billing.tests.test_base import BaseAPITestCase


def line(quantity, rate="10000"):
    return {"product_name": "Silver", "hsn_code": "711319", "quantity": quantity, "rate": rate, "gst_tax_rate": "0",
            "unit": "gms"}


class InwardQuantityTest(BaseAPITestCase):
    def _create(self, *lines, number="Q-1"):
        return self.client.post(reverse("inward-bill-list"), {
            "business_id": self.business.id, "supplier_name": "SHREE JEWELS", "invoice_number": number,
            "invoice_date": "2026-05-05", "lines": json.dumps(list(lines))})

    def _booked(self):
        return Invoice.objects.filter(type_of_invoice=INVOICE_TYPE_INWARD, invoice_number__startswith="Q-")

    def test_a_negative_quantity_is_refused_naming_its_line(self):
        resp = self._create(line("-1"))
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertEqual(resp.data, {"error": "Line 1: the quantity must be more than 0."})

    def test_a_zero_quantity_is_refused(self):
        # As the page sends a blank one, and spelt other ways.
        for quantity in ("0", "0.000", "-0", ""):
            resp = self._create(line(quantity))
            self.assertEqual(resp.status_code, 400, (quantity, resp.data))
            self.assertEqual(resp.data, {"error": "Line 1: the quantity must be more than 0."}, quantity)

    def test_each_line_refused_is_named(self):
        resp = self._create(line("2"), line("0"), line("1.5"), line("-3"))
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertEqual(resp.data, {"error": "Line 2, 4: the quantity must be more than 0."})

    def test_refused_it_books_nothing_and_adds_no_supplier(self):
        self._create(line("1"), line("-1"))
        self.assertFalse(self._booked().exists())
        self.assertFalse(Customer.objects.filter(name="SHREE JEWELS").exists())

    def test_a_quantity_that_is_0_at_three_decimals_is_refused(self):
        # The walkthrough re-check's WK-6: "0.0004", a slip for 0.4, was stored as 0.000 beside its Rs 40, and "1e-5"
        # the same; "0.0005" was 0.001 on Postgres and 0.000 on SQLite. The column keeps 3 decimals.
        for quantity in ("0.0004", "1e-5", "0.0005", "0.00049"):
            resp = self._create(line(quantity, rate="100000"))
            self.assertEqual(resp.status_code, 400, (quantity, resp.data))
            self.assertEqual(resp.data, {"error": "Line 1: the quantity must be more than 0."}, quantity)
        self.assertFalse(self._booked().exists())

    def test_the_smallest_weight_a_line_keeps_is_booked(self):
        resp = self._create(line("0.001"))
        self.assertEqual(resp.status_code, 201, resp.data)
        self.assertEqual(self._booked().get().lineitem_set.get().quantity, Decimal("0.001"))

    def test_a_quantity_that_isnt_a_number_keeps_its_own_words(self):
        resp = self._create(line("-1,0"))
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertIn("isn't a number", resp.data["error"])


class InwardRateTest(BaseAPITestCase):
    """W-12's twin: a negative rate gave negative tax, as W-12's quantity did. A rate of 0 is a free item, no tax."""

    _create, _booked = InwardQuantityTest._create, InwardQuantityTest._booked

    def test_a_negative_rate_is_refused_naming_its_line(self):
        resp = self._create(line("1"), line("2", rate="-100"), line("1", rate="0"), line("3", rate="-0.5"))
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertEqual(resp.data, {"error": "Line 2, 4: the rate can't be less than 0."})
        self.assertFalse(self._booked().exists())
        self.assertFalse(Customer.objects.filter(name="SHREE JEWELS").exists())

    def test_a_rate_of_nought_is_kept_a_free_item_with_no_tax(self):
        resp = self.client.post(reverse("inward-bill-list"), {
            "business_id": self.business.id, "supplier_name": "SHREE JEWELS", "supplier_gstin": "22DDDDD0000D1Z5",
            "invoice_number": "Q-1", "invoice_date": "2026-05-05",
            "lines": json.dumps([{**line("2", rate="0"), "gst_tax_rate": "0.03"}, line("1", rate="-0")])})
        self.assertEqual(resp.status_code, 201, resp.data)
        self.assertEqual(sorted(self._booked().get().lineitem_set.values_list("rate", "amount", "cgst", "sgst", "igst")),
                         [(Decimal("0"),) * 5] * 2)
