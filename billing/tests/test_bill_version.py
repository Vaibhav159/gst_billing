"""A bill changed since the form opened it is refused, not overwritten (W-5, the breaker walkthrough).

Opened in two tabs, or on two devices, one bill took both saves: each said "Invoice Updated", and the server kept the
second whole, the first change gone (sale 482, purchase 485). PR 1's check of a kept line caught only a line sent
unchanged. The form now sends the version it opened, the bill's updated_at as the API served it; another is a 409 in
plain words, taken under the bill's row lock, and the bill stays as the first save left it.
"""

from decimal import Decimal as D

from django.contrib.auth.models import Group, User
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from billing.models import Invoice
from billing.tests.test_base import BaseAPITestCase


def gold(rate):
    """A line of 1 g of gold at `rate` and 3%, as the form sends it."""
    half = D(rate) * D("0.015")
    return {"product_name": "Gold", "hsn_code": "711319", "gst_tax_rate": "0.03", "quantity": "1", "rate": str(rate),
            "unit": "gms", "cgst": str(half), "sgst": str(half), "igst": "0", "amount": str(D(rate) + 2 * half)}


class BillVersionTest(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.user.first_name = "Kiran"
        self.user.save()

    def _opened(self):
        """The version the bill form loads with the bill."""
        return self.client.get(reverse("invoice-detail", args=[self.invoice.id])).data["updated_at"]

    def _save(self, version, rate, mode="bank"):
        body = {"invoice": {"payment_mode": mode}, "line_items": [gold(rate)]}
        if version is not None:
            body["version"] = version
        return self.client.post(reverse("invoice-update-line-items", args=[self.invoice.id]), body, format="json")

    def _rates(self):
        return list(Invoice.objects.get(pk=self.invoice.pk).lineitem_set.values_list("rate", flat=True))

    def test_the_second_save_from_one_opened_version_is_refused_and_the_first_kept(self):
        opened = self._opened()
        first = self._save(opened, 6600, mode="cash")
        self.assertEqual(first.status_code, 200, first.data)
        second = self._save(opened, 6502)
        self.assertEqual(second.status_code, 409, second.data)
        self.assertEqual(second.data["error"], "bill_changed")
        self.assertRegex(second.data["detail"], (
            r"^This bill was changed since you opened it \(by Kiran at \d{1,2}:\d\d [ap]m, \d{1,2} [A-Z][a-z]{2}\)\. "
            r"Reload it to see the change; your edits are still on this form\.$"))
        # As the first save left it: its rate and payment, its total.
        bill = Invoice.objects.get(pk=self.invoice.pk)
        self.assertEqual(self._rates(), [D("6600")])
        self.assertEqual((bill.payment_mode, bill.total_amount), ("cash", D("6798")))

    def test_a_save_from_the_version_now_goes_through(self):
        first = self._save(self._opened(), 6600)
        again = self._save(first.data["updated_at"], 6700)
        self.assertEqual(again.status_code, 200, again.data)
        self.assertEqual(self._rates(), [D("6700")])
        self.assertEqual(self._save(self._opened(), 6800).status_code, 200)

    def test_a_payment_mode_patch_since_counts_as_a_change(self):
        # The form sends the payment it shows: saved over the PATCH, it put the old mode back.
        opened = self._opened()
        patched = self.client.patch(reverse("invoice-detail", args=[self.invoice.id]), {"payment_mode": "credit"},
                                    format="json")
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(self._save(opened, 6600).status_code, 409)
        self.assertEqual(Invoice.objects.get(pk=self.invoice.pk).payment_mode, "credit")

    def test_a_line_changed_on_its_own_since_counts_as_a_change(self):
        # The line API writes the bill's total with update(), which moved no updated_at.
        opened = self._opened()
        line = self.invoice.lineitem_set.get()
        r = self.client.patch(reverse("lineitem-detail", args=[line.id]), {"quantity": "2", "amount": "2360", "cgst": "180",
                                                                         "sgst": "180"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(self._save(opened, 6600).status_code, 409)
        self.assertEqual(self._rates(), [D("1000")])

    def test_no_word_from_another_user_but_the_time_when_nobody_is_on_record(self):
        opened = self._opened()
        # A change no audit entry records (an import's repair, the shell): the time alone.
        Invoice.objects.get(pk=self.invoice.pk).save()
        r = self._save(opened, 6600)
        self.assertEqual(r.status_code, 409, r.data)
        self.assertTrue(r.data["detail"].startswith("This bill was changed since you opened it (at "), r.data["detail"])

    def _patched_by_meera(self):
        """A second user changes the bill's payment mode on its own page, which writes an audit entry."""
        meera = User.objects.create_user(username="meera", first_name="Meera")
        meera.groups.add(Group.objects.get(name="admin"))
        other = APIClient()
        other.force_authenticate(user=meera)
        r = other.patch(reverse("invoice-detail", args=[self.invoice.id]), {"payment_mode": "credit"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)

    def test_the_words_name_whoever_made_the_change(self):
        opened = self._opened()
        self._patched_by_meera()
        r = self._save(opened, 6600)
        self.assertEqual(r.status_code, 409, r.data)
        self.assertTrue(r.data["detail"].startswith("This bill was changed since you opened it (by Meera at "), r.data["detail"])

    def test_no_name_beside_the_time_of_a_later_change_nobody_is_on_record_for(self):
        # Review R2-3: Meera's edit, then a GSTR-2A repair, which moves updated_at and logs no entry for the bill. The
        # name came from Meera's entry and the time from the repair: "by Meera at" a time she changed nothing.
        opened = self._opened()
        self._patched_by_meera()
        Invoice.objects.filter(pk=self.invoice.pk).update(updated_at=timezone.now())
        r = self._save(opened, 6600)
        self.assertEqual(r.status_code, 409, r.data)
        self.assertNotIn("Meera", r.data["detail"])
        self.assertTrue(r.data["detail"].startswith("This bill was changed since you opened it (at "), r.data["detail"])

    def test_a_save_with_no_version_goes_on_as_before(self):
        # The other callers, and a tab opened before this release, send none.
        self._save(self._opened(), 6600)
        r = self._save(None, 6502)
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(self._rates(), [D("6502")])
