"""Tests for the Inward Bills module."""

import json
from decimal import Decimal as D
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase, override_settings
from django.urls import reverse

from billing.api.inward_bills_service import (
    compute_lines,
    gstin_matches,
    resolve_tax,
)
from billing.constants import INVOICE_TYPE_INWARD, INVOICE_TYPE_OUTWARD
from billing.models import Customer, Invoice, LineItem
from billing.tests.test_base import BaseAPITestCase


class InwardBillsServiceTest(SimpleTestCase):
    """Pure tax + validation helpers (no DB)."""

    def test_resolve_tax_intra(self):
        self.assertEqual(
            resolve_tax(D("468544"), D("0.03"), intra=True),
            (D("7028.16"), D("7028.16"), D("0")),
        )

    def test_a_lines_tax_is_split_as_every_other_door_splits_it(self):
        # Rs 549.50 at 3%: Rs 16.49 of tax, CGST its half rounded up and SGST the rest, as tax_rules.split_tax gives it
        # (H13). Each head rounded apart, it was 8.24 + 8.24 = 16.48, a paisa of credit off the same bill through AI
        # import (full review of PR 2, R1-S2). New bookings only: a bill's money stands.
        self.assertEqual(resolve_tax(D("549.50"), D("0.03"), intra=True), (D("8.25"), D("8.24"), D("0")))

    def test_resolve_tax_inter(self):
        self.assertEqual(
            resolve_tax(D("76889.09"), D("0.03"), intra=False),
            (D("0"), D("0"), D("2306.67")),
        )

    def test_compute_lines_intra_amounts(self):
        lines = [{"taxable": D("3883.5"), "rate": D("0.03")}]
        out, total = compute_lines(lines, intra=True)
        # Rs 116.505 of tax is 116.51: CGST 58.26, SGST the rest (R1-S2).
        self.assertEqual(out[0]["cgst"], D("58.26"))
        self.assertEqual(out[0]["sgst"], D("58.25"))
        self.assertEqual(out[0]["amount"], D("4000.01"))
        self.assertEqual(total, D("4000.01"))

    def test_compute_lines_inter_sets_igst_only(self):
        lines = [{"taxable": D("76889.09"), "rate": D("0.03")}]
        out, _ = compute_lines(lines, intra=False)
        self.assertEqual(out[0]["igst"], D("2306.67"))
        self.assertEqual(out[0]["cgst"], D("0"))
        self.assertEqual(out[0]["sgst"], D("0"))

    def test_gstin_matches(self):
        self.assertTrue(gstin_matches("08AAGPL3375F1ZO", "08AAGPL3375F1ZO"))
        self.assertTrue(gstin_matches("08aagpl3375f1zo", "08AAGPL3375F1ZO"))
        self.assertFalse(gstin_matches("", "08AAGPL3375F1ZO"))  # B2C / unregistered
        self.assertFalse(gstin_matches(None, "08AAGPL3375F1ZO"))
        self.assertFalse(gstin_matches("27AABCR1718E1ZP", "08AAGPL3375F1ZO"))


