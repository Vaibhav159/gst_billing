"""The GSTR-2A importer had no test file at all (audit F5)."""

import io
from datetime import date
from decimal import Decimal
from unittest import mock

from django.test import TestCase
from openpyxl import Workbook

from billing.constants import INVOICE_TYPE_INWARD
from billing.models import Business, Customer, Invoice
from billing.services.gstr2a_import import import_file, preview_file
from billing.tax_rules import slab_names

COLUMNS = ["GSTIN", "Supplier Name", "Invoice No", "Invoice Date", "Invoice Value", "Taxable Value",
           "IGST", "CGST", "SGST", "CESS", "3B Status", "RC", "State", "POS"]


NOTE_COLUMNS = ["GSTIN", "Supplier Name", "Note No", "Note Date", "Note Type", "Note Value", "Taxable Value",
                "IGST", "CGST", "SGST"]


def portal_file(recipient_gstin="08ABCDE1234A1Z5", rows=None, notes=None):
    """A workbook shaped like the portal's download: a recipient header on
    row 0, column headers on row 2, data from row 3; plus a `note` sheet, with
    `notes` as its rows when given."""
    wb = Workbook()
    ws = wb.active
    ws.title = "invoice"
    ws.append([f"Goods and Services Tax - GSTR-2A  LODHA JEWELLERS  {recipient_gstin}"])
    ws.append(["Financial year 2026-27"])
    ws.append(COLUMNS)
    for r in rows if rows is not None else [
        ["27AAAAA0000A1Z5", "SOLANKI JEWELLERS", "S-101", date(2026, 5, 10), 10300, 10000, 300, 0, 0, 0, "Filed", "No", "Maharashtra", "08-Rajasthan"],
        ["08BBBBB0000B1Z5", "JAIPUR BULLION", "J-7", date(2026, 5, 12), 20600, 20000, 0, 300, 300, 0, "Not filed", "No", "Rajasthan", "08-Rajasthan"],
    ]:
        ws.append(r)
    note = wb.create_sheet("note")
    note.append(["Credit/Debit notes"])
    note.append([""])
    if notes:
        note.append(NOTE_COLUMNS)
        for n in notes:
            note.append(n)
    else:
        note.append(["nothing here"])
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


