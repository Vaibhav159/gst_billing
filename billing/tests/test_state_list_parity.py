"""D-29: the State box of the customer, firm and Quick Add forms is the server's list, by one fixture.

The forms upper-cased names of their own State list, so "Jammu & Kashmir" went as "JAMMU & KASHMIR" and was refused
as no valid choice, and four Union Territories were missing. They now list src/utils/stateOptions.ts, which
src/utils/stateOptions.test.ts checks against src/test/fixtures/gst-states.json; this checks that fixture is the
server's GST_CODE, and every name in it a State the customer and firm records take. A State added or renamed on one
side only fails a test.
"""

import json
from pathlib import Path

from django.test import SimpleTestCase

from billing.constants import GST_CODE
from billing.models import Business, Customer

FIXTURE = Path(__file__).resolve().parents[2] / "sweet-rebuild-suite-main" / "src" / "test" / "fixtures" / "gst-states.json"
CODES = json.loads(FIXTURE.read_text())["codes"]


class StateListParityTest(SimpleTestCase):
    def test_the_fixture_is_the_servers_gst_list(self):
        self.assertEqual(CODES, GST_CODE)

    def test_every_name_is_a_state_the_records_take(self):
        for model in (Customer, Business):
            choices = {value for value, _label in model._meta.get_field("state_name").choices}
            with self.subTest(model=model.__name__):
                self.assertEqual(set(CODES.values()), choices)
