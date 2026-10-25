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
        # C-41: "ORISSA" from an import was filed as a local sale in silence.
        stranger = self._party("CUTTACK BUYER", state_name="ORISSA")
        self._sale("P-41", customer=stranger)
        issue = self._one(self._issues(), customer_id=stranger.id)
        self.assertEqual(issue["link"], "customer")
        self.assertIn("ORISSA", issue["detail"])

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