class InwardBillAPITest(BaseAPITestCase):
    """List / detail / extract / create endpoints."""

    def _make_inward(self, number="P-1", supplier=None):
        supplier = supplier or self.customer
        inv = Invoice.objects.create(
            workspace_id=1, business=self.business, customer=supplier,
            invoice_number=number, invoice_date="2026-05-01",
            type_of_invoice=INVOICE_TYPE_INWARD, total_amount=0,
        )
        LineItem.objects.create(
            workspace_id=1, customer=supplier, invoice=inv, product_name="Silver",
            hsn_code="711319", gst_tax_rate="0.03", quantity="10", rate="100",
            cgst="15", sgst="15", igst="0", amount="1030", unit="gms",
        )
        inv.refresh_from_db()
        return inv

    def test_list_returns_only_inward(self):
        self._make_inward(number="P-1")
        Invoice.objects.create(
            workspace_id=1, business=self.business, customer=self.customer,
            invoice_number="S-1", invoice_date="2026-05-02",
            type_of_invoice=INVOICE_TYPE_OUTWARD, total_amount=0,
        )
        resp = self.client.get(reverse("inward-bill-list"))
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data["count"], 1)
        self.assertEqual(resp.data["results"][0]["invoice_number"], "P-1")
        self.assertEqual(resp.data["results"][0]["supplier"]["name"], self.customer.name)

    def test_list_filters(self):
        self._make_inward(number="P-1")
        self.assertEqual(self.client.get(reverse("inward-bill-list"), {"business": 999999}).data["count"], 0)
        self.assertEqual(self.client.get(reverse("inward-bill-list"), {"business": self.business.id}).data["count"], 1)
        self.assertEqual(self.client.get(reverse("inward-bill-list"), {"q": self.customer.name[:4]}).data["count"], 1)
        self.assertEqual(self.client.get(reverse("inward-bill-list"), {"q": "zzzznomatch"}).data["count"], 0)

    def test_detail_has_line_items_and_file_field(self):
        inv = self._make_inward(number="P-9")
        resp = self.client.get(reverse("inward-bill-detail", args=[inv.id]))
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(len(resp.data["line_items"]), 1)
        self.assertIn("source_file_url", resp.data)

    def test_extract_maps_supplier_and_tax_type(self):
        fake = {
            "buyer_gst_number": self.business.gst_number, "buyer_name": "Us",
            "seller_gst_number": "27AABCR1718E1ZP", "seller_name": "ACME SUPPLIES",
            "invoice_number": "AC-1", "invoice_date": "2026-05-01",
            "customer_name": "", "customer_gst_number": "",
            "line_items": [{"product_name": "Gold", "quantity": 5, "rate": 100,
                            "hsn_code": "7108", "gst_tax_rate": 0.03, "amount": 500}],
        }
        f = SimpleUploadedFile("b.jpg", b"x", content_type="image/jpeg")
        with patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image", return_value=fake):
            resp = self.client.post(reverse("inward-bill-extract"),
                                    {"file": f, "business_id": self.business.id})
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data["supplier"]["gstin"], "27AABCR1718E1ZP")
        self.assertEqual(resp.data["supplier"]["name"], "ACME SUPPLIES")
        self.assertEqual(resp.data["tax_type"], "igst")  # 27 != 22
        self.assertFalse(resp.data["warnings"]["gstin_mismatch"])
        self.assertEqual(len(resp.data["line_items"]), 1)

    def _extract(self, **read):
        fake = {"buyer_gst_number": self.business.gst_number, "seller_gst_number": "27AABCR1718E1ZP",
                "seller_name": "ACME SUPPLIES", "invoice_number": "AC-9", "invoice_date": "2026-05-01",
                "line_items": [], **read}
        f = SimpleUploadedFile("b.jpg", b"x", content_type="image/jpeg")
        with patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image", return_value=fake):
            resp = self.client.post(reverse("inward-bill-extract"), {"file": f, "business_id": self.business.id})
        self.assertEqual(resp.status_code, 200)
        return resp.data

    def test_extract_gives_the_payment_mode_read(self):
        # A-30's twin (full review of PR 2, R2-I2): a bill with "Cash" circled was booked cash through AI import and
        # saved "Not recorded" here. As the reader gives it, the app's own values (bank, cash, credit, mixed), else "".
        for read, mode in (("cash", "cash"), ("bank", "bank"), ("", ""), (None, "")):
            with self.subTest(read=read):
                self.assertEqual(self._extract(payment_mode=read)["payment_mode"], mode)

    def test_a_unit_read_past_its_column_is_cut_to_it(self):
        # "Grams (net wt, 22 KT)", 21 characters: the pre-fill gave it whole, and the Save was a 500 on Postgres,
        # where AI import's line builder cuts it to the column's 20 (full review of PR 2, R2-M1).
        unit = "Grams (net wt, 22 KT)"
        line = {"product_name": "Gold Chain", "quantity": 5, "rate": 100, "gst_tax_rate": 0.03, "unit": unit}
        self.assertEqual(self._extract(line_items=[line])["line_items"][0]["unit"], unit[:20])
        # And a script's, sent to the create.
        resp = self.client.post(reverse("inward-bill-list"), {
            "business_id": self.business.id, "supplier_name": "ACME SUPPLIES", "supplier_gstin": "27AABCR1718E1ZP",
            "invoice_number": "AC-10", "invoice_date": "2026-05-01",
            "lines": json.dumps([{"product_name": "Gold Chain", "hsn_code": "711319", "quantity": "5", "rate": "100",
                                  "gst_tax_rate": "0.03", "unit": unit}])})
        self.assertEqual(resp.status_code, 201, resp.data)
        self.assertEqual(Invoice.objects.get(invoice_number="AC-10").lineitem_set.get().unit, unit[:20])

    @override_settings(GEMINI_API_KEYS="", GEMINI_API_KEY="")
    def test_extract_works_without_api_keys_configured(self):
        # Regression guard: the processor must be constructible without keys so
        # that patching process_invoice_image is enough to test this view. When
        # the key check lived in __init__, these tests passed only on machines
        # with keys in .env and failed in CI.
        fake = {
            "buyer_gst_number": self.business.gst_number,
            "seller_gst_number": "27AABCR1718E1ZP", "seller_name": "ACME SUPPLIES",
            "invoice_number": "AC-2", "invoice_date": "2026-05-01", "line_items": [],
        }
        f = SimpleUploadedFile("b.jpg", b"x", content_type="image/jpeg")
        with patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image", return_value=fake):
            resp = self.client.post(reverse("inward-bill-extract"),
                                    {"file": f, "business_id": self.business.id})
        self.assertEqual(resp.status_code, 200)
        self.assertFalse(resp.data["warnings"]["extraction_failed"])
        self.assertEqual(resp.data["supplier"]["gstin"], "27AABCR1718E1ZP")

    def test_extract_flags_gstin_mismatch(self):
        fake = {
            "buyer_gst_number": "99ZZZZZ0000Z1Z9",  # not our firm
            "seller_gst_number": "22XXXXX0000X1Z5", "seller_name": "S",
            "invoice_number": "M-1", "invoice_date": "2026-05-01", "line_items": [],
        }
        f = SimpleUploadedFile("b.jpg", b"x", content_type="image/jpeg")
        with patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image", return_value=fake):
            resp = self.client.post(reverse("inward-bill-extract"),
                                    {"file": f, "business_id": self.business.id})
        self.assertTrue(resp.data["warnings"]["gstin_mismatch"])
        self.assertEqual(resp.data["tax_type"], "cgst_sgst")  # 22 == 22

    def test_extract_missing_buyer_gstin_does_not_false_flag(self):
        # AI failed to read the buyer GSTIN -> we must NOT flag a mismatch
        # (would false-positive on clean bills addressed to the firm).
        fake = {
            "buyer_gst_number": "", "seller_gst_number": "27AABCR1718E1ZP",
            "seller_name": "ACME", "invoice_number": "AC-9",
            "invoice_date": "2026-05-01", "customer_name": "", "customer_gst_number": "",
            "line_items": [],
        }
        f = SimpleUploadedFile("b.jpg", b"x", content_type="image/jpeg")
        with patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image", return_value=fake):
            resp = self.client.post(reverse("inward-bill-extract"),
                                    {"file": f, "business_id": self.business.id})
        self.assertFalse(resp.data["warnings"]["gstin_mismatch"])

    def test_extract_reads_a_pdf_too(self):
        # A supplier's PDF is read as a photo is; it fell back to typing (A-33).
        fake = {"seller_gst_number": "27AABCR1718E1ZP", "seller_name": "ACME SUPPLIES", "invoice_number": "AC-3",
                "invoice_date": "2026-05-01", "line_items": []}
        f = SimpleUploadedFile("b.pdf", b"%PDF-1.4", content_type="application/pdf")
        with patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image", return_value=fake) as read:
            resp = self.client.post(reverse("inward-bill-extract"), {"file": f, "business_id": self.business.id})
        self.assertEqual((resp.status_code, resp.data["warnings"]["extraction_failed"], read.call_count), (200, False, 1))

    def test_a_read_that_fails_says_why(self):
        # "Try again in a minute" and "type it in" read the same, "Couldn't auto-read this file" (A-29).
        from billing.utils import AIInvoiceProcessingError

        for raised, reason in ((AIInvoiceProcessingError("The bill reader is busy. Try again in a minute."),
                                "The bill reader is busy. Try again in a minute."),
                               (RuntimeError("boom"), "The bill couldn't be read.")):
            f = SimpleUploadedFile("b.jpg", b"x", content_type="image/jpeg")
            with self.subTest(reason), patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image",
                                             side_effect=raised):
                resp = self.client.post(reverse("inward-bill-extract"), {"file": f, "business_id": self.business.id})
                self.assertEqual((resp.data["warnings"]["extraction_failed"], resp.data["reason"]), (True, reason))

    def _read_total(self, total):
        """The extract of a bill whose total the reader gave as `total` (left out when None)."""
        fake = {"seller_gst_number": "27AABCR1718E1ZP", "seller_name": "ACME SUPPLIES", "invoice_number": "AC-4",
                "invoice_date": "2026-05-01", "line_items": []}
        if total is not None:
            fake["total_amount"] = total
        f = SimpleUploadedFile("b.jpg", b"x", content_type="image/jpeg")
        with patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image", return_value=fake):
            return self.client.post(reverse("inward-bill-extract"), {"file": f, "business_id": self.business.id})

    def test_the_extract_gives_the_bills_total_as_read_to_the_paisa(self):
        # The form's "Total as printed on the bill" is the reader's, as AI import's card is (board 5, I5).
        resp = self._read_total(216299.6)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(str(resp.data["total_amount"]), "216299.60")
        # A JSON number, as the reader's other figures are.
        self.assertEqual(json.loads(resp.content)["total_amount"], 216299.6)
        self.assertEqual(str(self._read_total(216299.604).data["total_amount"]), "216299.60")

    def test_a_total_not_read_zero_or_not_a_number_is_none(self):
        for total in (None, 0, 0.0, "", "about two lakh", -10):
            with self.subTest(total=total):
                resp = self._read_total(total)
                self.assertEqual(resp.status_code, 200)
                self.assertIsNone(resp.data.get("total_amount", "missing"))

    def test_a_failed_read_has_no_total(self):
        from billing.utils import AIInvoiceProcessingError

        f = SimpleUploadedFile("b.jpg", b"x", content_type="image/jpeg")
        with patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image",
                   side_effect=AIInvoiceProcessingError("The bill reader is busy. Try again in a minute.")):
            resp = self.client.post(reverse("inward-bill-extract"), {"file": f, "business_id": self.business.id})
        self.assertTrue(resp.data["warnings"]["extraction_failed"])
        self.assertIsNone(resp.data.get("total_amount", "missing"))
        self.assertIsNone(json.loads(resp.content).get("total_amount", "missing"))

    def test_create_intra_tax_file_and_supplier(self):
        f = SimpleUploadedFile("b.jpg", b"\xff\xd8\xffdata", content_type="image/jpeg")
        resp = self.client.post(reverse("inward-bill-list"), {
            "business_id": self.business.id,
            "supplier_name": "NEW SUPPLIER", "supplier_gstin": "22ZZZZZ0000Z1Z5",
            "invoice_number": "N-1", "invoice_date": "2026-05-05",
            "lines": json.dumps([{"product_name": "Silver", "hsn_code": "711319",
                                  "quantity": "20", "rate": "194.175", "gst_tax_rate": "0.03", "unit": "gms"}]),
            "bill_total": "4000.00", "file": f,
        })
        self.assertEqual(resp.status_code, 201, resp.data)
        inv = Invoice.objects.get(invoice_number="N-1", type_of_invoice=INVOICE_TYPE_INWARD)
        li = inv.lineitem_set.get()
        self.assertEqual(li.cgst, D("58.26"))
        self.assertEqual(li.sgst, D("58.25"))
        self.assertEqual(li.igst, D("0"))
        self.assertEqual((inv.round_off, inv.total_amount), (D("-0.01"), D("4000.00")))
        self.assertTrue(bool(inv.source_file))
        supplier = Customer.objects.get(gst_number="22ZZZZZ0000Z1Z5")
        self.assertIn(self.business, list(supplier.businesses.all()))

    def test_create_inter_state_sets_igst(self):
        f = SimpleUploadedFile("b.jpg", b"data", content_type="image/jpeg")
        resp = self.client.post(reverse("inward-bill-list"), {
            "business_id": self.business.id,
            "supplier_name": "MH SUP", "supplier_gstin": "27AABCR1718E1ZP",
            "invoice_number": "N-2", "invoice_date": "2026-05-05",
            "lines": json.dumps([{"product_name": "Gold", "hsn_code": "7108",
                                  "quantity": "2", "rate": "15085.815", "gst_tax_rate": "0.03", "unit": "gms"}]),
            "file": f,
        })
        self.assertEqual(resp.status_code, 201, resp.data)
        li = Invoice.objects.get(invoice_number="N-2").lineitem_set.get()
        self.assertEqual(li.igst, D("905.15"))
        self.assertEqual(li.cgst, D("0"))
        self.assertEqual(li.sgst, D("0"))

    def _dup_payload(self, number, supplier_name, supplier_gstin):
        return {
            "business_id": self.business.id, "supplier_gstin": supplier_gstin,
            "supplier_name": supplier_name, "invoice_number": number,
            "invoice_date": "2026-05-05",
            "lines": json.dumps([{"product_name": "A", "hsn_code": "1",
                                  "quantity": "1", "rate": "100", "gst_tax_rate": "0.03"}]),
        }

    def test_same_supplier_same_number_is_409_then_overridable(self):
        base = self._dup_payload("DUP-1", "DUPCO", "22ZZZZZ0000Z1Z5")
        first = self.client.post(reverse("inward-bill-list"),
                                 {**base, "file": SimpleUploadedFile("a.jpg", b"d", content_type="image/jpeg")})
        self.assertEqual(first.status_code, 201, first.data)

        again = self.client.post(reverse("inward-bill-list"),
                                 {**base, "file": SimpleUploadedFile("a.jpg", b"d", content_type="image/jpeg")})
        self.assertEqual(again.status_code, 409)

        forced = self.client.post(reverse("inward-bill-list"),
                                  {**base, "override_warnings": "true",
                                   "file": SimpleUploadedFile("a.jpg", b"d", content_type="image/jpeg")})
        self.assertEqual(forced.status_code, 201, forced.data)
        self.assertEqual(Invoice.objects.filter(invoice_number="DUP-1",
                         type_of_invoice=INVOICE_TYPE_INWARD).count(), 2)

    def test_two_suppliers_may_both_use_the_same_bill_number(self):
        # Bill numbering belongs to the supplier, so two of them issuing a
        # "001" in the same year is ordinary. Keying the duplicate check on
        # (business, number) alone rejected the second one outright.
        one = self.client.post(reverse("inward-bill-list"),
                               self._dup_payload("001", "SUPPLIER ONE", "22AAAAA1111A1Z5"))
        self.assertEqual(one.status_code, 201, one.data)
        two = self.client.post(reverse("inward-bill-list"),
                               self._dup_payload("001", "SUPPLIER TWO", "22BBBBB2222B1Z5"))
        self.assertEqual(two.status_code, 201, two.data)
        self.assertEqual(Invoice.objects.filter(invoice_number="001",
                         type_of_invoice=INVOICE_TYPE_INWARD).count(), 2)


