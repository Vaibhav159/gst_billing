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
from decimal import Decimal as D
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
        self.assertEqual(self._patch(self.owner, user_id=partner.id, password="N3w-pass-45678").status_code, 200)

    def test_an_owners_role_isnt_changed_here(self):
        # Review "wave", W2: an owner is an admin whatever their groups (get_user_role), so the owner setting a partner
        # owner to viewer left him an admin, while the log said "Changed the role from admin to viewer".
        partner = _user("partner", owner=True)
        partner.groups.add(Group.objects.get_or_create(name="admin")[0])
        Group.objects.get_or_create(name="viewer")
        r = self._patch(self.owner, user_id=partner.id, role="viewer")
        self.assertEqual((r.status_code, r.data["error"]), (400, "An owner's role can't be changed here."))
        partner.refresh_from_db()
        self.assertEqual(list(partner.groups.values_list("name", flat=True)), ["admin"])
        self.assertFalse(AuditLog.objects.exists())
        # Sent as it is, it changes nothing, and is no refusal.
        self.assertEqual(self._patch(self.owner, user_id=partner.id, role="admin").status_code, 200)
        self.assertFalse(AuditLog.objects.exists())

    def test_a_django_admin_login_is_the_owners_to_change_too(self):
        # R4, S4: a staff admin could set the password of an is_staff account that isn't an owner (an accountant's
        # limited Django-admin login, say), then sign in to the Django admin as them.
        accountant = User.objects.create_user(username="accountant", password=PASSWORD, is_staff=True)
        accountant.groups.add(Group.objects.get_or_create(name="viewer")[0])
        for change in ({"password": "N3w-pass-45678"}, {"is_active": False}, {"role": "editor"}):
            r = self._patch(self.admin, user_id=accountant.id, **change)
            self.assertEqual(r.status_code, 403, (change, r.data))
        accountant.refresh_from_db()
        self.assertTrue(accountant.check_password(PASSWORD))
        self.assertTrue(accountant.is_active)
        self.assertEqual(list(accountant.groups.values_list("name", flat=True)), ["viewer"])
        # The list says which they are, for the page to offer nothing on them; the owner changes them.
        rows = {u["username"]: u for u in _client(self.admin).get(self.url).data}
        self.assertEqual((rows["accountant"]["is_staff"], rows["staff_admin"]["is_staff"]), (True, False))
        self.assertEqual(self._patch(self.owner, user_id=accountant.id, password="N3w-pass-45678").status_code, 200)

    def test_no_one_changes_their_own_role_or_status(self):
        # Deactivating yourself, or demoting yourself as the last admin, left the shop with no admin.
        for change in ({"is_active": False}, {"role": "editor"}):
            r = self._patch(self.admin, user_id=self.admin.id, **change)
            self.assertEqual(r.status_code, 400, (change, r.data))
        self.admin.refresh_from_db()
        self.assertTrue(self.admin.is_active)
        self.assertEqual(list(self.admin.groups.values_list("name", flat=True)), ["admin"])

    def test_your_own_password_is_changed_on_profile_not_here(self):
        # Reverses PR 1's "your own password stays yours to change", decided when Profile had no way to change one:
        # here it needs no current password, so anyone at an admin's or the owner's open session could set it and lock
        # them out (review of D-24). Profile asks for the current one. Sent with the role and status as they are, as a
        # form may send them.
        for me in (self.admin, self.owner):
            r = self._patch(me, user_id=me.id, password="N3w-pass-45678", role="admin", is_active=True)
            self.assertEqual(r.status_code, 400, r.data)
            self.assertEqual(r.data["error"], "Change your own password on Profile.")
            me.refresh_from_db()
            self.assertTrue(me.check_password(PASSWORD))

    def test_your_own_password_is_refused_before_it_is_judged(self):
        # The refusal comes first (review of D-24, S-6): a weak one gets the same answer, not the validators' verdict.
        r = self._patch(self.admin, user_id=self.admin.id, password="12345678")
        self.assertEqual((r.status_code, r.data["error"]), (400, "Change your own password on Profile."))

    def test_the_list_says_who_is_an_owner(self):
        rows = {u["username"]: u for u in _client(self.admin).get(self.url).data}
        self.assertEqual((rows["owner"]["is_owner"], rows["staff_admin"]["is_owner"]), (True, False))


    def test_your_own_status_is_read_as_the_server_saves_it(self):
        # bool("False") is True: the guard took the string for no change, and Django saved it as False (review of G7).
        for sent in ("False", "0", "false"):
            self.assertEqual(self._patch(self.admin, user_id=self.admin.id, is_active=sent).status_code, 400, sent)
        form = _client(self.admin).patch(self.url, {"user_id": self.admin.id, "is_active": "false"})
        self.assertEqual(form.status_code, 400, form.data)
        self.admin.refresh_from_db()
        self.assertTrue(self.admin.is_active)

    def test_a_status_that_isnt_one_is_refused(self):
        other = _user("staff_editor", "editor")
        self.assertEqual(self._patch(self.admin, user_id=other.id, is_active="maybe").status_code, 400)
        self.assertEqual(self._patch(self.admin, user_id=other.id, is_active="false").status_code, 200)
        other.refresh_from_db()
        self.assertFalse(other.is_active)


