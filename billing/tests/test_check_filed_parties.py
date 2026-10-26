"""check_filed_parties: the bills in filed months whose party, as 0044 copied it, isn't what was filed.

0044 filled each bill's copy of its party from the customers as they were that
day, filed months too. A customer corrected after a month was filed had its
new details copied onto that month's bills, while the return holds the old.
"""

from datetime import datetime, timedelta, timezone
from decimal import Decimal as D
from io import StringIO

from django.core.management import call_command
from django.db.migrations.recorder import MigrationRecorder

from billing.models import AuditLog, Customer, FiledPeriod, Invoice
from billing.tests.test_base import BaseAPITestCase

FILED = datetime(2026, 7, 10, 12, 0, tzinfo=timezone.utc)
OLD, NEW = "08AAAAA0000A1Z5", "08BBBBB0000B1Z5"


class CheckFiledPartiesTest(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.dealer = Customer.objects.create(workspace_id=1, name="ASHA TRADERS", gst_number=NEW, state_name="RAJASTHAN",
                                              address="12 Johari Bazaar")
        self.bill = Invoice.objects.create(workspace_id=1, business=self.business, customer=self.dealer,
                                           invoice_number="F-1", invoice_date="2026-06-15", type_of_invoice="outward",
                                           total_amount=D("10300"))
        period = FiledPeriod.objects.create(business=self.business, year=2026, month=6)
        FiledPeriod.objects.filter(pk=period.pk).update(created_at=FILED)

    def _edit(self, when, changes=None, snapshot=None, action="updated", details=""):
        entry = AuditLog.objects.create(action=action, entity="customer", entity_id=self.dealer.pk,
                                        entity_name=self.dealer.name, changes=changes, snapshot=snapshot, details=details)
        AuditLog.objects.filter(pk=entry.pk).update(timestamp=when)

    def _report(self, *args):
        out = StringIO()
        call_command("check_filed_parties", *args, stdout=out)
        return out.getvalue()

    def test_a_gstin_corrected_after_the_month_was_filed_is_listed(self):
        self._edit(datetime(2026, 8, 1, tzinfo=timezone.utc), changes={"gst_number": {"old": OLD, "new": NEW}})
        out = self._report()
        self.assertIn("F-1", out)
        self.assertIn(f"GSTIN: filed with {OLD}, the bill has {NEW}", out)

    def test_the_first_edit_after_filing_says_what_was_filed(self):
        # Two corrections after filing: the return was made with what came before the first.
        self._edit(datetime(2026, 8, 1, tzinfo=timezone.utc), changes={"gst_number": {"old": OLD, "new": "08CCCCC0000C1Z5"}})
        self._edit(datetime(2026, 8, 2, tzinfo=timezone.utc), changes={"gst_number": {"old": "08CCCCC0000C1Z5", "new": NEW}})
        self.assertIn(f"GSTIN: filed with {OLD}, the bill has {NEW}", self._report())

    def test_an_edit_before_the_month_was_filed_is_not_listed(self):
        self._edit(datetime(2026, 7, 1, tzinfo=timezone.utc), changes={"gst_number": {"old": OLD, "new": NEW}})
        self.assertIn("No bill in a filed month", self._report())

    def test_an_edit_that_kept_the_detail_the_bill_has_is_not_listed(self):
        # The same detail written another way, or another field changed.
        self._edit(datetime(2026, 8, 1, tzinfo=timezone.utc), changes={
            "name": {"old": "asha  traders", "new": "ASHA TRADERS"}, "mobile": {"old": "", "new": "9876543210"}})
        self.assertIn("No bill in a filed month", self._report())

    def test_an_entry_from_before_changes_were_kept_is_read_from_its_snapshot(self):
        self._edit(datetime(2026, 8, 1, tzinfo=timezone.utc), snapshot={
            "name": "ASHA TRADERS", "gst_number": OLD, "state_name": "RAJASTHAN", "address": "12 Johari Bazaar"})
        self.assertIn(f"GSTIN: filed with {OLD}, the bill has {NEW}", self._report())

    def test_a_month_not_filed_is_not_looked_at(self):
        self.bill.invoice_date = "2026-07-15"
        Invoice.objects.filter(pk=self.bill.pk).update(invoice_date="2026-07-15")
        self._edit(datetime(2026, 8, 1, tzinfo=timezone.utc), changes={"gst_number": {"old": OLD, "new": NEW}})
        self.assertIn("No bill in a filed month", self._report())

    def test_another_firm_is_left_out_when_asked(self):
        self._edit(datetime(2026, 8, 1, tzinfo=timezone.utc), changes={"gst_number": {"old": OLD, "new": NEW}})
        self.assertIn("No bill in a filed month", self._report("--business", str(self.business.pk + 1)))
        self.assertIn("F-1", self._report("--business", str(self.business.pk)))

    def test_it_writes_nothing(self):
        self._edit(datetime(2026, 8, 1, tzinfo=timezone.utc), changes={"gst_number": {"old": OLD, "new": NEW}})
        logged = AuditLog.objects.count()
        self._report()
        self.bill.refresh_from_db()
        self.assertEqual((self.bill.party_gstin, AuditLog.objects.count()), (NEW, logged))

    # A merge from before this release moved a record's bills to the one kept, whose details 0044 then copied onto
    # them: the audit log keeps no copy of what they had (re-review of G8, N4).
    MERGED = "Merged 'ASHA T.' (#9) into 'ASHA TRADERS' (1 invoices transferred)"

    def test_a_merge_after_filing_lists_its_bills_for_a_check_by_hand(self):
        self._edit(datetime(2026, 8, 1, tzinfo=timezone.utc), action="merged", details=self.MERGED)
        out = self._report()
        self.assertIn("check by hand", out)
        self.assertIn("F-1", out)
        self.assertIn(self.MERGED, out)

    def test_a_merge_after_0044_changed_no_bill_and_is_not_listed(self):
        applied = MigrationRecorder.Migration.objects.get(app="billing", name="0044_invoice_party").applied
        self._edit(applied + timedelta(days=1), action="merged", details=self.MERGED)
        self.assertNotIn("F-1", self._report())

    def test_it_says_what_it_cant_see(self):
        # An all-clear over what it can't read was a false one: admin edits, details an import filled in, and a month
        # marked filed after its return was.
        for out in (self._report(), self._report("--business", str(self.business.pk))):
            self.assertIn("It can't see an edit made in the Django admin, a detail filled in by an import", out)
            # A re-lock makes a new filed mark: an edit before it reads as before the filing (review of PR 1, M5).
            self.assertIn("A month unlocked and locked again counts from its last locking", out)
