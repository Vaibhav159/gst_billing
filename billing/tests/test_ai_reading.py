"""How AI import reads a bill (P2-G4), the reader mocked throughout: the Gemini keys are the owner's.

A phone photo was read on its side, and the gold weight taken from the wrong column (A-10). PDFs and WebP files were
refused (A-33). A read that timed out was not tried again, and its errors spoke of keys and .env files (A-20).
"""

import io
from unittest import mock

import httpx
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase, TestCase
from django.urls import reverse
from google.genai import errors as genai_errors
from PIL import Image, features

from billing.tests.test_ai_create import _client_as
from billing.utils import AIInvoiceProcessingError, AIInvoiceProcessor


def _photo(size=(40, 20), orientation=None, fmt="JPEG"):
    buf = io.BytesIO()
    img = Image.new("RGB", size, "white")
    if orientation:
        exif = Image.Exif()
        exif[0x0112] = orientation
        img.save(buf, format=fmt, exif=exif.tobytes())
    else:
        img.save(buf, format=fmt)
    return buf.getvalue()


def _size(jpeg_bytes):
    return Image.open(io.BytesIO(jpeg_bytes)).size


# As long as real keys: a key of 14 characters or fewer has the fingerprint "***", every short key's.
KEYS = ("AIzaSyTEST-key-one-00000000000000000001", "AIzaSyTEST-key-two-00000000000000000002",
        "AIzaSyTEST-key-three-000000000000000003")


def _api_error(code, status, message, reason=None):
    """A failed call as google-genai raises it: ClientError or ServerError, with Google's own body."""
    body = {"error": {"code": code, "message": message, "status": status}}
    if reason:
        body["error"]["details"] = [{"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": reason,
                                     "domain": "googleapis.com"}]
    return (genai_errors.ClientError if code < 500 else genai_errors.ServerError)(code, body)


def _quota(wait=None):
    hint = f" Please retry in {wait}s." if wait is not None else ""
    return _api_error(429, "RESOURCE_EXHAUSTED", "You exceeded your current quota. * Quota exceeded for metric: "
                      f"generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20.{hint}")


class UprightTest(SimpleTestCase):
    def test_a_photo_tagged_as_turned_is_read_upright(self):
        # Orientation 6: the camera was held upright, the pixels stored on their side (A-10).
        out, mime = AIInvoiceProcessor._normalize_image(_photo((40, 20), orientation=6), "image/jpeg")
        self.assertEqual((_size(out), mime), ((20, 40), "image/jpeg"))

    def test_an_iphone_photo_is_turned_once(self):
        # pillow-heif turns a HEIC upright as it opens it, and resets the tag: turned again, it would lie on its side.
        import pillow_heif

        pillow_heif.register_heif_opener()
        out, _ = AIInvoiceProcessor._normalize_image(_photo((40, 20), orientation=6, fmt="HEIF"), "image/heic")
        self.assertEqual(_size(out), (20, 40))

    def test_a_photo_is_turned_in_place_not_copied(self):
        # exif_transpose copies every image, tagged or not: a 48 MP photo's read peaked 186 MB above its start, 44 MB
        # turned in place, four reads at a time a page (full review of PR 2, R2-S1).
        from PIL import ImageOps

        for orientation, size in ((6, (20, 40)), (None, (40, 20))):
            with self.subTest(orientation=orientation), mock.patch.object(
                    ImageOps, "exif_transpose", wraps=ImageOps.exif_transpose) as turn:
                out, _ = AIInvoiceProcessor._normalize_image(_photo((40, 20), orientation=orientation), "image/jpeg")
                self.assertEqual((turn.call_args.kwargs, _size(out)), ({"in_place": True}, size))

    def test_an_untagged_photo_keeps_its_shape(self):
        out, _ = AIInvoiceProcessor._normalize_image(_photo((40, 20)), "image/jpeg")
        self.assertEqual(_size(out), (40, 20))


class FileTypesTest(TestCase):
    def test_a_pdf_goes_to_the_reader_as_a_pdf(self):
        # Read whole, as Gemini reads a PDF; the preview makers still skip it (no JPEG of a PDF).
        pdf = b"%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n"
        p = AIInvoiceProcessor()
        p.gemini_keys = ["k"]
        with mock.patch.object(AIInvoiceProcessor, "_extract_via_gemini", return_value={"line_items": []}) as read:
            p.process_invoice_image(SimpleUploadedFile("bill.pdf", pdf, content_type="application/pdf"))
        self.assertEqual(read.call_args.args[1:3], (pdf, "application/pdf"))

    def test_a_webp_photo_is_read_as_a_jpeg(self):
        if not features.check("webp"):
            self.skipTest("this Pillow has no WebP")
        out, mime = AIInvoiceProcessor._normalize_image(_photo(fmt="WEBP"), "image/webp")
        self.assertEqual((mime, _size(out)), ("image/jpeg", (40, 20)))

    def test_the_read_view_takes_a_pdf_and_a_webp(self):
        read = {"invoice_number": "53", "invoice_date": "2026-09-11", "customer_name": "", "line_items": []}
        client = _client_as("editor")
        for name, kind in (("bill.pdf", "application/pdf"), ("bill.webp", "image/webp")):
            with self.subTest(kind), mock.patch("billing.api.views.AIInvoiceProcessor.process_invoice_image",
                                                return_value=dict(read)):
                r = client.post(reverse("ai-invoice-process"),
                                              {"image": SimpleUploadedFile(name, b"%PDF-1.4", content_type=kind)},
                                              format="multipart")
                self.assertEqual(r.status_code, 200, r.data)

    def test_inward_bills_takes_a_webp_too(self):
        # Its twin of the read view's list (review of P2-G4, M-8: S47).
        with mock.patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image",
                        return_value={"invoice_number": "53", "line_items": []}):
            r = _client_as("editor").post(reverse("inward-bill-extract"),
                                          {"file": SimpleUploadedFile("b.webp", b"webp", content_type="image/webp")},
                                          format="multipart")
        self.assertEqual((r.status_code, r.data["warnings"]["extraction_failed"]), (200, False))

    UNOPENABLE = "This file couldn't be opened. Upload a photo (JPEG, PNG, HEIC, WebP) or a PDF."

    def test_a_picture_past_the_bomb_line_is_refused_before_it_is_decoded(self):
        # Pillow only warns between its limit and twice it: a 13000 x 13000 PNG of 0.05 MB passed and took about 646 MB
        # to read (full review of PR 2, R2-S2). Here the limit is 1,000 pixels: 1,200 is in the warning band, 2,400 past.
        from PIL import Image, ImageFile

        for size in ((40, 30), (60, 40)):
            picture = _photo(size, fmt="PNG")
            with self.subTest(size=size), mock.patch.object(Image, "MAX_IMAGE_PIXELS", 1000), \
                    mock.patch.object(ImageFile.ImageFile, "load", autospec=True,
                                      side_effect=ImageFile.ImageFile.load) as decode:
                with self.assertRaisesMessage(AIInvoiceProcessingError, self.UNOPENABLE):
                    AIInvoiceProcessor._normalize_image(picture, "image/png")
                self.assertFalse(decode.called)

    def test_an_upload_opens_only_as_a_kind_the_doors_take(self):
        # An untyped upload (application/octet-stream, allowed for a HEIC) reached every Pillow decoder (R2-S2).
        for fmt in ("GIF", "BMP", "TIFF"):
            with self.subTest(fmt), self.assertRaisesMessage(AIInvoiceProcessingError, self.UNOPENABLE):
                AIInvoiceProcessor._normalize_image(_photo(fmt=fmt), "application/octet-stream")
        for fmt in ("JPEG", "PNG"):
            with self.subTest(fmt):
                self.assertEqual(AIInvoiceProcessor._normalize_image(_photo(fmt=fmt), "application/octet-stream")[1],
                                 "image/jpeg")

    def test_a_file_that_wont_open_is_said_in_words(self):
        with self.assertRaisesMessage(AIInvoiceProcessingError,
                                      "This file couldn't be opened. Upload a photo (JPEG, PNG, HEIC, WebP) or a PDF."):
            AIInvoiceProcessor._normalize_image(b"not a picture", "image/jpeg")


class _Reply:
    text = '{"invoice_number": "53", "invoice_date": "2026-09-11", "customer_name": "", "line_items": []}'


