"""A bill keeps its party's name, address, GSTIN and State (B-27, C-23, C-02).

Reprints, the returns and reconciliation read the customer as it is today: a
buyer moved to Gujarat reprinted an old Rajasthan bill with Gujarat on it, and
a filed, locked month's GSTR-1 changed when its buyer's GSTIN was blanked. Each
bill now keeps its own copy, made with it. An edit to the customer still
reaches the bills of months not filed and locked, so a GSTIN typo fixed reaches
the next portal file; a filed month keeps what it was filed with.

A customer's or firm's edit also drops cacheops' cached bill queries: their
joins aren't invalidated by it, and the portal file served the old GSTIN for
up to an hour (C-02).
"""

import importlib
from decimal import Decimal as D
from unittest import mock

from django.apps import apps as django_apps
from django.urls import reverse

from billing.models import Business, Customer, FiledPeriod, Invoice, LineItem
from billing.tests.test_base import BaseAPITestCase

PARTY = ("party_name", "party_address", "party_gstin", "party_state")


def party(invoice):
    invoice.refresh_from_db()
    return tuple(getattr(invoice, field) for field in PARTY)


class PartyBase(BaseAPITestCase):
    # The base firm and customer: Test Business and Test Customer, both in Maharashtra (27 in the GSTIN would be
    # Maharashtra's code; the base's 22 is kept as it is).
    ORIGINAL = ("Test Customer", "456 Test Avenue", "22BBBBB0000B1Z5", "MAHARASHTRA")

    def _bill(self, number="P-1", day="2026-07-15", customer=None, business=None, kind="outward", lines=True):
        customer = customer or self.customer
        inv = Invoice.objects.create(
            workspace_id=1, business=business or self.business, customer=customer, invoice_number=number,
            invoice_date=day, type_of_invoice=kind, total_amount=D("10300"))
        if lines:
            LineItem.objects.create(
                workspace_id=1, customer=customer, invoice=inv, product_name="Silver Chain", hsn_code="711311",
                gst_tax_rate=D("0.03"), quantity=D("100"), rate=D("100"), unit="gms", amount=D("10300"),
                cgst=D("150"), sgst=D("150"), igst=D("0"))
        return inv

    def _file(self, year, month, business=None):
        return FiledPeriod.objects.create(business=business or self.business, year=year, month=month)


class CacheDropTest(PartyBase):
    """C-02: cacheops doesn't see a customer's or firm's edit through a bill query's join."""

    def test_a_new_customer_or_firm_drops_nothing(self):
        # No bill names them yet: an import that adds many leaves the cache be.
        with mock.patch("billing.signals.invalidate") as drop:
            Customer.objects.create(name="NEW BUYER")
            Business.objects.create(name="New Firm", gst_number="22EEEEE0000E1Z5", state_name="MAHARASHTRA")
        drop.assert_not_called()

    def test_a_customer_edit_drops_the_cached_bills(self):
        with mock.patch("billing.signals.invalidate") as drop:
            self.customer.gst_number = "22BBBBB0000B1Z6"
            self.customer.save()
        drop.assert_any_call(Invoice, LineItem)

    def test_a_firm_edit_drops_the_cached_bills(self):
        with mock.patch("billing.signals.invalidate") as drop:
            self.business.state_name = "GUJARAT"
            self.business.save()
        drop.assert_any_call(Invoice, LineItem)


