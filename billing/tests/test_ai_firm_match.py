"""AI import finds which of our firms a bill is for (A-04).

The shop's own GSTIN was misread on 4 bills in 9 ("08WWUF P9975S1ZN", "08DLFTFT2681H1ZV"). Those bills came up as
"Select business", a purchase, with the shop as its own supplier under the misread GSTIN; its name was read right
every time.
"""

from django.test import TestCase

from billing.constants import INVOICE_TYPE_INWARD, INVOICE_TYPE_OUTWARD
from billing.models import Business
from billing.services.ai_import import detect_firm


class FirmMatchTest(TestCase):
    def setUp(self):
        self.aarav = Business.objects.create(name="AARAV JEWELLERS (SANDBOX)", gst_number="08ABCDE1234A1Z5",
                                             state_name="RAJASTHAN")
        self.kiran = Business.objects.create(name="KIRAN GEMS", gst_number="08KKKKK1111K1Z5", state_name="RAJASTHAN")

    def _read(self, **fields):
        data = {"customer_name": "", "customer_gst_number": "", **fields}
        return detect_firm(data), data

    def test_a_gstin_read_with_a_space_is_the_firms(self):
        found, _ = self._read(seller_name="AARAV JEWELLERS", seller_gst_number="08ABCDE 1234A1Z5",
                              buyer_name="Rohit Verma", buyer_gst_number="")
        self.assertEqual((found["matched_business"]["id"], found["detected_type"]), (self.aarav.id, INVOICE_TYPE_OUTWARD))

    def test_a_misread_gstin_is_found_by_the_firms_name(self):
        found, data = self._read(buyer_name="M/s. Aarav Jewellers (Sandbox)", buyer_gst_number="08DLFTFT2681H1ZV",
                                 seller_name="JAIPUR BULLION", seller_gst_number="08BBBBB0000B1Z5")
        self.assertEqual((found["matched_business"]["id"], found["detected_type"]), (self.aarav.id, INVOICE_TYPE_INWARD))
        # The other party is the seller as read, not the shop under its misread GSTIN.
        self.assertEqual((data["customer_name"], data["customer_gst_number"]), ("JAIPUR BULLION", "08BBBBB0000B1Z5"))

    def test_the_shop_read_only_into_the_customer_fields_is_still_the_shop(self):
        found, data = self._read(customer_name="AARAV JEWELLERS (SANDBOX)", customer_gst_number="08DLFTFT2681H1ZV",
                                 seller_name="JAIPUR BULLION", seller_gst_number="08BBBBB0000B1Z5")
        self.assertEqual((found["matched_business"]["id"], found["detected_type"]), (self.aarav.id, INVOICE_TYPE_INWARD))
        self.assertEqual((data["customer_name"], data["customer_gst_number"]), ("JAIPUR BULLION", "08BBBBB0000B1Z5"))

    def test_the_shops_misread_gstin_is_never_the_other_partys(self):
        # Matched by name with the seller's GSTIN unread, the shop's own misread one was taken for the seller's.
        _, data = self._read(buyer_name="AARAV JEWELLERS (SANDBOX)", buyer_gst_number="08DLFTFT2681H1ZV",
                             seller_name="JAIPUR BULLION", seller_gst_number="",
                             customer_name="AARAV JEWELLERS", customer_gst_number="08DLFTFT2681H1ZV")
        self.assertEqual((data["customer_name"], data["customer_gst_number"]), ("JAIPUR BULLION", ""))

    def test_found_by_the_customer_fields_its_gstin_there_is_ours_not_the_sellers(self):
        _, data = self._read(customer_name="AARAV JEWELLERS (SANDBOX)", customer_gst_number="08DLFTFT2681H1ZV",
                             seller_name="JAIPUR BULLION", seller_gst_number="")
        self.assertEqual((data["customer_name"], data["customer_gst_number"]), ("JAIPUR BULLION", ""))

    def test_our_name_in_the_customer_fields_is_never_the_other_party(self):
        # The seller's name unread, "M/s Aarav..." in the customer fields is the shop.
        _, data = self._read(buyer_name="AARAV JEWELLERS (SANDBOX)", buyer_gst_number="08ABCDE1234A1Z5",
                             seller_name="", seller_gst_number="08BBBBB0000B1Z5",
                             customer_name="M/s Aarav Jewellers (Sandbox)", customer_gst_number="")
        self.assertEqual((data["customer_name"], data["customer_gst_number"]), ("", "08BBBBB0000B1Z5"))

    def test_a_name_two_firms_share_finds_neither(self):
        Business.objects.create(name="Aarav Jewellers (Sandbox)", gst_number="27ABCDE1234A1Z5", state_name="MAHARASHTRA")
        found, _ = self._read(buyer_name="AARAV JEWELLERS (SANDBOX)", buyer_gst_number="08DLFTFT2681H1ZV")
        self.assertIsNone(found["matched_business"])

    def test_a_name_only_like_the_firms_finds_none(self):
        found, _ = self._read(buyer_name="AARAV JEWELLERS PVT LTD", buyer_gst_number="08DLFTFT2681H1ZV")
        self.assertIsNone(found["matched_business"])

    def test_no_firm_found_says_the_gstin_the_bill_is_addressed_to(self):
        # For the card's existing hint, which read a field the server never sent.
        found, data = self._read(buyer_name="SOMEONE ELSE", buyer_gst_number="08zzzzz9999z1z5",
                                 seller_name="X TRADERS", seller_gst_number="")
        self.assertIsNone(found["matched_business"])
        self.assertEqual(data["recipient_gst_number"], "08ZZZZZ9999Z1Z5")

    def test_both_firms_on_one_bill_is_inter_firm_by_name_too(self):
        found, data = self._read(seller_name="KIRAN GEMS", seller_gst_number="08KKKKK1111K1Z5",
                                 buyer_name="M/s Aarav Jewellers (Sandbox)", buyer_gst_number="08DLFTFT2681H1ZV")
        self.assertEqual((found["matched_business"]["id"], found["inter_firm_buyer"]["id"], found["detected_type"]),
                         (self.kiran.id, self.aarav.id, INVOICE_TYPE_OUTWARD))
        self.assertEqual((data["customer_name"], data["customer_gst_number"]), ("AARAV JEWELLERS (SANDBOX)", "08ABCDE1234A1Z5"))


