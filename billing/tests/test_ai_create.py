"""AI invoice create and the inter-firm mirror (audit F5.3)."""

from decimal import Decimal

from django.contrib.auth.models import Group, User
from django.test import SimpleTestCase, TestCase
from django.urls import reverse
from rest_framework.test import APIClient

from billing.constants import INVOICE_TYPE_INWARD
from billing.models import AuditLog, Business, Customer, Invoice
from billing.services.line_items import known_unit
from billing.tax_rules import slab_names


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

    def test_a_bill_with_no_date_is_refused_not_dated_today(self):
        # September's paper bills, typed in October, landed in October's return (A-18).
        for missing in ("", None):
            with self.subTest(missing):
                payload = self._payload()
                payload["invoice_data"]["invoice_date"] = missing
                r = self.client.post(reverse("ai-invoice-create"), payload, format="json")
                self.assertEqual((r.status_code, r.data["error"]),
                                 (400, "Its date is missing: type the bill's date on its card."))
        self.assertFalse(Invoice.objects.exists())

    def test_a_date_as_the_bill_prints_it_is_read(self):
        # "15/09/2026" was an internal error (A-18).
        payload = self._payload()
        payload["invoice_data"]["invoice_date"] = "15/09/2026"
        data = self._post(**payload)
        self.assertEqual(str(Invoice.objects.get(id=data["invoice_id"]).invoice_date), "2026-09-15")

    def _sale_to(self, name, gstin="", state="", **read):
        Customer.objects.create(name=name, gst_number=gstin, state_name=state)
        payload = self._payload()
        payload["invoice_data"].update(customer_name=name, customer_gst_number=gstin, **read)
        inv = Invoice.objects.get(id=self._post(**payload)["invoice_id"])
        li = inv.lineitem_set.get()
        return inv.place_of_supply, "IGST" if li.igst else "CGST+SGST"

    def test_a_counter_sale_to_a_walk_in_from_another_state_is_local(self):
        # No heads read: goods handed over at the counter are supplied in the shop's State, whatever the buyer's
        # address says (IGST Act s.10(1)(a); review of P2-G2, M5).
        self.assertEqual(self._sale_to("RAMESH (SURAT)", state="GUJARAT"), ("08", "CGST+SGST"))

    def test_the_place_of_supply_the_bill_prints_is_taken_when_no_heads_were_read(self):
        self.assertEqual(self._sale_to("RAMESH (SURAT)", state="GUJARAT", place_of_supply="24"), ("24", "IGST"))

    def test_a_registered_buyer_from_another_state_is_sent_the_goods(self):
        self.assertEqual(self._sale_to("PUNE TRADERS", gstin="27ABCDE1234A1Z5"), ("27", "IGST"))

    def test_the_heads_read_come_first(self):
        place = self._sale_to("PUNE TRADERS", gstin="27ABCDE1234A1Z5", place_of_supply="27", cgst_total=150,
                              sgst_total=150)
        self.assertEqual(place, ("08", "CGST+SGST"))

    def test_rate_from_the_model_goes_through_the_allowlist(self):
        """The model returns 3 as often as 0.03; unnormalised that billed 300%."""
        data = self._post(invoice_data={**self._payload()["invoice_data"], "invoice_number": "AI-2",
                                        "line_items": [{"product_name": "Diamond", "quantity": 1, "rate": 100000, "gst_tax_rate": 0.25}]})
        li = Invoice.objects.get(id=data["invoice_id"]).lineitem_set.get()
        self.assertEqual(li.gst_tax_rate, Decimal("0.0025"))
        self.assertEqual(li.igst, Decimal("250"))

    def test_a_figure_that_isnt_a_rate_or_a_number_is_refused_before_anything_is_written(self):
        # Concern 6's AI twin (full review of PR 2, R1-M6, and round 4's NaN twin): 0.07 was booked at 7%, and "abc",
        # "NaN" or "Infinity" as a rate, a quantity or the total was a 500. The card offers only slabs and sends
        # numbers, so only a script sends these.
        line = self._payload()["invoice_data"]["line_items"][0]
        cases = [*((("line", {"gst_tax_rate": rate}), f"Line 1's GST rate '{rate}' isn't a GST slab ({slab_names()}).")
                   for rate in (0.07, 7, "0.5")),
                 *((("line", {"gst_tax_rate": rate}), f"Line 1's GST rate '{rate}' isn't a rate.")
                   for rate in ("abc", "NaN", "Infinity")),
                 *((("line", {field: figure}), (f"Line 1's {word} '{figure}' isn't a number: type digits and a decimal "
                                                 "point only."))
                   for field, word in (("quantity", "quantity"), ("rate", "rate")) for figure in ("abc", "NaN", "-Infinity")),
                 *((("total_amount", figure), (f"The bill's total '{figure}' isn't a number: type digits and a decimal "
                                               "point only.")) for figure in ("abc", "NaN"))]
        for (where, value), said in cases:
            with self.subTest(where=where, value=value):
                data = {**self._payload()["invoice_data"]}
                if where == "line":
                    data["line_items"] = [{**line, **value}]
                else:
                    data[where] = value
                r = self.client.post(reverse("ai-invoice-create"), self._payload(invoice_data=data), format="json")
                self.assertEqual((r.status_code, r.data.get("error")), (400, said))
        self.assertFalse(Invoice.objects.exists())
        self.assertFalse(Customer.objects.filter(name="MUMBAI BUYER").exists())

    def test_a_line_of_quantity_nought_or_less_is_refused_before_anything_is_written(self):
        # W-12's twin on AI create (the walkthrough re-check's WK-5, builder I's concern 3): a 0 was booked as a Rs 0
        # line, an amount read with no quantity too, and a -1 from a script with negative tax. Each line named, in
        # W-12's words, so its card says which to put right.
        line = self._payload()["invoice_data"]["line_items"][0]
        no_qty = {k: v for k, v in line.items() if k != "quantity"}
        for lines, said in (([{**line, "quantity": 0}], "Line 1"), ([{**line, "quantity": -1}], "Line 1"),
                            ([{**line, "quantity": "0.0004"}], "Line 1"),
                            ([line, {**no_qty, "amount": 500}, {**line, "quantity": "-0.5"}], "Line 2, 3")):
            with self.subTest(lines=lines):
                data = {**self._payload()["invoice_data"], "line_items": lines}
                r = self.client.post(reverse("ai-invoice-create"), self._payload(invoice_data=data), format="json")
                self.assertEqual((r.status_code, r.data.get("error")),
                                 (400, f"{said}: the quantity must be more than 0."))
        self.assertFalse(Invoice.objects.exists())
        self.assertFalse(Customer.objects.filter(name="MUMBAI BUYER").exists())
        # The smallest weight a line keeps still books.
        self.assertEqual(self._post(invoice_data={**self._payload()["invoice_data"], "line_items": [
            {**line, "quantity": 0.001}]})["line_items_created"], 1)

    def _gold_at(self, rate, **read):
        """The rerun's sale (NEW 2): gold 20 g x 6,000 at `rate`, the bill's figures as `read` gives them."""
        return {**self._payload()["invoice_data"], **read, "line_items": [
            {"product_name": "Gold Ornaments 22K", "hsn_code": "711319", "quantity": 20, "rate": 6000, "gst_tax_rate": rate}]}

    def test_a_rate_at_half_a_slab_with_nothing_read_to_check_it_waits_for_its_card(self):
        # Rerun NEW 2: gold read at 1.5%, half of 3%, its CGST, SGST and total not read. Nothing proves the half, so
        # the card holds it from Create All (the CA's half-rate rule); sent here, it was booked at 1.5%, half its tax.
        said = ("Line 1's GST rate 1.5% is half of 3%, and the bill shows no tax or total to check it: pick the rate on "
                "its card, then create it from there.")
        for read in ({"cgst_total": 0, "sgst_total": 0, "igst_total": 0, "total_amount": 0}, {}):
            with self.subTest(read=read):
                r = self.client.post(reverse("ai-invoice-create"), self._payload(invoice_data=self._gold_at(0.015, **read)),
                                     format="json")
                self.assertEqual((r.status_code, r.data.get("error"), r.data.get("half_rate")), (400, said, True))
        self.assertFalse(Invoice.objects.exists())
        self.assertFalse(Customer.objects.filter(name="MUMBAI BUYER").exists())
        # Its own card's Create, the rate as a person left it, books it as read.
        data = self._post(invoice_data=self._gold_at(0.015, total_amount=0), confirm_rate="true")
        self.assertEqual(Invoice.objects.get(id=data["invoice_id"]).lineitem_set.get().gst_tax_rate, Decimal("0.015"))

    def test_a_rate_at_half_a_slab_beside_the_bills_tax_or_total_and_a_full_rate_are_booked_as_read(self):
        # Something to check it against: the card compares and says what differs. 3% is no half of a slab.
        for n, (rate, read) in enumerate([(0.015, {"igst_total": 1800}), (0.015, {"total_amount": 123600}),
                                          (0.015, {"cgst_total": 900, "sgst_total": 900}), (0.03, {})]):
            with self.subTest(rate=rate, read=read):
                data = self._post(invoice_data={**self._gold_at(rate, **read), "invoice_number": f"AI-H{n}"})
                li = Invoice.objects.get(id=data["invoice_id"]).lineitem_set.get()
                self.assertEqual(li.gst_tax_rate, Decimal(str(rate)))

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

    def test_the_refusal_names_a_sales_buyer_and_a_purchases_supplier(self):
        # On a sale the party on file is the buyer, the shop the supplier: "give the supplier its own name" named the
        # shop (re-review 3 of P2-G3a, S-a).
        Customer.objects.create(name="MUMBAI BUYER", gst_number="27AAAAA0000A1Z5").businesses.add(self.seller)
        for kind, who in (("outward", "buyer"), ("inward", "supplier")):
            with self.subTest(kind=kind):
                r = self.client.post(reverse("ai-invoice-create"), self._payload(type_of_invoice=kind), format="json")
                self.assertEqual((r.status_code, r.data["error"]), (400, (
                    "MUMBAI BUYER is on file with GSTIN 27AAAAA0000A1Z5, but this bill's GSTIN is 27ABCDE1234A1Z5. If "
                    f"the GSTIN was misread, correct it; if this is another branch, give the {who} its own name.")))

    def test_re_uploading_the_same_bill_returns_the_existing_invoice(self):
        first = self._post()
        second = self._post()
        self.assertEqual(first["invoice_id"], second["invoice_id"])
        self.assertEqual(Invoice.objects.filter(invoice_number="AI-1").count(), 1)

    def test_a_sale_is_not_a_duplicate_of_a_purchase_of_its_number_date_and_party(self):
        # An old-gold exchange (full review of PR 2, R1-I3): the party's purchase 12 of 12 Sep on file answered the
        # sale 12 "already exists — skipped duplicate", and the sale was never booked.
        soni = Customer.objects.create(name="MUMBAI BUYER", gst_number="27ABCDE1234A1Z5", state_name="MAHARASHTRA")
        bought = Invoice.objects.create(business=self.seller, customer=soni, invoice_number="AI-1",
                                        invoice_date="2026-05-10", type_of_invoice=INVOICE_TYPE_INWARD)
        data = self._post()
        self.assertNotEqual(data["invoice_id"], bought.id)
        self.assertFalse(data.get("duplicate"))
        self.assertEqual(Invoice.objects.get(id=data["invoice_id"]).type_of_invoice, "outward")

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

    def test_the_mirror_purchase_keeps_each_lines_unit(self):
        # A-15's twin (full review of PR 2, R1-I1): 1.150 ct of diamonds and 4 nos of hallmarking were 1.150 gms and
        # 4 gms in the buying firm's books.
        buyer = Business.objects.create(name="LODHA MUMBAI", gst_number="27ABCDE1234A1Z5", state_name="MAHARASHTRA")
        data = self._post(inter_firm=True, inter_firm_buyer_business_id=buyer.id, invoice_data={
            **self._payload()["invoice_data"], "line_items": [
                {"product_name": "Diamond", "hsn_code": "710239", "quantity": 1.15, "rate": 50000,
                 "gst_tax_rate": 0.0025, "unit": "ct"},
                {"product_name": "Hallmarking", "hsn_code": "998346", "quantity": 4, "rate": 45, "gst_tax_rate": 0.18,
                 "unit": "nos"}]})
        units = [list(Invoice.objects.get(id=data[key]).lineitem_set.order_by("id").values_list("unit", flat=True))
                 for key in ("invoice_id", "inward_invoice_id")]
        self.assertEqual(units, [["ct", "nos"], ["ct", "nos"]])

    def test_the_mirror_purchase_keeps_the_sales_round_off(self):
        # The sale rounds to the rupee (B-42) and the mirror keeps its total: without its round-off too, its lines and
        # round-off no longer made its total, and an edit moved it (full review of PR 2, R1-M7).
        buyer = Business.objects.create(name="LODHA MUMBAI", gst_number="27ABCDE1234A1Z5", state_name="MAHARASHTRA")
        data = self._post(inter_firm=True, inter_firm_buyer_business_id=buyer.id, invoice_data={
            **self._payload()["invoice_data"], "line_items": [{"product_name": "Silver", "hsn_code": "711311",
                                                               "quantity": 1, "rate": 10000.39, "gst_tax_rate": 0.03}]})
        sale, mirror = (Invoice.objects.get(id=data[key]) for key in ("invoice_id", "inward_invoice_id"))
        self.assertEqual([(inv.round_off, inv.total_amount) for inv in (sale, mirror)],
                         [(Decimal("-0.40"), Decimal("10300"))] * 2)

    def test_re_uploading_an_inter_firm_bill_does_not_duplicate_the_mirror(self):
        buyer = Business.objects.create(name="LODHA MUMBAI", gst_number="27ABCDE1234A1Z5", state_name="MAHARASHTRA")
        first = self._post(inter_firm=True, inter_firm_buyer_business_id=buyer.id)
        second = self._post(inter_firm=True, inter_firm_buyer_business_id=buyer.id)
        self.assertEqual(first["inward_invoice_id"], second["inward_invoice_id"])
        self.assertTrue(second["inward_duplicate"])
        self.assertEqual(Invoice.objects.filter(business=buyer).count(), 1)

    def test_a_bill_created_is_written_in_the_audit_log_as_bulk_import_writes_its_own(self):
        # PR 1's review of G7, S4: AI import's create wrote no entry, the only door of its kind besides the CSV one.
        data = self._post()
        log = AuditLog.objects.get(entity="invoice")
        self.assertEqual((log.action, log.entity_id, log.entity_name, log.user.username, log.details),
                         ("imported", data["invoice_id"], "#AI-1 - MUMBAI BUYER", "editor_ai",
                          "Imported from AI (1 items, total: 10300.00)"))

    def test_the_inter_firm_purchase_beside_it_is_written_too(self):
        buyer = Business.objects.create(name="LODHA MUMBAI", gst_number="27ABCDE1234A1Z5", state_name="MAHARASHTRA")
        data = self._post(inter_firm=True, inter_firm_buyer_business_id=buyer.id)
        self.assertEqual(sorted(AuditLog.objects.filter(entity="invoice").values_list("action", "entity_id", "entity_name",
                                                                                     "details")),
                         sorted([("imported", data["invoice_id"], "#AI-1 - MUMBAI BUYER",
                                  "Imported from AI (1 items, total: 10300.00)"),
                                 ("imported", data["inward_invoice_id"], "#AI-1 - LODHA JEWELLERS",
                                  "Imported from AI (1 items, total: 10300.00)")]))

    def test_a_refused_or_duplicate_create_writes_none(self):
        self._post()
        written = AuditLog.objects.count()
        self._post()  # the same bill again: "duplicate"
        payload = self._payload()
        payload["invoice_data"]["invoice_date"] = ""  # refused: no date
        self.assertEqual(self.client.post(reverse("ai-invoice-create"), payload, format="json").status_code, 400)
        self.assertEqual(AuditLog.objects.count(), written)

    def test_a_purchase_completing_a_sale_on_file_is_written_alone(self):
        # The sale a duplicate, the buying firm's purchase beside it new: only the purchase was created.
        buyer = Business.objects.create(name="LODHA MUMBAI", gst_number="27ABCDE1234A1Z5", state_name="MAHARASHTRA")
        first = self._post()
        second = self._post(inter_firm=True, inter_firm_buyer_business_id=buyer.id)
        self.assertEqual((second["duplicate"], second["inward_duplicate"]), (True, False))
        self.assertEqual(list(AuditLog.objects.filter(entity="invoice").order_by("id").values_list("entity_id", flat=True)),
                         [first["invoice_id"], second["inward_invoice_id"]])

    def test_missing_fields_are_a_400_not_a_500(self):
        r = self.client.post(reverse("ai-invoice-create"), {"business_id": self.seller.id}, format="json")
        self.assertEqual(r.status_code, 400)

    def test_viewer_cannot_create(self):
        r = _client_as("viewer").post(reverse("ai-invoice-create"), self._payload(), format="json")
        self.assertEqual(r.status_code, 403)