class PartyCopyTest(PartyBase):
    def test_a_new_bill_keeps_its_partys_details(self):
        self.assertEqual(party(self._bill()), self.ORIGINAL)

    def test_a_party_with_none_on_file_leaves_blanks(self):
        walk_in = Customer.objects.create(name="WALK-IN")
        self.assertEqual(party(self._bill(customer=walk_in)), ("WALK-IN", "", "", ""))

    def test_a_bill_moved_to_another_party_takes_its_details(self):
        other = Customer.objects.create(name="OTHER BUYER", address="Pune", gst_number="27CCCCC0000C1Z5", state_name="MAHARASHTRA")
        inv = self._bill()
        inv.customer = other
        inv.save()
        self.assertEqual(party(inv), ("OTHER BUYER", "Pune", "27CCCCC0000C1Z5", "MAHARASHTRA"))

    def test_a_move_saved_by_its_fields_takes_the_details_too(self):
        other = Customer.objects.create(name="OTHER BUYER", gst_number="27CCCCC0000C1Z5", state_name="MAHARASHTRA")
        inv = self._bill()
        inv.customer = other
        inv.save(update_fields=["customer", "updated_at"])
        self.assertEqual(party(inv), ("OTHER BUYER", "", "27CCCCC0000C1Z5", "MAHARASHTRA"))

    def test_saving_a_bill_again_keeps_its_copy(self):
        # A repair command saves bills of filed months too: it mustn't refile them with today's record.
        inv = self._bill()
        Customer.objects.filter(pk=self.customer.pk).update(gst_number="")
        inv.refresh_from_db()
        inv.save()
        self.assertEqual(party(inv), self.ORIGINAL)

    def test_the_migration_fills_the_bills_made_before_it(self):
        inv = self._bill()
        walk_in = self._bill("P-2", customer=Customer.objects.create(name="WALK-IN"))
        Invoice.objects.update(party_name="x", party_address="x", party_gstin="x", party_state="x")
        importlib.import_module("billing.migrations.0044_invoice_party").fill_party(django_apps, None)
        self.assertEqual(party(inv), self.ORIGINAL)
        # A customer with none on file leaves blanks, not NULLs the column refuses.
        self.assertEqual(party(walk_in), ("WALK-IN", "", "", ""))

    def test_the_bill_list_gives_its_copy_too(self):
        # Exports and prints read the list.
        inv = self._bill()
        Customer.objects.filter(pk=self.customer.pk).update(address="Somewhere else")
        row = next(r for r in self.client.get(reverse("invoice-list")).data["results"] if r["id"] == inv.pk)
        self.assertEqual(tuple(row[field] for field in PARTY), self.ORIGINAL)

    def test_the_bill_api_gives_its_copy(self):
        inv = self._bill()
        Customer.objects.filter(pk=self.customer.pk).update(address="Somewhere else")
        data = self.client.get(reverse("invoice-detail", args=[inv.pk])).data
        self.assertEqual(tuple(data[field] for field in PARTY), self.ORIGINAL)


class PartyEditTest(PartyBase):
    def test_a_fix_reaches_the_bills_of_months_not_filed(self):
        inv = self._bill()
        self.customer.gst_number = "22BBBBB0000B1Z6"
        self.customer.address = "12 New Road"
        self.customer.save()
        self.assertEqual(party(inv), ("Test Customer", "12 New Road", "22BBBBB0000B1Z6", "MAHARASHTRA"))

    def test_a_filed_month_keeps_what_it_was_filed_with(self):
        march, april = self._bill("P-3", "2026-03-10"), self._bill("P-4", "2026-04-10")
        self._file(2026, 3)
        self.customer.gst_number = ""
        self.customer.state_name = "GUJARAT"
        self.customer.save()
        self.assertEqual(party(march), self.ORIGINAL)
        self.assertEqual(party(april), ("Test Customer", "456 Test Avenue", "", "GUJARAT"))

    def test_another_firms_filed_month_freezes_only_its_own_bills(self):
        other_firm = Business.objects.create(name="Other Firm", gst_number="22DDDDD0000D1Z5", state_name="MAHARASHTRA")
        mine, theirs = self._bill("P-5", "2026-03-10"), self._bill("P-6", "2026-03-10", business=other_firm)
        self._file(2026, 3, business=other_firm)
        self.customer.name = "Test Customer Renamed"
        self.customer.save()
        self.assertEqual(party(mine)[0], "Test Customer Renamed")
        self.assertEqual(party(theirs)[0], "Test Customer")

    def test_a_purchase_keeps_its_suppliers_details_the_same_way(self):
        bill = self._bill("SUP-1", "2026-03-10", kind="inward")
        self._file(2026, 3)
        self.customer.gst_number = "22BBBBB0000B1Z9"
        self.customer.save()
        self.assertEqual(party(bill), self.ORIGINAL)
        r = self.client.get(reverse("invoice-gstr-export"), {"business_id": self.business.id, "start_date": "2026-03-01", "end_date": "2026-03-31"})
        self.assertEqual([row["supplier_gstin"] for row in r.data["gstr2b"]["inward_invoices"]], ["22BBBBB0000B1Z5"])

    def test_a_filed_bill_moved_to_another_firm_keeps_its_party_and_files_by_it(self):
        # Only a change of party copies the details again. Here the admin moves a filed bill (the API refuses).
        march = self._bill("P-8", "2026-03-10")
        self._file(2026, 3)
        self.customer.gst_number = ""
        self.customer.state_name = ""
        self.customer.save()
        gujarat = Business.objects.create(name="Gujarat Firm", gst_number="24FFFFF0000F1Z5", state_name="GUJARAT")
        march.business = gujarat
        march.save()
        self.assertEqual(party(march), self.ORIGINAL)
        # The party as filed is in Chhattisgarh, the firm now in Gujarat: IGST, though the record no longer says.
        line = march.lineitem_set.get()
        self.assertEqual((line.cgst, line.sgst, line.igst), (D("0"), D("0"), D("300")))