class InwardBillRateTest(BaseAPITestCase):
    """C1: the capture form had no GST-rate field and the server turned a
    blank or 0 rate into 3%, so every manually entered purchase booked 3%
    ITC; an AI-read "0.25" went in verbatim and was taxed at 25%."""

    def _post(self, number, rate, **line):
        ln = {"product_name": "Cut & Polished Diamonds", "hsn_code": "710239",
              "quantity": "2", "rate": "500000", "unit": "ct", **line}
        if rate is not ...:
            ln["gst_tax_rate"] = rate
        return self.client.post(reverse("inward-bill-list"), {
            "business_id": self.business.id, "supplier_name": "GEM HOUSE",
            "supplier_gstin": "22CCCCC0000C1Z5",
            "invoice_number": number, "invoice_date": "2026-05-05",
            "lines": json.dumps([ln]),
        })

    def test_a_figure_that_isnt_a_number_is_named_and_creates_nothing(self):
        # Typed text like "1,000" or "10.5g" was a 500, where the form's preview read 1 and 10.5 (review of G8).
        # Nor is "NaN" or "Infinity", though Decimal reads them: "Infinity" was a 500, and a NaN stored as NaN on
        # Postgres. Nothing pinned it (full review of PR 2, R1-M7).
        for field, value in (("quantity", "1,000"), ("rate", "10.5g"), *((f, v) for f in ("quantity", "rate")
                                                                          for v in ("NaN", "Infinity", "-Infinity"))):
            with self.subTest(field=field):
                line = {"product_name": "Cut & Polished Diamonds", "hsn_code": "710239", "quantity": "2",
                        "rate": "500000", "unit": "ct", "gst_tax_rate": "0.0025", field: value}
                r = self.client.post(reverse("inward-bill-list"), {
                    "business_id": self.business.id, "supplier_name": "GEM HOUSE", "supplier_gstin": "22CCCCC0000C1Z5",
                    "invoice_number": f"FIG-{field}-{value}", "invoice_date": "2026-05-05", "lines": json.dumps([line])})
                self.assertEqual(r.status_code, 400, r.data)
                self.assertEqual(r.data["error"], f"Line 1's {field} '{value}' isn't a number: "
                                                  "type digits and a decimal point only.")
        self.assertFalse(Customer.objects.filter(name="GEM HOUSE").exists())
        self.assertFalse(Invoice.objects.filter(invoice_number__startswith="FIG-").exists())

    def test_a_total_that_isnt_a_number_is_named_and_creates_nothing(self):
        # "5,73,800" was a 500 (review of P2-G1, S7).
        line = {"product_name": "Cut & Polished Diamonds", "hsn_code": "710239", "quantity": "2", "rate": "500000",
                "unit": "ct", "gst_tax_rate": "0.0025"}
        r = self.client.post(reverse("inward-bill-list"), {
            "business_id": self.business.id, "supplier_name": "GEM HOUSE", "supplier_gstin": "22CCCCC0000C1Z5",
            "invoice_number": "FIG-total", "invoice_date": "2026-05-05", "bill_total": "5,73,800",
            "lines": json.dumps([line])})
        self.assertEqual(r.status_code, 400, r.data)
        self.assertEqual(r.data["error"], "The bill's total '5,73,800' isn't a number: type digits and a decimal point only.")
        self.assertFalse(Customer.objects.filter(name="GEM HOUSE").exists())

    def test_every_rate_shape_is_stored_as_the_slab_it_means(self):
        # (what arrives, stored fraction, CGST on a 10,00,000 taxable line)
        cases = [
            ("0.25", D("0.0025"), D("1250.00")),   # Gemini's reading of 0.25%
            ("0.0025", D("0.0025"), D("1250.00")),
            ("3", D("0.03"), D("15000.00")),       # a percent on the wire
            ("0.03", D("0.03"), D("15000.00")),
            (0.05, D("0.05"), D("25000.00")),
        ]
        for i, (sent, stored, cgst) in enumerate(cases):
            with self.subTest(sent=sent):
                resp = self._post(f"R-{i}", sent)
                self.assertEqual(resp.status_code, 201, resp.data)
                li = Invoice.objects.get(invoice_number=f"R-{i}").lineitem_set.get()
                self.assertEqual(li.gst_tax_rate, stored)
                self.assertEqual((li.cgst, li.sgst, li.igst), (cgst, cgst, D("0")))

    def test_a_rate_off_the_slab_list_is_refused(self):
        """No GST slab is 50%, 12.5%, 100% or 7%: "0.5" was stored as 50%, and
        "0.125" (the CGST half of 0.25%) as 12.5%. The picker can't send these;
        an API client could."""
        for i, rate in enumerate(["0.5", "0.125", "100", "7", "-0.03"]):
            with self.subTest(rate=rate):
                resp = self._post(f"OFF-{i}", rate)
                self.assertEqual(resp.status_code, 400, resp.data)
                self.assertIn("GST rate", resp.data["error"])
        self.assertFalse(Invoice.objects.filter(invoice_number__startswith="OFF-").exists())

    def test_an_explicit_zero_rate_books_no_tax(self):
        resp = self._post("Z-1", 0)
        self.assertEqual(resp.status_code, 201, resp.data)
        li = Invoice.objects.get(invoice_number="Z-1").lineitem_set.get()
        self.assertEqual((li.gst_tax_rate, li.cgst + li.sgst + li.igst), (D("0"), D("0")))

    def test_a_line_without_a_rate_is_refused_not_booked_at_3pct(self):
        suppliers = Customer.objects.count()
        for i, rate in enumerate([..., None, "", "three"]):
            with self.subTest(rate=rate):
                resp = self._post(f"N-{i}", rate)
                self.assertEqual(resp.status_code, 400)
                self.assertIn("GST rate", resp.data["error"])
        self.assertFalse(Invoice.objects.filter(invoice_number__startswith="N-").exists())
        self.assertEqual(Customer.objects.count(), suppliers, "a refused bill must not create its supplier")


