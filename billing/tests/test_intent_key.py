"""One intent, one bill on `POST invoices/` (breaker walkthrough W-1 and W-8; contract notes/pr2/walk-fixes/CONTRACT.md).

A save whose answer was lost could be sent again, and nothing tied the two together: a restored device copy took the
next number and booked the sale again (W-1), and after a lost answer the 409 never said the bill went in (W-8).
"""

import contextlib
import threading
from datetime import date
from decimal import Decimal
from unittest import mock, skipUnless

from django.contrib.auth.models import Group, User
from django.db import connection
from django.db.migrations.loader import MigrationLoader
from django.db.models import QuerySet
from django.test import TransactionTestCase
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from billing.constants import INVOICE_TYPE_INWARD, INVOICE_TYPE_OUTWARD
from billing.models import Business, Customer, FiledPeriod, Invoice
from billing.tests.test_base import BaseAPITestCase

KEY = "3f2c8a9e-6b1d-4c7e-9a0f-1d2e3c4b5a69"
OTHER_KEY = "9b7e1c2d-0a4f-4e8b-8c3d-5f6a7b8c9d01"
MALFORMED = "intent_key: send the key the page made for this bill (letters, digits and dashes, 8 to 64)."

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


class SameKeyTest(IntentTestCase):
    """§1.3 and §5: one key, one bill, whatever the retry carries."""

    def _sales(self):
        return Invoice.objects.filter(business=self.business, type_of_invoice=INVOICE_TYPE_OUTWARD,
                                      customer=self.patel).count()

    def _assert_already_booked(self, resp, first):
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertIs(resp.data["already_booked"], True)
        self.assertEqual(resp.data["detail"],
                         "Already saved: this is bill 81 of 14-09-2026 for Patel Diamonds. Nothing was saved twice.")
        on_file = self.client.get(reverse("invoice-detail", args=[first.data["id"]])).data
        self.assertEqual({k: v for k, v in resp.data.items() if k not in ("already_booked", "detail")}, on_file)
        self.assertEqual(self._sales(), 1)

    def test_the_same_key_twice_gives_one_bill(self):
        # A lost answer, then Confirm again; a refresh, then Restore; a second tab on the same device copy.
        first = self._post(intent_key=KEY)
        self.assertEqual(first.status_code, 201, first.data)
        self._assert_already_booked(self._post(intent_key=KEY), first)

    def test_a_changed_number_or_date_still_gives_one_bill(self):
        # The restore took the next number (W-1: AARAV 491/492); someone changed the date or the lines.
        first = self._post(intent_key=KEY)
        self._assert_already_booked(self._post(intent_key=KEY, number="82"), first)
        self._assert_already_booked(self._post(intent_key=KEY, day="2026-10-02"), first)
        other_line = {**LINE, "quantity": "2", "cgst": "300", "sgst": "300", "amount": "20600"}
        self._assert_already_booked(self._post(intent_key=KEY, number="83", line_items=[other_line],
                                               customer=self.customer.id, payment_mode="bank"), first)

    def test_whatever_else_the_retry_carries(self):
        # Nothing is booked, so nothing else is checked: a month filed since, or a request that would be refused.
        first = self._post(intent_key=KEY)
        FiledPeriod.objects.create(business=self.business, year=2026, month=9)
        self._assert_already_booked(self._post(intent_key=KEY), first)
        self._assert_already_booked(self._post(intent_key=KEY, customer=999999, line_items="not lines"), first)

    def test_the_key_is_kept_on_the_bill(self):
        first = self._post(intent_key=KEY)
        self.assertEqual(Invoice.objects.get(pk=first.data["id"]).intent_key, KEY)
        self.assertNotIn("intent_key", first.data)  # the wire shape of a bill is as before

    def test_another_key_books_another_bill(self):
        self.assertEqual(self._post(intent_key=KEY).status_code, 201)
        self.assertEqual(self._post(intent_key=OTHER_KEY, number="82").status_code, 201)
        self.assertEqual(self._sales(), 2)

    def test_another_key_with_the_same_number_is_the_409(self):
        self.assertEqual(self._post(intent_key=KEY).status_code, 201)
        resp = self._post(intent_key=OTHER_KEY, day="2026-10-01")
        self.assertEqual(resp.status_code, 409, resp.data)
        self.assertEqual(resp.data["error"], "duplicate_invoice_number")
        self.assertEqual(self._sales(), 1)

    def test_a_key_whose_bill_was_deleted_books_again(self):
        first = self._post(intent_key=KEY)
        self.assertEqual(self.client.delete(reverse("invoice-detail", args=[first.data["id"]])).status_code, 204)
        again = self._post(intent_key=KEY)
        self.assertEqual(again.status_code, 201, again.data)
        self.assertEqual(self._sales(), 1)

    def test_an_undo_of_the_delete_after_the_key_booked_again_says_so(self):
        # The walkthrough re-check's WK-7: deleted, its save booked again under the key (a lost answer retried), then
        # the delete undone. One intent is one bill, so the undo is refused; it said "A record with this number
        # already exists; the delete was undone before", neither of which was true.
        from billing.models import AuditLog

        first = self._post(intent_key=KEY)
        self.assertEqual(self.client.delete(reverse("invoice-detail", args=[first.data["id"]])).status_code, 204)
        again = self._post(intent_key=KEY, number="82")
        self.assertEqual(again.status_code, 201, again.data)
        log = AuditLog.objects.filter(action="deleted", entity="invoice", entity_id=first.data["id"]).latest("id")
        undo = self.client.post(reverse("auditlog-undo", args=[log.pk]))
        self.assertEqual(undo.status_code, 409, undo.data)
        self.assertEqual(undo.data["detail"],
                         "This bill can't come back: its save was booked again as bill 82. Open that bill instead.")
        self.assertEqual(undo.data["existing"], {"id": again.data["id"], "invoice_number": "82",
                                                 "invoice_date": "2026-09-14"})
        self.assertEqual(self._sales(), 1)

    def test_the_unique_rule_decides_a_race(self):
        # Two at once: both found no bill for the key, so the second's insert meets the first's key. Its
        # IntegrityError is turned into the lookup and the 200, never a 500 or a second bill.
        import billing.api.views as views

        first = self._post(intent_key=KEY)
        real, calls = views._bill_for_key, []

        def missed_once(key):
            calls.append(key)
            return None if len(calls) == 1 else real(key)

        with mock.patch.object(views, "_bill_for_key", missed_once):
            resp = self._post(intent_key=KEY, number="82")
        self._assert_already_booked(resp, first)


