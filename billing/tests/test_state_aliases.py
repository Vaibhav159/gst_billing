"""NEW 10 of the audit rerun: older and other State names read as today's States.

A customer on file with "ORISSA" read as no State: a bill to Odisha took the shop's State, CGST + SGST, and C-41's
GSTR-1 check never named it. The alias map C-41's ruling left is now the one the shared normalizers read, the same on
the server and the web: src/test/fixtures/state-aliases.json holds it and the names each side must read alike
(src/utils/stateAliases.test.ts reads the same file).
"""

import json
from pathlib import Path
from types import SimpleNamespace

from django.test import SimpleTestCase, TestCase

from billing.constants import GST_CODE
from billing.models import Business, Customer, get_state_code_from_state_name
from billing.party import is_same
from billing.tax_rules import STATE_ALIASES, classify_b2c, is_interstate, place_code, state_code, state_name_code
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
        bill = SimpleNamespace(party=SimpleNamespace(gst_number="", state_name="ORISSA"), type_of_invoice="outward",
                               place_of_supply="", total_amount=50000)
        # An old bill with no place recorded files in Odisha's row, not the firm's, and isn't "a State the app doesn't
        # know" any more.
        self.assertEqual(classify_b2c(firm, bill), ("b2cs", True, "21", False))