class RetryTest(SimpleTestCase):
    """The same key is tried once more after a time-out or a busy answer; the second failure is said plainly."""

    def _read(self, *outcomes):
        with mock.patch("billing.utils.genai.Client") as client, mock.patch("billing.utils.time.sleep") as pause:
            client.return_value.models.generate_content.side_effect = list(outcomes)
            try:
                return AIInvoiceProcessor()._extract_via_gemini("key", b"jpeg", "image/jpeg", "prompt"), pause
            finally:
                self.calls = client.return_value.models.generate_content.call_count
                self.client = client

    def test_a_time_out_is_tried_once_more(self):
        # A read that timed out at 46.9 s took 5.4 s when the user pressed Retry (A-20).
        data, pause = self._read(httpx.ReadTimeout("The read operation timed out"), _Reply())
        self.assertEqual((data["invoice_number"], self.calls, pause.call_count), ("53", 2, 1))
        # After a 2 s pause (review of P2-G4, M-8: S06).
        pause.assert_called_once_with(2)

    def test_each_try_has_38_s(self):
        # Two tries and the pause fit inside gunicorn's 90 s (review of P2-G4, M-8: S07).
        self._read(_Reply())
        self.assertEqual(self.client.call_args.kwargs["http_options"].timeout, 38_000)

    def test_a_busy_reader_is_tried_once_more(self):
        data, _ = self._read(_api_error(503, "UNAVAILABLE", "The model is overloaded."), _Reply())
        self.assertEqual((data["invoice_number"], self.calls), ("53", 2))

    def test_twice_and_it_is_said_in_words(self):
        timeout = httpx.ReadTimeout("The read operation timed out")
        with self.assertRaisesMessage(AIInvoiceProcessingError,
                                      "The bill reader didn't answer in time. Try again in a minute."):
            self._read(timeout, timeout)
        self.assertEqual(self.calls, 2)
        busy = _api_error(503, "UNAVAILABLE", "The model is overloaded.")
        with self.assertRaisesMessage(AIInvoiceProcessingError, "The bill reader is busy. Try again in a minute."):
            self._read(busy, busy)

    def test_a_refusal_is_not_tried_again(self):
        with self.assertRaises(AIInvoiceProcessingError):
            self._read(_api_error(400, "INVALID_ARGUMENT", "Request contains an invalid argument."), _Reply())
        self.assertEqual(self.calls, 1)

    def test_an_empty_or_broken_reply_asks_for_a_clearer_photo(self):
        empty = type("Empty", (), {"text": ""})()
        for reply in (empty, type("Broken", (), {"text": "not json"})()):
            with self.subTest(reply), self.assertRaisesMessage(
                    AIInvoiceProcessingError, "The bill couldn't be read. Try a clearer, straighter photo."):
                self._read(reply)


class WordsTest(TestCase):
    """What the user reads: no keys, quotas or .env files (A-20)."""

    def _processor(self, keys):
        p = AIInvoiceProcessor()
        p.gemini_keys = keys
        return p

    def test_no_key_is_said_as_not_set_up(self):
        with self.assertRaisesMessage(AIInvoiceProcessingError, "Bill reading isn't set up on this server yet."):
            self._processor([]).process_invoice_image(io.BytesIO(_photo()))

    def test_every_key_used_up_says_when_reads_come_back(self):
        p = self._processor(list(KEYS[:2]))
        quota = AIInvoiceProcessingError("Bill reading is busy. Try again in a minute.", kind="quota", retry_after=10800)
        for key in KEYS[:2]:
            self.addCleanup(AIInvoiceProcessor._key_cooldowns.pop, AIInvoiceProcessor._key_fp(key), None)
        with mock.patch.object(AIInvoiceProcessor, "_extract_via_gemini", side_effect=quota), \
                self.assertRaises(AIInvoiceProcessingError) as said:
            p.process_invoice_image(io.BytesIO(_photo()))
        self.assertEqual(str(said.exception), "Today's free bill reads are used up. More in about 3 hours.")

    def test_anything_else_is_said_without_the_readers_words(self):
        for err, words in ((_api_error(400, "INVALID_ARGUMENT", "boom"), "The bill couldn't be read from this file. Try another photo or a PDF, or fill it in by hand."),
                           (Exception("500 INTERNAL {'message': 'boom'}"),
                            "The bill couldn't be read. Try again, or fill it in by hand.")):
            with self.subTest(err):
                self.assertEqual(str(AIInvoiceProcessor._call_error(err, AIInvoiceProcessor._failure(err))), words)


class BillDateTest(SimpleTestCase):
    """A bill's date as printed, never today's (A-18): an empty date saved September's bill in October."""

    def test_the_ways_a_bill_prints_its_date(self):
        from datetime import date

        from billing.utils import bill_date

        for text in ("2026-09-15", "15/09/2026", "15-09-2026", "15.09.2026", "15/9/26", "15-Sep-26", "15-Sep-2026",
                     "15 Sep 2026", "15 September 2026", "2026-09-15 00:00:00"):
            with self.subTest(text):
                self.assertEqual(bill_date(text), date(2026, 9, 15))
        for text in ("", None, "31/02/2026", "Sept fifteen", "15/09"):
            with self.subTest(text):
                self.assertIsNone(bill_date(text))

    def test_sept_and_the_other_separators(self):
        # "Sept" is common on Indian bills; each of these read as no date (review of P2-G4, S-3).
        from datetime import date

        from billing.utils import bill_date

        for text in ("15 Sept 2026", "15-Sept-2026", "15-SEPT-26", "15 Sept. 2026", "15/Sep/2026", "15.Sep.2026",
                     "2026/09/15", "15 Sep. 2026"):
            with self.subTest(text):
                self.assertEqual(bill_date(text), date(2026, 9, 15))
        for text in ("15 September 2026", "15 September 26"):
            self.assertEqual(bill_date(text), date(2026, 9, 15))

    def test_the_reader_gives_the_date_it_read_and_keeps_one_it_couldnt(self):
        read = AIInvoiceProcessor._convert_to_dict({"invoice_date": "15/9/26", "line_items": []})
        self.assertEqual((read["invoice_date"], read["invoice_date_as_read"]), ("2026-09-15", ""))
        read = AIInvoiceProcessor._convert_to_dict({"invoice_date": "15th of Sept", "line_items": []})
        self.assertEqual((read["invoice_date"], read["invoice_date_as_read"]), ("", "15th of Sept"))


class ProductListTest(TestCase):
    """AI import named goods by category and kept the bill's short HSN, "Gold Ornament / 7113", where every other door
    stores "Gold Ornaments 22K / 711319": the product counts left its bills out (A-16)."""

    def setUp(self):
        from billing.models import Product

        Product.objects.create(name="Gold Ornaments 22K", hsn_code="711319", gst_tax_rate="0.03", default_unit="gms")
        Product.objects.create(name="Cut & Polished Diamonds", hsn_code="710239", gst_tax_rate="0.0025", default_unit="ct")

    def test_a_line_read_as_a_product_takes_the_lists_name_hsn_and_unit(self):
        from billing.services.ai_import import match_products

        lines = match_products([
            {"product_name": "gold  ornaments 22k", "hsn_code": "7113", "unit": ""},
            {"product_name": "Cut & Polished Diamonds", "hsn_code": "", "unit": "pcs"},
        ])
        self.assertEqual([(ln["product_name"], ln["hsn_code"], ln["unit"]) for ln in lines], [
            ("Gold Ornaments 22K", "711319", "gms"), ("Cut & Polished Diamonds", "710239", "pcs")])

    def test_a_matched_line_says_which_of_its_unit_and_hsn_the_list_filled(self):
        # Filled from the list, they aren't the bill's: the card's pick of another product replaced only its own, and
        # gold went in carats under the diamonds' 710239 (re-check RC2-2). A line the list doesn't have says nothing.
        from billing.services.ai_import import match_products

        lines = match_products([
            {"product_name": "Cut & Polished Diamonds", "hsn_code": None, "unit": None},
            {"product_name": "Gold Ornaments 22K", "hsn_code": "7113", "unit": "pcs"},
            {"product_name": "Gold Ornaments 22K", "hsn_code": "7117", "unit": "Grams"},
            {"product_name": "Gold Ornaments 22K", "hsn_code": "711319", "unit": ""},
            {"product_name": "Hallmarking charges", "hsn_code": "", "unit": ""},
        ])
        self.assertEqual([(ln["unit"], ln["hsn_code"], ln.get("hsn_as_read"), ln.get("from_list")) for ln in lines], [
            ("ct", "710239", None, ["unit", "hsn_code"]),
            ("pcs", "711319", "7113", ["hsn_code"]),
            ("gms", "7117", None, []),
            ("gms", "711319", None, ["unit"]),
            ("", "", None, None),
        ])

    def test_a_different_hsn_and_an_unknown_good_stay_as_the_bill_has_them(self):
        from billing.services.ai_import import match_products

        lines = match_products([{"product_name": "Gold Ornaments 22K", "hsn_code": "711311", "unit": ""},
                                {"product_name": "Hallmarking charges", "hsn_code": "998346", "unit": ""}])
        self.assertEqual([(ln["product_name"], ln["hsn_code"]) for ln in lines],
                         [("Gold Ornaments 22K", "711311"), ("Hallmarking charges", "998346")])

    def test_the_reader_is_given_the_first_200_names(self):
        # Up to 200, in name order: the prompt's size with more (review of P2-G4, M-8: S20).
        from billing.models import Product

        Product.objects.bulk_create([Product(name=f"Item {n:03d}", hsn_code="711319", gst_tax_rate="0.03")
                                     for n in range(201)])
        p = AIInvoiceProcessor()
        p.gemini_keys = [KEYS[0]]
        with mock.patch.object(AIInvoiceProcessor, "_extract_via_gemini", return_value={"line_items": []}) as read:
            p.process_invoice_image(io.BytesIO(_photo()))
        # With this class's two products first by name: theirs and Item 000 to Item 197.
        prompt = read.call_args.args[3]
        self.assertEqual(("'Gold Ornaments 22K'" in prompt, "'Item 197'" in prompt, "'Item 198'" in prompt),
                         (True, True, False))

    def test_the_reader_is_given_the_list_not_categories(self):
        prompt = AIInvoiceProcessor._build_prompt([], ["Gold Ornaments 22K", "Cut & Polished Diamonds"])
        self.assertIn("'Gold Ornaments 22K', 'Cut & Polished Diamonds'", prompt)
        self.assertNotIn('"Gold Ornament"', prompt)

    def test_both_read_doors_give_the_lists_names(self):
        read = {"invoice_number": "53", "invoice_date": "2026-09-11", "customer_name": "", "seller_name": "JAIPUR BULLION",
                "line_items": [{"product_name": "GOLD ORNAMENTS 22K", "hsn_code": "7113", "quantity": 10, "rate": 6000,
                                "gst_tax_rate": 0.03, "amount": 61800, "unit": ""}]}
        import copy

        client = _client_as("editor")
        image = lambda: SimpleUploadedFile("b.jpg", b"jpeg", content_type="image/jpeg")  # noqa: E731
        # A reading each: the lines are matched in place.
        with mock.patch("billing.api.views.AIInvoiceProcessor.process_invoice_image", return_value=copy.deepcopy(read)):
            r = client.post(reverse("ai-invoice-process"), {"image": image()}, format="multipart")
        self.assertEqual(r.data["data"]["line_items"][0]["product_name"], "Gold Ornaments 22K")
        with mock.patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image", return_value=copy.deepcopy(read)):
            r = client.post(reverse("inward-bill-extract"), {"file": image()}, format="multipart")
        # The unit too: the form put every AI line in grams (A-15).
        self.assertEqual({k: r.data["line_items"][0][k] for k in ("product_name", "hsn_code", "unit")},
                         {"product_name": "Gold Ornaments 22K", "hsn_code": "711319", "unit": "gms"})


