"""A supplier's bill on file under one firm of a GSTIN is on file for every firm of it (the walkthrough re-check's WK-2).

With two firms of one GSTIN (RR-1's twin of a renamed firm, an earlier doubling, or a branch kept under the head
firm's registration), supplier bill SJ-101 on file under the first was booked again under the second by the bill form,
Add Inward Bill and Read bill photos, each a 201, while bulk import refused it as on file: the GSTIN claimed its input
credit twice. Credit is claimed by the GSTIN, so find_duplicate reads the purchases of every firm of the buyer's GSTIN,
and every door follows it. Its refusal names the firm the bill is on file under. A firm with no GSTIN, or a
placeholder, checks only itself. The firms of a GSTIN are locked together, so two of them at once can't both pass.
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

from billing.api.inward_bills_service import find_duplicate, lock_firms
from billing.constants import INVOICE_TYPE_INWARD
from billing.models import Business, Customer, Invoice
from billing.tests.test_base import BaseAPITestCase

SHREE = "22DDDDD0000D1Z5"
LINE = {"product_name": "Gold Bar 24K", "hsn_code": "7108", "gst_tax_rate": "0.03", "quantity": "10",
        "rate": "7000", "cgst": "1050", "sgst": "1050", "igst": "0", "amount": "72100", "unit": "gms"}


class OneGstinTwoFirmsTest(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.supplier = Customer.objects.create(name="Shree Jewels", gst_number=SHREE, state_name="MAHARASHTRA")
        self.supplier.businesses.add(self.business)
        # The base firm's GSTIN, spelt as an old record may hold it.
        self.twin = Business.objects.create(name="Test Business Branch", gst_number=" 22aaaaa0000a1z5",
                                            state_name="MAHARASHTRA")
        self.first = self._form(self.business)
        self.assertEqual(self.first.status_code, 201, self.first.data)

    def _form(self, firm, number="SJ-101", **extra):
        body = {"business": firm.id, "customer": self.supplier.id, "invoice_number": number,
                "invoice_date": "2026-09-14", "type_of_invoice": INVOICE_TYPE_INWARD, "payment_mode": "credit",
                "line_items": [LINE], **extra}
        return self.client.post(reverse("invoice-list"), body, format="json")

    def _inward(self, firm, number="SJ/101", **extra):
        return self.client.post(reverse("inward-bill-list"), {
            "business_id": firm.id, "supplier_gstin": SHREE, "supplier_name": "Shree Jewels",
            "invoice_number": number, "invoice_date": "2026-09-14", **extra,
            "lines": json.dumps([{"product_name": "Gold Bar 24K", "hsn_code": "7108", "quantity": "10",
                                  "rate": "7000", "gst_tax_rate": "0.03"}])})

    def _purchases(self):
        return Invoice.objects.filter(type_of_invoice=INVOICE_TYPE_INWARD).count()

    def _assert_refused(self, resp, number):
        self.assertEqual(resp.status_code, 409, resp.data)
        self.assertEqual(resp.data["error"], "duplicate")
        self.assertEqual(resp.data["detail"],
                         f"An inward bill #{number} from Shree Jewels already exists for Test Business.")
        self.assertEqual(resp.data["existing"]["id"], self.first.data["id"])
        self.assertEqual(self._purchases(), 1)

    def test_the_bill_form_refuses_it_naming_the_firm_it_is_on_file_under(self):
        self._assert_refused(self._form(self.twin), "SJ-101")
        # Recorded anyway, as on its own firm.
        self.assertEqual(self._form(self.twin, override_warnings=True).status_code, 201)

    def test_add_inward_bill_refuses_it_naming_the_firm_it_is_on_file_under(self):
        self._assert_refused(self._inward(self.twin), "SJ/101")
        self.assertEqual(self._inward(self.twin, override_warnings="true").status_code, 201)

    def test_read_bill_photos_finds_it_on_file_and_its_create_books_nothing(self):
        read = {"invoice_number": "SJ 101", "invoice_date": "2026-09-14", "customer_name": "Shree Jewels",
                "customer_gst_number": SHREE}
        on_file = self.client.get(reverse("ai-invoice-on-file"),
                                  {"business_id": self.twin.id, "type_of_invoice": "inward", **read})
        self.assertEqual(on_file.data, {"already_on_file": {
            "id": self.first.data["id"], "message": "Bill SJ-101 of 14-09-2026 is already on file, under Test Business."}})
        created = self.client.post(reverse("ai-invoice-create"), {
            "business_id": self.twin.id, "type_of_invoice": "inward",
            "invoice_data": {**read, "line_items": [{"product_name": "Gold Bar 24K", "hsn_code": "7108", "quantity": 10,
                                                     "rate": 7000, "gst_tax_rate": 0.03}]}}, format="json")
        self.assertEqual(created.status_code, 200, created.data)
        self.assertEqual((created.data["duplicate"], created.data["invoice_id"]), (True, self.first.data["id"]))
        self.assertEqual(created.data["message"],
                         "Invoice SJ 101 from Shree Jewels on 2026-09-14 already exists for Test Business — skipped "
                         "duplicate.")
        self.assertEqual(self._purchases(), 1)

    def test_the_bill_forms_amber_line_names_the_firm(self):
        r = self.client.get(reverse("invoice-check-duplicate"), {
            "invoice_number": "SJ-101", "business_id": self.twin.id, "customer_id": self.supplier.id,
            "type_of_invoice": "inward", "invoice_date": "2026-09-14"})
        self.assertEqual(r.data, {"exists": True,
                                  "message": "Invoice #SJ-101 already exists for Test Business in FY 2026-27 (inward)"})

    def test_the_firms_of_a_gstin_are_locked_together_and_only_the_one_asked_for_is_given(self):
        other = Business.objects.create(name="MEERA ORNAMENTS", gst_number="08AAGPL3375F1ZO", state_name="RAJASTHAN")
        self.assertEqual([f.pk for f in lock_firms([self.twin.pk])], [self.twin.pk])
        self.assertEqual([f.pk for f in lock_firms([str(other.pk), None])], [other.pk])
        self.assertEqual(len(lock_firms()), 3)
        # find_duplicate reads the twin's GSTIN however it is given: the firm, or its id.
        for firm in (self.twin, self.twin.pk, str(self.twin.pk)):
            with self.subTest(firm=firm):
                self.assertEqual(find_duplicate(firm, "SJ101", self.supplier, "2026-09-14").pk, self.first.data["id"])
        self.assertIsNone(find_duplicate(other, "SJ101", self.supplier, "2026-09-14"))


class NoGstinFirmTest(BaseAPITestCase):
    """A firm with no GSTIN, or a placeholder, is no registration: it checks only its own purchases."""

    def test_a_firm_with_no_gstin_checks_only_itself(self):
        supplier = Customer.objects.create(name="Shree Jewels", gst_number=SHREE, state_name="MAHARASHTRA")
        for gstin in ("", "NA"):
            with self.subTest(gstin=gstin):
                first, second = (Business.objects.create(name=f"{name} {gstin or 'NONE'}", gst_number=gstin,
                                                         state_name="MAHARASHTRA") for name in ("ONE", "TWO"))
                for firm, status in ((first, 201), (first, 409), (second, 201)):
                    r = self.client.post(reverse("invoice-list"), {
                        "business": firm.id, "customer": supplier.id, "invoice_number": "SJ-101",
                        "invoice_date": "2026-09-14", "type_of_invoice": INVOICE_TYPE_INWARD, "line_items": [LINE]},
                        format="json")
                    self.assertEqual(r.status_code, status, r.data)
                self.assertEqual([f.pk for f in lock_firms([first.pk])], [first.pk])


def _held(real, barrier):
    """`real`, then a wait for the other door to get as far: both checks done before either writes."""
    def wrapper(*args, **kwargs):
        found = real(*args, **kwargs)
        with contextlib.suppress(threading.BrokenBarrierError):
            barrier.wait(timeout=3)
        return found
    return wrapper


@skipUnless(connection.vendor == "postgresql", "SQLite takes no row locks")
class TwoFirmsAtOnceTest(TransactionTestCase):
    """The bill form under one firm and Add Inward Bill under the other, at once, give one purchase: each door locks
    every firm of the GSTIN before its check. Each check is held until the other's is done too, unless the lock makes
    it wait: then the barrier times out (3 s) and the second door finds the first's bill."""

    def setUp(self):
        self.firm = Business.objects.create(name="KIRAN GOLD HOUSE", gst_number="08AAACK1234A1Z5",
                                            state_name="RAJASTHAN")
        self.twin = Business.objects.create(name="KIRAN GOLD HOUSE BRANCH", gst_number="08AAACK1234A1Z5",
                                            state_name="RAJASTHAN")
        self.supplier = Customer.objects.create(name="Shree Jewels", gst_number="08AACCJ1234B1Z1",
                                                state_name="RAJASTHAN")
        self.supplier.businesses.add(self.firm, self.twin)
        self.user = User.objects.create_user(username="editor_wk2", password="pw")
        self.user.groups.add(Group.objects.get_or_create(name="editor")[0])

    def test_one_purchase(self):
        import billing.api.inward_bills as inward_bills
        import billing.api.views as views

        answers = []
        form = {"business": self.firm.id, "customer": self.supplier.id, "invoice_number": "SJ-101",
                "invoice_date": "2026-09-14", "type_of_invoice": INVOICE_TYPE_INWARD, "line_items": [LINE]}
        inward = {"business_id": self.twin.id, "supplier_gstin": "08AACCJ1234B1Z1", "supplier_name": "Shree Jewels",
                  "invoice_number": "SJ/101", "invoice_date": "2026-09-14",
                  "lines": json.dumps([{"product_name": "Gold Bar 24K", "hsn_code": "7108", "quantity": "10",
                                        "rate": "7000", "gst_tax_rate": "0.03"}])}

        def go(send):
            client = APIClient()
            client.force_authenticate(self.user)
            try:
                answers.append(send(client).status_code)
            finally:
                connection.close()

        barrier = threading.Barrier(2)
        with mock.patch.object(views, "find_duplicate", _held(views.find_duplicate, barrier)), \
                mock.patch.object(inward_bills, "find_duplicate", _held(inward_bills.find_duplicate, barrier)):
            threads = [threading.Thread(target=go, args=(send,)) for send in (
                lambda c: c.post(reverse("invoice-list"), form, format="json"),
                lambda c: c.post(reverse("inward-bill-list"), inward))]
            for t in threads:
                t.start()
            for t in threads:
                t.join(60)
        self.assertEqual(sorted(answers), [201, 409])
        self.assertEqual(Invoice.objects.filter(type_of_invoice=INVOICE_TYPE_INWARD).count(), 1)
