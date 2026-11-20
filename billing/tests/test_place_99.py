"""The place-99 ruling (full review of PR 2, R1's triage): a place of supply the app works out that
place_of_supply_problem refuses, the Centre's 99 above all, is stored as none, as PR 3's form leaves it, the server
then going by the parties; a place the file itself states stays refused. One test a path: bulk import, AI import's
create, the bill edit and the AI read. Each stored or read 99, which the GSTR-1 upload refuses.

The trap: the final place of each chain is what is checked. AI import falls back to the printed place, then the
counter's, when the heads give none: a 99 dropped inside place_from_heads would book an IGST bill to the counter, CGST
+ SGST.
"""

from decimal import Decimal as D

from django.contrib.auth.models import Group, User
from django.test import TestCase
from django.urls import reverse
from rest_framework.test import APIClient

from billing.models import Business, Customer, Invoice, LineItem
from billing.tax_rules import worked_out_place
from billing.utils import AIInvoiceProcessor


def _client_as(role):
    user = User.objects.create_user(username=f"{role}_p99", password="pw")
    user.groups.add(Group.objects.get_or_create(name=role)[0])
    client = APIClient()
    client.force_authenticate(user=user)
    return client


LINE = {"product_name": "Gold", "hsn_code": "711319", "quantity": 1, "rate": 10000, "gst_tax_rate": 0.03}


class Place99Test(TestCase):
    def setUp(self):
        self.firm = Business.objects.create(name="AARAV JEWELLERS", gst_number="08AAACA1234A1Z5", state_name="RAJASTHAN")
        self.client = _client_as("editor")
        self.cj = Customer.objects.create(name="CJ WALKIN", state_name="CENTRE JURISDICTION")
        self.cj.businesses.add(self.firm)

    def test_the_rule(self):
        self.assertEqual([worked_out_place(code) for code in ("99", "08", "", "40")], ["", "08", "", ""])

    def test_bulk_import_stores_none_for_a_place_its_heads_give_as_99(self):
        row = {"invoiceNumber": "C-1", "invoice_date": "2026-05-10", "customerName": "CJ WALKIN", "customerGST": "",
               "type": "OUTWARD", "total": 10300,
               "items": [{"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 1, "rate": 10000, "cgst": 0,
                          "sgst": 0, "igst": 300, "amount": 10300}]}
        r = self.client.post(reverse("bulk-invoice-import"), {"business_id": self.firm.id, "invoices": [row]},
                             format="json")
        self.assertEqual((r.data["created"], r.data["errors"]), (1, []), r.data)
        bill = Invoice.objects.get(invoice_number="C-1")
        self.assertEqual((bill.place_of_supply, bill.lineitem_set.get().igst), ("", D("300")))

    def test_bulk_import_stores_none_for_a_counter_place_of_99(self):
        # No heads: a registered buyer whose GSTIN begins 99 is sent the goods there (default_place_of_supply).
        Customer.objects.create(name="CENTRE OFFICE", gst_number="99AAACC1234A1Z5").businesses.add(self.firm)
        row = {"invoiceNumber": "C-4", "invoice_date": "2026-05-10", "customerName": "CENTRE OFFICE",
               "customerGST": "99AAACC1234A1Z5", "type": "OUTWARD", "total": 10300,
               "items": [{"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 1, "rate": 10000}]}
        r = self.client.post(reverse("bulk-invoice-import"), {"business_id": self.firm.id, "invoices": [row]},
                             format="json")
        self.assertEqual((r.data["created"], r.data["errors"]), (1, []), r.data)
        self.assertEqual(Invoice.objects.get(invoice_number="C-4").place_of_supply, "")

    def test_bulk_import_still_refuses_a_99_the_file_states(self):
        row = {"invoiceNumber": "C-5", "invoice_date": "2026-05-10", "customerName": "CJ WALKIN", "customerGST": "",
               "type": "OUTWARD", "total": 10300, "placeOfSupply": "99",
               "items": [{"productName": "Gold", "hsn": "711319", "gstRate": 3, "qty": 1, "rate": 10000, "cgst": 0,
                          "sgst": 0, "igst": 300, "amount": 10300}]}
        r = self.client.post(reverse("bulk-invoice-import"), {"business_id": self.firm.id, "invoices": [row]},
                             format="json")
        self.assertEqual((r.data["created"], r.data["errors"]), (0, [
            "Invoice C-5: Use a State's 2-digit GST code, as 08 for Rajasthan, or leave it blank."]))

    def _ai_create(self, number, **read):
        r = self.client.post(reverse("ai-invoice-create"), {
            "business_id": self.firm.id, "type_of_invoice": "outward",
            "invoice_data": {"customer_name": "WALK IN", "invoice_number": number, "invoice_date": "2026-09-12",
                             "line_items": [LINE], **read}}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        bill = Invoice.objects.get(id=r.data["invoice_id"])
        line = bill.lineitem_set.get()
        return bill.place_of_supply, "IGST" if line.igst else "CGST+SGST"

    def test_ai_create_stores_none_for_a_printed_place_of_99(self):
        for n, printed in enumerate(("99", "Centre Jurisdiction")):
            with self.subTest(printed=printed):
                self.assertEqual(self._ai_create(f"C-2{n}", place_of_supply=printed), ("", "CGST+SGST"))

    def test_ai_create_keeps_igst_for_a_buyer_of_99_its_heads_send_there(self):
        # The trap: the heads' 99 is dropped at the end of the chain, not inside it, or the bill fell to the counter.
        self.assertEqual(self._ai_create("C-6", customer_name="CJ WALKIN", igst_total=300), ("", "IGST"))

    def test_the_ai_read_gives_no_place_and_no_state_for_99(self):
        read = AIInvoiceProcessor._convert_to_dict({"place_of_supply": "Centre Jurisdiction",
                                                    "customer_state_name": "99", "line_items": []})
        self.assertEqual((read["place_of_supply"], read["customer_state_name"]), ("", ""))
        read = AIInvoiceProcessor._convert_to_dict({"place_of_supply": "08-Rajasthan", "customer_state_name": "Gujarat",
                                                    "line_items": []})
        self.assertEqual((read["place_of_supply"], read["customer_state_name"]), ("08", "GUJARAT"))

    def test_the_edit_of_an_old_walk_in_sale_stores_none_for_99(self):
        bill = Invoice.objects.create(workspace_id=1, business=self.firm, customer=self.cj, invoice_number="C-3",
                                      invoice_date="2026-06-15", type_of_invoice="outward", total_amount=D("10300"))
        line = LineItem.objects.create(workspace_id=1, invoice=bill, customer=self.cj, product_name="Silver",
                                       hsn_code="711311", gst_tax_rate=D("0.03"), quantity=D("100"), rate=D("100"),
                                       amount=D("10300"), cgst=D("0"), sgst=D("0"), igst=D("300"), unit="gms")
        Invoice.objects.filter(pk=bill.pk).update(place_of_supply="")
        sent = {"product_name": "Silver", "hsn_code": "711311", "gst_tax_rate": "0.03", "quantity": "100", "rate": "100",
                "unit": "gms", "amount": "10300", "cgst": "0", "sgst": "0", "igst": "300", "stored_line_id": line.pk}
        r = _client_as("admin").post(reverse("invoice-update-line-items", args=[bill.id]),
                                     {"invoice": {"payment_mode": "cash"}, "line_items": [sent]}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        bill.refresh_from_db()
        self.assertEqual((bill.place_of_supply, bill.lineitem_set.get().igst), ("", D("300")))
