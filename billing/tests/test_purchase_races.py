"""One purchase through two doors at once is booked once (full review of PR 2, R1-I4).

AI import's firm lock (A-14) stopped only a second AI create: a purchase saved on Add Inward Bill while AI import
created it, or two bulk imports of one sheet, both passed their duplicate checks before either wrote, and the bill and
its credit were booked twice. Every purchase door now takes the firm's lock (lock_firms) before its check. Postgres
only, as G5a's CreatesAtOnceTest: SQLite takes no row locks. Each door's check is held until the other's is done too,
unless the lock makes it wait: then the barrier times out (3 s) and the second door finds the first's bill.
"""

import contextlib
import io
import json
import threading
from datetime import date
from unittest import mock, skipUnless

from django.contrib.auth.models import Group, User
from django.db import connection
from django.test import TransactionTestCase
from django.urls import reverse
from rest_framework.test import APIClient

from billing.models import Business, Customer, Invoice

FIRM, SUPPLIER = "08AARAV1234A1ZM", "08AACCJ1234B1Z1"
LINE = {"product_name": "Gold", "hsn_code": "711319", "quantity": 1, "rate": 10000, "gst_tax_rate": 0.03}


def _held(real, barrier):
    """`real`, then a wait for the other door to get as far: both checks done before either writes."""
    def wrapper(*args, **kwargs):
        found = real(*args, **kwargs)
        with contextlib.suppress(threading.BrokenBarrierError):
            barrier.wait(timeout=3)
        return found
    return wrapper


