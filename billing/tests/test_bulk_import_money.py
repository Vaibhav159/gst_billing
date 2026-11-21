"""Bulk import's money contract: what a sheet row books (H9, H10, M11, C1b).

Backup restore posts to the same endpoint, so whatever this import gets
wrong, a restore gets wrong too.
"""

from decimal import Decimal as D

from django.test import TestCase
from django.urls import reverse

from billing.models import Business, Customer, Invoice, Product
from billing.services.bulk_import import _row_firm
from billing.tax_rules import slab_names
from billing.tests.test_base import BaseAPITestCase


class BulkImportMoneyCase(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.biz = Business.objects.create(name="LODHA JEWELLERS", gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")
        self.buyer = Customer.objects.create(name="LOCAL BUYER", state_name="RAJASTHAN")
        self.buyer.businesses.add(self.biz)

    def _import(self, *rows):
        r = self.client.post(reverse("bulk-invoice-import"), {"business_id": self.biz.id, "invoices": list(rows)}, format="json")
        self.assertEqual(r.status_code, 201, getattr(r, "data", None))
        return r.data

    def _row(self, number, item, kind="OUTWARD", customer="LOCAL BUYER", gst="", date="2026-05-10"):
        return {"invoiceNumber": number, "invoice_date": date, "customerName": customer, "customerGST": gst,
                "type": kind, "total": item.get("amount", 0), "items": [item]}

    def _line(self, number):
        return Invoice.objects.get(invoice_number=number, business=self.biz).lineitem_set.get()


class TaxableValueTest(BulkImportMoneyCase):
    """H9: a register with no Qty/Rate columns came in as 60,000 x 900."""

    def test_a_row_with_only_its_taxable_value_is_one_unit_at_that_value(self):
        self._import(self._row("T-1", {"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 0, "rate": 0,
                                       "taxable": 60000, "cgst": 900, "sgst": 900, "igst": 0, "amount": 61800}))
        li = self._line("T-1")
        self.assertEqual((li.quantity, li.rate, li.cgst, li.sgst, li.amount),
                         (D("1"), D("60000"), D("900"), D("900"), D("61800")))

    def test_a_weighed_row_without_a_rate_keeps_its_weight(self):
        # Review of H8: stored as 1 x 60,000, GSTR-1's Table 12 said 1 GMS.
        self._import(self._row("T-5", {"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 10.5, "rate": 0,
                                       "taxable": 60000, "cgst": 900, "sgst": 900, "igst": 0, "amount": 61800}))
        li = self._line("T-5")
        self.assertEqual((li.quantity, li.rate, li.amount), (D("10.5"), D("5714.286"), D("61800")))

    def test_quantity_times_rate_far_from_the_taxable_value_is_refused(self):
        data = self._import(self._row("T-2", {"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 60000,
                                              "rate": 900, "taxable": 60000, "cgst": 900, "sgst": 900, "igst": 0,
                                              "amount": 61800}))
        self.assertFalse(Invoice.objects.filter(invoice_number="T-2").exists())
        self.assertTrue(any("taxable value" in e for e in data["errors"]), data["errors"])

    def test_quantity_times_rate_far_from_the_amount_is_refused(self):
        # A sender that doesn't say the taxable value (an older Excel import, a backup).
        data = self._import(self._row("T-3", {"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 60000,
                                              "rate": 900, "cgst": 900, "sgst": 900, "igst": 0, "amount": 61800}))
        self.assertFalse(Invoice.objects.filter(invoice_number="T-3").exists())
        self.assertTrue(any("amount" in e for e in data["errors"]), data["errors"])

    def test_a_consistent_row_still_imports(self):
        self._import(self._row("T-4", {"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 10, "rate": 6000,
                                       "taxable": 60000, "cgst": 900, "sgst": 900, "igst": 0, "amount": 61800}))
        li = self._line("T-4")
        self.assertEqual((li.quantity, li.rate, li.amount), (D("10"), D("6000"), D("61800")))


class FileHeadsTest(BulkImportMoneyCase):
    """H10: the server normalised the rate to 3% but kept the file's heads, so
    the line said 3% while carrying Rs 18 of tax on Rs 60,000.

    Review: H10 then recomputed such heads from the rate. With the rate wrong
    and the tax right, that booked tax the bill never charged (on a purchase,
    ITC on neither the bill nor 2B), and a gross-only row was taxed again on
    top of its gross. Heads that aren't the rate are refused instead."""

    def test_heads_that_are_not_the_rate_are_refused(self):
        data = self._import(self._row("H-1", {"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 10,
                                              "rate": 6000, "taxable": 60000, "cgst": 9, "sgst": 9, "igst": 0,
                                              "amount": 60018}))
        self.assertFalse(Invoice.objects.filter(invoice_number="H-1").exists())
        self.assertTrue(any("H-1" in e and "1800" in e for e in data["errors"]), data["errors"])

    def test_a_wrong_rate_does_not_rewrite_the_files_tax(self):
        data = self._import(self._row("H-3", {"productName": "Gold", "hsn": "711319", "gstRate": 18, "qty": 10,
                                              "rate": 6000, "taxable": 60000, "cgst": 900, "sgst": 900, "igst": 0,
                                              "amount": 61800}, kind="INWARD", customer="SUPPLIER",
                                       gst="08AAECD1234K1Z2"))
        self.assertFalse(Invoice.objects.filter(invoice_number="H-3").exists())
        self.assertTrue(any("H-3" in e and "18%" in e for e in data["errors"]), data["errors"])

    def test_a_gross_only_row_with_heads_off_its_rate_is_refused_not_taxed_again(self):
        # It was stored as 1 x 10,282 with 308.46 of tax: an amount of 10,590.46.
        data = self._import(self._row("H-4", {"productName": "Gold", "hsn": "711319", "gstRate": 3,
                                              "cgst": 9, "sgst": 9, "igst": 0, "amount": 10300}))
        self.assertFalse(Invoice.objects.filter(invoice_number="H-4").exists())
        self.assertTrue(any("H-4" in e for e in data["errors"]), data["errors"])

    def test_heads_within_a_rupee_of_the_rate_are_kept(self):
        self._import(self._row("H-2", {"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 1, "rate": 549.67,
                                       "taxable": 549.67, "cgst": 8.25, "sgst": 8.24, "igst": 0, "amount": 566.16}))
        li = self._line("H-2")
        self.assertEqual((li.cgst, li.sgst, li.amount), (D("8.25"), D("8.24"), D("566.16")))


class OneBadRowTest(BulkImportMoneyCase):
    """M11: a row reusing an outward number already used earlier in the FY
    (another date, so the duplicate check let it by) failed bulk_create; the
    per-row fallback save had no savepoint, and on Postgres that first
    IntegrityError aborted the whole transaction: a 500, nothing imported.
    Backup restore sends 100 invoices per request, so one bad row lost the
    chunk. SQLite doesn't abort, which is how the tests missed it."""

    def test_a_number_already_used_in_the_fy_is_one_row_error(self):
        Invoice.objects.create(business=self.biz, customer=self.buyer, invoice_number="101",
                               invoice_date="2026-05-01", type_of_invoice="outward")
        item = {"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 1, "rate": 10000,
                "cgst": 150, "sgst": 150, "igst": 0, "amount": 10300}
        data = self._import(self._row("101", item, date="2026-05-15"), self._row("102", item, date="2026-05-15"))
        self.assertTrue(Invoice.objects.filter(invoice_number="102").exists())
        self.assertEqual(Invoice.objects.filter(invoice_number="101").count(), 1)
        self.assertTrue(any("101" in e for e in data["errors"]), data["errors"])
        self.assertEqual(data["created"], 1)

    def test_a_row_the_database_refuses_costs_only_that_row(self):
        # Postgres refuses a total over numeric(12,3); SQLite stores it, so this
        # proves nothing there. The bulk insert fails and each row is retried.
        item = {"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 1, "rate": 10000,
                "cgst": 150, "sgst": 150, "igst": 0, "amount": 10300}
        huge = self._row("201", item)
        huge["total"] = 10 ** 12
        data = self._import(huge, self._row("202", item))
        self.assertTrue(Invoice.objects.filter(invoice_number="202").exists(), data)


class NoGstinNoItcTest(BulkImportMoneyCase):
    """C1b at the last door: bulk import (and so Backup restore) still booked
    input tax on a purchase from a supplier with no GSTIN."""

    def setUp(self):
        super().setUp()
        from billing.models import Product

        Product.objects.create(name="Old gold", hsn_code="711319", gst_tax_rate=D("0"))

    def test_a_taxed_purchase_without_a_supplier_gstin_is_refused(self):
        data = self._import(self._row("NG-1", {"productName": "Gold bar", "hsn": "710813", "gstRate": 3, "qty": 1,
                                               "rate": 10000, "cgst": 150, "sgst": 150, "igst": 0, "amount": 10300},
                                      kind="INWARD", customer="WALK-IN SELLER", gst="URP"))
        self.assertFalse(Invoice.objects.filter(invoice_number="NG-1").exists())
        self.assertTrue(any("NG-1" in e and "no GSTIN" in e for e in data["errors"]), data["errors"])

    def test_an_untaxed_purchase_from_them_imports(self):
        self._import(self._row("NG-2", {"productName": "Old gold", "hsn": "711319", "gstRate": 0, "qty": 1,
                                        "rate": 10000, "amount": 10000}, kind="INWARD", customer="WALK-IN SELLER"))
        li = self._line("NG-2")
        self.assertEqual((li.cgst, li.sgst, li.igst, li.amount), (D("0"), D("0"), D("0"), D("10000")))

    def test_a_supplier_with_a_gstin_on_file_may_carry_tax(self):
        Customer.objects.create(name="SJ GOLD", gst_number="08AAECD1234K1Z2", state_name="RAJASTHAN")
        self._import(self._row("NG-3", {"productName": "Gold bar", "hsn": "710813", "gstRate": 3, "qty": 1,
                                        "rate": 10000, "cgst": 150, "sgst": 150, "igst": 0, "amount": 10300},
                               kind="INWARD", customer="SJ GOLD"))
        self.assertEqual(self._line("NG-3").cgst, D("150"))


class RefusedLineTest(BulkImportMoneyCase):
    """Review of H9: a refused line was skipped after its invoice had been
    written, so a two-line invoice was stored with one line and counted as
    created, and re-importing the corrected sheet was then skipped as a
    duplicate: the missing line could never come in."""

    GOOD = {"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 10, "rate": 6000, "taxable": 60000,
            "cgst": 900, "sgst": 900, "igst": 0, "amount": 61800}
    BAD = {**GOOD, "productName": "Silver", "qty": 11}  # 11 x 6,000 is not its 60,000 of taxable

    def _two_lines(self, number, second):
        row = self._row(number, self.GOOD)
        row["items"] = [self.GOOD, second]
        row["total"] = 123600
        return row

    def test_one_refused_line_refuses_its_whole_invoice(self):
        data = self._import(self._two_lines("R-1", self.BAD))
        self.assertEqual((data["created"], data["skipped"]), (0, 1), data)
        self.assertFalse(Invoice.objects.filter(invoice_number="R-1").exists())
        self.assertTrue(any("R-1" in e and "Silver" in e for e in data["errors"]), data["errors"])

    def test_the_corrected_sheet_then_comes_in_whole(self):
        self._import(self._two_lines("R-2", self.BAD))
        data = self._import(self._two_lines("R-2", self.GOOD | {"productName": "Silver"}))
        self.assertEqual(data["created"], 1, data)
        inv = Invoice.objects.get(invoice_number="R-2")
        self.assertEqual((inv.lineitem_set.count(), inv.total_amount), (2, D("123600")))


class ExplicitZeroRateTest(BulkImportMoneyCase):
    """Review of M19: bulk import (and so Backup restore) still read a 0% line
    as "no rate" and took the product master's. A URP purchase at 0% with no
    tax was refused by C1b ("set the line to 0%": it was), and a restored 0%
    sale of a 3% product failed its money checks. Only a missing rate is
    missing."""

    def setUp(self):
        super().setUp()
        from billing.models import Product

        Product.objects.create(name="Gold", hsn_code="711319", gst_tax_rate=D("0.03"))

    def test_a_zero_rated_purchase_from_a_seller_without_a_gstin_imports(self):
        data = self._import(self._row("Z-1", {"productName": "Gold", "hsn": "711319", "gstRate": 0, "qty": 1,
                                              "rate": 10000, "cgst": 0, "sgst": 0, "igst": 0, "amount": 10000},
                                      kind="INWARD", customer="WALK-IN SELLER", gst="URP"))
        self.assertEqual(data["created"], 1, data)
        self.assertEqual(self._line("Z-1").gst_tax_rate, D("0"))

    def test_a_zero_rated_sale_of_a_three_percent_product_stays_zero(self):
        for i, rate in enumerate((0, "0", "0.0000")):
            with self.subTest(rate=rate):
                number = f"Z-2-{i}"
                data = self._import(self._row(number, {"productName": "Gold", "hsn": "711319", "gstRate": rate,
                                                       "qty": 1, "rate": 10000, "amount": 10000}))
                self.assertEqual(data["created"], 1, data)
                li = self._line(number)
                self.assertEqual((li.gst_tax_rate, li.cgst + li.sgst + li.igst, li.amount), (D("0"), D("0"), D("10000")))

    def test_a_missing_rate_still_comes_from_the_product(self):
        self._import(self._row("Z-3", {"productName": "Gold", "hsn": "711319", "gstRate": None, "qty": 1,
                                       "rate": 10000}))
        li = self._line("Z-3")
        self.assertEqual((li.gst_tax_rate, li.cgst, li.sgst), (D("0.03"), D("150"), D("150")))


class UnreadableNumberTest(BulkImportMoneyCase):
    """Review of M11: a line value that isn't a number raised in the import's
    write phase, a 500 that lost the good rows too. It is now one row's
    error, saying which value; a rate written "3%" is read as 3%."""

    GOOD = {"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 1, "rate": 10000}

    def test_a_value_that_isnt_a_number_is_its_rows_error_and_says_which(self):
        # In words, not the row's field names: "qty 'ten'", "gstRate '3x'" (review of P2-G3a, S3).
        data = self._import(self._row("N-1", self.GOOD | {"qty": "ten"}), self._row("N-2", self.GOOD),
                            self._row("N-4", self.GOOD | {"gstRate": "3x"}))
        self.assertEqual((data["created"], data["skipped"]), (1, 2), data)
        self.assertEqual(data["errors"], ["Invoice N-1 item 'Gold': its quantity 'ten' isn't a number.",
                                          "Invoice N-4 item 'Gold': its GST rate '3x' isn't a rate."])

    def test_a_figure_that_isnt_finite_is_its_rows_error(self):
        # "NaN", "Infinity" and "sNaN" read as Decimals: taken as figures, they raised in the money checks, and the row
        # was "Error importing invoice …: [<class 'decimal.InvalidOperation'>]" (re-review 3 of P2-G3a, N-1). Off the
        # slabs, the line is refused as off them, as one whose quantity is "ten".
        lines = (({"gstRate": "18", "qty": "NaN", "cgst": 22.05, "sgst": 22.05}, "its quantity 'NaN' isn't a number"),
                 ({"gstRate": "17.96", "qty": "NaN", "cgst": 22, "sgst": 22},
                  f"its GST rate '17.96' isn't a GST slab ({slab_names()})"),
                 ({"gstRate": "18", "qty": "Infinity", "cgst": 22.05, "sgst": 22.05},
                  "its quantity 'Infinity' isn't a number"),
                 ({"gstRate": "18", "taxable": "sNaN", "amount": 289.10}, "its taxable value 'sNaN' isn't a number"))
        for kind, party, gstin in (("OUTWARD", "LOCAL BUYER", ""), ("INWARD", "SJ GOLD", "08AAECD1234K1Z2")):
            with self.subTest(kind=kind):
                data = self._import(*[self._row(f"NF-{kind}-{i}", {"productName": "Gold", "hsn": "711319", "rate": 245,
                                                                   **line}, kind=kind, customer=party, gst=gstin)
                                      for i, (line, _) in enumerate(lines)])
                self.assertEqual(data["created"], 0, data)
                self.assertEqual(data["errors"], [f"Invoice NF-{kind}-{i} item 'Gold': {said}."
                                                  for i, (_, said) in enumerate(lines)])
        # A rate of "NaN" is refused in its own words already (_rate_in, through normalize_rate).
        data = self._import(self._row("NF-RATE", self.GOOD | {"gstRate": "NaN"}))
        self.assertEqual(data["errors"], ["Invoice NF-RATE item 'Gold': its GST rate 'NaN' isn't a rate."])

    def test_a_rate_written_with_a_percent_sign_is_read(self):
        self._import(self._row("N-3", self.GOOD | {"gstRate": "3%"}))
        self.assertEqual(self._line("N-3").gst_tax_rate, D("0.03"))


class AmountTest(BulkImportMoneyCase):
    """Review of H9: with a taxable value given, a line's amount was stored as
    the file had it, whatever it was: the invoice total then disagreed with
    the taxable value and tax the returns file. A line's amount is its taxable
    value plus its tax, within a rupee."""

    LINE = {"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 10, "rate": 6000, "taxable": 60000,
            "cgst": 900, "sgst": 900, "igst": 0}

    def test_an_amount_that_isnt_taxable_plus_tax_is_refused(self):
        data = self._import(self._row("AM-1", self.LINE | {"amount": 65000}))
        self.assertFalse(Invoice.objects.filter(invoice_number="AM-1").exists())
        self.assertTrue(any("AM-1" in e and "61800" in e for e in data["errors"]), data["errors"])

    def test_an_amount_within_a_rupee_is_kept(self):
        self._import(self._row("AM-2", self.LINE | {"amount": 61800.40}))
        self.assertEqual(self._line("AM-2").amount, D("61800.40"))


class PartyGstinTest(BulkImportMoneyCase):
    """Review of C1b: C1b passed on the row's GSTIN, but the bill was booked on
    the party matched by name, whose GSTIN on file stayed empty (the inward
    form and AI import keep the bill's), or was another one (review of M26)."""

    PURCHASE = {"productName": "Gold bar", "hsn": "710813", "gstRate": 3, "qty": 1, "rate": 10000,
                "cgst": 150, "sgst": 150, "igst": 0, "amount": 10300}

    def test_the_rows_gstin_is_kept_on_a_party_that_had_none(self):
        karigar = Customer.objects.create(name="KARIGAR", state_name="RAJASTHAN")
        self._import(self._row("PG-1", self.PURCHASE, kind="INWARD", customer="KARIGAR", gst="08AAECD1234K1Z2"))
        karigar.refresh_from_db()
        self.assertEqual(karigar.gst_number, "08AAECD1234K1Z2")
        self.assertEqual(Invoice.objects.get(invoice_number="PG-1").customer_id, karigar.id)

    def test_the_rows_gstin_decides_the_head(self):
        # Nothing on file says where KARIGAR is; the bill's 27... GSTIN does.
        Customer.objects.create(name="KARIGAR", state_name="")
        self._import(self._row("PG-3", self.PURCHASE, kind="INWARD", customer="KARIGAR", gst="27ABCDE1234A1Z5"))
        li = self._line("PG-3")
        self.assertEqual((li.cgst, li.sgst, li.igst), (D("0"), D("0"), D("300")))

    def test_a_refused_row_leaves_the_party_as_it_was(self):
        karigar = Customer.objects.create(name="KARIGAR", state_name="RAJASTHAN")
        self._import(self._row("PG-4", self.PURCHASE | {"amount": 99999}, kind="INWARD", customer="KARIGAR",
                               gst="08AAECD1234K1Z2"))
        karigar.refresh_from_db()
        self.assertFalse(karigar.gst_number)

    def test_a_refused_row_makes_no_party(self):
        # A purchase from a new karigar with no GSTIN at 3% (C1b) and a sale to a new walk-in at 7%: both refused,
        # both parties were on file after, in no firm's list (full review of PR 2, R1-M1). One used by a row that
        # goes in stays.
        rows = [self._row("NP-1", {"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 1, "rate": 10000,
                                   "amount": 10300}, kind="INWARD", customer="NEW KARIGAR"),
                self._row("NP-2", {"productName": "Gold", "hsn": "711319", "gstRate": 7, "qty": 1, "rate": 10000,
                                   "amount": 10700}, customer="NEW WALKIN"),
                self._row("NP-3", {"productName": "Gold", "hsn": "711319", "gstRate": 7, "qty": 1, "rate": 10000,
                                   "amount": 10700}, customer="NEW BUYER"),
                self._row("NP-4", self.PURCHASE, customer="NEW BUYER")]
        data = self._import(*rows)
        self.assertEqual((data["created"], len(data["errors"])), (1, 3), data)
        self.assertEqual(list(Customer.objects.filter(name__startswith="NEW ").values_list("name", flat=True)),
                         ["NEW BUYER"])
        self.assertEqual(list(Customer.objects.get(name="NEW BUYER").businesses.all()), [self.biz])

    def test_a_party_on_file_under_another_gstin_refuses_the_row(self):
        for kind, who in (("INWARD", "supplier"), ("OUTWARD", "buyer")):
            with self.subTest(kind=kind):
                Customer.objects.get_or_create(name="BRANCH GOLD", defaults={"gst_number": "08AAAAA0000A1Z5"})
                number = f"PG-2-{kind}"
                data = self._import(self._row(number, self.PURCHASE, kind=kind, customer="BRANCH GOLD",
                                              gst="08AAECD1234K1Z2"))
                self.assertFalse(Invoice.objects.filter(invoice_number=number).exists())
                # In a bill's words; the customer file has its own (re-review of P2-G3a's fix round 2, S-1). A sale's
                # party is its buyer: "give the supplier its own name" named the shop (re-review 3 of P2-G3a, S-a).
                self.assertEqual(data["errors"], [(
                    f"Invoice {number}: BRANCH GOLD is on file with GSTIN 08AAAAA0000A1Z5, but this bill's GSTIN is "
                    f"08AAECD1234K1Z2. If the GSTIN was misread, correct it; if this is another branch, give the "
                    f"{who} its own name.")])
        self.assertEqual(Customer.objects.get(name="BRANCH GOLD").gst_number, "08AAAAA0000A1Z5")


class SheetRowsTest(BulkImportMoneyCase):
    """P2-G3: one unreadable date failed the whole import (A-02), a skipped old duplicate went unsaid (A-23), and the
    summary added up bills that weren't created (A-24)."""

    ITEM = {"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 1, "rate": 10000,
            "cgst": 150, "sgst": 150, "igst": 0, "amount": 10300}

    def test_a_row_whose_date_isnt_a_date_is_refused_alone(self):
        # An Excel date cell came as "45184-01-01"; sent to the batch queries, it was a 500 that refused every row.
        data = self._import(self._row("D-1", self.ITEM, date="45184-01-01", customer="NEW WALK-IN"),
                            self._row("D-2", self.ITEM, date="15.09.2023"), self._row("D-3", self.ITEM))
        self.assertEqual(data["created"], 1)
        self.assertTrue(Invoice.objects.filter(invoice_number="D-3").exists())
        for number, raw in (("D-1", "45184-01-01"), ("D-2", "15.09.2023")):
            self.assertTrue(any(number in e and raw in e and "isn't a date" in e for e in data["errors"]), data["errors"])
        # Refused, it leaves no party behind.
        self.assertFalse(Customer.objects.filter(name="NEW WALK-IN").exists())

    def test_a_bill_on_file_already_is_named(self):
        # Apart from the refusals, its date as the sheets type it (review of P2-G3a, I1 and S3).
        Invoice.objects.create(business=self.biz, customer=self.buyer, invoice_number="O-1", invoice_date="2025-04-01",
                               type_of_invoice="outward")
        data = self._import(self._row("O-1", self.ITEM, date="2025-04-01"))
        self.assertEqual((data["created"], data["skipped"], data["errors"]), (0, 1, []))
        self.assertEqual(data["already_on_file"],
                         ["Invoice O-1 of 01-04-2025: skipped, already on file for LODHA JEWELLERS."])

    def test_another_partys_bill_of_that_number_and_date_is_refused_not_on_file(self):
        # A typo, 54 typed as 53, was "already on file": the user took it as in, and the sale was never booked.
        Invoice.objects.create(business=self.biz, customer=self.buyer, invoice_number="O-1", invoice_date="2025-04-01",
                               type_of_invoice="outward")
        data = self._import(self._row("O-1", self.ITEM, date="2025-04-01", customer="ANOTHER BUYER"))
        self.assertEqual((data["created"], data["already_on_file"]), (0, []))
        self.assertEqual(data["errors"], [("Invoice O-1 of 01-04-2025: LODHA JEWELLERS has another bill O-1 of that date "
                                           "on file, to LOCAL BUYER. Renumber it in the sheet.")])

    def test_the_response_lists_the_bills_it_created(self):
        # Each by its place in the rows sent and its id: a bill matched by GSTIN or the firm picked came back under the
        # firm's own name, which the summary couldn't find among the rows (review of P2-G3a, M9).
        Invoice.objects.create(business=self.biz, customer=self.buyer, invoice_number="C-1", invoice_date="2026-05-10",
                               type_of_invoice="outward")
        data = self._import(self._row("C-1", self.ITEM), {**self._row("C-2", self.ITEM), "firmName": "Lodha (Main)"},
                            self._row("P-1", self.ITEM, kind="INWARD", customer="SJ GOLD", gst="08AAECD1234K1Z2"))
        self.assertEqual(data["created_bills"], [
            {"row": 1, "id": Invoice.objects.get(invoice_number="C-2").pk, "invoiceNumber": "C-2",
             "invoice_date": "2026-05-10", "firmName": "LODHA JEWELLERS", "type": "OUTWARD"},
            {"row": 2, "id": Invoice.objects.get(invoice_number="P-1").pk, "invoiceNumber": "P-1",
             "invoice_date": "2026-05-10", "firmName": "LODHA JEWELLERS", "type": "INWARD"}])

    def test_a_bill_left_without_lines_isnt_listed(self):
        # Its lines are built before it, so only a lost line write leaves one empty; it is removed (F5.4), and the
        # summary mustn't total it (review of P2-G3a, M11).
        from unittest import mock

        from billing.models import LineItem

        write = LineItem.objects.bulk_create
        with mock.patch.object(LineItem.objects, "bulk_create", lambda lines, **kw: write(
                [li for li in lines if li.invoice.invoice_number != "E-1"], **kw)):
            data = self._import(self._row("E-1", self.ITEM), self._row("E-2", self.ITEM))
        self.assertEqual((data["created"], [b["invoiceNumber"] for b in data["created_bills"]]), (1, ["E-2"]))
        self.assertFalse(Invoice.objects.filter(invoice_number="E-1").exists())

    def test_a_row_with_no_date_says_so(self):
        # Not "its date '' isn't a date" (review of P2-G3a, S3).
        data = self._import(self._row("ND-1", self.ITEM, date=""))
        self.assertEqual(data["errors"], ["Invoice ND-1: it has no date."])

    def test_a_line_of_a_product_not_on_file_and_no_rate_is_refused(self):
        # The CSV invoice route's rule, kept by the one route left (review of P2-G3a, R0).
        data = self._import(self._row("UP-1", {"productName": "Mystery", "hsn": "711319", "qty": 1, "rate": 10000}))
        self.assertFalse(Invoice.objects.filter(invoice_number="UP-1").exists())
        self.assertEqual(data["errors"], [("Invoice UP-1 item 'Mystery': product not found in Product list and no GST "
                                           "rate supplied. Add the product first or include a GST Rate column.")])


class OnFileTest(BulkImportMoneyCase):
    """A bill on file already is no error (review of P2-G3a, I1). Restoring a backup over the data it came from is
    the usual case, and every bill came back an error: the Backup page said "Restore finished with errors", the audit
    log took each as a "(failed row)", and 20 such lines hid the one real refusal behind them."""

    ITEM = SheetRowsTest.ITEM

    def test_a_restore_run_again_is_no_error(self):
        from billing.models import AuditLog

        rows = [{**self._row(f"B-{i}", self.ITEM), "firmName": "LODHA JEWELLERS"} for i in range(3)]
        for _ in range(2):
            r = self.client.post(reverse("bulk-invoice-import"), {"invoices": rows}, format="json")
        self.assertEqual((r.data["created"], r.data["skipped"], r.data["errors"], r.data["error_count"]), (0, 3, [], 0))
        self.assertEqual(r.data["already_on_file"], [f"Invoice B-{i} of 10-05-2026: skipped, already on file for "
                                                     "LODHA JEWELLERS." for i in range(3)])
        self.assertEqual(r.data["already_on_file_count"], 3)
        self.assertFalse(AuditLog.objects.filter(entity_name="(failed row)").exists())

    def test_bills_on_file_dont_hide_a_refusal(self):
        from billing.models import AuditLog

        rows = [self._row(f"D-{i}", self.ITEM) for i in range(25)]
        self._import(*rows)
        data = self._import(*rows, self._row("BAD-1", self.ITEM | {"amount": 99999}))
        self.assertEqual((len(data["already_on_file"]), data["already_on_file_count"]), (20, 25))
        self.assertEqual((data["error_count"], len(data["errors"])), (1, 1))
        self.assertTrue(data["errors"][0].startswith("Invoice BAD-1 item 'Gold': "), data["errors"])
        # The audit log's failed rows are the refusals alone.
        self.assertEqual([log.details[:28] for log in AuditLog.objects.filter(entity_name="(failed row)")],
                         ["Import error: Invoice BAD-1 "])

    def test_the_refusals_are_capped_and_counted(self):
        data = self._import(*[self._row(f"X-{i}", self.ITEM | {"amount": 99999}) for i in range(25)])
        self.assertEqual((len(data["errors"]), data["error_count"], data["already_on_file_count"]), (20, 25, 0))


class RepeatTest(BulkImportMoneyCase):
    """A purchase is its supplier's bill: two suppliers' bill 1 of one day lost the second, said to be "already on
    file", though the inward form and the database take both (review of P2-G3a, I4). A bill twice in one upload is
    the file's own repeat, not one on file, and another bill of a number the file uses already says which (M3)."""

    ITEM = SheetRowsTest.ITEM

    def _purchase(self, supplier, gstin, number="1"):
        return self._row(number, self.ITEM, kind="INWARD", customer=supplier, gst=gstin, date="2026-04-01")

    def test_two_suppliers_bill_1_of_one_day_are_two_bills(self):
        rows = (self._purchase("SUPPLIER A", "08AAAAA0000A1Z5"), self._purchase("SUPPLIER B", "08BBBBB0000B1ZT"))
        data = self._import(*rows)
        self.assertEqual((data["created"], data["errors"], data["already_on_file"]), (2, [], []))
        # Restored again, each is on file by its own supplier.
        data = self._import(*rows)
        self.assertEqual((data["created"], data["errors"]), (0, []))
        self.assertEqual(data["already_on_file"], [
            "Invoice 1: skipped, already on file as 1 of 01-04-2026 from SUPPLIER A.",
            "Invoice 1: skipped, already on file as 1 of 01-04-2026 from SUPPLIER B."])

    def test_another_suppliers_bill_1_of_that_day_on_file_is_another_bill(self):
        self._import(self._purchase("SUPPLIER A", "08AAAAA0000A1Z5"))
        data = self._import(self._purchase("SUPPLIER B", "08BBBBB0000B1ZT"))
        self.assertEqual((data["created"], data["errors"], data["already_on_file"]), (1, [], []))

    def test_one_suppliers_bill_sent_twice_is_one_bill(self):
        row = self._purchase("SUPPLIER A", "08AAAAA0000A1Z5")
        data = self._import(row, row)
        self.assertEqual((data["created"], data["skipped"], data["already_on_file"]), (1, 1, []))
        self.assertEqual(data["errors"], ["Invoice 1 of 01-04-2026: the file has it twice; the second was left out."])

    def test_a_sale_sent_twice_is_the_files_repeat(self):
        data = self._import(self._row("R-1", self.ITEM), self._row("R-1", self.ITEM))
        self.assertEqual((data["created"], data["already_on_file"]), (1, []))
        self.assertEqual(data["errors"], ["Invoice R-1 of 10-05-2026: the file has it twice; the second was left out."])

    def test_another_bill_of_a_number_the_file_uses_says_which(self):
        # On another date, or the same date for another party (P2-G3b sends a bill a number, date and party).
        data = self._import(self._row("X3", self.ITEM, customer="ANIL GUPTA", date="2026-04-01"),
                            self._row("X3", self.ITEM, customer="KAMLA DEVI", date="2026-04-05"),
                            self._row("X3", self.ITEM, customer="KAMLA DEVI", date="2026-04-01"))
        self.assertEqual(list(Invoice.objects.filter(invoice_number="X3").values_list("customer__name", flat=True)),
                         ["ANIL GUPTA"])
        said = ("the file numbers another bill X3 in the same financial year (01-04-2026, ANIL GUPTA). "
                "Renumber one of them.")
        self.assertEqual(data["errors"], [f"Invoice X3 of 05-04-2026 for KAMLA DEVI: {said}",
                                          f"Invoice X3 of 01-04-2026 for KAMLA DEVI: {said}"])

    def test_one_number_across_aprils_restart_is_two_bills(self):
        # Paper series restart each April; March's and April's typed together are two bills (A-03, review of P2-G3a,
        # R0).
        data = self._import(self._row("X3", self.ITEM, customer="WALKIN KGH", date="2026-03-28"),
                            self._row("X3", self.ITEM, customer="KAMLA DEVI", date="2026-04-05"))
        self.assertEqual((data["created"], data["errors"]), (2, []))

    def test_a_number_used_on_file_keeps_its_own_words(self):
        Invoice.objects.create(business=self.biz, customer=self.buyer, invoice_number="101", invoice_date="2026-05-01",
                               type_of_invoice="outward")
        data = self._import(self._row("101", self.ITEM, date="2026-05-15"))
        self.assertEqual(data["errors"], [("Invoice 101: LODHA JEWELLERS already used this number in the same "
                                           "financial year, on another date. Renumber it in the sheet.")])

    def test_a_number_on_file_last_year_is_free_this_year(self):
        # The series restarts each April: last year's 101 on file doesn't block this year's (a deleted CSV test's
        # rule, review of P2-G3a's fix round 2, N4).
        Invoice.objects.create(business=self.biz, customer=self.buyer, invoice_number="101", invoice_date="2026-03-20",
                               type_of_invoice="outward")
        data = self._import(self._row("101", self.ITEM, date="2026-04-05"))
        self.assertEqual((data["created"], data["errors"]), (1, []))

    def test_a_purchase_whose_number_reads_as_nothing_is_on_file_by_its_party(self):
        # M28 can't say whose bill "-" is: the same party's at that number and date is on file, another supplier's is
        # its own bill, neither on file nor refused (review of P2-G3a's fix round 2, N5).
        row = self._purchase("SUPPLIER A", "08AAAAA0000A1Z5", number="-")
        self._import(row)
        data = self._import(row, self._purchase("SUPPLIER B", "08BBBBB0000B1ZT", number="-"))
        self.assertEqual((data["created"], data["errors"]), (1, []))
        self.assertEqual(data["already_on_file"],
                         ["Invoice -: skipped, already on file as - of 01-04-2026 from SUPPLIER A."])

    def test_one_suppliers_bill_written_two_ways_in_one_upload_is_one_bill(self):
        # "SJ-101" and "SJ/101" are one bill (M28), within the upload as on file (N5).
        data = self._import(self._purchase("SUPPLIER A", "08AAAAA0000A1Z5", number="SJ-101"),
                            self._purchase("SUPPLIER A", "08AAAAA0000A1Z5", number="SJ/101"))
        self.assertEqual(data["created"], 1)
        self.assertEqual(data["errors"],
                         ["Invoice SJ/101 of 01-04-2026: the file has it twice; the second was left out."])

    def test_a_sales_number_in_the_file_doesnt_block_a_purchase(self):
        # A supplier's numbering is its own (N5).
        data = self._import(self._row("7", self.ITEM, date="2026-04-01"),
                            self._purchase("SUPPLIER A", "08AAAAA0000A1Z5", number="7"))
        self.assertEqual((data["created"], data["errors"]), (2, []))


class RestoreAgainTest(BulkImportMoneyCase):
    """A restore over current data finds each bill on file by the bill's own copy of its party (B-27), not only by the
    record the row finds: after a rename, a merge or a GSTIN corrected, or beside a case twin or a second record of one
    GSTIN, that record isn't the bill's. By it alone, a purchase was booked again with its credit, and the app's own
    sales were refused as another party's bills (review of P2-G3a's fix round 2, N1 and N2)."""

    GOLD = SheetRowsTest.ITEM
    OLD_GOLD = {"productName": "Old gold", "hsn": "711319", "gstRate": 0, "qty": 1, "rate": 10000, "cgst": 0, "sgst": 0,
                "igst": 0, "amount": 10000}

    def _restore(self, *rows):
        r = self.client.post(reverse("bulk-invoice-import"), {"invoices": list(rows)}, format="json")
        self.assertEqual(r.status_code, 201, getattr(r, "data", None))
        return r.data

    def _bill(self, number, customer, gst="", party=None, party_gstin=None, kind="OUTWARD", date="2026-05-10",
              item=GOLD):
        # As the web's backupInvoiceToImportRow makes one: the record's name and GSTIN, the bill's own party, the firm.
        return {"invoiceNumber": number, "invoice_date": date, "customerName": customer, "customerGST": gst,
                "partyName": customer if party is None else party, "partyAddress": "",
                "partyGstin": gst if party_gstin is None else party_gstin, "partyState": "",
                "firmName": "LODHA JEWELLERS", "firmGSTIN": "08ABCDE1234A1Z5", "type": kind, "total": item["amount"],
                "items": [item]}

    def _all_on_file(self, data, count):
        self.assertEqual((data["created"], data["errors"], data["already_on_file_count"]), (0, [], count), data)

    def test_a_sale_after_its_party_was_renamed(self):
        row = self._bill("53", "RAM LAL")
        self._restore(row)
        Customer.objects.filter(name="RAM LAL").update(name="RAM LAL SONI")
        self._all_on_file(self._restore(row), 1)  # a backup from before the rename
        # A sheet typing the name in other capitals and spaces finds it too, as the bill's own copy reads.
        self._all_on_file(self._import({**self._row("53", self.GOLD, customer="Ram  Lal"), "firmName": ""}), 1)

    def test_a_sale_after_a_merge(self):
        keep = Customer.objects.create(name="RAMESH JEWELLERS", state_name="RAJASTHAN")
        twin = Customer.objects.create(name="Ramesh Jewellers Jaipur", state_name="RAJASTHAN")
        row = self._bill("61", twin.name)
        self._restore(row)
        r = self.client.post(reverse("customer-merge"), {"source_id": twin.id, "target_id": keep.id, "confirm": True},
                             format="json")
        self.assertEqual(r.status_code, 200, r.data)
        Customer.objects.create(name=twin.name, state_name="RAJASTHAN")  # the restore's customers step makes it again
        self._all_on_file(self._restore(row), 1)

    def test_sales_of_case_twins(self):
        for number, name in (("70", "Ram Lal"), ("71", "RAM LAL")):
            Invoice.objects.create(business=self.biz, customer=Customer.objects.create(name=name), invoice_number=number,
                                   invoice_date="2026-05-10", type_of_invoice="outward")
        self._all_on_file(self._restore(self._bill("70", "Ram Lal"), self._bill("71", "RAM LAL")), 2)

    def test_a_sale_found_by_its_pan_under_another_name(self):
        # Its record is the bill's: "RAMESH" typed for RAMESH KUMAR, found by his PAN (re-review of P2-G3a's fix round
        # 2, M-3).
        ramesh = Customer.objects.create(name="RAMESH KUMAR", pan_number="ABCDE1234F", state_name="RAJASTHAN")
        Invoice.objects.create(business=self.biz, customer=ramesh, invoice_number="90", invoice_date="2026-05-10",
                               type_of_invoice="outward")
        self._all_on_file(self._import(self._row("90", self.GOLD, customer="RAMESH", gst="ABCDE1234F(PAN)")), 1)

    def test_a_backup_taken_between_two_renames(self):
        # The bill's own copy of the name finds it: the record was renamed again since, and the restore made a new one
        # under the name the backup's customers held (M-3).
        ram = Customer.objects.create(name="RAM LAL", state_name="RAJASTHAN")
        self._restore(self._bill("53", "RAM LAL"))
        Customer.objects.filter(pk=ram.pk).update(name="RAM LAL SONI")
        row = self._bill("53", "RAM LAL SONI", party="RAM LAL")  # the backup: its record's name, the bill's own copy
        Customer.objects.filter(pk=ram.pk).update(name="R L SONI")
        Customer.objects.create(name="RAM LAL SONI", state_name="RAJASTHAN")  # the restore's customers step
        self._all_on_file(self._restore(row), 1)

    def test_a_sale_of_one_gstin_on_two_records(self):
        gstin = "08AAECD1234K1Z2"
        sj = Customer.objects.create(name="SJ GOLD", gst_number=gstin, state_name="RAJASTHAN")
        Customer.objects.create(name="S J GOLD PVT LTD", gst_number=gstin, state_name="RAJASTHAN")
        Invoice.objects.create(business=self.biz, customer=sj, invoice_number="80", invoice_date="2026-05-10",
                               type_of_invoice="outward")
        self._all_on_file(self._restore(self._bill("80", "SJ GOLD", gst=gstin)), 1)

    def test_a_sale_named_as_the_other_record_of_its_gstin(self):
        # Two records of one registration, the sheet naming the one the bill isn't on: its GSTIN says it.
        gstin = "08AAECD1234K1Z2"
        sj = Customer.objects.create(name="SJ GOLD", gst_number=gstin, state_name="RAJASTHAN")
        Customer.objects.create(name="S J GOLD PVT LTD", gst_number=gstin, state_name="RAJASTHAN")
        Invoice.objects.create(business=self.biz, customer=sj, invoice_number="81", invoice_date="2026-05-10",
                               type_of_invoice="outward")
        self._all_on_file(self._import(self._row("81", self.GOLD, customer="S J GOLD PVT LTD")), 1)

    def test_drafts_with_no_number_are_told_apart_by_their_party(self):
        # A draft has no number to clash: another party's of that day is neither on file nor refused.
        for name in ("DRAFT A", "DRAFT B"):
            Invoice.objects.create(business=self.biz, customer=Customer.objects.create(name=name),
                                   invoice_number="", invoice_date="2026-05-10", type_of_invoice="outward")
        data = self._restore(self._bill("", "DRAFT A"), self._bill("", "DRAFT B"), self._bill("", "DRAFT C"))
        self.assertEqual((data["created"], data["errors"], data["already_on_file_count"]), (1, [], 2), data)
        # Named as having none: "Invoice  of 10-05-2026".
        self.assertTrue(data["already_on_file"][0].startswith("Invoice (no number) of 10-05-2026: "), data)

    def test_another_partys_number_is_still_refused(self):
        # Bill 54 typed as 53 (bda47ff5).
        self._restore(self._bill("53", "ANIL GUPTA"))
        data = self._restore(self._bill("53", "KAMLA DEVI"))
        self.assertEqual((data["created"], data["already_on_file"]), (0, []))
        self.assertEqual(data["errors"], [("Invoice 53 of 10-05-2026: LODHA JEWELLERS has another bill 53 of that date "
                                           "on file, to ANIL GUPTA. Renumber it in the sheet.")])

    def test_a_purchase_after_its_suppliers_gstin_was_corrected(self):
        old, new = "08AAECD1234K1Z2", "08AAECD1234K2Z1"
        self._restore(self._bill("77", "KAMAL GOLD", gst=old, kind="INWARD", date="2026-06-05"))
        Customer.objects.filter(name="KAMAL GOLD").update(gst_number=new)
        # A backup taken since: the record's new GSTIN, and the bill's own copy of the old one (B-27).
        data = self._restore(self._bill("77", "KAMAL GOLD", gst=new, party_gstin=old, kind="INWARD", date="2026-06-05"))
        self._all_on_file(data, 1)
        self.assertEqual(data["already_on_file"],
                         ["Invoice 77: skipped, already on file as 77 of 05-06-2026 from KAMAL GOLD."])

    def test_a_purchase_after_its_date_and_its_suppliers_gstin_were_corrected(self):
        # Not at that number and date any more, it is the supplier's bill by M28, read by the GSTIN it carries.
        old, new = "08AAECD1234K1Z2", "08AAECD1234K2Z1"
        row = self._bill("77", "KAMAL GOLD", gst=old, kind="INWARD", date="2026-06-05")
        self._restore(row)
        Invoice.objects.filter(invoice_number="77").update(invoice_date="2026-06-06")
        Customer.objects.filter(name="KAMAL GOLD").update(gst_number=new)
        self._all_on_file(self._restore({**row, "customerGST": new}), 1)

    def test_a_purchase_after_an_unregistered_seller_was_renamed(self):
        row = self._bill("5", "RAMESH URD", kind="INWARD", date="2026-06-05", item=self.OLD_GOLD)
        self._restore(row)
        Customer.objects.filter(name="RAMESH URD").update(name="RAMESH KUMAR (OLD GOLD)")
        self._all_on_file(self._restore(row), 1)  # a backup from before the rename
        self.assertEqual(Invoice.objects.filter(invoice_number="5", type_of_invoice="inward").count(), 1)

    def test_a_purchase_with_no_number_is_named_as_having_none(self):
        # It read "Invoice : skipped, already on file as  of 05-06-2026 from RAMESH URD." (re-review of P2-G3a's fix
        # round 2, M-2).
        row = self._bill("", "RAMESH URD", kind="INWARD", date="2026-06-05", item=self.OLD_GOLD)
        self._restore(row)
        data = self._restore(row)
        self._all_on_file(data, 1)
        self.assertEqual(data["already_on_file"],
                         ["Invoice (no number): skipped, already on file as (no number) of 05-06-2026 from RAMESH URD."])

    def test_purchases_of_case_twin_suppliers(self):
        soni = Customer.objects.create(name="Soni Bullion", state_name="RAJASTHAN")
        Customer.objects.create(name="SONI BULLION", state_name="RAJASTHAN")
        Invoice.objects.create(business=self.biz, customer=soni, invoice_number="9", invoice_date="2026-06-05",
                               type_of_invoice="inward")
        self._all_on_file(self._restore(self._bill("9", "Soni Bullion", kind="INWARD", date="2026-06-05",
                                                   item=self.OLD_GOLD)), 1)


class BranchTest(BulkImportMoneyCase):
    """A trade name can hold a registration in each State: SHREE JEWELLERS is on file for Jaipur and, as SHREE
    JEWELLERS MUMBAI, for Mumbai, and both branches' bills print the trade name. Typed under it, one branch's bill at
    the other's number and date was taken for the other's: a name counts only when the GSTINs don't disagree
    (re-review of P2-G3a's fix round 2, M-1)."""

    JAIPUR, MUMBAI = "08AAAAA0000A1Z5", "27AAAAA0000A1Z5"
    LOCAL = SheetRowsTest.ITEM
    INTERSTATE = {**SheetRowsTest.ITEM, "cgst": 0, "sgst": 0, "igst": 300}

    def setUp(self):
        super().setUp()
        Customer.objects.create(name="SHREE JEWELLERS", gst_number=self.JAIPUR, state_name="RAJASTHAN")
        Customer.objects.create(name="SHREE JEWELLERS MUMBAI", gst_number=self.MUMBAI, state_name="MAHARASHTRA")

    def test_the_other_branchs_purchase_is_booked_with_its_credit(self):
        # It was "already on file as 1 of 01-04-2026 from SHREE JEWELLERS", and its Rs 300 of IGST credit never booked.
        jaipur = self._row("1", self.LOCAL, kind="INWARD", customer="SHREE JEWELLERS", gst=self.JAIPUR, date="2026-04-01")
        self._import(jaipur)
        data = self._import({**jaipur, "customerGST": self.MUMBAI, "items": [self.INTERSTATE]})
        self.assertEqual((data["created"], data["errors"], data["already_on_file"]), (1, [], []), data)
        line = Invoice.objects.get(invoice_number="1", party_gstin=self.MUMBAI).lineitem_set.get()
        self.assertEqual((line.cgst, line.sgst, line.igst), (D("0"), D("0"), D("300")))

    def test_a_sale_typed_onto_the_other_branch_is_refused(self):
        # Bill 54, to the buyer's Mumbai branch, typed as 53: "already on file", and that sale was never booked.
        jaipur = self._row("53", self.LOCAL, customer="SHREE JEWELLERS", gst=self.JAIPUR)
        self._import(jaipur)
        data = self._import({**jaipur, "customerGST": self.MUMBAI, "items": [self.INTERSTATE]})
        self.assertEqual((data["created"], data["already_on_file"]), (0, []))
        self.assertEqual(data["errors"], [("Invoice 53 of 10-05-2026: LODHA JEWELLERS has another bill 53 of that date "
                                           "on file, to SHREE JEWELLERS. Renumber it in the sheet.")])

    def test_a_gstin_on_one_side_only_doesnt_disagree(self):
        # Only two GSTINs that differ tell a name's bills apart: a walk-in's bill kept "URP" (no GSTIN), and the same
        # name typed again with the GSTIN of the record it has since, is that bill.
        walkin = Customer.objects.create(name="SHREE GOLD", gst_number="URP", state_name="RAJASTHAN")
        Invoice.objects.create(business=self.biz, customer=walkin, invoice_number="60", invoice_date="2026-05-10",
                               type_of_invoice="outward")
        Customer.objects.create(name="SHREE GOLD PVT LTD", gst_number="08AAECD1234K1Z2", state_name="RAJASTHAN")
        data = self._import(self._row("60", self.LOCAL, customer="SHREE GOLD", gst="08AAECD1234K1Z2"))
        self.assertEqual((data["created"], data["errors"], data["already_on_file_count"]), (0, [], 1), data)


class RowProductTest(BulkImportMoneyCase):
    """What a line takes from the product list and what it keeps of its own: deleted CSV invoice tests pinned these,
    and bulk import, the one invoice route left, keeps them (review of P2-G3a's fix round 2, N4)."""

    def setUp(self):
        super().setUp()
        Product.objects.create(name="Diamond", hsn_code="710239", gst_tax_rate=D("0.03"), default_unit="ct")

    def test_the_rows_own_hsn_and_rate_are_kept(self):
        self._import(self._row("P-1", {"productName": "Diamond", "hsn": "7102", "gstRate": 0.25, "qty": 1,
                                       "rate": 100000}))
        self.assertEqual((self._line("P-1").hsn_code, self._line("P-1").gst_tax_rate), ("7102", D("0.0025")))

    def test_a_product_named_in_another_case_is_found(self):
        self._import(self._row("P-2", {"productName": "diamond", "qty": 1, "rate": 100000}))
        li = self._line("P-2")
        self.assertEqual((li.unit, li.gst_tax_rate, li.hsn_code), ("ct", D("0.03"), "710239"))


class OffSlabRateTest(BulkImportMoneyCase):
    """A line's rate is a slab, as its field is read, or the line is refused (review of P2-G3a's fix round 2), as the
    product import refuses one (P2-G1, I3): "1800", a tax amount in the rate column, was booked at 1800%, and "7%",
    "10" and "0.3" as given. Bulk import is the one invoice route now."""

    LINE = {"productName": "Gold", "hsn": "711319", "qty": 10, "rate": 6000}

    def test_a_rate_that_isnt_a_slab_is_refused(self):
        rates = ("1800", "7%", "10", "0.3", 6)
        data = self._import(*[self._row(f"R-{i}", self.LINE | {"gstRate": rate}) for i, rate in enumerate(rates)],
                            self._row("R-9", self.LINE | {"gstRate": "1e9999999"}))
        self.assertEqual(data["created"], 0)
        self.assertEqual(data["errors"], [*(f"Invoice R-{i} item 'Gold': its GST rate '{rate}' isn't a GST slab "
                                            f"({slab_names()})." for i, rate in enumerate(rates)),
                                          # Past Decimal's range: a raw "decimal.Overflow" was its message.
                                          "Invoice R-9 item 'Gold': its GST rate '1e9999999' isn't a rate."])

    def test_a_rate_that_isnt_finite_isnt_a_rate(self):
        # Round 4's concern: "Infinity" was read as off the slabs, then booked at its tax's slab, or refused as off the
        # slabs with none; "NaN" was refused as no rate. Each is no rate (full review of PR 2).
        rates = ("Infinity", "-Infinity", "inf", "NaN")
        data = self._import(*[self._row(f"RI-{i}", self.LINE | {"gstRate": rate, "cgst": 900, "sgst": 900,
                                                                "amount": 61800}) for i, rate in enumerate(rates)])
        self.assertEqual((data["created"], data["errors"]), (0, [f"Invoice RI-{i} item 'Gold': its GST rate '{rate}' "
                                                                 "isn't a rate." for i, rate in enumerate(rates)]))

    def test_a_slab_is_taken_as_the_app_reads_it(self):
        # The field is a percent; a slab reads either way, as everywhere in the app (0.03 is 3%, 0.25 is 0.25%).
        rates = (("3", "0.03"), (3, "0.03"), ("0.03", "0.03"), ("3%", "0.03"), (0.25, "0.0025"), (18, "0.18"),
                 (0, "0"), (1.5, "0.015"), (0.1, "0.001"), (40, "0.40"))
        data = self._import(*[self._row(f"S-{i}", self.LINE | {"gstRate": rate}) for i, (rate, _) in enumerate(rates)])
        self.assertEqual((data["created"], data["errors"]), (len(rates), []))
        for i, (_, stored) in enumerate(rates):
            self.assertEqual(self._line(f"S-{i}").gst_tax_rate, D(stored))


class OwnTaxRateTest(BulkImportMoneyCase):
    """A rate off the slabs is the slab the line's own tax is at, within a rupee (tax_rules.slab_of_tax). The GSTR-2A
    import stored a supplier's tax to the rupee at its ratio, Rs 22 + 22 on Rs 245 at 17.96%, and a backup holding
    that bill wasn't restored onto a book without it: its credit was lost (re-review of P2-G3a's fix round 2, I-1).
    A line that gives no tax, or tax at no slab, is still refused."""

    SUPPLIER = "08CCCCC0000C1Z5"

    def test_a_gstr2a_lot_at_its_ratio_restores_with_its_credit(self):
        # The bill as a backup sends it back: its lot stored at 0.1796, which the web's rateToPercent reads as 17.96.
        Customer.objects.create(name="PACKING HOUSE", gst_number=self.SUPPLIER, state_name="RAJASTHAN")
        row = {"invoiceNumber": "PH-9", "invoice_date": "2026-05-14", "customerName": "PACKING HOUSE",
               "customerGST": self.SUPPLIER, "partyName": "PACKING HOUSE", "partyAddress": "",
               "partyGstin": self.SUPPLIER, "partyState": "RAJASTHAN", "firmName": "LODHA JEWELLERS",
               "firmGSTIN": "08ABCDE1234A1Z5", "type": "INWARD", "placeOfSupply": "", "total": 289, "roundOff": 0,
               "paymentMode": "", "items": [{"productName": "GSTR-2A import · PACKING HOUSE", "hsn": "", "gstRate": 17.96,
                                             "qty": 1, "rate": 245, "cgst": 22, "sgst": 22, "igst": 0, "amount": 289,
                                             "unit": "lot"}]}
        r = self.client.post(reverse("bulk-invoice-import"), {"invoices": [row]}, format="json")
        self.assertEqual((r.data["created"], r.data["errors"]), (1, []), r.data)
        inv = Invoice.objects.get(invoice_number="PH-9")
        li = inv.lineitem_set.get()
        self.assertEqual((li.gst_tax_rate, li.cgst, li.sgst, li.igst, li.amount, inv.total_amount),
                         (D("0.18"), D("22"), D("22"), D("0"), D("289"), D("289")))

    def test_an_out_of_state_suppliers_lot_at_its_ratio_restores_with_its_igst(self):
        # The same lot from a supplier in another State: its tax is IGST Rs 44. Read on its CGST and SGST alone, it had
        # none, was refused as off the slabs again, and its credit was lost (re-review 3 of P2-G3a, M-a).
        Customer.objects.create(name="MUMBAI PACK", gst_number="27CCCCC0000C1Z5", state_name="MAHARASHTRA")
        row = {"invoiceNumber": "MP-1", "invoice_date": "2026-05-14", "customerName": "MUMBAI PACK",
               "customerGST": "27CCCCC0000C1Z5", "partyName": "MUMBAI PACK", "partyAddress": "",
               "partyGstin": "27CCCCC0000C1Z5", "partyState": "MAHARASHTRA", "firmName": "LODHA JEWELLERS",
               "firmGSTIN": "08ABCDE1234A1Z5", "type": "INWARD", "placeOfSupply": "", "total": 289, "roundOff": 0,
               "paymentMode": "", "items": [{"productName": "GSTR-2A import · MUMBAI PACK", "hsn": "", "gstRate": 17.96,
                                             "qty": 1, "rate": 245, "cgst": 0, "sgst": 0, "igst": 44, "amount": 289,
                                             "unit": "lot"}]}
        r = self.client.post(reverse("bulk-invoice-import"), {"invoices": [row]}, format="json")
        self.assertEqual((r.data["created"], r.data["errors"]), (1, []), r.data)
        inv = Invoice.objects.get(invoice_number="MP-1")
        li = inv.lineitem_set.get()
        self.assertEqual((li.gst_tax_rate, li.cgst, li.sgst, li.igst, li.amount, inv.total_amount),
                         (D("0.18"), D("0"), D("0"), D("44"), D("289"), D("289")))

    def test_a_sales_line_off_the_slabs_is_the_slab_its_tax_is_at(self):
        # Its own tax kept: Rs 22 + 22, not 18%'s Rs 22.05 + 22.05. On the taxable value the line is booked at: its
        # quantity x rate, else its taxable value, else its amount less its tax.
        line = {"productName": "Gold", "hsn": "711319", "gstRate": "17.96", "cgst": 22, "sgst": 22, "igst": 0}
        shapes = ({"qty": 1, "rate": 245}, {"taxable": 245}, {"amount": 289})
        self._import(*[self._row(f"OS-{i}", line | shape) for i, shape in enumerate(shapes)])
        for i in range(len(shapes)):
            li = self._line(f"OS-{i}")
            self.assertEqual((li.gst_tax_rate, li.cgst, li.sgst, li.amount), (D("0.18"), D("22"), D("22"), D("289")))

    def test_a_rate_off_the_slabs_whose_tax_is_at_none_is_refused_for_a_sale_and_a_purchase(self):
        lines = (("1800", {"qty": 10, "rate": 6000}),  # a tax amount in the rate column, and no tax
                 ("7%", {"qty": 1, "rate": 10000, "cgst": 350, "sgst": 350, "amount": 10700}),  # Rs 700 is at no slab
                 ("17.96", {"qty": 1, "rate": 245, "amount": 245}),  # no tax given
                 ("17.96", {"qty": "ten", "rate": 245, "cgst": 22, "sgst": 22}),  # a figure that isn't a number
                 # A rupee of tax is at no slab, on Rs 10,000 or alone: read as 0%'s, within a rupee of none, the line
                 # was a 0% line carrying tax (re-review 3 of P2-G3a, S-b).
                 ("7", {"qty": 1, "rate": 10000, "cgst": 0.5, "sgst": 0.5, "amount": 10001}),
                 ("7", {"cgst": 0.5, "sgst": 0.5}))
        for kind, party, gstin in (("OUTWARD", "LOCAL BUYER", ""), ("INWARD", "SJ GOLD", "08AAECD1234K1Z2")):
            with self.subTest(kind=kind):
                data = self._import(*[self._row(f"{kind}-{i}", {"productName": "Gold", "hsn": "711319", "gstRate": rate,
                                                                **figures}, kind=kind, customer=party, gst=gstin)
                                      for i, (rate, figures) in enumerate(lines)])
                self.assertEqual(data["created"], 0, data)
                self.assertEqual(data["errors"], [f"Invoice {kind}-{i} item 'Gold': its GST rate '{rate}' isn't a GST "
                                                  f"slab ({slab_names()})." for i, (rate, _) in enumerate(lines)])


class RowUnitTest(BulkImportMoneyCase):
    """A row's given unit goes as AI import's does (P2-G1, A-15): spelled the app's way, kept as given when the app
    doesn't know it, and a placeholder is none, so the line takes its product's."""

    def test_a_rows_unit_is_spelled_the_apps_way(self):
        from billing.models import Product

        Product.objects.create(name="Diamond", hsn_code="710239", gst_tax_rate=D("0.0025"), default_unit="ct")
        item = {"productName": "Diamond", "hsn": "710239", "gstRate": 0.25, "qty": 1, "rate": 10000, "cgst": 12.5,
                "sgst": 12.5, "igst": 0, "amount": 10025}
        rows = [self._row(f"U-{i}", {**item, "unit": unit}) for i, unit in enumerate(("Cts", "Pkt", "-", "N/A"))]
        self._import(*rows)
        units = [Invoice.objects.get(invoice_number=f"U-{i}").lineitem_set.get().unit for i in range(4)]
        self.assertEqual(units, ["ct", "Pkt", "ct", "ct"])


class RowFirmTest(BulkImportMoneyCase):
    """A row sent with no firm picked is booked under the firm its GSTIN names, else its name. A GSTIN that is none of
    ours goes by the exact name only: an editor's restore of a backup holding AARAV JEWELLERS MUMBAI (27), not in the
    book, booked Mumbai's sale under AARAV JEWELLERS (08), its CGST + SGST re-filed as IGST, with no word (full review
    of PR 2, R1-I2). A name inside another's counts only when it is one firm's."""

    ITEM = {**SheetRowsTest.ITEM, "cgst": 0, "sgst": 0, "igst": 300}

    def _sent(self, firm, gstin, number="M-1"):
        Customer.objects.get_or_create(name="MUMBAI BUYER", gst_number="27AAACM1234A1Z5", state_name="MAHARASHTRA")
        row = {**self._row(number, self.ITEM, customer="MUMBAI BUYER", gst="27AAACM1234A1Z5"), "firmName": firm,
               "firmGSTIN": gstin}
        r = self.client.post(reverse("bulk-invoice-import"), {"invoices": [row]}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        booked = Invoice.objects.filter(invoice_number=number).first()
        return (booked.business.name if booked else None), r.data["errors"]

    def test_a_firm_whose_gstin_is_none_of_ours_isnt_booked_under_a_namesake(self):
        self.assertEqual(self._sent("LODHA JEWELLERS MUMBAI", "27AAACA1234A1Z5"), (None, [
            ("Invoice M-1: its firm's GSTIN 27AAACA1234A1Z5 (LODHA JEWELLERS MUMBAI) is none of ours. Add the firm, "
             "then import it again.")]))

    def test_a_firm_of_that_name_whose_gstin_was_corrected_since_is_it(self):
        self.assertEqual(self._sent("Lodha Jewellers", "08ABCDE1234A1Z9"), ("LODHA JEWELLERS", []))

    def test_a_name_inside_one_firms_is_that_firm(self):
        self.assertEqual(self._sent("LODHA", ""), ("LODHA JEWELLERS", []))

    def test_a_name_inside_two_firms_is_neither(self):
        Business.objects.create(name="LODHA GEMS", gst_number="08AAACL1234A1Z5", state_name="RAJASTHAN")
        self.assertEqual(self._sent("LODHA", ""), (None, ["Business not found for invoice M-1: LODHA ()"]))

    def test_a_name_holding_a_firms_and_more_is_no_firms(self):
        # A branch not in the book, AARAV JEWELLERS MUMBAI (27), its row with no GSTIN: taken as AARAV JEWELLERS (08),
        # Mumbai's sale went into the Jaipur firm's GSTR-1. Only a name inside a firm's is that firm (re-check RC1-2).
        Business.objects.create(name="AARAV JEWELLERS", gst_number="08AARAV1234A1ZM", state_name="RAJASTHAN")
        self.assertEqual(self._sent("AARAV JEWELLERS MUMBAI", ""),
                         (None, ["Business not found for invoice M-1: AARAV JEWELLERS MUMBAI ()"]))
        self.assertEqual(self._sent("Aarav", "", number="M-2"), ("AARAV JEWELLERS", []))


class RowFirmExactFirstTest(TestCase):
    """A row naming a firm exactly is that firm, even beside a longer firm name that holds it: by the inside rule alone,
    "Kiran Gems" is in two firms' names and would be refused. No test held the exact name first (re-check RC1-3)."""

    def test_an_exact_name_wins_over_a_longer_firm_name_that_holds_it(self):
        firms = [Business.objects.create(name=n, gst_number="", state_name="RAJASTHAN")
                 for n in ("KIRAN GEMS", "KIRAN GEMS AND JEWELS")]
        by_name = {b.name.lower(): b for b in firms}
        firm, _why = _row_firm("Kiran Gems", "", {}, by_name)
        self.assertEqual(firm and firm.name, "KIRAN GEMS")
