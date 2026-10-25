"""Credit carried from month to month, and the credit a firm started with (C-01, C-06, C-31).

GSTR-3B is filed month by month, and a month's tax is paid from the credit on
hand then: all the unused credit of earlier months plus its own. The GST page
started every period at nothing, so a month showed tax to pay that earlier
months' credit covered, and a new year never got the last year's credit
(C-01). The credit a firm had on the portal when it started using the app
was taken from the ECRRS balance, which is credit reversed and not yet
reclaimed (it can't pay tax), and was counted again in every period (C-06).
"""

from datetime import date
from decimal import Decimal as D

from django.contrib.auth.models import User
from django.urls import reverse
from rest_framework.test import APITestCase

from billing.models import AuditLog, Business, Customer, Invoice, ITCReclaimLedger, LineItem


class CreditCase(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="credit", password="pw", is_superuser=True, is_staff=True)
        self.client.force_authenticate(user=self.user)
        self.business = Business.objects.create(name="LODHA JEWELLERS", gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")
        self.buyer = Customer.objects.create(name="LOCAL BUYER", state_name="RAJASTHAN")
        self.supplier = Customer.objects.create(name="SUPPLIER LTD", gst_number="08AAECD1234K1Z2", state_name="RAJASTHAN")

    def _bill(self, kind, number, date_, cgst, sgst=None, business=None, igst="0"):
        party = self.buyer if kind == "outward" else self.supplier
        sgst = cgst if sgst is None else sgst
        taxable = (D(cgst) + D(sgst) + D(igst)) / D("0.03")
        inv = Invoice.objects.create(
            business=business or self.business, customer=party, invoice_number=number, invoice_date=date_,
            type_of_invoice=kind, total_amount=taxable + D(cgst) + D(sgst) + D(igst))
        LineItem.objects.create(
            invoice=inv, customer=party, product_name="Gold", hsn_code="711319", gst_tax_rate=D("0.03"),
            quantity=D("1"), rate=taxable, cgst=D(cgst), sgst=D(sgst), igst=D(igst), amount=inv.total_amount)
        return inv

    def _summary(self, start, end, business=None):
        r = self.client.get(reverse("invoice-gst-summary"), {
            "start_date": start, "end_date": end, "business_id": (business or self.business).id})
        self.assertEqual(r.status_code, 200, getattr(r, "data", None))
        return r.data

    def _cash(self, data):
        return data["effective"]["effective_cash"]["total"]


class BroughtForwardTest(CreditCase):
    def test_a_month_is_paid_from_the_credit_earlier_months_left(self):
        # April: Rs 200 of credit left. May: Rs 300 of tax, Rs 100 of it in cash.
        self._bill("outward", "S-1", "2026-04-10", "50")
        self._bill("inward", "P-1", "2026-04-12", "150")
        self._bill("outward", "S-2", "2026-05-10", "150")
        data = self._summary("2026-05-01", "2026-05-31")
        self.assertEqual(self._cash(data), 100.0)
        self.assertEqual(data["credit_brought_forward"], {"cgst": 100.0, "sgst": 100.0, "igst": 0.0, "total": 200.0})
        self.assertEqual(data["effective"]["effective_carry_forward"]["total"], 0.0)
        self.assertEqual(data["gstr3b"]["net_payable"]["total"], 100.0)

    def test_a_new_year_starts_with_the_last_years_credit(self):
        self._bill("inward", "P-1", "2026-03-10", "500")
        self._bill("outward", "S-1", "2026-04-10", "200")
        data = self._summary("2026-04-01", "2027-03-31")
        self.assertEqual(self._cash(data), 0.0)
        self.assertEqual(data["credit_brought_forward"]["total"], 1000.0)
        self.assertEqual(data["effective"]["effective_carry_forward"]["total"], 600.0)

    def test_the_3b_export_pays_from_the_same_credit(self):
        self._bill("inward", "P-1", "2026-04-12", "150")
        self._bill("outward", "S-1", "2026-05-10", "200")
        r = self.client.get(reverse("invoice-gstr-export"), {
            "business_id": self.business.id, "start_date": "2026-05-01", "end_date": "2026-05-31"})
        self.assertEqual(r.data["gstr3b"]["tax_pmt"], {"cgst": 50.0, "sgst": 50.0, "igst": 0.0})

    def test_another_firms_credit_is_not_brought_forward(self):
        other = Business.objects.create(name="SECOND FIRM", gst_number="08AAGPL3375F1ZO", state_name="RAJASTHAN")
        self._bill("inward", "P-1", "2026-04-12", "150", business=other)
        self._bill("outward", "S-1", "2026-05-10", "200")
        data = self._summary("2026-05-01", "2026-05-31")
        self.assertEqual(data["credit_brought_forward"]["total"], 0.0)
        self.assertEqual(self._cash(data), 400.0)

    def test_a_start_with_no_end_is_the_whole_book(self):
        # The list filters by both dates or neither: the whole book, with nothing brought forward to count twice.
        self._bill("inward", "P-1", "2026-03-10", "500")
        self._bill("outward", "S-1", "2026-05-10", "200")
        r = self.client.get(reverse("invoice-gst-summary"), {"start_date": "2026-05-01", "business_id": self.business.id})
        self.assertEqual(r.data["credit_brought_forward"]["total"], 0.0)
        self.assertEqual(r.data["effective"]["effective_carry_forward"]["total"], 600.0)

    def test_igst_credit_brought_in_pays_a_later_months_cgst_and_sgst_first(self):
        # Rule 88A across months: April's IGST credit is used before May's own CGST and SGST credit.
        self._bill("inward", "P-1", "2026-04-10", "0", igst="1000")
        self._bill("outward", "S-1", "2026-05-10", "300")
        self._bill("inward", "P-2", "2026-05-12", "500")
        data = self._summary("2026-05-01", "2026-05-31")
        self.assertEqual(self._cash(data), 0.0)
        self.assertEqual(data["effective"]["effective_carry_forward"],
                         {"cgst": 500.0, "sgst": 500.0, "igst": 400.0, "total": 1400.0})

    def test_a_range_off_the_month_bounds_has_no_net_tax(self):
        # GSTR-3B is filed per month: half of October can't be paid on its own.
        self._bill("outward", "S-1", "2026-10-05", "100")
        self._bill("inward", "P-1", "2026-10-20", "100")
        self._bill("outward", "S-2", "2026-11-10", "100")
        data = self._summary("2026-10-15", "2026-11-30")
        self.assertIsNone(data["effective"]["effective_net_tax"])
        self.assertIsNone(data["credit_brought_forward"])
        self.assertIn("return month", data["net_payable_note"])
        r = self.client.get(reverse("invoice-gstr-export"), {
            "business_id": self.business.id, "start_date": "2026-10-15", "end_date": "2026-11-30"})
        self.assertIsNone(r.data["gstr3b"]["tax_pmt"])
        # Nor up to the middle of one.
        self.assertIsNone(self._summary("2026-10-01", "2026-11-15")["effective"]["effective_net_tax"])

    def test_the_summary_says_why_it_has_no_net_tax(self):
        self.assertEqual(self._summary("2026-10-15", "2026-11-30")["net_payable_reason"], "per_month")
        r = self.client.get(reverse("invoice-gst-summary"), {"start_date": "2026-10-01", "end_date": "2026-10-31"})
        self.assertEqual(r.data["net_payable_reason"], "per_gstin")
        self.assertIsNone(self._summary("2026-10-01", "2026-10-31")["net_payable_reason"])

    def test_whole_months_across_a_range_still_chain(self):
        self._bill("outward", "S-1", "2026-10-05", "100")
        self._bill("inward", "P-1", "2026-10-20", "100")
        self._bill("outward", "S-2", "2026-11-10", "100")
        self.assertEqual(self._cash(self._summary("2026-10-01", "2026-11-30")), 200.0)

    def test_a_date_without_leading_zeros_is_read(self):
        self._bill("inward", "P-1", "2026-04-12", "150")
        self._bill("outward", "S-1", "2026-05-10", "200")
        data = self._summary("2026-5-1", "2026-5-31")
        self.assertEqual(data["credit_brought_forward"]["total"], 300.0)

    def test_the_effective_figures_name_the_credit_brought_forward(self):
        self._bill("inward", "P-1", "2026-04-12", "150")
        effective = self._summary("2026-05-01", "2026-05-31")["effective"]
        self.assertEqual(effective["brought_forward"], 300.0)
        self.assertNotIn("carry_forward_itc", effective)

    def test_all_firms_have_none(self):
        r = self.client.get(reverse("invoice-gst-summary"), {"start_date": "2026-05-01", "end_date": "2026-05-31"})
        self.assertIsNone(r.data["credit_brought_forward"])


class OpeningCreditTest(CreditCase):
    """C-06: the credit on the portal when the firm started, counted once."""

    def _open(self, cgst, sgst, month):
        r = self.client.patch(reverse("business-detail", args=[self.business.id]), {
            "opening_credit_cgst": cgst, "opening_credit_sgst": sgst, "opening_credit_igst": "0",
            "opening_credit_month": month}, format="json")
        self.assertEqual(r.status_code, 200, r.data)

    def test_the_opening_credit_is_used_once_not_in_every_month(self):
        # Rs 60,000 on the portal at the start of April. May uses Rs 50,000 of it; October has Rs 10,000 left.
        self._open("30000", "30000", "2026-04-01")
        self._bill("outward", "S-1", "2026-05-10", "25000")
        self._bill("outward", "S-2", "2026-10-10", "25000")
        self.assertEqual(self._cash(self._summary("2026-05-01", "2026-05-31")), 0.0)
        october = self._summary("2026-10-01", "2026-10-31")
        self.assertEqual(october["credit_brought_forward"]["total"], 10000.0)
        self.assertEqual(self._cash(october), 40000.0)

    def test_it_is_the_credit_at_the_start_of_its_month_in_place_of_the_apps_own_count(self):
        # The app counted Rs 1,000 of credit by March; the portal said Rs 600 at the start of April.
        self._bill("inward", "P-1", "2026-03-10", "500")
        self._open("300", "300", "2026-04-01")
        self.assertEqual(self._summary("2026-04-01", "2026-04-30")["credit_brought_forward"]["total"], 600.0)

    def test_a_period_before_it_goes_by_the_apps_own_count(self):
        self._bill("inward", "P-1", "2026-02-10", "500")
        self._open("300", "300", "2026-04-01")
        self.assertEqual(self._summary("2026-03-01", "2026-03-31")["credit_brought_forward"]["total"], 1000.0)

    def test_a_period_it_falls_in_takes_it_at_its_month(self):
        # April to May, with the portal's Rs 600 as at the start of May: May's Rs 500 is paid from it.
        self._bill("outward", "S-1", "2026-05-10", "250")
        self._open("300", "300", "2026-05-01")
        data = self._summary("2026-04-01", "2026-05-31")
        self.assertEqual(self._cash(data), 0.0)
        self.assertEqual(data["effective"]["effective_carry_forward"]["total"], 100.0)

    def test_it_counts_after_the_periods_last_bill_too(self):
        # Entered for November while November's bills aren't keyed yet: the year still ends on the portal's Rs 600.
        self._bill("inward", "P-1", "2026-04-10", "500")
        self._bill("outward", "S-1", "2026-08-10", "1")
        self._open("300", "300", "2026-11-01")
        data = self._summary("2026-04-01", "2027-03-31")
        self.assertEqual(data["effective"]["effective_carry_forward"]["total"], 600.0)
        self.assertEqual(data["opening_applied"]["month"], "2026-11-01")

    def test_one_inside_the_period_shows_what_it_replaced_and_the_summary_adds_up(self):
        # The app counted Rs 1,000 from March; the portal said Rs 0 at October; November's Rs 600 is paid in cash.
        self._bill("inward", "P-1", "2026-03-10", "500")
        self._bill("outward", "S-1", "2026-11-10", "300")
        self._open("0", "0", "2026-10-01")
        data = self._summary("2026-04-01", "2027-03-31")
        applied = data["opening_applied"]
        self.assertEqual((applied["month"], applied["portal"]["total"], applied["replaced"]["total"]),
                         ("2026-10-01", 0.0, 1000.0))
        self.assertEqual(self._cash(data), 600.0)
        effective = data["effective"]
        output = data["gstr3b"]["output_tax"]["total"]
        self.assertEqual(effective["effective_itc"], 0.0)
        self.assertEqual(output - effective["effective_itc"], self._cash(data) - effective["effective_carry_forward"]["total"])

    def test_one_before_the_period_is_in_the_credit_brought_forward(self):
        self._open("300", "300", "2026-04-01")
        data = self._summary("2026-05-01", "2026-05-31")
        self.assertIsNone(data["opening_applied"])
        self.assertEqual(data["credit_brought_forward"]["total"], 600.0)

    def test_amounts_without_a_month_are_refused(self):
        r = self.client.patch(reverse("business-detail", args=[self.business.id]),
                              {"opening_credit_cgst": "100"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("opening_credit_month", r.data)

    def test_a_firm_holding_amounts_without_a_month_can_still_be_edited(self):
        # As the admin could store it: the firm form's own edits aren't held up by a field it doesn't show.
        Business.objects.filter(pk=self.business.pk).update(opening_credit_cgst=D("100"))
        r = self.client.patch(reverse("business-detail", args=[self.business.id]), {"address": "12 Bazaar"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)

    def test_the_admin_refuses_amounts_without_a_month(self):
        from django.core.exceptions import ValidationError

        firm = Business.objects.get(pk=self.business.pk)
        firm.opening_credit_cgst = D("100")
        with self.assertRaises(ValidationError) as caught:
            firm.full_clean()
        self.assertIn("opening_credit_month", caught.exception.message_dict)

    def test_amounts_alone_change_a_balance_already_dated(self):
        self._open("100", "100", "2026-04-01")
        r = self.client.patch(reverse("business-detail", args=[self.business.id]),
                              {"opening_credit_cgst": "250"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)

    def test_undoing_an_older_firm_edit_keeps_the_balance_entered_after_it(self):
        self.client.patch(reverse("business-detail", args=[self.business.id]), {"address": "12 Bazaar"}, format="json")
        edit = AuditLog.objects.filter(entity="business", action="updated").latest("id")
        self._open("30000", "30000", "2026-04-01")
        self.assertEqual(self.client.post(reverse("auditlog-undo", args=[edit.pk])).status_code, 200)
        firm = Business.objects.get(pk=self.business.pk)
        self.assertEqual(firm.address, "")
        self.assertEqual((firm.opening_credit_cgst, firm.opening_credit_month), (D("30000.00"), date(2026, 4, 1)))

    def test_the_month_is_kept_as_its_first_day(self):
        self._open("100", "100", "2026-04-17")
        self.assertEqual(Business.objects.get(pk=self.business.pk).opening_credit_month, date(2026, 4, 1))

    def test_a_negative_credit_is_refused(self):
        r = self.client.patch(reverse("business-detail", args=[self.business.id]),
                              {"opening_credit_cgst": "-5"}, format="json")
        self.assertEqual(r.status_code, 400)


class EcrrsIsNotCreditTest(CreditCase):
    """C-06: ITC reversed and not yet reclaimed can't pay tax."""

    def test_the_ecrrs_balance_pays_nothing(self):
        ITCReclaimLedger.objects.create(business=self.business, opening_cgst=D("30000"), opening_sgst=D("30000"))
        self._bill("outward", "S-1", "2026-05-10", "25000")
        data = self._summary("2026-05-01", "2026-05-31")
        self.assertEqual(self._cash(data), 50000.0)
        self.assertEqual(data["credit_brought_forward"]["total"], 0.0)

    def test_a_firm_with_no_ecrrs_row_reads_a_zero_balance_in_table_4(self):
        balance = self._summary("2026-05-01", "2026-05-31")["gstr3b_table4"]["ecrrs_opening_balance"]
        self.assertEqual((balance["total"], balance["configured"]), (0.0, False))

    def test_opening_the_ledger_tab_writes_nothing(self):
        # C-31: a GET created the row, and the summary card then said the balance was set.
        r = self.client.get(reverse("itc-reclaim-ledger", args=[self.business.id]))
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["opening_cgst"], "0.00")
        self.assertFalse(ITCReclaimLedger.objects.filter(business=self.business).exists())