class GSTR2AImportTests(TestCase):
    def setUp(self):
        self.biz = Business.objects.create(name="LODHA JEWELLERS", gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")

    def test_preview_matches_the_business_by_recipient_gstin(self):
        p = preview_file(portal_file(), filename="2A.xlsx")
        self.assertEqual(p.recipient_gstin, "08ABCDE1234A1Z5")
        self.assertEqual(p.matched_business_id, self.biz.id)
        self.assertEqual(len(p.parsed_rows), 2)
        self.assertEqual(p.parse_errors, [])
        self.assertEqual(p.parsed_rows[0].igst, Decimal("300"))
        self.assertTrue(p.parsed_rows[0].filed_3b)
        self.assertFalse(p.parsed_rows[1].filed_3b)

    def test_import_creates_inward_invoices_suppliers_by_gstin_and_is_idempotent(self):
        result = import_file(portal_file(), filename="2A.xlsx", dry_run=False)
        self.assertEqual(result.errors, [])
        self.assertEqual((result.created_invoices, result.created_suppliers), (2, 2))
        invs = Invoice.objects.filter(business=self.biz).order_by("invoice_number")
        self.assertEqual([i.type_of_invoice for i in invs], [INVOICE_TYPE_INWARD] * 2)
        inter = invs.get(invoice_number="S-101")
        self.assertEqual(inter.customer.gst_number, "27AAAAA0000A1Z5")
        self.assertEqual(inter.total_amount, Decimal("10300"))
        li = inter.lineitem_set.get()
        self.assertEqual((li.cgst, li.sgst, li.igst), (Decimal("0"), Decimal("0"), Decimal("300")))
        intra = invs.get(invoice_number="J-7").lineitem_set.get()
        self.assertEqual((intra.cgst, intra.sgst, intra.igst), (Decimal("300"), Decimal("300"), Decimal("0")))

        again = import_file(portal_file(), filename="2A.xlsx", dry_run=False)
        self.assertEqual(again.created_invoices, 0)
        self.assertEqual(again.skipped_duplicates, 2)
        self.assertEqual(Invoice.objects.filter(business=self.biz).count(), 2)
        self.assertEqual(Customer.objects.filter(gst_number__in=["27AAAAA0000A1Z5", "08BBBBB0000B1Z5"]).count(), 2)

    def test_a_bills_supplier_is_linked_to_the_firm(self):
        # As AI import's and Inward Bills' are: a firm-filtered list showed none of the 2A import's (A-21's twin).
        import_file(portal_file(), filename="2A.xlsx", dry_run=False)
        for gstin in ("27AAAAA0000A1Z5", "08BBBBB0000B1Z5"):
            self.assertEqual(list(Customer.objects.get(gst_number=gstin).businesses.all()), [self.biz], gstin)

    def test_a_new_supplier_is_asked_of_the_registry_once_the_file_is_in_not_inside_its_lock(self):
        # A registry call is a POST of up to 4 s. Inside the file's transaction it held the firm's lock: a month's file
        # of 20 new suppliers, the registry slow, held every other purchase door for the firm about 80 s (re-check
        # RC1-4). Asked once the file is in, as the other doors ask; the bill's copy of the party still takes what it
        # fills, a fill-in reaching the bills of months not filed.
        rows = [["27AAAAA0000A1Z2", "SOLANKI JEWELLERS", "S-101", date(2026, 5, 10), 10300, 10000, 300, 0, 0, 0, "Filed",
                 "No", "Maharashtra", "08-Rajasthan"]]
        asked = []

        def registry(gstin):
            asked.append(gstin)
            return {"address": "12 Zaveri Bazaar, Mumbai"}

        with mock.patch("billing.gstin._fetch_tally", side_effect=registry):
            with self.captureOnCommitCallbacks(execute=False) as later:
                result = import_file(portal_file(rows=rows), filename="2A.xlsx", dry_run=False)
            self.assertEqual((result.errors, result.created_invoices, asked), ([], 1, []))
            for callback in later:
                callback()
        self.assertEqual(asked, ["27AAAAA0000A1Z2"])
        bill = Invoice.objects.get(invoice_number="S-101")
        self.assertEqual((bill.customer.address, bill.party_address), ("12 Zaveri Bazaar, Mumbai",) * 2)

    def test_dry_run_commits_nothing(self):
        import_file(portal_file(), filename="2A.xlsx", dry_run=True)
        self.assertEqual(Invoice.objects.count(), 0)
        self.assertEqual(Customer.objects.count(), 0)

    def test_unknown_recipient_imports_nothing_and_says_why(self):
        result = import_file(portal_file(recipient_gstin="29ZZZZZ9999Z1Z5"), filename="2A.xlsx")
        self.assertEqual(result.created_invoices, 0)
        self.assertEqual(result.skipped_no_business, 2)
        self.assertTrue(any("No Business found" in e for e in result.errors))
        self.assertEqual(Invoice.objects.count(), 0)

    def test_a_bad_date_is_a_row_error_not_a_crash(self):
        rows = [["27AAAAA0000A1Z5", "SOLANKI JEWELLERS", "S-1", "not a date", 10300, 10000, 300, 0, 0, 0, "Filed", "No", "MH", "08"]]
        p = preview_file(portal_file(rows=rows), filename="2A.xlsx")
        self.assertEqual(len(p.parsed_rows), 0)
        self.assertEqual(len(p.parse_errors), 1)


# A bill of two GST rates, as the portal gives it: a row a rate, each with the bill's whole value.
R3 = ["08BBBBB0000B1Z5", "JAIPUR BULLION", "J-2R", date(2026, 5, 12), 114800, 100000, 0, 1500, 1500, 0, "Filed", "No",
      "Rajasthan", "08-Rajasthan"]
R18 = ["08BBBBB0000B1Z5", "JAIPUR BULLION", "J-2R", date(2026, 5, 12), 114800, 10000, 0, 900, 900, 0, "Filed", "No",
       "Rajasthan", "08-Rajasthan"]


class TwoRateBillTests(TestCase):
    """The import kept one lot a bill: a two-rate bill's second row was skipped as a duplicate of its first, so its
    input credit was never recorded and, since 0046, its value sat in the round-off as "Other charges" (review of
    PR 1). A re-import now adds what an old import left out."""

    def setUp(self):
        from billing.models import LineItem

        self.LineItem = LineItem
        self.biz = Business.objects.create(name="LODHA JEWELLERS", gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")

    def _lots(self, inv):
        return sorted(inv.lineitem_set.values_list("gst_tax_rate", "rate", "cgst", "sgst", "amount"))

    def _old_bill(self, total="114800", extra_line=False):
        # As the import before this release left it, with 0046's repair: the first rate's lot, the rest the round-off.
        supplier = Customer.objects.create(name="JAIPUR BULLION", gst_number="08BBBBB0000B1Z5", state_name="RAJASTHAN")
        inv = Invoice.objects.create(business=self.biz, customer=supplier, invoice_number="J-2R",
                                     invoice_date=date(2026, 5, 12), type_of_invoice=INVOICE_TYPE_INWARD)
        self.LineItem.objects.create(invoice=inv, customer=supplier, product_name="GSTR-2A import · JAIPUR BULLION",
                                     hsn_code="", gst_tax_rate=Decimal("0.03"), quantity=Decimal("1"),
                                     rate=Decimal("100000"), cgst=Decimal("1500"), sgst=Decimal("1500"),
                                     igst=Decimal("0"), amount=Decimal("103000"), unit="lot")
        if extra_line:
            self.LineItem.objects.create(invoice=inv, customer=supplier, product_name="Gold Bar", hsn_code="710813",
                                         gst_tax_rate=Decimal("0.03"), quantity=Decimal("1"), rate=Decimal("100"),
                                         cgst=Decimal("1.50"), sgst=Decimal("1.50"), igst=Decimal("0"),
                                         amount=Decimal("103"), unit="gms")
        lines = sum(inv.lineitem_set.values_list("amount", flat=True))
        Invoice.objects.filter(pk=inv.pk).update(total_amount=Decimal(total), round_off=Decimal(total) - lines)
        return Invoice.objects.get(pk=inv.pk)

    def test_a_two_rate_bill_books_a_lot_for_each_rate(self):
        result = import_file(portal_file(rows=[R3, R18]), filename="2A.xlsx", dry_run=False)
        self.assertEqual(result.errors, [])
        inv = Invoice.objects.get(invoice_number="J-2R")
        self.assertEqual(self._lots(inv), [
            (Decimal("0.03"), Decimal("100000"), Decimal("1500"), Decimal("1500"), Decimal("103000")),
            (Decimal("0.18"), Decimal("10000"), Decimal("900"), Decimal("900"), Decimal("11800"))])
        self.assertEqual((inv.round_off, inv.total_amount), (Decimal("0"), Decimal("114800")))
        self.assertEqual((result.created_invoices, result.created_line_items, result.skipped_duplicates), (1, 2, 0))

    def test_a_rate_given_twice_is_refused(self):
        # One bill's row pasted twice, or two months' downloads with an overlap: booked as two lots of one rate, its
        # credit doubled and its round-off minus its value, with no word (full review of PR 2, R1-M3). The portal
        # gives one row a rate a bill.
        for rows in ([R3, list(R3)], [R3, R18, R3[:5] + [50000, 0, 750, 750] + R3[9:]]):
            with self.subTest(rows=len(rows)):
                result = import_file(portal_file(rows=rows), filename="2A.xlsx", dry_run=False)
                self.assertEqual(result.errors, [("Invoice J-2R from JAIPUR BULLION (2026-05-12): the file gives it the "
                                                  "3% rate twice. Check the file: it wasn't booked.")])
                self.assertFalse(Invoice.objects.filter(invoice_number="J-2R").exists())

    def test_a_bills_rows_must_agree_on_its_value(self):
        result = import_file(portal_file(rows=[R3, R18[:4] + [114801] + R18[5:]]), filename="2A.xlsx", dry_run=False)
        self.assertTrue(any("J-2R" in e and "two values" in e for e in result.errors), result.errors)
        self.assertFalse(Invoice.objects.filter(invoice_number="J-2R").exists())

    def test_a_reimport_adds_the_rate_an_old_import_left_out(self):
        old = self._old_bill()
        result = import_file(portal_file(rows=[R3, R18]), filename="2A.xlsx", dry_run=False)
        self.assertEqual(result.errors, [])
        inv = Invoice.objects.get(pk=old.pk)
        self.assertEqual(len(self._lots(inv)), 2)
        self.assertEqual((inv.round_off, inv.total_amount), (Decimal("0"), Decimal("114800")))
        # A changed bill, to a bill form that had it open (W-5): its version moves.
        self.assertGreater(inv.updated_at, old.updated_at)
        self.assertEqual((result.repaired_invoices, result.created_invoices, result.skipped_duplicates), (1, 0, 0))
        self.assertTrue(any("J-2R" in d and "18%" in d for d in result.repaired_detail), result.repaired_detail)
        # A repair of bills already stored, logged as the repair commands log theirs.
        from billing.models import AuditLog

        entry = AuditLog.objects.get(entity_name="(repair) import_gstr2a")
        self.assertEqual(entry.changes["invoices"], [old.pk])

    def test_the_command_says_which_bills_it_gave_their_rates(self):
        import tempfile
        from io import StringIO
        from pathlib import Path

        from django.core.management import call_command

        self._old_bill()
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "2a.xlsx"
            path.write_bytes(portal_file(rows=[R3, R18]).getvalue())
            out = StringIO()
            call_command("import_gstr2a", str(path), stdout=out)
            self.assertIn("WOULD GIVE 1 bill(s) the GST rates an earlier import left out", out.getvalue())
            self.assertIn("WOULD ADD the 18% rate to J-2R", out.getvalue())

    def test_the_dry_run_says_which_rate_it_would_add(self):
        old = self._old_bill()
        result = import_file(portal_file(rows=[R3, R18]), filename="2A.xlsx", dry_run=True)
        self.assertTrue(any("WOULD ADD" in d and "18%" in d and "J-2R" in d for d in result.repaired_detail),
                        result.repaired_detail)
        self.assertEqual(len(self._lots(Invoice.objects.get(pk=old.pk))), 1)
        self.assertEqual(result.created_line_items, 0)

    def test_a_bill_changed_since_is_left_as_it_is(self):
        # A line keyed onto it, or its total edited: no longer as the import left it, so a duplicate, as before.
        for kwargs in ({"extra_line": True}, {"total": "114000"}):
            with self.subTest(**kwargs):
                Invoice.objects.all().delete()
                Customer.objects.all().delete()
                old = self._old_bill(**kwargs)
                result = import_file(portal_file(rows=[R3, R18]), filename="2A.xlsx", dry_run=False)
                self.assertEqual((result.repaired_invoices, result.skipped_duplicates), (0, 1))
                self.assertEqual(Invoice.objects.get(pk=old.pk).lineitem_set.filter(unit="lot").count(), 1)

    def test_a_bill_holding_a_line_keyed_by_hand_is_left(self):
        # A third rate's row missing, the second keyed by hand as a line of its own: its values are the second row's,
        # but the bill is no longer as the import left it.
        rows = [r[:4] + [125300] + r[5:] for r in (R3, R18)]
        rows.append(R3[:4] + [125300, 10000, 0, 250, 250] + R3[9:])
        old = self._old_bill(total="125300")
        supplier = old.customer
        self.LineItem.objects.create(invoice=old, customer=supplier, product_name="Hallmarking", hsn_code="998346",
                                     gst_tax_rate=Decimal("0.18"), quantity=Decimal("1"), rate=Decimal("10000"),
                                     cgst=Decimal("900"), sgst=Decimal("900"), igst=Decimal("0"),
                                     amount=Decimal("11800"), unit="gms")
        Invoice.objects.filter(pk=old.pk).update(total_amount=Decimal("125300"), round_off=Decimal("10500"))
        result = import_file(portal_file(rows=rows), filename="2A.xlsx", dry_run=False)
        self.assertEqual((result.repaired_invoices, result.skipped_duplicates), (0, 1))
        self.assertEqual(Invoice.objects.get(pk=old.pk).lineitem_set.count(), 2)
        # Its 2A lots counted, not its lines: one of three rates came from the import (review of P2-G1, N5).
        self.assertTrue(any("1 of the file's 3 GST rates" in d for d in result.skipped_detail), result.skipped_detail)

    def test_a_line_keyed_by_hand_as_a_lot_is_no_import_lot(self):
        # The same bill, its hand-keyed line in "lot": only the import's own lots, by their name, are taken for an old
        # import's. Nothing pinned it, the line above being in gms (full review of PR 2, R1-M7).
        rows = [r[:4] + [125300] + r[5:] for r in (R3, R18)]
        rows.append(R3[:4] + [125300, 10000, 0, 250, 250] + R3[9:])
        old = self._old_bill(total="125300")
        self.LineItem.objects.create(invoice=old, customer=old.customer, product_name="Hallmarking", hsn_code="998346",
                                     gst_tax_rate=Decimal("0.18"), quantity=Decimal("1"), rate=Decimal("10000"),
                                     cgst=Decimal("900"), sgst=Decimal("900"), igst=Decimal("0"),
                                     amount=Decimal("11800"), unit="lot")
        Invoice.objects.filter(pk=old.pk).update(total_amount=Decimal("125300"), round_off=Decimal("10500"))
        result = import_file(portal_file(rows=rows), filename="2A.xlsx", dry_run=False)
        self.assertEqual((result.repaired_invoices, result.skipped_duplicates), (0, 1))
        self.assertEqual(Invoice.objects.get(pk=old.pk).lineitem_set.count(), 2)

    def test_a_complete_bill_imported_again_is_a_duplicate(self):
        import_file(portal_file(rows=[R3, R18]), filename="2A.xlsx", dry_run=False)
        result = import_file(portal_file(rows=[R3, R18]), filename="2A.xlsx", dry_run=False)
        self.assertEqual((result.created_invoices, result.repaired_invoices, result.skipped_duplicates), (0, 0, 1))
        self.assertEqual(len(self._lots(Invoice.objects.get(invoice_number="J-2R"))), 2)
        # A plain duplicate, with nothing to put right (review of P2-G1, S6).
        self.assertFalse(any("changed since" in d for d in result.skipped_detail), result.skipped_detail)

    def test_a_filed_month_is_left_alone(self):
        from billing.models import FiledPeriod

        old = self._old_bill()
        FiledPeriod.objects.create(business=self.biz, year=2026, month=5)
        result = import_file(portal_file(rows=[R3, R18]), filename="2A.xlsx", dry_run=False)
        self.assertEqual(len(result.skipped_locked), 1)
        self.assertEqual(len(self._lots(Invoice.objects.get(pk=old.pk))), 1)


class TwoRateBillEdgesTest(TestCase):
    """The review of P2-G1: a credit note of two rates, rows split by others, a rollback, the cache, a row's own
    flags, the bill's own supplier, the tally, a blank value on a later row, and a bill that can't be repaired."""

    def setUp(self):
        from billing.models import LineItem

        self.LineItem = LineItem
        self.biz = Business.objects.create(name="LODHA JEWELLERS", gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")

    def _old_bill(self, number="J-2R", total="114800"):
        supplier = Customer.objects.filter(gst_number="08BBBBB0000B1Z5").first() or Customer.objects.create(
            name="JAIPUR BULLION", gst_number="08BBBBB0000B1Z5", state_name="RAJASTHAN")
        inv = Invoice.objects.create(business=self.biz, customer=supplier, invoice_number=number,
                                     invoice_date=date(2026, 5, 12), type_of_invoice=INVOICE_TYPE_INWARD)
        self.LineItem.objects.create(invoice=inv, customer=supplier, product_name="GSTR-2A import · JAIPUR BULLION",
                                     hsn_code="", gst_tax_rate=Decimal("0.03"), quantity=Decimal("1"),
                                     rate=Decimal("100000"), cgst=Decimal("1500"), sgst=Decimal("1500"),
                                     igst=Decimal("0"), amount=Decimal("103000"), unit="lot")
        Invoice.objects.filter(pk=inv.pk).update(total_amount=Decimal(total), round_off=Decimal(total) - Decimal("103000"))
        return Invoice.objects.get(pk=inv.pk)

    def test_a_two_rate_credit_note_cancels_its_bill_once(self):
        # The note sheet gives a note of two rates as two rows, each with the note's whole value: its second row
        # cancelled another bill of that value from the supplier (review of P2-G1, M1).
        other = R3[:2] + ["J-3R"] + R3[3:]
        cn = ["08BBBBB0000B1Z5", "JAIPUR BULLION", "CN-1", date(2026, 5, 20), "Credit"]
        notes = [cn + [114800, 100000, 0, 1500, 1500], cn + [114800, 10000, 0, 900, 900]]
        result = import_file(portal_file(rows=[R3, R18, other], notes=notes), filename="2A.xlsx", dry_run=False)
        self.assertEqual(result.skipped_credit_noted, 1)
        self.assertFalse(Invoice.objects.filter(invoice_number="J-2R").exists())
        self.assertTrue(Invoice.objects.filter(invoice_number="J-3R").exists())
        self.assertEqual(result.partial_credit_notes, [])

    def test_a_bills_rows_apart_in_the_file_are_one_bill(self):
        between = ["27AAAAA0000A1Z5", "SOLANKI JEWELLERS", "S-9", date(2026, 5, 10), 10300, 10000, 300, 0, 0, 0,
                   "Filed", "No", "Maharashtra", "08-Rajasthan"]
        import_file(portal_file(rows=[R3, between, R18]), filename="2A.xlsx", dry_run=False)
        self.assertEqual(Invoice.objects.get(invoice_number="J-2R").lineitem_set.count(), 2)

    def test_a_rolled_back_file_claims_no_repair(self):
        from unittest import mock

        self._old_bill()
        new = R3[:2] + ["J-NEW"] + R3[3:]
        real = self.LineItem.objects.bulk_create
        calls = []

        def second_fails(objs, *args, **kwargs):
            calls.append(1)
            if len(calls) == 2:
                raise RuntimeError("disk full")
            return real(objs, *args, **kwargs)

        with mock.patch.object(self.LineItem.objects, "bulk_create", side_effect=second_fails):
            result = import_file(portal_file(rows=[R3, R18, new]), filename="2A.xlsx", dry_run=False)
        self.assertEqual((result.repaired_invoices, result.created_invoices), (0, 0))
        self.assertTrue(any("rolled back" in e for e in result.errors), result.errors)

    def test_a_write_drops_the_cache_and_a_dry_run_doesnt(self):
        from unittest import mock

        self._old_bill()
        with mock.patch("billing.services.gstr2a_import.invalidate") as dropped:
            import_file(portal_file(rows=[R3, R18]), filename="2A.xlsx", dry_run=True)
            dropped.assert_not_called()
            import_file(portal_file(rows=[R3, R18]), filename="2A.xlsx", dry_run=False)
            dropped.assert_called_once()

    def test_a_flag_on_any_rate_row_is_the_bills(self):
        rc = R18[:11] + ["Yes"] + R18[12:]
        result = import_file(portal_file(rows=[R3, rc]), filename="2A.xlsx", dry_run=False)
        self.assertEqual(len(result.skipped_reverse_charge), 1)
        not_filed = R18[:10] + ["Not filed"] + R18[11:]
        result = import_file(portal_file(rows=[R3, not_filed]), filename="2A.xlsx", dry_run=False)
        self.assertEqual(len(result.not_filed_warnings), 1)

    def test_a_repaired_lot_is_the_bills_own_suppliers(self):
        # The supplier's record got another GSTIN since: the import makes a new one for the file's, but the bill, found
        # by the GSTIN on it, keeps its own (review of P2-G1, M7).
        old = self._old_bill()
        Customer.objects.filter(pk=old.customer_id).update(gst_number="08CCCCC0000C1Z5")
        import_file(portal_file(rows=[R3, R18]), filename="2A.xlsx", dry_run=False)
        self.assertEqual(set(Invoice.objects.get(pk=old.pk).lineitem_set.values_list("customer_id", flat=True)),
                         {old.customer_id})

    def test_a_repaired_bill_not_filed_by_its_supplier_says_so(self):
        self._old_bill()
        not_filed = R18[:10] + ["Not filed"] + R18[11:]
        result = import_file(portal_file(rows=[R3, not_filed]), filename="2A.xlsx", dry_run=False)
        self.assertEqual(result.repaired_invoices, 1)
        self.assertTrue(any("J-2R" in w for w in result.not_filed_warnings), result.not_filed_warnings)

    def test_the_commands_total_counts_the_repairs(self):
        import tempfile
        from io import StringIO
        from pathlib import Path

        from django.core.management import call_command

        self._old_bill()
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "2a.xlsx"
            path.write_bytes(portal_file(rows=[R3, R18]).getvalue())
            out = StringIO()
            call_command("import_gstr2a", str(path), "--apply", stdout=out)
        self.assertIn("1 bill(s) given their missing rates", out.getvalue().split("TOTAL:")[1])

    def test_a_blank_value_on_a_later_rate_row_is_no_second_value(self):
        # Some exports leave the invoice value on a bill's first row only (review of P2-G1, S5).
        blank = R18[:4] + [None] + R18[5:]
        result = import_file(portal_file(rows=[R3, blank]), filename="2A.xlsx", dry_run=False)
        self.assertEqual(result.errors, [])
        inv = Invoice.objects.get(invoice_number="J-2R")
        self.assertEqual((inv.total_amount, inv.lineitem_set.count()), (Decimal("114800"), 2))

    def test_a_blank_value_on_the_first_rate_row_is_none_too(self):
        # The bill's value from whichever row gives it: from the first row, a new bill was stored at Rs 0 and an old
        # one wasn't repaired (S5).
        blank = R3[:4] + [None] + R3[5:]
        old = self._old_bill()
        other = R3[:2] + ["J-3R"] + [R3[3], None] + R3[5:]
        result = import_file(portal_file(rows=[blank, R18, other, R18[:2] + ["J-3R"] + R18[3:]]), filename="2A.xlsx",
                             dry_run=False)
        self.assertEqual(result.errors, [])
        self.assertEqual((result.repaired_invoices, result.created_invoices), (1, 1))
        for inv in (Invoice.objects.get(pk=old.pk), Invoice.objects.get(invoice_number="J-3R")):
            self.assertEqual((inv.total_amount, inv.round_off, inv.lineitem_set.count()), (Decimal("114800"), Decimal("0"), 2))
        self.assertTrue(any("J-3R" in d and "₹114800" in d for d in result.created_detail), result.created_detail)

    def test_a_two_rate_note_that_cancels_no_bill_reverses_both_rates_credit(self):
        # Reported once, it showed the first rate's ITC only: the shop reverses that figure by hand (review of P2-G1,
        # N2).
        cn = ["08BBBBB0000B1Z5", "JAIPUR BULLION", "CN-9", date(2026, 5, 20), "Credit"]
        notes = [cn + [99999, 100000, 0, 1500, 1500], cn + [99999, 10000, 0, 900, 900]]
        result = import_file(portal_file(rows=[R3, R18], notes=notes), filename="2A.xlsx", dry_run=True)
        self.assertEqual(len(result.partial_credit_notes), 1, result.partial_credit_notes)
        self.assertIn("₹99999 (-₹4800 ITC)", result.partial_credit_notes[0])

    def test_notes_of_one_number_on_two_dates_are_two_notes(self):
        # A supplier's numbering starts again each year (review of P2-G1, N5).
        other = R3[:2] + ["J-3R"] + R3[3:]
        notes = [["08BBBBB0000B1Z5", "JAIPUR BULLION", "CN-1", day, "Credit", 114800, 100000, 0, 1500, 1500]
                 for day in (date(2026, 5, 20), date(2027, 5, 20))]
        result = import_file(portal_file(rows=[R3, R18, other], notes=notes), filename="2A.xlsx", dry_run=False)
        self.assertEqual(result.skipped_credit_noted, 2)

    def test_a_credit_and_a_debit_note_of_one_number_are_two_notes(self):
        notes = [["08BBBBB0000B1Z5", "JAIPUR BULLION", "N-1", date(2026, 5, 20), kind, 114800, 100000, 0, 1500, 1500]
                 for kind in ("Credit", "Debit")]
        result = import_file(portal_file(rows=[R3, R18], notes=notes), filename="2A.xlsx", dry_run=False)
        self.assertEqual(result.skipped_credit_noted, 1)
        self.assertEqual(len(result.partial_credit_notes), 1, result.partial_credit_notes)

    def test_a_bill_no_row_gives_a_value_is_refused(self):
        # Booked at Rs 0, with a round-off of minus its lines and their credit beside it (review of P2-G1, S-c).
        rows = [r[:4] + [None] + r[5:] for r in (R3, R18)]
        result = import_file(portal_file(rows=rows), filename="2A.xlsx", dry_run=False)
        self.assertFalse(Invoice.objects.filter(invoice_number="J-2R").exists())
        self.assertTrue(any("J-2R" in e and "gives it no value" in e for e in result.errors), result.errors)

    def test_an_interstate_two_rate_note_reverses_both_rates_igst(self):
        # Pinned for IGST too (review of P2-G1, S-h).
        cn = ["27AAAAA0000A1Z5", "SOLANKI JEWELLERS", "CN-8", date(2026, 5, 20), "Credit"]
        notes = [cn + [99999, 100000, 3000, 0, 0], cn + [99999, 10000, 1800, 0, 0]]
        result = import_file(portal_file(notes=notes), filename="2A.xlsx", dry_run=True)
        self.assertEqual(len(result.partial_credit_notes), 1, result.partial_credit_notes)
        self.assertIn("₹99999 (-₹4800 ITC)", result.partial_credit_notes[0])

    def test_notes_with_no_number_stand_alone(self):
        # A row with no note number can't be told from another note's, so it cancels a bill of its own (M1).
        other = R3[:2] + ["J-3R"] + R3[3:]
        cn = ["08BBBBB0000B1Z5", "JAIPUR BULLION", None, date(2026, 5, 20), "Credit"]
        notes = [cn + [114800, 100000, 0, 1500, 1500], cn + [114800, 100000, 0, 1500, 1500]]
        result = import_file(portal_file(rows=[R3, R18, other], notes=notes), filename="2A.xlsx", dry_run=False)
        self.assertEqual(result.skipped_credit_noted, 2)

    def test_a_two_rate_bill_that_cant_be_repaired_says_why(self):
        # Booked with one rate, then edited: a duplicate, but one to put right before its credit closes (S6).
        self._old_bill(total="114000")
        result = import_file(portal_file(rows=[R3, R18]), filename="2A.xlsx", dry_run=False)
        self.assertEqual(result.skipped_duplicates, 1)
        self.assertTrue(any("J-2R" in d and "1 of the file's 2 GST rates" in d and "changed since" in d
                            and "amended by the supplier" in d for d in result.skipped_detail), result.skipped_detail)


# PACKING HOUSE's bill PH-9: Rs 245 taxable and Rs 22 + 22, the supplier's tax to the rupee as the portal gives it (18%
# is Rs 44.10).
PH9 = ["08CCCCC0000C1Z5", "PACKING HOUSE", "PH-9", date(2026, 5, 14), 289, 245, 0, 22, 22, 0, "Filed", "No", "Rajasthan",
       "08-Rajasthan"]


class OwnTaxRateTests(TestCase):
    """A row's rate is the slab its tax is at (tax_rules.slab_of_tax), its ratio only when no slab is that near. Stored
    as its ratio, PH-9 was 17.96%: no return files it, and a backup holding it wasn't restored (re-review of P2-G3a's
    fix round 2, I-1). Bills on file at their ratio are found by their money, as before."""

    def setUp(self):
        from billing.models import LineItem

        self.LineItem = LineItem
        self.biz = Business.objects.create(name="LODHA JEWELLERS", gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")

    def _bill_at_its_ratio(self, number, value, *lots):
        # As the import before this fix booked it: each lot (taxable, CGST, SGST) at its ratio, the rest the round-off.
        supplier = Customer.objects.create(name="PACKING HOUSE", gst_number="08CCCCC0000C1Z5", state_name="RAJASTHAN")
        inv = Invoice.objects.create(business=self.biz, customer=supplier, invoice_number=number,
                                     invoice_date=date(2026, 5, 14), type_of_invoice=INVOICE_TYPE_INWARD)
        for taxable, cgst, sgst in lots:
            self.LineItem.objects.create(invoice=inv, customer=supplier, product_name="GSTR-2A import · PACKING HOUSE",
                                         hsn_code="", gst_tax_rate=((cgst + sgst) / taxable).quantize(Decimal("0.0001")),
                                         quantity=Decimal("1"), rate=taxable, cgst=cgst, sgst=sgst, igst=Decimal("0"),
                                         amount=taxable + cgst + sgst, unit="lot")
        lines = sum(taxable + cgst + sgst for taxable, cgst, sgst in lots)
        Invoice.objects.filter(pk=inv.pk).update(total_amount=Decimal(value), round_off=Decimal(value) - lines)
        return inv

    def _rates(self, inv):
        return sorted(self.LineItem.objects.filter(invoice=inv).values_list("gst_tax_rate", flat=True))

    def test_a_bill_whose_tax_is_rounded_to_the_rupee_is_booked_at_its_slab(self):
        result = import_file(portal_file(rows=[PH9]), filename="2A.xlsx", dry_run=False)
        self.assertEqual(result.errors, [])
        li = Invoice.objects.get(invoice_number="PH-9").lineitem_set.get()
        self.assertEqual((li.gst_tax_rate, li.rate, li.cgst, li.sgst, li.igst, li.amount),
                         (Decimal("0.18"), Decimal("245"), Decimal("22"), Decimal("22"), Decimal("0"), Decimal("289")))

    def test_a_rows_cess_is_no_part_of_its_rate(self):
        # Cess isn't GST: it goes to the round-off, as the lot is booked, and a restore reads the lot's own tax. Counted,
        # 28% IGST and 12% cess read as the 40% slab, and the bill's backup was refused.
        row = ["27AAAAA0000A1Z5", "SOLANKI JEWELLERS", "S-28", date(2026, 5, 10), 14000, 10000, 2800, 0, 0, 1200, "Filed",
               "No", "Maharashtra", "08-Rajasthan"]
        import_file(portal_file(rows=[row]), filename="2A.xlsx", dry_run=False)
        self.assertEqual(self._rates(Invoice.objects.get(invoice_number="S-28")), [Decimal("0.28")])

    def test_a_rows_cess_goes_to_the_round_off(self):
        # Its lot is its taxable value and GST; the cess is the bill's round-off, as ruled in G3a's round 3. Nothing
        # pinned it (full review of PR 2, R1-M7).
        row = ["27AAAAA0000A1Z5", "SOLANKI JEWELLERS", "S-29", date(2026, 5, 10), 14000, 10000, 2800, 0, 0, 1200, "Filed",
               "No", "Maharashtra", "08-Rajasthan"]
        import_file(portal_file(rows=[row]), filename="2A.xlsx", dry_run=False)
        inv = Invoice.objects.get(invoice_number="S-29")
        self.assertEqual((list(inv.lineitem_set.values_list("amount", flat=True)), inv.round_off, inv.total_amount),
                         ([Decimal("12800")], Decimal("1200"), Decimal("14000")))

    def test_a_row_with_no_tax_is_booked_at_0(self):
        # No tax is 0%'s: only a tax above 0 is at no 0% slab (re-review 3 of P2-G3a, S-b). On Rs 800, 0.1%'s tax is
        # within a rupee of none too.
        row = PH9[:2] + ["PH-0", PH9[3], 800, 800, 0, 0, 0] + PH9[9:]
        import_file(portal_file(rows=[row]), filename="2A.xlsx", dry_run=False)
        self.assertEqual(self._rates(Invoice.objects.get(invoice_number="PH-0")), [Decimal("0")])

    def test_a_row_whose_tax_is_at_no_slab_is_refused(self):
        # Rs 700 on Rs 10,000 is at no slab. Booked at its ratio, 7%, a backup holding the bill couldn't be restored,
        # "its GST rate '7' isn't a GST slab", and its credit was gone from the restored book (full review of PR 2,
        # R1-M2). No door writes a rate off the slabs: the supplier's error is a person's to enter.
        row = PH9[:2] + ["PH-7", PH9[3], 10700, 10000, 0, 350, 350] + PH9[9:]
        for dry_run in (True, False):
            with self.subTest(dry_run=dry_run):
                result = import_file(portal_file(rows=[row]), filename="2A.xlsx", dry_run=dry_run)
                self.assertEqual((result.errors, result.created_invoices), ([
                    ("Invoice PH-7 from PACKING HOUSE (2026-05-14): its tax ₹700 on ₹10000 is at no GST slab "
                     f"({slab_names()}). Enter it on Inward Bills: it wasn't booked.")], 0))
        self.assertFalse(Invoice.objects.filter(invoice_number="PH-7").exists())

    def test_a_bill_on_file_at_its_ratio_is_still_on_file(self):
        inv = self._bill_at_its_ratio("PH-9", "289", (Decimal("245"), Decimal("22"), Decimal("22")))
        result = import_file(portal_file(rows=[PH9]), filename="2A.xlsx", dry_run=False)
        self.assertEqual((result.created_invoices, result.repaired_invoices, result.skipped_duplicates), (0, 0, 1))
        self.assertEqual(self._rates(inv), [Decimal("0.1796")])  # no second lot, and no repair of the first

    def test_an_old_bill_at_its_ratio_is_given_the_rate_it_left_out(self):
        # Its first rate's lot, at its ratio, is found by its money: the rate the import before the two-rate fix left
        # out is added at its slab.
        second = PH9[:4] + [10589, 10000, 0, 150, 150] + PH9[9:]
        inv = self._bill_at_its_ratio("PH-9", "10589", (Decimal("245"), Decimal("22"), Decimal("22")))
        result = import_file(portal_file(rows=[PH9[:4] + [10589] + PH9[5:], second]), filename="2A.xlsx", dry_run=False)
        self.assertEqual((result.repaired_invoices, result.created_invoices, result.skipped_duplicates), (1, 0, 0))
        self.assertEqual(self._rates(inv), [Decimal("0.03"), Decimal("0.1796")])
        inv.refresh_from_db()
        self.assertEqual((inv.round_off, inv.total_amount), (Decimal("0"), Decimal("10589")))
