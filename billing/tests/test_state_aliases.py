"""NEW 10 of the audit rerun: older and other State names read as today's States.

A customer on file with "ORISSA" read as no State: a bill to Odisha took the shop's State, CGST + SGST, and C-41's
GSTR-1 check never named it. The alias map C-41's ruling left is now the one the shared normalizers read, the same on
the server and the web: src/test/fixtures/state-aliases.json holds it and the names each side must read alike
(src/utils/stateAliases.test.ts reads the same file).
"""

import json
from datetime import date
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace

from django.test import SimpleTestCase, TestCase
from django.urls import reverse

from billing.constants import GST_CODE
from billing.models import Business, Customer, FiledPeriod, Invoice, LineItem, get_state_code_from_state_name
from billing.party import is_same
from billing.services.gstr1 import FILED_FIX
from billing.tax_rules import STATE_ALIASES, classify_b2c, is_interstate, place_code, state_code, state_name_code
from billing.tests.test_base import BaseAPITestCase
from billing.utils import _gst_state

FIXTURE = Path(__file__).resolve().parents[2] / "sweet-rebuild-suite-main" / "src" / "test" / "fixtures" / "state-aliases.json"
FX = json.loads(FIXTURE.read_text())


class StateAliasTest(SimpleTestCase):
    def test_the_map_is_the_fixtures(self):
        self.assertEqual(STATE_ALIASES, FX["aliases"])
        # Each alias a code of the GST list, and none of them a name the list already has.
        self.assertTrue(set(STATE_ALIASES.values()) <= set(GST_CODE))
        self.assertFalse(set(STATE_ALIASES) & set(GST_CODE.values()))

    def test_every_reader_of_a_state_name_reads_an_alias_as_todays_state(self):
        for typed, code in FX["cases"]:
            with self.subTest(typed=typed):
                self.assertEqual(state_name_code(typed), code)
                self.assertEqual(state_code(SimpleNamespace(gst_number="", state_name=typed)), code)
                self.assertEqual(get_state_code_from_state_name(typed), int(code) if code else "")
                # The customer file's State, as the GST list spells it.
                self.assertEqual(_gst_state(typed), GST_CODE.get(code, ""))
                if typed:
                    # A bill's printed place, as AI import reads it.
                    self.assertEqual(place_code(typed), code)

    def test_an_old_name_and_todays_are_one_state_on_a_bill(self):
        # The customer's State put right ("ORISSA" to "ODISHA") reaches the bills by itself, as a respelling does.
        self.assertTrue(is_same("party_state", "ORISSA", "ODISHA"))
        self.assertTrue(is_same("party_state", "Tamilnadu", "TAMIL NADU"))
        self.assertFalse(is_same("party_state", "ORISSA", "RAJASTHAN"))
        self.assertFalse(is_same("party_state", "KALINGA", "ODISHA"))


class OrissaBuyerTest(TestCase):
    """The rerun's example: a customer on file with "ORISSA" and no GSTIN, billed by a Rajasthan firm."""

    def test_is_read_as_odisha(self):
        firm = Business.objects.create(name="KIRAN GOLD HOUSE", gst_number="08VRHFA2322D1ZI", state_name="RAJASTHAN")
        buyer = Customer.objects.create(name="CUTTACK BUYER", state_name="ORISSA")
        self.assertTrue(is_interstate(firm, buyer))
        # A new bill sent there records Odisha's place, and files by it.
        bill = SimpleNamespace(party=SimpleNamespace(gst_number="", state_name="ORISSA"), type_of_invoice="outward",
                               place_of_supply="21", total_amount=150000)
        self.assertEqual(classify_b2c(firm, bill), ("b2cl", True, "21", False))

    def test_a_stored_sale_that_records_no_place_files_as_it_was_booked(self):
        # The scoped re-check's RR-2: booked CGST + SGST when "ORISSA" read as no State, it filed as an inter-state
        # row, which carries IGST only. A sale that records no place reads its States by the GST list's own names, as
        # it was booked; C-41's check still names it.
        firm = Business.objects.create(name="KIRAN GOLD HOUSE", gst_number="08VRHFA2322D1ZI", state_name="RAJASTHAN")
        for state in ("ORISSA", "Tamilnadu", "New Delhi", "KALINGA"):
            with self.subTest(state=state):
                bill = SimpleNamespace(party=SimpleNamespace(gst_number="", state_name=state),
                                       type_of_invoice="outward", place_of_supply="", total_amount=150000)
                self.assertEqual(classify_b2c(firm, bill), ("b2cs", False, "08", True))
        bill = SimpleNamespace(party=SimpleNamespace(gst_number="", state_name="ODISHA"), type_of_invoice="outward",
                               place_of_supply="", total_amount=150000)
        self.assertEqual(classify_b2c(firm, bill), ("b2cl", True, "21", False))


