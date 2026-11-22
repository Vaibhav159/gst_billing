"""One purchase, one bill on Add Inward Bill: `POST inward-bills/` takes the bill form's key (the re-walk's RW-3; contract
notes/pr2/walk-fixes/CONTRACT.md §7).

A purchase saved there whose answer was lost (a proxy's 502 page) was booked, and Save again met the duplicate's
refusal, whose only way on, "Record anyway", booked the purchase and its credit twice (breaker row 29). The page now
sends one key per purchase being typed, as the bill form does (§1): a key on file answers 200 with its bill and books
nothing, whatever else the send carries.
"""

import contextlib
import json
import threading
from unittest import mock, skipUnless

from django.contrib.auth.models import Group, User
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import IntegrityError, connection
from django.test import TransactionTestCase
from django.urls import reverse
from rest_framework.test import APIClient

from billing.constants import INVOICE_TYPE_INWARD
from billing.models import Business, Customer, FiledPeriod, Invoice
from billing.tests.test_base import BaseAPITestCase

KEY = "5d0e7c3b-2a9f-4b8e-9c1d-7e6f5a4b3c21"
OTHER_KEY = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d"
MALFORMED = "intent_key: send the key the page made for this bill (letters, digits and dashes, 8 to 64)."
ALREADY = "Already saved: this is bill SJ-101 of 14-09-2026 for Test Customer. Nothing was saved twice."

LINE = {"product_name": "Gold", "hsn_code": "7108", "quantity": "1", "rate": "10000", "gst_tax_rate": "0.03",
        "unit": "gms"}
# A supplier with no GSTIN gives no credit, so its line is 0% (C1b).
FREE = json.dumps([{**LINE, "gst_tax_rate": "0"}])


class InwardKeyTestCase(BaseAPITestCase):
    def _post(self, **extra):
        """Add Inward Bill's Save, as the page sends it: a multipart form."""
        return self.client.post(reverse("inward-bill-list"), {
            "business_id": self.business.id, "supplier_name": self.customer.name,
            "supplier_gstin": self.customer.gst_number, "invoice_number": "SJ-101", "invoice_date": "2026-09-14",
            "payment_mode": "credit", "lines": json.dumps([LINE]), **extra})

    def _booked(self):
        return Invoice.objects.filter(type_of_invoice=INVOICE_TYPE_INWARD).count()

    def _assert_already_booked(self, resp, first):
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertIs(resp.data["already_booked"], True)
        self.assertEqual(resp.data["detail"], ALREADY)
        on_file = self.client.get(reverse("inward-bill-detail", args=[first.data["id"]])).data
        self.assertEqual({k: v for k, v in resp.data.items() if k not in ("already_booked", "detail")}, on_file)


