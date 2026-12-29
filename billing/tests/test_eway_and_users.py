"""E-way bill and user-management writes (audit F5.5)."""

import json
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace

from django.contrib.auth.models import Group, User
from django.test import SimpleTestCase, TestCase
from django.urls import reverse
from rest_framework.test import APIClient

from billing.models import AuditLog, Business, Customer, FiledPeriod, Invoice, LineItem

# The bill page's prompt reads the same cases (src/utils/taxRules.test.ts).
EWAY_CASES = json.loads((Path(__file__).resolve().parents[2] / "sweet-rebuild-suite-main" / "src" / "test" / "fixtures"
                         / "eway-required.json").read_text())


def _client_as(role, name=None):
    user = User.objects.create_user(username=name or f"{role}_x", password="pw")
    user.groups.add(Group.objects.get_or_create(name=role)[0])
    client = APIClient()
    client.force_authenticate(user=user)
    return client


class EwayBillTests(TestCase):
    def setUp(self):
        for g in ("admin", "editor", "viewer"):
            Group.objects.get_or_create(name=g)
        self.client = _client_as("editor")
        self.biz = Business.objects.create(name="LODHA JEWELLERS", gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")
        self.cust = Customer.objects.create(name="LOCAL BUYER", state_name="RAJASTHAN")
        self.inv = Invoice.objects.create(business=self.biz, customer=self.cust, invoice_number="1",
                                          invoice_date="2026-05-10", type_of_invoice="outward", total_amount=60000)
        self.url = reverse("invoice-eway-bill", args=[self.inv.id])

    def _line(self, inv, hsn, amount, tax="0"):
        half = Decimal(tax) / 2
        return LineItem.objects.create(invoice=inv, product_name="Item", hsn_code=hsn, quantity=Decimal("1"),
                                       rate=Decimal(amount) - Decimal(tax), amount=Decimal(amount),
                                       gst_tax_rate=Decimal("0.03"), cgst=half, sgst=half, igst=Decimal("0"))

    def test_get_reports_the_threshold(self):
        # A watch: goods outside Chapter 71 (B-31).
        line = self._line(self.inv, "9101", "60000.00")
        r = self.client.get(self.url)
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.data["requires_eway"])
        line.amount = line.rate = Decimal("40000.00")
        line.save()
        self.assertFalse(self.client.get(self.url).data["requires_eway"])

    def test_get_says_jewellery_needs_none_except_imitation_jewellery(self):
        # Chapter 71 moves without an e-way bill (Rule 138(14)), except 7117 (B-31). Every bill over Rs 50,000 was
        # said to need one, gold included.
        self._line(self.inv, "711319", "206000.00", tax="6000.00")
        self.assertFalse(self.client.get(self.url).data["requires_eway"])
        imitation = Invoice.objects.create(business=self.biz, customer=self.cust, invoice_number="2",
                                           invoice_date="2026-05-10", type_of_invoice="outward")
        self._line(imitation, "711719", "61800.00", tax="1800.00")
        self.assertTrue(self.client.get(reverse("invoice-eway-bill", args=[imitation.id])).data["requires_eway"])

    def test_get_says_a_purchase_needs_none_from_us(self):
        purchase = Invoice.objects.create(business=self.biz, customer=self.cust, invoice_number="S-9",
                                          invoice_date="2026-05-10", type_of_invoice="inward")
        self._line(purchase, "9101", "100000.00")
        self.assertFalse(self.client.get(reverse("invoice-eway-bill", args=[purchase.id])).data["requires_eway"])

    def test_post_refuses_what_its_columns_cant_hold_naming_the_field(self):
        # P1-a: it stored whatever came: a negative distance, any vehicle type or mode, any transporter GSTIN, text
        # past its column; "abc", null or a distance past the column were a 500.
        for field, value in (("distance_km", -5), ("distance_km", "abc"), ("distance_km", 12.5),
                             ("distance_km", 2**31), ("eway_bill_number", "1" * 21), ("eway_bill_number", None),
                             ("transporter_name", "T" * 256), ("vehicle_number", "RJ14AB1234" * 3),
                             ("vehicle_type", "Truck"), ("transport_mode", "Boat"), ("transporter_gstin", "12345")):
            with self.subTest(field=field, value=value):
                r = self.client.post(self.url, {field: value}, format="json")
                self.assertEqual(r.status_code, 400, getattr(r, "data", None))
                self.assertIn(field, r.data)
        self.inv.refresh_from_db()
        self.assertEqual((self.inv.distance_km, self.inv.vehicle_type, self.inv.transport_mode, self.inv.transporter_gstin),
                         (None, "Regular", "Road", ""))

    def test_a_refused_post_stores_none_of_it(self):
        r = self.client.post(self.url, {"eway_bill_number": "EWB1", "distance_km": -5}, format="json")
        self.assertEqual(r.status_code, 400)
        self.inv.refresh_from_db()
        self.assertEqual(self.inv.eway_bill_number, "")

    def test_post_takes_the_transporter_gstin_as_a_partys(self):
        r = self.client.post(self.url, {"transporter_gstin": "08aagpl3375f1zo", "distance_km": None}, format="json")
        self.assertEqual(r.status_code, 200, getattr(r, "data", None))
        self.inv.refresh_from_db()
        self.assertEqual((self.inv.transporter_gstin, self.inv.distance_km), ("08AAGPL3375F1ZO", None))
        self.client.post(self.url, {"transporter_gstin": "NA"}, format="json")
        self.inv.refresh_from_db()
        self.assertEqual(self.inv.transporter_gstin, "")

    def test_a_patch_of_the_bill_checks_them_as_well(self):
        # The bill's own PATCH writes these fields too.
        url = reverse("invoice-detail", args=[self.inv.id])
        for field, value in (("distance_km", -5), ("transporter_gstin", "12345")):
            with self.subTest(field=field):
                r = self.client.patch(url, {field: value}, format="json")
                self.assertEqual(r.status_code, 400, getattr(r, "data", None))
                self.assertIn(field, r.data)

    def test_an_e_way_bill_made_for_jewellery_is_kept(self):
        # One can be made by choice for goods that need none.
        self._line(self.inv, "711319", "206000.00", tax="6000.00")
        r = self.client.post(self.url, {"eway_bill_number": "331009876543", "vehicle_type": "ODC", "transport_mode": "Air"},
                             format="json")
        self.assertEqual(r.status_code, 200, getattr(r, "data", None))
        self.inv.refresh_from_db()
        self.assertEqual((self.inv.eway_bill_number, self.inv.vehicle_type, self.inv.transport_mode),
                         ("331009876543", "ODC", "Air"))

    def test_post_saves_the_transport_details_and_logs(self):
        r = self.client.post(self.url, {"eway_bill_number": "EWB123", "transporter_name": "FAST", "vehicle_number": "RJ14AB1234", "distance_km": 320}, format="json")
        self.assertEqual(r.status_code, 200, getattr(r, "data", None))
        self.inv.refresh_from_db()
        self.assertEqual((self.inv.eway_bill_number, self.inv.transporter_name, self.inv.vehicle_number), ("EWB123", "FAST", "RJ14AB1234"))
        self.assertEqual(self.inv.distance_km, 320)
        self.assertTrue(AuditLog.objects.filter(entity="invoice", entity_id=self.inv.id, entity_name__icontains="E-way").exists())

    def test_post_in_a_filed_period_is_refused(self):
        FiledPeriod.objects.create(business=self.biz, year=2026, month=5, workspace_id=1)
        r = self.client.post(self.url, {"eway_bill_number": "EWB999"}, format="json")
        self.assertGreaterEqual(r.status_code, 400)
        self.inv.refresh_from_db()
        self.assertNotEqual(self.inv.eway_bill_number, "EWB999")


