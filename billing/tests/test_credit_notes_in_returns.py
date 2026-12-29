"""Credit notes in GSTR-1, the GST page and 3B; challans and drafts in none (C-30)."""

import json
from decimal import Decimal

from django.db import connection
from django.test.utils import CaptureQueriesContext

from billing.models import CreditNote, Customer, Invoice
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

    def note(self, bill, back, day="2026-11-20", **extra):
        lines = sorted(self.client.get(f"/api/invoices/{bill['id']}/").data["line_items"], key=lambda li: li["id"])
        response = self.client.post("/api/credit-notes/", {
            "invoice": bill["id"], "note_date": day,
            "lines": [{"source_line_id": li["id"], "quantity": q} for li, q in zip(lines, back, strict=False)], **extra,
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
        self.note(self.b2cs, ["2.100"], day="2026-11-21", override_warnings=True)  # the other half, the same pieces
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


class FiledByTheBillTests(DocumentsTestCase):
    """A note is filed wholly by its bill's party as on the bill (C2)."""

    def setUp(self):
        super().setUp()
        self.client.force_authenticate(self.admin)
        self.walkin = Customer.objects.create(name="Walk-in Anita", state_name="RAJASTHAN", address="Udaipur")
        self.walkin.businesses.add(self.firm)
        bill = self.bill(number="305", customer=self.walkin, lines=[piece("Gold earrings 22K", "4.200")]).data
        line = bill["line_items"][0]["id"]
        assert self.client.post("/api/credit-notes/", {"invoice": bill["id"], "note_date": "2026-11-20", "lines": [
            {"source_line_id": line, "quantity": "2.100"}]}, format="json").status_code == 201

    def test_a_gstin_filled_in_after_the_note_files_it_as_cdnr_to_that_gstin(self):
        # A fill-in reaches the open month's bill by itself, never the note (C2's ruling).
        assert self.client.patch(f"/api/customers/{self.walkin.id}/", {"gst_number": "08AABFM2231K1ZC"},
                                 format="json").status_code == 200
        assert (Invoice.objects.get().party_gstin, CreditNote.objects.get().party_gstin) == ("08AABFM2231K1ZC", "")
        portal = self.client.get("/api/invoices/gstr1-portal-json/",
                                 {"business_id": self.firm.id, "month": 11, "year": 2026}).data
        (group,) = portal["file"]["cdnr"]
        assert group["ctin"] == "08AABFM2231K1ZC"
        (row,) = portal["file"]["hsn"]["hsn_b2b"]
        assert (row["qty"], row["txval"]) == (2.1, 15540.0)
        assert "hsn_b2c" not in portal["file"]["hsn"]
        (check,) = [i for i in portal["meta"]["issues"] if i["title"] == "Credit note CN/2026-27/1"]
        assert check["level"] == "check" and check["invoice_id"] == Invoice.objects.get().id
        assert "GSTIN none on the note, 08AABFM2231K1ZC on the bill" in check["detail"]
        export = self.client.get("/api/invoices/gstr_export/", {"business_id": self.firm.id,
                                                               "start_date": "2026-11-01",
                                                               "end_date": "2026-11-30"}).data
        assert export["gstr1"]["cdnr"][0]["ctin"] == "08AABFM2231K1ZC"
        assert [h["qty"] for h in export["gstr1"]["hsn"]["hsn_b2b"]] == [2.1]
        assert export["gstr1"]["hsn"]["hsn_b2c"] == []
        assert any(w.startswith("Credit note CN/2026-27/1: the party of bill 305 changed") for w in export["warnings"])

    def test_no_check_while_they_agree(self):
        portal = self.client.get("/api/invoices/gstr1-portal-json/",
                                 {"business_id": self.firm.id, "month": 11, "year": 2026}).data
        assert portal["meta"]["issues"] == []


class RestoredPlace99Tests(DocumentsTestCase):
    """A bill restored with a place worked out as 99 (PR 2's place-99 ruling: stored as none, the parties deciding)
    takes its credit note, and GSTR-1 files the note at the place the bill files at, in each table (move to PR 3's
    head, step 2)."""

    def setUp(self):
        super().setUp()
        self.client.force_authenticate(self.admin)
        # The Centre's 99, by State and by GSTIN: the place of supply each bill's heads give.
        Customer.objects.create(name="CJ WALKIN", state_name="CENTRE JURISDICTION").businesses.add(self.firm)
        Customer.objects.create(name="CENTRE OFFICE", gst_number="99AAACC1234A1Z5").businesses.add(self.firm)

    def restore(self, number, party, gstin, state, qty, rate):
        """The bill as restoreBackup sends a backup's, its place blank as the backup holds it, IGST at 3%."""
        taxable = D(qty) * D(rate)
        igst = taxable * D("0.03")
        return {"invoiceNumber": number, "invoice_date": "2026-11-05", "customerName": party, "customerGST": gstin,
                "partyName": party, "partyAddress": "", "partyGstin": gstin, "partyState": state,
                "firmName": self.firm.name, "firmGSTIN": self.firm.gst_number, "type": "OUTWARD", "placeOfSupply": "",
                "total": float(taxable + igst), "roundOff": 0, "paymentMode": "",
                "items": [{"productName": "Gold chain 22K", "hsn": "711319", "gstRate": 3, "qty": float(qty),
                           "rate": float(rate), "cgst": 0, "sgst": 0, "igst": float(igst),
                           "amount": float(taxable + igst), "unit": "gms"}]}

    def test_its_note_posts_and_files_at_the_bills_place_in_every_table(self):
        rows = [self.restore("R-1", "CJ WALKIN", "", "CENTRE JURISDICTION", "10", "1000"),  # B2CS, inter-state
                self.restore("R-2", "CENTRE OFFICE", "99AAACC1234A1Z5", "", "10", "1000"),  # B2B
                self.restore("R-3", "CJ WALKIN", "", "CENTRE JURISDICTION", "20", "7400")]  # B2CL
        data = self.client.post("/api/invoices/bulk-import/", {"invoices": rows}, format="json").data
        assert (data["created"], data["errors"]) == (3, [])
        bills = {inv.invoice_number: inv for inv in Invoice.objects.all()}
        assert {n: b.place_of_supply for n, b in bills.items()} == {"R-1": "", "R-2": "", "R-3": ""}
        for bill in bills.values():
            line = bill.lineitem_set.get()
            response = self.client.post("/api/credit-notes/", {"invoice": bill.id, "note_date": "2026-11-20", "lines": [
                {"source_line_id": line.id, "quantity": "5.000"}]}, format="json")
            assert response.status_code == 201, response.data
            assert response.data["place_of_supply"] == ""
        notes = {n.invoice.invoice_number: n.note_number for n in CreditNote.objects.select_related("invoice")}

        file = self.client.get("/api/invoices/gstr1-portal-json/",
                               {"business_id": self.firm.id, "month": 11, "year": 2026}).data["file"]
        (b2b,) = file["b2b"]
        (cdnr,) = file["cdnr"]
        assert (cdnr["ctin"], cdnr["nt"][0]["nt_num"]) == (b2b["ctin"], notes["R-2"])
        assert cdnr["nt"][0]["pos"] == b2b["inv"][0]["pos"] == "99"
        (b2cl,) = file["b2cl"]
        (cdnur,) = file["cdnur"]
        assert (cdnur["nt_num"], cdnur["pos"]) == (notes["R-3"], b2cl["pos"]) == (notes["R-3"], "99")
        # The note comes off the bill's own B2CS row: one row, half the bill's 10,000.
        (b2cs,) = file["b2cs"]
        assert (b2cs["sply_ty"], b2cs["pos"], b2cs["txval"], b2cs["iamt"]) == ("INTER", "99", 5000.0, 150.0)

        export = self.client.get("/api/invoices/gstr_export/", {"business_id": self.firm.id,
                                                               "start_date": "2026-11-01",
                                                               "end_date": "2026-11-30"}).data["gstr1"]
        filed = {n["nt_num"]: (n["table"], n["pos"]) for n in export["credit_notes"]}
        assert filed == {notes["R-1"]: ("b2cs", "99"), notes["R-2"]: ("cdnr", "99"), notes["R-3"]: ("cdnur", "99")}
        assert export["b2b"][0]["inv"][0]["pos"] == export["cdnr"][0]["nt"][0]["pos"]
        assert export["b2cl"][0]["pos"] == export["cdnur"][0]["pos"]
        (b2cs,) = export["b2cs"]
        assert (b2cs["pos"], b2cs["txval"]) == ("99", 5000.0)


class NegativeCarryTests(DocumentsTestCase):
    """A month whose notes are more than its sales carries the rest on, and says so (R1-F10)."""

    def setUp(self):
        super().setUp()
        self.client.force_authenticate(self.admin)
        walkin = Customer.objects.create(name="Walk-in", state_name="RAJASTHAN", address="Udaipur")
        walkin.businesses.add(self.firm)
        nov = self.bill(number="501", day="2026-11-13", customer=walkin, lines=[piece("Gold earrings 22K", "4.200")])
        line = nov.data["line_items"][0]["id"]
        assert self.client.post("/api/credit-notes/", {"invoice": nov.data["id"], "note_date": "2026-12-03", "lines": [
            {"source_line_id": line, "quantity": "4.200"}]}, format="json").status_code == 201
        assert self.bill(number="502", day="2027-01-05", customer=walkin,
                         lines=[piece("Ring", "1.000")]).status_code == 201

    def carried(self, start, end, **params):
        return self.client.get("/api/invoices/gst_summary/", {"business_id": self.firm.id, "start_date": start,
                                                              "end_date": end, **params}).data["gstr3b"]

    def test_the_carry_is_named_month_by_month(self):
        none = {"cgst": 0.0, "sgst": 0.0, "igst": 0.0, "total": 0.0}
        assert self.carried("2026-11-01", "2026-11-30")["negative_carried"] == none
        december = self.carried("2026-12-01", "2026-12-31")
        assert december["negative_carried"] == {"cgst": 466.2, "sgst": 466.2, "igst": 0.0, "total": 932.4}
        # The output tax stays net of the notes and isn't floored: the page floors "To report" itself.
        assert (december["output_tax"]["cgst"], december["output_tax"]["total"]) == (-466.2, -932.4)
        january = self.carried("2027-01-01", "2027-01-31")
        assert january["negative_carried"] == {"cgst": 355.2, "sgst": 355.2, "igst": 0.0, "total": 710.4}
        assert january["net_payable"]["total"] == 0.0
        # All firms, or part of a month: the period's own notes beyond its sales.
        assert self.client.get("/api/invoices/gst_summary/", {"start_date": "2026-12-01", "end_date": "2026-12-31"}
                               ).data["gstr3b"]["negative_carried"]["total"] == 932.4
        assert self.carried("2027-01-01", "2027-01-15")["negative_carried"] == none
        assert self.carried("2026-12-01", "2026-12-31", type_of_invoice="inward")["negative_carried"] == none

    def test_the_exports_3b_is_never_below_0(self):
        data = self.client.get("/api/invoices/gstr_export/", {"business_id": self.firm.id, "start_date": "2026-12-01",
                                                             "end_date": "2026-12-31"}).data
        assert data["gstr3b"]["sup_details"]["osup_det"] == {"txval": 0.0, "camt": 0.0, "samt": 0.0, "iamt": 0.0}
        assert ("GSTR-3B 3.1(a): the period's credit notes are more than its sales, so it shows 0 and CGST ₹466.20, "
                "SGST ₹466.20 is carried to the next month's tax.") in data["warnings"]


class ReconciliationTests(ReturnsTestCase):
    """The Reconciliation's GSTR-3B is net of the notes, as the GST page's (I5)."""

    def test_its_3b_is_the_gst_pages_and_every_check_ties(self):
        self.notes()
        recon = self.client.get("/api/reconciliation/", {"fy": "2026-27", "business_id": self.firm.id}).data
        q3 = recon["quarters"][2]
        page = self.summary("2026-10-01", "2026-12-31")
        for head in ("cgst", "sgst", "igst"):
            assert float(q3["gstr3b"][head]) == round(page["gstr3b"]["output_tax"][head], 2)
        assert float(q3["gstr3b"]["taxable"]) == round(sum(s["taxable"] for s in page["rate_slabs"]["outward"]), 2)
        assert q3["credit_notes"] == {"taxable": "204240.00", "cgst": "466.20", "sgst": "466.20", "igst": "5194.80"}
        assert q3["credit_notes_b2b"]["taxable"] == "136160.00" and q3["credit_notes_b2c"]["taxable"] == "68080.00"
        assert recon["total"]["credit_notes"] == q3["credit_notes"]
        assert float(q3["b2b"]["taxable"]) + float(q3["b2c"]["taxable"]) - 204240 == float(q3["gstr3b"]["taxable"])
        assert [c for c in recon["checks"] if c["status"] != "pass"] == []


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



class NoteQueriesTests(ReturnsTestCase):
    """A period's notes cost no query each (the scoped review's RW-6). Since PR 2's WK-3, classify_b2c reads a bill's
    own lines, and note_table asks it of each note's bill: the portal file and the GST page's export read those lines
    again for every note."""

    def queries(self, url, params):
        with CaptureQueriesContext(connection) as seen:
            response = self.client.get(url, params)
        assert response.status_code == 200, response.data
        return len(seen.captured_queries)

    def test_the_portal_file_and_the_export_ask_no_more_for_more_notes(self):
        calls = {"portal": ("/api/invoices/gstr1-portal-json/", {"business_id": self.firm.id, "month": 11,
                                                                 "year": 2026}),
                 "export": ("/api/invoices/gstr_export/", {"business_id": self.firm.id, "start_date": "2026-11-01",
                                                           "end_date": "2026-11-30"})}
        # A note on each bill, each table (CDNR, B2CS, CDNUR); then two more on each, other pieces each time.
        backs = {"b2b": (["1.000", "0"], ["0", "1.000"], ["2.000", "0"]), "b2cs": (["0.500"], ["0.600"], ["0.700"]),
                 "b2cl": (["1.000"], ["2.000"], ["3.000"])}
        for bill, back in backs.items():
            self.note(getattr(self, bill), back[0])
        three = {name: self.queries(*call) for name, call in calls.items()}
        for bill, back in backs.items():
            for more in back[1:]:
                self.note(getattr(self, bill), more)
        assert CreditNote.objects.count() == 9
        assert {name: self.queries(*call) for name, call in calls.items()} == three

def test_negative_liability_carries_to_the_next_month():
    from datetime import date
    months = [(date(2026, 11, 1), {"cgst": D("100"), "sgst": D("100"), "igst": D("0")}, {}),
              (date(2026, 12, 1), {"cgst": D("50"), "sgst": D("50"), "igst": D("0")}, {})]
    notes = {date(2026, 11, 1): {"cgst": D("130"), "sgst": D("130"), "igst": D("0")}}
    got = _less_notes(months, notes)
    assert got[0][1]["cgst"] == 0 and got[1][1]["cgst"] == 20