class SameKeyTest(InwardKeyTestCase):
    def test_row_29_a_save_whose_answer_was_lost_saved_again_is_one_purchase(self):
        # The 502 came after the save was booked; Save again sends the same purchase under the same key.
        before = self._booked()
        first = self._post(intent_key=KEY)
        self.assertEqual(first.status_code, 201, first.data)
        self._assert_already_booked(self._post(intent_key=KEY), first)
        self.assertEqual(self._booked(), before + 1)

    def test_a_changed_number_or_date_is_still_the_purchase_on_file(self):
        # Corrected after the lost answer: it is the same purchase being typed, so it is the bill on file, edited there.
        first = self._post(intent_key=KEY)
        self._assert_already_booked(self._post(intent_key=KEY, invoice_number="SJ-102"), first)
        self._assert_already_booked(self._post(intent_key=KEY, invoice_date="2026-10-02"), first)
        other = {**LINE, "quantity": "2"}
        self._assert_already_booked(self._post(intent_key=KEY, invoice_number="SJ-103", lines=json.dumps([other]),
                                               bill_total="20600"), first)
        self.assertEqual(self._booked(), 1)
        self.assertFalse(Invoice.objects.filter(invoice_number__in=["SJ-102", "SJ-103"]).exists())

    def test_whatever_else_the_send_carries(self):
        # Nothing is booked, so nothing else is checked: before the firm is resolved, a month filed since, a send that
        # would be refused.
        first = self._post(intent_key=KEY)
        FiledPeriod.objects.create(business=self.business, year=2026, month=9)
        self._assert_already_booked(self._post(intent_key=KEY), first)
        self._assert_already_booked(self._post(intent_key=KEY, business_id="999999", lines="not lines"), first)
        self._assert_already_booked(self._post(intent_key=KEY, business_id="", supplier_gstin="22BBBBB"), first)
        self.assertEqual(self._booked(), 1)

    def test_it_adds_no_supplier(self):
        first = self._post(intent_key=KEY)
        suppliers = Customer.objects.count()
        self._assert_already_booked(self._post(intent_key=KEY, supplier_name="SHREE JEWELS", supplier_gstin=""), first)
        self.assertEqual(Customer.objects.count(), suppliers)

    def test_the_key_is_kept_on_the_bill(self):
        first = self._post(intent_key=KEY)
        self.assertEqual(Invoice.objects.get(pk=first.data["id"]).intent_key, KEY)
        self.assertNotIn("intent_key", first.data)

    def test_another_key_is_another_intent(self):
        # Typed again in another tab, or after a refresh (a new key): the duplicate's refusal, and Record anyway books
        # it under its own key, so Record anyway sent again is that bill.
        first = self._post(intent_key=KEY)
        refused = self._post(intent_key=OTHER_KEY)
        self.assertEqual(refused.status_code, 409, refused.data)
        self.assertEqual((refused.data["error"], refused.data["existing"]["id"]), ("duplicate", first.data["id"]))
        forced = self._post(intent_key=OTHER_KEY, override_warnings="true")
        self.assertEqual(forced.status_code, 201, forced.data)
        again = self._post(intent_key=OTHER_KEY, override_warnings="true")
        self.assertEqual((again.status_code, again.data["id"], again.data["already_booked"]),
                         (200, forced.data["id"], True))
        self.assertEqual(self._booked(), 2)

    def test_a_key_whose_bill_was_deleted_books_anew(self):
        first = self._post(intent_key=KEY)
        self.assertEqual(self.client.delete(reverse("invoice-detail", args=[first.data["id"]])).status_code, 204)
        again = self._post(intent_key=KEY)
        self.assertEqual(again.status_code, 201, again.data)
        self.assertNotEqual(again.data["id"], first.data["id"])
        self.assertEqual(self._booked(), 1)

    def test_the_unique_rule_decides_a_send_that_passed_both_checks(self):
        # Two at once, each for another firm: neither waits on the other's lock, so both find no bill for the key, and
        # the second's insert meets the first's key. Its IntegrityError is the lookup and the 200, never a 500, and the
        # supplier it added goes with it.
        import billing.api.inward_bills as inward_bills

        first = self._post(intent_key=KEY)
        real, calls = inward_bills._bill_for_key, []

        def missed_twice(key):
            calls.append(key)
            return None if len(calls) <= 2 else real(key)

        with mock.patch.object(inward_bills, "_bill_for_key", missed_twice):
            resp = self._post(intent_key=KEY, supplier_name="SHREE JEWELS", supplier_gstin="", lines=FREE)
        self._assert_already_booked(resp, first)
        self.assertEqual(len(calls), 3)
        self.assertFalse(Customer.objects.filter(name="SHREE JEWELS").exists())
        self.assertEqual(self._booked(), 1)

    def test_a_supplier_the_keys_other_send_added_is_that_sends_bill(self):
        # The re-check's RWC-2: two at once for two firms, the supplier new to both. The second's supplier meets the
        # first's unique name, and it said "A different customer is already named 'SHREE JEWELS'", which wasn't so.
        # Its IntegrityError, under a savepoint, is the key's bill too.
        import billing.api.inward_bills as inward_bills

        first = self._post(intent_key=KEY)
        real, calls = inward_bills._bill_for_key, []

        def missed_twice(key):
            calls.append(key)
            return None if len(calls) <= 2 else real(key)

        with mock.patch.object(inward_bills, "_bill_for_key", missed_twice), \
                mock.patch.object(inward_bills.InwardBillListCreateView, "_resolve_supplier",
                                  side_effect=IntegrityError("duplicate key value violates unique constraint")):
            resp = self._post(intent_key=KEY, supplier_name="SHREE JEWELS", supplier_gstin="", lines=FREE)
        self._assert_already_booked(resp, first)
        self.assertEqual((len(calls), self._booked()), (3, 1))

    def test_a_supplier_name_taken_with_no_bill_for_the_key_is_as_before(self):
        import billing.api.inward_bills as inward_bills

        with mock.patch.object(inward_bills.InwardBillListCreateView, "_resolve_supplier",
                               side_effect=IntegrityError("duplicate key value violates unique constraint")):
            for key in (KEY, None):
                resp = self._post(supplier_name="SHREE JEWELS", supplier_gstin="", lines=FREE,
                                  **({"intent_key": key} if key else {}))
                self.assertEqual((resp.status_code, resp.data["error"]), (400, "supplier_name_conflict"), key)
                self.assertEqual(resp.data["detail"],
                                 "A different customer is already named 'SHREE JEWELS'. Adjust the name.")
        self.assertEqual(self._booked(), 0)