class PlaceOfSupplyTest(SimpleTestCase):
    """The Place of Supply a bill prints, read apart from the address State (review of P2-G2, M5)."""

    def test_the_reader_asks_for_it_and_gives_its_code(self):
        self.assertIn("place_of_supply", AIInvoiceProcessor._build_schema().properties)
        self.assertIn("Place of Supply", AIInvoiceProcessor._build_prompt([]))
        # A pincode beside the name is neither its code nor its name (review of P2-G4, M-8: S39, S40).
        for printed, code in (("Gujarat (24)", "24"), ("24-Gujarat", "24"), ("Rajasthan", "08"), ("8", "08"),
                              ("Jammu & Kashmir", "01"), ("", ""), (None, ""), ("Atlantis", ""),
                              ("Gujarat - 380001", "24"), ("Rajasthan 302001", "08")):
            with self.subTest(printed):
                read = AIInvoiceProcessor._convert_to_dict({"place_of_supply": printed, "line_items": []})
                self.assertEqual(read["place_of_supply"], code)

    def test_older_and_other_names_of_a_state(self):
        # Each fell back to the counter's State (review of P2-G4, S-8). The merged UT is the list's 26; its two old
        # halves keep their own codes.
        from billing.tax_rules import place_code

        for printed, code in (("Orissa", "21"), ("Pondicherry", "34"), ("NCT of Delhi", "07"), ("Uttaranchal", "05"),
                              ("Dadra & Nagar Haveli and Daman & Diu", "26"), ("Dadra and Nagar Haveli", "26"),
                              ("Daman & Diu", "25"), ("ORISSA (21)", "21"), ("Odisha", "21")):
            with self.subTest(printed):
                self.assertEqual(place_code(printed), code)


class OnFileTest(TestCase):
    """A bill read that is on file already is said at once: bill #53 was read and reviewed again before Create said
    "Already Exists" (A-33)."""

    FIRM, JAIPUR = "08ABCDE1234A1Z5", "08AACCJ1234B1Z1"

    def setUp(self):
        from billing.models import Business, Customer, Invoice

        self.firm = Business.objects.create(name="AARAV JEWELLERS", gst_number=self.FIRM, state_name="RAJASTHAN")
        self.buyer = Customer.objects.create(name="ANIL GUPTA")
        self.supplier = Customer.objects.create(name="JAIPUR BULLION", gst_number=self.JAIPUR)
        self.sale = Invoice.objects.create(business=self.firm, customer=self.buyer, invoice_number="53",
                                           invoice_date="2026-09-11", type_of_invoice="outward")
        Invoice.objects.create(business=self.firm, customer=self.supplier, invoice_number="J-7",
                               invoice_date="2026-09-02", type_of_invoice="inward", party_gstin=self.JAIPUR)
        self.client = _client_as("editor")

    def _read(self, **read):
        bill = {"line_items": [], "customer_name": "", **read}
        with mock.patch("billing.api.views.AIInvoiceProcessor.process_invoice_image", return_value=bill):
            r = self.client.post(reverse("ai-invoice-process"),
                                 {"image": SimpleUploadedFile("b.jpg", b"jpeg", content_type="image/jpeg")},
                                 format="multipart")
        return r.data["already_on_file"]

    def _sale(self, number, day):
        return self._read(seller_name="AARAV JEWELLERS", seller_gst_number=self.FIRM, buyer_name="ANIL GUPTA",
                          invoice_number=number, invoice_date=day)

    def test_a_sale_on_file_is_said_with_its_bill(self):
        self.assertEqual(self._sale("53", "2026-09-11"),
                         {"id": self.sale.id, "message": "Bill 53 of 11-09-2026 is already on file."})

    def test_next_years_bill_of_that_number_is_not_it(self):
        # Paper series restart each April.
        self.assertIsNone(self._sale("53", "2027-04-02"))

    def test_a_sale_number_cased_apart_is_on_file_as_create_says(self):
        # Review of P2-G5a, M-2 (S-9): "gt-53" read beside GT-53 on file said nothing; the card was ready, and Create
        # refused it ("already has bill GT-53 in 2026-27"), its year's check case-blind.
        from billing.models import Invoice

        gt = Invoice.objects.create(business=self.firm, customer=self.buyer, invoice_number="GT-53",
                                    invoice_date="2026-09-11", type_of_invoice="outward")
        self.assertEqual(self._sale("gt-53", "2026-09-12"),
                         {"id": gt.id, "message": "Bill GT-53 of 11-09-2026 is already on file."})

    def test_a_bill_whose_date_wasnt_read_is_not_matched_on_its_number_alone(self):
        self.assertIsNone(self._sale("53", ""))

    def test_a_purchase_on_file_is_its_suppliers(self):
        bill = {"buyer_name": "AARAV JEWELLERS", "buyer_gst_number": self.FIRM, "invoice_number": "J/7",
                "invoice_date": "02/09/2026"}
        self.assertEqual(self._read(seller_name="JAIPUR BULLION", seller_gst_number=self.JAIPUR, **bill)["message"],
                         "Bill J-7 of 02-09-2026 is already on file.")
        # By its GSTIN under another name as read (review of P2-G4, M-8: S29).
        self.assertEqual(self._read(seller_name="JAIPUR BULLION PVT LTD", seller_gst_number=self.JAIPUR,
                                    **bill)["message"], "Bill J-7 of 02-09-2026 is already on file.")
        # Another supplier's J-7 is another bill.
        self.assertIsNone(self._read(seller_name="SURAT GOLD", seller_gst_number="24AACCS1234B1Z1", **bill))

    def test_the_inward_pre_fill_flags_only_the_suppliers_own_bill(self):
        # It took any supplier's bill of that number, of any year.
        read = {"buyer_gst_number": self.FIRM, "seller_name": "SURAT GOLD", "seller_gst_number": "24AACCS1234B1Z1",
                "invoice_number": "J-7", "invoice_date": "2026-09-02", "line_items": []}
        with mock.patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image", return_value=dict(read)):
            r = self.client.post(reverse("inward-bill-extract"),
                                 {"file": SimpleUploadedFile("b.jpg", b"x", content_type="image/jpeg"),
                                  "business_id": self.firm.id}, format="multipart")
        self.assertFalse(r.data["warnings"]["duplicate"])
        read.update(seller_name="JAIPUR BULLION", seller_gst_number=self.JAIPUR)
        with mock.patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image", return_value=dict(read)):
            r = self.client.post(reverse("inward-bill-extract"),
                                 {"file": SimpleUploadedFile("b.jpg", b"x", content_type="image/jpeg"),
                                  "business_id": self.firm.id}, format="multipart")
        self.assertTrue(r.data["warnings"]["duplicate"])

    def test_the_inward_pre_fill_finds_the_supplier_by_its_gstin_and_the_bill_in_its_year(self):
        # By the GSTIN read under another name, and not next April's J-7 (review of P2-G4, M-8: S48, S49).
        def duplicate(**read):
            bill = {"buyer_gst_number": self.FIRM, "seller_gst_number": self.JAIPUR, "invoice_number": "J-7",
                    "line_items": [], **read}
            with mock.patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image", return_value=bill):
                return self.client.post(reverse("inward-bill-extract"),
                                        {"file": SimpleUploadedFile("b.jpg", b"x", content_type="image/jpeg"),
                                         "business_id": self.firm.id}, format="multipart").data["warnings"]["duplicate"]

        self.assertTrue(duplicate(seller_name="JAIPUR BULLION PVT LTD", invoice_date="2026-09-02"))
        self.assertFalse(duplicate(seller_name="JAIPUR BULLION", invoice_date="2027-04-05"))


