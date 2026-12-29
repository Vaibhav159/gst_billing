"""The import pages' own files, through the CSV import (P2-G3).

The customer and product pages rejected their own samples, for their headings and as .xlsx (A-09); a customer's
mobile came back "9000000101.0" and its State as typed, which the API then refused, and one bad row rolled the file
back after counting the rest as created (A-26). Invoices come in through bulk import, as an .xlsx's do: the CSV
invoice route was a weaker twin of it (review of P2-G3a, R0). What was saved with a caveat is said in `notes`, apart
from the rows refused, which the web shows as a failure (review of P2-G3a).
"""

import io
import zipfile
from decimal import Decimal
from unittest import mock

from django.db import IntegrityError
from django.urls import reverse
from openpyxl import Workbook

from billing.models import Business, Customer, Product
from billing.tax_rules import slab_names
from billing.tests.test_base import BaseAPITestCase


def xlsx(rows, title="Sheet", *others):
    wb = Workbook()
    wb.active.title = title
    for row in rows:
        wb.active.append(row)
    for other in others:
        wb.create_sheet(other)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


class CsvImportCase(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.firm = Business.objects.create(name="CSV FIRM", gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")

    def _upload(self, kind, content, name="file.csv", firm=True):
        from django.core.files.uploadedfile import SimpleUploadedFile

        data = {"file": SimpleUploadedFile(name, content)}
        if kind:
            data["type"] = kind
        if firm:
            data["business_id"] = self.firm.id
        return self.client.post(reverse("csv-import"), data, format="multipart")

    def _customers(self, *names):
        return dict(Customer.objects.filter(name__in=names).values_list("name", "mobile_number"))


class CsvPagesTest(CsvImportCase):
    def test_the_customer_pages_own_headings_are_read(self):
        # The second row's blank mobile made pandas read the column as numbers: "9000000101.0".
        csv = (b"Name,GST Number,PAN,Mobile,Email,State,Address\n"
               b"Rajesh Kumar,27AABCK5461H1ZI,AABCK5461H,9000000101,raj@mail.com,Maharashtra,123 Main St\n"
               b"Walk In,,,,,,\n")
        r = self._upload("customer", csv)
        self.assertEqual(r.status_code, 201, r.data)
        c = Customer.objects.get(name="Rajesh Kumar")
        # Every cell as text, the State as the GST list spells it (A-26).
        self.assertEqual((c.gst_number, c.pan_number, c.mobile_number, c.email, c.state_name, c.address),
                         ("27AABCK5461H1ZI", "AABCK5461H", "9000000101", "raj@mail.com", "MAHARASHTRA", "123 Main St"))
        self.assertIn(self.firm, c.businesses.all())
        self.assertEqual((r.data["errors"], r.data["notes"]), ([], []))

    def test_a_customer_file_as_xlsx_is_read(self):
        content = xlsx([["Name", "Mobile", "State"], ["Kamla Devi", 9000000102, "rajasthan"]])
        r = self._upload("customer", content, name="customers.xlsx")
        self.assertEqual(r.status_code, 201, r.data)
        c = Customer.objects.get(name="Kamla Devi")
        self.assertEqual((c.mobile_number, c.state_name), ("9000000102", "RAJASTHAN"))
        self.assertEqual(r.data["notes"], [])  # one sheet: no others to speak of (review of P2-G3a's round 2, N5)

    def test_a_state_the_gst_list_doesnt_know_is_left_blank_and_said(self):
        # Said as a note: the customer is saved, and the web shows any error as a failure (review of P2-G3a).
        r = self._upload("customer", b"Name,State\nRamesh,Atlantis\n")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(Customer.objects.get(name="Ramesh").state_name or "", "")
        self.assertEqual(r.data["errors"], [])
        self.assertEqual(r.data["notes"],
                         ["Customer 'Ramesh': its State 'Atlantis' isn't one the GST list knows; left blank."])

    def test_a_gstin_that_fails_its_check_digit_is_said(self):
        # A-11's twin (full review of PR 2, R3-I4): one character mistyped, "08ABCDE1234F1Z9" (its check digit is 0),
        # was saved on the customer unwarned, and every B2B bill to them filed under it. Saved as given, and said.
        r = self._upload("customer", b"Name,GST Number\nShree Suppliers,08ABCDE1234F1Z9\nRight One,27AABCK5461H1ZI\n")
        self.assertEqual((r.status_code, r.data["customers_created"], r.data["errors"]), (201, 2, []), r.data)
        self.assertEqual(Customer.objects.get(name="Shree Suppliers").gst_number, "08ABCDE1234F1Z9")
        self.assertEqual(r.data["notes"], [("Customer 'Shree Suppliers': its GSTIN 08ABCDE1234F1Z9 fails its check "
                                            "digit, so it may be mistyped. Saved as given; check it.")])

    def test_i4_a_gstin_with_a_stray_character_is_saved_and_noted_not_a_500(self):
        # 15 characters, two digits first: has_gstin takes it, and validate refuses its format before any check digit.
        # Asked for its check digit again, "-" was no character check_digit reads, and the whole file was a 500, every
        # good row with it (re-check RC1-1). Saved as given, and said, as before R3-I4.
        r = self._upload("customer", b"Name,GST Number\nShree Suppliers,08ABCDE1234F1-Z\nRight One,27AABCK5461H1ZI\n")
        self.assertEqual((r.status_code, r.data["customers_created"], r.data["errors"]), (201, 2, []), r.data)
        self.assertEqual(Customer.objects.get(name="Shree Suppliers").gst_number, "08ABCDE1234F1-Z")
        self.assertEqual(r.data["notes"], [("Customer 'Shree Suppliers': its GSTIN 08ABCDE1234F1-Z isn't valid (That "
                                            "doesn't match the GSTIN format (e.g. 08AAGPL3375F1ZO)). Saved as given; check it.")])

    def test_one_bad_customer_row_costs_only_that_row(self):
        # An address past the column's 255 characters: on Postgres the file rolled back after counting the rest.
        csv = ("Name,Address\nGood One,Shop 1\nBad One," + "A" * 300 + "\nGood Two,Shop 3\n").encode()
        r = self._upload("customer", csv)
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(set(self._customers("Good One", "Bad One", "Good Two")), {"Good One", "Good Two"})
        self.assertEqual(r.data["customers_created"], 2)
        # What was cut is marked so (review of P2-G3a, S3).
        self.assertEqual(r.data["errors"], [(f"Customer 'Bad One': its Customer Address '{'A' * 20}...' is longer "
                                             "than 255 characters. Row skipped.")])

    def test_no_firm_picked_for_customers_says_so_in_plain_words(self):
        r = self._upload("customer", b"Name\nX\n", firm=False)
        self.assertEqual(r.status_code, 400, r.data)
        self.assertEqual(r.data["error"], "Pick the firm these customers belong to.")

    def test_the_product_pages_own_headings_are_read(self):
        r = self._upload("product", b"Product Name,HSN Code,GST Rate (%),Description\nDiamond Ring,71131910,3,22K gold ring\n",
                         firm=False)
        self.assertEqual(r.status_code, 201, r.data)
        p = Product.objects.get(name="Diamond Ring")
        self.assertEqual((p.hsn_code, p.gst_tax_rate, p.description), ("71131910", Decimal("0.03"), "22K gold ring"))

    def test_a_product_file_as_xlsx_keeps_its_hsn_as_typed(self):
        content = xlsx([["Product Name", "HSN Code", "GST Rate (%)"], ["Silver Coin", "07113110", "3"]])
        r = self._upload("product", content, name="products.xlsx", firm=False)
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(Product.objects.get(name="Silver Coin").hsn_code, "07113110")

    def test_one_bad_product_row_costs_only_that_row(self):
        # The second row's HSN missing: "1 product created" and a raw database error, and neither saved (A-26).
        r = self._upload("product", b"Product Name,HSN Code,GST Rate (%)\nGold Chain,711319,3\nNo Hsn,,3\nGold Ring,711319,3\n",
                         firm=False)
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(set(Product.objects.values_list("name", flat=True)) & {"Gold Chain", "Gold Ring", "No Hsn"},
                         {"Gold Chain", "Gold Ring"})
        self.assertEqual(r.data["products_created"], 2)
        self.assertEqual(r.data["errors"], ["Product 'No Hsn': its HSN code is blank. Row skipped."])

    def test_an_hsn_gstr1_wont_take_is_saved_and_noted(self):
        # PR 1's rule (C-19), its hand-on to PR 2: GSTR-1 takes HSN codes of 4, 6 or 8 digits, and "71131" went into
        # the portal file unremarked. Warned, not refused: the products API takes any HSN, and this file is how an old
        # book's products come back. A code of 4, 6 or 8 digits is no note.
        r = self._upload("product", b"Product Name,HSN Code,GST Rate (%)\nGold Ornaments,71131,3\nSilver Coin,7106,3\n"
                                    b"Gold Chain,711319,3\nDiamond Ring,71131910,3\nSilver Payal,7113110,3\n", firm=False)
        self.assertEqual((r.status_code, r.data["products_created"], r.data["errors"]), (201, 5, []), r.data)
        self.assertEqual(Product.objects.get(name="Gold Ornaments").hsn_code, "71131")
        self.assertEqual(r.data["notes"], ["Product 'Gold Ornaments': HSN 71131 isn't 4, 6 or 8 digits. Saved as given; check it.",
                                           "Product 'Silver Payal': HSN 7113110 isn't 4, 6 or 8 digits. Saved as given; check it."])

    def test_the_names_said_arent_written_into_the_log(self):
        # A-44: the reply names the parties; the log holds the file's name, size and counts.
        csv = (b"Name,GST Number,State,Remarks\nSecret Party,,Atlantis,x\nHidden Name,08ABC,,\n")
        with self.assertLogs("billing", level="DEBUG") as logs:
            r = self._upload("customer", csv)
        self.assertTrue(any("Hidden Name" in e for e in r.data["errors"]), r.data)
        self.assertTrue(any("Secret Party" in n for n in r.data["notes"]), r.data)
        self.assertFalse(any("Secret Party" in line or "Hidden Name" in line for line in logs.output), logs.output)


class DoorTest(CsvImportCase):
    """What the endpoint takes, refused in plain words (review of P2-G3a, R0 and M6)."""

    def test_invoices_and_a_missing_type_are_refused(self):
        # Invoices come in through bulk import, as an .xlsx's do (R0).
        for kind in ("invoice", None):
            with self.subTest(kind=kind):
                r = self._upload(kind, b"invoice_number\n1\n")
                self.assertEqual((r.status_code, r.data["error"]),
                                 (400, "Invalid import type. Must be one of: customer, product"))

    def test_a_file_that_isnt_csv_or_xlsx_is_refused(self):
        r = self._upload("customer", b"This is not a CSV file", name="test.txt")
        self.assertEqual((r.status_code, r.data["error"]), (400, "The file must be a CSV or an Excel (.xlsx) file."))

    def test_an_xls_is_refused_at_the_door(self):
        # It was let in and refused as "'utf-8' codec can't decode byte 0xd0..." (M6).
        r = self._upload("customer", b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 504, name="customers.XLS")
        self.assertEqual((r.status_code, r.data["error"]), (400, "Save it as .xlsx or CSV, then upload it."))

    def test_an_upper_case_extension_is_read(self):
        self.assertEqual(self._upload("customer", b"Name\nRam Lal\n", name="CUSTOMERS.CSV").status_code, 201)
        content = xlsx([["Product Name", "HSN Code", "GST Rate (%)"], ["Gold Coin", "711319", "3"]])
        self.assertEqual(self._upload("product", content, name="Products.XLSX", firm=False).status_code, 201)
        self.assertTrue(Customer.objects.filter(name="Ram Lal").exists())
        self.assertTrue(Product.objects.filter(name="Gold Coin").exists())

    def test_a_file_that_cant_be_read_says_so_plainly(self):
        # A zip that isn't a workbook ("Missing optional dependency 'odfpy'"), and a CSV in neither UTF-8 nor
        # Windows-1252: the reason is the log's.
        book = io.BytesIO()
        with zipfile.ZipFile(book, "w") as z:
            z.writestr("content.xml", "<x/>")
        for name, content, reason in (("customers.xlsx", book.getvalue(), "KeyError"),
                                      ("customers.csv", b"Name\nRam \x81\n", "UnicodeDecodeError")):
            with self.subTest(name=name), self.assertLogs("billing", level="WARNING") as logs:
                r = self._upload("customer", content, name=name)
                self.assertEqual((r.status_code, r.data["error"]),
                                 (400, "This file couldn't be read as a CSV or an .xlsx file."))
                self.assertTrue(any(f"An import file couldn't be read: {reason}" in line for line in logs.output),
                                logs.output)

    def test_a_locked_workbook_is_asked_for_without_its_password(self):
        # An old .xls under another name, or a workbook with a password: "couldn't be read", though the check knew
        # which (review of P2-G3a's fix round 2, S-b).
        r = self._upload("customer", b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 504, name="locked.xlsx")
        self.assertEqual((r.status_code, r.data["error"]), (400, (
            "This file is an old .xls, or a workbook locked with a password. Remove its password, or save it as .xlsx "
            "or CSV, then upload it.")))

    def test_a_line_with_more_cells_than_headings_is_named(self):
        # A comma in an address, unquoted: the file was "couldn't be read", with no word of where (S-a).
        r = self._upload("customer", b"Name,Address\nShyam,Shop 3\nRam Lal,12, MG Road\n")
        self.assertEqual((r.status_code, r.data["error"]), (400, (
            "Line 3 has more cells than the headings. Put a value with a comma in it in quotes, or take out the "
            "extra cell.")))

    def test_a_csv_saved_by_windows_or_with_a_bom_is_read(self):
        # An en dash or a curly apostrophe refused a Windows-1252 file whole (M6).
        self._upload("customer", "Name,State\nRam – Jewellers,Rajasthan\n".encode("cp1252"))
        r = self._upload("customer", "\ufeffSr No,Name,State\n1,Shyam’s Gold,Rajasthan\n".encode())
        self.assertEqual(set(self._customers("Ram – Jewellers", "Shyam’s Gold")), {"Ram – Jewellers", "Shyam’s Gold"})
        self.assertEqual(r.data["notes"], ["Not read: the column Sr No."])  # not "\ufeffSr No"


class ReadingTest(CsvImportCase):
    """How a file's columns, rows and sheets are read (review of P2-G3a, M1, S1, S2 and S6)."""

    def test_two_columns_read_as_one_field_refuse_the_file(self):
        # The later one won: "Mobile,Phone" with Phone blank stored no mobile (M1).
        r = self._upload("customer", b"Name,Mobile,Phone\nRam Lal,9000000101,\n")
        self.assertEqual((r.status_code, r.data["error"]), (400, ("The columns 'Mobile' and 'Phone' are both read as "
                                                                  "the mobile number. Keep one of them.")))
        self.assertFalse(Customer.objects.filter(name="Ram Lal").exists())
        r = self._upload("product", b"name,Product Name,HSN Code\nRing,Diamond Ring 22K,711319\n", firm=False)
        self.assertEqual((r.status_code, r.data["error"]), (400, ("The columns 'name' and 'Product Name' are both "
                                                                  "read as the product name. Keep one of them.")))

    def test_columns_not_read_are_said(self):
        # Tally's "GSTIN/UIN" was dropped in silence, and its customers made unregistered (S1).
        r = self._upload("customer", b"Name,GSTIN/UIN,Opening Balance,Remarks\nAnil Gupta,27AABCK5461H1ZI,5000,ok\n")
        self.assertEqual(Customer.objects.get(name="Anil Gupta").gst_number, "27AABCK5461H1ZI")
        self.assertEqual((r.data["errors"], r.data["notes"]), ([], ["Not read: the columns Opening Balance, Remarks."]))
        r = self._upload("product", b"Product Name,HSN Code,Stock\nGold Bar,710813,4\n", firm=False)
        self.assertEqual(r.data["notes"], ["Not read: the column Stock."])

    def test_a_wholly_blank_row_is_no_row(self):
        # Excel's ",," rows were each "Missing customer name. Row skipped." (S2).
        r = self._upload("customer", b"Name,State,Mobile\nRam,Rajasthan,\n,,\n,,\nShyam,,\n")
        self.assertEqual((r.data["customers_created"], r.data["errors"], r.data["notes"]), (2, [], []))
        r = self._upload("product", xlsx([["Product Name", "HSN Code"], ["Gold Bar", "710813"], [None, None],
                                          ["Silver Bar", "710610"]]), name="products.xlsx", firm=False)
        self.assertEqual((r.data["products_created"], r.data["errors"]), (2, []))

    def test_only_the_first_sheet_is_read_and_said(self):
        # A second sheet was left in silence (S6).
        r = self._upload("customer", xlsx([["Name"], ["Ram Lal"]], "Customers", "Old customers"), name="c.xlsx")
        self.assertEqual((r.data["customers_created"], r.data["notes"]),
                         (1, ["Only the first sheet, 'Customers', was read."]))

    def test_an_empty_first_sheet_says_which_sheet_was_read(self):
        # The note was lost with the refusal (review of P2-G3a's fix round 2, S-d).
        r = self._upload("customer", xlsx([], "Sheet1", "Customers"), name="c.xlsx")
        self.assertEqual((r.status_code, r.data["error"]),
                         (400, "The file is empty. Only the first sheet, 'Sheet1', was read."))
        r = self._upload("customer", xlsx([["Customers, April"], ["Ram Lal"]], "Cover", "Customers"), name="c.xlsx")
        self.assertEqual((r.status_code, r.data["error"]),
                         (400, "Missing required fields in the file: Name. Only the first sheet, 'Cover', was read."))

    def test_a_column_with_no_heading_is_said_only_when_it_holds_something(self):
        # Excel's trailing ",," columns are nothing; one with values in it is a column not read (S1; round 2, N5).
        self.assertEqual(self._upload("customer", b"Name,,State,\nRam Lal,,Rajasthan,\n").data["notes"], [])
        r = self._upload("customer", b"Name,,State\nShyam,regular,Rajasthan\n")
        self.assertEqual(r.data["notes"], ["Not read: a column with no heading."])
        # Two are said as two (re-review of P2-G3a's fix round 2, M-3).
        r = self._upload("customer", b"Name,,State,\nKamla Devi,x,Rajasthan,y\n")
        self.assertEqual(r.data["notes"], ["Not read: 2 columns with no heading."])

    def test_a_cell_is_read_without_the_spaces_round_it(self):
        self._upload("customer", b"Name,Email,State\n  Ram Lal  , ram@mail.com ,  Rajasthan \n")
        c = Customer.objects.get(name="Ram Lal")
        self.assertEqual((c.email, c.state_name), ("ram@mail.com", "RAJASTHAN"))

    def test_a_cell_is_read_as_typed(self):
        # Not as pandas' "missing": "NA" read as blank (keep_default_na) (review of P2-G3a, M11).
        self._upload("customer", b"Name,Address\nKamla Devi,NA\n")
        self.assertEqual(Customer.objects.get(name="Kamla Devi").address, "NA")


class CustomerRowsTest(CsvImportCase):
    """A customer's values as the app keeps them (review of P2-G3a, M7, S4 and S5)."""

    def test_a_mobile_is_its_ten_digits_and_an_email_an_email_else_left_blank_and_said(self):
        # "+91 98765 43210" cost the whole customer; "098765 43210" and "raj@mail" were stored, and the customer then
        # couldn't be saved from its edit page or the API (M7).
        csv = (b"Name,Mobile,Email\nRam Lal,+91 98765 43210,ram@mail.com\nShyam,098765 43211,\nMohan,0141 2345678,\n"
               b"Sohan,,raj@mail\n")
        r = self._upload("customer", csv)
        self.assertEqual((r.data["customers_created"], r.data["errors"]), (4, []))
        self.assertEqual(self._customers("Ram Lal", "Shyam", "Mohan", "Sohan"),
                         {"Ram Lal": "9876543210", "Shyam": "9876543211", "Mohan": None, "Sohan": None})
        self.assertEqual((Customer.objects.get(name="Ram Lal").email, Customer.objects.get(name="Sohan").email),
                         ("ram@mail.com", None))
        self.assertEqual(r.data["notes"], [
            # A landline, "0141 2345678", is no mobile.
            ("Customer 'Mohan': its mobile '0141 2345678' isn't a 10-digit mobile number starting with 6, 7, 8 or 9; "
             "left blank."),
            "Customer 'Sohan': its email 'raj@mail' isn't an email address; left blank."])

    def test_the_state_comes_from_a_code_or_else_the_gstin(self):
        # As bulk import takes it (S4); "&" read as "and" (review of P2-G3a, M11).
        csv = b"Name,GST Number,State\nAnil Gupta,27AABCK5461H1ZI,\nKamla Devi,,27\nRaju,,8\nVeer,,Jammu & Kashmir\n"
        r = self._upload("customer", csv)
        self.assertEqual(dict(Customer.objects.filter(name__in=("Anil Gupta", "Kamla Devi", "Raju", "Veer"))
                              .values_list("name", "state_name")),
                         {"Anil Gupta": "MAHARASHTRA", "Kamla Devi": "MAHARASHTRA", "Raju": "RAJASTHAN",
                          "Veer": "JAMMU AND KASHMIR"})
        self.assertEqual((r.data["errors"], r.data["notes"]), ([], []))

    def test_a_customer_on_file_is_linked_to_the_firm_and_said(self):
        # "already exists. Row skipped." and left off the firm, whose invoices then couldn't find it (S5).
        other = Business.objects.create(name="OTHER FIRM", gst_number="08ABCDE1234A2Z4", state_name="RAJASTHAN")
        anil = Customer.objects.create(name="ANIL GUPTA", mobile_number="9000000105", state_name="RAJASTHAN")
        anil.businesses.add(other)
        Customer.objects.create(name="KAMLA DEVI").businesses.add(self.firm)
        r = self._upload("customer", b"Name,Mobile\nanil gupta,9000000999\nKamla Devi,\n")
        self.assertEqual((r.status_code, r.data["customers_created"], r.data["errors"]), (201, 0, []))
        self.assertEqual(r.data["notes"], ["ANIL GUPTA is on file already; linked to CSV FIRM.",
                                           "KAMLA DEVI is on file already."])
        anil.refresh_from_db()
        self.assertEqual((set(anil.businesses.all()), anil.mobile_number), ({other, self.firm}, "9000000105"))
        self.assertEqual(Customer.objects.filter(name__iexact="anil gupta").count(), 1)

    def test_a_customer_on_file_under_another_gstin_is_refused(self):
        # Its Mumbai branch was linked as the Jaipur record, the Mumbai GSTIN dropped without a word; bulk import
        # refuses it so (review of M26; review of P2-G3a's fix round 2, N3), in a customer's words: it said "this bill's
        # GSTIN" and "the supplier" (re-review of P2-G3a's fix round 2, S-1).
        other = Business.objects.create(name="OTHER FIRM", gst_number="08ABCDE1234A2Z4", state_name="RAJASTHAN")
        jaipur = Customer.objects.create(name="SHREE JEWELLERS", gst_number="08AAAAA0000A1Z5", state_name="RAJASTHAN")
        jaipur.businesses.add(other)
        r = self._upload("customer", b"Name,GST Number,State\nShree Jewellers,27AAAAA0000A1Z5,Maharashtra\n")
        self.assertEqual((r.data["customers_created"], r.data["notes"]), (0, []))
        self.assertEqual(r.data["errors"], [(
            "Customer 'Shree Jewellers': SHREE JEWELLERS is on file with GSTIN 08AAAAA0000A1Z5, but the file gives "
            "27AAAAA0000A1Z5. If the GSTIN was misread, correct it; if this is another branch, give this customer its "
            "own name. Row skipped.")])
        self.assertEqual(list(jaipur.businesses.all()), [other])

    def test_the_exact_name_is_taken_before_a_case_twin(self):
        twin, exact = Customer.objects.create(name="RAM LAL"), Customer.objects.create(name="Ram Lal")
        r = self._upload("customer", b"Name\nRam Lal\n")
        self.assertEqual(r.data["notes"], ["Ram Lal is on file already; linked to CSV FIRM."])
        self.assertEqual((exact.businesses.count(), twin.businesses.count()), (1, 0))

    def test_an_exact_name_linked_already_beside_a_case_twin_is_said_as_on_file(self):
        # Not "linked to" again: its link is the exact record's, not the twin's (re-review of P2-G3a's fix round 2,
        # M-3).
        Customer.objects.create(name="RAM LAL")
        Customer.objects.create(name="Ram Lal").businesses.add(self.firm)
        r = self._upload("customer", b"Name\nRam Lal\n")
        self.assertEqual(r.data["notes"], ["Ram Lal is on file already."])

    def test_a_customer_on_file_named_twice_is_said_once_and_the_repeat_refused(self):
        Customer.objects.create(name="ANIL GUPTA")
        r = self._upload("customer", b"Name\nAnil Gupta\nANIL GUPTA\n")
        self.assertEqual(r.data["notes"], ["ANIL GUPTA is on file already; linked to CSV FIRM."])
        self.assertEqual(r.data["errors"], ["Customer 'ANIL GUPTA': the file has it twice; the second was left out."])

    def test_a_customer_twice_in_the_file_is_said(self):
        r = self._upload("customer", b"Name,Mobile\nRam Lal,9000000101\nram lal,9000000102\n")
        self.assertEqual(r.data["customers_created"], 1)
        self.assertEqual(r.data["errors"], ["Customer 'ram lal': the file has it twice; the second was left out."])
        self.assertEqual(self._customers("Ram Lal", "ram lal"), {"Ram Lal": "9000000101"})

    def test_a_value_past_its_column_is_shown_whole_when_short(self):
        # "..." only when the value was cut (S3).
        r = self._upload("customer", b"Name,PAN,State\nRam Lal,ABCDE1234FX,Atlantis\n")
        self.assertEqual(r.data["errors"], [("Customer 'Ram Lal': its PAN Number 'ABCDE1234FX' is longer than 10 "
                                             "characters. Row skipped.")])
        self.assertEqual(r.data["notes"], [])  # nothing saved, so no State left blank

    def test_a_customer_whose_write_fails_leaves_nothing(self):
        # A savepoint a row (A-26): here its write fails after the customer went in, and the savepoint takes it back;
        # on Postgres, a failed write without one aborted the rest of the file (review of P2-G3a, M11).
        create = Customer.objects.create

        def fail_bad_one(**values):
            customer = create(**values)
            if values["name"] == "Bad One":
                raise IntegrityError("refused")
            return customer

        with mock.patch.object(Customer.objects, "create", side_effect=fail_bad_one):
            r = self._upload("customer", b"Name\nGood One\nBad One\nGood Two\n")
        self.assertEqual(r.data["customers_created"], 2)
        self.assertEqual(set(self._customers("Good One", "Bad One", "Good Two")), {"Good One", "Good Two"})
        self.assertEqual(r.data["errors"], ["Error creating customer 'Bad One': refused"])


class ProductRowsTest(CsvImportCase):
    """The product file's rows (review of P2-G3a, M11)."""

    def _products(self, csv):
        return self._upload("product", csv, firm=False)

    def test_a_blank_rate_is_three_percent(self):
        self._products(b"Product Name,HSN Code,GST Rate (%)\nGold Chain,711319,\n")
        self.assertEqual(Product.objects.get(name="Gold Chain").gst_tax_rate, Decimal("0.03"))

    def test_a_rate_that_isnt_one_costs_only_its_row(self):
        r = self._products(b"Product Name,HSN Code,GST Rate (%)\nOdd,711319,abc\nGold Chain,711319,3\n")
        self.assertEqual(r.data["products_created"], 1)
        self.assertTrue(r.data["errors"][0].startswith("Product 'Odd': its GST rate 'abc' isn't a GST slab"), r.data)

    def test_a_value_past_its_column_costs_only_its_row(self):
        r = self._products(("Product Name,HSN Code\nLong Hsn," + "7" * 300 + "\nGold Chain,711319\n").encode())
        self.assertEqual(r.data["products_created"], 1)
        self.assertEqual(r.data["errors"], [(f"Product 'Long Hsn': its HSN Code '{'7' * 20}...' is longer than 255 "
                                             "characters. Row skipped.")])
        self.assertFalse(Product.objects.filter(name="Long Hsn").exists())

    def test_a_product_on_file_already_is_a_note_not_a_failure(self):
        # The same list uploaded again showed as failed (review of P2-G3a's fix round, as customers are).
        Product.objects.create(name="Gold Chain", hsn_code="711319", gst_tax_rate="0.03")
        r = self._products(b"Product Name,HSN Code\nGold Chain,711319\n")
        self.assertEqual((r.data["products_created"], r.data["errors"]), (0, []))
        self.assertEqual(r.data["notes"], ["Gold Chain is on file already; left as it is."])

    def test_a_product_on_file_named_twice_is_said_once_and_the_repeat_refused(self):
        # It was the same note twice (review of P2-G3a's fix round 2, S-c).
        Product.objects.create(name="Gold Chain", hsn_code="711319", gst_tax_rate="0.03")
        r = self._products(b"Product Name,HSN Code\nGold Chain,711319\nGold Chain,711319\n")
        self.assertEqual(r.data["notes"], ["Gold Chain is on file already; left as it is."])
        self.assertEqual(r.data["errors"], ["Product 'Gold Chain': the file has it twice; the second was left out."])

    def test_a_rate_is_read_once_as_its_text_says(self):
        # Read twice, "10%" was saved as 0.1 and shown as 0.1%, "10" too, and "300%" as 3%: "%" is a percent
        # outright, a number is read by the slab list, and what isn't a slab is refused (review of P2-G3a's fix
        # round 2).
        refused = ("10%", "10", "300%", "300", "0.03%", "0.4%", "%", "3%%", "NaN", "sNaN", "Infinity", "-3")
        taken = (("3%", "0.03"), ("0.25%", "0.0025"), ("3", "0.03"), ("0.03", "0.03"), ("0.25", "0.0025"),
                 ("18 %", "0.18"), ("0%", "0"), ("0.1", "0.001"))
        rows = [(f"Off {i}", rate) for i, rate in enumerate(refused)] + [(f"On {i}", rate) for i, (rate, _) in
                                                                        enumerate(taken)]
        csv = "Product Name,HSN Code,GST Rate (%)\n" + "".join(f"{name},711319,{rate}\n" for name, rate in rows)
        r = self._products(csv.encode())
        self.assertEqual(r.data["errors"], [f"Product 'Off {i}': its GST rate '{rate}' isn't a GST slab "
                                            f"({slab_names()}). Row skipped." for i, rate in enumerate(refused)])
        self.assertEqual(dict(Product.objects.filter(name__startswith="On ").values_list("name", "gst_tax_rate")),
                         {f"On {i}": Decimal(stored) for i, (_, stored) in enumerate(taken)})

    def test_a_product_twice_in_the_file_is_said(self):
        r = self._products(b"Product Name,HSN Code\nGold Chain,711319\nGold Chain,711320\n")
        self.assertEqual(r.data["products_created"], 1)
        self.assertEqual(r.data["errors"], ["Product 'Gold Chain': the file has it twice; the second was left out."])
        self.assertEqual(Product.objects.get(name="Gold Chain").hsn_code, "711319")

    def test_a_product_whose_write_fails_leaves_nothing(self):
        create = Product.objects.create

        def fail_bad_one(**values):
            product = create(**values)
            if values["name"] == "Bad One":
                raise IntegrityError("refused")
            return product

        with mock.patch.object(Product.objects, "create", side_effect=fail_bad_one):
            r = self._products(b"Product Name,HSN Code\nGood One,711319\nBad One,711319\nGood Two,711319\n")
        self.assertEqual(r.data["products_created"], 2)
        self.assertEqual(set(Product.objects.filter(name__in=("Good One", "Bad One", "Good Two"))
                             .values_list("name", flat=True)), {"Good One", "Good Two"})
