"""DB-level guard: one outward number per business per financial year.

next_invoice_number is a read-then-write suggestion, so two counters saving at
the same moment can take the same number. The constraint turns that race from
silent duplicate data into an IntegrityError, which the API maps to a 409.
"""

from django.db import IntegrityError, transaction
from django.urls import reverse

from billing.constants import INVOICE_TYPE_INWARD, INVOICE_TYPE_OUTWARD
from billing.models import Customer, Invoice
from billing.tests.test_base import BaseAPITestCase


class OutwardNumberConstraintTest(BaseAPITestCase):
    def _mk(self, number, date, inv_type=INVOICE_TYPE_OUTWARD, customer=None):
        return Invoice.objects.create(
            workspace_id=1, business=self.business, customer=customer or self.customer,
            invoice_number=number, invoice_date=date,
            type_of_invoice=inv_type, total_amount=0,
        )

    def test_same_number_same_fy_is_rejected_by_the_db(self):
        self._mk("42", "2026-05-01")
        with self.assertRaises(IntegrityError), transaction.atomic():
            self._mk("42", "2026-11-30")          # same FY 2026-27

    def test_same_number_next_fy_is_fine(self):
        self._mk("42", "2026-05-01")               # FY 2026-27
        self._mk("42", "2027-04-01")               # FY 2027-28 — numbering restarts
        self.assertEqual(Invoice.objects.filter(invoice_number="42").count(), 2)

    def test_fy_boundary_march_vs_april(self):
        self._mk("7", "2026-03-31")                # FY 2025-26
        self._mk("7", "2026-04-01")                # FY 2026-27
        self.assertEqual(Invoice.objects.filter(invoice_number="7").count(), 2)

    def test_inward_bills_are_not_constrained(self):
        # Two suppliers both issuing "001" in the same year is ordinary.
        other = Customer.objects.create(workspace_id=1, name="OTHER SUPPLIER",
                                        gst_number="27AABCR1718E1ZP", state_name="MAHARASHTRA")
        other.businesses.add(self.business)
        self._mk("001", "2026-05-01", inv_type=INVOICE_TYPE_INWARD)
        self._mk("001", "2026-06-01", inv_type=INVOICE_TYPE_INWARD, customer=other)
        self.assertEqual(Invoice.objects.filter(invoice_number="001").count(), 2)

    def test_empty_numbers_are_exempt(self):
        self._mk("", "2026-05-01")
        self._mk("", "2026-06-01")                 # drafts/imports without numbers
        self.assertEqual(Invoice.objects.filter(invoice_number="").count(), 2)

    def test_api_race_maps_to_409_not_500(self):
        self._mk("RACE-9", "2026-05-01")
        resp = self.client.post(reverse("invoice-list"), {
            "business": self.business.id, "customer": self.customer.id,
            "invoice_number": "RACE-9", "invoice_date": "2026-08-01",
            "type_of_invoice": INVOICE_TYPE_OUTWARD,
            "line_items": [{"product_name": "Gold", "hsn_code": "711319",
                            "gst_tax_rate": "0.03", "quantity": "1", "rate": "100",
                            "cgst": "1.5", "sgst": "1.5", "igst": "0",
                            "amount": "103", "unit": "gms"}],
        }, format="json")
        self.assertEqual(resp.status_code, 409, resp.data)
        self.assertEqual(resp.data["error"], "duplicate_invoice_number")


