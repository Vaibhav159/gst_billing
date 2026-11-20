"""The AI import card's server side (P2-G5a), the reader mocked throughout: the Gemini keys are the owner's.

The card hid the payment mode and State the bill shows (A-30), showed a HEIC photo blank (A-31), answered a number
already used in the year with "internal error (IntegrityError)" (A-17), and let two creates at once book one purchase
twice, its credit twice (A-14).
"""

import contextlib
import io
import threading
from unittest import mock, skipUnless

from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import SimpleTestCase, TestCase, TransactionTestCase
from django.urls import reverse
from PIL import Image
from rest_framework.test import APIClient

from billing.models import Business, Customer, Invoice, Product
from billing.services.ai_import import detect_firm, match_products
from billing.tests.test_ai_create import _client_as
from billing.utils import AIInvoiceProcessor

AARAV = "08ABCDE1234A1Z5"
# Valid GSTINs, their check digits holding, as in test_ai_firm_match.
AARAV_V, KIRAN_V, JAIPUR_V = "08AARAV1234A1ZM", "08KIRAN1234K1ZI", "08JAIPU0000B1Z4"


class ReadsPaymentAndStateTest(SimpleTestCase):
    def test_the_reader_asks_for_them_and_gives_them_the_apps_way(self):
        schema = AIInvoiceProcessor._build_schema().properties
        self.assertIn("payment_mode", schema)
        self.assertIn("customer_state_name", schema)
        read = AIInvoiceProcessor._convert_to_dict({"payment_mode": "UPI", "customer_state_name": "Gujarat",
                                                    "line_items": []})
        self.assertEqual((read["payment_mode"], read["customer_state_name"]), ("bank", "GUJARAT"))
        read = AIInvoiceProcessor._convert_to_dict({"payment_mode": "barter", "customer_state_name": "Atlantis",
                                                    "line_items": []})
        self.assertEqual((read["payment_mode"], read["customer_state_name"]), ("", ""))


class HeicPreviewTest(TestCase):
    """A HEIC photo showed blank in Chrome and on Android: the read sends a JPEG of it to show (A-31)."""

    def _read(self, name, kind):
        read = {"invoice_number": "53", "invoice_date": "2026-09-11", "customer_name": "", "line_items": [],
                "_preview": "data:image/jpeg;base64,AAAA"}
        with mock.patch("billing.api.views.AIInvoiceProcessor.process_invoice_image", return_value=read):
            return _client_as("editor").post(reverse("ai-invoice-process"),
                                              {"image": SimpleUploadedFile(name, b"x", content_type=kind)},
                                              format="multipart").data

    def test_the_read_view_sends_the_preview_apart_from_the_data(self):
        data = self._read("bill.heic", "image/heic")
        self.assertEqual(data["preview"], "data:image/jpeg;base64,AAAA")
        self.assertNotIn("_preview", data["data"])

    def test_the_reader_makes_one_for_a_heic_only(self):
        import pillow_heif

        pillow_heif.register_heif_opener()
        p = AIInvoiceProcessor()
        p.gemini_keys = ["key-0000000000000000000000000001"]
        # A HEIF typed so, and a HEIC sent untyped, as Safari and Android often send it, get one; a PDF sent untyped,
        # as the AI page takes a .pdf with no type, gets none: its own bytes were a "JPEG" preview, up to 14 MB in the
        # read's JSON (the G5a reviewer's RV-S1, RV-S2; full review of PR 2, R2's triage).
        pdf = b"%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n"
        for fmt, kind, made in (("HEIF", "image/heic", True), ("JPEG", "image/jpeg", False), ("HEIF", "image/heif", True),
                                ("HEIF", "application/octet-stream", True), (None, "application/octet-stream", False)):
            buf = io.BytesIO(pdf)
            if fmt:
                Image.new("RGB", (20, 10), "white").save(buf := io.BytesIO(), format=fmt)
            with self.subTest(kind, fmt=fmt), mock.patch.object(AIInvoiceProcessor, "_extract_via_gemini",
                                                                return_value={"line_items": []}):
                result = p.process_invoice_image(SimpleUploadedFile("bill", buf.getvalue(), content_type=kind))
                self.assertEqual(result.get("_preview", "").startswith("data:image/jpeg;base64,"), made)


