"""A JSON backup's restore gives back the bill it saved (D-05).

Restore sends a backup's bills through bulk import, which saved every line in
grams and dropped the payment mode and the e-way details: 2.5 ct of diamonds
paid in cash came back as 2.5 gms, paid in no way at all, under "Restore
Complete". src/utils/restoreBackup.test.ts turns the fixture's bill into its
row; this imports the row and reads the bill back through the API.
"""

import json
from decimal import Decimal
from pathlib import Path

from django.urls import reverse

from billing.models import Business, Customer, Invoice
from billing.tests.test_base import BaseAPITestCase

FIXTURE = Path(__file__).resolve().parents[2] / "sweet-rebuild-suite-main" / "src" / "test" / "fixtures" / "backup-restore.json"
FX = json.loads(FIXTURE.read_text())

BILL = ("invoice_number", "invoice_date", "type_of_invoice", "total_amount", "round_off", "place_of_supply", "payment_mode",
        "eway_bill_number", "transporter_name", "transporter_gstin", "vehicle_number", "vehicle_type", "transport_mode",
        "distance_km", "party_name", "party_address", "party_gstin", "party_state")
LINE = ("product_name", "hsn_code", "gst_tax_rate", "quantity", "rate", "cgst", "sgst", "igst", "amount", "unit")


