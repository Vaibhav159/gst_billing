"""Place of supply on a sale (B-05, C-11).

Goods handed over at the counter are supplied in the shop's State (IGST Act
s.10(1)), so a walk-in from another State pays CGST + SGST; IGST is for goods
sent to another State. Each sale records its place of supply as a 2-digit State
code. Bills from before it was recorded, and paths that don't send it, follow
the buyer's State as before.
"""

from decimal import Decimal as D
from io import StringIO
from types import SimpleNamespace

from django.core.management import call_command
from django.urls import reverse

from billing.constants import INVOICE_TYPE_INWARD, INVOICE_TYPE_OUTWARD
from billing.models import Customer, FiledPeriod, Invoice, LineItem
from billing.tax_rules import classify_b2c, place_from_heads, supply_direction_known
from billing.tests.test_base import BaseAPITestCase


class PlaceOfSupplyTest(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        # The firm's GSTIN says Chhattisgarh (22); align its State name with it.
        self.business.state_name = "CHHATTISGARH"
        self.business.save(update_fields=["state_name"])
        self.walk_in = Customer.objects.create(workspace_id=1, name="KERALA WALK-IN", state_name="KERALA")
        self.dealer = Customer.objects.create(
            workspace_id=1, name="RAJASTHAN DEALER", gst_number="08DDDDD0000D1Z5", state_name="RAJASTHAN")
        for c in (self.walk_in, self.dealer):
            c.businesses.add(self.business)

    def _line(self, inter, grams=100):
        # Silver at Rs 100 a gram and 3%, as the form sends it: Rs 10,000 for 100 g.
        tax = grams * 3
        heads = ({"cgst": "0", "sgst": "0", "igst": str(tax)} if inter
                 else {"cgst": str(tax / 2), "sgst": str(tax / 2), "igst": "0"})
        return {"product_name": "Silver", "hsn_code": "711311", "gst_tax_rate": "0.03", "quantity": str(grams),
                "rate": "100", "unit": "gms", "amount": str(grams * 100 + tax), **heads}

    def _sell(self, customer, number, pos=None, inter=False, date="2026-07-15", grams=100):
        payload = {"business": self.business.id, "customer": customer.id, "invoice_number": number,
                   "invoice_date": date, "type_of_invoice": INVOICE_TYPE_OUTWARD,
                   "line_items": [self._line(inter, grams)]}
        if pos is not None:
            payload["place_of_supply"] = pos
        return self.client.post(reverse("invoice-list"), payload, format="json")

    def _heads(self, number):
        li = LineItem.objects.get(invoice__invoice_number=number)
        return li.cgst, li.sgst, li.igst

    def test_a_walk_in_from_another_state_bought_at_the_counter_pays_cgst_and_sgst(self):
        r = self._sell(self.walk_in, "P-1", pos="22")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(self._heads("P-1"), (D("150"), D("150"), D("0")))
        inv = Invoice.objects.get(invoice_number="P-1")
        self.assertEqual(inv.place_of_supply, "22")
        self.assertFalse(inv.is_igst_applicable)

    def test_goods_sent_to_a_dealer_in_another_state_pay_igst(self):
        r = self._sell(self.dealer, "P-2", pos="08", inter=True)
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(self._heads("P-2"), (D("0"), D("0"), D("300")))
        self.assertTrue(Invoice.objects.get(invoice_number="P-2").is_igst_applicable)

    def test_a_bill_without_one_follows_the_buyers_state_as_before(self):
        r = self._sell(self.walk_in, "P-3", inter=True)
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(self._heads("P-3"), (D("0"), D("0"), D("300")))
        self.assertEqual(Invoice.objects.get(invoice_number="P-3").place_of_supply, "")

    def test_a_code_that_is_no_state_is_refused(self):
        for bad in ("99", "XX", "8", "028"):
            r = self._sell(self.walk_in, f"P-BAD-{bad}", pos=bad)
            self.assertEqual(r.status_code, 400, bad)
            self.assertIn("place_of_supply", r.data)

    def test_an_edit_can_move_a_sale_to_the_counter(self):
        self._sell(self.walk_in, "P-4", inter=True)
        inv = Invoice.objects.get(invoice_number="P-4")
        r = self.client.post(reverse("invoice-update-line-items", args=[inv.id]),
                             {"invoice": {"place_of_supply": "22"}, "line_items": [self._line(False)]}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(self._heads("P-4"), (D("150"), D("150"), D("0")))
        self.assertEqual(Invoice.objects.get(pk=inv.pk).place_of_supply, "22")

    def test_an_edit_refuses_a_code_that_is_no_state(self):
        self._sell(self.walk_in, "P-5", pos="22")
        inv = Invoice.objects.get(invoice_number="P-5")
        r = self.client.post(reverse("invoice-update-line-items", args=[inv.id]),
                             {"invoice": {"place_of_supply": "99"}, "line_items": [self._line(False)]}, format="json")
        self.assertEqual(r.status_code, 400, r.data)

    def _gstr1(self):
        r = self.client.get(reverse("invoice-gstr1-portal-json"), {"business_id": self.business.id, "month": 7, "year": 2026})
        self.assertEqual(r.status_code, 200, r.data)
        return r.data["file"]

    def test_gstr1_files_a_counter_sale_as_a_local_b2cs_row(self):
        self._sell(self.walk_in, "P-6", pos="22")
        rows = self._gstr1()["b2cs"]
        self.assertEqual([(row["sply_ty"], row["pos"]) for row in rows], [("INTRA", "22")])

    def test_gstr1_files_a_big_sale_sent_to_another_state_in_b2cl(self):
        # Rs 2 lakh of silver sent to the walk-in's home State.
        self.assertEqual(self._sell(self.walk_in, "P-13", pos="32", inter=True, grams=2000).status_code, 201)
        file = self._gstr1()
        self.assertEqual([(row["pos"], [i["inum"] for i in row["inv"]]) for row in file["b2cl"]], [("32", ["P-13"])])
        self.assertEqual(file.get("b2cs", []), [])

    def test_gstr1_files_a_dealer_served_at_the_counter_with_the_shops_state(self):
        self._sell(self.dealer, "P-7", pos="22")
        self.assertEqual(self._heads("P-7"), (D("150"), D("150"), D("0")))
        inv = self._gstr1()["b2b"][0]["inv"][0]
        self.assertEqual(inv["pos"], "22")

    def test_the_shared_rule_names_the_dealers_place_as_the_sales(self):
        self._sell(self.dealer, "P-14", pos="22")
        inv = Invoice.objects.get(invoice_number="P-14")
        self.assertEqual(classify_b2c(self.business, inv), ("b2b", None, "22", False))

    def test_the_gstr_export_files_the_dealers_counter_sale_with_the_shops_state(self):
        self._sell(self.dealer, "P-12", pos="22")
        r = self.client.get(reverse("invoice-gstr-export"))
        self.assertEqual(r.status_code, 200)
        self.assertEqual([i["pos"] for row in r.data["gstr1"]["b2b"] for i in row["inv"] if i["inum"] == "P-12"], ["22"])

    def test_a_purchase_keeps_the_suppliers_state_against_the_firms(self):
        # The control is a sale's: for a purchase the supplier's State decides, as before.
        r = self.client.post(reverse("invoice-list"), {
            "business": self.business.id, "customer": self.dealer.id, "invoice_number": "BUY-1",
            "invoice_date": "2026-07-15", "type_of_invoice": INVOICE_TYPE_INWARD, "place_of_supply": "22",
            "line_items": [self._line(True)]}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(self._heads("BUY-1"), (D("0"), D("0"), D("300")))
        self.assertEqual(Invoice.objects.get(invoice_number="BUY-1").place_of_supply, "")

    def test_a_place_changed_alone_refiles_the_heads(self):
        # A header PATCH, the admin or undo can change the place by itself; the lines follow it, as they
        # follow a new buyer.
        self._sell(self.walk_in, "P-8", inter=True)
        inv = Invoice.objects.get(invoice_number="P-8")
        r = self.client.patch(reverse("invoice-detail", args=[inv.id]), {"place_of_supply": "22"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(self._heads("P-8"), (D("150"), D("150"), D("0")))
        self.assertEqual(Invoice.objects.get(pk=inv.pk).total_amount, D("10300"))

    def test_a_recorded_place_says_where_the_supply_goes_when_the_buyer_cannot(self):
        # Moved to a buyer of no known State, a sale that records its place is still re-filed by it.
        nowhere = Customer.objects.create(workspace_id=1, name="NO STATE")
        nowhere.businesses.add(self.business)
        self._sell(self.walk_in, "P-9", pos="08", inter=True)
        inv = Invoice.objects.get(invoice_number="P-9")
        LineItem.objects.filter(invoice=inv).update(cgst=D("150"), sgst=D("150"), igst=D("0"))
        r = self.client.patch(reverse("invoice-detail", args=[inv.id]), {"customer": nowhere.id}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(self._heads("P-9"), (D("0"), D("0"), D("300")))

    def test_a_place_against_a_firm_of_no_known_state_says_nothing(self):
        firm = SimpleNamespace(gst_number="", state_name="")
        sale = SimpleNamespace(type_of_invoice=INVOICE_TYPE_OUTWARD, place_of_supply="08", business=firm,
                               customer=self.dealer)
        self.assertFalse(supply_direction_known(sale))

    def _command(self, name):
        out = StringIO()
        call_command(name, stdout=out)
        return out.getvalue()

    def test_the_head_repair_leaves_a_counter_sale_as_it_is(self):
        self._sell(self.walk_in, "P-10", pos="22")
        self.assertIn("No mis-filed tax heads found.", self._command("fix_tax_heads"))

    def test_the_head_repair_lists_an_old_walk_in_sale_it_cant_settle_and_moves_nothing(self):
        # From before the place was recorded: CGST + SGST to a walk-in from another State is right at the counter
        # (B-05) and wrong if it was sent, and the bill doesn't say which. It's listed to check, never moved.
        old = Invoice.objects.create(workspace_id=1, business=self.business, customer=self.walk_in, invoice_number="P-30",
                                     invoice_date="2026-06-15", type_of_invoice=INVOICE_TYPE_OUTWARD, total_amount=D("10300"))
        LineItem.objects.create(workspace_id=1, invoice=old, customer=self.walk_in, product_name="Silver", hsn_code="711311",
                                gst_tax_rate=D("0.03"), quantity=D("100"), rate=D("100"), amount=D("10300"),
                                cgst=D("150"), sgst=D("150"), igst=D("0"), unit="gms")
        Invoice.objects.filter(pk=old.pk).update(place_of_supply="")
        out = StringIO()
        call_command("fix_tax_heads", "--apply", stdout=out)
        self.assertIn("can't tell", out.getvalue())
        self.assertIn("P-30", out.getvalue())
        self.assertEqual(self._heads("P-30"), (D("150"), D("150"), D("0")))

    def _old_local_heads(self, customer, number, pos=""):
        bill = Invoice.objects.create(workspace_id=1, business=self.business, customer=customer, invoice_number=number,
                                      invoice_date="2026-06-15", type_of_invoice=INVOICE_TYPE_OUTWARD, total_amount=D("10300"))
        LineItem.objects.create(workspace_id=1, invoice=bill, customer=customer, product_name="Silver", hsn_code="711311",
                                gst_tax_rate=D("0.03"), quantity=D("100"), rate=D("100"), amount=D("10300"),
                                cgst=D("150"), sgst=D("150"), igst=D("0"), unit="gms")
        Invoice.objects.filter(pk=bill.pk).update(place_of_supply=pos)

    def test_the_head_repair_still_moves_an_old_sale_to_a_dealer_from_another_state(self):
        # The command's own case: a registered buyer elsewhere, billed CGST + SGST by the old id bug.
        far = Customer.objects.create(workspace_id=1, name="KERALA DEALER", gst_number="32AAAAA0000A1Z5", state_name="KERALA")
        self._old_local_heads(far, "P-31")
        call_command("fix_tax_heads", "--apply", stdout=StringIO())
        self.assertEqual(self._heads("P-31"), (D("0"), D("0"), D("300")))

    def test_the_head_repair_marks_a_filed_month_and_leaves_it_unless_asked(self):
        # A filed month's heads moved on --apply with no word: a GSTIN corrected after filing reaches the bill's copy
        # through 0044, and the bill page sends the shop to this repair (review of PR 1, I1).
        far = Customer.objects.create(workspace_id=1, name="KERALA DEALER", gst_number="32AAAAA0000A1Z5", state_name="KERALA")
        self._old_local_heads(far, "P-50")
        FiledPeriod.objects.create(business=self.business, year=2026, month=6)
        self.assertIn("FILED", self._command("fix_tax_heads"))
        call_command("fix_tax_heads", "--apply", stdout=StringIO())
        self.assertEqual(self._heads("P-50"), (D("150"), D("150"), D("0")))
        call_command("fix_tax_heads", "--apply", "--include-filed", stdout=StringIO())
        self.assertEqual(self._heads("P-50"), (D("0"), D("0"), D("300")))

    def test_the_head_repair_names_the_state_on_the_bill(self):
        # It printed the customer record's State code while it decided by the bill's copy (review of PR 1, M4).
        far = Customer.objects.create(workspace_id=1, name="KERALA DEALER", gst_number="32AAAAA0000A1Z5", state_name="KERALA")
        self._old_local_heads(far, "P-51")
        Customer.objects.filter(pk=far.pk).update(gst_number="27AAAAA0000A1Z5")
        out = self._command("fix_tax_heads")
        self.assertIn("22→32", out)
        self.assertNotIn("22→27", out)

    def test_the_head_repair_moves_a_sale_its_place_says_was_sent(self):
        self._old_local_heads(self.walk_in, "P-32", pos="32")
        call_command("fix_tax_heads", "--apply", stdout=StringIO())
        self.assertEqual(self._heads("P-32"), (D("0"), D("0"), D("300")))

    def _edit_sending_no_place(self, number):
        # As a script edits: the stored line kept, no place of supply sent.
        inv = Invoice.objects.get(invoice_number=number)
        line = {**self._line(False), "stored_line_id": inv.lineitem_set.get().pk}
        r = self.client.post(reverse("invoice-update-line-items", args=[inv.id]),
                             {"invoice": {"payment_mode": "cash"}, "line_items": [line]}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        return Invoice.objects.get(pk=inv.pk).place_of_supply

    def test_an_edit_sending_no_place_keeps_an_old_walk_in_sales_heads(self):
        # The bill can't say where the goods went, but its heads say how it was billed: at the counter, as the form
        # reads them. Re-filed IGST by the buyer's State, an unrelated edit changed what the bill had filed (G2's N2).
        self._old_local_heads(self.walk_in, "P-40")
        self.assertEqual(self._edit_sending_no_place("P-40"), "22")
        self.assertEqual(self._heads("P-40"), (D("150"), D("150"), D("0")))

    def test_an_edit_sending_no_place_still_refiles_an_old_sale_to_a_dealer_elsewhere(self):
        # The repair's own case, which it moves: the edit files it as the repair would.
        far = Customer.objects.create(workspace_id=1, name="KERALA DEALER", gst_number="32AAAAA0000A1Z5", state_name="KERALA")
        far.businesses.add(self.business)
        self._old_local_heads(far, "P-41")
        self.assertEqual(self._edit_sending_no_place("P-41"), "")
        self.assertEqual(self._heads("P-41"), (D("0"), D("0"), D("300")))

    def test_the_placeholder_report_goes_by_the_place(self):
        na = Customer.objects.create(workspace_id=1, name="KERALA NA", gst_number="NA", state_name="KERALA")
        na.businesses.add(self.business)
        self.assertEqual(self._sell(na, "P-11", pos="22").status_code, 201)
        out = self._command("fix_placeholder_gstins")
        self.assertIn("KERALA NA", out)
        self.assertNotIn("under the other head", out)

    def test_a_patch_refuses_a_code_that_is_no_state(self):
        self._sell(self.walk_in, "P-15", pos="22")
        inv = Invoice.objects.get(invoice_number="P-15")
        r = self.client.patch(reverse("invoice-detail", args=[inv.id]), {"place_of_supply": "99"}, format="json")
        self.assertEqual(r.status_code, 400, r.data)

    def test_the_list_carries_the_place_so_a_duplicate_keeps_it(self):
        self._sell(self.walk_in, "P-16", pos="32", inter=True)
        r = self.client.get(reverse("invoice-list"), {"invoice_number": "P-16"})
        self.assertEqual([row["place_of_supply"] for row in r.data["results"]], ["32"])

    def test_a_type_changed_alone_refiles_the_heads_and_a_purchase_keeps_no_place(self):
        # A counter sale to a Rajasthan dealer, made a purchase from them: the dealer's State against the firm's.
        self._sell(self.dealer, "P-17", pos="22")
        inv = Invoice.objects.get(invoice_number="P-17")
        r = self.client.patch(reverse("invoice-detail", args=[inv.id]), {"type_of_invoice": INVOICE_TYPE_INWARD},
                              format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(self._heads("P-17"), (D("0"), D("0"), D("300")))
        self.assertEqual(Invoice.objects.get(pk=inv.pk).place_of_supply, "")

    def test_reverting_to_an_earlier_version_refiles_the_heads(self):
        # The admin's history Revert saves a version built without a load.
        self._sell(self.walk_in, "P-18", pos="22")
        inv = Invoice.objects.get(invoice_number="P-18")
        self.client.patch(reverse("invoice-detail", args=[inv.id]), {"place_of_supply": "32"}, format="json")
        self.assertEqual(self._heads("P-18"), (D("0"), D("0"), D("300")))
        first = inv.history.order_by("history_date").first().instance
        self.assertEqual(first.place_of_supply, "22")
        first.save()
        self.assertEqual(self._heads("P-18"), (D("150"), D("150"), D("0")))

    def test_the_gstr_export_files_a_counter_sale_as_a_local_b2cs_row(self):
        self._sell(self.walk_in, "P-19", pos="22")
        rows = self.client.get(reverse("invoice-gstr-export")).data["gstr1"]["b2cs"]
        self.assertIn(("INTRA", "22"), [(row["sply_ty"], row["pos"]) for row in rows])
        self.assertNotIn("32", [row["pos"] for row in rows])

    def test_b2cl_starts_above_one_lakh_for_a_sale_sent_out_of_state(self):
        def sale(total):
            # The rule reads the party as on the bill (B-27).
            return SimpleNamespace(customer=self.walk_in, party=self.walk_in, total_amount=D(total),
                                   type_of_invoice=INVOICE_TYPE_OUTWARD, place_of_supply="32", business=self.business)
        self.assertEqual(classify_b2c(self.business, sale("100000")), ("b2cs", True, "32", False))
        self.assertEqual(classify_b2c(self.business, sale("100000.01")), ("b2cl", True, "32", False))


class ImportedSalePlaceTest(BaseAPITestCase):
    """A sale imported without a place takes the one its own heads give (review of B-05).

    The bill as issued is what the returns must match: CGST + SGST was charged
    in the shop's State, IGST in the buyer's. The imports booked every sale to
    an out-of-state walk-in IGST, whatever the bill said.
    """

    def setUp(self):
        super().setUp()
        self.business.state_name = "CHHATTISGARH"
        self.business.save(update_fields=["state_name"])
        self.walk_in = Customer.objects.create(workspace_id=1, name="KERALA WALK-IN", state_name="KERALA")
        self.walk_in.businesses.add(self.business)

    def _ai(self, number, cgst, sgst, igst):
        r = self.client.post(reverse("ai-invoice-create"), {
            "business_id": self.business.id, "type_of_invoice": "outward",
            "invoice_data": {
                "customer_name": "KERALA WALK-IN", "invoice_number": number, "invoice_date": "2026-07-15",
                "cgst_total": cgst, "sgst_total": sgst, "igst_total": igst,
                "line_items": [{"product_name": "Silver", "hsn_code": "711311", "quantity": 100, "rate": 100,
                                "gst_tax_rate": 0.03}]}}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        return Invoice.objects.get(id=r.data["invoice_id"])

    def _heads(self, inv):
        li = inv.lineitem_set.get()
        return li.cgst, li.sgst, li.igst

    def test_ai_import_keeps_a_counter_sales_cgst_and_sgst(self):
        inv = self._ai("AI-P-1", 150, 150, 0)
        self.assertEqual(self._heads(inv), (D("150"), D("150"), D("0")))
        self.assertEqual(inv.place_of_supply, "22")

    def test_ai_import_keeps_igst_for_goods_sent_to_the_buyers_state(self):
        inv = self._ai("AI-P-2", 0, 0, 300)
        self.assertEqual(self._heads(inv), (D("0"), D("0"), D("300")))
        self.assertEqual(inv.place_of_supply, "32")

    def test_ai_import_of_a_bill_with_no_heads_is_a_counter_sale(self):
        # No heads read and no Place of Supply printed: an unregistered buyer was handed the goods in the shop's
        # State, as the owner answered on 25 Oct; the walk-in's address made it IGST (review of P2-G2, M5).
        inv = self._ai("AI-P-3", None, None, None)
        self.assertEqual(self._heads(inv), (D("150"), D("150"), D("0")))
        self.assertEqual(inv.place_of_supply, "22")

    def _bulk(self, number, heads, **row):
        item = {"productName": "Silver", "hsn": "711311", "qty": 100, "rate": 100, "gstRate": 3, "amount": 10300, **heads}
        r = self.client.post(reverse("bulk-invoice-import"), {"business_id": self.business.id, "invoices": [{
            "invoiceNumber": number, "invoice_date": "2026-07-15", "customerName": "KERALA WALK-IN",
            "customerGST": "", "type": "OUTWARD", "total": 10300, "items": [item], **row}]}, format="json")
        return r

    def test_bulk_import_keeps_a_counter_sales_cgst_and_sgst(self):
        r = self._bulk("BK-1", {"cgst": 150, "sgst": 150, "igst": 0})
        self.assertEqual(r.status_code, 201, r.data)
        inv = Invoice.objects.get(invoice_number="BK-1")
        self.assertEqual(self._heads(inv), (D("150"), D("150"), D("0")))
        self.assertEqual(inv.place_of_supply, "22")

    def test_a_restored_bill_keeps_its_place(self):
        r = self._bulk("BK-2", {"cgst": 0, "sgst": 0, "igst": 300}, placeOfSupply="32")
        self.assertEqual(r.status_code, 201, r.data)
        inv = Invoice.objects.get(invoice_number="BK-2")
        self.assertEqual(self._heads(inv), (D("0"), D("0"), D("300")))
        self.assertEqual(inv.place_of_supply, "32")

    def test_a_row_whose_place_is_no_state_is_refused(self):
        r = self._bulk("BK-3", {"cgst": 150, "sgst": 150, "igst": 0}, placeOfSupply="99")
        self.assertFalse(Invoice.objects.filter(invoice_number="BK-3").exists())
        self.assertIn("BK-3", str(r.data))

    def test_ai_import_reads_a_total_that_is_no_number_as_none(self):
        inv = self._ai("AI-P-4", "n/a", "n/a", 300)
        self.assertEqual(inv.place_of_supply, "32")

    def test_a_restored_bill_keeps_its_place_with_no_tax_to_show_it(self):
        r = self._bulk("BK-4", {"gstRate": 0, "amount": 10000}, placeOfSupply="32", total=10000)
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(Invoice.objects.get(invoice_number="BK-4").place_of_supply, "32")

    def test_a_restored_place_decides_the_heads_for_a_buyer_of_no_known_state(self):
        nowhere = Customer.objects.create(workspace_id=1, name="NO STATE WALK-IN")
        nowhere.businesses.add(self.business)
        r = self._bulk("BK-5", {"cgst": 0, "sgst": 0, "igst": 300}, placeOfSupply="22", customerName="NO STATE WALK-IN")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(self._heads(Invoice.objects.get(invoice_number="BK-5")), (D("150"), D("150"), D("0")))

    def test_a_bulk_imported_purchase_keeps_no_place(self):
        supplier = Customer.objects.create(workspace_id=1, name="LOCAL SUPPLIER", gst_number="22CCCCC0000C1Z5",
                                           state_name="CHHATTISGARH")
        supplier.businesses.add(self.business)
        r = self._bulk("BK-6", {"cgst": 150, "sgst": 150, "igst": 0}, type="INWARD", customerName="LOCAL SUPPLIER",
                       customerGST="22CCCCC0000C1Z5")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(Invoice.objects.get(invoice_number="BK-6").place_of_supply, "")

    # A sale row with neither a place nor heads is supplied where the goods were handed over, as AI import and the
    # bill form take it (tax_rules.default_place_of_supply; the owner's answer of 25 Oct, IGST Act s.10(1)(a)): a
    # Kerala walk-in at this Chhattisgarh shop was booked IGST by its address (P2-G4 review, M-7).

    def test_a_walk_in_from_another_state_with_no_heads_is_a_counter_sale(self):
        # On file as "URP" or "NA" is no GSTIN either: read as one, the walk-in was supplied in Kerala, IGST at 32
        # (re-review 3 of P2-G3a, M-a).
        for number, gstin in (("BK-7", ""), ("BK-7-URP", "URP"), ("BK-7-NA", "NA")):
            with self.subTest(gst_number=gstin):
                Customer.objects.filter(pk=self.walk_in.pk).update(gst_number=gstin)
                r = self._bulk(number, {})
                self.assertEqual(r.status_code, 201, r.data)
                inv = Invoice.objects.get(invoice_number=number)
                self.assertEqual((self._heads(inv), inv.place_of_supply), ((D("150"), D("150"), D("0")), "22"))

    def test_a_registered_buyer_from_another_state_with_no_heads_is_supplied_in_theirs(self):
        dealer = Customer.objects.create(workspace_id=1, name="KERALA DEALER", gst_number="32AAAAA0000A1Z5",
                                         state_name="KERALA")
        dealer.businesses.add(self.business)
        r = self._bulk("BK-8", {}, customerName="KERALA DEALER", customerGST="32AAAAA0000A1Z5")
        self.assertEqual(r.status_code, 201, r.data)
        inv = Invoice.objects.get(invoice_number="BK-8")
        self.assertEqual((self._heads(inv), inv.place_of_supply), ((D("0"), D("0"), D("300")), "32"))

    def test_a_backup_rows_own_place_is_kept_with_no_heads(self):
        r = self._bulk("BK-9", {}, placeOfSupply="32")
        self.assertEqual(r.status_code, 201, r.data)
        inv = Invoice.objects.get(invoice_number="BK-9")
        self.assertEqual((self._heads(inv), inv.place_of_supply), ((D("0"), D("0"), D("300")), "32"))


class PlaceFromHeadsTest(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.kerala = SimpleNamespace(gst_number="", state_name="KERALA")

    def test_a_bill_with_both_kinds_of_tax_or_none_gives_no_place(self):
        self.assertEqual(place_from_heads(self.business, self.kerala, D("150"), D("150"), D("300")), "")
        self.assertEqual(place_from_heads(self.business, self.kerala, D("0"), D("0"), D("0")), "")

    def test_igst_for_a_buyer_of_no_known_state_gives_no_place(self):
        nowhere = SimpleNamespace(gst_number="", state_name="")
        self.assertEqual(place_from_heads(self.business, nowhere, D("0"), D("0"), D("300")), "")