class NoKeyTest(InwardKeyTestCase):
    def test_no_key_behaves_as_today(self):
        self.assertEqual(self._post().status_code, 201)
        refused = self._post()
        self.assertEqual((refused.status_code, refused.data["error"]), (409, "duplicate"))
        self.assertEqual(self._post(override_warnings="true").status_code, 201)
        self.assertEqual(self._booked(), 2)
        self.assertFalse(Invoice.objects.filter(intent_key__isnull=False).exists())

    def test_an_empty_key_is_no_key(self):
        # Contract §1.2: a page bug sending "" never blocks a save, and is never a key.
        self.assertEqual(self._post(intent_key="").status_code, 201)
        self.assertEqual(self._post(intent_key="", invoice_number="SJ-102").status_code, 201)
        refused = self._post(intent_key="")
        self.assertEqual((refused.status_code, refused.data["error"]), (409, "duplicate"))
        self.assertEqual(self._booked(), 2)
        self.assertFalse(Invoice.objects.filter(intent_key__isnull=False).exists())


class MalformedKeyTest(InwardKeyTestCase):
    def test_a_malformed_key_is_the_400_and_books_nothing(self):
        suppliers = Customer.objects.count()
        for key in (" ", "short", "a" * 65, "3f2c8a9e 6b1d", "../../etc/passwd", "key_with_underscore",
                    "कुंजी-12345678", KEY + " "):
            resp = self._post(intent_key=key, supplier_name="SHREE JEWELS", supplier_gstin="")
            self.assertEqual(resp.status_code, 400, (key, resp.data))
            self.assertEqual(resp.data, {"error": MALFORMED}, key)
        self.assertEqual((self._booked(), Customer.objects.count()), (0, suppliers))

    def test_a_key_sent_as_a_file_is_the_400(self):
        # The re-check's RWC-3: this door's data holds its files too, and a key sent as one was a 500 (TypeError).
        resp = self._post(intent_key=SimpleUploadedFile("k.txt", b"abcd1234-efgh", content_type="text/plain"))
        self.assertEqual((resp.status_code, resp.data), (400, {"error": MALFORMED}))
        self.assertEqual(self._booked(), 0)

    def test_the_shape_is_the_bill_forms(self):
        for n, key in enumerate(("abcd1234", "A-b-C-d-1-2", "x" * 64, KEY.upper())):
            resp = self._post(intent_key=key, invoice_number=f"SJ-{110 + n}")
            self.assertEqual(resp.status_code, 201, (key, resp.data))


class RefusalNamesTheBillTest(InwardKeyTestCase):
    """The duplicate's 409 names the bill on file in full, its supplier and total too, on both purchase doors (§2)."""

    def test_add_inward_bill_names_its_supplier_and_total(self):
        first = self._post(bill_total="10300.40")
        refused = self._post()
        self.assertEqual(refused.status_code, 409, refused.data)
        self.assertEqual(refused.data["existing"], {"id": first.data["id"], "invoice_number": "SJ-101",
                                                    "invoice_date": "2026-09-14", "supplier": "Test Customer",
                                                    "total_amount": "10300.40"})

    def test_the_supplier_is_as_on_the_bill(self):
        first = self._post()
        Invoice.objects.filter(pk=first.data["id"]).update(party_name="TEST CUSTOMER (ZAVERI BAZAAR)")
        self.assertEqual(self._post().data["existing"]["supplier"], "TEST CUSTOMER (ZAVERI BAZAAR)")

    def test_the_bill_form_names_them_too(self):
        def purchase():
            return self.client.post(reverse("invoice-list"), {
                "business": self.business.id, "customer": self.customer.id, "invoice_number": "SJ-101",
                "invoice_date": "2026-09-14", "type_of_invoice": INVOICE_TYPE_INWARD,
                "line_items": [{**LINE, "cgst": "150", "sgst": "150", "igst": "0", "amount": "10300"}]}, format="json")

        first = purchase()
        self.assertEqual(first.status_code, 201, first.data)
        refused = purchase()
        self.assertEqual(refused.status_code, 409, refused.data)
        self.assertEqual(refused.data["existing"], {"id": first.data["id"], "invoice_number": "SJ-101",
                                                    "invoice_date": "2026-09-14", "supplier": "Test Customer",
                                                    "total_amount": "10300.00"})