class CreateTest(TestCase):
    def setUp(self):
        self.firm = Business.objects.create(name="AARAV JEWELLERS", gst_number=AARAV, state_name="RAJASTHAN")
        self.client = _client_as("editor")

    def _create(self, number="53", day="2026-09-12", party="ANIL GUPTA", **read):
        return self.client.post(reverse("ai-invoice-create"), {
            "business_id": self.firm.id, "type_of_invoice": "outward",
            "invoice_data": {"customer_name": party, "invoice_number": number, "invoice_date": day,
                             "line_items": [{"product_name": "Gold", "hsn_code": "711319", "quantity": 1,
                                             "rate": 10000, "gst_tax_rate": 0.03}], **read}}, format="json")

    def test_the_payment_mode_read_is_saved(self):
        # The circled "Cash" on the paper bill was lost (A-30).
        r = self._create(payment_mode="cash")
        self.assertEqual(Invoice.objects.get(id=r.data["invoice_id"]).payment_mode, "cash")

    def test_a_number_used_in_the_year_is_said_with_its_bill(self):
        # "Could not create invoice due to an internal error. (Reference: IntegrityError)" (A-17).
        patel = Customer.objects.create(name="PATEL DIAMONDS")
        Invoice.objects.create(business=self.firm, customer=patel, invoice_number="53", invoice_date="2026-09-11",
                               type_of_invoice="outward")
        r = self._create()
        self.assertEqual(r.status_code, 400, r.data)
        self.assertEqual(r.data["error"], "AARAV JEWELLERS already has bill 53 in 2026-27 (11-09-2026, PATEL "
                                          "DIAMONDS). Renumber this one, or check its date.")

    def test_a_number_refused_leaves_nothing_of_the_bill_behind(self):
        # Review of P2-G5a, M-3: the refusal is a Response, not a raise. A new walk-in made for it stayed on file,
        # linked to the firm, with the refused bill's address; a party on file took its (perhaps misread) address and
        # PAN.
        Invoice.objects.create(business=self.firm, customer=Customer.objects.create(name="PATEL DIAMONDS"),
                               invoice_number="53", invoice_date="2026-09-11", type_of_invoice="outward")
        ramesh = Customer.objects.create(name="RAMESH KUMAR")
        ramesh.businesses.add(self.firm)
        before = (ramesh.address, ramesh.pan_number, ramesh.state_name)
        for party, read in (("SURESH JAIN", {"customer_address": "Bapu Bazaar, Udaipur"}),
                            ("RAMESH KUMAR", {"customer_address": "misread street", "customer_pan_number": "ABCPK1234D",
                                              "customer_state_name": "GUJARAT"})):
            with self.subTest(party):
                r = self._create(party=party, **read)
                self.assertEqual(r.status_code, 400, r.data)
                self.assertIn("already has bill 53", r.data["error"])
        self.assertFalse(Customer.objects.filter(name="SURESH JAIN").exists())
        ramesh.refresh_from_db()
        self.assertEqual((ramesh.address, ramesh.pan_number, ramesh.state_name), before)

    def test_a_number_its_letters_cased_apart_is_the_same_number(self):
        # A serial is unique for the year (Rule 46(b)): "J-53" is j-53's number, as the duplicate check reads it.
        Invoice.objects.create(business=self.firm, customer=Customer.objects.create(name="PATEL DIAMONDS"),
                               invoice_number="j-53", invoice_date="2026-09-11", type_of_invoice="outward")
        r = self._create(number="J-53")
        self.assertEqual((r.status_code, r.data["error"][:39]), (400, "AARAV JEWELLERS already has bill j-53 i"))

    def test_a_bill_of_that_number_next_year_is_another_years(self):
        # The year ends on 31 March: April's bill 53 restarts the series.
        Invoice.objects.create(business=self.firm, customer=Customer.objects.create(name="PATEL DIAMONDS"),
                               invoice_number="53", invoice_date="2027-04-05", type_of_invoice="outward")
        self.assertEqual(self._create().status_code, 200)

    def test_a_purchase_numbered_as_one_of_our_sales_is_no_clash(self):
        # A purchase's number is its supplier's own series: our sale 53 is no reason to refuse his bill 53.
        Invoice.objects.create(business=self.firm, customer=Customer.objects.create(name="PATEL DIAMONDS"),
                               invoice_number="53", invoice_date="2026-09-11", type_of_invoice="outward")
        r = self.client.post(reverse("ai-invoice-create"), {
            "business_id": self.firm.id, "type_of_invoice": "inward",
            "invoice_data": {"customer_name": "JAIPUR BULLION", "customer_gst_number": JAIPUR_V, "invoice_number": "53",
                             "invoice_date": "2026-09-12", "line_items": [{"product_name": "Gold", "hsn_code": "711319",
                                                                          "quantity": 1, "rate": 10000,
                                                                          "gst_tax_rate": 0.03}]}}, format="json")
        self.assertEqual(r.status_code, 200, r.data)

    def test_next_years_bill_of_that_number_is_free(self):
        Invoice.objects.create(business=self.firm, customer=Customer.objects.create(name="PATEL DIAMONDS"),
                               invoice_number="53", invoice_date="2026-03-11", type_of_invoice="outward")
        self.assertEqual(self._create().status_code, 200)

    def test_the_state_picked_fills_a_party_on_file_with_none(self):
        # Review of P2-G5a, M-11: RAMESH KUMAR on file with no State, his bill read (or picked) as GUJARAT: his State
        # and the bill's stayed blank, and Rule 46(f)'s warnings went on asking for it.
        ramesh = Customer.objects.create(name="RAMESH KUMAR", state_name="")
        ramesh.businesses.add(self.firm)
        r = self._create(party="RAMESH KUMAR", customer_state_name="GUJARAT")
        self.assertEqual(r.status_code, 200, r.data)
        ramesh.refresh_from_db()
        self.assertEqual((ramesh.state_name, Invoice.objects.get(id=r.data["invoice_id"]).party_state),
                         ("GUJARAT", "GUJARAT"))

    def test_a_partys_state_on_file_stands(self):
        Customer.objects.create(name="RAMESH KUMAR", state_name="RAJASTHAN").businesses.add(self.firm)
        self.assertEqual(self._create(party="RAMESH KUMAR", customer_state_name="GUJARAT").status_code, 200)
        self.assertEqual(Customer.objects.get(name="RAMESH KUMAR").state_name, "RAJASTHAN")

    def test_a_registered_party_on_file_takes_its_gstins_state(self):
        # Its GSTIN says where it is registered, whatever State was read beside it.
        Customer.objects.create(name="JAIPUR BULLION", gst_number=JAIPUR_V, state_name="").businesses.add(self.firm)
        r = self._create(party="JAIPUR BULLION", customer_gst_number=JAIPUR_V, customer_state_name="GUJARAT")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(Customer.objects.get(name="JAIPUR BULLION").state_name, "RAJASTHAN")