class InwardBillNoGstinTest(BaseAPITestCase):
    """C1b: a purchase from a supplier without a GSTIN carries no input tax.
    Without one on the bill there is no ITC to claim, whatever rate it shows."""

    def _post(self, number, gstin, rates):
        data = {
            "business_id": self.business.id, "supplier_name": "LOCAL KARIGAR",
            "invoice_number": number, "invoice_date": "2026-05-05",
            "lines": json.dumps([
                {"product_name": f"item {i}", "hsn_code": "711319", "quantity": "1",
                 "rate": "10000", "gst_tax_rate": rate}
                for i, rate in enumerate(rates)
            ]),
        }
        if gstin is not None:
            data["supplier_gstin"] = gstin
        return self.client.post(reverse("inward-bill-list"), data)

    def test_gst_on_a_bill_without_a_supplier_gstin_is_refused_naming_the_line(self):
        suppliers = Customer.objects.count()
        for i, gstin in enumerate([None, "", "NA", "URP", " urp "]):
            with self.subTest(gstin=gstin):
                resp = self._post(f"U-{i}", gstin, ["0", "0.03"])
                self.assertEqual(resp.status_code, 400, resp.data)
                self.assertIn("Line 2", resp.data["error"])
                self.assertIn("GSTIN", resp.data["error"])
        # 14 characters: a typo, refused as one rather than as "no GSTIN" (review of H12).
        resp = self._post("U-T", "22AAAAA0000A1Z", ["0", "0.03"])
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertIn("isn't a GSTIN", resp.data["error"])
        self.assertFalse(Invoice.objects.filter(invoice_number__startswith="U-").exists())
        self.assertEqual(Customer.objects.count(), suppliers, "a refused bill must not create its supplier")

    def test_a_zero_rated_bill_without_a_gstin_is_recorded_and_the_placeholder_is_not_kept(self):
        resp = self._post("U-OK", "URP", ["0", "0"])
        self.assertEqual(resp.status_code, 201, resp.data)
        inv = Invoice.objects.get(invoice_number="U-OK")
        self.assertEqual(sum(li.cgst + li.sgst + li.igst for li in inv.lineitem_set.all()), 0)
        self.assertIn(inv.customer.gst_number, (None, ""), "URP is not a GSTIN")

    def test_a_gstin_typed_for_a_supplier_on_file_without_one_is_kept_on_the_supplier(self):
        """The no-GSTIN hint asks for the supplier's GSTIN. Matched by name, the
        supplier on file kept its blank GSTIN while the bill claimed credit on
        the typed one: later edits (which check the stored GSTIN) were refused,
        and GSTR-2B matching showed no supplier GSTIN."""
        sup = Customer.objects.create(name="LOCAL KARIGAR", gst_number="URP")
        resp = self._post("G-1", "22KKKKK0000K1Z5", ["0.03"])
        self.assertEqual(resp.status_code, 201, resp.data)
        sup.refresh_from_db()
        self.assertEqual(sup.gst_number, "22KKKKK0000K1Z5")
        self.assertEqual(Invoice.objects.get(invoice_number="G-1").customer_id, sup.id)

    def test_a_supplier_gstin_on_file_is_never_overwritten(self):
        # Nor is the bill booked there under the other GSTIN: it is refused
        # until the GSTIN or the name is corrected (review of M26).
        sup = Customer.objects.create(name="LOCAL KARIGAR", gst_number="22AAAAA1111A1Z5")
        resp = self._post("G-2", "22KKKKK0000K1Z5", ["0.03"])
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertEqual(resp.data["error"], "supplier_gstin_conflict")
        sup.refresh_from_db()
        self.assertEqual(sup.gst_number, "22AAAAA1111A1Z5")
        self.assertFalse(Invoice.objects.filter(invoice_number="G-2").exists())


