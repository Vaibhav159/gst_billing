"""Credit notes in GSTR-1, the GST page and 3B; challans and drafts in none (C-30)."""

import json
from decimal import Decimal

from billing.models import Customer
from billing.services.gstr1 import _less_notes
from billing.tests.test_documents_api import DocumentsTestCase, piece

D = Decimal


class ReturnsTestCase(DocumentsTestCase):
    def setUp(self):
        super().setUp()
        self.client.force_authenticate(self.admin)
        self.local = Customer.objects.create(name="Anita Sharma", state_name="RAJASTHAN", address="Udaipur")
        self.delhi = Customer.objects.create(name="Walk-in Delhi", state_name="DELHI", address="Delhi")
        for party in (self.local, self.delhi):
            party.businesses.add(self.firm)
        # B2B, IGST: Sona Ornaments in Gujarat.
        self.b2b = self.made(self.bill(number="208", day="2026-11-12", customer=self.other,
                                       lines=[piece("Gold necklace 22K", "18.400", local=False),
                                              piece("Gold ring 22K", "5.200", local=False)]))
        # B2CS, local: a walk-in at the counter.
        self.b2cs = self.made(self.bill(number="209", day="2026-11-13", customer=self.local,
                                        lines=[piece("Gold earrings 22K", "4.200")]))
        # B2CL: sent to a buyer in Delhi without a GSTIN, over Rs 1 lakh.
        self.b2cl = self.made(self.bill(number="210", day="2026-11-14", customer=self.delhi, place_of_supply="07",
                                        lines=[piece("Gold bangles 22K", "20.000", local=False)]))

    def made(self, response):
        assert response.status_code == 201, response.data
        return response.data

    def note(self, bill, back, day="2026-11-20"):
        lines = sorted(self.client.get(f"/api/invoices/{bill['id']}/").data["line_items"], key=lambda li: li["id"])
        response = self.client.post("/api/credit-notes/", {
            "invoice": bill["id"], "note_date": day,
            "lines": [{"source_line_id": li["id"], "quantity": q} for li, q in zip(lines, back, strict=False)],
        }, format="json")
        assert response.status_code == 201, response.data
        return response.data

    def notes(self):
        self.note(self.b2b, ["18.400", "0"])
        self.note(self.b2cs, ["4.200"])
        self.note(self.b2cl, ["5.000"])

    def portal(self, month=11, year=2026):
        response = self.client.get("/api/invoices/gstr1-portal-json/",
                                   {"business_id": self.firm.id, "month": month, "year": year})
        assert response.status_code == 200, response.data
        return response.data

    def summary(self, start="2026-11-01", end="2026-11-30"):
        return self.client.get("/api/invoices/gst_summary/", {
            "business_id": self.firm.id, "start_date": start, "end_date": end}).data

    def challan_and_draft(self):
        self.challan(number="DC/2026-27/1", day="2026-11-10")
        self.challan(number="57", day="2026-11-11", customer=self.local)
        self.client.post("/api/bill-drafts/", {"business": self.firm.id, "customer": self.local.id,
                                               "total": "99999", "data": {"items": [piece()]}}, format="json")