class PlainWordsKeepTheRotationTest(TestCase):
    def test_a_key_refused_still_turns_to_the_next(self):
        # The words a user reads must not hide a refused key from the rotation (_is_per_key_error).
        p = AIInvoiceProcessor()
        # As long as real keys: a short one's fingerprint is "***", every short key's.
        p.gemini_keys = ["refused-key-000000000000001", "good-key-0000000000000000002"]
        for key in p.gemini_keys:
            self.addCleanup(AIInvoiceProcessor._key_cooldowns.pop, AIInvoiceProcessor._key_fp(key), None)
        with mock.patch("billing.utils.genai.Client") as client:
            client.return_value.models.generate_content.side_effect = [
                _api_error(403, "PERMISSION_DENIED", "Your project has been denied access."), _Reply()]
            data = p.process_invoice_image(io.BytesIO(_photo()))
        self.assertEqual(data["_key_index"], 2)

    def test_a_read_gives_the_reader_the_product_list(self):
        from billing.models import Product

        Product.objects.create(name="Gold Ornaments 22K", hsn_code="711319", gst_tax_rate="0.03")
        p = AIInvoiceProcessor()
        p.gemini_keys = ["k"]
        with mock.patch.object(AIInvoiceProcessor, "_extract_via_gemini", return_value={"line_items": []}) as read:
            p.process_invoice_image(io.BytesIO(_photo()))
        self.assertIn("'Gold Ornaments 22K'", read.call_args.args[3])

    def test_a_unit_is_spelt_the_apps_way_and_a_placeholder_takes_the_products(self):
        from billing.models import Product
        from billing.services.ai_import import match_products

        Product.objects.create(name="Diamonds", hsn_code="710239", gst_tax_rate="0.0025", default_unit="ct")
        lines = match_products([{"product_name": "Diamonds", "hsn_code": "", "unit": "-"},
                                {"product_name": "Silver Bar", "hsn_code": "7106", "unit": "Grams"}])
        self.assertEqual([ln["unit"] for ln in lines], ["ct", "gms"])


class InterFirmOnFileTest(TestCase):
    """An inter-firm bill is on file only with the buying firm's purchase beside the sale: AARAV's sale 77 to KIRAN,
    made on the bill form, was said "on file" once read, and KIRAN's purchase and its credit were never booked, where
    Create books the missing purchase (review of P2-G4, I-1)."""

    AARAV, KIRAN = "08ABCDE1234A1Z5", "08AAGPL3375F1ZO"

    def setUp(self):
        from billing.models import Business, Customer, Invoice, LineItem

        self.aarav = Business.objects.create(name="AARAV JEWELLERS", gst_number=self.AARAV, state_name="RAJASTHAN")
        self.kiran = Business.objects.create(name="KIRAN GOLD HOUSE", gst_number=self.KIRAN, state_name="RAJASTHAN")
        kiran_party = Customer.objects.create(name="KIRAN GOLD HOUSE", gst_number=self.KIRAN)
        self.sale = Invoice.objects.create(business=self.aarav, customer=kiran_party, invoice_number="77",
                                           invoice_date="2026-09-20", type_of_invoice="outward")
        LineItem.objects.create(invoice=self.sale, customer=kiran_party, product_name="Gold", hsn_code="711319",
                                quantity=1, rate=1000, gst_tax_rate="0.03", amount=1030, cgst=15, sgst=15)
        self.client = _client_as("editor")

    def _read(self):
        bill = {"seller_name": "AARAV JEWELLERS", "seller_gst_number": self.AARAV, "buyer_name": "KIRAN GOLD HOUSE",
                "buyer_gst_number": self.KIRAN, "invoice_number": "77", "invoice_date": "2026-09-20",
                "customer_name": "", "line_items": []}
        with mock.patch("billing.api.views.AIInvoiceProcessor.process_invoice_image", return_value=bill):
            return self.client.post(reverse("ai-invoice-process"),
                                    {"image": SimpleUploadedFile("b.jpg", b"jpeg", content_type="image/jpeg")},
                                    format="multipart").data

    def test_the_sale_alone_on_file_is_left_to_create_which_books_the_purchase(self):
        from billing.models import Invoice

        read = self._read()
        self.assertEqual((read["inter_firm"], read["already_on_file"]), (True, None))
        r = self.client.post(reverse("ai-invoice-create"), {
            "business_id": self.aarav.id, "type_of_invoice": "outward", "inter_firm": True,
            "inter_firm_buyer_business_id": self.kiran.id, "invoice_data": read["data"]}, format="json")
        self.assertEqual((r.status_code, r.data["duplicate"], r.data["invoice_id"]), (200, True, self.sale.id), r.data)
        purchase = Invoice.objects.get(business=self.kiran, type_of_invoice="inward", invoice_number="77")
        self.assertEqual((r.data["inward_invoice_id"], purchase.total_amount), (purchase.id, self.sale.total_amount))

    def test_with_the_buying_firms_purchase_on_file_too_it_is_on_file(self):
        from billing.models import Customer, Invoice

        # The purchase twin, under the selling firm's party record, as Create writes it ("77" spelt as the supplier's).
        aarav_party = Customer.objects.create(name="AARAV JEWELLERS", gst_number=self.AARAV)
        Invoice.objects.create(business=self.kiran, customer=aarav_party, invoice_number="77",
                               invoice_date="2026-09-20", type_of_invoice="inward")
        self.assertEqual(self._read()["already_on_file"],
                         {"id": self.sale.id, "message": "Bill 77 of 20-09-2026 is already on file."})

    def test_the_twin_is_found_under_the_firms_party_record_by_its_gstin_else_its_name(self):
        from billing.models import Customer, Invoice

        for name, gstin in (("AARAV JEWELLERS (JAIPUR)", self.AARAV), ("AARAV JEWELLERS", "")):
            with self.subTest(name=name, gstin=gstin):
                party = Customer.objects.create(name=name, gst_number=gstin)
                twin = Invoice.objects.create(business=self.kiran, customer=party, invoice_number="77",
                                              invoice_date="2026-09-20", type_of_invoice="inward")
                self.assertEqual(self._read()["already_on_file"]["id"], self.sale.id)
                twin.delete()
                party.delete()

    def test_another_suppliers_purchase_of_that_number_is_not_the_twin(self):
        from billing.models import Customer, Invoice

        # KIRAN's bill 77 from someone else: no purchase twin on file, with no record of AARAV as a party and with
        # one (an earlier inter-firm bill's).
        other = Customer.objects.create(name="JAIPUR BULLION", gst_number="08AACCJ1234B1Z1")
        Invoice.objects.create(business=self.kiran, customer=other, invoice_number="77", invoice_date="2026-09-20",
                               type_of_invoice="inward")
        self.assertIsNone(self._read()["already_on_file"])
        Customer.objects.create(name="AARAV JEWELLERS", gst_number=self.AARAV)
        self.assertIsNone(self._read()["already_on_file"])