class AIReadRateTest(SimpleTestCase):
    """C1: a rate the model didn't give is unknown, not 3%. The extractor's
    0.03 fallback made the inward form preselect 3% and AI Import book 3% ITC."""

    def _rates(self, *items):
        from billing.utils import AIInvoiceProcessor

        out = AIInvoiceProcessor._convert_to_dict({"line_items": [
            {"product_name": "x", "quantity": 1, "rate": 100, **item} for item in items
        ]})
        return [li["gst_tax_rate"] for li in out["line_items"]]

    def test_a_missing_rate_stays_unknown(self):
        self.assertEqual(self._rates({}, {"gst_tax_rate": None}, {"gst_tax_rate": ""}, {"gst_tax_rate": "n/a"}),
                         [None, None, None, None])

    def test_a_rate_the_model_gave_is_kept_as_read(self):
        self.assertEqual(self._rates({"gst_tax_rate": 0}, {"gst_tax_rate": 0.25}, {"gst_tax_rate": "0.03"}), [0.0, 0.25, 0.03])


class InwardBillSavedSupplierHeadTest(BaseAPITestCase):
    """M26: the head came from the GSTIN and state typed on the form, but the
    bill is booked on the supplier the server resolves. A supplier on file
    from Maharashtra, matched by name while the form carried another GSTIN,
    got CGST+SGST, and is_igst_applicable (read from the saved supplier) then
    disagreed with the heads stored.

    Review: when the bill's GSTIN and the record's are both real and differ,
    M26 booked the bill on the record, under the record's head. A trade name
    can hold a registration in each state, so that record is another supplier,
    and the credit followed the wrong GSTIN. Such a bill is refused until the
    GSTIN or the name is corrected."""

    def setUp(self):
        super().setUp()
        # The base business is 22 (Chhattisgarh).
        self.mh = Customer.objects.create(name="MH BULLION", gst_number="27AABCR1718E1ZP", state_name="")
        self.mh.businesses.add(self.business)

    def _post(self, number, **over):
        data = {"business_id": self.business.id, "supplier_name": "MH BULLION",
                "supplier_gstin": "22DDDDD0000D1Z5", "invoice_number": number, "invoice_date": "2026-05-05",
                "lines": json.dumps([{"product_name": "Gold bar", "hsn_code": "710813", "quantity": "1",
                                      "rate": "100000", "gst_tax_rate": "0.03", "unit": "gms"}])}
        data.update(over)
        return self.client.post(reverse("inward-bill-list"), data)

    def test_a_bill_from_another_gstin_than_the_named_supplier_is_refused(self):
        resp = self._post("MH-1")
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertEqual(resp.data["error"], "supplier_gstin_conflict")
        self.assertIn("27AABCR1718E1ZP", resp.data["detail"])
        self.assertIn("22DDDDD0000D1Z5", resp.data["detail"])
        self.assertFalse(Invoice.objects.filter(invoice_number="MH-1").exists())
        self.mh.refresh_from_db()
        self.assertEqual(self.mh.gst_number, "27AABCR1718E1ZP")

    def test_the_head_follows_the_supplier_the_bill_is_booked_on(self):
        resp = self._post("MH-1", supplier_gstin="27AABCR1718E1ZP")
        self.assertEqual(resp.status_code, 201, resp.data)
        inv = Invoice.objects.get(invoice_number="MH-1")
        self.assertEqual(inv.customer_id, self.mh.id)
        li = inv.lineitem_set.get()
        self.assertEqual((li.cgst, li.sgst, li.igst), (D("0"), D("0"), D("3000")))
        self.assertTrue(inv.is_igst_applicable)


