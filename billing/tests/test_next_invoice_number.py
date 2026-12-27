"""The next sale number the bill form suggests (B-04, D-15).

It continues the firm's own numbering: the firm's prefix, or with none set, the
prefix of the firm's own latest bill of that type. A supplier's number typed in
as a purchase never lends a sale its prefix, and a prefix may hold digits or a
dash, as the firm form allows.
"""

from django.urls import reverse

from billing.constants import INVOICE_TYPE_INWARD, INVOICE_TYPE_OUTWARD
from billing.models import Business, Customer, Invoice
from billing.tests.test_base import BaseAPITestCase


class NextNumberTest(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.supplier = Customer.objects.create(
            name="SURAT SUPPLIER", gst_number="24AAAAA1234A1Z5", state_name="GUJARAT")

    def _firm(self, prefix=""):
        return Business.objects.create(
            name=f"FIRM {prefix or 'PLAIN'}", gst_number="08AAGPL3375F1ZO",
            state_name="RAJASTHAN", invoice_prefix=prefix)

    def _bill(self, firm, number, kind=INVOICE_TYPE_OUTWARD, day="2026-10-01"):
        party = self.supplier if kind == INVOICE_TYPE_INWARD else self.customer
        return Invoice.objects.create(
            business=firm, customer=party, invoice_number=number,
            invoice_date=day, type_of_invoice=kind)

    def _next(self, firm, kind=INVOICE_TYPE_OUTWARD, day="2026-10-19"):
        r = self.client.get(
            reverse("invoice-next-invoice-number"),
            {"business_id": firm.id, "type_of_invoice": kind, "invoice_date": day})
        self.assertEqual(r.status_code, 200, r.data)
        return r.data["next_invoice_number"]

    def test_a_purchase_number_never_lends_a_sale_its_prefix(self):
        firm = self._firm()
        self._bill(firm, "21")
        self._bill(firm, "SRT/2026-27/0099", kind=INVOICE_TYPE_INWARD, day="2026-10-05")
        self.assertEqual(self._next(firm), "22")

    def test_with_no_prefix_set_a_sale_continues_the_firms_own_sales(self):
        firm = self._firm()
        self._bill(firm, "SGJ/2026-27/107")
        self._bill(firm, "SRT/2026-27/0099", kind=INVOICE_TYPE_INWARD, day="2026-10-05")
        self.assertEqual(self._next(firm), "SGJ/2026-27/108")

    def test_a_prefix_with_a_digit_or_dash_counts_up(self):
        for prefix in ("KGH2", "K-G"):
            firm = self._firm(prefix)
            self._bill(firm, f"{prefix}/2026-27/7")
            self.assertEqual(self._next(firm), f"{prefix}/2026-27/8", prefix)

    def test_with_no_prefix_set_a_digit_or_dash_prefix_is_continued(self):
        firm = self._firm()
        self._bill(firm, "KGH2/2026-27/7")
        self.assertEqual(self._next(firm), "KGH2/2026-27/8")

    def test_a_stray_older_series_doesnt_push_a_plain_firms_count(self):
        # The firm's newest bill decides its series; only that series counts on (re-review of D-15).
        firm = self._firm()
        self._bill(firm, "B2/2026-27/900")
        self._bill(firm, "21")
        self.assertEqual(self._next(firm), "22")

    def test_a_back_dated_entry_from_last_year_doesnt_switch_this_years_series(self):
        # The series is the year's, newest by date: a paper bill entered late doesn't decide it.
        firm = self._firm()
        for n in range(1, 6):
            self._bill(firm, f"B2/2026-27/{n}", day=f"2026-10-0{n}")
        self._bill(firm, "250", day="2026-03-10")
        self.assertEqual(self._next(firm), "B2/2026-27/6")

    def test_an_older_bill_entered_late_doesnt_switch_the_series(self):
        firm = self._firm()
        self._bill(firm, "B2/2026-27/50", day="2026-10-10")
        self._bill(firm, "21", day="2026-05-01")
        self.assertEqual(self._next(firm), "B2/2026-27/51")

    def test_a_new_year_starts_in_last_years_series(self):
        firm = self._firm()
        self._bill(firm, "B2/2025-26/400", day="2026-03-20")
        self.assertEqual(self._next(firm, day="2026-04-02"), "B2/2026-27/1")

    def test_a_new_prefix_carries_on_from_the_years_count(self):
        firm = self._firm("KGH")
        self._bill(firm, "45")
        self.assertEqual(self._next(firm), "KGH/2026-27/46")

    def test_with_two_series_in_use_the_firms_own_counts_on(self):
        # Counted across both, the KGH series jumped from 7 to 46, and Table 13 filed 8 to 45 as cancelled.
        firm = self._firm("KGH")
        self._bill(firm, "45")
        self._bill(firm, "KGH/2026-27/7")
        self.assertEqual(self._next(firm), "KGH/2026-27/8")

    def test_a_timestamp_like_number_still_doesnt_count(self):
        firm = self._firm()
        self._bill(firm, "3")
        self._bill(firm, "TEST-1778345121")
        self.assertEqual(self._next(firm), "4")


class PrefixValidationTest(BaseAPITestCase):
    """The prefix goes before "/2026-27/1", so it can't hold a slash or a space."""

    def _patch(self, prefix):
        return self.client.patch(
            reverse("business-detail", args=[self.business.id]),
            {"invoice_prefix": prefix}, format="json")

    def test_letters_digits_and_dashes_are_taken(self):
        for good in ("SGJ", "KGH2", "K-G", "sgj", ""):
            r = self._patch(good)
            self.assertEqual(r.status_code, 200, (good, r.data))
            self.assertEqual(Business.objects.get(pk=self.business.pk).invoice_prefix, good)

    def test_spaces_around_it_are_dropped(self):
        r = self._patch("  SGJ ")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(Business.objects.get(pk=self.business.pk).invoice_prefix, "SGJ")

    def test_a_slash_space_or_other_mark_is_refused(self):
        for bad in ("SG/J", "SG J", "SGJ/2026-27", "SG.J", "SG_J"):
            r = self._patch(bad)
            self.assertEqual(r.status_code, 400, bad)
            self.assertIn("invoice_prefix", r.data)
        self.assertEqual(Business.objects.get(pk=self.business.pk).invoice_prefix, "")

    def test_an_unchanged_odd_prefix_from_before_still_saves(self):
        # Stored before the check: the firm form must stay saveable while the prefix isn't changed.
        Business.objects.filter(pk=self.business.pk).update(invoice_prefix="SG J")
        r = self._patch("SG J")
        self.assertEqual(r.status_code, 200, r.data)
        r = self._patch("SG/J")
        self.assertEqual(r.status_code, 400)