class ProfileNameTest(BaseAPITestCase):
    """A name can't hold an account's @ (review of G7, round 2): "OWNER (@owner)" read as the owner on the audit page."""

    def test_a_name_with_an_at_sign_is_refused(self):
        for field in ("first_name", "last_name"):
            r = self.client.patch(reverse("profile"), {field: "OWNER (@owner)"}, format="json")
            self.assertEqual(r.status_code, 400, (field, r.data))
        self.user.refresh_from_db()
        self.assertNotIn("@", self.user.first_name + self.user.last_name)
        self.assertEqual(self.client.patch(reverse("profile"), {"first_name": "Lakshya"}, format="json").status_code, 200)

    def test_its_lookalikes_are_refused_too(self):
        for name in ("OWNER (\uff20owner)", "OWNER (\ufe6bowner)"):
            self.assertEqual(self.client.patch(reverse("profile"), {"first_name": name}, format="json").status_code, 400, name)

    def test_an_account_named_by_its_email_saves_its_own_username(self):
        # The page sends the username as the name when there is none: an email impersonates no one (round 3).
        self.user.username = "asha@example.com"
        self.user.save()
        r = self.client.patch(reverse("profile"), {"first_name": "asha@example.com", "last_name": "", "email": ""}, format="json")
        self.assertEqual(r.status_code, 200, r.data)

    def test_an_admin_cant_name_a_new_account_after_another(self):
        admin = _client(_user("staff_admin", "admin"))
        r = admin.post(reverse("user-management"), {"username": "newbie", "password": PASSWORD, "role": "viewer",
                                                    "first_name": "OWNER (@owner)"}, format="json")
        self.assertEqual(r.status_code, 400, r.data)
        self.assertFalse(User.objects.filter(username="newbie").exists())


class ProfileRoleTest(TestCase):
    """D-32: the role as it is now; the login token's is the one at login."""

    def test_the_profile_says_the_role_and_whether_an_owner(self):
        staff = _user("staff", "editor")
        self.assertEqual(_client(staff).get(reverse("profile")).data["role"], "editor")
        staff.groups.set([Group.objects.get_or_create(name="viewer")[0]])
        data = _client(staff).get(reverse("profile")).data
        self.assertEqual((data["role"], data["is_owner"]), ("viewer", False))
        self.assertTrue(_client(_user("owner", owner=True)).get(reverse("profile")).data["is_owner"])


def _png():
    from io import BytesIO

    from PIL import Image

    buf = BytesIO()
    Image.new("RGB", (1, 1)).save(buf, format="PNG")
    return SimpleUploadedFile("sig.png", buf.getvalue(), content_type="image/png")


