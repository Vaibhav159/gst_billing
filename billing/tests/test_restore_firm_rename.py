"""O-1 (the audit rerun): a restore after a firm rename booked that firm's whole book again.

An admin or the owner renamed a firm and kept its GSTIN, then restored a backup made before the rename. The restore's
firm step went by name, so it made a second firm of the old name with the same GSTIN, and bulk import took the newest
firm of a GSTIN, so nothing was "on file" for it: 140 and 154 bills booked again, filed months included, under
"Restore Complete". The web's firm step now finds a firm by its GSTIN first (restoreBackup.test.ts); here, bulk
import's rows:
  - a firm from a file is found by its GSTIN first, upper case and spaces out, then by its name;
  - when two or more firms share a row's GSTIN, the row's exact name (case and spaces aside) picks one, else the row is
    refused, saying why. The restore's rows carry the firm its firm step found, so they always match.
"""

from datetime import date

from django.contrib.auth.models import User
from django.test import TestCase
from django.urls import reverse
from rest_framework.test import APIClient

from billing.models import Business, Customer, FiledPeriod, Invoice
from billing.services.ai_import import our_firm
from billing.services.gstr2a_import import import_file, preview_file
from billing.tests.test_base import BaseAPITestCase
from billing.tests.test_gstr2a_import import portal_file

GSTIN = "08VRHFA2322D1ZI"
OLD, NEW = "KIRAN GOLD HOUSE", "KIRAN GOLD HOUSE PVT LTD"
GOLD = {"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 1, "rate": 10000, "cgst": 150, "sgst": 150,
        "igst": 0, "amount": 10300}


class RenamedBook(BaseAPITestCase):
    """A book with a firm and its bills, some in filed months, and its backup's rows."""

    def setUp(self):
        super().setUp()
        self.firm = Business.objects.create(name=OLD, gst_number=GSTIN, state_name="RAJASTHAN")
        Customer.objects.create(name="JAIPUR BULLION", gst_number="08BBBBB0000B1Z5", state_name="RAJASTHAN")
        # The backup: each bill as the web's backupInvoiceToImportRow sends it, under the firm's name then.
        self.backup = [self._row(f"K-{n}", date(2026, month, 10)) for n, month in enumerate((4, 4, 5, 6, 7), 1)]
        self.backup.append(self._row("J-7", date(2026, 5, 12), kind="INWARD", customer="JAIPUR BULLION",
                                     gst="08BBBBB0000B1Z5"))
        booked = self._restore(self.backup)
        self.assertEqual((booked["created"], booked["errors"]), (6, []), booked)
        for month in (4, 5):
            FiledPeriod.objects.create(business=self.firm, year=2026, month=month)

    def _row(self, number, day, kind="OUTWARD", customer="WALK-IN", gst="", firm=OLD, firm_gstin=GSTIN):
        return {"invoiceNumber": number, "invoice_date": day.isoformat(), "customerName": customer, "customerGST": gst,
                "partyName": customer, "partyAddress": "", "partyGstin": gst, "partyState": "",
                "firmName": firm, "firmGSTIN": firm_gstin, "type": kind, "total": GOLD["amount"], "items": [GOLD]}

    def _restore(self, rows, client=None):
        r = (client or self.client).post(reverse("bulk-invoice-import"), {"invoices": rows}, format="json")
        self.assertEqual(r.status_code, 201, getattr(r, "data", None))
        return r.data

    def _book(self):
        return (Business.objects.filter(gst_number=GSTIN).count(), Business.objects.count(),
                Invoice.objects.filter(business__gst_number=GSTIN).count(),
                sorted(FiledPeriod.objects.values_list("business__name", "month")))

    def _owner(self):
        owner = APIClient()
        owner.force_authenticate(User.objects.create_superuser(username="owner", password="pw", email="o@x"))
        return owner