def _held(real, barrier):
    """`real`, then a wait for the other send to get as far, so both pass a check before either goes on."""
    def wrapper(*args, **kwargs):
        found = real(*args, **kwargs)
        with contextlib.suppress(threading.BrokenBarrierError):
            barrier.wait(timeout=3)
        return found
    return wrapper


@skipUnless(connection.vendor == "postgresql", "two sends at once need a database that runs them at once")
class SameKeyAtOnceTest(TransactionTestCase):
    """§7: two sends at once with one key give one purchase, one 201 and one 200, never a 500. Both are held past the
    key's first check, so the firm's lock and the second check decide one firm, and the store's unique rule two."""

    def setUp(self):
        self.firm = Business.objects.create(name="KIRAN GOLD HOUSE", gst_number="08AAACK1234A1Z5",
                                            state_name="RAJASTHAN")
        self.other_firm = Business.objects.create(name="AARAV JEWELLERS", gst_number="08AARAV1234A1ZM",
                                                  state_name="RAJASTHAN")
        # On file and linked to both: a new supplier's unique name, or its link, would stop the second send first.
        supplier = Customer.objects.create(name="JAIPUR BULLION", gst_number="08AACCJ1234B1Z1", state_name="RAJASTHAN")
        supplier.businesses.add(self.firm, self.other_firm)
        self.user = User.objects.create_user(username="editor_rw3", password="pw")
        self.user.groups.add(Group.objects.get_or_create(name="editor")[0])

    def _twice_at_once(self, firms, supplier=("JAIPUR BULLION", "08AACCJ1234B1Z1"), rate="0.03"):
        import billing.api.inward_bills as inward_bills

        answers = []

        def go(firm):
            client = APIClient()
            client.force_authenticate(self.user)
            try:
                answers.append(client.post(reverse("inward-bill-list"), {
                    "business_id": firm.id, "supplier_name": supplier[0], "supplier_gstin": supplier[1],
                    "invoice_number": "J-9", "invoice_date": "2026-09-02", "intent_key": KEY,
                    "lines": json.dumps([{**LINE, "gst_tax_rate": rate}])}).status_code)
            finally:
                connection.close()

        barrier = threading.Barrier(2)
        with mock.patch.object(inward_bills, "_bill_for_key", _held(inward_bills._bill_for_key, barrier)):
            threads = [threading.Thread(target=go, args=(firm,)) for firm in firms]
            for t in threads:
                t.start()
            for t in threads:
                t.join(60)
        self.assertEqual(sorted(answers), [200, 201])
        self.assertEqual(Invoice.objects.filter(type_of_invoice=INVOICE_TYPE_INWARD).count(), 1)

    def test_one_purchase_sent_twice_at_once_is_one_bill(self):
        self._twice_at_once([self.firm, self.firm])

    def test_one_key_at_once_for_two_firms_is_one_bill(self):
        # The firm changed after a lost answer, both sends on their way: two locks, so the unique rule decides.
        self._twice_at_once([self.firm, self.other_firm])

    def test_one_key_at_once_for_two_firms_with_a_new_supplier_is_one_bill(self):
        # RWC-2: both add the supplier, and the second meets the first's name when the first commits: that is the
        # key's bill, not "A different customer is already named".
        self._twice_at_once([self.firm, self.other_firm], supplier=("SHREE JEWELS", ""), rate="0")
        self.assertEqual(Customer.objects.filter(name="SHREE JEWELS").count(), 1)