@skipUnless(connection.vendor == "postgresql", "SQLite takes no row locks")
class OnePurchaseTwoDoorsTest(TransactionTestCase):
    def setUp(self):
        self.firm = Business.objects.create(name="AARAV JEWELLERS", gst_number=FIRM, state_name="RAJASTHAN")
        # On file: a new supplier's unique name would stop the second door first.
        Customer.objects.create(name="JAIPUR BULLION", gst_number=SUPPLIER, state_name="RAJASTHAN").businesses.add(self.firm)
        self.user = User.objects.create_user(username="editor_race2", password="pw")
        self.user.groups.add(Group.objects.get_or_create(name="editor")[0])

    def _at_once(self, *doors):
        def go(door):
            client = APIClient()
            client.force_authenticate(self.user)
            try:
                door(client)
            finally:
                connection.close()
        threads = [threading.Thread(target=go, args=(door,)) for door in doors]
        for t in threads:
            t.start()
        for t in threads:
            t.join(60)

    def _inward(self, number, business=None, supplier=("JAIPUR BULLION", SUPPLIER)):
        payload = {"business_id": (business or self.firm).id, "supplier_name": supplier[0], "supplier_gstin": supplier[1],
                   "invoice_number": number, "invoice_date": "2026-09-02",
                   "lines": json.dumps([{**LINE, "quantity": "1", "rate": "10000", "gst_tax_rate": "0.03",
                                         "unit": "gms"}])}
        return lambda client: client.post(reverse("inward-bill-list"), payload)

    def _purchases(self, business=None):
        return list(Invoice.objects.filter(business=business or self.firm, type_of_invoice="inward")
                    .values_list("invoice_number", "total_amount"))

    def test_ai_import_and_inward_bills_book_one(self):
        import billing.api.inward_bills as inward_bills
        import billing.services.ai_import as ai_import

        ai = {"business_id": self.firm.id, "type_of_invoice": "inward", "invoice_data": {
            "customer_name": "JAIPUR BULLION", "customer_gst_number": SUPPLIER, "invoice_number": "J-9",
            "invoice_date": "2026-09-02", "line_items": [LINE]}}
        barrier = threading.Barrier(2)
        with mock.patch.object(ai_import, "find_duplicate", _held(ai_import.find_duplicate, barrier)), \
                mock.patch.object(inward_bills, "find_duplicate", _held(inward_bills.find_duplicate, barrier)):
            self._at_once(lambda c: c.post(reverse("ai-invoice-create"), ai, format="json"), self._inward("J/9"))
        self.assertEqual(len(self._purchases()), 1, self._purchases())

    def _two_bulk_imports(self, **sent):
        import billing.services.bulk_import as bulk_import

        row = {"invoiceNumber": "J-10", "invoice_date": "2026-09-02", "customerName": "JAIPUR BULLION",
               "customerGST": SUPPLIER, "type": "INWARD", "total": 10300,
               "items": [{"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 1, "rate": 10000, "amount": 10300}]}
        barrier = threading.Barrier(2)
        # Held after its duplicate checks, as the last check before the bill is built.
        with mock.patch.object(bulk_import, "locked_period_or_none", _held(bulk_import.locked_period_or_none, barrier)):
            self._at_once(*[lambda c: c.post(reverse("bulk-invoice-import"), {**sent, "invoices": [{**row, **sent.get(
                "row", {})}]}, format="json")] * 2)
        self.assertEqual(len(self._purchases()), 1, self._purchases())

    def test_two_sheet_imports_of_one_purchase_book_one(self):
        self._two_bulk_imports(business_id=self.firm.id)

    def test_two_restores_of_one_purchase_book_one(self):
        self._two_bulk_imports(row={"firmName": "AARAV JEWELLERS", "firmGSTIN": FIRM})

    def test_the_gstr2a_import_and_inward_bills_book_one(self):
        import billing.api.inward_bills as inward_bills
        import billing.services.gstr2a_import as gstr2a_import
        from billing.tests.test_gstr2a_import import portal_file

        rows = [[SUPPLIER, "JAIPUR BULLION", "J-11", date(2026, 9, 2), 10300, 10000, 0, 150, 150, 0, "Filed", "No",
                 "Rajasthan", "08-Rajasthan"]]
        sheet = portal_file(recipient_gstin=FIRM, rows=rows)

        def portal(_client):
            try:
                gstr2a_import.import_file(io.BytesIO(sheet.getvalue()), filename="2A.xlsx", dry_run=False)
            finally:
                connection.close()

        barrier = threading.Barrier(2)
        with mock.patch.object(gstr2a_import, "find_duplicate", _held(gstr2a_import.find_duplicate, barrier)), \
                mock.patch.object(inward_bills, "find_duplicate", _held(inward_bills.find_duplicate, barrier)):
            self._at_once(portal, self._inward("J/11"))
        self.assertEqual(len(self._purchases()), 1, self._purchases())

    def test_the_inter_firm_purchase_and_inward_bills_book_one(self):
        # The mirror books the buying firm's purchase: that firm was unlocked.
        import billing.api.inward_bills as inward_bills
        import billing.services.ai_import as ai_import

        kiran = Business.objects.create(name="KIRAN JEWELLERS", gst_number="08AAACK1234A1Z5", state_name="RAJASTHAN")
        # The selling firm's record, KIRAN's supplier already: linking it in both doors at once would stop one first.
        Customer.objects.create(name="AARAV JEWELLERS", gst_number=FIRM, state_name="RAJASTHAN").businesses.add(kiran)
        ai = {"business_id": self.firm.id, "type_of_invoice": "outward", "inter_firm": True,
              "inter_firm_buyer_business_id": kiran.id, "invoice_data": {
                  "customer_name": "KIRAN JEWELLERS", "customer_gst_number": kiran.gst_number, "invoice_number": "77",
                  "invoice_date": "2026-09-02", "line_items": [LINE]}}
        barrier = threading.Barrier(2)
        with mock.patch.object(ai_import, "find_duplicate", _held(ai_import.find_duplicate, barrier)), \
                mock.patch.object(inward_bills, "find_duplicate", _held(inward_bills.find_duplicate, barrier)):
            self._at_once(lambda c: c.post(reverse("ai-invoice-create"), ai, format="json"),
                          self._inward("77", business=kiran, supplier=("AARAV JEWELLERS", FIRM)))
        self.assertTrue(Invoice.objects.filter(business=self.firm, invoice_number="77").exists())
        self.assertEqual(len(self._purchases(kiran)), 1, self._purchases(kiran))