class PortalFileTests(ReturnsTestCase):
    def test_a_note_to_a_registered_buyer_is_cdnr(self):
        self.notes()
        (group,) = self.portal()["file"]["cdnr"]
        assert group["ctin"] == "24AACFS5512M1Z8"
        (nt,) = group["nt"]
        assert {k: nt[k] for k in ("ntty", "nt_num", "nt_dt", "val", "pos", "rchrg", "inv_typ")} == {
            "ntty": "C", "nt_num": "CN/2026-27/1", "nt_dt": "20-11-2026", "val": 140245.0, "pos": "24",
            "rchrg": "N", "inv_typ": "R"}
        assert nt["itms"] == [{"num": 1, "itm_det": {"txval": 136160.0, "rt": 3.0, "camt": 0.0, "samt": 0.0,
                                                      "iamt": 4084.8, "csamt": 0}}]

    def test_a_note_against_a_b2cl_bill_is_cdnur(self):
        self.notes()
        (nt,) = self.portal()["file"]["cdnur"]
        assert nt == {"typ": "B2CL", "ntty": "C", "nt_num": "CN/2026-27/3", "nt_dt": "20-11-2026", "val": 38110.0,
                      "pos": "07", "itms": [{"num": 1, "itm_det": {"txval": 37000.0, "rt": 3.0, "iamt": 1110.0,
                                                                    "csamt": 0}}]}

    def test_any_other_note_comes_off_the_b2cs_row(self):
        before = self.portal()["file"]["b2cs"]
        assert before == [{"sply_ty": "INTRA", "pos": "08", "typ": "OE", "rt": 3.0, "txval": 31080.0,
                           "camt": 466.2, "samt": 466.2, "csamt": 0}]
        self.note(self.b2cs, ["2.100"])
        (row,) = self.portal()["file"]["b2cs"]
        assert (row["txval"], row["camt"], row["samt"]) == (15540.0, 233.1, 233.1)
        self.note(self.b2cs, ["2.100"], day="2026-11-21")
        assert "b2cs" not in self.portal()["file"]

    def test_a_note_in_a_later_month_files_there_against_an_empty_month(self):
        self.note(self.b2cs, ["4.200"], day="2026-12-02")
        november, december = self.portal()["file"], self.portal(month=12)["file"]
        assert november["b2cs"][0]["txval"] == 31080.0
        assert december["b2cs"] == [{"sply_ty": "INTRA", "pos": "08", "typ": "OE", "rt": 3.0, "txval": -31080.0,
                                     "camt": -466.2, "samt": -466.2, "csamt": 0}]
        assert december["doc_issue"] == {"doc_det": [{"doc_num": 5, "docs": [
            {"num": 1, "from": "CN/2026-27/1", "to": "CN/2026-27/1", "totnum": 1, "cancel": 0, "net_issue": 1}]}]}

    def test_hsn_rows_are_net_in_the_bills_tab(self):
        self.notes()
        hsn = self.portal()["file"]["hsn"]
        (b2b,) = hsn["hsn_b2b"]
        assert (b2b["qty"], b2b["txval"], b2b["iamt"]) == (5.2, 38480.0, 1154.4)
        (b2c,) = hsn["hsn_b2c"]
        assert (b2c["qty"], b2c["txval"], b2c["camt"], b2c["iamt"]) == (15.0, 111000.0, 0.0, 3330.0)

    def test_table_13_lists_bills_and_credit_notes(self):
        self.notes()
        docs = {d["doc_num"]: d["docs"] for d in self.portal()["file"]["doc_issue"]["doc_det"]}
        assert set(docs) == {1, 5}
        assert [(r["from"], r["to"], r["net_issue"]) for r in docs[5]] == [("CN/2026-27/1", "CN/2026-27/3", 3)]

    def test_the_strip_sets_the_notes_against_the_books(self):
        self.notes()
        meta = self.portal()["meta"]
        assert meta["taxable_by_table"] == {"b2b": 174640.0, "b2cl": 148000.0, "b2cs": 0, "cdnr": -136160.0,
                                            "cdnur": -37000.0}
        assert meta["invoice_counts"]["cdnr"] == 1 and meta["invoice_counts"]["b2cs_notes"] == 1

    def test_challans_and_drafts_are_nowhere_in_the_file(self):
        self.notes()
        before = self.portal()
        self.challan_and_draft()
        after = self.portal()
        assert after == before
        assert "DC/2026-27" not in json.dumps(after) and '"57"' not in json.dumps(after["file"])
        assert all(d["doc_num"] != 10 for d in after["file"]["doc_issue"]["doc_det"])