class FiledMonthReadersTest(PartyBase):
    """C-23: with March filed and locked, blanking the buyer's GSTIN moved a March sale from B2B to B2CS."""

    def setUp(self):
        super().setUp()
        self.march = self._bill("P-3", "2026-03-10")
        self._file(2026, 3)
        r = self.client.patch(reverse("customer-detail", args=[self.customer.pk]), {"gst_number": "", "state_name": "GUJARAT"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)

    def test_the_portal_file_files_the_sale_as_filed(self):
        r = self.client.get(reverse("invoice-gstr1-portal-json"), {"business_id": self.business.id, "month": 3, "year": 2026})
        self.assertEqual(r.status_code, 200, r.data)
        # The file leaves out an empty table.
        self.assertEqual([party["ctin"] for party in r.data["file"].get("b2b", [])], ["22BBBBB0000B1Z5"])
        self.assertEqual(r.data["file"].get("b2cs", []), [])
        self.assertEqual(list(r.data["file"]["hsn"]), ["hsn_b2b"])

    def test_the_export_files_the_sale_as_filed(self):
        r = self.client.get(reverse("invoice-gstr-export"), {"business_id": self.business.id, "start_date": "2026-03-01", "end_date": "2026-03-31"})
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual([party["ctin"] for party in r.data["gstr1"]["b2b"]], ["22BBBBB0000B1Z5"])
        self.assertEqual((len(r.data["gstr1"]["hsn"]["hsn_b2b"]), r.data["gstr1"]["hsn"]["hsn_b2c"]), (1, []))

    def test_reconciliation_counts_it_as_b2b(self):
        from billing.api.reconciliation import _rows

        rows = _rows(Invoice.objects.filter(pk=self.march.pk))
        self.assertEqual(rows[0]["customer_gstin"], "22BBBBB0000B1Z5")

    def test_the_list_finds_it_among_b2b_sales(self):
        listed = self.client.get(reverse("invoice-list"), {"segment": "b2b"}).data["results"]
        self.assertEqual([row["id"] for row in listed], [self.march.pk])

    def test_the_bill_page_says_the_tax_it_was_filed_with(self):
        # The GSTIN as filed is Chhattisgarh's, the firm's: CGST + SGST, though the record now says Gujarat.
        self.assertFalse(self.client.get(reverse("invoice-detail", args=[self.march.pk])).data["is_igst_applicable"])

    def test_a_walk_in_sale_files_in_the_state_it_was_filed_in(self):
        walk_in = Customer.objects.create(name="LOCAL WALK-IN", state_name="CHHATTISGARH")
        sale = self._bill("P-7", "2026-03-12", customer=walk_in)
        walk_in.state_name = "GUJARAT"
        walk_in.save()
        r = self.client.get(reverse("invoice-gstr1-portal-json"), {"business_id": self.business.id, "month": 3, "year": 2026})
        self.assertEqual([(row["sply_ty"], row["pos"]) for row in r.data["file"]["b2cs"]], [("INTRA", "22")])
        self.assertEqual(party(sale)[3], "CHHATTISGARH")

    def test_the_line_export_gives_its_gstin(self):
        rows = LineItem.get_line_item_data_for_download("2026-03-01", "2026-03-31", self.business)
        # (number, date, party name, party GSTIN, ...)
        self.assertEqual({row[2:4] for row in rows}, {("Test Customer", "22BBBBB0000B1Z5")})


class ImportedBillTest(PartyBase):
    def test_a_bulk_imported_bill_keeps_its_party(self):
        # bulk_create skips save(): the import copies the party itself.
        item = {"productName": "Silver", "hsn": "711311", "qty": 100, "rate": 100, "gstRate": 3, "amount": 10300,
                "cgst": 150, "sgst": 150, "igst": 0}
        r = self.client.post(reverse("bulk-invoice-import"), {"business_id": self.business.id, "invoices": [{
            "invoiceNumber": "BK-9", "invoice_date": "2026-07-15", "customerName": "Test Customer",
            "customerGST": "22BBBBB0000B1Z5", "type": "OUTWARD", "total": 10300, "items": [item]}]}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(party(Invoice.objects.get(invoice_number="BK-9")), self.ORIGINAL)


class DuplicateByBillTest(PartyBase):
    def test_a_purchase_repeats_by_the_supplier_as_on_the_bill(self):
        # Two records for one registration both sent bill "1" in March, since filed; one record's GSTIN changed after.
        a = Customer.objects.create(name="SHREE GEMS", gst_number="22EEEEE0000E1Z5", state_name="MAHARASHTRA")
        b = Customer.objects.create(name="SHREE GEMS RAIPUR", gst_number="22EEEEE0000E1Z5", state_name="MAHARASHTRA")
        self._bill("1", "2026-03-10", customer=a, kind="inward")
        self._bill("1", "2026-03-11", customer=b, kind="inward")
        self._file(2026, 3)
        b.gst_number = "22FFFFF0000F1Z5"
        b.save()
        self.assertEqual(self.client.get(reverse("invoice-data-quality")).data["duplicate_invoice_groups"], 1)
        self.assertEqual(len(self.client.get(reverse("invoice-list"), {"dups": "1"}).data["results"]), 2)


class MergeTest(PartyBase):
    """D-04: merging two customers re-filed their past bills: a dealer's sale turned B2C, an IGST sale CGST + SGST.
    A merge now changes no bill; it asks first when the two differ in GSTIN or State."""

    def _merge(self, source, target, **extra):
        return self.client.post(reverse("customer-merge"), {"source_id": source.id, "target_id": target.id, **extra},
                                format="json")

    def _igst_sale(self, customer):
        inv = Invoice.objects.create(
            workspace_id=1, business=self.business, customer=customer, invoice_number="R-1", invoice_date="2026-07-15",
            type_of_invoice="outward", total_amount=D("10300"))
        LineItem.objects.create(
            workspace_id=1, customer=customer, invoice=inv, product_name="Gold Chain", hsn_code="711319",
            gst_tax_rate=D("0.03"), quantity=D("100"), rate=D("100"), unit="gms", amount=D("10300"),
            cgst=D("0"), sgst=D("0"), igst=D("300"))
        return inv

    def test_a_merge_changes_no_bill(self):
        # A Gujarat dealer's IGST sale, merged into a duplicate with no GSTIN, kept in the firm's State.
        dealer = Customer.objects.create(name="RAMESH JEWELLERS", gst_number="24AAAAA0000A1Z5", state_name="GUJARAT", address="Surat")
        twin = Customer.objects.create(name="Ramesh Jewellers", state_name="MAHARASHTRA")
        inv = self._igst_sale(dealer)
        r = self._merge(dealer, twin, confirm=True)
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(party(inv), ("RAMESH JEWELLERS", "Surat", "24AAAAA0000A1Z5", "GUJARAT"))
        self.assertEqual(inv.customer_id, twin.id)
        line = inv.lineitem_set.get()
        self.assertEqual((line.customer_id, line.cgst, line.sgst, line.igst), (twin.id, D("0"), D("0"), D("300")))
        portal = self.client.get(reverse("invoice-gstr1-portal-json"), {"business_id": self.business.id, "month": 7, "year": 2026})
        self.assertEqual([p["ctin"] for p in portal.data["file"].get("b2b", [])], ["24AAAAA0000A1Z5"])

    def test_a_merge_of_differing_gstins_or_states_asks_first(self):
        dealer = Customer.objects.create(name="RAMESH JEWELLERS", gst_number="24AAAAA0000A1Z5", state_name="GUJARAT")
        twin = Customer.objects.create(name="Ramesh Jewellers", gst_number="27BBBBB0000B1Z5", state_name="MAHARASHTRA")
        inv = self._igst_sale(dealer)
        r = self._merge(dealer, twin)
        self.assertEqual(r.status_code, 409, r.data)
        self.assertTrue(r.data["needs_confirm"])
        self.assertEqual(r.data["differences"], {"gst_number": ["24AAAAA0000A1Z5", "27BBBBB0000B1Z5"], "state": ["GUJARAT", "MAHARASHTRA"]})
        inv.refresh_from_db()
        self.assertEqual(inv.customer_id, dealer.id)
        self.assertTrue(Customer.objects.filter(pk=dealer.pk).exists())

    def test_a_state_told_by_a_gstin_counts(self):
        # No State name on the dealer, but its GSTIN says Gujarat.
        dealer = Customer.objects.create(name="RAMESH JEWELLERS", gst_number="24AAAAA0000A1Z5")
        twin = Customer.objects.create(name="Ramesh Jewellers", state_name="MAHARASHTRA")
        r = self._merge(dealer, twin)
        self.assertEqual(r.status_code, 409, r.data)
        self.assertEqual(r.data["differences"], {"state": ["GUJARAT", "MAHARASHTRA"]})

    def test_the_same_registration_written_two_ways_needs_no_asking(self):
        a = Customer.objects.create(name="SHREE GEMS", gst_number="27eeeee0000e1z5 ", state_name="MAHARASHTRA")
        b = Customer.objects.create(name="Shree Gems", gst_number="27EEEEE0000E1Z5", state_name="maharashtra")
        self.assertEqual(self._merge(a, b).status_code, 200)

    def test_the_target_takes_what_it_lacks_and_its_own_bills_stay(self):
        source = Customer.objects.create(name="SHREE GEMS", gst_number="27EEEEE0000E1Z5", pan_number="EEEEE0000E",
                                         address="Pune", state_name="MAHARASHTRA", mobile_number="9829012345")
        target = Customer.objects.create(name="Shree Gems", state_name="MAHARASHTRA")
        own = self._bill("T-1", customer=target)
        r = self._merge(source, target)
        self.assertEqual(r.status_code, 200, r.data)
        target.refresh_from_db()
        self.assertEqual((target.gst_number, target.pan_number, target.address, target.mobile_number),
                         ("27EEEEE0000E1Z5", "EEEEE0000E", "Pune", "9829012345"))
        self.assertEqual(sorted(r.data["filled"]), ["address", "gst_number", "mobile_number", "pan_number"])
        # Its own bill was made out to it without them.
        self.assertEqual(party(own), ("Shree Gems", "", "", "MAHARASHTRA"))

    def test_a_target_keeps_its_own_details(self):
        source = Customer.objects.create(name="SHREE GEMS", address="Pune", state_name="MAHARASHTRA")
        target = Customer.objects.create(name="Shree Gems", address="Mumbai", state_name="MAHARASHTRA")
        self._merge(source, target)
        target.refresh_from_db()
        self.assertEqual(target.address, "Mumbai")

    def test_a_target_of_another_state_takes_no_gstin(self):
        # Confirmed across States: a Gujarat GSTIN on a Maharashtra record would contradict it.
        source = Customer.objects.create(name="RAMESH JEWELLERS", gst_number="24AAAAA0000A1Z5", state_name="GUJARAT")
        target = Customer.objects.create(name="Ramesh Jewellers", state_name="MAHARASHTRA")
        self._merge(source, target, confirm=True)
        target.refresh_from_db()
        self.assertEqual((target.gst_number or "", target.state_name), ("", "MAHARASHTRA"))