class SuppliersMoneyStandsTest(BaseAPITestCase):
    """A purchase keeps the supplier's money (review of B-12).

    The weight column keeps 3 decimals, so 10.1235 g is stored as 10.124. The
    taxable stays as typed from the supplier's bill: rounding it, or refusing
    the 4th decimal, would put the record Rs 3.07 off the bill, which the
    supplier's GSTR-1 (and so the credit) won't match.
    """

    def test_a_4_decimal_weight_keeps_the_bills_taxable(self):
        r = self.client.post(reverse("inward-bill-list"), {
            "business_id": self.business.id, "supplier_name": "WEIGHT SUPPLIER", "supplier_gstin": "22ZZZZZ0000Z1Z5",
            "invoice_number": "W4-1", "invoice_date": "2026-08-01", "payment_mode": "bank",
            "lines": json.dumps([{"product_name": "Gold", "hsn_code": "711319", "quantity": "10.1235",
                                  "rate": "6153.5", "gst_tax_rate": "0.03", "unit": "gms"}]),
        })
        self.assertEqual(r.status_code, 201, getattr(r, "data", r.content))
        li = Invoice.objects.get(invoice_number="W4-1").lineitem_set.get()
        self.assertEqual(li.amount - li.cgst - li.sgst - li.igst, D("62294.96"))
        self.assertEqual(li.quantity, D("10.124"))


class InwardBillOwnFirmTest(BaseAPITestCase):
    """The review of P2-G2 (M6). Inward Bills, AI import's twin, booked the firm as its own supplier, called its own
    GSTIN read with a space "doesn't match this firm", and pre-filled the firm as the supplier from the customer
    fields."""

    def _extract(self, **fake):
        f = SimpleUploadedFile("b.jpg", b"x", content_type="image/jpeg")
        read = {"invoice_number": "J-5", "invoice_date": "2026-05-05", "line_items": [], **fake}
        with patch("billing.api.inward_bills.AIInvoiceProcessor.process_invoice_image", return_value=read):
            return self.client.post(reverse("inward-bill-extract"), {"file": f, "business_id": self.business.id})

    def test_the_firms_own_gstin_as_the_supplier_is_refused(self):
        resp = self.client.post(reverse("inward-bill-list"), {
            "business_id": self.business.id, "supplier_name": self.business.name, "supplier_gstin": self.business.gst_number,
            "invoice_number": "OWN-1", "invoice_date": "2026-05-05",
            "lines": json.dumps([{"product_name": "Silver", "hsn_code": "711319", "quantity": "1", "rate": "10000",
                                  "gst_tax_rate": "0.03", "unit": "gms"}])})
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertIn("itself", str(resp.data))
        self.assertFalse(Invoice.objects.filter(invoice_number="OWN-1").exists())

    def test_the_firms_gstin_read_with_a_space_is_the_firms(self):
        g = self.business.gst_number
        resp = self._extract(buyer_gst_number=f"{g[:7]} {g[7:]}", buyer_name="", seller_gst_number="27AABCR1718E1ZP",
                             seller_name="ACME SUPPLIES")
        self.assertFalse(resp.data["warnings"]["gstin_mismatch"])

    def test_the_firms_misread_gstin_beside_its_name_is_the_firms(self):
        resp = self._extract(buyer_gst_number=self.business.gst_number[:14], buyer_name=f"M/s {self.business.name}",
                             seller_gst_number="27AABCR1718E1ZP", seller_name="ACME SUPPLIES")
        self.assertFalse(resp.data["warnings"]["gstin_mismatch"])

    def test_a_bill_to_another_gstin_is_still_flagged(self):
        resp = self._extract(buyer_gst_number="27AABCR1718E1ZP", buyer_name=self.business.name,
                             seller_gst_number="", seller_name="SOMEONE")
        self.assertTrue(resp.data["warnings"]["gstin_mismatch"])

    def test_the_firm_read_into_the_customer_fields_isnt_the_supplier(self):
        resp = self._extract(customer_name=self.business.name, customer_gst_number=self.business.gst_number)
        self.assertEqual((resp.data["supplier"]["name"], resp.data["supplier"]["gstin"]), ("", ""))

    def _create(self, number, name, gstin=""):
        return self.client.post(reverse("inward-bill-list"), {
            "business_id": self.business.id, "supplier_name": name, "supplier_gstin": gstin,
            "invoice_number": number, "invoice_date": "2026-05-05",
            "lines": json.dumps([{"product_name": "Silver", "hsn_code": "711319", "quantity": "1", "rate": "10000",
                                  "gst_tax_rate": "0", "unit": "gms"}])})

    def test_a_supplier_named_as_the_firm_with_no_gstin_is_refused(self):
        # R6: the mirror's record of the firm was found, and the firm booked as its own supplier (re-review, S-d).
        Customer.objects.create(workspace_id=1, name=self.business.name, gst_number=self.business.gst_number)
        for number, name in (("OWN-2", self.business.name), ("OWN-3", f"M/s {self.business.name}")):
            resp = self._create(number, name)
            self.assertEqual(resp.status_code, 400, resp.data)
            self.assertIn("itself", str(resp.data))
        self.assertFalse(Invoice.objects.filter(invoice_number__startswith="OWN-").exists())

    def test_a_supplier_on_file_under_the_firms_gstin_is_refused_whatever_its_name(self):
        # The mirror's record of the firm from before a rename (S-d).
        old = Customer.objects.create(workspace_id=1, name="OLD FIRM NAME", gst_number=self.business.gst_number)
        resp = self._create("OWN-4", "OLD FIRM NAME")
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertIn("itself", str(resp.data))
        self.assertFalse(Invoice.objects.filter(invoice_number="OWN-4").exists())
        # Refused, the firm isn't left among its own suppliers (re-review of P2-G2, N5).
        self.assertNotIn(self.business, old.businesses.all())

    def test_a_supplier_named_as_the_firm_under_a_misread_gstin_is_refused(self):
        # A new supplier named as the firm would have been created under the misread GSTIN, with credit (N6).
        g = self.business.gst_number
        resp = self._create("OWN-5", f"M/s {self.business.name}", gstin=g[:14] + ("Z" if g[14] != "Z" else "Y"))
        self.assertEqual(resp.status_code, 400, resp.data)
        self.assertIn("itself", str(resp.data))

    def test_the_customer_fields_are_the_supplier_not_the_buyer(self):
        # The prompt's rule 7: flagged "doesn't match this firm" for the supplier's own GSTIN (re-review, S-f).
        resp = self._extract(customer_name="ACME SUPPLIES", customer_gst_number="27AABCR1718E1ZP")
        self.assertFalse(resp.data["warnings"]["gstin_mismatch"])
        self.assertEqual(resp.data["supplier"]["gstin"], "27AABCR1718E1ZP")