class FirmAdminFieldsTest(TestCase):
    """D-16, decided 25 Oct: the firm's GSTIN and bank are the admin's and the owner's; and the starting credit (C-06).
    Its name, address and signature, and the ECRRS opening balance, too (decided 26 Oct)."""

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
        # As the firm form saves: every field, these as they were. An address saved through a signature upload comes
        # back with other line ends, and is still no change.
        Business.objects.filter(pk=self.firm.pk).update(address="12 Bazaar,\r\nRaipur")
        r = self.editor.patch(self.url, {"invoice_prefix": "KGH", "name": "KIRAN GOLD HOUSE", "address": "12 Bazaar,\nRaipur ",
                                         "gst_number": "22AAAAA0000A1Z5", "bank_account_number": "50100123456789",
                                         "bank_name": ""}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.firm.refresh_from_db()
        self.assertEqual(self.firm.invoice_prefix, "KGH")

    def test_an_editor_sends_back_a_gstin_stored_another_way_unchanged(self):
        # Stored before the form cleaned it: sent back as the form shows it, it is no change (review of G7).
        for stored, shown in (("22aaaaa0000a1z5", "22AAAAA0000A1Z5"), ("NA", "NA")):
            Business.objects.filter(pk=self.firm.pk).update(gst_number=stored)
            r = self.editor.patch(self.url, {"invoice_prefix": "KGH", "gst_number": shown}, format="json")
            self.assertEqual(r.status_code, 200, (stored, r.data))
            # Left as stored, byte for byte, and not logged as the editor's change (review of G9, round 2).
            self.assertEqual(Business.objects.get(pk=self.firm.pk).gst_number, stored)
            entry = AuditLog.objects.filter(entity="business", entity_id=self.firm.pk).latest("id")
            self.assertNotIn("gst_number", entry.changes)

    def test_an_editor_cant_change_the_name_the_address_or_the_signature(self):
        # Every bill prints them (decided 26 Oct).
        self.firm.signature_image.save("sig.png", _png(), save=True)
        for change, kind in (({"name": "OTHER NAME"}, "json"), ({"address": "12 Bazaar"}, "json"),
                             ({"signature_image": _png()}, "multipart"), ({"signature_image": ""}, "multipart")):
            r = self.editor.patch(self.url, change, format=kind)
            self.assertEqual(r.status_code, 403, (change, r.data))
        self.firm.refresh_from_db()
        self.assertEqual((self.firm.name, self.firm.address), ("KIRAN GOLD HOUSE", ""))
        self.assertTrue(self.firm.signature_image.name.startswith("signatures/sig"))

    def test_an_editors_spaces_change_nothing(self):
        # Sent back with other spaces, the name and address were saved as sent and logged as the editor's change: every
        # bill's address block grew by the blank lines (review of G9, I1). An unchanged field is now left as stored.
        Business.objects.filter(pk=self.firm.pk).update(address="12 Bazaar, Raipur")
        r = self.editor.patch(self.url, {"name": "KIRAN\u2028GOLD  HOUSE", "address": "12\n\n\nBazaar, Raipur",
                                         "invoice_prefix": "KGH"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.firm.refresh_from_db()
        self.assertEqual((self.firm.name, self.firm.address, self.firm.invoice_prefix), ("KIRAN GOLD HOUSE", "12 Bazaar, Raipur", "KGH"))
        entry = AuditLog.objects.filter(entity="business", entity_id=self.firm.pk).latest("id")
        self.assertEqual(set(entry.changes), {"invoice_prefix"})

    def test_an_editor_cant_change_the_pan_or_the_email(self):
        # They print on every bill too (decided 26 Oct, in the review of G9).
        for change in ({"pan_number": "AAKPL4741M"}, {"email": "shop@example.com"}):
            r = self.editor.patch(self.url, change, format="json")
            self.assertEqual(r.status_code, 403, (change, r.data))
        self.firm.refresh_from_db()
        self.assertEqual((self.firm.pan_number, self.firm.email), (None, None))

    def test_an_editor_cant_give_a_firm_its_first_signature(self):
        r = self.editor.patch(self.url, {"signature_image": _png()}, format="multipart")
        self.assertEqual(r.status_code, 403, r.data)
        self.firm.refresh_from_db()
        self.assertFalse(self.firm.signature_image)

    def test_the_owner_changes_them_and_the_ecrrs_opening_balance(self):
        # The owner counts as an admin (D-16).
        owner = _client(_user("the_owner", owner=True))
        self.assertEqual(owner.patch(self.url, {"name": "KIRAN JEWELLERS"}, format="json").status_code, 200)
        ledger = reverse("itc-reclaim-ledger", args=[self.firm.pk])
        self.assertEqual(owner.patch(ledger, {"opening_cgst": "100.00"}, format="json").status_code, 200)

    def test_a_firms_ecrrs_ledger_stays_its_own(self):
        # Its business was writable: a PATCH to firm A's ledger naming firm B moved the row to B (review of G9).
        from billing.models import ITCReclaimLedger

        other = Business.objects.create(name="OTHER FIRM", gst_number="22CCCCC0000C1Z5", state_name="CHHATTISGARH")
        url = reverse("itc-reclaim-ledger", args=[self.firm.pk])
        r = self.admin.patch(url, {"opening_cgst": "100.00", "business": other.pk}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(ITCReclaimLedger.objects.get().business_id, self.firm.pk)

    def test_the_refusal_names_what_was_refused(self):
        r = self.editor.patch(self.url, {"name": "OTHER NAME", "bank_account_number": "99999999"}, format="json")
        self.assertEqual(r.data["detail"], "Only an admin can change the firm's name and bank account.")

    def test_an_editor_cant_change_the_ecrrs_opening_balance(self):
        from billing.models import ITCReclaimLedger

        url = reverse("itc-reclaim-ledger", args=[self.firm.pk])
        r = self.editor.patch(url, {"opening_cgst": "100.00"}, format="json")
        self.assertEqual(r.status_code, 403, r.data)
        self.assertFalse(ITCReclaimLedger.objects.filter(business=self.firm).exists())
        self.assertEqual(self.admin.patch(url, {"opening_cgst": "100.00"}, format="json").status_code, 200)

    def test_an_admin_changes_the_name_the_address_and_the_signature(self):
        r = self.admin.patch(self.url, {"name": "KIRAN JEWELLERS", "address": "12 Bazaar", "signature_image": _png()},
                             format="multipart")
        self.assertEqual(r.status_code, 200, r.data)
        self.firm.refresh_from_db()
        self.assertEqual((self.firm.name, self.firm.address), ("KIRAN JEWELLERS", "12 Bazaar"))

    def test_an_editor_cant_add_a_firm(self):
        r = self.editor.post(reverse("business-list"), {"name": "NEW FIRM", "gst_number": "22DDDDD0000D1Z5"}, format="json")
        self.assertEqual(r.status_code, 403, r.data)
        self.assertFalse(Business.objects.filter(name="NEW FIRM").exists())

    def test_an_admin_can(self):
        r = self.admin.patch(self.url, {"gst_number": "22DDDDD0000D1Z5", "bank_account_number": "99999999"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)


class UserChangesWrittenDownTest(TestCase):
    """R4, S5: a password set, a role or a status changed on the users page left no audit entry, so a staff admin could
    set another admin's password, sign in as them and act under their name with nothing to show it was set."""

    def setUp(self):
        self.boss = _user("boss", "admin")
        self.meera = _user("meera", "admin")
        Group.objects.get_or_create(name="viewer")
        self.url = reverse("user-management")

    def _patch(self, **data):
        return _client(self.boss).patch(self.url, {"user_id": self.meera.id, **data}, format="json")

    def test_each_change_is_one_entry_saying_who_did_what_to_whom_and_never_the_password(self):
        new = "N3w-pass-45678"
        for change in ({"password": new}, {"role": "viewer"}, {"is_active": False}, {"is_active": True}):
            self.assertEqual(self._patch(**change).status_code, 200, change)
        rows = AuditLog.objects.filter(entity="user").order_by("id")
        self.assertEqual({(r.action, r.entity_id, r.entity_name, r.user_id) for r in rows},
                         {("updated", self.meera.id, "meera", self.boss.id)})
        self.assertEqual([r.details for r in rows],
                         ["Set a new password", "Changed the role from admin to viewer", "Deactivated", "Activated"])
        self.assertEqual(rows[1].changes, {"role": {"old": "admin", "new": "viewer"}})
        self.meera.refresh_from_db()
        written = json.dumps(list(AuditLog.objects.values()), default=str)
        for secret in (new, self.meera.password):
            self.assertNotIn(secret, written)

    def test_an_account_made_here_is_one_entry_with_its_role_and_never_the_password(self):
        # Review "wave", W3: a staff admin made "temp" an admin, worked under it and turned it off, and nothing said who
        # made it or that it was given admin.
        new = "N3w-pass-45678"
        r = _client(self.boss).post(self.url, {"username": "temp", "password": new, "role": "admin"}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        temp = User.objects.get(username="temp")
        row = AuditLog.objects.get()
        self.assertEqual((row.action, row.entity, row.entity_id, row.entity_name, row.user_id, row.details),
                         ("created", "user", temp.id, "temp", self.boss.id, "Created the account as admin"))
        written = json.dumps(list(AuditLog.objects.values()), default=str)
        for secret in (new, temp.password):
            self.assertNotIn(secret, written)
        # One refused writes nothing.
        self.assertEqual(_client(self.boss).post(self.url, {"username": "temp2", "password": "12345678"},
                                                 format="json").status_code, 400)
        self.assertEqual(AuditLog.objects.count(), 1)

    def test_what_changes_nothing_writes_nothing(self):
        # The role and status sent as they are, and a password refused.
        self.assertEqual(self._patch(role="admin", is_active=True).status_code, 200)
        self.assertEqual(self._patch(password="12345678").status_code, 400)
        self.assertFalse(AuditLog.objects.filter(entity="user").exists())


class UserEntriesForAdminsTest(TestCase):
    """Review "wave", W1: users/ is an admin's, but every role reads the Audit Log, so a viewer or an editor read who was
    made an admin, given a new password or turned off, and by whom ("meera · Changed the role from editor to admin ·
    boss"), on the log and the Dashboard's Recent Activity."""

    def setUp(self):
        boss = _user("boss", "admin")
        self.meera = _user("meera", "editor")
        Group.objects.get_or_create(name="admin")
        for change in ({"role": "admin"}, {"password": "N3w-pass-45678"}, {"is_active": False}):
            r = _client(boss).patch(reverse("user-management"), {"user_id": self.meera.id, **change}, format="json")
            self.assertEqual(r.status_code, 200, r.data)
        firm = Business.objects.create(name="KIRAN GOLD HOUSE", gst_number="22AAAAA0000A1Z5")
        AuditLog.objects.create(action="created", entity="business", entity_id=firm.pk, entity_name=firm.name)

    def _read(self, user, **query):
        r = _client(user).get(reverse("auditlog-list"), query)
        self.assertEqual(r.status_code, 200)
        return sorted((x["entity"], x["details"]) for x in r.data["results"])

    def test_a_viewer_and_an_editor_read_none_of_them(self):
        for who in (_user("vikas", "viewer"), _user("esha", "editor")):
            self.assertEqual(self._read(who), [("business", "")], who.username)
            self.assertEqual(self._read(who, entity="user"), [], who.username)

    def test_a_staff_admin_and_the_owner_read_them(self):
        users_rows = [("user", "Changed the role from editor to admin"), ("user", "Deactivated"),
                      ("user", "Set a new password")]
        for who in (_user("staff_admin", "admin"), _user("owner", owner=True)):
            self.assertEqual(self._read(who), [("business", ""), *users_rows], who.username)
            self.assertEqual(self._read(who, entity="user"), users_rows, who.username)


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


    def test_an_entry_says_whose_account_wrote_it(self):
        # A viewer named themselves after the owner, and the page showed only the name (review of G7).
        viewer = User.objects.get(username="staff_viewer")
        viewer.first_name = "OWNER"
        viewer.save()
        self._log(action="printed", entity_name="Bulk Print (3 invoices)")
        listed = _client(_user("owner", owner=True)).get(reverse("auditlog-list")).data["results"][0]
        self.assertEqual((listed["user_name"], listed["user_username"]), ("OWNER", "staff_viewer"))


class CustomerCsvTest(BaseAPITestCase):
    """B-43 at the server's own CSV (review of G7)."""

    def test_it_runs_no_formula_in_a_spreadsheet_and_says_utf_8(self):
        Customer.objects.create(name='=HYPERLINK("http://x.example","CHK")', state_name="RAJASTHAN")
        body = self.client.get(reverse("customer-export-csv")).content.decode("utf-8")
        self.assertTrue(body.startswith("\ufeff"))
        self.assertIn('"\'=HYPERLINK(""http://x.example"",""CHK"")"', body)


class InwardBillTotalTest(BaseAPITestCase):
    """C-34: a script could store any total; a supplier's own rounding is all a total may add."""

    def _post(self, bill_total, number="SJ-1", supplier="SJ GOLD", **line):
        return self.client.post(reverse("inward-bill-list"), {
            "business_id": self.business.id, "supplier_name": supplier, "supplier_gstin": "22CCCCC0000C1Z5",
            "invoice_number": number, "invoice_date": "2026-05-05", "bill_total": bill_total,
            "lines": json.dumps([{"product_name": "Gold bar", "hsn_code": "710813", "quantity": "1", "rate": "10000",
                                  "gst_tax_rate": "0.03", "unit": "gms", **line}]),
        })

    def test_a_refused_bill_adds_no_supplier_and_writes_no_gstin(self):
        # Refused, it committed the supplier it had added and the GSTIN it had written (review of G7, round 2).
        self.assertEqual(self._post("99999", supplier="BRAND NEW SUPPLIER").status_code, 400)
        self.assertFalse(Customer.objects.filter(name="BRAND NEW SUPPLIER").exists())
        known = Customer.objects.create(name="OLD SUPPLIER", gst_number="")
        self.assertEqual(self._post("99999", number="SJ-4", supplier="OLD SUPPLIER").status_code, 400)
        known.refresh_from_db()
        self.assertFalse(known.gst_number)
        self.assertFalse(AuditLog.objects.filter(entity="customer", entity_id=known.pk).exists())

    def test_a_duplicate_writes_no_gstin_either(self):
        known = Customer.objects.create(name="OLD SUPPLIER", gst_number="")
        Invoice.objects.create(business=self.business, customer=known, invoice_number="SJ-5", invoice_date="2026-05-05",
                               type_of_invoice="inward", total_amount=D("10300"))
        self.assertEqual(self._post("10300", number="SJ-5", supplier="OLD SUPPLIER").status_code, 409)
        known.refresh_from_db()
        self.assertFalse(known.gst_number)

    def test_a_lines_taxable_is_its_quantity_times_its_rate(self):
        # A script sent 1 x Rs 10,000 with a taxable of Rs 97,086.41, and Rs 2,912.60 of credit was stored (review of G7).
        self.assertEqual(self._post("99999", taxable="97086.41").status_code, 400)
        r = self._post("10300.00", number="SJ-3", taxable="97086.41")
        self.assertEqual(r.status_code, 201, r.data)
        line = Invoice.objects.get(invoice_number="SJ-3").lineitem_set.get()
        self.assertEqual((line.amount - line.cgst - line.sgst - line.igst, line.cgst + line.sgst + line.igst),
                         (D("10000"), D("300")))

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

    def test_undoing_the_supplier_it_added_says_the_purchase_goes_first(self):
        self._post("NEW SUPPLIER")
        supplier = Customer.objects.get(name="NEW SUPPLIER")
        entry = AuditLog.objects.get(entity="customer", entity_id=supplier.pk, action="created")
        r = self.client.post(reverse("auditlog-undo", args=[entry.pk]))
        self.assertEqual(r.status_code, 409, r.data)
        self.assertEqual(r.data["error"], "It's still on a bill. Undo the bill first.")
        self.assertTrue(Customer.objects.filter(pk=supplier.pk).exists())

    def _from_capture(self):
        capture = InwardCapture.objects.create(business=self.business, supplier_hint="SJ GOLD",
                                               image=SimpleUploadedFile("bill.jpg", b"\xff\xd8\xff", content_type="image/jpeg"))
        r = self.client.post(reverse("inward-bill-list"), {
            "business_id": self.business.id, "supplier_name": "SJ GOLD", "supplier_gstin": "22CCCCC0000C1Z5",
            "invoice_number": "SJ-9", "invoice_date": "2026-05-05", "capture_id": capture.pk,
            "lines": json.dumps([{"product_name": "Gold bar", "hsn_code": "710813", "quantity": "1", "rate": "10000",
                                  "gst_tax_rate": "0.03", "unit": "gms"}]),
        })
        self.assertEqual(r.status_code, 201, r.data)
        capture.refresh_from_db()
        self.assertEqual(capture.status, "converted")
        return capture, r.data["id"]

    def test_deleting_a_purchase_from_a_capture_puts_the_photo_back_in_the_inbox(self):
        capture, bill = self._from_capture()
        self.assertEqual(self.client.delete(reverse("invoice-detail", args=[bill])).status_code, 204)
        capture.refresh_from_db()
        self.assertEqual((capture.status, capture.invoice_id), ("new", None))

    def test_undoing_a_purchase_from_a_capture_puts_the_photo_back_in_the_inbox(self):
        capture, bill = self._from_capture()
        entry = AuditLog.objects.get(entity="invoice", entity_id=bill, action="created")
        self.assertEqual(self.client.post(reverse("auditlog-undo", args=[entry.pk])).status_code, 200)
        capture.refresh_from_db()
        self.assertEqual((capture.status, capture.invoice_id), ("new", None))

    def test_a_gstin_a_purchase_writes_on_its_supplier_is_logged(self):
        known = Customer.objects.create(name="SJ GOLD", gst_number="")
        self.assertEqual(self._post("SJ GOLD").status_code, 201)
        entry = AuditLog.objects.get(entity="customer", entity_id=known.pk, action="updated")
        self.assertEqual(entry.changes["gst_number"], {"old": "", "new": "22CCCCC0000C1Z5"})
        self.assertEqual(self.client.post(reverse("auditlog-undo", args=[entry.pk])).status_code, 200)
        known.refresh_from_db()
        self.assertFalse(known.gst_number)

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
        # A key of its own, an existing one winning, as test_base's load_production_settings gives: with no local.py and
        # no DJANGO_SECRET_KEY, as on CircleCI, settings.py refuses to start and printed nothing to check.
        env = {"DJANGO_SECRET_KEY": "test-only-not-secret", **os.environ, "REDIS_PASSWORD": "not-a-real-redis-password"}
        env.pop("DJANGO_SETTINGS_MODULE", None)
        out = subprocess.run([sys.executable, "-c", "import gst_billing.settings"], cwd=root, env=env,
                             capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertNotIn("not-a-real-redis-password", out.stdout + out.stderr)
        self.assertIn("localhost", out.stdout)