@skipUnless(connection.vendor == "postgresql", "SQLite has no row locks")
class CreatesAtOnceTest(TransactionTestCase):
    """Two creates at once of one purchase booked it twice, its credit twice (A-14)."""

    def test_two_creates_of_one_purchase_book_one(self):
        import billing.services.ai_import as ai_import

        firm = Business.objects.create(name="AARAV JEWELLERS", gst_number=AARAV, state_name="RAJASTHAN")
        # On file: a new supplier's unique name would stop the second create first.
        Customer.objects.create(name="JAIPUR BULLION", gst_number="08AACCJ1234B1Z1").businesses.add(firm)
        from django.contrib.auth.models import Group, User

        user = User.objects.create_user(username="editor_race", password="pw")
        user.groups.add(Group.objects.get_or_create(name="editor")[0])
        payload = {"business_id": firm.id, "type_of_invoice": "inward", "invoice_data": {
            "customer_name": "JAIPUR BULLION", "customer_gst_number": "08AACCJ1234B1Z1", "invoice_number": "J-7",
            "invoice_date": "2026-09-02", "line_items": [{"product_name": "Gold", "hsn_code": "711319",
                                                          "quantity": 1, "rate": 10000, "gst_tax_rate": 0.03}]}}
        # Both checks done before either writes, unless the firm's row is locked: then the second waits for the first.
        real, barrier = ai_import.find_duplicate, threading.Barrier(2)

        def checked_together(*args, **kwargs):
            found = real(*args, **kwargs)
            with contextlib.suppress(threading.BrokenBarrierError):
                barrier.wait(timeout=3)
            return found

        def create():
            client = APIClient()
            client.force_authenticate(user)
            client.post(reverse("ai-invoice-create"), payload, format="json")
            connection.close()

        with mock.patch.object(ai_import, "find_duplicate", checked_together):
            threads = [threading.Thread(target=create) for _ in range(2)]
            for t in threads:
                t.start()
            for t in threads:
                t.join(30)
        self.assertEqual(Invoice.objects.filter(invoice_number="J-7").count(), 1)