class EditedNumberTest(BaseAPITestCase):
    """An edited number is stored trimmed, as on create, so "108 " can't sit beside "108" (B-35)."""

    LINES = [{"product_name": "Gold", "hsn_code": "711319", "gst_tax_rate": "0.03",
              "quantity": "1", "rate": "100", "cgst": "1.5", "sgst": "1.5", "igst": "0",
              "amount": "103", "unit": "gms"}]

    def setUp(self):
        super().setUp()
        self.bill = self._mk("109")

    def _mk(self, number):
        return Invoice.objects.create(
            workspace_id=1, business=self.business, customer=self.customer,
            invoice_number=number, invoice_date="2026-08-01",
            type_of_invoice=INVOICE_TYPE_OUTWARD, total_amount=0,
        )

    def _edit(self, number):
        return self.client.post(
            reverse("invoice-update-line-items", args=[self.bill.id]),
            {"invoice": {"invoice_number": number}, "line_items": self.LINES}, format="json")

    def _stored(self):
        return Invoice.objects.get(pk=self.bill.pk).invoice_number

    def _check(self, number, **extra):
        return self.client.get(reverse("invoice-check-duplicate"), {
            "invoice_number": number, "business_id": self.business.id,
            "type_of_invoice": "outward", "invoice_date": "2026-08-01", **extra}).data

    def test_an_edited_number_is_stored_trimmed(self):
        r = self._edit(" 110 ")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(self._stored(), "110")

    def test_a_taken_number_with_spaces_around_it_is_a_409(self):
        self._mk("108")
        r = self._edit("108 ")
        self.assertEqual(r.status_code, 409, r.data)
        self.assertEqual(self._stored(), "109")

    def test_a_blank_number_is_refused(self):
        for blank in ("", "   ", None):
            r = self._edit(blank)
            self.assertEqual(r.status_code, 400, repr(blank))
            self.assertIn("Invoice number", r.data["error"])
        self.assertEqual(self._stored(), "109")

    def test_the_duplicate_check_reads_a_number_with_spaces_as_trimmed(self):
        self._mk("108")
        self.assertTrue(self._check(" 108 ")["exists"])

    def test_the_duplicate_check_can_leave_out_the_bill_being_edited(self):
        self.assertTrue(self._check("109")["exists"])
        self.assertFalse(self._check("109", exclude_id=self.bill.id)["exists"])


class FourthDecimalTest(BaseAPITestCase):
    """The form's API paths refuse a quantity or rate with more than 3 decimals (B-12)."""

    LINE = {"product_name": "Gold", "hsn_code": "711319", "gst_tax_rate": "0.03", "quantity": "10.1235",
            "rate": "1000", "cgst": "151.85", "sgst": "151.85", "igst": "0", "amount": "10427.20", "unit": "gms"}

    def test_a_new_bill_is_refused_and_not_created(self):
        r = self.client.post(reverse("invoice-list"), {
            "business": self.business.id, "customer": self.customer.id, "invoice_number": "DEC-1",
            "invoice_date": "2026-08-01", "type_of_invoice": INVOICE_TYPE_OUTWARD, "line_items": [self.LINE],
        }, format="json")
        self.assertEqual(r.status_code, 400, r.data)
        self.assertIn("3 digits after the point", str(r.data))
        self.assertFalse(Invoice.objects.filter(invoice_number="DEC-1").exists())

    def test_an_edit_is_refused_and_the_lines_stay(self):
        r = self.client.post(reverse("invoice-update-line-items", args=[self.invoice.id]),
                             {"line_items": [self.LINE]}, format="json")
        self.assertEqual(r.status_code, 400, r.data)
        self.assertEqual(
            list(self.invoice.lineitem_set.values_list("product_name", flat=True)), ["Test Product"])