# Valid GSTINs (their check digits hold), as a namesake's correctly read one is.
AARAV, KIRAN, SURAT_KIRAN, JAIPUR = "08AARAV1234A1ZM", "08KIRAN1234K1ZI", "24KIRAN5678K1Z0", "08JAIPU0000B1Z4"


class NamesakeTest(TestCase):
    """The review of P2-G2. A party named as one of our firms, under its own valid GSTIN, is that party (I1): an
    unrelated Surat "KIRAN GEMS" became our KIRAN, and the bill inter-firm. Our own name or GSTIN as read is never
    the other party (M3), and a firm found through the customer fields keeps them as the bill's buyer (M1)."""

    def setUp(self):
        self.aarav = Business.objects.create(name="AARAV JEWELLERS", gst_number=AARAV, state_name="RAJASTHAN")
        self.kiran = Business.objects.create(name="KIRAN GEMS", gst_number=KIRAN, state_name="RAJASTHAN")

    def _read(self, **fields):
        data = {"customer_name": "", "customer_gst_number": "", **fields}
        return detect_firm(data), data

    def test_a_namesake_supplier_under_its_own_gstin_is_the_supplier(self):
        found, data = self._read(buyer_name="AARAV JEWELLERS", buyer_gst_number=AARAV,
                                 seller_name="KIRAN GEMS", seller_gst_number=SURAT_KIRAN)
        self.assertEqual((found["matched_business"]["id"], found["detected_type"], found["inter_firm_buyer"]),
                         (self.aarav.id, INVOICE_TYPE_INWARD, None))
        self.assertEqual((data["customer_name"], data["customer_gst_number"]), ("KIRAN GEMS", SURAT_KIRAN))

    def test_a_firm_buying_from_its_own_namesake(self):
        found, data = self._read(buyer_name="KIRAN GEMS", buyer_gst_number=KIRAN,
                                 seller_name="KIRAN GEMS", seller_gst_number=SURAT_KIRAN)
        self.assertEqual((found["matched_business"]["id"], found["detected_type"]), (self.kiran.id, INVOICE_TYPE_INWARD))
        self.assertEqual((data["customer_name"], data["customer_gst_number"]), ("KIRAN GEMS", SURAT_KIRAN))

    def test_one_firm_on_both_sides_is_the_side_its_gstin_matched(self):
        # The AI copied our name onto the seller side: the bill is our purchase from the party in the customer fields.
        found, data = self._read(seller_name="AARAV JEWELLERS", seller_gst_number="", buyer_name="AARAV JEWELLERS",
                                 buyer_gst_number=AARAV, customer_name="JAIPUR BULLION", customer_gst_number=JAIPUR)
        self.assertEqual((found["matched_business"]["id"], found["detected_type"], found["inter_firm_buyer"]),
                         (self.aarav.id, INVOICE_TYPE_INWARD, None))
        self.assertEqual((data["customer_name"], data["customer_gst_number"]), ("JAIPUR BULLION", JAIPUR))

    def test_one_firm_on_both_sides_by_its_name_alone_is_neither(self):
        found, _ = self._read(seller_name="AARAV JEWELLERS", buyer_name="M/s Aarav Jewellers")
        self.assertIsNone(found["matched_business"])

    def test_a_gstin_beats_a_name(self):
        found, _ = self._read(buyer_name="KIRAN GEMS", buyer_gst_number=AARAV)
        self.assertEqual(found["matched_business"]["id"], self.aarav.id)

    def test_our_name_as_read_is_never_the_other_party(self):
        _, data = self._read(buyer_name="Aarav Jewellers, Johari Bazar", buyer_gst_number=AARAV,
                             customer_name="Aarav Jewellers, Johari Bazar")
        self.assertEqual(data["customer_name"], "")

    def test_our_gstin_on_file_is_never_the_other_partys(self):
        # Found by name, its GSTIN misread: the customer fields' copy of its real GSTIN is still ours.
        _, data = self._read(buyer_name="AARAV JEWELLERS", buyer_gst_number="08AARAV1234A1Z",
                             seller_name="JAIPUR BULLION", customer_gst_number=AARAV)
        self.assertEqual(data["customer_gst_number"], "")

    def test_found_through_the_customer_fields_they_are_the_buyer(self):
        # So the create can see the bill is KIRAN's when the firm is switched (M1).
        found, data = self._read(customer_name="KIRAN GEMS", customer_gst_number=KIRAN,
                                 seller_name="JAIPUR BULLION", seller_gst_number=JAIPUR)
        self.assertEqual(found["detected_type"], INVOICE_TYPE_INWARD)
        self.assertEqual((data["buyer_name"], data["buyer_gst_number"]), ("KIRAN GEMS", KIRAN))

    def test_the_hint_names_the_buyer_gstin_only(self):
        # The customer fields are the other party (the prompt's rule 7), not who the bill is addressed to (M4).
        _, data = self._read(buyer_name="SOMEONE", customer_name="X TRADERS", customer_gst_number="08XXXXX0000X1Z5")
        self.assertNotIn("recipient_gst_number", data)

    def test_a_firm_stored_with_spaces_or_small_letters_is_found(self):
        Business.objects.filter(pk=self.kiran.pk).update(gst_number="08kiran 1234k1zi")
        found, _ = self._read(seller_name="K. G.", seller_gst_number=KIRAN)
        self.assertEqual(found["matched_business"]["id"], self.kiran.id)

    def test_the_other_partys_record_completes_what_was_not_read(self):
        from billing.models import Customer

        Customer.objects.create(name="Jaipur Bullion Pvt", gst_number=JAIPUR, address="Johari Bazar", pan_number="JAIPU0000B",
                                mobile_number="9876543210")
        _, data = self._read(buyer_name="AARAV JEWELLERS", buyer_gst_number=AARAV, seller_name="JAIPUR BULLION",
                             seller_gst_number=JAIPUR, customer_address="Read Address")
        self.assertEqual((data["customer_name"], data["customer_address"], data["customer_pan_number"],
                          data["customer_mobile_number"]), ("Jaipur Bullion Pvt", "Read Address", "JAIPU0000B", "9876543210"))

    def test_the_other_partys_record_by_name_is_this_firms(self):
        from billing.models import Customer

        mine = Customer.objects.create(name="Rohit Verma", mobile_number="9000000001")
        mine.businesses.add(self.aarav)
        Customer.objects.create(name="ROHIT VERMA KIRAN", mobile_number="9000000002")
        _, data = self._read(seller_name="AARAV JEWELLERS", seller_gst_number=AARAV, buyer_name="rohit verma")
        self.assertEqual((data["customer_name"], data["customer_mobile_number"]), ("Rohit Verma", "9000000001"))


