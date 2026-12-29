"""The bill form's door refuses a line of no quantity, or less (the walkthrough re-check's WK-5; W-12's twin).

`POST invoices/` booked a purchase line of quantity -1, its CGST and SGST -150, at -Rs 10,300, cutting the input credit
as W-12 did on Add Inward Bill, and a 0 as a Rs 0 line; a sale's line the same way lowered output tax. The page can't
send either (it sends 1 for a 0, and drops a minus), but a script or an old tab's bundle can. The form's line builder
now refuses a new or changed line whose quantity is 0 or less, in W-12's words, on create and on update_line_items
alike. A stored line the edit leaves as it was isn't asked again.
"""

from decimal import Decimal as D

from django.urls import reverse

from billing.constants import INVOICE_TYPE_INWARD, INVOICE_TYPE_OUTWARD
from billing.models import Invoice, LineItem
from billing.tests.test_base import BaseAPITestCase

LINE = {"product_name": "Gold Ring", "hsn_code": "711319", "gst_tax_rate": "0.03", "quantity": "1", "rate": "10000",
        "cgst": "150", "sgst": "150", "igst": "0", "amount": "10300", "unit": "gms"}
MINUS = {**LINE, "quantity": "-1", "cgst": "-150", "sgst": "-150", "amount": "-10300"}
NOUGHT = {**LINE, "quantity": "0", "cgst": "0", "sgst": "0", "amount": "0"}


class CreateTest(BaseAPITestCase):
    def _post(self, *lines, kind=INVOICE_TYPE_INWARD, number="E-Q1"):
        return self.client.post(reverse("invoice-list"), {
            "business": self.business.id, "customer": self.customer.id, "invoice_number": number,
            "invoice_date": "2026-09-14", "type_of_invoice": kind, "line_items": list(lines)}, format="json")

    def _refused(self, resp, words="Line 1: the quantity must be more than 0."):
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertEqual(resp.data, {"line_items": words})

    def test_a_purchase_line_of_minus_one_or_nought_is_refused_and_nothing_is_booked(self):
        for line in (MINUS, NOUGHT, {**NOUGHT, "quantity": "0.000"}, {**NOUGHT, "quantity": "-0"}):
            with self.subTest(quantity=line["quantity"]):
                self._refused(self._post(line))
        self.assertFalse(Invoice.objects.filter(invoice_number="E-Q1").exists())

    def test_a_sale_line_the_same(self):
        self._refused(self._post(MINUS, kind=INVOICE_TYPE_OUTWARD))
        self.assertFalse(Invoice.objects.filter(invoice_number="E-Q1").exists())

    def test_each_line_refused_is_named(self):
        self._refused(self._post(LINE, NOUGHT, LINE, MINUS), "Line 2, 4: the quantity must be more than 0.")

    def test_what_the_page_sends_still_books(self):
        # A line with no quantity is 1, as the form's builder has always read it; the smallest weight a line keeps.
        for n, line in enumerate(({k: v for k, v in LINE.items() if k != "quantity"},
                                  {**LINE, "quantity": "0.001", "rate": "100000", "cgst": "1.5", "sgst": "1.5",
                                   "amount": "103"})):
            with self.subTest(line=line):
                resp = self._post(line, number=f"E-OK{n}")
                self.assertEqual(resp.status_code, 201, resp.data)


class EditTest(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.bill = Invoice.objects.create(business=self.business, customer=self.customer, invoice_number="E-1",
                                           invoice_date="2026-09-14", type_of_invoice=INVOICE_TYPE_INWARD)
        # A line stored before any door refused it: 0.0004 g read as 0.000 beside its Rs 40.
        self.stored = LineItem.objects.create(invoice=self.bill, customer=self.customer, product_name="Silver",
                                              hsn_code="711311", quantity=D("0"), rate=D("100000"),
                                              gst_tax_rate=D("0"), cgst=D("0"), sgst=D("0"), igst=D("0"),
                                              amount=D("40"), unit="gms")

    def _edit(self, *lines):
        return self.client.post(reverse("invoice-update-line-items", args=[self.bill.id]),
                                {"invoice": {"payment_mode": "bank"}, "line_items": list(lines)}, format="json")

    def _kept(self):
        return {"product_name": "Silver", "hsn_code": "711311", "gst_tax_rate": "0", "quantity": "0", "rate": "100000",
                "cgst": "0", "sgst": "0", "igst": "0", "amount": "40", "unit": "gms", "stored_line_id": str(self.stored.pk)}

    def test_a_line_changed_to_nought_or_less_is_refused_and_the_lines_stay(self):
        for line in (MINUS, NOUGHT):
            with self.subTest(quantity=line["quantity"]):
                resp = self._edit(self._kept(), line)
                self.assertEqual(resp.status_code, 400, resp.data)
                self.assertEqual(resp.data, {"line_items": "Line 2: the quantity must be more than 0."})
                self.assertEqual(list(self.bill.lineitem_set.values_list("pk", flat=True)), [self.stored.pk])

    def test_a_stored_line_the_edit_leaves_as_it_was_is_not_asked_again(self):
        resp = self._edit(self._kept(), LINE)
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(sorted(self.bill.lineitem_set.values_list("quantity", "amount")),
                         [(D("0"), D("40")), (D("1"), D("10300"))])