class NoKeyTest(IntentTestCase):
    def test_no_key_behaves_as_today(self):
        self.assertEqual(self._post().status_code, 201)
        self.assertEqual(self._post(number="82").status_code, 201)
        self.assertEqual(self._post(day="2026-10-01").status_code, 409)
        self.assertEqual(self._post(intent_key=None, number="83").status_code, 201)
        self.assertEqual(Invoice.objects.filter(customer=self.patel).count(), 3)
        self.assertEqual(Invoice.objects.filter(customer=self.patel, intent_key__isnull=False).count(), 0)

    def test_an_empty_key_or_null_is_no_key(self):
        # Ruled 21 Nov (contract §1.2): a page bug sending "" can never block a save. Each books as without a key, and
        # two of them are two bills, today's create.
        for n, key in enumerate(("", None, "", None)):
            resp = self._post(intent_key=key, number=str(84 + n))
            self.assertEqual(resp.status_code, 201, (key, resp.data))
        self.assertEqual(Invoice.objects.filter(customer=self.patel).count(), 4)
        self.assertFalse(Invoice.objects.filter(customer=self.patel, intent_key__isnull=False).exists())
        self.assertEqual(Invoice.objects.filter(intent_key="").count(), 0)
        # A number taken is today's 409, not already_booked.
        self.assertEqual(self._post(intent_key="", number="84").status_code, 409)