class PartyRulesTest(TestCase):
    """Who a bill is with, and for which firm (P2-G2): a walk-in from the paper book was refused (A-05, A-22), parties
    weren't linked to the firm (A-21), a bill for one firm went in under another (A-12), and a firm could sell to and
    buy from itself (A-13)."""

    def setUp(self):
        self.aarav = Business.objects.create(name="AARAV JEWELLERS", gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")
        self.meera = Business.objects.create(name="MEERA GEMS", gst_number="08MMMMM1111M1Z5", state_name="RAJASTHAN")
        self.client = _client_as("editor")

    def _create(self, number, party, gstin="", kind="outward", business=None, **extra):
        data = {"customer_name": party, "customer_gst_number": gstin, "invoice_number": number, "invoice_date": "2026-05-10",
                "line_items": [{"product_name": "Silver", "hsn_code": "711311", "quantity": 1, "rate": 10000,
                                "gst_tax_rate": 0.03 if kind == "outward" else 0}], **extra.pop("invoice_data", {})}
        return self.client.post(reverse("ai-invoice-create"), {
            "business_id": (business or self.aarav).id, "type_of_invoice": kind, "invoice_data": data, **extra},
            format="json")

    def test_a_walk_in_buyer_from_the_paper_book_is_created_with_the_bills_state(self):
        r = self._create("P-1", "Kamla Devi Sharma", invoice_data={"customer_state_name": "Gujarat",
                                                                   "customer_address": "Station Road, Surat"})
        self.assertEqual(r.status_code, 200, r.data)
        buyer = Invoice.objects.get(invoice_number="P-1").customer
        self.assertEqual((buyer.name, buyer.gst_number or "", buyer.state_name, buyer.address),
                         ("Kamla Devi Sharma", "", "Gujarat", "Station Road, Surat"))
        self.assertEqual(list(buyer.businesses.all()), [self.aarav])

    def test_a_walk_in_with_no_state_read_has_none(self):
        # Not the firm's guessed: blank is honest, and the bill's Rule 46(f) warnings ask for it (A-22).
        self.assertEqual(self._create("P-2", "Ramesh Kumar").status_code, 200)
        self.assertEqual(Customer.objects.get(name="Ramesh Kumar").state_name or "", "")

    def test_another_firms_party_is_this_firms_too(self):
        # A-05: "existing" on the card, "not found for this business" on create, "already exists" on adding him.
        rohit = Customer.objects.create(name="Rohit Verma", state_name="RAJASTHAN")
        rohit.businesses.add(self.meera)
        r = self._create("P-3", "ROHIT VERMA")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(Invoice.objects.get(invoice_number="P-3").customer, rohit)
        self.assertEqual(set(rohit.businesses.all()), {self.meera, self.aarav})

    def test_a_namesake_of_another_firms_party_under_its_own_gstin_is_a_new_party(self):
        # Another branch of a supplier: its own GSTIN, its own record, as before.
        other = Customer.objects.create(name="JAIPUR BULLION", gst_number="08BBBBB0000B1Z5", state_name="RAJASTHAN")
        other.businesses.add(self.meera)
        r = self._create("P-4", "JAIPUR BULLION", gstin="27AAAAA0000A1Z5")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertNotEqual(Invoice.objects.get(invoice_number="P-4").customer, other)

    def test_a_party_found_or_created_is_linked_to_the_firm(self):
        # A-21: a firm-filtered list showed none of the parties AI import created.
        self.assertEqual(self._create("P-5", "SURAT TRADERS", gstin="24AABCS1234A1Z5").status_code, 200)
        self.assertEqual(list(Customer.objects.get(gst_number="24AABCS1234A1Z5").businesses.all()), [self.aarav])

    def test_the_mirrors_supplier_is_linked_to_the_buying_firm(self):
        r = self._create("P-6", self.meera.name, gstin=self.meera.gst_number, inter_firm=True,
                         inter_firm_buyer_business_id=self.meera.id)
        self.assertEqual(r.status_code, 200, r.data)
        mirror = Invoice.objects.get(id=r.data["inward_invoice_id"])
        self.assertIn(self.meera, mirror.customer.businesses.all())

    def test_a_firm_cant_be_its_own_inter_firm_buyer(self):
        # A-13: KIRAN sold to and bought from itself, Rs 11,53,600 of sales and Rs 33,600 of credit that never happened.
        # The bill's party another firm's, so only the buyer firm is wrong.
        r = self._create("P-7", self.meera.name, gstin=self.meera.gst_number, inter_firm=True,
                         inter_firm_buyer_business_id=self.aarav.id)
        self.assertEqual(r.status_code, 400, r.data)
        self.assertIn("itself", r.data["error"])
        self.assertFalse(Invoice.objects.filter(invoice_number="P-7").exists())

    def test_a_firm_cant_bill_its_own_gstin(self):
        for kind in ("outward", "inward"):
            with self.subTest(kind=kind):
                r = self._create(f"P-8-{kind}", "Anything", gstin=self.aarav.gst_number, kind=kind)
                self.assertEqual(r.status_code, 400, r.data)
                self.assertIn("itself", r.data["error"])
        self.assertFalse(Invoice.objects.filter(invoice_number__startswith="P-8").exists())

    def test_a_purchase_addressed_to_another_firm_asks_first(self):
        # A-12: a purchase whose buyer GSTIN was KIRAN's, sent with AARAV as the firm, went in under AARAV.
        bill = {"buyer_name": "MEERA GEMS", "buyer_gst_number": self.meera.gst_number,
                "seller_name": "JAIPUR BULLION", "seller_gst_number": "08BBBBB0000B1Z5"}
        r = self._create("P-9", "JAIPUR BULLION", gstin="08BBBBB0000B1Z5", kind="inward", invoice_data=bill)
        self.assertEqual(r.status_code, 400, r.data)
        self.assertTrue(r.data["firm_mismatch"])
        self.assertIn("MEERA GEMS", r.data["error"])
        self.assertFalse(Invoice.objects.filter(invoice_number="P-9").exists())
        r = self._create("P-9", "JAIPUR BULLION", gstin="08BBBBB0000B1Z5", kind="inward", invoice_data=bill, confirm_firm=True)
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(Invoice.objects.get(invoice_number="P-9").business, self.aarav)

    def test_a_sale_from_another_firm_asks_first(self):
        bill = {"seller_name": "MEERA GEMS", "seller_gst_number": "08MMMMM 1111M1Z5", "buyer_name": "Rohit Verma"}
        r = self._create("P-10", "Rohit Verma", invoice_data=bill)
        self.assertEqual(r.status_code, 400, r.data)
        self.assertTrue(r.data["firm_mismatch"])

    def test_a_bill_for_the_firm_it_is_sent_with_goes_in(self):
        bill = {"seller_name": "AARAV JEWELLERS", "seller_gst_number": self.aarav.gst_number, "buyer_name": "Rohit Verma"}
        self.assertEqual(self._create("P-11", "Rohit Verma", invoice_data=bill).status_code, 200)


class PartyRulesReviewTest(TestCase):
    """The review of P2-G2: the firm itself found by name (I2), another firm's registered namesake on a walk-in sale
    (M2), an inter-firm bill sent as a purchase or to another party (S1), and a namesake supplier's own GSTIN (I1)."""

    AARAV, KIRAN, SURAT_KIRAN, ROHIT = "08AARAV1234A1ZM", "08KIRAN1234K1ZI", "24KIRAN5678K1Z0", "08ROHIT1234R1Z8"

    def setUp(self):
        self.aarav = Business.objects.create(name="AARAV JEWELLERS", gst_number=self.AARAV, state_name="RAJASTHAN")
        self.kiran = Business.objects.create(name="KIRAN GEMS", gst_number=self.KIRAN, state_name="RAJASTHAN")
        self.client = _client_as("editor")

    def _create(self, number, party, gstin="", kind="outward", business=None, **extra):
        data = {"customer_name": party, "customer_gst_number": gstin, "invoice_number": number, "invoice_date": "2026-05-10",
                "line_items": [{"product_name": "Silver", "hsn_code": "711311", "quantity": 1, "rate": 10000,
                                "gst_tax_rate": 0.03 if kind == "outward" else 0}], **extra.pop("invoice_data", {})}
        return self.client.post(reverse("ai-invoice-create"), {
            "business_id": (business or self.aarav).id, "type_of_invoice": kind, "invoice_data": data, **extra},
            format="json")

    def test_the_firms_own_record_found_by_name_is_refused(self):
        # The mirror made a party of AARAV, under its GSTIN, for KIRAN; a blank-GSTIN card named "Aarav Jewellers"
        # found it, and AARAV sold to and bought from itself (I2).
        own = Customer.objects.create(name="AARAV JEWELLERS", gst_number=self.AARAV, state_name="RAJASTHAN")
        own.businesses.add(self.kiran)
        for kind in ("outward", "inward"):
            with self.subTest(kind=kind):
                r = self._create(f"S-1-{kind}", "Aarav Jewellers", kind=kind)
                self.assertEqual(r.status_code, 400, r.data)
                self.assertIn("itself", r.data["error"])
        self.assertNotIn(self.aarav, own.businesses.all())

    def test_a_walk_in_named_as_the_firm_is_refused(self):
        for kind in ("outward", "inward"):
            with self.subTest(kind=kind):
                r = self._create(f"S-2-{kind}", "M/s Aarav Jewellers", kind=kind)
                self.assertEqual(r.status_code, 400, r.data)
                self.assertIn("itself", r.data["error"])
        self.assertFalse(Customer.objects.filter(name__iexact="M/s Aarav Jewellers").exists())

    def test_a_namesake_supplier_under_its_own_gstin_is_bought_from(self):
        r = self._create("S-3", "KIRAN GEMS", gstin=self.SURAT_KIRAN, kind="inward", business=self.kiran)
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(Invoice.objects.get(invoice_number="S-3").customer.gst_number, self.SURAT_KIRAN)

    def test_a_walk_in_sale_isnt_booked_to_another_firms_registered_namesake(self):
        # Booked there, a B2C bill went in B2B to a stranger's GSTIN (M2).
        rohit = Customer.objects.create(name="Rohit Verma", gst_number=self.ROHIT, state_name="RAJASTHAN")
        rohit.businesses.add(self.kiran)
        r = self._create("S-4", "Rohit Verma")
        self.assertEqual(r.status_code, 400, r.data)
        self.assertIn(self.ROHIT, r.data["error"])
        self.assertFalse(Invoice.objects.filter(invoice_number="S-4").exists())

    def test_a_purchase_from_another_firms_registered_supplier_takes_it(self):
        # C1b: a registered supplier on file keeps its credit when the scan missed the GSTIN.
        rohit = Customer.objects.create(name="Rohit Verma", gst_number=self.ROHIT, state_name="RAJASTHAN")
        rohit.businesses.add(self.kiran)
        r = self._create("S-5", "Rohit Verma", kind="inward")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(Invoice.objects.get(invoice_number="S-5").customer, rohit)

    def test_an_inter_firm_bill_sent_as_a_purchase_is_refused(self):
        # Two purchases, the credit claimed twice and no sale (S1).
        r = self._create("S-6", self.kiran.name, gstin=self.KIRAN, kind="inward", inter_firm=True,
                         inter_firm_buyer_business_id=self.kiran.id)
        self.assertEqual(r.status_code, 400, r.data)
        self.assertFalse(Invoice.objects.filter(invoice_number="S-6").exists())

    def test_an_inter_firm_bills_party_is_the_buying_firm(self):
        r = self._create("S-7", "SOMEONE ELSE", gstin="24AABCS1234A1Z5", inter_firm=True,
                         inter_firm_buyer_business_id=self.kiran.id)
        self.assertEqual(r.status_code, 400, r.data)
        self.assertIn("KIRAN GEMS", r.data["error"])
        # Named, with no GSTIN: the buying firm, booked under its own GSTIN, not a walk-in (re-review, N2).
        r = self._create("S-8", "M/s Kiran Gems", inter_firm=True, inter_firm_buyer_business_id=self.kiran.id)
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(Invoice.objects.get(invoice_number="S-8", business=self.aarav).customer.gst_number, self.KIRAN)
        # Its name under another valid GSTIN is another firm, named in the refusal: the Surat namesake (R3).
        r = self._create("S-8B", "KIRAN GEMS", gstin=self.SURAT_KIRAN, inter_firm=True,
                         inter_firm_buyer_business_id=self.kiran.id)
        self.assertEqual(r.status_code, 400, r.data)
        self.assertIn(self.SURAT_KIRAN, r.data["error"])
        # Another name with no GSTIN isn't filled in as the buying firm (N6).
        r = self._create("S-8C", "SOMEONE ELSE", inter_firm=True, inter_firm_buyer_business_id=self.kiran.id)
        self.assertEqual(r.status_code, 400, r.data)

    def test_the_firm_under_a_misread_gstin_is_the_firm_itself(self):
        # R14: a sale to "M/s Aarav Jewellers" under a one-character typo went in, AARAV selling to itself (N1).
        for kind in ("outward", "inward"):
            with self.subTest(kind=kind):
                r = self._create(f"S-11-{kind}", "M/s Aarav Jewellers", gstin="08AARAV1234A1ZX", kind=kind)
                self.assertEqual(r.status_code, 400, r.data)
                self.assertIn("itself", r.data["error"])

    def test_a_record_under_the_firms_gstin_is_the_firm_whatever_its_name(self):
        # The mirror's record of the firm from before a rename (N4).
        old = Customer.objects.create(name="AARAV OLD NAME", gst_number=self.AARAV, state_name="RAJASTHAN")
        old.businesses.add(self.kiran)
        r = self._create("S-12", "AARAV OLD NAME")
        self.assertEqual(r.status_code, 400, r.data)
        self.assertIn("itself", r.data["error"])

    def test_the_firms_gstin_stored_with_spaces_is_still_its_own(self):
        Business.objects.filter(pk=self.aarav.pk).update(gst_number="08aarav 1234a1zm")
        r = self._create("S-13", "ANY PARTY", gstin=self.AARAV)
        self.assertEqual(r.status_code, 400, r.data)
        self.assertIn("itself", r.data["error"])

    def test_a_registered_namesake_with_no_firm_is_named_without_one(self):
        # Every AI or 2A party from before A-21 has no firm: "another firm's" wasn't so (S-c).
        Customer.objects.create(name="Rohit Verma", gst_number=self.ROHIT, state_name="RAJASTHAN")
        r = self._create("S-14", "Rohit Verma")
        self.assertEqual(r.status_code, 400, r.data)
        self.assertNotIn("another firm", r.data["error"])

    def test_a_bill_for_another_firm_known_by_its_name_asks_first(self):
        bill = {"buyer_name": "M/s Kiran Gems", "buyer_gst_number": "08KIRAN1234K1Z",
                "seller_name": "JAIPUR BULLION", "seller_gst_number": "08JAIPU0000B1Z4"}
        r = self._create("S-9", "JAIPUR BULLION", gstin="08JAIPU0000B1Z4", kind="inward", invoice_data=bill)
        self.assertEqual(r.status_code, 400, r.data)
        self.assertTrue(r.data["firm_mismatch"])

    def test_a_bill_for_another_firm_by_its_gstin_read_with_a_space_asks_first(self):
        bill = {"seller_name": "K G", "seller_gst_number": "08KIRAN 1234K1ZI", "buyer_name": "Rohit Verma"}
        r = self._create("S-10", "Rohit Verma", invoice_data=bill)
        self.assertEqual(r.status_code, 400, r.data)
        self.assertTrue(r.data["firm_mismatch"])


class KnownUnitTest(SimpleTestCase):
    def test_the_spellings_bills_print_are_the_apps_units(self):
        # As GSTR-1's Table 12 files them (A-15; review of P2-G1, M4).
        for given, unit in (("Dzn", "dozen"), ("gr", "gms"), ("Units", "unit"), ("U", "unit"), ("Ounce", "oz"),
                            ("ounces", "oz"), ("Meter", "mtr"), ("metre", "mtr"), ("Litres", "ltr"), ("liter", "ltr")):
            self.assertEqual(known_unit(given), unit, given)