class NamesakeOnFileTest(TestCase):
    """A supplier found by its name counts only when the GSTINs don't disagree, a misread one being no GSTIN: SHREE
    JEWELLERS of Mumbai, new, under its own valid GSTIN, was matched to its Jaipur namesake on file, and its bill 1
    said to be Jaipur's (P2-G3a's rule, _same_party; review of P2-G4, M-1)."""

    # Both valid: two registrations of one trade name.
    FIRM, JAIPUR, MUMBAI = "08ABCDE1234A1Z5", "08AACCS1234B1ZY", "27AAPFU0939F1ZV"

    def setUp(self):
        from billing.models import Business, Customer, Invoice

        self.firm = Business.objects.create(name="AARAV JEWELLERS", gst_number=self.FIRM, state_name="RAJASTHAN")
        jaipur = Customer.objects.create(name="SHREE JEWELLERS", gst_number=self.JAIPUR, address="Johari Bazar, Jaipur",
                                         pan_number="AACCS1234B", mobile_number="9414000001")
        jaipur.businesses.add(self.firm)
        self.jaipurs = Invoice.objects.create(business=self.firm, customer=jaipur, invoice_number="1",
                                              invoice_date="2026-09-02", type_of_invoice="inward")
        self.client = _client_as("editor")

    def _bill(self, gstin, name="SHREE JEWELLERS"):
        return {"buyer_name": "AARAV JEWELLERS", "buyer_gst_number": self.FIRM, "seller_name": name,
                "seller_gst_number": gstin, "invoice_number": "1", "invoice_date": "2026-10-05", "customer_name": "",
                "line_items": []}

    def _ai_read(self, gstin, name="SHREE JEWELLERS"):
        with mock.patch("billing.api.views.AIInvoiceProcessor.process_invoice_image",
                        return_value=self._bill(gstin, name)):
            return self.client.post(reverse("ai-invoice-process"),
                                    {"image": SimpleUploadedFile("b.jpg", b"jpeg", content_type="image/jpeg")},
                                    format="multipart").data["already_on_file"]

    def _inward_read(self, gstin, name="SHREE JEWELLERS"):
        with mock.patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image",
                        return_value=self._bill(gstin, name)):
            return self.client.post(reverse("inward-bill-extract"),
                                    {"file": SimpleUploadedFile("b.jpg", b"x", content_type="image/jpeg"),
                                     "business_id": self.firm.id}, format="multipart").data["warnings"]["duplicate"]

    def test_a_valid_gstin_not_on_file_is_a_supplier_not_on_file(self):
        self.assertEqual((self._ai_read(self.MUMBAI), self._inward_read(self.MUMBAI)), (None, False))

    def test_a_misread_gstin_or_none_still_finds_the_supplier_by_its_name(self):
        for gstin in ("27AAPFU0939F1ZX", ""):  # a check digit misread; none read
            with self.subTest(gstin=gstin):
                self.assertEqual(self._ai_read(gstin),
                                 {"id": self.jaipurs.id, "message": "Bill 1 of 02-09-2026 is already on file."})
                self.assertTrue(self._inward_read(gstin))

    def test_the_card_is_filled_from_a_namesake_only_when_the_gstins_dont_disagree(self):
        # Mumbai's card showed Jaipur's address, PAN and mobile where its bill showed none; a namesake on file with no
        # GSTIN still fills it (M-1's twin, detect_firm's backfill; the controller's answer to concern 2).
        from billing.models import Customer

        raj = Customer.objects.create(name="RAJ TRADERS", address="MI Road, Jaipur", mobile_number="9414000002")
        raj.businesses.add(self.firm)

        def card(name):
            with mock.patch("billing.api.views.AIInvoiceProcessor.process_invoice_image",
                            return_value=self._bill(self.MUMBAI, name)):
                data = self.client.post(reverse("ai-invoice-process"),
                                        {"image": SimpleUploadedFile("b.jpg", b"jpeg", content_type="image/jpeg")},
                                        format="multipart").data["data"]
            return tuple(data.get(k) or "" for k in ("customer_name", "customer_gst_number", "customer_address",
                                                     "customer_pan_number", "customer_mobile_number"))

        self.assertEqual((card("SHREE JEWELLERS"), card("RAJ TRADERS")),
                         (("SHREE JEWELLERS", self.MUMBAI, "", "", ""),
                          ("RAJ TRADERS", self.MUMBAI, "MI Road, Jaipur", "", "9414000002")))

    def test_a_namesake_on_file_under_another_gstin_even_a_mistyped_one_is_another_supplier(self):
        # The GSTIN on file as it stands, as Create's gstin_conflict reads it: Create refuses this bill ("on file with
        # GSTIN …"), so the read doesn't call it on file. "A misread is no GSTIN" is the GSTIN read off the bill.
        from billing.models import Customer, Invoice

        mehta = Customer.objects.create(name="MEHTA GEMS", gst_number="08AACCM1234B1Z1")  # its check digit is wrong
        mehta.businesses.add(self.firm)
        Invoice.objects.create(business=self.firm, customer=mehta, invoice_number="1", invoice_date="2026-10-05",
                               type_of_invoice="inward")
        self.assertEqual((self._ai_read(self.MUMBAI, "MEHTA GEMS"), self._inward_read(self.MUMBAI, "MEHTA GEMS")),
                         (None, False))

    def test_a_valid_gstin_finds_a_namesake_on_file_with_none(self):
        # Entered before its GSTIN was known: Create takes it so (no GSTIN to conflict with), as P2-G3a's _same_party
        # does, and missing it books the purchase and its credit twice (the controller's answer to M-1's corner (b)).
        from billing.models import Customer, Invoice

        raj = Customer.objects.create(name="RAJ TRADERS")
        raj.businesses.add(self.firm)
        bill = Invoice.objects.create(business=self.firm, customer=raj, invoice_number="1", invoice_date="2026-10-05",
                                      type_of_invoice="inward")
        self.assertEqual((self._ai_read(self.MUMBAI, "RAJ TRADERS"), self._inward_read(self.MUMBAI, "RAJ TRADERS")),
                         ({"id": bill.id, "message": "Bill 1 of 05-10-2026 is already on file."}, True))


    def test_create_finds_the_namesake_the_read_found_on_file(self):
        # RAJ TRADERS, made before parties were linked to firms (S4) and so in no firm's list, with no GSTIN: its bill
        # 1 is on file. Read again, its GSTIN legible this time, the card said "on file"; Create looked only among the
        # firm's parties, made "RAJ TRADERS · 27AAPFU0939F1ZV" and booked bill 1 again, its credit with it (full review
        # of PR 2, R2-M5). Create looks where the read looks.
        from billing.models import Customer, Invoice

        raj = Customer.objects.create(name="RAJ TRADERS")
        bill = Invoice.objects.create(business=self.firm, customer=raj, invoice_number="1", invoice_date="2026-10-05",
                                      type_of_invoice="inward")
        self.assertEqual(self._ai_read(self.MUMBAI, "RAJ TRADERS")["id"], bill.id)
        made = self.client.post(reverse("ai-invoice-create"), {
            "business_id": self.firm.id, "type_of_invoice": "inward", "invoice_data": {
                "customer_name": "RAJ TRADERS", "customer_gst_number": self.MUMBAI, "invoice_number": "1",
                "invoice_date": "2026-10-05", "line_items": [{"product_name": "Gold Chain", "quantity": 5, "rate": 100,
                                                              "gst_tax_rate": 0.03}]}}, format="json")
        self.assertEqual((made.status_code, made.data.get("duplicate"), made.data.get("invoice_id")), (200, True, bill.id))
        self.assertEqual(list(Invoice.objects.filter(invoice_number="1", customer__name__startswith="RAJ")
                              .values_list("customer__name", flat=True)), ["RAJ TRADERS"])


class CaseTwinProductsTest(TestCase):
    """Between products named alike but for case, a line takes the one of its exact name, else the first in name order,
    as the line builder's units do (_default_units): "Gold Ring" read was renamed "GOLD RING", HSN 711311 and unit nos,
    whichever was loaded last (review of P2-G4, M-6)."""

    def setUp(self):
        from billing.models import Product

        Product.objects.create(name="Gold Ring", hsn_code="711319", gst_tax_rate="0.03", default_unit="gms")
        Product.objects.create(name="GOLD RING", hsn_code="711311", gst_tax_rate="0.03", default_unit="nos")

    def _took(self, read):
        from billing.services.ai_import import match_products

        line = match_products([{"product_name": read, "hsn_code": "", "unit": ""}])[0]
        return line["product_name"], line["hsn_code"], line["unit"]

    def test_the_exact_name_first(self):
        self.assertEqual(self._took("Gold Ring"), ("Gold Ring", "711319", "gms"))
        self.assertEqual(self._took("GOLD RING"), ("GOLD RING", "711311", "nos"))

    def test_else_the_first_in_name_order(self):
        from billing.models import Product

        first = Product.objects.filter(name__iexact="gold ring").order_by("name", "id").first()
        self.assertEqual(self._took("gold  ring"), (first.name, first.hsn_code, first.default_unit))