class BackupRestoreTest(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        firm, buyer = FX["firm"], FX["customer"]
        # What a restore has made by the time it sends the bills: the firm and the buyer, by name.
        Business.objects.create(name=firm["name"], gst_number=firm["gst_number"], state_name=firm["state_name"],
                                invoice_prefix=firm["invoice_prefix"])
        Customer.objects.create(name=buyer["name"], gst_number=buyer["gst_number"], state_name=buyer["state_name"])

    def _restore(self, *rows):
        r = self.client.post(reverse("bulk-invoice-import"), {"invoices": list(rows)}, format="json")
        self.assertEqual(r.status_code, 201, getattr(r, "data", None))
        return r.data

    def test_the_bill_comes_back_as_it_was_saved(self):
        self.assertEqual(self._restore(FX["row"])["errors"], [])
        bill = self.client.get(reverse("invoice-detail", args=[Invoice.objects.get(invoice_number="LJ-12").pk])).data
        self.assertEqual({k: bill[k] for k in BILL}, {k: FX["invoice"][k] for k in BILL})
        self.assertEqual([{k: li[k] for k in LINE} for li in bill["line_items"]],
                         [{k: li[k] for k in LINE} for li in FX["invoice"]["line_items"]])

    def test_a_0_percent_bill_comes_back_at_0(self):
        # No tax is 0%'s: only a tax above 0 is at no 0% slab (re-review 3 of P2-G3a, S-b).
        item = {**FX["row"]["items"][0], "gstRate": 0, "cgst": 0, "sgst": 0, "igst": 0, "amount": 100000.5}
        self.assertEqual(self._restore({**FX["row"], "total": 100001, "items": [item]})["errors"], [])
        inv = Invoice.objects.get(invoice_number="LJ-12")
        li = inv.lineitem_set.get()
        self.assertEqual((li.gst_tax_rate, li.cgst + li.sgst + li.igst, li.amount, inv.round_off, inv.total_amount),
                         (Decimal("0"), Decimal("0"), Decimal("100000.5"), Decimal("0.5"), Decimal("100001")))

    def test_an_old_sales_place_comes_from_the_bills_own_party(self):
        # No place recorded, IGST, its copy in Kerala and its record moved to Maharashtra since: the place was read off
        # the record, and the portal file moved the filed month's row to POS 27 (re-review of PR 1, N1).
        Customer.objects.filter(name=FX["customer"]["name"]).update(state_name="MAHARASHTRA")
        row = {k: v for k, v in FX["row"].items() if k != "placeOfSupply"}
        row.update(partyState="KERALA", items=[{**FX["row"]["items"][0], "cgst": 0, "sgst": 0, "igst": 250}])
        self.assertEqual(self._restore(row)["errors"], [])
        self.assertEqual(Invoice.objects.get(invoice_number="LJ-12").place_of_supply, "32")

    def test_a_party_gstin_that_isnt_one_stays_the_records(self):
        # The bill's copy as the backup holds it, but not a GSTIN that would file a B2B row the portal refuses.
        self._restore({**FX["row"], "partyGstin": "08ABC"})
        self.assertEqual(Invoice.objects.get(invoice_number="LJ-12").party_gstin, "")

    def test_a_party_the_columns_cant_hold_is_refused(self):
        data = self._restore({**FX["row"], "partyAddress": "A" * 256})
        self.assertEqual(data["errors"], [f"Invoice LJ-12: Party address '{'A' * 40}…' is longer than 255 characters."])
        self.assertFalse(Invoice.objects.filter(invoice_number="LJ-12").exists())

    def test_a_row_from_before_bills_kept_their_party_takes_the_record(self):
        bare = {k: v for k, v in FX["row"].items() if not k.startswith("party")}
        self._restore(bare)
        self.assertEqual(Invoice.objects.get(invoice_number="LJ-12").party_address, "")

    def test_a_row_without_them_keeps_the_defaults(self):
        # An Excel sheet has no e-way columns: the bill keeps the columns' own defaults.
        bare = {k: v for k, v in FX["row"].items() if k not in (
            "paymentMode", "ewayBillNumber", "transporterName", "transporterGstin", "vehicleNumber", "vehicleType",
            "transportMode", "distanceKm")}
        bare["items"] = [{k: v for k, v in FX["row"]["items"][0].items() if k != "unit"}]
        self._restore(bare)
        inv = Invoice.objects.get(invoice_number="LJ-12")
        self.assertEqual((inv.payment_mode, inv.eway_bill_number, inv.vehicle_type, inv.transport_mode, inv.distance_km),
                         ("", "", "Regular", "Road", None))
        self.assertEqual(inv.lineitem_set.get().unit, "gms")

    def test_e_way_details_the_columns_cant_hold_are_refused(self):
        for key, value, said in (
            ("ewayBillNumber", "3" * 21, "E-way Bill Number '333333333333333333333' is longer than 20 characters."),
            ("vehicleType", "Over Dimensional", "Vehicle type 'Over Dimensional' is longer than 10 characters."),
            ("distanceKm", "twelve", "Distance (KM) 'twelve' isn't a whole number."),
            # The column is a 32-bit integer: past it Postgres refused the whole import; below 0 isn't a distance.
            ("distanceKm", "-5", "Distance (KM) '-5' can't be below 0."),
            ("distanceKm", "2147483648", "Distance (KM) '2147483648' is too large."),
        ):
            with self.subTest(key=key):
                data = self._restore({**FX["row"], key: value})
                self.assertEqual(data["errors"], [f"Invoice LJ-12: {said}"])
                self.assertFalse(Invoice.objects.filter(invoice_number="LJ-12").exists())

    def test_e_way_details_the_e_way_form_refuses_are_left_out(self):
        # Stored, the e-way form showed "Regular" or "Road" for them while sending the stored value, and its own save
        # then refused a value the user couldn't see (review of G4, M5). Bills saved before that save checked them can
        # hold such values, so the bill is kept, the field left out (the column's default) and said, as a party GSTIN
        # that isn't one is.
        for key, value, field, kept, said in (
            ("vehicleType", "Truck", "vehicle_type", "Regular", 'vehicle type "Truck" left out (the e-way form doesn\'t offer it).'),
            ("transportMode", "Sea", "transport_mode", "Road", 'transport mode "Sea" left out (the e-way form doesn\'t offer it).'),
            ("transporterGstin", "08AAACS1234", "transporter_gstin", "",
             'transporter GSTIN "08AAACS1234" left out (it isn\'t a GSTIN).'),
        ):
            with self.subTest(key=key):
                data = self._restore({**FX["row"], key: value})
                self.assertEqual((data["errors"], data["notes"]), ([], [f"Invoice LJ-12 of 10-05-2026: {said}"]))
                inv = Invoice.objects.get(invoice_number="LJ-12")
                self.assertEqual((getattr(inv, field), inv.eway_bill_number), (kept, FX["invoice"]["eway_bill_number"]))
                inv.delete()

    def test_a_transporter_gstin_is_stored_as_the_e_way_form_stores_it(self):
        # In capitals, and a placeholder as none.
        for value, stored in (("08aaacs1234a1z5", "08AAACS1234A1Z5"), ("NA", "")):
            with self.subTest(value=value):
                self.assertEqual(self._restore({**FX["row"], "transporterGstin": value})["errors"], [])
                self.assertEqual(Invoice.objects.get(invoice_number="LJ-12").transporter_gstin, stored)
                Invoice.objects.filter(invoice_number="LJ-12").delete()

    def test_a_round_off_the_column_cant_hold_is_refused(self):
        # A round-off of 1e15 was a 500 for the whole import (review of G8, M5).
        for value in ("1e15", "-1000000000"):
            with self.subTest(value=value):
                data = self._restore({**FX["row"], "roundOff": value})
                self.assertEqual(data["errors"], [f"Invoice LJ-12: its round-off '{value}' is too large."])
                self.assertFalse(Invoice.objects.filter(invoice_number="LJ-12").exists())

    def test_a_unit_the_column_cant_hold_is_refused(self):
        row = {**FX["row"], "items": [{**FX["row"]["items"][0], "unit": "u" * 21}]}
        data = self._restore(row)
        self.assertEqual(data["errors"], [f"Invoice LJ-12 item 'Diamond': its unit '{'u' * 21}' is longer than 20 characters."])
        self.assertFalse(Invoice.objects.filter(invoice_number="LJ-12").exists())
