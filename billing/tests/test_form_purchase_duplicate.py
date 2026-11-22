"""A purchase saved on the bill form is booked once for one supplier bill (breaker walkthrough W-2).

`POST invoices/` booked a purchase with no duplicate check: the database's number rule is for sales only, and the
form's amber line only warns. Five ordinary ways booked one supplier bill again, its input credit again (KIRAN
486/487, 498/499/500, 504/505, 553/555). Each way is a page trick; what reaches the server is the same bill posted
again, so that is what is tested. The door now refuses it as Add Inward Bill does, by `find_duplicate` under the
firm's lock (`lock_firms`), and `override_warnings` books it anyway. Contract: notes/pr2/walk-fixes/CONTRACT.md §2.
"""

import contextlib
import json
import threading
from unittest import mock, skipUnless

from django.contrib.auth.models import Group, User
from django.db import connection
from django.test import TransactionTestCase
from django.urls import reverse
from rest_framework.test import APIClient

from billing.constants import INVOICE_TYPE_INWARD, INVOICE_TYPE_OUTWARD
from billing.models import Business, Customer, Invoice
from billing.tests.test_base import BaseAPITestCase

LINE = {"product_name": "Gold Bar 24K", "hsn_code": "7108", "gst_tax_rate": "0.03", "quantity": "10",
        "rate": "7000", "cgst": "1050", "sgst": "1050", "igst": "0", "amount": "72100", "unit": "gms"}


def _purchase(business, supplier, number="SJ-101", day="2026-09-14", **extra):
    """The bill form's create for a purchase, as it posts it."""
    return {"business": business.id, "customer": supplier.id, "invoice_number": number, "invoice_date": day,
            "type_of_invoice": INVOICE_TYPE_INWARD, "payment_mode": "credit", "line_items": [LINE], **extra}


class FormPurchaseDuplicateTest(BaseAPITestCase):
    def _post(self, **extra):
        return self.client.post(reverse("invoice-list"), _purchase(self.business, self.customer, **extra), format="json")

    def _booked(self):
        return Invoice.objects.filter(business=self.business, type_of_invoice=INVOICE_TYPE_INWARD).count()

    def _assert_refused(self, resp, first, number="SJ-101"):
        self.assertEqual(resp.status_code, 409, resp.data)
        self.assertEqual(resp.data["error"], "duplicate")
        self.assertEqual(resp.data["detail"],
                         f"An inward bill #{number} from Test Customer already exists for Test Business.")
        bill = Invoice.objects.get(pk=first.data["id"])
        self.assertEqual(resp.data["existing"], {"id": bill.id, "invoice_number": bill.invoice_number,
                                                 "invoice_date": str(bill.invoice_date), "supplier": "Test Customer",
                                                 "total_amount": "72100.00"})
        self.assertEqual(self._booked(), 1)

    def test_a_retry_after_a_lost_answer_is_refused(self):
        # Way 1: "Create Failed (502)" after the server saved; Confirm & Save sends the same bill again.
        first = self._post()
        self.assertEqual(first.status_code, 201, first.data)
        self._assert_refused(self._post(), first)

    def test_the_same_bill_typed_in_two_tabs_is_refused(self):
        # Way 2: typed in each tab, so the second may differ in the lines or the payment.
        first = self._post()
        self.assertEqual(first.status_code, 201, first.data)
        other = {**LINE, "quantity": "2", "rate": "7200", "cgst": "216", "sgst": "216", "amount": "14832"}
        self._assert_refused(self._post(payment_mode="cash", line_items=[other]), first)

    def test_the_amber_line_ignored_is_refused(self):
        # Way 3: typed a third time, the number spelt another way: the rule is find_duplicate's, as on every
        # other purchase door ("SJ-101" and "SJ/101" are one bill).
        first = self._post()
        self.assertEqual(self._post().status_code, 409)
        self._assert_refused(self._post(invoice_number="SJ/101"), first, number="SJ/101")

    def test_a_refresh_then_restore_is_refused(self):
        # Way 4: the device copy restored after a refresh keeps the supplier's number, its date and its lines.
        first = self._post()
        self._assert_refused(self._post(invoice_number=" SJ-101 "), first)

    def test_a_purchase_draft_billed_in_two_tabs_is_refused(self):
        # Way 5: tab 2 keeps the draft's bill on the form and its Create posts it again.
        first = self._post()
        self._assert_refused(self._post(), first)

    def test_override_warnings_books_it_anyway(self):
        first = self._post()
        self.assertEqual(self._post().status_code, 409)
        again = self._post(override_warnings=True)
        self.assertEqual(again.status_code, 201, again.data)
        self.assertNotEqual(again.data["id"], first.data["id"])
        self.assertEqual(self._booked(), 2)

    def test_the_suppliers_number_in_another_financial_year_is_booked(self):
        # A series restarts in April.
        self.assertEqual(self._post().status_code, 201)
        resp = self._post(invoice_date="2027-04-05")
        self.assertEqual(resp.status_code, 201, resp.data)
        self.assertEqual(self._booked(), 2)

    def test_another_suppliers_same_number_is_booked(self):
        other = Customer.objects.create(name="SHREE JEWELS", gst_number="27AABCR1718E1ZP", state_name="MAHARASHTRA")
        other.businesses.add(self.business)
        self.assertEqual(self._post().status_code, 201)
        resp = self.client.post(reverse("invoice-list"), _purchase(self.business, other), format="json")
        self.assertEqual(resp.status_code, 201, resp.data)
        self.assertEqual(self._booked(), 2)

    def test_another_firms_same_supplier_bill_is_booked(self):
        firm = Business.objects.create(name="Second Firm", gst_number="22CCCCC0000C1Z5", state_name="MAHARASHTRA")
        self.customer.businesses.add(firm)
        self.assertEqual(self._post().status_code, 201)
        resp = self.client.post(reverse("invoice-list"), _purchase(firm, self.customer), format="json")
        self.assertEqual(resp.status_code, 201, resp.data)

    def test_sales_are_unchanged(self):
        # A sale's number is the firm's, checked by its own rule: an inward bill of that number is no clash.
        self.assertEqual(self._post().status_code, 201)
        resp = self._post(type_of_invoice=INVOICE_TYPE_OUTWARD)
        self.assertEqual(resp.status_code, 201, resp.data)

    def test_the_lock_comes_before_the_check(self):
        import billing.api.views as views

        order = []
        with mock.patch.object(views, "lock_firms", side_effect=lambda ids: order.append(("lock", ids)) or []), \
                mock.patch.object(views, "find_duplicate", side_effect=lambda *a, **k: order.append(("check",))):
            self.assertEqual(self._post().status_code, 201)
        self.assertEqual(order, [("lock", [self.business.id]), ("check",)])