class KeyFailuresTest(TestCase):
    """A failed call is known by the SDK's own code and status and httpx's classes, never by digits in its words, and
    every key cooled is said for why it cooled (review of P2-G4, M-2, M-3, S-1): a refused key read "used up, more in
    about 24 hours", a per-minute limit "used up", a wait under a second the reader's own words."""

    def setUp(self):
        AIInvoiceProcessor._key_cooldowns.clear()
        self.addCleanup(AIInvoiceProcessor._key_cooldowns.clear)

    def _read(self, keys, *outcomes):
        p = AIInvoiceProcessor()
        p.gemini_keys = list(keys)
        with mock.patch("billing.utils.genai.Client") as client, mock.patch("billing.utils.time.sleep") as pause:
            client.return_value.models.generate_content.side_effect = list(outcomes)
            try:
                return p.process_invoice_image(io.BytesIO(_photo())), None
            except AIInvoiceProcessingError as e:
                return None, str(e)
            finally:
                self.calls = client.return_value.models.generate_content.call_count
                self.pauses = pause.call_count

    def _cooled(self, key):
        left, why = AIInvoiceProcessor._cooldown(key)
        return round(left / 60), why

    def test_a_quota_answer_turns_the_key_at_once_whatever_digits_its_wait_has(self):
        # "25.503218s" holds "503": it was taken for a busy answer and tried again on the spent key.
        data, _ = self._read(KEYS[:2], _quota("25.503218"), _Reply())
        self.assertEqual((data["_key_index"], self.calls, self.pauses), (2, 2, 0))
        self.assertEqual(AIInvoiceProcessor._cooldown(KEYS[0])[1], "quota")
        self.assertAlmostEqual(AIInvoiceProcessor._cooldown(KEYS[0])[0], 25.5, delta=1)

    def test_every_key_refused_says_bill_reading_isnt_working(self):
        _, said = self._read(KEYS, _api_error(403, "PERMISSION_DENIED", "Your project has been denied access."),
                             _api_error(401, "UNAUTHENTICATED", "Request had invalid authentication credentials."),
                             _api_error(400, "INVALID_ARGUMENT", "API key not valid. Please pass a valid API key.",
                                        reason="API_KEY_INVALID"))
        self.assertEqual((said, self.calls),
                         ("Bill reading isn't working on this server right now: tell whoever set it up.", 3))
        # Each for a day, as refused: none of them back in an hour, as an invalid key was.
        self.assertEqual([self._cooled(key) for key in KEYS], [(1440, "refused")] * 3)

    def test_a_per_minute_limit_is_busy_not_used_up(self):
        _, said = self._read(KEYS[:1], _quota("20.1"))
        self.assertEqual(said, "Bill reading is busy. Try again in a minute.")

    def test_a_days_cap_says_when_more_come_in_its_own_unit(self):
        # With no wait given, an hour: it read "60 minutes", measured a moment after.
        for wait, words in ((None, "an hour"), ("10800", "3 hours"), ("1200", "20 minutes"), ("150", "2 minutes")):
            with self.subTest(wait=wait):
                AIInvoiceProcessor._key_cooldowns.clear()
                _, said = self._read(KEYS[:1], _quota(wait))
                self.assertEqual(said, f"Today's free bill reads are used up. More in about {words}.")

    def test_a_key_never_cooled_is_back(self):
        self.assertEqual(AIInvoiceProcessor._cooldown(KEYS[2]), (0.0, "quota"))

    def test_the_wait_is_rounded_before_its_unit_is_chosen(self):
        from billing.utils import _wait_words

        self.assertEqual([_wait_words(s) for s in (150, 1199, 3569, 3599.4, 5399, 7300, 86399)],
                         ["2 minutes", "20 minutes", "59 minutes", "an hour", "an hour", "2 hours", "24 hours"])

    def test_a_refused_key_beside_a_spent_one_waits_for_the_spent_one(self):
        _, said = self._read(KEYS[:2], _api_error(403, "PERMISSION_DENIED", "Your project has been denied access."),
                             _quota("10800"))
        self.assertEqual(said, "Today's free bill reads are used up. More in about 3 hours.")

    def test_a_wait_under_a_second_is_said_plainly_too(self):
        # Its cool-down over by the time the words were chosen, the reader's own were raised: "Gemini quota exceeded.
        # Retry in 0s."
        _, said = self._read(KEYS[:1], _quota("0"))
        self.assertEqual(said, "Bill reading is busy. Try again in a minute.")

    def test_a_bad_request_is_not_the_keys_and_goes_no_further(self):
        # Words with no "Try again": the same file fails again (the controller's answer to concern 3).
        _, said = self._read(KEYS[:2], _api_error(400, "INVALID_ARGUMENT", "Request payload size exceeds the limit."))
        self.assertEqual((said, self.calls), ("The bill couldn't be read from this file. Try another photo or a PDF, or fill it in by hand.", 1))

    def test_a_reader_not_offered_here_says_so_and_goes_no_further(self):
        # FAILED_PRECONDITION ("User location is not supported", a free tier with no billing): no key turned or cooled,
        # so a read works again once it is set up (the controller's answer to concern 3).
        _, said = self._read(KEYS[:2], _api_error(400, "FAILED_PRECONDITION", "User location is not supported."))
        self.assertEqual((said, self.calls, AIInvoiceProcessor._key_cooldowns),
                         ("Bill reading isn't working on this server right now: tell whoever set it up.", 1, {}))

    def test_a_model_google_no_longer_serves_says_so_and_goes_no_further(self):
        # GEMINI_VISION_MODEL set to a retired model answers 404 NOT_FOUND on every key, every time: it said "Try
        # again", retry true, on every read, and only the log said why (full review of PR 2, R2-M4). It is the server's
        # setup, as FAILED_PRECONDITION is; the log names the model.
        gone = _api_error(404, "NOT_FOUND", "models/gemini-2.0-flash-lite is not found for API version v1beta, or is "
                                            "not supported for generateContent.")
        with self.assertLogs("billing.utils", level="ERROR") as logs:
            _, said = self._read(KEYS[:2], gone, gone)
        self.assertEqual((said, self.calls, AIInvoiceProcessor._key_cooldowns),
                         ("Bill reading isn't working on this server right now: tell whoever set it up.", 1, {}))
        self.assertTrue(any("GEMINI_VISION_MODEL" in line for line in logs.output), logs.output)
        self.assertFalse(AIInvoiceProcessingError("", kind=AIInvoiceProcessor._failure(gone)).retry)

    def test_nothing_said_names_the_reader_its_keys_or_the_env_file(self):
        for outcomes in ((_quota("0"),), (_quota(),), (_api_error(403, "PERMISSION_DENIED", "denied"),),
                         (_api_error(500, "INTERNAL", "boom"),) * 2, (httpx.ReadTimeout("timed out"),) * 2):
            with self.subTest(outcomes[0]):
                AIInvoiceProcessor._key_cooldowns.clear()
                _, said = self._read(KEYS[:1], *outcomes)
                for word in ("gemini", "key", ".env", "quota"):
                    self.assertNotIn(word, said.lower())


class FailureKindsTest(SimpleTestCase):
    """A time-out and a busy answer are known by httpx's class and the SDK's code, not by words in their text (review
    of P2-G4, S-1): every time-out tested carried "timed out" in its text."""

    def _read(self, *outcomes):
        with mock.patch("billing.utils.genai.Client") as client, mock.patch("billing.utils.time.sleep"):
            client.return_value.models.generate_content.side_effect = list(outcomes)
            try:
                AIInvoiceProcessor()._extract_via_gemini(KEYS[0], b"jpeg", "image/jpeg", "prompt")
                return None
            except AIInvoiceProcessingError as e:
                return str(e)
            finally:
                self.calls = client.return_value.models.generate_content.call_count

    def test_by_class_and_code(self):
        late = "The bill reader didn't answer in time. Try again in a minute."
        for failure, words in ((httpx.ReadTimeout(""), late), (httpx.ConnectTimeout(""), late),
                               (_api_error(504, "DEADLINE_EXCEEDED", "Deadline expired."), late),
                               (_api_error(503, "UNAVAILABLE", "The model is overloaded."),
                                "The bill reader is busy. Try again in a minute.")):
            with self.subTest(failure=type(failure).__name__, code=getattr(failure, "code", None)):
                self.assertEqual((self._read(failure, failure), self.calls), (words, 2))

    def test_not_by_words_in_the_text(self):
        for text in ("The request timed out.", "503 UNAVAILABLE: overloaded", "504 Deadline exceeded"):
            with self.subTest(text):
                self.assertEqual((self._read(Exception(text), _Reply()), self.calls),
                                 ("The bill couldn't be read. Try again, or fill it in by hand.", 1))