class NamesakeReReviewTest(TestCase):
    """The re-review of P2-G2: our name with a misread GSTIN is ours (N1), a firm found in the customer fields fills the
    buyer side whatever it lacked (N3), and the rest of the gaps (N4, S-a)."""

    def setUp(self):
        self.aarav = Business.objects.create(name="AARAV JEWELLERS", gst_number=AARAV, state_name="RAJASTHAN")
        self.kiran = Business.objects.create(name="KIRAN GEMS", gst_number=KIRAN, state_name="RAJASTHAN")

    def _read(self, **fields):
        data = {"customer_name": "", "customer_gst_number": "", **fields}
        return detect_firm(data), data

    def test_our_name_with_a_misread_gstin_on_the_other_side_is_ours(self):
        # R1: the AI's copy of AARAV on the seller side, under a 15-character misread, became a new party named after it.
        found, data = self._read(buyer_name="AARAV JEWELLERS", buyer_gst_number=AARAV, seller_name="AARAV JEWELLERS",
                                 seller_gst_number="08AARAV1234A1ZX", customer_name="JAIPUR BULLION", customer_gst_number=JAIPUR)
        self.assertEqual(found["detected_type"], INVOICE_TYPE_INWARD)
        self.assertEqual((data["customer_name"], data["customer_gst_number"]), ("JAIPUR BULLION", JAIPUR))

    def test_one_firm_on_both_sides_known_by_the_sellers_gstin_is_a_sale(self):
        found, data = self._read(seller_name="AARAV JEWELLERS", seller_gst_number=AARAV, buyer_name="M/s Aarav Jewellers",
                                 customer_name="Rohit Verma")
        self.assertEqual((found["matched_business"]["id"], found["detected_type"]), (self.aarav.id, INVOICE_TYPE_OUTWARD))
        self.assertEqual(data["customer_name"], "Rohit Verma")

    def test_a_firm_found_in_the_customer_fields_fills_the_buyer_side_it_lacked(self):
        # R13: only a misread buyer GSTIN was read; switched to AARAV, KIRAN's bill went in unasked (N3).
        _, data = self._read(buyer_gst_number="08KIRAN1234K1Z", customer_name="KIRAN GEMS", customer_gst_number=KIRAN,
                             seller_name="JAIPUR BULLION", seller_gst_number=JAIPUR)
        self.assertEqual((data["buyer_name"], data["buyer_gst_number"]), ("KIRAN GEMS", KIRAN))

    def test_our_stored_gstin_with_spaces_is_never_the_other_partys(self):
        Business.objects.filter(pk=self.aarav.pk).update(gst_number="08aarav 1234a1zm")
        _, data = self._read(buyer_name="AARAV JEWELLERS", buyer_gst_number="08AARAV1234A1Z", seller_name="JAIPUR BULLION",
                             customer_gst_number=AARAV)
        self.assertEqual(data["customer_gst_number"], "")

    def test_our_misread_gstin_carried_by_the_other_side_is_ours(self):
        # Found by name under a misread GSTIN, the seller's copy of that GSTIN is still ours (N6).
        _, data = self._read(buyer_name="AARAV JEWELLERS", buyer_gst_number="08AARAV1234A1ZX", seller_name="JAIPUR BULLION",
                             seller_gst_number="08AARAV1234A1ZX")
        self.assertEqual((data["customer_name"], data["customer_gst_number"]), ("JAIPUR BULLION", ""))

    def test_a_firm_found_by_name_in_the_customer_fields_is_the_buyer_side(self):
        # Q3: a buyer name read that isn't ours stayed, and the create couldn't ask.
        _, data = self._read(buyer_name="K.G. Jaipur", customer_name="KIRAN GEMS", seller_name="JAIPUR BULLION",
                             seller_gst_number=JAIPUR)
        self.assertEqual((data["buyer_name"], data["buyer_gst_number"]), ("KIRAN GEMS", ""))

    def test_our_own_gstin_read_on_both_sides_is_no_hint(self):
        # R4: "08AARAV... doesn't match any of your businesses" (S-a).
        _, data = self._read(buyer_name="X", buyer_gst_number=AARAV, seller_name="Y", seller_gst_number=AARAV)
        self.assertNotIn("recipient_gst_number", data)

    def test_the_other_partys_record_by_name_is_this_firms_not_another_firms(self):
        from billing.models import Customer

        decoy = Customer.objects.create(name="ROHIT VERMA", mobile_number="9000000002")
        decoy.businesses.add(self.kiran)
        mine = Customer.objects.create(name="Rohit Verma", mobile_number="9000000001")
        mine.businesses.add(self.aarav)
        _, data = self._read(seller_name="AARAV JEWELLERS", seller_gst_number=AARAV, buyer_name="rohit verma")
        self.assertEqual((data["customer_name"], data["customer_mobile_number"]), ("Rohit Verma", "9000000001"))


