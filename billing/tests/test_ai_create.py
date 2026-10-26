"""AI invoice create and the inter-firm mirror (audit F5.3)."""

from decimal import Decimal

from django.contrib.auth.models import Group, User
from django.test import SimpleTestCase, TestCase
from django.urls import reverse
from rest_framework.test import APIClient

from billing.constants import INVOICE_TYPE_INWARD
from billing.models import Business, Customer, Invoice
from billing.services.line_items import known_unit


def _client_as(role):
    user = User.objects.create_user(username=f"{role}_ai", password="pw")
    user.groups.add(Group.objects.get_or_create(name=role)[0])
    client = APIClient()
    client.force_authenticate(user=user)
    return client


class AICreateTests(TestCase):
    def setUp(self):
        self.seller = Business.objects.create(name="LODHA JEWELLERS", gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")
        self.client = _client_as("editor")

    def _payload(self, **over):
        data = {
            "business_id": self.seller.id,
            "type_of_invoice": "outward",
            "invoice_data": {
                "customer_name": "MUMBAI BUYER",
                "customer_gst_number": "27ABCDE1234A1Z5",
                "invoice_number": "AI-1",
                "invoice_date": "2026-05-10",
                "line_items": [
                    {"product_name": "Silver", "hsn_code": "711311", "quantity": 2, "rate": 5000, "gst_tax_rate": 0.03},
                ],
            },
        }
        data.update(over)
        return data

    def _post(self, **over):
        r = self.client.post(reverse("ai-invoice-create"), self._payload(**over), format="json")
        self.assertEqual(r.status_code, 200, getattr(r, "data", None))
        return r.data

    def test_creates_the_invoice_with_heads_by_direction_and_the_customer_from_the_scan(self):
        data = self._post()
        inv = Invoice.objects.get(id=data["invoice_id"])
        self.assertEqual(inv.invoice_number, "AI-1")
        self.assertEqual(inv.customer.gst_number, "27ABCDE1234A1Z5")
        li = inv.lineitem_set.get()
        self.assertEqual((li.cgst, li.sgst, li.igst), (Decimal("0"), Decimal("0"), Decimal("300")))
        self.assertEqual(inv.total_amount, Decimal("10300"))
        self.assertEqual(data["line_items_created"], 1)

    def test_rate_from_the_model_goes_through_the_allowlist(self):
        """The model returns 3 as often as 0.03; unnormalised that billed 300%."""
        data = self._post(invoice_data={**self._payload()["invoice_data"], "invoice_number": "AI-2",
                                        "line_items": [{"product_name": "Diamond", "quantity": 1, "rate": 100000, "gst_tax_rate": 0.25}]})
        li = Invoice.objects.get(id=data["invoice_id"]).lineitem_set.get()
        self.assertEqual(li.gst_tax_rate, Decimal("0.0025"))
        self.assertEqual(li.igst, Decimal("250"))

    def test_a_sale_line_read_at_0_stays_0(self):
        """M19: the 3% default for sales fired on an explicit 0 as well as a
        missing rate, so an exempt line was taxed."""
        data = self._post(invoice_data={**self._payload()["invoice_data"], "invoice_number": "AI-OUT-0",
                                        "line_items": [{"product_name": "Old gold", "quantity": 1, "rate": 10000, "gst_tax_rate": 0}]})
        li = Invoice.objects.get(id=data["invoice_id"]).lineitem_set.get()
        self.assertEqual((li.gst_tax_rate, li.cgst + li.sgst + li.igst), (Decimal("0"), Decimal("0")))

    def test_a_sale_line_with_no_rate_still_gets_the_default(self):
        data = self._post(invoice_data={**self._payload()["invoice_data"], "invoice_number": "AI-OUT-NONE",
                                        "line_items": [{"product_name": "Silver", "quantity": 1, "rate": 10000, "gst_tax_rate": None}]})
        self.assertEqual(Invoice.objects.get(id=data["invoice_id"]).lineitem_set.get().gst_tax_rate, Decimal("0.03"))

    def test_an_inward_line_read_at_0_books_no_itc(self):
        """C1, the AI Import door: Gemini answers 0 when the bill prints no
        per-line rate, and the default turned that into 3% input credit."""
        data = self._post(type_of_invoice="inward", invoice_data={
            **self._payload()["invoice_data"], "invoice_number": "AI-IN-0",
            "line_items": [{"product_name": "Making Charges", "hsn_code": "998892", "quantity": 1, "rate": 1500, "gst_tax_rate": 0}],
        })
        li = Invoice.objects.get(id=data["invoice_id"]).lineitem_set.get()
        self.assertEqual((li.gst_tax_rate, li.cgst + li.sgst + li.igst), (Decimal("0"), Decimal("0")))

    def _round_off(self, number, total):
        data = self._post(type_of_invoice="inward", invoice_data={
            **self._payload()["invoice_data"], "invoice_number": number, "total_amount": total})
        inv = Invoice.objects.get(id=data["invoice_id"])
        return inv.round_off, inv.total_amount

    def test_a_purchase_keeps_its_printed_total_its_rounding_the_round_off(self):
        # A-40: a bill printed as Rs 5,73,800.00, its round-off -0.42, was stored at Rs 5,73,800.42. Here Rs 10,300.00
        # of lines printed as Rs 10,299.60, as the inward form keeps it.
        self.assertEqual(self._round_off("AI-RO-1", 10299.60), (Decimal("-0.40"), Decimal("10299.60")))

    def test_a_purchase_total_further_off_is_left_to_the_lines(self):
        # More than a rupee is a misread, which the review shows beside the bill's own total.
        self.assertEqual(self._round_off("AI-RO-2", 10290), (Decimal("0"), Decimal("10300")))

    def test_a_sale_rounds_to_the_rupee_whatever_total_was_read(self):
        # Rs 10,000.39 at 3%: Rs 10,300.40 of lines, read as printed to the paisa. A sale rounds (B-42).
        data = self._post(invoice_data={**self._payload()["invoice_data"], "invoice_number": "AI-RO-3", "total_amount": 10300.40,
                                        "line_items": [{"product_name": "Silver", "hsn_code": "711311", "quantity": 1,
                                                        "rate": 10000.39, "gst_tax_rate": 0.03}]})
        inv = Invoice.objects.get(id=data["invoice_id"])
        self.assertEqual((inv.round_off, inv.total_amount), (Decimal("-0.40"), Decimal("10300")))

    def _units(self, *lines):
        data = self._post(invoice_data={**self._payload()["invoice_data"], "invoice_number": f"AI-U-{len(lines)}",
                                        "line_items": [{"hsn_code": "711311", "quantity": 1, "rate": 100, "gst_tax_rate": 0.03,
                                                        **li} for li in lines]})
        return list(Invoice.objects.get(id=data["invoice_id"]).lineitem_set.order_by("id").values_list("unit", flat=True))

    def test_a_line_takes_the_unit_printed_as_the_app_spells_it(self):
        # A-15: every AI line was stored in grams, carats and counts lost, and GSTR-1's Table 12 reads these units.
        self.assertEqual(self._units({"product_name": "Diamond", "unit": "Cts"}, {"product_name": "Hallmarking", "unit": "Nos."},
                                     {"product_name": "Chain", "unit": "grams"}), ["ct", "nos", "gms"])

    def test_a_line_with_no_unit_takes_its_products(self):
        from billing.models import Product

        Product.objects.create(name="Diamond", hsn_code="710239", gst_tax_rate=Decimal("0.0025"), default_unit="ct")
        self.assertEqual(self._units({"product_name": "diamond"}, {"product_name": "DIAMOND"}, {"product_name": "Unknown Thing"}),
                         ["ct", "ct", "gms"])

    def test_a_placeholder_unit_is_no_unit(self):
        # Kept as given, a "-" or "N/A" was the line's unit, its product's lost and GSTR-1 filing it as OTH (review of
        # P2-G1, N3).
        from billing.models import Product

        Product.objects.create(name="Diamond", hsn_code="710239", gst_tax_rate=Decimal("0.0025"), default_unit="ct")
        placeholders = ("-", "--", "—", "–", "NA", "N/A", "n.a.", "nil", "None", "null")
        self.assertEqual(self._units(*({"product_name": "Diamond", "unit": u} for u in placeholders)), ["ct"] * len(placeholders))

    def test_a_unit_the_app_doesnt_know_is_kept_as_given(self):
        # Turned into grams, an edit rewrote a restored line's "Pkt", and GSTR-1 filed it as GMS (review of P2-G1, M4).
        self.assertEqual(self._units({"product_name": "Box", "unit": "Pkt"}, {"product_name": "Coin", "unit": "ozs"},
                                     {"product_name": "Wire", "unit": "Metres"}), ["Pkt", "oz", "mtr"])

    def test_the_product_named_exactly_wins_over_a_case_twin(self):
        from billing.models import Product

        Product.objects.create(name="GOLD COIN", hsn_code="711890", gst_tax_rate=Decimal("0.03"), default_unit="pcs")
        Product.objects.create(name="gold coin", hsn_code="711890", gst_tax_rate=Decimal("0.03"), default_unit="gms")
        self.assertEqual(self._units({"product_name": "GOLD COIN"}, {"product_name": "gold coin"}), ["pcs", "gms"])

    def _supplier(self, name, gstin):
        sup = Customer.objects.create(name=name, gst_number=gstin)
        sup.businesses.add(self.seller)
        return sup

    def _purchase(self, number, supplier, gstin_on_bill, rate):
        return self.client.post(reverse("ai-invoice-create"), self._payload(
            type_of_invoice="inward",
            invoice_data={"customer_name": supplier, "customer_gst_number": gstin_on_bill,
                          "invoice_number": number, "invoice_date": "2026-05-10",
                          "line_items": [{"product_name": "Gold Ornaments", "hsn_code": "711319",
                                          "quantity": 1, "rate": 10000, "gst_tax_rate": rate}]},
        ), format="json")

    def test_gst_on_a_purchase_from_a_supplier_without_a_gstin_is_refused(self):
        """C1b on the AI Import door: no GSTIN on the bill or on file, no ITC."""
        self._supplier("LOCAL KARIGAR", None)
        for i, gstin in enumerate(["", "URP", "NA"]):
            with self.subTest(gstin=gstin):
                r = self._purchase(f"AI-U-{i}", "LOCAL KARIGAR", gstin, 0.03)
                self.assertEqual(r.status_code, 400, getattr(r, "data", None))
                self.assertIn("Line 1", r.data["error"])
                self.assertIn("GSTIN", r.data["error"])
        self.assertFalse(Invoice.objects.filter(invoice_number__startswith="AI-U-").exists())
        r = self._purchase("AI-U-ZERO", "LOCAL KARIGAR", "URP", 0)
        self.assertEqual(r.status_code, 200, getattr(r, "data", None))
        self.assertIn(Customer.objects.get(name="LOCAL KARIGAR").gst_number, (None, ""), "URP is not a GSTIN")

    def test_a_registered_supplier_on_file_keeps_its_itc_when_the_scan_missed_the_gstin(self):
        self._supplier("SURAT DIAMOND EXCHANGE", "24AABCS1234A1Z5")
        r = self._purchase("AI-R-1", "SURAT DIAMOND EXCHANGE", "", 0.03)
        self.assertEqual(r.status_code, 200, getattr(r, "data", None))
        li = Invoice.objects.get(invoice_number="AI-R-1").lineitem_set.get()
        self.assertEqual(li.igst, Decimal("300"))

    def test_a_scan_whose_gstin_differs_from_the_named_party_on_file_is_refused(self):
        # Another registration of the same trade name, or a misread GSTIN:
        # booked on the record, the sale (or the credit) followed its GSTIN.
        on_file = Customer.objects.create(name="MUMBAI BUYER", gst_number="27AAAAA0000A1Z5", state_name="MAHARASHTRA")
        on_file.businesses.add(self.seller)
        for kind in ("outward", "inward"):
            with self.subTest(kind=kind):
                r = self.client.post(reverse("ai-invoice-create"), self._payload(type_of_invoice=kind), format="json")
                self.assertEqual(r.status_code, 400, getattr(r, "data", None))
                self.assertIn("27AAAAA0000A1Z5", r.data["error"])
                self.assertFalse(Invoice.objects.filter(invoice_number="AI-1").exists())

    def test_re_uploading_the_same_bill_returns_the_existing_invoice(self):
        first = self._post()
        second = self._post()
        self.assertEqual(first["invoice_id"], second["invoice_id"])
        self.assertEqual(Invoice.objects.filter(invoice_number="AI-1").count(), 1)

    def test_inter_firm_upload_writes_the_buyer_s_inward_mirror(self):
        buyer = Business.objects.create(name="LODHA MUMBAI", gst_number="27ABCDE1234A1Z5", state_name="MAHARASHTRA")
        data = self._post(inter_firm=True, inter_firm_buyer_business_id=buyer.id)
        self.assertIsNotNone(data["inward_invoice_id"])
        self.assertFalse(data["inward_duplicate"])
        mirror = Invoice.objects.get(id=data["inward_invoice_id"])
        self.assertEqual(mirror.business, buyer)
        self.assertEqual(mirror.type_of_invoice, INVOICE_TYPE_INWARD)
        self.assertEqual(mirror.invoice_number, "AI-1")
        self.assertEqual(mirror.total_amount, Decimal("10300"))
        self.assertEqual(mirror.lineitem_set.count(), 1)
        # The supplier on the mirror is the seller firm, matched by GSTIN.
        self.assertEqual(mirror.customer.gst_number, self.seller.gst_number)
        self.assertEqual(Customer.objects.filter(gst_number=self.seller.gst_number).count(), 1)

    def test_re_uploading_an_inter_firm_bill_does_not_duplicate_the_mirror(self):
        buyer = Business.objects.create(name="LODHA MUMBAI", gst_number="27ABCDE1234A1Z5", state_name="MAHARASHTRA")
        first = self._post(inter_firm=True, inter_firm_buyer_business_id=buyer.id)
        second = self._post(inter_firm=True, inter_firm_buyer_business_id=buyer.id)
        self.assertEqual(first["inward_invoice_id"], second["inward_invoice_id"])
        self.assertTrue(second["inward_duplicate"])
        self.assertEqual(Invoice.objects.filter(business=buyer).count(), 1)

    def test_missing_fields_are_a_400_not_a_500(self):
        r = self.client.post(reverse("ai-invoice-create"), {"business_id": self.seller.id}, format="json")
        self.assertEqual(r.status_code, 400)

    def test_viewer_cannot_create(self):
        r = _client_as("viewer").post(reverse("ai-invoice-create"), self._payload(), format="json")
        self.assertEqual(r.status_code, 403)


class KnownUnitTest(SimpleTestCase):
    def test_the_spellings_bills_print_are_the_apps_units(self):
        # As GSTR-1's Table 12 files them (A-15; review of P2-G1, M4).
        for given, unit in (("Dzn", "dozen"), ("gr", "gms"), ("Units", "unit"), ("U", "unit"), ("Ounce", "oz"),
                            ("ounces", "oz"), ("Meter", "mtr"), ("metre", "mtr"), ("Litres", "ltr"), ("liter", "ltr")):
            self.assertEqual(known_unit(given), unit, given)