class MalformedKeyTest(IntentTestCase):
    def test_a_malformed_key_is_a_400_and_books_nothing(self):
        for key in (" ", "short", "a" * 65, "3f2c8a9e 6b1d", "../../etc/passwd", "key_with_underscore",
                    "कुंजी-12345678", 12345678, ["3f2c8a9e-6b1d"], {"k": KEY}, True):
            resp = self._post(intent_key=key)
            self.assertEqual(resp.status_code, 400, (key, resp.data))
            self.assertEqual(resp.data, {"error": MALFORMED}, key)
        self.assertFalse(Invoice.objects.filter(customer=self.patel).exists())

    def test_the_shape_is_8_to_64_letters_digits_and_dashes(self):
        for n, key in enumerate(("abcd1234", "A-b-C-d-1-2", "x" * 64, KEY.upper())):
            self.assertEqual(self._post(intent_key=key, number=str(90 + n)).status_code, 201, key)


class PurchaseKeyTest(IntentTestCase):
    """W-2's five ways with the key: a retry of one intent is already_booked, another intent is a duplicate."""

    def _purchase(self, **extra):
        return self.client.post(reverse("invoice-list"), {
            "business": self.business.id, "customer": self.customer.id, "invoice_number": "SJ-101",
            "invoice_date": "2026-09-14", "type_of_invoice": INVOICE_TYPE_INWARD, "line_items": [LINE], **extra,
        }, format="json")

    def test_one_intent_sent_again_is_already_booked(self):
        # Ways 1, 4 and 5: a lost answer, a restored device copy, one draft's key in two tabs.
        first = self._purchase(intent_key=KEY)
        resp = self._purchase(intent_key=KEY)
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual((resp.data["already_booked"], resp.data["id"]), (True, first.data["id"]))
        self.assertEqual(resp.data["detail"],
                         "Already saved: this is bill SJ-101 of 14-09-2026 for Test Customer. Nothing was saved twice.")

    def test_another_intent_for_the_same_supplier_bill_is_a_duplicate(self):
        # Ways 2 and 3: typed again in another tab, or after the amber line.
        first = self._purchase(intent_key=KEY)
        resp = self._purchase(intent_key=OTHER_KEY)
        self.assertEqual(resp.status_code, 409, resp.data)
        self.assertEqual((resp.data["error"], resp.data["existing"]["id"]), ("duplicate", first.data["id"]))
        forced = self._purchase(intent_key=OTHER_KEY, override_warnings=True)
        self.assertEqual(forced.status_code, 201, forced.data)
        # The key is kept with the second bill, so "Record it anyway" sent again is already_booked.
        again = self._purchase(intent_key=OTHER_KEY, override_warnings=True)
        self.assertEqual((again.status_code, again.data["id"]), (200, forced.data["id"]))
        self.assertEqual(Invoice.objects.filter(type_of_invoice=INVOICE_TYPE_INWARD).count(), 2)