class RestoreAfterRenameTest(RenamedBook):
    """The probe's own case: a book with a firm and its bills, some in filed months; backed up; the firm renamed with
    its GSTIN kept; restored. As the admin (the base user) and as the owner (the superuser)."""

    def _check(self, client):
        r = client.patch(reverse("business-detail", args=[self.firm.pk]), {"name": NEW}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        before = self._book()
        # What the firm step reads: the firm on file of the backup's GSTIN, under its new name, so it posts none.
        listed = client.get(reverse("business-list")).data
        listed = listed["results"] if isinstance(listed, dict) else listed
        self.assertEqual([b["name"] for b in listed if b["gst_number"] == GSTIN], [NEW])
        # The rows as the restore sends them, naming the firm it found; and as the backup names it, the old name.
        for firm in (NEW, OLD):
            with self.subTest(firm=firm):
                data = self._restore([{**row, "firmName": firm} for row in self.backup], client)
                self.assertEqual((data["created"], data["errors"], data["already_on_file_count"]), (0, [], 6), data)
                self.assertEqual(self._book(), before)
        # One firm of the GSTIN (and the base's own), its 6 bills, its 2 filed months.
        self.assertEqual(before, (1, 2, 6, [(NEW, 4), (NEW, 5)]))

    def test_as_the_admin(self):
        self._check(self.client)

    def test_as_the_owner(self):
        self._check(self._owner())

    def test_a_firm_made_since_with_the_gstin_takes_none_of_its_rows(self):
        # A second firm of the GSTIN made after the bills (the old restore's, of the old name, or a branch kept under
        # one registration): the newest firm of a GSTIN took every row, so a restore naming the renamed firm booked its
        # whole book again under the newer one.
        self.firm.name = NEW
        self.firm.save()
        branch = Business.objects.create(name=OLD, gst_number=GSTIN, state_name="RAJASTHAN")
        before = self._book()
        data = self._restore([{**row, "firmName": NEW} for row in self.backup])
        self.assertEqual((data["created"], data["errors"], data["already_on_file_count"]), (0, [], 6), data)
        self.assertEqual((self._book(), Invoice.objects.filter(business=branch).count()), (before, 0))


class SecondFirmOfTheOldNameTest(RenamedBook):
    """The scoped re-check's RR-1: after the rename, a second firm of the old name and the same GSTIN, holding none of
    the bills (a tab still running the old restore, the firm form's "Warn, then allow", a script, or what an earlier
    doubling left). The restore's rows name it exactly, so they go to it, and every on-file check went by the firm:
    the whole book was booked again under it, filed months included (479 bills became 563 in the browser). One GSTIN
    files one return, so a bill on file under any firm of the row's firm's GSTIN is on file when it is the same bill
    (number, date and party), and a month filed for one is filed for all. Each firm keeps its own number series, as
    the bill form numbers it (the walkthrough re-check's WK-1)."""

    def setUp(self):
        super().setUp()
        self.assertEqual(self.client.patch(reverse("business-detail", args=[self.firm.pk]), {"name": NEW},
                                           format="json").status_code, 200)
        r = self.client.post(reverse("business-list"), {"name": OLD, "gst_number": GSTIN, "state_name": "RAJASTHAN",
                                                        "address": "Jaipur", "mobile_number": "9876543210"},
                             format="json")
        self.assertEqual(r.status_code, 201, r.data)
        self.twin = Business.objects.get(pk=r.data["id"])

    def test_the_restore_books_nothing_again(self):
        before = self._book()
        data = self._restore(self.backup)
        self.assertEqual((data["created"], data["errors"], data["already_on_file_count"]), (0, [], 6), data)
        self.assertEqual((self._book(), Invoice.objects.filter(business=self.twin).count()), (before, 0))
        self.assertIn(f"Invoice K-1 of 10-04-2026: skipped, already on file for {NEW}.", data["already_on_file"])
        self.assertIn("Invoice J-7: skipped, already on file as J-7 of 12-05-2026 from JAIPUR BULLION.",
                      data["already_on_file"])

    def test_a_sale_number_the_other_firm_used_in_the_year_is_this_firms_own(self):
        # Each firm numbers its own sales, as the bill form and the database do (WK-1): RR-1 refused it.
        data = self._restore([self._row("K-1", date(2026, 8, 10))])
        self.assertEqual((data["created"], data["errors"]), (1, []), data)
        self.assertEqual(Invoice.objects.get(invoice_number="K-1", invoice_date=date(2026, 8, 10)).business, self.twin)
        # Its own firm's number used that year is still refused.
        data = self._restore([self._row("K-1", date(2026, 9, 10))])
        self.assertEqual((data["created"], data["errors"]), (0, [(
            f"Invoice K-1: {OLD} already used this number in the same financial year, on another date. Renumber it "
            "in the sheet.")]), data)

    def test_a_month_filed_for_the_other_firm_is_locked(self):
        data = self._restore([self._row("K-9", date(2026, 5, 20))])
        self.assertEqual((data["created"], data["errors"]), (0, [
            f"Invoice K-9: its month is filed & locked for {NEW} — unlock on the GST page to import it."]), data)

    def test_another_partys_sale_of_that_date_and_number_under_the_other_firm_is_not_on_file(self):
        # Not the same bill: another party's (WK-1). RR-1 refused it as the other firm's number. (June: not filed.)
        data = self._restore([self._row("K-4", date(2026, 6, 10), customer="RAMESH SONI")])
        self.assertEqual((data["created"], data["errors"]), (1, []), data)
        self.assertEqual(Invoice.objects.get(invoice_number="K-4", business=self.twin).party_name, "RAMESH SONI")
        # Under its own firm, the clash is refused, naming the bill on file.
        data = self._restore([self._row("K-4", date(2026, 6, 10), customer="SURESH")])
        self.assertEqual((data["created"], data["errors"]), (0, [(
            f"Invoice K-4 of 10-06-2026: {OLD} has another bill K-4 of that date on file, to RAMESH SONI. Renumber it "
            "in the sheet.")]), data)

    def test_a_new_bill_still_goes_to_the_firm_it_names(self):
        data = self._restore([self._row("K-10", date(2026, 8, 10))])
        self.assertEqual((data["created"], data["errors"]), (1, []), data)
        self.assertEqual(Invoice.objects.get(invoice_number="K-10").business, self.twin)


class BranchBookTest(BaseAPITestCase):
    """The walkthrough re-check's WK-1: a branch kept under the head firm's GSTIN (the firm form's "Warn, then
    allow"), each firm numbering its own sales from 1, as the bill form numbers them. Since RR-1 bulk import read the
    two firms as one book: a restore onto an emptied book brought back 2 of these 4, the branch's bill 1 "the file has
    it twice" and its bill 2 "the file numbers another bill 2". Across the firms of one GSTIN a bill is on file only
    when it is the same bill; the number series is each firm's own."""

    HEAD, BRANCH = "KIRAN GOLD HOUSE", "KIRAN GOLD HOUSE BRANCH"

    def setUp(self):
        super().setUp()
        self.head = Business.objects.create(name=self.HEAD, gst_number=GSTIN, state_name="RAJASTHAN")
        self.branch = Business.objects.create(name=self.BRANCH, gst_number=GSTIN, state_name="RAJASTHAN")
        self.rows = [self._row(self.HEAD, "1", "2026-04-01", "WALK-IN"),
                     self._row(self.BRANCH, "1", "2026-04-01", "WALK-IN"),
                     self._row(self.HEAD, "2", "2026-04-05", "SURESH"),
                     self._row(self.BRANCH, "2", "2026-04-02", "RAMESH")]

    def _row(self, firm, number, day, customer):
        return {"invoiceNumber": number, "invoice_date": day, "customerName": customer, "customerGST": "",
                "partyName": customer, "partyAddress": "", "partyGstin": "", "partyState": "", "firmName": firm,
                "firmGSTIN": GSTIN, "type": "OUTWARD", "total": GOLD["amount"], "items": [GOLD]}

    def _restore(self, rows):
        r = self.client.post(reverse("bulk-invoice-import"), {"invoices": rows}, format="json")
        self.assertEqual(r.status_code, 201, getattr(r, "data", None))
        return r.data

    def _book(self):
        return sorted(Invoice.objects.filter(business__gst_number=GSTIN).values_list("business__name", "invoice_number"))

    def test_a_restore_onto_an_emptied_book_brings_back_all_four(self):
        data = self._restore(self.rows)
        self.assertEqual((data["created"], data["errors"], data["already_on_file_count"]), (4, [], 0), data)
        self.assertEqual(self._book(), [(self.HEAD, "1"), (self.HEAD, "2"), (self.BRANCH, "1"), (self.BRANCH, "2")])
        # Restored again over it, each is on file, under its own firm.
        data = self._restore(self.rows)
        self.assertEqual((data["created"], data["errors"], data["already_on_file_count"]), (0, [], 4), data)
        self.assertEqual(len(self._book()), 4)

    def test_a_firms_own_repeat_and_reuse_are_still_refused(self):
        rows = [self._row(self.BRANCH, "1", "2026-04-01", "WALK-IN"),
                self._row(self.BRANCH, "1", "2026-04-01", "WALK-IN"),
                self._row(self.BRANCH, "2", "2026-04-02", "RAMESH"),
                self._row(self.BRANCH, "2", "2026-04-09", "SURESH")]
        data = self._restore(rows)
        self.assertEqual((data["created"], data["errors"]), (2, [
            "Invoice 1 of 01-04-2026: the file has it twice; the second was left out.",
            ("Invoice 2 of 09-04-2026 for SURESH: the file numbers another bill 2 in the same financial year "
             "(02-04-2026, RAMESH). Renumber one of them.")]), data)


class GstinNowAnotherFirmsTest(RenamedBook):
    """The scoped re-check's RR-4: in the backup, KIRAN carried a GSTIN that is now MEERA's (copied by mistake and
    corrected since, or shared by the two then). One firm of a GSTIN was that firm whatever the row named it, so the
    rows went to MEERA, though a firm named exactly KIRAN GOLD HOUSE is on file, and KIRAN's bills were booked again
    under MEERA. Neither is taken, and the words name both."""

    def setUp(self):
        super().setUp()
        self.firm.gst_number = "08AAGPL3375F1ZO"
        self.firm.save()
        self.meera = Business.objects.create(name="MEERA ORNAMENTS", gst_number=GSTIN, state_name="RAJASTHAN")

    def test_neither_firm_is_taken_and_the_words_name_both(self):
        data = self._restore(self.backup)
        self.assertEqual((data["created"], data["already_on_file_count"]), (0, 0), data)
        self.assertEqual(data["errors"][0], (
            f"Invoice K-1: GSTIN {GSTIN} is MEERA ORNAMENTS's, but this row names {OLD}, another of your firms: correct "
            "the firm's name or GSTIN in the file."))
        self.assertEqual(len(data["errors"]), 6)
        self.assertEqual(Invoice.objects.filter(business=self.meera).count(), 0)

    def test_a_row_naming_the_gstins_firm_still_goes_to_it(self):
        data = self._restore([self._row("M-1", date(2026, 8, 10), firm="MEERA ORNAMENTS")])
        self.assertEqual((data["created"], data["errors"]), (1, []), data)
        self.assertEqual(Invoice.objects.get(invoice_number="M-1").business, self.meera)


class SharedGstinRowTest(BaseAPITestCase):
    """Rule 2: two firms on file with a row's GSTIN. The row's exact name wins, case and spaces aside; naming neither,
    the row is refused with words that say why. The newest firm of the GSTIN took it, quietly."""

    def setUp(self):
        super().setUp()
        self.head = Business.objects.create(name=OLD, gst_number=GSTIN, state_name="RAJASTHAN")
        self.pvt = Business.objects.create(name=NEW, gst_number=GSTIN, state_name="RAJASTHAN")

    def _sent(self, firm, gstin=GSTIN, number="S-1"):
        row = {"invoiceNumber": number, "invoice_date": "2026-05-10", "customerName": "WALK-IN", "customerGST": "",
               "firmName": firm, "firmGSTIN": gstin, "type": "OUTWARD", "total": GOLD["amount"], "items": [GOLD]}
        r = self.client.post(reverse("bulk-invoice-import"), {"invoices": [row]}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        booked = Invoice.objects.filter(invoice_number=number).first()
        return (booked.business.name if booked else None), r.data["errors"]

    def test_the_exact_name_wins(self):
        self.assertEqual(self._sent(OLD), (OLD, []))
        self.assertEqual(self._sent("  kiran gold  house ", number="S-2"), (OLD, []))

    def test_naming_neither_is_refused_saying_why(self):
        self.assertEqual(self._sent("KIRAN JEWELLERS"), (None, [(
            f"Invoice S-1: two firms have GSTIN {GSTIN} ({OLD}, {NEW}), and this row names neither: correct the firm's "
            "name in the file.")]))

    def test_three_firms_naming_none(self):
        Business.objects.create(name="KIRAN BRANCH", gst_number=GSTIN.lower(), state_name="RAJASTHAN")
        self.assertEqual(self._sent("KIRAN JEWELLERS")[1], [(
            f"Invoice S-1: 3 firms have GSTIN {GSTIN} ({OLD}, {NEW}, KIRAN BRANCH), and this row names none of them: "
            "correct the firm's name in the file.")])


class GstinReadNormalizedTest(BaseAPITestCase):
    """Rule 1: a file's firm GSTIN is compared upper-cased with the spaces out, and one firm of it is that firm, whatever
    the file names it. Nothing new is made and its name isn't changed."""

    def test_a_gstin_with_spaces_or_small_letters_finds_the_renamed_firm(self):
        firm = Business.objects.create(name=NEW, gst_number=" 08vrhfa2322d1zi", state_name="RAJASTHAN")
        for n, gstin in enumerate(("08VRHFA 2322D1ZI", "08vrhfa2322d1zi ", GSTIN)):
            with self.subTest(gstin=gstin):
                row = {"invoiceNumber": f"G-{n}", "invoice_date": "2026-05-10", "customerName": "WALK-IN",
                       "customerGST": "", "firmName": "SHREE KIRAN JEWELS", "firmGSTIN": gstin, "type": "OUTWARD",
                       "total": GOLD["amount"], "items": [GOLD]}
                r = self.client.post(reverse("bulk-invoice-import"), {"invoices": [row]}, format="json")
                self.assertEqual((r.data["created"], r.data["errors"]), (1, []), r.data)
                self.assertEqual(Invoice.objects.get(invoice_number=f"G-{n}").business, firm)
        self.assertEqual(list(Business.objects.exclude(pk=self.business.pk).values_list("name", flat=True)), [NEW])


class OtherDoorsTest(TestCase):
    """The other doors that find a firm from a file. AI import (and Inward Bills' read, through our_firm): of firms
    sharing the GSTIN read, the one the bill names, else none, for the person to pick on the card. GSTR-2A's recipient:
    compared upper-cased with the spaces out; two firms of it refuse the file, which names a GSTIN only."""

    def test_ai_import_takes_the_firm_the_bill_names(self):
        firms = [Business.objects.create(name=n, gst_number=GSTIN, state_name="RAJASTHAN") for n in (OLD, NEW)]
        self.assertEqual(our_firm(firms, GSTIN, "M/s Kiran Gold House Pvt. Ltd."), (firms[1], "gstin"))
        self.assertEqual(our_firm(firms, GSTIN, "KIRAN GOLD HOUSE"), (firms[0], "gstin"))
        self.assertEqual(our_firm(firms, GSTIN, "KIRAN JEWELLERS"), (None, None))
        self.assertEqual(our_firm(firms[:1], GSTIN, "KIRAN JEWELLERS"), (firms[0], "gstin"))

    def test_gstr2a_finds_its_firm_by_the_gstin_normalized(self):
        firm = Business.objects.create(name="LODHA JEWELLERS", gst_number="08abcde1234a1z5 ", state_name="RAJASTHAN")
        self.assertEqual(preview_file(portal_file(), filename="2A.xlsx").matched_business_id, firm.pk)

    def test_gstr2a_refuses_a_gstin_two_firms_share(self):
        for name in ("LODHA JEWELLERS", "LODHA JEWELLERS BRANCH"):
            Business.objects.create(name=name, gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")
        result = import_file(portal_file(), filename="2A.xlsx", dry_run=False)
        self.assertEqual((result.created_invoices, Invoice.objects.count()), (0, 0))
        self.assertEqual(result.errors, [(
            "Two firms have GSTIN 08ABCDE1234A1Z5 (LODHA JEWELLERS, LODHA JEWELLERS BRANCH): a GSTR-2A file names only "
            "the GSTIN, so it can't say which firm's purchases these are. Nothing was imported.")])
