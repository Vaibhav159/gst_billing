"""Group 7: who may change what, and what is written down (D-03, D-16, D-31, C-34, C-25).

D-03: a staff admin could reset the owner's password, deactivate the owner or themselves, and demote
themselves while the last admin. D-16: an editor could change the firm's GSTIN, the bank account printed
on every bill for payments to go to, and the credit the returns start from. D-31: any user could post a
made-up audit entry: a merge, an import, a print of a bill that doesn't exist. C-34: the inward-bill API
stored any total it was sent. C-25: purchases from Inward Bills, the suppliers they added, capture
deletes and ECRRS edits left no audit trail. And the server printed the Redis password at startup.
"""

import json
import os
import subprocess
import sys
from pathlib import Path

from django.contrib.auth.models import Group, User
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from django.urls import reverse
from rest_framework.test import APIClient

from billing.models import AuditLog, Business, Customer, Invoice, InwardCapture
from billing.tests.test_base import BaseAPITestCase

PASSWORD = "Str0ng-pass-1234"


def _user(name, role=None, owner=False):
    user = User.objects.create_user(username=name, password=PASSWORD, is_superuser=owner, is_staff=owner)
    if role:
        user.groups.add(Group.objects.get_or_create(name=role)[0])
    return user


def _client(user):
    client = APIClient()
    client.force_authenticate(user=user)
    return client


class UserManagementGuardTest(TestCase):
    """D-03."""

    def setUp(self):
        self.owner = _user("owner", owner=True)
        self.admin = _user("staff_admin", "admin")
        self.url = reverse("user-management")

    def _patch(self, by, **data):
        return _client(by).patch(self.url, data, format="json")

    def test_a_staff_admin_cant_touch_the_owner(self):
        for change in ({"password": "N3w-pass-45678"}, {"is_active": False}, {"role": "viewer"}):
            r = self._patch(self.admin, user_id=self.owner.id, **change)
            self.assertEqual(r.status_code, 403, (change, r.data))
        self.owner.refresh_from_db()
        self.assertTrue(self.owner.is_active)
        self.assertTrue(self.owner.check_password(PASSWORD))
        self.assertTrue(self.owner.is_superuser)

    def test_the_owner_can_manage_another_owner(self):
        partner = _user("partner", owner=True)
        self.assertEqual(self._patch(self.owner, user_id=partner.id, is_active=False).status_code, 200)

    def test_no_one_changes_their_own_role_or_status(self):
        # Deactivating yourself, or demoting yourself as the last admin, left the shop with no admin.
        for change in ({"is_active": False}, {"role": "editor"}):
            r = self._patch(self.admin, user_id=self.admin.id, **change)
            self.assertEqual(r.status_code, 400, (change, r.data))
        self.admin.refresh_from_db()
        self.assertTrue(self.admin.is_active)
        self.assertEqual(list(self.admin.groups.values_list("name", flat=True)), ["admin"])

    def test_your_own_password_stays_yours_to_change(self):
        # Sent with the role and status as they are, as a form may send them.
        r = self._patch(self.admin, user_id=self.admin.id, password="N3w-pass-45678", role="admin", is_active=True)
        self.assertEqual(r.status_code, 200, r.data)

    def test_the_list_says_who_is_an_owner(self):
        rows = {u["username"]: u for u in _client(self.admin).get(self.url).data}
        self.assertEqual((rows["owner"]["is_owner"], rows["staff_admin"]["is_owner"]), (True, False))


class ProfileRoleTest(TestCase):
    """D-32: the role as it is now; the login token's is the one at login."""

    def test_the_profile_says_the_role_and_whether_an_owner(self):
        staff = _user("staff", "editor")
        self.assertEqual(_client(staff).get(reverse("profile")).data["role"], "editor")
        staff.groups.set([Group.objects.get_or_create(name="viewer")[0]])
        data = _client(staff).get(reverse("profile")).data
        self.assertEqual((data["role"], data["is_owner"]), ("viewer", False))
        self.assertTrue(_client(_user("owner", owner=True)).get(reverse("profile")).data["is_owner"])


