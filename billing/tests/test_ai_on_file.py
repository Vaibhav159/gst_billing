"""Whether a read bill is on file, asked with no read and nothing written (breaker walkthrough W-17).

A tab closed mid-Create left its card held on the device for 2 minutes, its bill booked; the page opened again said
"Being created in another tab" when there was none. Read bill photos now asks the server, which answers as a read
does (bill_on_file): `{"already_on_file": {"id", "message"}}`, or null.
"""

from django.test import TestCase
from django.urls import reverse
from rest_framework.test import APIClient

from billing.models import Business, Customer, Invoice
from billing.tests.test_ai_create import _client_as

FIRM, JAIPUR, KIRAN = "08ABCDE1234A1Z5", "08AACCJ1234B1Z1", "08AAGPL3375F1ZO"


class OnFileLookupTest(TestCase):
    def setUp(self):
        self.firm = Business.objects.create(name="AARAV JEWELLERS", gst_number=FIRM, state_name="RAJASTHAN")
        self.buyer = Customer.objects.create(name="ANIL GUPTA")
        self.supplier = Customer.objects.create(name="JAIPUR BULLION", gst_number=JAIPUR)
        self.sale = Invoice.objects.create(business=self.firm, customer=self.buyer, invoice_number="53",
                                           invoice_date="2026-09-11", type_of_invoice="outward")
        self.purchase = Invoice.objects.create(business=self.firm, customer=self.supplier, invoice_number="J-7",
                                               invoice_date="2026-09-02", type_of_invoice="inward")
        self.client = _client_as("editor")

    def _ask(self, client=None, **params):
        return (client or self.client).get(reverse("ai-invoice-on-file"), {"business_id": self.firm.id, **params})

    def _sale(self, number="53", day="2026-09-11", **params):
        return self._ask(type_of_invoice="outward", invoice_number=number, invoice_date=day, **params)

    def _purchase(self, name="JAIPUR BULLION", gstin=JAIPUR, number="J/7"):
        return self._ask(type_of_invoice="inward", invoice_number=number, invoice_date="02/09/2026",
                         customer_name=name, customer_gst_number=gstin)

    def test_a_sale_on_file_is_said_as_its_read_says_it(self):
        resp = self._sale()
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data, {"already_on_file": {"id": self.sale.id,
                                                         "message": "Bill 53 of 11-09-2026 is already on file."}})

    def test_a_bill_not_on_file_is_null(self):
        self.assertEqual(self._sale("54").data, {"already_on_file": None})
        # Paper series restart each April.
        self.assertEqual(self._sale(day="2027-04-02").data, {"already_on_file": None})
        # A date not read matches nothing.
        self.assertEqual(self._sale(day="").data, {"already_on_file": None})

    def test_a_purchase_on_file_is_its_suppliers(self):
        self.assertEqual(self._purchase().data["already_on_file"],
                         {"id": self.purchase.id, "message": "Bill J-7 of 02-09-2026 is already on file."})
        # Its GSTIN under another name, as the read finds it.
        self.assertEqual(self._purchase(name="JAIPUR BULLION PVT LTD").data["already_on_file"]["id"], self.purchase.id)
        # Another supplier's J-7 is another bill, and asking adds no supplier.
        self.assertEqual(self._purchase(name="SURAT GOLD", gstin="24AACCS1234B1Z1").data, {"already_on_file": None})
        self.assertFalse(Customer.objects.filter(name="SURAT GOLD").exists())

    def test_an_inter_firm_sale_is_on_file_only_with_the_buying_firms_purchase(self):
        # As a read says it: Create books a missing purchase twin (review of P2-G4, I-1).
        kiran = Business.objects.create(name="KIRAN GOLD HOUSE", gst_number=KIRAN, state_name="RAJASTHAN")
        self.assertEqual(self._sale(inter_firm_buyer_business_id=kiran.id).data, {"already_on_file": None})
        party = Customer.objects.create(name="AARAV JEWELLERS", gst_number=FIRM)
        Invoice.objects.create(business=kiran, customer=party, invoice_number="53", invoice_date="2026-09-11",
                               type_of_invoice="inward")
        self.assertEqual(self._sale(inter_firm_buyer_business_id=kiran.id).data["already_on_file"]["id"], self.sale.id)

    def test_a_viewer_may_ask_and_no_sign_in_is_a_401(self):
        self.assertEqual(self._sale(client=_client_as("viewer")).data["already_on_file"]["id"], self.sale.id)
        self.assertEqual(self._sale(client=APIClient()).status_code, 401)

    def test_a_firm_or_kind_it_cant_look_up_is_a_400(self):
        for params in ({"business_id": "abc"}, {"business_id": ""}, {"type_of_invoice": "sale"},
                       {"inter_firm_buyer_business_id": "x"}):
            with self.subTest(params):
                resp = self._ask(**{"type_of_invoice": "outward", "invoice_number": "53",
                                    "invoice_date": "2026-09-11", **params})
                self.assertEqual(resp.status_code, 400, resp.data)
                self.assertIn("error", resp.data)