class FirmKeyTest(TestCase):
    def test_a_firms_name_however_a_bill_writes_it(self):
        # As bills print it (review of P2-G2, S3).
        from billing.services.ai_import import firm_key as _firm_key

        key = _firm_key("AARAV JEWELLERS & SONS")
        for read in ("M/S. AARAV JEWELLERS & SONS", "Messrs. Aarav Jewellers & Sons", "M.S. Aarav Jewellers & Sons",
                     "Aarav Jewellers and Sons", "M/s Aarav Jewellers &Sons", "AARAV  JEWELLERS & SONS.",
                     "To, M/s Aarav Jewellers & Sons", "Ms Aarav Jewellers & Sons", "M/SAARAV JEWELLERS & SONS",
                     "Aarav-Jewellers &amp; Sons", "To, Aarav Jewellers & Sons", "To Aarav Jewellers & Sons"):
            self.assertEqual(_firm_key(read), key, read)
        self.assertNotEqual(_firm_key("AARAV JEWELLERS PVT LTD"), _firm_key("AARAV JEWELLERS"))


class ProcessViewTest(TestCase):
    def test_the_read_view_gives_the_firm_the_direction_and_the_other_party(self):
        # Its wiring to detect_firm, the reader mocked: no AI call (review of P2-G2, M7).
        from unittest import mock

        from django.core.files.uploadedfile import SimpleUploadedFile
        from django.urls import reverse

        from billing.tests.test_ai_create import _client_as

        aarav = Business.objects.create(name="AARAV JEWELLERS", gst_number=AARAV, state_name="RAJASTHAN")
        read = {"buyer_name": "M/s Aarav Jewellers", "buyer_gst_number": "08DLFTFT2681H1ZV", "seller_name": "JAIPUR BULLION",
                "seller_gst_number": JAIPUR, "customer_name": "M/s AARAV JEWELLERS", "customer_gst_number": "08DLFTFT2681H1ZV",
                "invoice_number": "J-1", "invoice_date": "2026-09-28", "line_items": [], "_provider": "gemini",
                "_key_index": 1, "_key_total": 2}
        with mock.patch("billing.api.views.AIInvoiceProcessor.process_invoice_image", return_value=read):
            r = _client_as("editor").post(reverse("ai-invoice-process"),
                                          {"image": SimpleUploadedFile("b.jpg", b"jpeg", content_type="image/jpeg")},
                                          format="multipart")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual((r.data["matched_business"]["id"], r.data["detected_type"], r.data["inter_firm"], r.data["key_index"]),
                         (aarav.id, INVOICE_TYPE_INWARD, False, 1))
        self.assertEqual((r.data["data"]["customer_name"], r.data["data"]["customer_gst_number"]), ("JAIPUR BULLION", JAIPUR))
        self.assertNotIn("_provider", r.data["data"])