class FirmAdminFieldsTest(TestCase):
    """D-16, decided 25 Oct: the firm's GSTIN and bank are the admin's and the owner's; and the starting credit (C-06)."""

    def setUp(self):
        self.firm = Business.objects.create(name="KIRAN GOLD HOUSE", gst_number="22AAAAA0000A1Z5", state_name="CHHATTISGARH",
                                            bank_account_number="50100123456789")
        self.editor = _client(_user("staff_editor", "editor"))
        self.admin = _client(_user("staff_admin", "admin"))
        self.url = reverse("business-detail", args=[self.firm.pk])

    def test_an_editor_cant_change_the_gstin_the_bank_or_the_starting_credit(self):
        for change in ({"gst_number": "22DDDDD0000D1Z5"}, {"bank_account_number": "99999999"}, {"bank_ifsc_code": "HDFC0000001"},
                       {"opening_credit_cgst": "500.00", "opening_credit_month": "2026-04-01"}):
            r = self.editor.patch(self.url, change, format="json")
            self.assertEqual(r.status_code, 403, (change, r.data))
        self.firm.refresh_from_db()
        self.assertEqual((self.firm.gst_number, self.firm.bank_account_number, self.firm.opening_credit_cgst or 0),
                         ("22AAAAA0000A1Z5", "50100123456789", 0))

    def test_an_editor_changes_the_rest_and_sends_these_back_unchanged(self):
        # As the firm form saves: every field, these as they were.
        r = self.editor.patch(self.url, {"address": "12 Bazaar", "gst_number": "22AAAAA0000A1Z5",
                                         "bank_account_number": "50100123456789", "bank_name": ""}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.firm.refresh_from_db()
        self.assertEqual(self.firm.address, "12 Bazaar")

    def test_an_editor_cant_add_a_firm(self):
        r = self.editor.post(reverse("business-list"), {"name": "NEW FIRM", "gst_number": "22DDDDD0000D1Z5"}, format="json")
        self.assertEqual(r.status_code, 403, r.data)
        self.assertFalse(Business.objects.filter(name="NEW FIRM").exists())

    def test_an_admin_can(self):
        r = self.admin.patch(self.url, {"gst_number": "22DDDDD0000D1Z5", "bank_account_number": "99999999"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)


class AuditLogPostTest(TestCase):
    """D-31: what the browser may write in the audit log, and about what."""

    def setUp(self):
        self.viewer = _client(_user("staff_viewer", "viewer"))
        self.url = reverse("auditlog-log")
        firm = Business.objects.create(name="KIRAN GOLD HOUSE", gst_number="22AAAAA0000A1Z5")
        buyer = Customer.objects.create(name="LOCAL BUYER")
        self.bill = Invoice.objects.create(business=firm, customer=buyer, invoice_number="31", invoice_date="2026-07-15",
                                           type_of_invoice="outward")

    def _log(self, **data):
        return self.viewer.post(self.url, {"entity": "invoice", "entity_id": 0, "entity_name": "x", **data}, format="json")

    def test_the_browser_logs_its_prints_and_exports(self):
        # As Reports, Bulk PDF and the backup page send them.
        r = self._log(action="exported", entity_name="KIRAN-GOLD-HOUSE_Sep-2026_report.xlsx", details="Exported 5 invoices")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(self._log(action="printed", entity_name="Bulk Print (3 invoices)").status_code, 200)

    def test_it_cant_claim_what_the_server_records(self):
        for action in ("merged", "imported", "created", "updated", "deleted"):
            self.assertEqual(self._log(action=action).status_code, 400, action)
        self.assertFalse(AuditLog.objects.exists())

    def test_it_names_only_a_record_that_exists_and_by_its_own_name(self):
        self.assertEqual(self._log(action="printed", entity_id=999999).status_code, 400)
        self.assertEqual(self._log(action="printed", entity="settings").status_code, 400)
        self.assertEqual(self._log(action="printed", entity_id=self.bill.pk, entity_name="FAKE").status_code, 200)
        self.assertEqual(AuditLog.objects.get().entity_name, "31")


class InwardBillTotalTest(BaseAPITestCase):
    """C-34: a script could store any total; a supplier's own rounding is all a total may add."""

    def _post(self, bill_total, number="SJ-1", supplier="SJ GOLD"):
        return self.client.post(reverse("inward-bill-list"), {
            "business_id": self.business.id, "supplier_name": supplier, "supplier_gstin": "22CCCCC0000C1Z5",
            "invoice_number": number, "invoice_date": "2026-05-05", "bill_total": bill_total,
            "lines": json.dumps([{"product_name": "Gold bar", "hsn_code": "710813", "quantity": "1", "rate": "10000",
                                  "gst_tax_rate": "0.03", "unit": "gms"}]),
        })

    def test_a_total_far_from_the_lines_is_refused(self):
        r = self._post("99999")
        self.assertEqual(r.status_code, 400, r.data)
        self.assertIn("10300.00", str(r.data))
        self.assertFalse(Invoice.objects.filter(invoice_number="SJ-1").exists())

    def test_a_total_within_a_rupee_is_the_bills(self):
        r = self._post("10301.00")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(str(Invoice.objects.get(invoice_number="SJ-1").total_amount), "10301.000")
        self.assertEqual(self._post("10301.01", number="SJ-2").status_code, 400)


class InwardAuditTrailTest(BaseAPITestCase):
    """C-25."""

    def _post(self, supplier):
        return self.client.post(reverse("inward-bill-list"), {
            "business_id": self.business.id, "supplier_name": supplier, "supplier_gstin": "22CCCCC0000C1Z5",
            "invoice_number": "SJ-1", "invoice_date": "2026-05-05",
            "lines": json.dumps([{"product_name": "Gold bar", "hsn_code": "710813", "quantity": "1", "rate": "10000",
                                  "gst_tax_rate": "0.03", "unit": "gms"}]),
        })

    def test_a_purchase_and_the_supplier_it_adds_are_logged(self):
        r = self._post("NEW SUPPLIER")
        self.assertEqual(r.status_code, 201, r.data)
        created = AuditLog.objects.filter(action="created")
        self.assertTrue(created.filter(entity="invoice", entity_id=r.data["id"], entity_name="SJ-1").exists())
        supplier = Customer.objects.get(name="NEW SUPPLIER")
        self.assertTrue(created.filter(entity="customer", entity_id=supplier.pk).exists())

    def test_its_undo_takes_the_purchase_back(self):
        r = self._post("NEW SUPPLIER")
        entry = AuditLog.objects.get(entity="invoice", entity_id=r.data["id"], action="created")
        self.assertEqual(self.client.post(reverse("auditlog-undo", args=[entry.pk])).status_code, 200)
        self.assertFalse(Invoice.objects.filter(pk=r.data["id"]).exists())

    def test_a_capture_deleted_is_logged(self):
        capture = InwardCapture.objects.create(business=self.business, supplier_hint="SJ GOLD", note="2 bars",
                                               image=SimpleUploadedFile("bill.jpg", b"\xff\xd8\xff", content_type="image/jpeg"))
        self.assertEqual(self.client.delete(reverse("inward-capture-detail", args=[capture.pk])).status_code, 204)
        entry = AuditLog.objects.get(entity="inward_capture", entity_id=capture.pk)
        self.assertEqual(entry.action, "deleted")
        self.assertIn("SJ GOLD", entry.details)

    def test_an_ecrrs_edit_is_logged_with_what_changed_and_offers_no_undo(self):
        r = self.client.patch(reverse("itc-reclaim-ledger", args=[self.business.pk]), {"opening_cgst": "500.00"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        entry = AuditLog.objects.get(entity="itc_ledger")
        self.assertEqual((entry.action, entry.entity_id), ("updated", self.business.pk))
        self.assertEqual(entry.changes["opening_cgst"], {"old": "0.00", "new": "500.00"})
        listed = next(e for e in self.client.get(reverse("auditlog-list")).data["results"] if e["id"] == entry.pk)
        self.assertFalse(listed["can_undo"])


class StartupLogTest(TestCase):
    def test_the_redis_password_isnt_printed(self):
        root = Path(__file__).resolve().parents[2]
        env = {**os.environ, "REDIS_PASSWORD": "not-a-real-redis-password"}
        env.pop("DJANGO_SETTINGS_MODULE", None)
        out = subprocess.run([sys.executable, "-c", "import gst_billing.settings"], cwd=root, env=env,
                             capture_output=True, text=True, timeout=60)
        self.assertNotIn("not-a-real-redis-password", out.stdout + out.stderr)
        self.assertIn("localhost", out.stdout)