class DroppedReadTest(SimpleTestCase):
    """A dropped connection and Google's internal error are tried once more, as a time-out is: Google documents both as
    worth trying again, and both read "Try again, or fill it in by hand" at once (review of P2-G4, S-2)."""

    def _read(self, *outcomes):
        with mock.patch("billing.utils.genai.Client") as client, mock.patch("billing.utils.time.sleep") as pause:
            client.return_value.models.generate_content.side_effect = list(outcomes)
            try:
                return AIInvoiceProcessor()._extract_via_gemini(KEYS[0], b"jpeg", "image/jpeg", "prompt"), None
            except AIInvoiceProcessingError as e:
                return None, str(e)
            finally:
                self.calls, self.pauses = client.return_value.models.generate_content.call_count, pause.call_count

    def test_tried_once_more(self):
        for failure in (httpx.RemoteProtocolError("Server disconnected without sending a response."),
                        _api_error(500, "INTERNAL", "An internal error has occurred. Please retry or report."),
                        # The network down, a glitch too (the controller's answer to concern 3).
                        httpx.ConnectError("[Errno -3] Temporary failure in name resolution")):
            with self.subTest(type(failure).__name__):
                data, said = self._read(failure, _Reply())
                self.assertEqual((said, data and data["invoice_number"], self.calls, self.pauses), (None, "53", 2, 1))
                _, said = self._read(failure, failure)
                self.assertEqual((said, self.calls), ("The bill couldn't be read. Try again, or fill it in by hand.", 2))


class ReadDeadlineTest(TestCase):
    """A read, its tries and its keys together, ends inside nginx's 95 s: in a brownout, key 1 timing out, then meeting
    its day's cap, and key 2 timing out twice took 4 calls, about 118 s, nginx answering 504 while the thread waited on
    (review of P2-G4, M-4). No second try, and no further key, unless a whole 38 s try still fits in 80 s."""

    def setUp(self):
        AIInvoiceProcessor._key_cooldowns.clear()
        self.addCleanup(AIInvoiceProcessor._key_cooldowns.clear)

    def _read(self, keys, *steps):
        """Each step: (what the call does, the seconds it takes)."""
        now, steps = [1000.0], iter(steps)

        def answer(*args, **kwargs):
            outcome, takes = next(steps)
            now[0] += takes
            if isinstance(outcome, BaseException):
                raise outcome
            return outcome

        def pause(seconds):
            now[0] += seconds

        p = AIInvoiceProcessor()
        p.gemini_keys = list(keys)
        self.error = None
        with mock.patch("billing.utils.genai.Client") as client, \
                mock.patch("billing.utils.time.monotonic", side_effect=lambda: now[0]), \
                mock.patch("billing.utils.time.sleep", side_effect=pause):
            client.return_value.models.generate_content.side_effect = answer
            try:
                p.process_invoice_image(io.BytesIO(_photo()))
            except AIInvoiceProcessingError as e:
                self.error = e
        return self.error and str(self.error), client.return_value.models.generate_content.call_count, now[0] - 1000

    def test_a_brownout_across_two_keys_ends_in_time(self):
        late = httpx.ReadTimeout("The read operation timed out")
        said, calls, took = self._read(KEYS[:2], (late, 38), (_quota("3600"), 1), (late, 38), (late, 38))
        self.assertEqual((said, calls), ("The bill reader didn't answer in time. Try again in a minute.", 3))
        self.assertLessEqual(took, 80)

    def test_no_further_key_without_time_for_a_whole_try(self):
        busy = _api_error(503, "UNAVAILABLE", "The model is overloaded.")
        said, calls, took = self._read(KEYS[:2], (busy, 30), (_quota("3600"), 15), (_Reply(), 1))
        self.assertEqual((said, calls, took), ("The bill reader didn't answer in time. Try again in a minute.", 2, 47))
        # A time-out's: reading it again may help (S-5).
        self.assertTrue(self.error.retry)

    def test_no_second_try_unless_the_pause_and_a_whole_try_fit(self):
        late = httpx.ReadTimeout("The read operation timed out")
        # 39 s left: a try, but not the pause before it.
        said, calls, _ = self._read(KEYS[:1], (late, 41), (_Reply(), 1))
        self.assertEqual((said, calls), ("The bill reader didn't answer in time. Try again in a minute.", 1))
        said, calls, _ = self._read(KEYS[:1], (late, 40), (_Reply(), 1))
        self.assertEqual((said, calls), (None, 2))