class EwayRequiredParityTest(SimpleTestCase):
    """The server's rule and the bill page's agree, case by case (B-31)."""

    def test_every_case(self):
        from billing.tax_rules import eway_required

        defaults = EWAY_CASES["line_defaults"]
        for case in EWAY_CASES["cases"]:
            lines = [{**defaults, **line} for line in case["lines"]]
            lines = [SimpleNamespace(hsn_code=line["hsn"], unit=line["unit"],
                                     **{k: Decimal(line[k]) for k in ("quantity", "rate", "amount", "cgst", "sgst", "igst")})
                     for line in lines]
            with self.subTest(case=case["case"]):
                self.assertEqual(eway_required(case["type"], lines), case["required"])


class UserManagementTests(TestCase):
    def setUp(self):
        for g in ("admin", "editor", "viewer"):
            Group.objects.get_or_create(name=g)
        self.admin = _client_as("admin", "boss")
        self.url = reverse("user-management")

    def test_admin_creates_a_user_with_a_role(self):
        r = self.admin.post(self.url, {"username": "clerk", "password": "s3cret-pw", "role": "viewer", "email": "c@x.in"}, format="json")
        self.assertEqual(r.status_code, 201, getattr(r, "data", None))
        u = User.objects.get(username="clerk")
        self.assertTrue(u.check_password("s3cret-pw"))
        self.assertEqual([g.name for g in u.groups.all()], ["viewer"])
        self.assertEqual(r.data["role"], "viewer")

    def test_duplicate_bad_role_and_missing_password_are_400s(self):
        ok = self.admin.post(self.url, {"username": "clerk", "password": "Ledger-Lamp-42", "role": "viewer"}, format="json")
        self.assertEqual(ok.status_code, 201, getattr(ok, "data", None))
        self.assertEqual(self.admin.post(self.url, {"username": "clerk", "password": "Ledger-Lamp-42", "role": "viewer"}, format="json").status_code, 400)
        self.assertEqual(self.admin.post(self.url, {"username": "x", "password": "Ledger-Lamp-42", "role": "owner"}, format="json").status_code, 400)
        self.assertEqual(self.admin.post(self.url, {"username": "y", "role": "viewer"}, format="json").status_code, 400)
        self.assertFalse(User.objects.filter(username__in=["x", "y"]).exists())

    def test_admin_changes_role_status_and_password(self):
        r = self.admin.post(self.url, {"username": "clerk", "password": "Ledger-Lamp-42", "role": "viewer"}, format="json")
        uid = r.data["id"]
        r = self.admin.patch(self.url, {"user_id": uid, "role": "editor", "is_active": False, "password": "Teak-Drawer-77"}, format="json")
        self.assertEqual(r.status_code, 200, getattr(r, "data", None))
        u = User.objects.get(id=uid)
        self.assertEqual([g.name for g in u.groups.all()], ["editor"])
        self.assertFalse(u.is_active)
        self.assertTrue(u.check_password("Teak-Drawer-77"))
        self.assertEqual(self.admin.patch(self.url, {"user_id": 999999, "role": "editor"}, format="json").status_code, 404)

    def test_weak_password_is_refused_on_create(self):
        """H3: users created through the API skipped AUTH_PASSWORD_VALIDATORS."""
        r = self.admin.post(self.url, {"username": "clerk", "password": "password", "role": "editor"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("too common", r.data["error"])
        self.assertFalse(User.objects.filter(username="clerk").exists())

    def test_weak_password_is_refused_on_reset_and_nothing_changes(self):
        clerk = User.objects.create_user(username="clerk", password="Ledger-Lamp-42")
        clerk.groups.add(Group.objects.get(name="viewer"))
        r = self.admin.patch(self.url, {"user_id": clerk.id, "password": "12345678", "role": "editor"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("entirely numeric", r.data["error"])
        clerk.refresh_from_db()
        self.assertTrue(clerk.check_password("Ledger-Lamp-42"))
        self.assertEqual([g.name for g in clerk.groups.all()], ["viewer"])

    def test_non_admins_are_locked_out(self):
        for role in ("editor", "viewer"):
            c = _client_as(role)
            self.assertEqual(c.get(self.url).status_code, 403, role)
            self.assertEqual(c.post(self.url, {"username": "z", "password": "pw", "role": "admin"}, format="json").status_code, 403, role)
            self.assertEqual(c.patch(self.url, {"user_id": 1, "role": "admin"}, format="json").status_code, 403, role)
        self.assertFalse(User.objects.filter(username="z").exists())