class StoredSaleOfAnOtherStateNameTest(BaseAPITestCase):
    """RR-2's probe: three July 2025 sales from before a sale recorded its place of supply, to walk-ins on file as
    "ORISSA", "Tamilnadu" and "New Delhi", booked CGST + SGST: Rs 3,30,000 taxable, CGST 4,950 + SGST 4,950. Before
    the aliases (NEW 10) they filed as one local B2CS row, with C-41's three checks; read through them, two filed in
    B2CL and one as an inter-state B2CS row, each carrying IGST only, so Rs 9,900 of tax dropped out of the file, and a
    filed month built again no longer matched what was filed."""

    def setUp(self):
        super().setUp()
        self.firm = Business.objects.create(name="KIRAN GOLD HOUSE", gst_number="08VRHFA2322D1ZI",
                                            state_name="RAJASTHAN")
        for number, state, grams in (("K-OLD-1", "ORISSA", 20), ("K-OLD-2", "Tamilnadu", 5),
                                     ("K-OLD-3", "New Delhi", 30)):
            buyer = Customer.objects.create(name=f"BUYER {number}", state_name=state)
            inv = Invoice.objects.create(invoice_number=number, invoice_date=date(2025, 7, 10), business=self.firm,
                                         customer=buyer, type_of_invoice="outward", party_name=buyer.name,
                                         party_state=state, place_of_supply="")
            taxable = Decimal(grams) * 6000
            half = (taxable * Decimal("0.015")).quantize(Decimal("0.01"))
            LineItem.objects.create(invoice=inv, customer=buyer, product_name="Gold Ornaments 22K", hsn_code="711319",
                                    quantity=Decimal(grams), rate=Decimal("6000"), gst_tax_rate=Decimal("0.03"),
                                    cgst=half, sgst=half, igst=Decimal("0"), amount=taxable + 2 * half, unit="gms")

    def _file(self):
        r = self.client.get(reverse("invoice-gstr1-portal-json"),
                            {"business_id": self.firm.id, "month": 7, "year": 2025})
        self.assertEqual(r.status_code, 200, r.data)
        return r.data["file"], r.data["meta"]["issues"]

    def test_files_as_it_was_booked(self):
        for filed in (False, True):
            if filed:
                FiledPeriod.objects.create(business=self.firm, year=2025, month=7)
            with self.subTest(filed=filed):
                file, issues = self._file()
                self.assertNotIn("b2cl", file)
                self.assertEqual(file["b2cs"], [{"sply_ty": "INTRA", "pos": "08", "typ": "OE", "rt": 3.0,
                                                 "txval": 330000.0, "camt": 4950.0, "samt": 4950.0, "csamt": 0}])
                then = FILED_FIX if filed else "If the goods were sent there, set its place of supply on the bill."
                self.assertEqual(sorted((i["title"], i["detail"], i["link"]) for i in issues), [
                    (number, (f'BUYER {number}\'s State "{state}" reads as {name} on new bills, but this sale records '
                              f"no place of supply, so it is filed as it was booked: as local. {then}"), "bill")
                    for number, state, name in (("K-OLD-1", "ORISSA", "Odisha (21)"),
                                                ("K-OLD-2", "Tamilnadu", "Tamil Nadu (33)"),
                                                ("K-OLD-3", "New Delhi", "Delhi (07)"))])

    def test_a_new_bill_to_an_orissa_party_gets_odisha(self):
        # The aliases are for new bookings: an import's IGST sale to a walk-in on file as "ORISSA" records Odisha as
        # its place, and files there.
        row = {"invoiceNumber": "K-NEW", "invoice_date": "2025-07-12", "customerName": "BUYER K-OLD-1",
               "customerGST": "", "partyName": "BUYER K-OLD-1", "partyAddress": "", "partyGstin": "",
               "partyState": "ORISSA", "firmName": self.firm.name, "firmGSTIN": self.firm.gst_number,
               "type": "OUTWARD", "total": 61800,
               "items": [{"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 10, "rate": 6000, "cgst": 0,
                          "sgst": 0, "igst": 1800, "amount": 61800}]}
        r = self.client.post(reverse("bulk-invoice-import"), {"invoices": [row]}, format="json")
        self.assertEqual((r.data["created"], r.data["errors"]), (1, []), r.data)
        self.assertEqual(Invoice.objects.get(invoice_number="K-NEW").place_of_supply, "21")
        self.assertIn({"sply_ty": "INTER", "pos": "21", "typ": "OE", "rt": 3.0, "txval": 60000.0, "iamt": 1800.0,
                       "csamt": 0}, self._file()[0]["b2cs"])