class KeyLookupTest(IntentTestCase):
    """§6: GET invoices/?intent_key=<key>, the list's shape, the list's permission."""

    def _list(self, client=None, **params):
        return (client or self.client).get(reverse("invoice-list"), params)

    def test_a_key_on_file_gives_its_bill_in_any_year(self):
        old = self._post(intent_key=KEY, day="2024-05-01")
        self._post(intent_key=OTHER_KEY, number="82")
        resp = self._list(intent_key=KEY)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual((resp.data["count"], [b["id"] for b in resp.data["results"]]), (1, [old.data["id"]]))
        self.assertEqual(set(resp.data["results"][0]), set(self._list().data["results"][0]))

    def test_filters_sent_alongside_still_apply(self):
        self._post(intent_key=KEY)
        self.assertEqual(self._list(intent_key=KEY, type_of_invoice=INVOICE_TYPE_OUTWARD).data["count"], 1)
        self.assertEqual(self._list(intent_key=KEY, type_of_invoice=INVOICE_TYPE_INWARD).data["count"], 0)
        self.assertEqual(self._list(intent_key=KEY, start_date="2025-04-01", end_date="2025-04-30").data["count"], 0)

    def test_an_unknown_key_gives_an_empty_list(self):
        self._post(intent_key=KEY)
        resp = self._list(intent_key=OTHER_KEY)
        self.assertEqual((resp.status_code, resp.data["count"], resp.data["results"]), (200, 0, []))

    def test_a_malformed_key_gives_an_empty_list(self):
        self._post(intent_key=KEY)
        for key in (" ", "short", KEY + " ", "a" * 65, "%"):
            resp = self._list(intent_key=key)
            self.assertEqual((resp.status_code, resp.data["count"]), (200, 0), key)

    def test_an_empty_or_blank_key_gives_an_empty_list(self):
        # The walkthrough re-check's WK-4: "?intent_key=" gave the whole list, its rows carrying no key, so a page
        # could take somebody else's bill for its device copy's and drop the copy. A lookup's safe answer is "not
        # found"; the create still reads an empty key as none (§1.2).
        self._post(intent_key=KEY)
        self._post(number="82")
        for key in ("", "   "):
            resp = self._list(intent_key=key)
            self.assertEqual((resp.status_code, resp.data["count"], resp.data["results"]), (200, 0, []), repr(key))
        self.assertEqual(self._list().data["count"], Invoice.objects.count())

    def test_a_viewer_sees_it_and_no_sign_in_is_a_401(self):
        first = self._post(intent_key=KEY)
        viewer = User.objects.create_user(username="viewer_w1", password="pw")
        viewer.groups.add(Group.objects.get_or_create(name="viewer")[0])
        as_viewer = APIClient()
        as_viewer.force_authenticate(viewer)
        resp = self._list(as_viewer, intent_key=KEY)
        self.assertEqual((resp.status_code, [b["id"] for b in resp.data["results"]]), (200, [first.data["id"]]))
        self.assertEqual(self._list(APIClient(), intent_key=KEY).status_code, 401)

    def test_a_lookup_before_the_create_and_after_it(self):
        self.assertEqual(self._list(intent_key=KEY).data["count"], 0)
        first = self._post(intent_key=KEY)
        self.assertEqual([b["id"] for b in self._list(intent_key=KEY).data["results"]], [first.data["id"]])

    def test_a_lookup_reads_past_the_cache(self):
        # Cacheops keeps a list's read of bills for 30 minutes in production. A lookup that raced the create (a page
        # checking a copy while its save was still on its way) could keep "not on file" after the bill was booked,
        # and the page offered a booked bill back as not on file (PR 3's scoped review, R1). Redis isn't in the tests,
        # so this checks that the lookup's read goes past the cache, as the create's own check does (_bill_for_key).
        self._post(intent_key=KEY)
        with mock.patch.object(QuerySet, "nocache", autospec=True, side_effect=lambda qs: qs) as nocache:
            resp = self._list(intent_key=KEY)
        self.assertEqual(resp.data["count"], 1)
        self.assertIn(Invoice, {c.args[0].model for c in nocache.call_args_list})

    def test_the_list_without_it_is_as_today(self):
        self._post(intent_key=KEY)
        self._post(number="82")
        self.assertEqual(self._list().data["count"], Invoice.objects.count())