class SummaryTests(ReturnsTestCase):
    def test_3b_output_tax_is_net_of_the_periods_notes(self):
        bills = self.summary()["gstr3b"]["output_tax"]
        self.notes()
        got = self.summary()["gstr3b"]
        assert got["credit_notes"] == {"count": 3, "taxable": 204240.0, "cgst": 466.2, "sgst": 466.2,
                                       "igst": 5194.8, "total": 6127.2}
        assert got["output_tax"]["igst"] == round(bills["igst"] - 5194.8, 2)
        assert got["output_tax"]["cgst"] == round(bills["cgst"] - 466.2, 2)

    def test_slabs_and_hsn_are_net(self):
        self.notes()
        data = self.summary()
        (slab,) = data["rate_slabs"]["outward"]
        assert round(slab["taxable"], 2) == 149480.0
        (hsn,) = data["hsn_summary"]
        assert round(hsn["taxable"], 2) == 149480.0 and round(hsn["qty"], 3) == 20.2
        assert data["invoice_totals"]["credit_notes"] == 210367.0

    def test_challans_and_drafts_change_no_figure(self):
        before = self.summary()
        export = self.client.get("/api/invoices/gstr_export/", {"business_id": self.firm.id,
                                                                "start_date": "2026-11-01",
                                                                "end_date": "2026-11-30"}).data
        stats = self.client.get("/api/invoices/stats/").data
        self.challan_and_draft()
        assert self.summary() == before
        assert self.client.get("/api/invoices/gstr_export/", {"business_id": self.firm.id,
                                                              "start_date": "2026-11-01",
                                                              "end_date": "2026-11-30"}).data == export
        assert self.client.get("/api/invoices/stats/").data == stats

    def test_a_purchases_only_view_takes_no_notes(self):
        self.notes()
        data = self.client.get("/api/invoices/gst_summary/", {"business_id": self.firm.id, "type_of_invoice": "inward",
                                                              "start_date": "2026-11-01", "end_date": "2026-11-30"}).data
        assert data["gstr3b"]["credit_notes"]["count"] == 0

    def test_the_month_pays_less_tax_and_the_rest_carries_on(self):
        self.notes()
        november = self.summary()["gstr3b"]["net_payable"]
        assert (november["cgst"], november["sgst"], november["igst"]) == (0.0, 0.0, 4484.4)
        # A note in December with no sales then: its IGST lowers January's.
        self.made(self.bill(number="211", day="2027-01-05", customer=self.delhi, place_of_supply="07",
                            lines=[piece("Ring", "1.000", local=False)]))
        january = self.summary("2027-01-01", "2027-01-31")["gstr3b"]["net_payable"]
        assert january["igst"] == 222.0
        self.note(self.b2cl, ["15.000"], day="2026-12-10")
        assert self.summary("2026-12-01", "2026-12-31")["gstr3b"]["net_payable"]["igst"] == 0.0
        assert self.summary("2027-01-01", "2027-01-31")["gstr3b"]["net_payable"]["igst"] == 0.0


class ExportTests(ReturnsTestCase):
    def test_the_gst_page_export_lists_the_notes_and_nets_3b(self):
        self.notes()
        data = self.client.get("/api/invoices/gstr_export/", {"business_id": self.firm.id,
                                                              "start_date": "2026-11-01",
                                                              "end_date": "2026-11-30"}).data
        (group,) = data["gstr1"]["cdnr"]
        assert group["nt"][0]["nt_num"] == "CN/2026-27/1" and group["nt"][0]["inum"] == "208"
        assert data["gstr1"]["cdnur"][0]["pos"] == "07"
        assert data["gstr1"]["b2cs"][0]["txval"] == 0.0
        listed = [(n["nt_num"], n["table"], n["pos"], n["txval"]) for n in data["gstr1"]["credit_notes"]]
        assert listed == [("CN/2026-27/1", "cdnr", "24", 136160.0), ("CN/2026-27/2", "b2cs", "08", 31080.0),
                          ("CN/2026-27/3", "cdnur", "07", 37000.0)]
        osup = data["gstr3b"]["sup_details"]["osup_det"]
        assert round(osup["txval"], 2) == 149480.0


def test_negative_liability_carries_to_the_next_month():
    from datetime import date
    months = [(date(2026, 11, 1), {"cgst": D("100"), "sgst": D("100"), "igst": D("0")}, {}),
              (date(2026, 12, 1), {"cgst": D("50"), "sgst": D("50"), "igst": D("0")}, {})]
    notes = {date(2026, 11, 1): {"cgst": D("130"), "sgst": D("130"), "igst": D("0")}}
    got = _less_notes(months, notes)
    assert got[0][1]["cgst"] == 0 and got[1][1]["cgst"] == 20