class FirmMatchSaidTest(TestCase):
    """How each side was known as one of our firms, by its GSTIN or by its name alone, for the card: the plan's
    firm_match was dropped, and the card's "Not between our firms" keeps the side known by its GSTIN, a namesake whose
    GSTIN was misread being the party (review of P2-G2, S2, S5, R9)."""

    def setUp(self):
        self.aarav = Business.objects.create(name="AARAV JEWELLERS", gst_number=AARAV_V, state_name="RAJASTHAN")
        self.kiran = Business.objects.create(name="KIRAN GEMS", gst_number=KIRAN_V, state_name="RAJASTHAN")

    def _found(self, **read):
        return detect_firm({"customer_name": "", "customer_gst_number": "", **read})

    def test_a_namesake_with_a_misread_gstin_is_said_found_by_its_name(self):
        # R9: a Surat KIRAN GEMS, its GSTIN read a character off, became our KIRAN, and the bill inter-firm.
        found = self._found(buyer_name="AARAV JEWELLERS", buyer_gst_number=AARAV_V,
                            seller_name="KIRAN GEMS", seller_gst_number="24KIRAN5678K1Z9")
        self.assertEqual((found["inter_firm_buyer"]["id"], found["firm_match"]),
                         (self.aarav.id, {"buyer": "gstin", "seller": "name"}))

    def test_only_the_sides_found_say_how(self):
        found = self._found(buyer_name="M/s Aarav Jewellers", buyer_gst_number="08DLFTFT2681H1ZV",
                            seller_name="JAIPUR BULLION", seller_gst_number=JAIPUR_V)
        self.assertEqual(found["firm_match"], {"buyer": "name"})
        self.assertEqual(self._found(seller_name="KIRAN GEMS", seller_gst_number=KIRAN_V, buyer_name="ANIL GUPTA")
                         ["firm_match"], {"seller": "gstin"})
        self.assertEqual(self._found(buyer_name="ANIL GUPTA", seller_name="JAIPUR BULLION")["firm_match"], {})

    def test_one_firm_on_both_sides_says_only_the_side_kept(self):
        found = self._found(seller_name="AARAV JEWELLERS", seller_gst_number="", buyer_name="AARAV JEWELLERS",
                            buyer_gst_number=AARAV_V)
        self.assertEqual(found["firm_match"], {"buyer": "gstin"})

    def test_the_read_view_sends_it(self):
        read = {"buyer_name": "AARAV JEWELLERS", "buyer_gst_number": AARAV_V, "seller_name": "KIRAN GEMS",
                "seller_gst_number": "24KIRAN5678K1Z9", "customer_name": "", "customer_gst_number": "",
                "invoice_number": "K-1", "invoice_date": "2026-09-28", "line_items": []}
        with mock.patch("billing.api.views.AIInvoiceProcessor.process_invoice_image", return_value=read):
            r = _client_as("editor").post(reverse("ai-invoice-process"),
                                          {"image": SimpleUploadedFile("b.jpg", b"x", content_type="image/jpeg")},
                                          format="multipart")
        self.assertEqual(r.data["firm_match"], {"buyer": "gstin", "seller": "name"})