class OlderImageTest(BaseAPITestCase):
    """The image before the key still saves a bill and its history on the new schema (PR 1's 0047 rule): the column is
    nullable with no default, so an INSERT that doesn't name it stores none."""

    def test_the_image_before_the_key_saves_a_bill(self):
        old = MigrationLoader(connection).project_state(("billing", "0047_db_defaults_for_rollback")).apps
        bill = old.get_model("billing", "Invoice").objects.create(
            workspace_id=1, business_id=self.business.pk, customer_id=self.customer.pk, invoice_number="RB-48",
            invoice_date=date(2026, 9, 14), type_of_invoice="outward", total_amount=Decimal("10300"))
        old.get_model("billing", "HistoricalInvoice").objects.create(
            id=bill.pk, workspace_id=1, business_id=self.business.pk, customer_id=self.customer.pk,
            invoice_number="RB-48", invoice_date=date(2026, 9, 14), type_of_invoice="outward",
            total_amount=Decimal("10300"), created_at=timezone.now(), updated_at=timezone.now(),
            history_date=timezone.now(), history_type="+")
        old.get_model("billing", "Invoice").objects.create(
            workspace_id=1, business_id=self.business.pk, customer_id=self.customer.pk, invoice_number="RB-49",
            invoice_date=date(2026, 9, 14), type_of_invoice="outward", total_amount=Decimal("0"))
        self.assertEqual(list(Invoice.objects.filter(invoice_number__startswith="RB-").values_list("intent_key",
                                                                                                   flat=True)),
                         [None, None])
        self.assertEqual(Invoice.objects.get(pk=bill.pk).history.get().intent_key, None)


def _held(real, barrier):
    """`real`, then a wait for the other request to get as far, so both pass the key's first check."""
    def wrapper(*args, **kwargs):
        found = real(*args, **kwargs)
        with contextlib.suppress(threading.BrokenBarrierError):
            barrier.wait(timeout=3)
        return found
    return wrapper


@skipUnless(connection.vendor == "postgresql", "two requests at once need a database that runs them at once")
class SameKeyAtOnceTest(TransactionTestCase):
    """§1.3: two requests at once with one key give one bill, one 201 and one 200, never a 500. Both are held past
    the key's first check, so the store's unique rule, or a purchase's firm lock, is what decides."""

    def setUp(self):
        self.firm = Business.objects.create(name="AARAV JEWELLERS", gst_number="08AARAV1234A1ZM", state_name="RAJASTHAN")
        self.party = Customer.objects.create(name="Patel Diamonds", gst_number="08AACCJ1234B1Z1", state_name="RAJASTHAN")
        self.party.businesses.add(self.firm)
        self.user = User.objects.create_user(username="editor_w1", password="pw")
        self.user.groups.add(Group.objects.get_or_create(name="editor")[0])

    def _twice_at_once(self, kind, numbers):
        import billing.api.views as views

        answers = []

        def go(number):
            client = APIClient()
            client.force_authenticate(self.user)
            try:
                answers.append(client.post(reverse("invoice-list"), {
                    "business": self.firm.id, "customer": self.party.id, "invoice_number": number,
                    "invoice_date": "2026-09-14", "type_of_invoice": kind, "intent_key": KEY,
                    "line_items": [LINE]}, format="json").status_code)
            finally:
                connection.close()

        barrier = threading.Barrier(2)
        with mock.patch.object(views, "_bill_for_key", _held(views._bill_for_key, barrier)):
            threads = [threading.Thread(target=go, args=(n,)) for n in numbers]
            for t in threads:
                t.start()
            for t in threads:
                t.join(60)
        self.assertEqual(sorted(answers), [200, 201])
        self.assertEqual(Invoice.objects.filter(business=self.firm, type_of_invoice=kind).count(), 1)

    def test_a_sale_sent_twice_at_once_is_one_bill(self):
        self._twice_at_once(INVOICE_TYPE_OUTWARD, ["81", "81"])

    def test_a_sale_restored_with_the_next_number_at_once_is_one_bill(self):
        # Only the key ties them: the number rule can't (W-1).
        self._twice_at_once(INVOICE_TYPE_OUTWARD, ["81", "82"])

    def test_a_purchase_sent_twice_at_once_is_one_bill(self):
        self._twice_at_once(INVOICE_TYPE_INWARD, ["SJ-101", "SJ-101"])
