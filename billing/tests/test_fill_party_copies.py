"""fill_party_copies: a bill saved by the image before 0044, after a rollback to it, gets its party's details.

The returns and prints read each bill's own copy of its party (B-27). The old
image saves none (0047 gives the columns a default, so it can save at all):
such a dealer's sale filed as B2C and printed no buyer (review of PR 1, I2).
"""

from decimal import Decimal as D
from io import StringIO

from django.core.management import call_command

from billing.models import AuditLog, Invoice
from billing.tests.test_base import BaseAPITestCase


class FillPartyCopiesTest(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.bare = Invoice.objects.create(workspace_id=1, business=self.business, customer=self.customer,
                                           invoice_number="RB-1", invoice_date="2026-07-15", type_of_invoice="outward",
                                           total_amount=D("10300"))
        # As the old image leaves it: the columns' defaults.
        Invoice.objects.filter(pk=self.bare.pk).update(party_name="", party_address="", party_gstin="", party_state="")
        self.kept = Invoice.objects.create(workspace_id=1, business=self.business, customer=self.customer,
                                           invoice_number="RB-2", invoice_date="2026-07-15", type_of_invoice="outward",
                                           total_amount=D("10300"))
        Invoice.objects.filter(pk=self.kept.pk).update(party_address="As on the bill")

    def _run(self, *args):
        out = StringIO()
        call_command("fill_party_copies", *args, stdout=out)
        return out.getvalue()

    def test_it_lists_the_bills_with_no_copy_and_writes_nothing(self):
        out = self._run()
        self.assertIn("RB-1", out)
        self.assertNotIn("RB-2", out)
        self.assertEqual(Invoice.objects.get(pk=self.bare.pk).party_name, "")

    def test_apply_copies_the_customers_details_and_leaves_a_kept_copy(self):
        self._run("--apply")
        bare, kept = Invoice.objects.get(pk=self.bare.pk), Invoice.objects.get(pk=self.kept.pk)
        self.assertEqual((bare.party_name, bare.party_gstin), (self.customer.name, self.customer.gst_number))
        self.assertEqual(kept.party_address, "As on the bill")
        self.assertTrue(AuditLog.objects.filter(entity_name="(repair) fill_party_copies").exists())

    def test_nothing_to_fill_says_so(self):
        self._run("--apply")
        self.assertIn("Every bill holds its party's details.", self._run())



class FillOneCustomersBillsTest(BaseAPITestCase):
    """--customer --field [--was]: what an edit while rolled back would have done, given now.

    A customer edited while rolled back to the image before 0044 reaches no bill, and the form can't always carry the
    edit there now: it saves a GSTIN "NA" as blank and refuses a State it can't read (re-review of PR 1, R3-1). As the
    edit's own rule does, only bills that still carry the old value take the new one: a bill a merge moved, or one an
    earlier "from now on" answer kept, carries another and is left (re-review of PR 1, round 4).
    """

    def setUp(self):
        super().setUp()
        from billing.models import Customer, FiledPeriod

        self.open = self._bill("RB-3", "2026-07-15")
        self.filed = self._bill("RB-4", "2026-03-10")
        FiledPeriod.objects.create(business=self.business, year=2026, month=3)
        other = Customer.objects.create(name="SOMEONE ELSE", address="Old Road")
        self.others = self._bill("RB-5", "2026-07-15", customer=other)
        self.kept = self._bill("RB-6", "2026-07-20")
        Invoice.objects.filter(pk__in=[self.open.pk, self.filed.pk, self.others.pk]).update(
            party_address="Old Road", party_gstin="NA", party_state="ORISSA")
        # Moved here by a merge, or kept by a "from now on": its own details.
        Invoice.objects.filter(pk=self.kept.pk).update(party_address="Raipur", party_gstin="", party_state="ORISSA")
        # The record as the old image left it: put right, behind the bills' backs.
        Customer.objects.filter(pk=self.customer.pk).update(address="New Road", gst_number="22CCCCC0000C1Z5",
                                                             state_name="ODISHA")
        self.customer.refresh_from_db()

    def _bill(self, number, day, customer=None):
        return Invoice.objects.create(workspace_id=1, business=self.business, customer=customer or self.customer,
                                      invoice_number=number, invoice_date=day, type_of_invoice="outward",
                                      total_amount=D("10300"))

    def _run(self, *args):
        out = StringIO()
        call_command("fill_party_copies", "--customer", str(self.customer.pk), *args, stdout=out)
        return out.getvalue()

    def _copy(self, inv):
        inv = Invoice.objects.get(pk=inv.pk)
        return inv.party_address, inv.party_gstin, inv.party_state

    def test_it_lists_the_open_bills_still_carrying_the_old_value_and_writes_nothing(self):
        out = self._run("--field", "gstin", "--was", "NA")
        self.assertIn("RB-3", out)
        self.assertIn("GSTIN NA → 22CCCCC0000C1Z5", out)
        for number in ("RB-4", "RB-5", "RB-6"):
            self.assertNotIn(number, out)
        self.assertEqual(self._copy(self.open)[1], "NA")

    def test_apply_gives_them_the_new_value_of_that_detail_only(self):
        self._run("--field", "state", "--was", "ORISSA", "--apply")
        self.assertEqual(self._copy(self.open), ("Old Road", "NA", "ODISHA"))
        self.assertEqual(self._copy(self.kept), ("Raipur", "", "ODISHA"))
        self.assertEqual(self._copy(self.filed), ("Old Road", "NA", "ORISSA"))
        self.assertEqual(self._copy(self.others), ("Old Road", "NA", "ORISSA"))
        self.assertTrue(AuditLog.objects.filter(entity_name="(repair) fill_party_copies").exists())

    def test_a_bill_carrying_another_value_is_left(self):
        self._run("--field", "address", "--was", "Old Road", "--apply")
        self.assertEqual(self._copy(self.open)[0], "New Road")
        self.assertEqual(self._copy(self.kept)[0], "Raipur")

    def test_the_old_value_is_blank_unless_given(self):
        self._run("--field", "gstin", "--apply")
        self.assertEqual(self._copy(self.kept)[1], "22CCCCC0000C1Z5")
        self.assertEqual(self._copy(self.open)[1], "NA")

    def test_no_bill_left_carrying_it_says_so(self):
        self._run("--field", "state", "--was", "ORISSA", "--apply")
        self.assertIn("No bill of Test Customer in a month not filed carries State ORISSA.",
                      self._run("--field", "state", "--was", "ORISSA"))

    def test_a_value_the_customer_still_has_gives_nothing(self):
        out = self._run("--field", "address", "--was", "New Road", "--apply")
        self.assertIn("Test Customer's address is New Road: there is nothing to give the bills.", out)
        self.assertEqual(self._copy(self.open)[0], "Old Road")

    def test_an_unknown_customer_is_refused(self):
        from django.core.management.base import CommandError

        with self.assertRaisesMessage(CommandError, "No customer with id 999999."):
            call_command("fill_party_copies", "--customer", "999999", "--field", "gstin", stdout=StringIO())

    def test_the_detail_goes_with_the_customer(self):
        from django.core.management.base import CommandError

        with self.assertRaisesMessage(CommandError, "Name the detail to give the bills with --field"):
            self._run()
        with self.assertRaisesMessage(CommandError, "--field and --was go with --customer."):
            call_command("fill_party_copies", "--field", "gstin", stdout=StringIO())