class InwardBillTotalsTest(BaseAPITestCase):
    """The register's totals line (C-38): the filtered bills' count, taxable as the returns compute it, the heads
    and the bills' totals, over every page, not the 15 shown. It showed a count only."""

    def setUp(self):
        super().setUp()
        from billing.models import Business

        self.other = Business.objects.create(name="Other Firm", address="Jaipur", gst_number="08BBBBB0000B1Z5",
                                             mobile_number="9876543219")
        self.numbers = iter(range(1, 200))

    def bill(self, date="2026-09-10", firm=None, lines=(("100", "1000", "1030"),), total=None, supplier=None):
        """lines: (qty, rate, amount); each at 3%, CGST and SGST halves of the amount's tax."""
        supplier = supplier or self.customer
        inv = Invoice.objects.create(
            workspace_id=1, business=firm or self.business, customer=supplier, invoice_number=f"T-{next(self.numbers)}",
            invoice_date=date, type_of_invoice=INVOICE_TYPE_INWARD, total_amount=0,
        )
        for qty, rate, amount in lines:
            tax = (D(amount) - D(amount) / D("1.03")).quantize(D("0.01")) if D(amount) else D("0")
            LineItem.objects.create(
                workspace_id=1, customer=supplier, invoice=inv, product_name="Gold", hsn_code="7108",
                gst_tax_rate="0.03", quantity=qty, rate=rate, cgst=tax / 2, sgst=tax / 2, igst="0", amount=amount,
                unit="gms",
            )
        Invoice.objects.filter(pk=inv.pk).update(total_amount=D(total) if total else sum(D(a) for *_, a in lines))
        return inv

    def totals(self, **params):
        resp = self.client.get(reverse("inward-bill-list"), params)
        self.assertEqual(resp.status_code, 200, resp.data)
        return resp.data

    def test_every_filtered_bill_not_the_page_shown(self):
        for _ in range(16):
            self.bill()
        data = self.totals()
        self.assertEqual(len(data["results"]), 15)
        self.assertEqual(data["totals"]["count"], 16)
        self.assertEqual(data["totals"]["total"], "16480.00")
        self.assertEqual(data["totals"]["cgst"], "240.00")
        self.assertEqual(data["totals"]["sgst"], "240.00")
        self.assertEqual(data["totals"]["igst"], "0.00")
        self.assertEqual(data["totals"]["taxable"], "16000.00")

    def test_the_filters_the_list_takes(self):
        self.bill(date="2026-09-01")
        self.bill(date="2026-09-30", total="2060.50", lines=(("2", "1000", "2060.50"),))
        self.bill(date="2026-08-31")
        self.bill(date="2026-09-15", firm=self.other)
        named = Customer.objects.create(workspace_id=1, name="SHAH BULLION", gst_number="08CCCCC0000C1Z5")
        self.bill(date="2026-09-20", supplier=named)
        sept = {"date_from": "2026-09-01", "date_to": "2026-09-30"}
        self.assertEqual(self.totals(**sept)["totals"]["count"], 4)
        mine = self.totals(business=self.business.id, **sept)["totals"]
        self.assertEqual((mine["count"], mine["total"]), (3, "4120.50"))
        self.assertEqual(self.totals(q="SHAH", **sept)["totals"]["count"], 1)

    def test_taxable_as_the_returns_compute_it(self):
        from django.db.models import Sum

        from billing.tax_rules import line_taxable_expr

        # A line kept with no amount is quantity x rate; a GSTR-2A lot is its rate.
        self.bill(lines=(("10", "100", "1030"), ("5", "200", "0"), ("1", "5000", "5150")))
        lot = self.bill(lines=(("1", "7000", "7210"),))
        LineItem.objects.filter(invoice=lot).update(unit="lot")
        expected = LineItem.objects.filter(invoice__type_of_invoice=INVOICE_TYPE_INWARD).aggregate(
            t=Sum(line_taxable_expr()))["t"]
        totals = self.totals()["totals"]
        self.assertEqual(D(totals["taxable"]), expected.quantize(D("0.01")))
        # 1000 + 5 x 200 + 5000, and the lot's 7000.
        self.assertEqual(totals["taxable"], "14000.00")

    def test_purchases_only(self):
        self.bill()
        sale = Invoice.objects.create(
            workspace_id=1, business=self.business, customer=self.customer, invoice_number="S-1",
            invoice_date="2026-09-10", type_of_invoice=INVOICE_TYPE_OUTWARD, total_amount=0,
        )
        Invoice.objects.filter(pk=sale.pk).update(total_amount=D("99999"))
        self.assertEqual(self.totals()["totals"]["total"], "1030.00")

    def test_none_on_file(self):
        self.assertEqual(self.totals()["totals"],
                         {"count": 0, "taxable": "0.00", "cgst": "0.00", "sgst": "0.00", "igst": "0.00", "total": "0.00"})

    def test_one_aggregate_query(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        for _ in range(3):
            self.bill(lines=(("1", "1000", "1030"), ("1", "500", "515")))
        with CaptureQueriesContext(connection) as queries:
            totals = self.totals()["totals"]
        sums = [q["sql"] for q in queries if "SUM(" in q["sql"].upper()]
        self.assertEqual(len(sums), 1, sums)
        # Each bill once, however many lines it has (round-2 review M-3): bills summed over a join with their lines
        # counted a two-line bill, and its total, twice (6 bills, 9270.00).
        self.assertEqual((totals["count"], totals["total"]), (3, "4635.00"))
        self.assertEqual((totals["taxable"], totals["cgst"], totals["sgst"]), ("4500.00", "67.50", "67.50"))


class InwardBillTotalsAgainstRowsTest(BaseAPITestCase):
    """C-38, adopted from the round-2 review's RegisterTotalsProbe (M-3): the totals are the register's rows summed,
    each bill counted once, over every page and filter: bills of many lines, IGST, a lot, a line kept with no amount
    and a round-off."""

    def setUp(self):
        super().setUp()
        from billing.models import Business

        self.supplier = Customer.objects.create(name="SURAT BULLION", gst_number="24AAAAA1111A1Z5")
        self.other = Business.objects.create(name="Other Firm", address="Jaipur", gst_number="08BBBBB0000B1Z5",
                                             mobile_number="9876543219")
        self.n = 0

    def make(self, kind, lines, date="2026-09-10", firm=None, party=None, round_off="0"):
        """lines: (product, qty, rate, amount, cgst, sgst, igst, unit)."""
        self.n += 1
        inv = Invoice.objects.create(
            workspace_id=1, business=firm or self.business, customer=party or self.customer,
            invoice_number=f"RV-{self.n}", invoice_date=date, type_of_invoice=kind, total_amount=0,
        )
        for name, qty, rate, amount, cgst, sgst, igst, unit in lines:
            LineItem.objects.create(
                workspace_id=1, customer=inv.customer, invoice=inv, product_name=name, hsn_code="7113",
                gst_tax_rate=D("0.03"), quantity=D(qty), rate=D(rate), amount=D(amount), cgst=D(cgst), sgst=D(sgst),
                igst=D(igst), unit=unit,
            )
        total = sum((D(line[3]) for line in lines), D("0")) + D(round_off)
        Invoice.objects.filter(pk=inv.pk).update(total_amount=total, round_off=D(round_off))

    def seed(self):
        g = ("Gold", "10", "100", "1030", "15", "15", "0", "gms")
        self.make(INVOICE_TYPE_INWARD, [g, g, g])  # three lines
        self.make(INVOICE_TYPE_INWARD, [("Silver", "2.345", "75.55", "182.49", "0", "0", "5.31", "gms"),
                                        ("Stone", "5", "200", "0", "0", "0", "0", "ct"),
                                        ("Lot", "1", "7000", "7210.48", "105", "105", "0", "lot")],
                  party=self.supplier, round_off="-0.48")
        self.make(INVOICE_TYPE_INWARD, [g, g], date="2026-10-01", firm=self.other)
        self.make(INVOICE_TYPE_OUTWARD, [g, g])  # a sale: not the register's

    def rows(self, **params):
        data = self.client.get(reverse("inward-bill-list"), {"page_size": 500, **params}).data
        return data["results"], data["totals"]

    def test_totals_are_the_rows_summed_and_count_each_bill_once(self):
        self.seed()
        for params in ({}, {"business": self.business.id}, {"date_from": "2026-10-01"}, {"q": "SURAT"}):
            rows, totals = self.rows(**params)
            self.assertEqual(totals["count"], len(rows), params)
            for key, field in (("taxable", "taxable"), ("cgst", "cgst"), ("sgst", "sgst"), ("igst", "igst"),
                               ("total", "total_amount")):
                summed = sum((D(r[field]) for r in rows), D("0")).quantize(D("0.01"))
                self.assertEqual(D(totals[key]), summed, (params, key))

    def test_the_gst_pages_purchase_taxable_agrees(self):
        """Twin: the GST page's purchase slabs for the same firm and dates sum to the register's taxable and heads."""
        self.seed()
        _, totals = self.rows(business=self.business.id, date_from="2026-09-01", date_to="2026-09-30")
        slabs = self.client.get(reverse("invoice-gst-summary"), {
            "business_id": self.business.id, "start_date": "2026-09-01", "end_date": "2026-09-30",
        }).data["rate_slabs"]["inward"]
        for key in ("taxable", "cgst", "sgst", "igst"):
            self.assertAlmostEqual(sum(s[key] for s in slabs), float(totals[key]), places=2, msg=key)

    def test_the_page_of_one_still_totals_every_bill(self):
        self.seed()
        data = self.client.get(reverse("inward-bill-list"), {"page_size": 1, "page": 2}).data
        self.assertEqual(len(data["results"]), 1)
        self.assertEqual(data["totals"]["count"], 3)
        # 3 x 1030 + (182.49 + 0 + 7210.48 - 0.48) + 2 x 1030
        self.assertEqual(data["totals"]["total"], "12542.49")
