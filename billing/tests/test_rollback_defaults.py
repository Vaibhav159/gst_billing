"""The image before this release can still save a bill and a firm on the schema this release migrates to.

Django drops a new column's default once it has added it, so the old image's
INSERTs, which don't name the new columns, failed on NOT NULL. A rollback by
pinning the old image, as DEPLOYMENT.md's "Roll back" says, left billing down
behind a green health check (review of PR 1, I2). Each model here is as the old
image has it: the migration state before this release's columns.
"""

from datetime import date
from decimal import Decimal as D

from django.db import connection
from django.db.migrations.loader import MigrationLoader
from django.utils import timezone

from billing.models import Business, Invoice
from billing.tests.test_base import BaseAPITestCase

BEFORE = ("billing", "0041_lineitem_customer_protect")


class OldImageSavesTest(BaseAPITestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.old = MigrationLoader(connection).project_state(BEFORE).apps

    def test_the_old_image_saves_a_bill_and_its_history(self):
        bill = self.old.get_model("billing", "Invoice").objects.create(
            workspace_id=1, business_id=self.business.pk, customer_id=self.customer.pk, invoice_number="RB-1",
            invoice_date=date(2026, 7, 15), type_of_invoice="outward", total_amount=D("10300"))
        self.old.get_model("billing", "HistoricalInvoice").objects.create(
            id=bill.pk, workspace_id=1, business_id=self.business.pk, customer_id=self.customer.pk,
            invoice_number="RB-1", invoice_date=date(2026, 7, 15), type_of_invoice="outward",
            total_amount=D("10300"), created_at=timezone.now(), updated_at=timezone.now(),
            history_date=timezone.now(), history_type="+")
        saved = Invoice.objects.get(pk=bill.pk)
        self.assertEqual((saved.round_off, saved.place_of_supply, saved.party_name, saved.party_gstin),
                         (D("0"), "", "", ""))
        self.assertEqual(saved.history.count(), 1)

    def test_the_old_image_saves_a_firm(self):
        firm = self.old.get_model("billing", "Business").objects.create(name="OLD IMAGE FIRM", gst_number="08ABCDE1234A1Z5")
        saved = Business.objects.get(pk=firm.pk)
        self.assertEqual((saved.opening_credit_cgst, saved.opening_credit_sgst, saved.opening_credit_igst),
                         (D("0"), D("0"), D("0")))
