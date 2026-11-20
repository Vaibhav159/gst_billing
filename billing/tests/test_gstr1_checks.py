"""What the GSTR-1 portal file left out, and what to check before uploading it (C-04, C-19, C-41, C-33).

The file's meta listed these as text that only reached the browser's console,
behind a toast saying "check the data-quality banner"; the GST page had no
banner. Each is now an issue naming its bill or customer, for the GSTR-1 tab
to list with a link. Some were never checked at all: HSN codes of the wrong
length, State names the app doesn't know, a counter sale to a dealer from
another State, invoice numbers longer than the portal takes.
"""

from decimal import Decimal as D

from django.test import SimpleTestCase
from django.urls import reverse

from billing.models import Customer, Invoice, LineItem
from billing.tax_rules import hsn_problem
from billing.tests.test_base import BaseAPITestCase


class PortalIssuesTest(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        # The firm's GSTIN says Chhattisgarh (22).
        self.business.state_name = "CHHATTISGARH"
        self.business.save(update_fields=["state_name"])
        self.walk_in = self._party("WALK-IN LOCAL", state_name="CHHATTISGARH")

    def _party(self, name, **fields):
        party = Customer.objects.create(workspace_id=1, name=name, **fields)
        party.businesses.add(self.business)
        return party

    def _sale(self, number, customer=None, hsn="711311", lines=True, place="", cgst="150", sgst="150", igst="0"):
        customer = customer or self.walk_in
        inv = Invoice.objects.create(
            workspace_id=1, business=self.business, customer=customer, invoice_number=number,
            invoice_date="2026-07-15", type_of_invoice="outward", total_amount=D("10300"), place_of_supply=place)
        if lines:
            LineItem.objects.create(
                workspace_id=1, customer=customer, invoice=inv, product_name="Silver Chain", hsn_code=hsn,
                gst_tax_rate=D("0.03"), quantity=D("100"), rate=D("100"), unit="gms", amount=D("10300"),
                cgst=D(cgst), sgst=D(sgst), igst=D(igst))
        return inv

    def _issues(self):
        r = self.client.get(reverse("invoice-gstr1-portal-json"),
                            {"business_id": self.business.id, "month": 7, "year": 2026})
        self.assertEqual(r.status_code, 200, r.data)
        return r.data["meta"]["issues"]

    def _one(self, issues, **match):
        found = [i for i in issues if all(i.get(k) == v for k, v in match.items())]
        self.assertEqual(len(found), 1, issues)
        return found[0]

    def test_a_bill_left_out_names_itself(self):
        inv = self._sale("P-EMPTY", lines=False)
        issue = self._one(self._issues(), invoice_id=inv.id)
        self.assertEqual((issue["level"], issue["title"], issue["link"]), ("skipped", "P-EMPTY", "bill"))
        self.assertIn("no items", issue["detail"])
        self.assertEqual(issue["date"], "2026-07-15")

    def test_a_gstin_typo_points_at_the_customer(self):
        # 14 characters, on file from before the API refused typos.
        typo = self._party("SHREE TRADERS", gst_number="22AABCS1429B1Z", state_name="CHHATTISGARH")
        self._sale("P-61", customer=typo)
        issue = self._one(self._issues(), customer_id=typo.id)
        self.assertEqual((issue["level"], issue["title"], issue["link"]), ("check", "P-61", "customer"))
        self.assertIn("22AABCS1429B1Z", issue["detail"])

    def test_a_line_with_no_hsn_points_at_its_bill(self):
        inv = self._sale("P-64", hsn="")
        issue = self._one(self._issues(), invoice_id=inv.id)
        self.assertEqual((issue["level"], issue["link"]), ("check", "bill"))
        self.assertIn("Silver Chain", issue["detail"])

    def test_an_hsn_of_the_wrong_length_is_named(self):
        # C-19: "71131" and "71" went into the file unremarked.
        for number, code in (("P-5", "71131"), ("P-2", "71")):
            inv = self._sale(number, hsn=code)
            issue = self._one(self._issues(), invoice_id=inv.id)
            self.assertIn(code, issue["detail"])
            self.assertIn("4, 6 or 8 digits", issue["detail"])

    def test_a_good_hsn_is_left_alone(self):
        for number, code in (("P-4", "7113"), ("P-6", "711311"), ("P-8", "71131910")):
            self._sale(number, hsn=code)
        self.assertEqual(self._issues(), [])

    def test_a_state_the_app_doesnt_know_is_named(self):
        # C-41: a State an import gave that the app can't read was filed as a local sale in silence. ("ORISSA", the
        # finding's own, is read as Odisha since the audit rerun's NEW 10.)
        stranger = self._party("CUTTACK BUYER", state_name="KALINGA")
        self._sale("P-41", customer=stranger)
        issue = self._one(self._issues(), customer_id=stranger.id)
        self.assertEqual(issue["link"], "customer")
        self.assertIn("KALINGA", issue["detail"])

    def test_a_walk_in_of_no_state_is_left_alone(self):
        # Most walk-ins have no State on file: only a name the app can't read is said.
        self._sale("P-42", customer=self._party("NAMELESS WALK-IN"))
        self.assertEqual(self._issues(), [])

    def test_a_counter_sale_to_a_dealer_from_another_state_is_named(self):
        # Review of B-05: CGST + SGST charged here can't be claimed by a dealer registered in Rajasthan.
        dealer = self._party("JAIPUR DEALER", gst_number="08DDDDD0000D1Z5", state_name="RAJASTHAN")
        inv = self._sale("P-77", customer=dealer, place="22")
        issue = self._one(self._issues(), invoice_id=inv.id)
        self.assertIn("can't claim", issue["detail"])

    def test_a_dealer_served_where_they_are_registered_is_left_alone(self):
        dealer = self._party("RAIPUR DEALER", gst_number="22CCCCC0000C1Z5", state_name="CHHATTISGARH")
        self._sale("P-78", customer=dealer, place="22")
        self.assertEqual(self._issues(), [])

    def test_a_number_longer_than_the_portal_takes_is_named(self):
        # CGST Rule 46(b): up to 16 characters.
        inv = self._sale("KGH/2026-27/01234")
        issue = self._one(self._issues(), invoice_id=inv.id)
        self.assertIn("16", issue["detail"])

    def test_a_number_of_16_characters_is_left_alone(self):
        self._sale("KGH/2026-27/0123")
        self.assertEqual(self._issues(), [])

    def test_a_number_with_a_character_the_portal_refuses_is_named(self):
        # Rule 46(b) allows letters, digits, "-" and "/" only (review of C-04).
        for number, said in (("INV 12", "a space"), ("INV#13", '"#"')):
            inv = self._sale(number)
            issue = self._one(self._issues(), invoice_id=inv.id)
            self.assertIn(said, issue["detail"])
            self.assertIn('letters, digits, "-" and "/"', issue["detail"])

    def test_a_b2cl_sale_with_cgst_and_sgst_is_named(self):
        # B2CL files IGST only: CGST + SGST on an inter-state sale over Rs 1 lakh dropped out in silence.
        far = self._party("JAIPUR WALK-IN", state_name="RAJASTHAN")
        inv = Invoice.objects.create(
            workspace_id=1, business=self.business, customer=far, invoice_number="B-1", invoice_date="2026-07-15",
            type_of_invoice="outward", total_amount=D("154500"))
        for igst, cgst in (("2250", "0"), ("0", "1125")):
            LineItem.objects.create(
                workspace_id=1, customer=far, invoice=inv, product_name="Gold Chain", hsn_code="711311",
                gst_tax_rate=D("0.03"), quantity=D("75000"), rate=D("1"), unit="gms", amount=D("77250"),
                cgst=D(cgst), sgst=D(cgst), igst=D(igst))
        issue = self._one(self._issues(), invoice_id=inv.id)
        self.assertIn("CGST/SGST", issue["detail"])
        self.assertIn("B2CL", issue["detail"])
        self.assertIn("set its place of supply on the bill", issue["detail"])

    # A walk-in from another State with no place of supply recorded: CGST + SGST is right for a counter sale and wrong
    # for goods sent there. fix_tax_heads lists it and moves nothing, so the check says to set the place on the bill
    # (review of G8, M7); a sale whose place says it was sent is still for the repair.
    def test_a_walk_in_sale_from_another_state_asks_for_its_place_of_supply(self):
        inv = self._sale("W-1", customer=self._party("JAIPUR WALK-IN", state_name="RAJASTHAN"))
        detail = self._one(self._issues(), invoice_id=inv.id)["detail"]
        self.assertIn("set its place of supply on the bill", detail)
        self.assertNotIn("fix_tax_heads", detail)

    def test_a_sale_sent_to_another_state_with_cgst_and_sgst_is_for_the_repair(self):
        inv = self._sale("W-2", customer=self._party("JAIPUR WALK-IN", state_name="RAJASTHAN"), place="08")
        self.assertIn("run fix_tax_heads", self._one(self._issues(), invoice_id=inv.id)["detail"])

    # A B2B row whose heads contradict its place of supply: the portal refuses CGST/SGST on an inter-state row and IGST
    # on a local one, while the tab said there was nothing to check. A walk-in whose GSTIN is filled in later takes an
    # open month's bills with it (review of PR 1, I3).
    def test_a_dealer_elsewhere_billed_cgst_and_sgst_is_named(self):
        inv = self._sale("D-1", customer=self._party("PUNE DEALER", gst_number="27AAAAA0000A1Z5", state_name="MAHARASHTRA"))
        # Both remedies: the dealer may have bought at the counter, where CGST + SGST is right (re-review of PR 1).
        self.assertIn("an inter-state sale to a registered dealer carries CGST/SGST. If the goods were sent to them, "
                      "run fix_tax_heads; if they bought at the counter, set its place of supply on the bill to the "
                      "firm's State", self._one(self._issues(), invoice_id=inv.id)["detail"])

    def test_a_local_dealer_billed_igst_is_named(self):
        inv = self._sale("D-2", customer=self._party("RAIPUR DEALER", gst_number="22BBBBB0000B1Z5", state_name="CHHATTISGARH"),
                         cgst="0", sgst="0", igst="300")
        self.assertIn("a local sale to a registered dealer carries IGST. If they bought at the counter, run "
                      "fix_tax_heads; if the goods were sent to another State, set that State as its place of supply "
                      "on the bill", self._one(self._issues(), invoice_id=inv.id)["detail"])

    def test_a_dealer_elsewhere_billed_igst_is_not_named(self):
        inv = self._sale("D-3", customer=self._party("PUNE DEALER", gst_number="27AAAAA0000A1Z5", state_name="MAHARASHTRA"),
                         cgst="0", sgst="0", igst="300")
        self.assertEqual([i for i in self._issues() if i.get("invoice_id") == inv.id], [])

    def test_a_bill_is_named_once_for_one_problem(self):
        inv = self._sale("H-1", hsn="71131")
        LineItem.objects.create(
            workspace_id=1, customer=self.walk_in, invoice=inv, product_name="Silver Chain", hsn_code="71131",
            gst_tax_rate=D("0.03"), quantity=D("100"), rate=D("100"), unit="gms", amount=D("10300"),
            cgst=D("150"), sgst=D("150"), igst=D("0"))
        self.assertEqual(len([i for i in self._issues() if i["invoice_id"] == inv.id]), 1)

    def test_a_bill_with_no_number_gives_its_amount(self):
        # The only way to tell two such bills apart.
        inv, numbered = self._sale("", lines=False), self._sale("P-9", lines=False)
        issues = self._issues()
        self.assertEqual(self._one(issues, invoice_id=inv.id)["amount"], "10300.00")
        self.assertIsNone(self._one(issues, invoice_id=numbered.id)["amount"])

    def test_the_file_gives_its_taxable_value_by_table(self):
        # The tab sets the file's own figures against the books (review of C-03).
        dealer = self._party("RAIPUR DEALER", gst_number="22CCCCC0000C1Z5", state_name="CHHATTISGARH")
        far = self._party("JAIPUR WALK-IN", state_name="RAJASTHAN")
        self._sale("S-1", customer=dealer)
        self._sale("S-2")
        big = Invoice.objects.create(
            workspace_id=1, business=self.business, customer=far, invoice_number="S-3", invoice_date="2026-07-15",
            type_of_invoice="outward", total_amount=D("154500"))
        LineItem.objects.create(
            workspace_id=1, customer=far, invoice=big, product_name="Gold Chain", hsn_code="711311",
            gst_tax_rate=D("0.03"), quantity=D("150000"), rate=D("1"), unit="gms", amount=D("154500"),
            cgst=D("0"), sgst=D("0"), igst=D("4500"))
        self._sale("", lines=True)  # left out: no number
        meta = self.client.get(reverse("invoice-gstr1-portal-json"),
                               {"business_id": self.business.id, "month": 7, "year": 2026}).data["meta"]
        self.assertEqual(meta["taxable_by_table"], {"b2b": 10000.0, "b2cl": 150000.0, "b2cs": 10000.0,
                                                 "cdnr": 0, "cdnur": 0})  # no credit notes (C-30)
        self.assertEqual(meta["taxable_total"], 170000.0)
        self.assertEqual(meta["rows"], 3)

    def test_the_files_b2cs_value_is_its_rows_as_filed(self):
        # Each row to the paisa: 74,153.834 and 74,244.984 file as 74,153.83 and 74,244.98.
        far = self._party("JAIPUR WALK-IN", state_name="RAJASTHAN")
        # Each line's amount as the app stores it: the taxable to the paisa, and its tax.
        for number, customer, grams, rate, heads, amount in (
            ("R-1", self.walk_in, "10.238", "7243", ("1112.31", "1112.30", "0"), "76378.44"),
            ("R-2", far, "10.252", "7242", ("0", "0", "2227.35"), "76472.33"),
        ):
            inv = Invoice.objects.create(
                workspace_id=1, business=self.business, customer=customer, invoice_number=number,
                invoice_date="2026-07-15", type_of_invoice="outward", total_amount=D(amount))
            LineItem.objects.create(
                workspace_id=1, customer=customer, invoice=inv, product_name="Gold Chain", hsn_code="711311",
                gst_tax_rate=D("0.03"), quantity=D(grams), rate=D(rate), unit="gms", amount=D(amount),
                cgst=D(heads[0]), sgst=D(heads[1]), igst=D(heads[2]))
        meta = self.client.get(reverse("invoice-gstr1-portal-json"),
                               {"business_id": self.business.id, "month": 7, "year": 2026}).data["meta"]
        self.assertEqual(meta["taxable_by_table"]["b2cs"], 148398.81)

    def test_the_export_links_each_b2cl_sale_by_its_id(self):
        far = self._party("JAIPUR WALK-IN", state_name="RAJASTHAN")
        big = Invoice.objects.create(
            workspace_id=1, business=self.business, customer=far, invoice_number="51", invoice_date="2026-07-15",
            type_of_invoice="outward", total_amount=D("154500"))
        LineItem.objects.create(
            workspace_id=1, customer=far, invoice=big, product_name="Gold Chain", hsn_code="711311",
            gst_tax_rate=D("0.03"), quantity=D("150000"), rate=D("1"), unit="gms", amount=D("154500"),
            cgst=D("0"), sgst=D("0"), igst=D("4500"))
        r = self.client.get(reverse("invoice-gstr-export"),
                            {"business_id": self.business.id, "start_date": "2026-07-01", "end_date": "2026-07-31"})
        self.assertEqual([v["id"] for e in r.data["gstr1"]["b2cl"] for v in e["inv"]], [big.id])

    def test_a_gap_in_the_numbers_points_at_the_months_bills(self):
        self._sale("40")
        self._sale("95")
        issue = self._one(self._issues(), link="bills")
        self.assertEqual((issue["level"], issue["title"], issue["invoice_id"]), ("check", "Table 13", None))
        self.assertIn("leave 54 unused", issue["detail"])

    def test_the_text_lists_stay_for_other_readers(self):
        self._sale("P-EMPTY", lines=False)
        self._sale("P-64", hsn="")
        meta = self.client.get(reverse("invoice-gstr1-portal-json"),
                               {"business_id": self.business.id, "month": 7, "year": 2026}).data["meta"]
        self.assertEqual(len(meta["skipped"]), 1)
        self.assertEqual(len(meta["warnings"]), 1)


class DataQualityTest(BaseAPITestCase):
    def _bill(self, number, kind, customer, hsn="711311"):
        inv = Invoice.objects.create(
            workspace_id=1, business=self.business, customer=customer, invoice_number=number,
            invoice_date="2026-07-15", type_of_invoice=kind, total_amount=D("10300"))
        LineItem.objects.create(
            workspace_id=1, customer=customer, invoice=inv, product_name="Silver", hsn_code=hsn,
            gst_tax_rate=D("0.03"), quantity=D("100"), rate=D("100"), unit="gms", amount=D("10300"),
            cgst=D("150"), sgst=D("150"), igst=D("0"))
        return inv

    def _quality(self):
        return self.client.get(reverse("invoice-data-quality")).data

    def test_two_suppliers_bill_1_are_no_duplicate(self):
        # C-33: two suppliers may both number a bill "1".
        other = Customer.objects.create(workspace_id=1, name="OTHER SUPPLIER", gst_number="22EEEEE0000E1Z5")
        self._bill("1", "inward", self.customer)
        self._bill("1", "inward", other)
        self.assertEqual(self._quality()["duplicate_invoice_groups"], 0)
        listed = self.client.get(reverse("invoice-list"), {"dups": "1"}).data["results"]
        self.assertEqual(listed, [])

    def test_two_suppliers_with_no_gstin_are_two_suppliers(self):
        a = Customer.objects.create(workspace_id=1, name="LOCAL KARIGAR")
        b = Customer.objects.create(workspace_id=1, name="OTHER KARIGAR")
        self._bill("1", "inward", a)
        self._bill("1", "inward", b)
        self.assertEqual(self._quality()["duplicate_invoice_groups"], 0)
        self.assertEqual(self.client.get(reverse("invoice-list"), {"dups": "1"}).data["results"], [])

    def test_one_gstin_on_two_records_is_one_supplier(self):
        # Two import paths can make two records for one registration (review of C-33).
        a = Customer.objects.create(workspace_id=1, name="SHREE GEMS", gst_number="22EEEEE0000E1Z5")
        b = Customer.objects.create(workspace_id=1, name="SHREE GEMS RAIPUR", gst_number=" 22eeeee0000e1z5 ")
        self._bill("1", "inward", a)
        self._bill("1", "inward", b)
        self.assertEqual(self._quality()["duplicate_invoice_groups"], 1)
        self.assertEqual(len(self.client.get(reverse("invoice-list"), {"dups": "1"}).data["results"]), 2)

    def test_one_suppliers_bill_1_twice_is_a_duplicate(self):
        self._bill("1", "inward", self.customer)
        self._bill("1", "inward", self.customer)
        self.assertEqual(self._quality()["duplicate_invoice_groups"], 1)
        self.assertEqual(len(self.client.get(reverse("invoice-list"), {"dups": "1"}).data["results"]), 2)

    def test_hsn_codes_of_the_wrong_length_are_counted_and_listed(self):
        # C-19.
        bad = self._bill("S-2", "outward", self.customer, hsn="71131")
        self._bill("S-3", "outward", self.customer, hsn="7113")
        data = self._quality()
        self.assertEqual(data["line_items_bad_hsn"], 1)
        self.assertTrue(data["has_issues"])
        listed = self.client.get(reverse("invoice-list"), {"bad_hsn": "1"}).data["results"]
        self.assertEqual([row["id"] for row in listed], [bad.id])

    def test_a_purchases_hsn_is_the_suppliers_and_isnt_counted(self):
        # GSTR-1's HSN summary is of sales; a supplier's 5-digit code blocks no filing of ours.
        self._bill("SUP-5", "inward", self.customer, hsn="71131")
        data = self._quality()
        self.assertEqual(data["line_items_bad_hsn"], 0)
        self.assertEqual(self.client.get(reverse("invoice-list"), {"bad_hsn": "1"}).data["results"], [])


class HsnProblemTest(SimpleTestCase):
    def test_only_the_digits_0_to_9_count(self):
        # As the data-quality count's [0-9]: str.isdigit() also takes "٧١١٣" and "²".
        for code in ("\u0667\u0661\u0661\u0663", "7113\u00b2\u00b2"):
            self.assertIn("4, 6 or 8 digits", hsn_problem(code), code)
        self.assertEqual(hsn_problem(" 7113 "), "")