class AddInwardBillExistingTest(BaseAPITestCase):
    """Add Inward Bill's own 409 names the bill on file too, so a page can link to it (contract §2)."""

    def test_its_409_carries_the_bill_on_file(self):
        payload = {"business_id": self.business.id, "supplier_gstin": self.customer.gst_number,
                   "supplier_name": self.customer.name, "invoice_number": "SJ-101", "invoice_date": "2026-09-14",
                   "lines": json.dumps([{"product_name": "Gold", "hsn_code": "7108", "quantity": "1", "rate": "100",
                                         "gst_tax_rate": "0.03"}])}
        first = self.client.post(reverse("inward-bill-list"), payload)
        self.assertEqual(first.status_code, 201, first.data)
        again = self.client.post(reverse("inward-bill-list"), payload)
        self.assertEqual(again.status_code, 409, again.data)
        self.assertEqual(again.data["error"], "duplicate")
        bill = Invoice.objects.get(invoice_number="SJ-101")
        self.assertEqual(again.data["existing"], {"id": bill.id, "invoice_number": "SJ-101",
                                                  "invoice_date": "2026-09-14", "supplier": "Test Customer",
                                                  "total_amount": "103.00"})


def _held(real, barrier):
    """`real`, then a wait for the other request to get as far: both checks done before either writes."""
    def wrapper(*args, **kwargs):
        found = real(*args, **kwargs)
        with contextlib.suppress(threading.BrokenBarrierError):
            barrier.wait(timeout=3)
        return found
    return wrapper


@skipUnless(connection.vendor == "postgresql", "SQLite takes no row locks")
class TwoFormPurchasesAtOnceTest(TransactionTestCase):
    """Two saves of one supplier bill at once give one bill (W-2 on Postgres). Each check is held until the other's
    is done too, unless the firm's lock makes it wait: then the barrier times out (3 s) and the second request finds
    the first's bill, as test_purchase_races does for the other doors."""

    def setUp(self):
        self.firm = Business.objects.create(name="KIRAN GOLD HOUSE", gst_number="08AAACK1234A1Z5",
                                            state_name="RAJASTHAN")
        self.supplier = Customer.objects.create(name="Shree Jewels", gst_number="08AACCJ1234B1Z1",
                                                state_name="RAJASTHAN")
        self.supplier.businesses.add(self.firm)
        self.user = User.objects.create_user(username="editor_w2", password="pw")
        self.user.groups.add(Group.objects.get_or_create(name="editor")[0])

    def test_two_at_once_book_one(self):
        import billing.api.views as views

        answers = []

        def go():
            client = APIClient()
            client.force_authenticate(self.user)
            try:
                answers.append(client.post(reverse("invoice-list"), _purchase(self.firm, self.supplier),
                                           format="json").status_code)
            finally:
                connection.close()

        barrier = threading.Barrier(2)
        with mock.patch.object(views, "find_duplicate", _held(views.find_duplicate, barrier)):
            threads = [threading.Thread(target=go) for _ in range(2)]
            for t in threads:
                t.start()
            for t in threads:
                t.join(60)
        self.assertEqual(sorted(answers), [201, 409])
        self.assertEqual(Invoice.objects.filter(business=self.firm, type_of_invoice=INVOICE_TYPE_INWARD).count(), 1)
