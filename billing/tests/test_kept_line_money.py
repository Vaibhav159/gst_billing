"""An edit keeps a stored line's money while its figures are unchanged (review of B-12).

A supplier's bill read with a 4-decimal weight is stored at the bill's own
taxable, Rs 62,294.96, while the weight column rounds to 10.124. The bill form
worked every line out again from 10.124 x 6,153.50 = Rs 62,298.03, so changing
only the payment mode moved the bill off the supplier's GSTR-1, and the credit
off GSTR-2B. The form now names the stored line it left as it was, and the
server keeps that line's money, but only when its figures still match.
"""

from decimal import Decimal as D

from django.urls import reverse

from billing.constants import INVOICE_TYPE_INWARD
from billing.models import Invoice, LineItem
from billing.tests.test_base import BaseAPITestCase


class KeptLineMoneyTest(BaseAPITestCase):
    def setUp(self):
        super().setUp()
        self.bill = self._bill("DOC-1")
        self.line = self._line(self.bill)

    def _bill(self, number):
        return Invoice.objects.create(
            workspace_id=1, business=self.business, customer=self.customer, invoice_number=number,
            invoice_date="2026-08-01", type_of_invoice=INVOICE_TYPE_INWARD, total_amount=D("64163.80"))

    def _line(self, bill):
        return LineItem.objects.create(
            invoice=bill, customer=self.customer, product_name="Gold", hsn_code="711319",
            quantity=D("10.124"), rate=D("6153.5"), gst_tax_rate=D("0.03"),
            cgst=D("934.42"), sgst=D("934.42"), igst=D("0"), amount=D("64163.80"), unit="gms")

    def _as_sent(self, **change):
        # What the form sends for the line it loaded and left alone.
        line = {"product_name": "Gold", "hsn_code": "711319", "gst_tax_rate": "0.03", "quantity": "10.124",
                "rate": "6153.5", "unit": "gms", "cgst": "934.42", "sgst": "934.42", "igst": "0",
                "amount": "64163.80", "stored_line_id": str(self.line.id)}
        line.update(change)
        return line

    def _edit(self, *lines):
        return self.client.post(
            reverse("invoice-update-line-items", args=[self.bill.id]),
            {"invoice": {"payment_mode": "bank"}, "line_items": list(lines)}, format="json")

    def test_an_edit_keeps_an_unchanged_lines_money(self):
        r = self._edit(self._as_sent())
        self.assertEqual(r.status_code, 200, r.data)
        li = Invoice.objects.get(pk=self.bill.pk).lineitem_set.get()
        self.assertEqual((li.amount, li.cgst, li.sgst, li.igst), (D("64163.80"), D("934.42"), D("934.42"), D("0")))
        self.assertEqual(Invoice.objects.get(pk=self.bill.pk).total_amount, D("64163.80"))

    def test_a_changed_weight_is_worked_out_again_and_checked(self):
        # The form's own arithmetic for 10.125 g: Rs 62,304.19 + Rs 1,869.13.
        r = self._edit(self._as_sent(quantity="10.125", cgst="934.57", sgst="934.56", amount="64173.32"))
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(Invoice.objects.get(pk=self.bill.pk).lineitem_set.get().amount, D("64173.32"))

    def test_a_changed_weight_with_the_old_money_is_refused(self):
        r = self._edit(self._as_sent(quantity="10.2"))
        self.assertEqual(r.status_code, 400, r.data)

    def test_another_bills_line_lends_no_money(self):
        other_line = self._line(self._bill("DOC-2"))
        r = self._edit(self._as_sent(stored_line_id=str(other_line.id)))
        self.assertEqual(r.status_code, 400, r.data)
        self.assertEqual(Invoice.objects.get(pk=self.bill.pk).lineitem_set.get().pk, self.line.pk)

    def test_a_stored_line_named_twice_is_kept_once(self):
        # Kept twice, the bill would hold the line's money twice with no figure checked.
        r = self._edit(self._as_sent(), self._as_sent())
        self.assertEqual(r.status_code, 400, r.data)
        self.assertEqual(Invoice.objects.get(pk=self.bill.pk).lineitem_set.get().pk, self.line.pk)

    def test_a_line_gone_since_the_bill_was_opened_asks_for_a_reload(self):
        # Saved meanwhile on another device, the bill's lines have new ids.
        r = self._edit(self._as_sent(stored_line_id="999999"))
        self.assertEqual(r.status_code, 400, r.data)
        self.assertIn("changed since", str(r.data))

    def test_only_a_weights_rounding_is_kept_other_gaps_are_worked_out_again(self):
        # Rs 100 above quantity x rate is no weight's 4th decimal: the line is checked, as before. Its tax is
        # its own taxable's (3% of 60,100), so only the gap gives it away.
        LineItem.objects.filter(pk=self.line.pk).update(
            quantity=D("10"), rate=D("6000"), cgst=D("901.50"), sgst=D("901.50"), amount=D("61903"))
        r = self._edit(self._as_sent(quantity="10", rate="6000", cgst="901.50", sgst="901.50", amount="61903"))
        self.assertEqual(r.status_code, 400, r.data)

    def test_a_stored_tax_off_its_rate_is_worked_out_again(self):
        LineItem.objects.filter(pk=self.line.pk).update(
            quantity=D("10"), rate=D("6000"), cgst=D("905"), sgst=D("905"), amount=D("61810"))
        r = self._edit(self._as_sent(quantity="10", rate="6000", cgst="905", sgst="905", amount="61810"))
        self.assertEqual(r.status_code, 400, r.data)