class PrintedNameTest(TestCase):
    """What the bill printed, kept beside the list's name and HSN a line took, for the card's note under each line:
    'Read as "22K Gold Ornaments (916)" with HSN 7113: the list's name and full HSN taken' (A-16, board 1)."""

    def test_the_reader_asks_for_each_lines_words_as_printed(self):
        line = AIInvoiceProcessor._build_schema().properties["line_items"].items.properties
        self.assertIn("printed_name", line)
        self.assertIn("`printed_name`", AIInvoiceProcessor._build_prompt([], ["Gold Ornaments 22K"]))
        read = AIInvoiceProcessor._convert_to_dict({"line_items": [{
            "product_name": "Gold Ornaments 22K", "printed_name": " 22K Gold Ornaments (916) ", "quantity": 1,
            "rate": 1, "gst_tax_rate": 0.03}]})
        self.assertEqual(read["line_items"][0]["printed_name"], "22K Gold Ornaments (916)")

    def test_the_reader_gives_them_only_where_they_arent_the_name_given(self):
        # Review of P2-G5a, S-5: asked on every line, they cost some 10-15 tokens a line against max_output_tokens, a
        # fifth off the longest bill read at once; the card says nothing for words that are the name.
        prompt = " ".join(AIInvoiceProcessor._build_prompt([], ["Gold Ornaments 22K"]).split())
        self.assertIn("`printed_name` is the line's description exactly as the bill prints it, only where that isn't "
                      "the `product_name` you give; null where it is.", prompt)
        read = AIInvoiceProcessor._convert_to_dict({"line_items": [{
            "product_name": "Gold Ornaments 22K", "printed_name": None, "quantity": 1, "rate": 1, "gst_tax_rate": 0.03}]})
        self.assertEqual(read["line_items"][0]["printed_name"], "")

    def test_a_name_and_hsn_taken_from_the_list_keep_the_ones_read(self):
        Product.objects.create(name="Gold Ornaments 22K", hsn_code="711319", gst_tax_rate="0.03", default_unit="gms")
        lines = match_products([
            # Named by the list case and spacing aside, its HSN in short: both taken here.
            {"product_name": "gold  ornaments 22k", "printed_name": "", "hsn_code": "7113", "unit": ""},
            # Named by the reader from the list, which said what was printed.
            {"product_name": "Gold Ornaments 22K", "printed_name": "22K Gold (916)", "hsn_code": "711319", "unit": ""},
            # Not on the list: as printed.
            {"product_name": "Silver Coin", "printed_name": "", "hsn_code": "7106", "unit": ""},
            # Named as the list has it, the bill's words not given: what it printed isn't known, so none is said.
            {"product_name": "Gold Ornaments 22K", "printed_name": "", "hsn_code": "711319", "unit": ""},
            # Renamed here by its case, its words as printed given by the reader: those stand.
            {"product_name": "GOLD ORNAMENTS 22K", "printed_name": "22K Gold Orn.", "hsn_code": "711319", "unit": ""},
        ])
        self.assertEqual([(ln["product_name"], ln["printed_name"], ln.get("hsn_as_read", "")) for ln in lines], [
            ("Gold Ornaments 22K", "gold  ornaments 22k", "7113"), ("Gold Ornaments 22K", "22K Gold (916)", ""),
            ("Silver Coin", "", ""), ("Gold Ornaments 22K", "", ""), ("Gold Ornaments 22K", "22K Gold Orn.", "")])