class SharedGstinReadTest(TestCase):
    """The scoped re-check's RR-6: a bill whose seller (or buyer) GSTIN two of our firms share (a doubled pair or a
    branch), naming neither. It got no firm and no type, and the card said neither GSTIN on the bill is one of ours,
    which is untrue: it is ours, twice. The type that side gives is kept, with the firms that share it, for the card to
    ask which firm; the other side is the party."""

    def setUp(self):
        self.pair = [Business.objects.create(name=name, gst_number="08VRHFA2322D1ZI", state_name="RAJASTHAN")
                     for name in ("KIRAN GOLD HOUSE", "KIRAN GOLD HOUSE PVT LTD")]

    def _read(self, **fields):
        data = {"customer_name": "", "customer_gst_number": "", **fields}
        return detect_firm(data), data

    def _firms(self):
        return [{"id": f.id, "name": f.name, "gst_number": f.gst_number} for f in self.pair]

    def test_a_sale_by_the_shared_gstin_keeps_its_type(self):
        found, data = self._read(seller_name="KIRAN JEWELLERS", seller_gst_number="08VRHFA 2322D1ZI",
                                 buyer_name="JAIPUR BULLION", buyer_gst_number=JAIPUR)
        self.assertEqual((found["matched_business"], found["detected_type"], found["shared_firms"]),
                         (None, INVOICE_TYPE_OUTWARD, self._firms()))
        self.assertEqual((data["customer_name"], data["customer_gst_number"]), ("JAIPUR BULLION", JAIPUR))

    def test_a_purchase_by_the_shared_gstin_keeps_its_type(self):
        found, data = self._read(seller_name="JAIPUR BULLION", seller_gst_number=JAIPUR, buyer_name="KIRAN",
                                 buyer_gst_number="08VRHFA2322D1ZI")
        self.assertEqual((found["matched_business"], found["detected_type"], found["shared_firms"]),
                         (None, INVOICE_TYPE_INWARD, self._firms()))
        self.assertEqual((data["customer_name"], data["customer_gst_number"]), ("JAIPUR BULLION", JAIPUR))

    def test_the_firm_the_bill_names_is_still_found(self):
        found, _ = self._read(seller_name="Kiran Gold House Pvt. Ltd.", seller_gst_number="08VRHFA2322D1ZI",
                              buyer_name="WALK-IN", buyer_gst_number="")
        self.assertEqual((found["matched_business"]["id"], found["detected_type"], found["shared_firms"]),
                         (self.pair[1].id, INVOICE_TYPE_OUTWARD, []))

    def test_a_gstin_none_of_ours_shares_nothing(self):
        found, _ = self._read(seller_name="SURAT GEMS", seller_gst_number="24AAAAA0000A1Z5", buyer_name="WALK-IN",
                              buyer_gst_number="")
        self.assertEqual((found["matched_business"], found["detected_type"], found["shared_firms"]), (None, None, []))

    def test_the_read_view_gives_the_firms_that_share_it(self):
        from unittest import mock

        from django.core.files.uploadedfile import SimpleUploadedFile
        from django.urls import reverse

        from billing.tests.test_ai_create import _client_as

        read = {"seller_name": "KIRAN JEWELLERS", "seller_gst_number": "08VRHFA2322D1ZI", "buyer_name": "WALK-IN",
                "buyer_gst_number": "", "customer_name": "WALK-IN", "customer_gst_number": "", "invoice_number": "K-1",
                "invoice_date": "2026-09-28", "line_items": []}
        with mock.patch("billing.api.views.AIInvoiceProcessor.process_invoice_image", return_value=read):
            r = _client_as("editor").post(reverse("ai-invoice-process"),
                                          {"image": SimpleUploadedFile("b.jpg", b"jpeg", content_type="image/jpeg")},
                                          format="multipart")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual((r.data["matched_business"], r.data["detected_type"], r.data["shared_firms"]),
                         (None, INVOICE_TYPE_OUTWARD, self._firms()))