class LegacyNumberTest(BaseAPITestCase):
    """A bill stored before numbers were trimmed stays editable (review of B-35).

    "108 " and "108" can both exist from before. Trimmed on every edit, "108 "
    became "108" and collided: a 409 on any change to that bill, even its payment.
    """

    LINES = EditedNumberTest.LINES

    def setUp(self):
        super().setUp()
        self.legacy = Invoice.objects.create(
            workspace_id=1, business=self.business, customer=self.customer,
            invoice_number="108 ", invoice_date="2026-08-01",
            type_of_invoice=INVOICE_TYPE_OUTWARD, total_amount=0)
        Invoice.objects.create(
            workspace_id=1, business=self.business, customer=self.customer,
            invoice_number="108", invoice_date="2026-08-02",
            type_of_invoice=INVOICE_TYPE_OUTWARD, total_amount=0)

    def _edit(self, number):
        return self.client.post(
            reverse("invoice-update-line-items", args=[self.legacy.id]),
            {"invoice": {"invoice_number": number, "payment_mode": "cash"}, "line_items": self.LINES}, format="json")

    def test_an_edit_that_keeps_the_number_saves(self):
        for sent in ("108", "108 "):
            r = self._edit(sent)
            self.assertEqual(r.status_code, 200, (sent, r.data))
            legacy = Invoice.objects.get(pk=self.legacy.pk)
            self.assertEqual((legacy.invoice_number, legacy.payment_mode), ("108 ", "cash"))

    def test_a_changed_number_is_trimmed_and_checked(self):
        Invoice.objects.create(workspace_id=1, business=self.business, customer=self.customer, invoice_number="111",
                               invoice_date="2026-08-03", type_of_invoice=INVOICE_TYPE_OUTWARD, total_amount=0)
        self.assertEqual(self._edit("111").status_code, 409)
        r = self._edit(" 110 ")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(Invoice.objects.get(pk=self.legacy.pk).invoice_number, "110")

    def test_a_padded_number_with_no_twin_is_saved_trimmed(self):
        # GSTR-1 sends the number as stored, and the portal refuses spaces.
        alone = Invoice.objects.create(workspace_id=1, business=self.business, customer=self.customer,
                                       invoice_number="77 ", invoice_date="2026-08-01",
                                       type_of_invoice=INVOICE_TYPE_OUTWARD, total_amount=0)
        r = self.client.post(reverse("invoice-update-line-items", args=[alone.id]),
                             {"invoice": {"invoice_number": "77"}, "line_items": self.LINES}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(Invoice.objects.get(pk=alone.pk).invoice_number, "77")

    def test_a_padded_twin_moved_into_its_twins_year_is_a_409(self):
        old = Invoice.objects.create(workspace_id=1, business=self.business, customer=self.customer,
                                     invoice_number="55 ", invoice_date="2025-08-01",
                                     type_of_invoice=INVOICE_TYPE_OUTWARD, total_amount=0)
        Invoice.objects.create(workspace_id=1, business=self.business, customer=self.customer, invoice_number="55",
                               invoice_date="2026-08-01", type_of_invoice=INVOICE_TYPE_OUTWARD, total_amount=0)
        r = self.client.post(reverse("invoice-update-line-items", args=[old.id]),
                             {"invoice": {"invoice_number": "55", "invoice_date": "2026-08-05"}, "line_items": self.LINES},
                             format="json")
        self.assertEqual(r.status_code, 409, r.data)
        self.assertEqual(str(Invoice.objects.get(pk=old.pk).invoice_date), "2025-08-01")


class InwardDuplicateTest(BaseAPITestCase):
    """Two suppliers may both number a bill "1": a purchase is a duplicate only from the same supplier (review of B-35)."""

    def setUp(self):
        super().setUp()
        self.other = Customer.objects.create(workspace_id=1, name="SECOND SUPPLIER",
                                             gst_number="27AABCR1718E1ZP", state_name="MAHARASHTRA")
        Invoice.objects.create(workspace_id=1, business=self.business, customer=self.customer,
                               invoice_number="1", invoice_date="2026-08-01",
                               type_of_invoice=INVOICE_TYPE_INWARD, total_amount=0)

    def _check(self, **extra):
        return self.client.get(reverse("invoice-check-duplicate"), {
            "invoice_number": "1", "business_id": self.business.id,
            "type_of_invoice": "inward", "invoice_date": "2026-08-05", **extra}).data["exists"]

    def test_another_suppliers_bill_1_is_no_duplicate(self):
        self.assertFalse(self._check(customer_id=self.other.id))

    def test_the_same_suppliers_bill_1_is(self):
        self.assertTrue(self._check(customer_id=self.customer.id))

    def test_without_a_supplier_any_bill_1_counts_as_before(self):
        self.assertTrue(self._check())

    def test_one_supplier_on_two_records_is_one_supplier(self):
        # The same GSTIN on two customer records: the purchase rule (find_duplicate) matches suppliers by GSTIN.
        twin = Customer.objects.create(workspace_id=1, name="TEST CUSTOMER (OLD RECORD)",
                                       gst_number=self.customer.gst_number, state_name="MAHARASHTRA")
        self.assertTrue(self._check(customer_id=twin.id))

    def test_a_number_spelt_another_way_is_the_same_bill(self):
        Invoice.objects.create(workspace_id=1, business=self.business, customer=self.customer,
                               invoice_number="SJ/101", invoice_date="2026-08-01",
                               type_of_invoice=INVOICE_TYPE_INWARD, total_amount=0)
        found = self.client.get(reverse("invoice-check-duplicate"), {
            "invoice_number": "SJ-101", "business_id": self.business.id, "type_of_invoice": "inward",
            "invoice_date": "2026-08-05", "customer_id": self.customer.id}).data["exists"]
        self.assertTrue(found)

    def test_the_bill_being_edited_is_left_out(self):
        bill = Invoice.objects.get(invoice_number="1", type_of_invoice=INVOICE_TYPE_INWARD)
        self.assertFalse(self._check(customer_id=self.customer.id, exclude_id=bill.id))