class PdfSizeAndHeaderTest(TestCase):
    """A PDF is known by "%PDF-" in its first 1024 bytes, as PDF readers find it, and sent from there; one too big to go
    inline is refused before the read: a 16 MB scan went whole, about 21 MB once base64-encoded, past Gemini's 20 MB
    (review of P2-G4, M-5)."""

    TOO_BIG = "This PDF is too big to read: upload a smaller scan, or a photo of each page."

    def _sent(self, payload):
        p = AIInvoiceProcessor()
        p.gemini_keys = [KEYS[0]]
        with mock.patch.object(AIInvoiceProcessor, "_extract_via_gemini", return_value={"line_items": []}) as read:
            try:
                p.process_invoice_image(SimpleUploadedFile("bill.pdf", payload, content_type="application/pdf"))
            except AIInvoiceProcessingError as e:
                return None, str(e)
        return read.call_args.args[1:3], None

    def test_bytes_before_the_header_are_left_out(self):
        for before in (b"\xef\xbb\xbf", b"\r\n", b" " * 1019):
            with self.subTest(before=before[:3]):
                self.assertEqual(self._sent(before + b"%PDF-1.4\n%%EOF\n"),
                                 ((b"%PDF-1.4\n%%EOF\n", "application/pdf"), None))
        # Past the first 1024 bytes it is no PDF: a file that won't open.
        self.assertEqual(self._sent(b" " * 1020 + b"%PDF-1.4\n%%EOF\n"),
                         (None, "This file couldn't be opened. Upload a photo (JPEG, PNG, HEIC, WebP) or a PDF."))

    def test_one_over_14_mb_is_refused_before_the_read(self):
        limit = 14 * 1024 * 1024
        sent, said = self._sent(b"%PDF-" + b"0" * (limit - 5))
        self.assertEqual((len(sent[0]), said), (limit, None))
        sent, said = self._sent(b"%PDF-" + b"0" * (limit - 4))
        self.assertEqual((sent and len(sent[0]), said), (None, self.TOO_BIG))

    @mock.patch.object(AIInvoiceProcessor, "_extract_via_gemini", return_value={"line_items": []})
    def test_both_read_doors_and_a_capture_say_so(self, read):
        from django.core.files.base import ContentFile
        from django.test import override_settings

        from billing.models import Business, InwardCapture

        firm = Business.objects.create(name="AARAV JEWELLERS", gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")
        big = b"%PDF-1.4\n" + b"0" * (15 * 1024 * 1024)
        client = _client_as("editor")
        cap = InwardCapture.objects.create(workspace_id=1, business=firm)
        cap.image.save("bill.pdf", ContentFile(big), save=True)
        with override_settings(GEMINI_API_KEYS=KEYS[0]):
            r = client.post(reverse("ai-invoice-process"),
                            {"image": SimpleUploadedFile("b.pdf", big, content_type="application/pdf")},
                            format="multipart")
            self.assertEqual((r.status_code, r.data["error"]), (400, self.TOO_BIG))
            r = client.post(reverse("inward-bill-extract"),
                            {"file": SimpleUploadedFile("b.pdf", big, content_type="application/pdf"),
                             "business_id": firm.id}, format="multipart")
            self.assertEqual((r.data["warnings"]["extraction_failed"], r.data["reason"]), (True, self.TOO_BIG))
            r = client.post(reverse("inward-bill-extract"), {"capture_id": cap.id, "business_id": firm.id},
                            format="multipart")
            self.assertEqual(r.data["reason"], self.TOO_BIG)
        read.assert_not_called()


class RetryFlagTest(TestCase):
    """Both read doors say beside why a read failed whether reading the same file again can help (`retry`): Inward Bills
    offered "Read again" after "isn't set up", "used up … 3 hours" and "couldn't be opened" (review of P2-G4, S-5)."""

    LATE = "The bill reader didn't answer in time. Try again in a minute."

    def setUp(self):
        from billing.models import Business

        AIInvoiceProcessor._key_cooldowns.clear()
        self.addCleanup(AIInvoiceProcessor._key_cooldowns.clear)
        self.firm = Business.objects.create(name="AARAV JEWELLERS", gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")
        self.client = _client_as("editor")

    def _both(self, outcomes, payload=None, keys=KEYS[0]):
        """(words, retry) from AI import's read and from Inward Bills' read of one file, each with fresh keys."""
        from django.test import override_settings

        said = []
        for door in ("ai", "inward"):
            AIInvoiceProcessor._key_cooldowns.clear()
            upload = SimpleUploadedFile("b.jpg", payload or _photo(), content_type="image/jpeg")
            with override_settings(GEMINI_API_KEYS=keys, GEMINI_API_KEY=""), \
                    mock.patch("billing.utils.genai.Client") as client, mock.patch("billing.utils.time.sleep"):
                client.return_value.models.generate_content.side_effect = list(outcomes)
                if door == "ai":
                    r = self.client.post(reverse("ai-invoice-process"), {"image": upload}, format="multipart")
                    said.append((r.status_code, r.data["error"], r.data["retry"]))
                else:
                    r = self.client.post(reverse("inward-bill-extract"), {"file": upload, "business_id": self.firm.id},
                                         format="multipart")
                    said.append((400, r.data["reason"], r.data["retry"]))
        self.assertEqual(said[0], said[1])
        return said[0][1:]

    def test_true_after_a_time_out_a_busy_reader_or_a_glitch(self):
        for outcomes, words in (((httpx.ReadTimeout("timed out"),) * 2, self.LATE),
                                ((_api_error(503, "UNAVAILABLE", "overloaded"),) * 2,
                                 "The bill reader is busy. Try again in a minute."),
                                ((_api_error(500, "INTERNAL", "boom"),) * 2,
                                 "The bill couldn't be read. Try again, or fill it in by hand."),
                                ((_quota("20.1"),), "Bill reading is busy. Try again in a minute."),
                                # Where the words say "Try again", so does `retry` (the controller's answer to concern 3):
                                # the network down, and an error nothing knows.
                                ((httpx.ConnectError("no route to host"),) * 2,
                                 "The bill couldn't be read. Try again, or fill it in by hand."),
                                # A 404 is a model no longer served (R2-M4), below.
                                ((_api_error(409, "ABORTED", "aborted"), RuntimeError("?")),
                                 "The bill couldn't be read. Try again, or fill it in by hand.")):
            with self.subTest(words):
                self.assertEqual(self._both(outcomes), (words, True))

    def test_false_where_reading_again_cant_help(self):
        for outcomes, words, payload, keys in (
                ((_quota("10800"),), "Today's free bill reads are used up. More in about 3 hours.", None, KEYS[0]),
                ((_api_error(403, "PERMISSION_DENIED", "denied"),),
                 "Bill reading isn't working on this server right now: tell whoever set it up.", None, KEYS[0]),
                ((_api_error(400, "INVALID_ARGUMENT", "The document has no pages."),), "The bill couldn't be read from this file. Try another photo or a PDF, or fill it in by hand.", None, KEYS[0]),
                ((_api_error(400, "FAILED_PRECONDITION", "User location is not supported."),),
                 "Bill reading isn't working on this server right now: tell whoever set it up.", None, KEYS[0]),
                ((_api_error(404, "NOT_FOUND", "models/x is not found"),),
                 "Bill reading isn't working on this server right now: tell whoever set it up.", None, KEYS[0]),
                ((), "This file couldn't be opened. Upload a photo (JPEG, PNG, HEIC, WebP) or a PDF.", b"not a picture",
                 KEYS[0]),
                ((), "This PDF is too big to read: upload a smaller scan, or a photo of each page.",
                 b"%PDF-" + b"0" * (14 * 1024 * 1024), KEYS[0]),
                ((), "Bill reading isn't set up on this server yet.", None, "")):
            with self.subTest(words):
                self.assertEqual(self._both(outcomes, payload, keys), (words, False))

    def test_false_for_a_file_refused_before_the_read(self):
        from django.core.files.uploadedfile import SimpleUploadedFile as Upload

        ai, inward = reverse("ai-invoice-process"), reverse("inward-bill-extract")
        big = Upload("b.jpg", b"0" * (20 * 1024 * 1024 + 1), content_type="image/jpeg")
        for url, data in ((ai, {}), (ai, {"image": Upload("b.txt", b"x", content_type="text/plain")}), (ai, {"image": big}),
                          (inward, {}), (inward, {"file": Upload("b.txt", b"x", content_type="text/plain")}),
                          (inward, {"file": Upload("b.jpg", b"0" * (20 * 1024 * 1024 + 1), content_type="image/jpeg")}),
                          (inward, {"capture_id": 999})):
            with self.subTest(url=url, data=list(data)):
                r = self.client.post(url, data, format="multipart")
                self.assertEqual((r.status_code >= 400, r.data["retry"]), (True, False))

    def test_false_when_the_read_fails_unexpectedly(self):
        with mock.patch("billing.api.views.AIInvoiceProcessor.process_invoice_image", side_effect=RuntimeError("boom")):
            r = self.client.post(reverse("ai-invoice-process"),
                                 {"image": SimpleUploadedFile("b.jpg", b"x", content_type="image/jpeg")},
                                 format="multipart")
        self.assertEqual((r.status_code, r.data["retry"]), (500, False))
        with mock.patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image",
                        side_effect=RuntimeError("boom")):
            r = self.client.post(reverse("inward-bill-extract"),
                                 {"file": SimpleUploadedFile("b.jpg", b"x", content_type="image/jpeg")},
                                 format="multipart")
        self.assertEqual((r.data["reason"], r.data["retry"]), ("The bill couldn't be read.", False))


class AfterThePaidReadTest(TestCase):
    """The read is paid for before the product list, the firm and the bill on file are looked up: a failure there lost
    it to a 500. Now it is logged and the read kept; a PDF isn't asked for "a straighter photo"; a bill cut off at the
    reader's output cap says it has too many lines (review of P2-G4, S-11)."""

    READ = {"invoice_number": "53", "invoice_date": "2026-09-11", "customer_name": "", "seller_name": "AARAV JEWELLERS",
            "seller_gst_number": "08ABCDE1234A1Z5", "line_items": [{"product_name": "GOLD", "hsn_code": "7113",
                                                                   "quantity": 1, "rate": 100, "gst_tax_rate": 0.03}]}

    def setUp(self):
        from billing.models import Business

        self.firm = Business.objects.create(name="AARAV JEWELLERS", gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")
        self.client = _client_as("editor")

    def _ai_read(self, broken):
        import copy

        with mock.patch("billing.api.views.AIInvoiceProcessor.process_invoice_image",
                        return_value=copy.deepcopy(self.READ)), \
                mock.patch(f"billing.api.views.{broken}", side_effect=RuntimeError("boom")):
            return self.client.post(reverse("ai-invoice-process"),
                                    {"image": SimpleUploadedFile("b.jpg", b"jpeg", content_type="image/jpeg")},
                                    format="multipart")

    def test_a_failure_matching_the_read_keeps_it(self):
        for broken in ("match_products", "detect_firm", "bill_on_file"):
            with self.subTest(broken):
                r = self._ai_read(broken)
                self.assertEqual((r.status_code, r.data["data"]["invoice_number"], r.data["already_on_file"]),
                                 (200, "53", None))
        # The firm found before the bill on file failed is kept.
        self.assertEqual(self._ai_read("bill_on_file").data["matched_business"]["id"], self.firm.id)

    def test_the_inward_read_too(self):
        import copy

        for broken in ("match_products", "bill_on_file"):
            with self.subTest(broken), \
                    mock.patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image",
                               return_value=copy.deepcopy(self.READ)), \
                    mock.patch(f"billing.api.inward_bills.{broken}", side_effect=RuntimeError("boom")):
                r = self.client.post(reverse("inward-bill-extract"),
                                     {"file": SimpleUploadedFile("b.jpg", b"x", content_type="image/jpeg"),
                                      "business_id": self.firm.id}, format="multipart")
                self.assertEqual((r.status_code, r.data["invoice_number"], r.data["line_items"][0]["product_name"],
                                  r.data["warnings"]["duplicate"], r.data["warnings"]["extraction_failed"]),
                                 (200, "53", "GOLD", False, False))

    def _reply(self, mime, reply):
        with mock.patch("billing.utils.genai.Client") as client:
            client.return_value.models.generate_content.side_effect = [reply]
            try:
                return AIInvoiceProcessor()._extract_via_gemini(KEYS[0], b"bill", mime, "prompt")
            except AIInvoiceProcessingError as e:
                return e

    def test_a_pdf_isnt_asked_for_a_straighter_photo(self):
        for reply in (type("Empty", (), {"text": ""})(), type("Broken", (), {"text": "not json"})()):
            with self.subTest(reply.text):
                said = self._reply("application/pdf", reply)
                self.assertEqual((str(said), said.retry),
                                 ("The bill couldn't be read. Try a clearer scan, or a photo of the bill.", False))
                self.assertEqual(str(self._reply("image/jpeg", reply)),
                                 "The bill couldn't be read. Try a clearer, straighter photo.")

    def test_a_bill_cut_off_at_the_output_cap_has_too_many_lines(self):
        from types import SimpleNamespace

        from google.genai import types

        cut = SimpleNamespace(text='{"invoice_number": "53", "line_items": [{"product_name": "Ring", "quan',
                              candidates=[SimpleNamespace(finish_reason=types.FinishReason.MAX_TOKENS)])
        said = self._reply("image/jpeg", cut)
        self.assertEqual((str(said), said.retry), ("The bill has too many lines to read at once. Fill it in by hand.",
                                                   False))
        done = SimpleNamespace(text=_Reply.text, candidates=[SimpleNamespace(finish_reason=types.FinishReason.STOP)])
        self.assertEqual(self._reply("image/jpeg", done)["invoice_number"], "53")
