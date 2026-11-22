"""Saved drafts, delivery challans and credit notes through the API."""

import contextlib
import threading
import time
from datetime import date
from decimal import Decimal
from unittest import mock, skipUnless

from django.contrib.auth.models import Group, User
from django.db import connection
from django.test import TestCase, TransactionTestCase
from django.urls import reverse
from rest_framework.test import APIClient

from billing.api import views as api_views
from billing.api.documents import BillDraftViewSet, CreditNoteViewSet, DeliveryChallanViewSet
from billing.models import (
    AuditLog,
    BillDraft,
    Business,
    CreditNote,
    Customer,
    DeliveryChallan,
    DeliveryChallanLine,
    FiledPeriod,
    Invoice,
    LineItem,
)
from billing.tax_rules import line_taxable


def piece(name="Gold chain 22K", qty="10.000", rate="7400", local=True):
    """A bill form's line: 3% gold, heads as the form splits them."""
    taxable = Decimal(qty) * Decimal(rate)
    tax = (taxable * Decimal("0.03")).quantize(Decimal("0.01"))
    half = (tax / 2).quantize(Decimal("0.01"))
    return {"product_name": name, "hsn_code": "711319", "gst_tax_rate": "0.03", "quantity": qty, "rate": rate,
            "unit": "gms", "cgst": str(half if local else 0), "sgst": str(tax - half if local else 0),
            "igst": str(0 if local else tax), "amount": str(taxable + tax)}


class DocumentsSetup:
    # The app's today, after every date the tests use: nothing is dated after it (R2-F10).
    TODAY = date(2027, 11, 30)

    def setUp(self):
        today = mock.patch("billing.api.documents._today", return_value=self.TODAY)
        today.start()
        self.addCleanup(today.stop)
        self.admin = self.user("boss", "admin")
        self.editor = self.user("kiran", "editor", first_name="Kiran")
        self.viewer = self.user("ca", "viewer")
        self.client = APIClient()
        self.client.force_authenticate(self.editor)
        self.firm = Business.objects.create(name="KIRAN JEWELLERS", gst_number="08AAAPK1234L1Z5",
                                            state_name="RAJASTHAN", address="Udaipur")
        self.buyer = Customer.objects.create(name="Mehta Jewels", gst_number="08AABFM2231K1ZC",
                                             state_name="RAJASTHAN", address="Jaipur")
        self.other = Customer.objects.create(name="Sona Ornaments", gst_number="24AACFS5512M1Z8",
                                             state_name="GUJARAT", address="Ahmedabad")
        for party in (self.buyer, self.other):
            party.businesses.add(self.firm)

    def user(self, name, role, **extra):
        user = User.objects.create_user(username=name, password="x", **extra)
        user.groups.add(Group.objects.get_or_create(name=role)[0])
        return user

    def as_(self, user):
        client = APIClient()
        client.force_authenticate(user)
        return client

    def challan(self, number="DC/2026-27/1", day="2026-11-18", lines=None, customer=None):
        response = self.client.post("/api/delivery-challans/", {
            "business": self.firm.id, "customer": (customer or self.buyer).id, "challan_number": number,
            "challan_date": day, "note": "AWB 7741 2208",
            "lines": lines or [piece(), piece("Gold bangles 22K", "20.800")],
        }, format="json")
        assert response.status_code == 201, response.data
        return response.data

    def bill(self, number="212", day="2026-11-19", lines=None, customer=None, client=None, **extra):
        return (client or self.client).post("/api/invoices/", {
            "business": self.firm.id, "customer": (customer or self.buyer).id, "invoice_number": number,
            "invoice_date": day, "type_of_invoice": "outward", "line_items": lines or [piece()], **extra,
        }, format="json")


class DocumentsTestCase(DocumentsSetup, TestCase):
    pass


class DraftTests(DocumentsTestCase):
    def draft(self, client=None, **extra):
        response = (client or self.client).post("/api/bill-drafts/", {
            "business": self.firm.id, "customer": self.buyer.id, "label": "Mehta Jewels", "invoice_number": "214",
            "invoice_date": "2026-11-16", "total": "76220", "data": {"items": [piece()]}, **extra,
        }, format="json")
        assert response.status_code == 201, response.data
        return response.data

    def test_the_shop_shares_drafts_and_viewers_see_none(self):
        made = self.draft()
        listed = self.as_(self.admin).get("/api/bill-drafts/").data
        assert [d["id"] for d in listed] == [made["id"]]
        assert listed[0]["created_by_name"] == "Kiran"
        assert self.as_(self.viewer).get("/api/bill-drafts/").status_code == 403
        assert self.as_(self.viewer).post("/api/bill-drafts/", {"data": {}}, format="json").status_code == 403

    def test_a_save_over_someone_elses_is_refused(self):
        made = self.draft()
        first = self.as_(self.admin).patch(f"/api/bill-drafts/{made['id']}/", {"label": "A", "version": 1},
                                           format="json")
        assert first.status_code == 200 and first.data["version"] == 2
        stale = self.client.patch(f"/api/bill-drafts/{made['id']}/", {"label": "B", "version": 1}, format="json")
        assert stale.status_code == 409
        assert stale.data["error"] == "draft_changed"
        assert stale.data["detail"].startswith("boss saved this draft at")
        assert stale.data["detail"].endswith(", after it was opened here.")
        # What it holds now, for the page to show beside the form's (the root fix's S5, DR-4).
        assert {k: stale.data["draft"][k] for k in ("id", "version", "label", "updated_by_name")} == {
            "id": made["id"], "version": 2, "label": "A", "updated_by_name": "boss"}
        assert BillDraft.objects.get().label == "A"
        assert self.client.patch(f"/api/bill-drafts/{made['id']}/", {"label": "B"}, format="json").status_code == 400

    def test_an_editor_deletes_a_draft(self):
        made = self.draft()
        assert self.client.delete(f"/api/bill-drafts/{made['id']}/").status_code == 204
        assert not BillDraft.objects.exists()

    def test_a_draft_too_big_is_refused(self):
        response = self.client.post("/api/bill-drafts/", {"data": {"x": "a" * 70000}}, format="json")
        assert response.status_code == 400

    def test_a_draft_is_no_bill(self):
        self.draft()
        assert Invoice.objects.count() == 0
        assert self.client.get("/api/invoices/").data["count"] == 0

    def test_a_bill_made_from_a_draft_takes_it_away_once(self):
        made = self.draft()
        first = self.bill(draft_id=made["id"])
        assert first.status_code == 201, first.data
        assert not BillDraft.objects.exists()
        again = self.bill(number="213", draft_id=made["id"])
        assert again.status_code == 409
        assert again.data["error"] == "draft_gone"
        assert Invoice.objects.count() == 1

    def test_the_list_counts_a_drafts_lines_without_sending_its_form(self):
        made = self.draft(data={"form": {"customerId": "1"}, "items": [piece(), piece("Ring", "2.000")]})
        self.draft(data={"form": {}})
        listed = {d["id"]: d for d in self.client.get("/api/bill-drafts/").data}
        assert "data" not in listed[made["id"]]
        assert sorted(d["item_count"] for d in listed.values()) == [0, 2]
        opened = self.client.get(f"/api/bill-drafts/{made['id']}/").data
        assert len(opened["data"]["items"]) == 2 and "item_count" not in opened

    def test_a_save_of_a_draft_billed_meanwhile_is_draft_gone(self):
        made = self.draft()
        loaded = BillDraftViewSet.get_object

        def billed_meanwhile(view):
            draft = loaded(view)
            BillDraft.objects.filter(pk=draft.pk).delete()  # made into a bill after the save read it
            return draft

        with mock.patch.object(BillDraftViewSet, "get_object", billed_meanwhile):
            response = self.client.patch(f"/api/bill-drafts/{made['id']}/", {"label": "A", "version": 1},
                                         format="json")
        assert response.status_code == 409, response.data
        assert response.data["error"] == "draft_gone"
        assert not BillDraft.objects.exists()


class ChallanTests(DocumentsTestCase):
    def test_a_challan_works_its_lines_out_as_a_bill_does(self):
        made = self.challan()
        first = made["lines"][0]
        assert (first["cgst"], first["sgst"], first["igst"]) == ("1110.000", "1110.000", "0.000")
        assert made["party_name"] == "Mehta Jewels" and made["status"] == "open"
        assert (made["pieces"], made["with_buyer"]) == (2, 2)
        assert made["value"] == "227920.00"
        assert made["due_date"] == "2027-05-18"
        assert Invoice.objects.count() == 0

    def test_numbers_are_suggested_in_the_apps_series_and_unique_in_a_year(self):
        self.challan()
        self.challan(number="57", day="2026-11-09")  # a paper challan entered later
        suggested = self.client.get(f"/api/delivery-challans/next_number/?business_id={self.firm.id}&date=2026-12-01")
        assert suggested.data["next_number"] == "DC/2026-27/2"
        again = self.client.post("/api/delivery-challans/", {
            "business": self.firm.id, "customer": self.buyer.id, "challan_number": "57",
            "challan_date": "2027-01-05", "lines": [piece()]}, format="json")
        assert again.status_code == 409
        next_year = self.client.get(f"/api/delivery-challans/next_number/?business_id={self.firm.id}&date=2027-04-01")
        assert next_year.data["next_number"] == "DC/2027-28/1"

    def test_all_came_back_in_one_tap_and_can_be_undone(self):
        made = self.challan()
        back = self.client.post(f"/api/delivery-challans/{made['id']}/return_lines/",
                                {"all": True, "returned_on": "2026-11-20"}, format="json")
        assert back.status_code == 200
        assert back.data["status"] == "closed"
        assert {line["state"] for line in back.data["lines"]} == {"returned"}
        early = self.client.post(f"/api/delivery-challans/{made['id']}/return_lines/",
                                 {"all": True, "returned_on": "2026-11-01"}, format="json")
        assert early.status_code == 400
        undo = self.client.post(f"/api/delivery-challans/{made['id']}/return_lines/",
                                {"line_ids": [made["lines"][0]["id"]], "returned_on": None}, format="json")
        assert [line["state"] for line in undo.data["lines"]] == ["with_buyer", "returned"]

    def test_a_bill_for_part_of_a_piece_splits_it(self):
        made = self.challan()
        bangles = made["lines"][1]
        response = self.bill(lines=[piece("Gold bangles 22K", "10.400")],
                             challan_lines=[{"id": bangles["id"], "quantity": "10.400"}])
        assert response.status_code == 201, response.data
        kept, rest = DeliveryChallanLine.objects.filter(product_name="Gold bangles 22K").order_by("id")
        assert kept.invoice_id == response.data["id"] and kept.quantity == Decimal("10.400")
        assert rest.state == "with_buyer" and rest.quantity == Decimal("10.400")
        assert kept.amount + rest.amount == Decimal(piece("x", "20.800")["amount"])
        assert kept.cgst + rest.cgst == Decimal("2308.80")

    def test_a_piece_is_billed_once_for_its_own_party_after_its_date(self):
        made = self.challan()
        chain = made["lines"][0]["id"]
        assert self.bill(challan_lines=[{"id": chain}]).status_code == 201
        twice = self.bill(number="213", challan_lines=[{"id": chain}])
        assert twice.status_code == 409 and twice.data["error"] == "challan_piece_taken"
        bangles = made["lines"][1]["id"]
        assert self.bill(number="214", customer=self.other, challan_lines=[{"id": bangles}]).status_code == 400
        assert self.bill(number="215", day="2026-11-17", challan_lines=[{"id": bangles}]).status_code == 400
        assert Invoice.objects.count() == 1

    def test_deleting_the_bill_puts_its_pieces_back_with_the_buyer(self):
        made = self.challan()
        bill = self.bill(challan_lines=[{"id": made["lines"][0]["id"]}]).data
        assert self.as_(self.admin).delete(f"/api/invoices/{bill['id']}/").status_code == 204
        assert DeliveryChallanLine.objects.get(pk=made["lines"][0]["id"]).state == "with_buyer"

    def test_a_settled_challan_is_neither_changed_nor_deleted(self):
        made = self.challan()
        assert self.client.patch(f"/api/delivery-challans/{made['id']}/", {"note": "x"},
                                 format="json").status_code == 200
        assert self.client.delete(f"/api/delivery-challans/{made['id']}/").status_code == 403
        self.client.post(f"/api/delivery-challans/{made['id']}/return_lines/",
                         {"line_ids": [made["lines"][1]["id"]]}, format="json")
        assert self.client.patch(f"/api/delivery-challans/{made['id']}/", {"note": "y"},
                                 format="json").status_code == 409
        assert self.as_(self.admin).delete(f"/api/delivery-challans/{made['id']}/").status_code == 409
        assert DeliveryChallan.objects.get().note == "x"

    def test_an_open_challan_takes_new_lines_and_a_new_party(self):
        made = self.challan()
        response = self.client.patch(f"/api/delivery-challans/{made['id']}/", {
            "customer": self.other.id, "place_of_supply": "24", "lines": [piece("Ring", "4.020", local=False)],
        }, format="json")
        assert response.status_code == 200, response.data
        assert response.data["party_name"] == "Sona Ornaments"
        assert [line["product_name"] for line in response.data["lines"]] == ["Ring"]
        assert response.data["lines"][0]["igst"] != "0.000"

    def test_the_period_summary_lists_the_number_series(self):
        self.challan()
        self.challan(number="DC/2026-27/2", day="2026-11-20")
        self.challan(number="57", day="2026-11-09")
        summary = self.client.get(f"/api/delivery-challans/summary/?business={self.firm.id}"
                                  "&date_from=2026-11-01&date_to=2026-11-30").data
        assert summary["count"] == 3
        assert [(row["from"], row["to"], row["totnum"]) for row in summary["series"]] == [
            ("57", "57", 1), ("DC/2026-27/1", "DC/2026-27/2", 2)]

    def test_the_summary_counts_no_challan_of_another_month_as_cancelled(self):
        self.challan(number="DC/2026-27/1", day="2026-11-02")
        self.challan(number="DC/2026-27/2", day="2026-10-31")  # a paper challan of 31 Oct, entered later
        self.challan(number="DC/2026-27/3", day="2026-11-04")
        summary = self.client.get(f"/api/delivery-challans/summary/?business={self.firm.id}"
                                  "&date_from=2026-11-01&date_to=2026-11-30").data
        assert summary["count"] == 2
        assert [(r["from"], r["to"], r["totnum"], r["cancel"]) for r in summary["series"]] == [
            ("DC/2026-27/1", "DC/2026-27/1", 1, 0), ("DC/2026-27/3", "DC/2026-27/3", 1, 0)]

    def test_a_part_billed_piece_is_still_one_piece(self):
        made = self.challan()
        bangles = made["lines"][1]
        part = self.bill(lines=[piece("Gold bangles 22K", "10.400")],
                         challan_lines=[{"id": bangles["id"], "quantity": "10.400"}])
        assert part.status_code == 201, part.data
        after = self.client.get(f"/api/delivery-challans/{made['id']}/").data
        assert len(after["lines"]) == 3
        assert (after["pieces"], after["with_buyer"], after["status"]) == (2, 2, "open")
        # The bill deleted: both parts of the bangles with the buyer are one piece with the buyer.
        assert self.as_(self.admin).delete(f"/api/invoices/{part.data['id']}/").status_code == 204
        after = self.client.get(f"/api/delivery-challans/{made['id']}/").data
        assert [line["state"] for line in after["lines"]] == ["with_buyer"] * 3
        assert (after["pieces"], after["with_buyer"]) == (2, 2)
        assert self.bill(number="213", challan_lines=[{"id": made["lines"][0]["id"]}]).status_code == 201
        after = self.client.get(f"/api/delivery-challans/{made['id']}/").data
        assert (after["pieces"], after["with_buyer"]) == (2, 1)

    def test_a_piece_billed_after_the_edit_read_the_challan_stops_the_edit(self):
        made = self.challan()
        bill = self.bill().data
        loaded = DeliveryChallanViewSet.get_object

        def billed_meanwhile(view):
            challan = loaded(view)
            list(challan.lines.all())  # as read, before the bill
            DeliveryChallanLine.objects.filter(pk=made["lines"][0]["id"]).update(invoice_id=bill["id"])
            return challan

        with mock.patch.object(DeliveryChallanViewSet, "get_object", billed_meanwhile):
            edit = self.client.patch(f"/api/delivery-challans/{made['id']}/",
                                     {"note": "x", "lines": [piece(), piece("Gold bangles 22K", "20.800")]},
                                     format="json")
            gone = self.as_(self.admin).delete(f"/api/delivery-challans/{made['id']}/")
        assert (edit.status_code, gone.status_code) == (409, 409), (edit.data, gone.data)
        assert DeliveryChallanLine.objects.get(pk=made["lines"][0]["id"]).invoice_id == bill["id"]
        assert DeliveryChallan.objects.get().note == "AWB 7741 2208"

    def test_open_and_closed_filter(self):
        open_one = self.challan()
        closed = self.challan(number="DC/2026-27/2")
        self.client.post(f"/api/delivery-challans/{closed['id']}/return_lines/", {"all": True}, format="json")
        ids = [c["id"] for c in self.client.get("/api/delivery-challans/?status=open").data["results"]]
        assert ids == [open_one["id"]]


class CreditNoteTests(DocumentsTestCase):
    def setUp(self):
        super().setUp()
        response = self.bill(number="208", day="2026-11-12", customer=self.other,
                             lines=[piece("Gold necklace 22K", "18.400", local=False),
                                    piece("Gold ring 22K", "5.200", local=False)])
        assert response.status_code == 201, response.data
        self.sale = Invoice.objects.get(pk=response.data["id"])
        self.lines = list(self.sale.lineitem_set.order_by("id"))

    def note(self, back, day="2026-11-20", client=None, **extra):
        return (client or self.client).post("/api/credit-notes/", {
            "invoice": self.sale.id, "note_date": day,
            "lines": [{"source_line_id": line.id, "quantity": q} for line, q in zip(self.lines, back, strict=False)],
            **extra}, format="json")

    def test_a_note_credits_the_bills_money_pro_rata(self):
        response = self.note(["18.400", "0"])
        assert response.status_code == 201, response.data
        note = response.data
        assert note["note_number"] == "CN/2026-27/1"
        assert (note["taxable"], note["igst"], note["cgst"]) == ("136160.00", "4084.800", "0.000")
        assert (note["round_off"], note["total_amount"]) == ("0.200", "140245.000")
        assert note["party_name"] == "Sona Ornaments" and note["invoice_number"] == "208"
        half = self.note(["0", "2.600"]).data
        assert half["note_number"] == "CN/2026-27/2"
        assert half["taxable"] == "19240.00"

    def test_no_more_comes_back_than_was_billed(self):
        assert self.note(["18.401", "0"]).status_code == 400
        assert self.note(["10", "0"]).status_code == 201
        refused = self.note(["8.401", "0"])
        assert refused.status_code == 400
        assert "10.000 on earlier notes" in refused.data["lines"]
        assert self.note(["0", "0"]).status_code == 400

    def test_the_date_follows_the_bill_the_lock_and_section_34(self):
        assert self.note(["1", "0"], day="2026-11-11").status_code == 400
        late = self.note(["1", "0"], day="2027-12-01")
        assert late.status_code == 400 and "30 Nov 2027" in late.data["note_date"]
        FiledPeriod.objects.create(business=self.firm, year=2026, month=12)
        assert self.note(["1", "0"], day="2026-12-05").status_code == 400
        assert self.note(["1", "0"], day="2027-11-30").status_code == 201

    def test_a_number_is_unique_and_at_most_16_characters(self):
        assert self.note(["1", "0"], note_number="CN-7").status_code == 201
        clash = self.note(["2", "0"], note_number="CN-7")  # other pieces: the same ones are W-3's twin
        assert (clash.status_code, clash.data["error"]) == (409, "duplicate_credit_note_number")
        assert self.note(["1", "0"], note_number="CN/2026-27/123456").status_code == 400

    def test_a_number_takes_the_portals_characters_only(self):
        refused = self.note(["1", "0"], note_number="CN 7#")
        assert refused.status_code == 400
        assert refused.data["note_number"] == ('The number has a space; the portal takes letters, digits, "-" '
                                               'and "/" only (CGST Rule 46(b)).')
        assert self.note(["1", "0"], note_number="CN#7").status_code == 400
        assert self.note(["1", "0"], note_number="cn-7/A").status_code == 201

    def test_a_line_listed_twice_is_added_up(self):
        ring = self.lines[1]
        def twice(a, b):
            return self.client.post("/api/credit-notes/", {"invoice": self.sale.id, "note_date": "2026-11-20", "lines": [
                {"source_line_id": ring.id, "quantity": a}, {"source_line_id": ring.id, "quantity": b}]},
                format="json")
        assert twice("5.200", "5.200").status_code == 400
        made = twice("2.600", "2.600")
        assert made.status_code == 201, made.data
        assert [(line["quantity"], line["taxable"]) for line in made.data["lines"]] == [("5.200", "38480.00")]
        assert self.note(["0", "0.001"]).status_code == 400

    def test_each_note_has_50_paise_of_leeway(self):
        # Four quarters of a 10 g line at Rs 100: Rs 257.50 each, rounded to Rs 258, the bill Rs 1,030. Each
        # return of the same quarter is recorded anyway (W-3's twin check).
        bill = self.bill(number="301", lines=[piece("Gold rings 22K", "10.000", "100")]).data
        line = LineItem.objects.get(invoice_id=bill["id"])
        made = [self.client.post("/api/credit-notes/", {
            "invoice": bill["id"], "note_date": "2026-11-20", "override_warnings": True,
            "lines": [{"source_line_id": line.id, "quantity": "2.500"}]}, format="json") for _ in range(4)]
        assert [r.status_code for r in made] == [201] * 4, made[-1].data
        assert [r.data["total_amount"] for r in made] == ["258.000"] * 4

    def test_the_last_of_a_line_credits_what_is_left_of_it(self):
        line = {"product_name": "Gold rings 22K", "hsn_code": "711319", "gst_tax_rate": "0.03", "quantity": "3.000",
                "rate": "1000.444", "unit": "gms", "cgst": "45.02", "sgst": "45.02", "igst": "0",
                "amount": "3091.372"}
        bill = self.bill(number="302", lines=[line]).data
        sold = LineItem.objects.get(invoice_id=bill["id"])
        for _ in range(3):
            response = self.client.post("/api/credit-notes/", {
                "invoice": bill["id"], "note_date": "2026-11-20", "override_warnings": True,  # each a return anyway
                "lines": [{"source_line_id": sold.id, "quantity": "1.000"}]}, format="json")
            assert response.status_code == 201, response.data
        credited = [line for note in CreditNote.objects.filter(invoice_id=bill["id"]) for line in note.lines.all()]
        assert sum(c.cgst for c in credited) == sum(c.sgst for c in credited) == Decimal("45.02")
        assert sum(line_taxable(c) for c in credited) == line_taxable(sold)
        assert sorted(c.cgst for c in credited) == [Decimal("15.00"), Decimal("15.01"), Decimal("15.01")]

    def test_a_bill_with_notes_and_its_party_stay(self):
        self.note(["1", "0"])
        refused = self.as_(self.admin).delete(f"/api/invoices/{self.sale.id}/")
        assert refused.status_code == 409 and "CN/2026-27/1" in refused.data["detail"]
        party = self.as_(self.admin).delete(f"/api/customers/{self.other.id}/")
        assert party.status_code == 409
        assert "credit note" in party.data["error"]

    def test_only_an_admin_deletes_a_note_and_none_is_edited(self):
        note = self.note(["1", "0"]).data
        assert self.client.delete(f"/api/credit-notes/{note['id']}/").status_code == 403
        assert self.client.patch(f"/api/credit-notes/{note['id']}/", {"reason": "x"}, format="json").status_code == 405
        assert self.as_(self.admin).delete(f"/api/credit-notes/{note['id']}/").status_code == 204
        assert not CreditNote.objects.exists()
        assert self.as_(self.viewer).get("/api/credit-notes/").status_code == 200

    def test_a_merge_takes_the_partys_challans_and_notes(self):
        self.note(["1", "0"])
        self.challan(customer=self.other)
        twin = Customer.objects.create(name="Sona Ornaments (2)", gst_number="24AACFS5512M1Z8", state_name="GUJARAT")
        response = self.as_(self.admin).post("/api/customers/merge/", {
            "source_id": self.other.id, "target_id": twin.id, "confirm": True}, format="json")
        assert response.status_code == 200, response.data
        assert CreditNote.objects.get().customer_id == twin.id
        assert DeliveryChallan.objects.get().customer_id == twin.id
        assert CreditNote.objects.get().party_name == "Sona Ornaments"
        assert date(2026, 11, 20) == CreditNote.objects.get().note_date


class BillLockTests(DocumentsTestCase):
    """A bill with credit notes, or one that billed challan pieces, is locked (C1, I1)."""

    def setUp(self):
        super().setUp()
        self.client.force_authenticate(self.admin)
        made = self.bill(number="304", customer=self.other, lines=[piece("Gold necklace 22K", "18.400", local=False),
                                                                    piece("Gold ring 22K", "5.200", local=False)])
        assert made.status_code == 201, made.data
        self.sale = made.data
        self.ring = self.sale["line_items"][1]

    def credit(self, quantity="5.200"):
        response = self.client.post("/api/credit-notes/", {
            "invoice": self.sale["id"], "note_date": "2026-11-20",
            "lines": [{"source_line_id": self.ring["id"], "quantity": quantity}]}, format="json")
        assert response.status_code == 201, response.data
        return response.data

    def refused(self, response, *words):
        assert response.status_code == 409, getattr(response, "data", response)
        assert response.data["error"] == "bill_locked"
        for word in words:
            assert word in response.data["detail"], response.data["detail"]
        return response.data

    def test_the_bill_names_what_is_filed_against_it(self):
        assert self.client.get(f"/api/invoices/{self.sale['id']}/").data["documents"] == {
            "credit_notes": [], "challans": []}
        note = self.credit()
        assert self.client.get(f"/api/invoices/{self.sale['id']}/").data["documents"] == {
            "credit_notes": [{"id": note["id"], "note_number": "CN/2026-27/1"}], "challans": []}
        assert "documents" not in self.client.get("/api/invoices/").data["results"][0]

    def test_a_bill_with_notes_changes_nothing_but_its_payment_mode(self):
        note = self.credit()
        refusal = self.refused(self.client.post(f"/api/invoices/{self.sale['id']}/update_line_items/", {
            "invoice": {"payment_mode": "cash"},
            "line_items": [piece("Gold ring 22K", "5.200", local=False)]}, format="json"),
            "Bill 304 can't be changed: credit note(s) CN/2026-27/1 are filed against it.",
            "Delete its credit notes first.")
        assert refusal["credit_notes"] == [{"id": note["id"], "note_number": "CN/2026-27/1"}]
        assert refusal["challans"] == []
        for change in ({"customer": self.buyer.id}, {"invoice_date": "2026-11-21"}, {"type_of_invoice": "inward"},
                       {"business": self.firm.id, "invoice_number": "305"}, {"place_of_supply": "08"}):
            self.refused(self.client.patch(f"/api/invoices/{self.sale['id']}/", change, format="json"))
        mode = self.client.patch(f"/api/invoices/{self.sale['id']}/", {"payment_mode": "cash",
                                                                       "invoice_number": "304"}, format="json")
        assert mode.status_code == 200, mode.data
        assert LineItem.objects.filter(invoice_id=self.sale["id"]).count() == 2
        assert Invoice.objects.get(pk=self.sale["id"]).customer_id == self.other.id

    def test_an_edit_form_opened_before_a_note_is_refused_as_locked(self):
        # W-5's version beside the lock: a note's create writes no bill row, so the bill's version stays as the form
        # opened it, and the lock, asked first under the bill's row lock, refuses that form's save whatever its version.
        opened = self.client.get(f"/api/invoices/{self.sale['id']}/").data["updated_at"]
        self.credit()
        assert self.client.get(f"/api/invoices/{self.sale['id']}/").data["updated_at"] == opened
        self.refused(self.client.post(f"/api/invoices/{self.sale['id']}/update_line_items/", {
            "version": opened, "invoice": {"payment_mode": "cash"},
            "line_items": [piece("Gold ring 22K", "5.200", local=False)]}, format="json"),
            "Delete its credit notes first.")
        assert LineItem.objects.filter(invoice_id=self.sale["id"]).count() == 2

    def test_the_line_items_api_writes_nothing_to_it(self):
        self.credit()
        line = {**piece("Silver anklets", "48.000", "90", local=False), "invoice": self.sale["id"]}
        self.refused(self.client.post("/api/line-items/", line, format="json"))
        self.refused(self.client.post(f"/api/invoices/{self.sale['id']}/line-items/", line, format="json"))
        self.refused(self.client.patch(f"/api/line-items/{self.ring['id']}/", {"product_name": "Gold ring 22K (re-cut)"},
                                      format="json"))
        self.refused(self.client.delete(f"/api/line-items/{self.ring['id']}/"))
        self.refused(self.client.post("/api/line-items/create_for_invoice/", {
            "invoice_id": self.sale["id"], "item_name": "Ring", "qty": "1", "rate": "7400"}, format="json"))
        assert LineItem.objects.filter(invoice_id=self.sale["id"]).count() == 2

    def test_a_bill_of_challan_pieces_is_locked_with_its_own_way_on(self):
        challan = self.challan()
        made = self.bill(number="212", challan_lines=[{"id": challan["lines"][0]["id"]}]).data
        refusal = self.refused(self.client.post(f"/api/invoices/{made['id']}/update_line_items/", {
            "invoice": {"customer": str(self.other.id)},
            "line_items": [piece("Silver anklets", "48.000", "90", local=False)]}, format="json"),
            "it billed pieces of challan(s) DC/2026-27/1",
            "Delete the bill (its pieces go back with the buyer) and bill them again from the challan.")
        assert refusal["challans"] == [{"id": challan["id"], "challan_number": "DC/2026-27/1"}]
        self.refused(self.client.patch(f"/api/invoices/{made['id']}/", {"customer": self.other.id}, format="json"))
        assert self.client.get(f"/api/invoices/{made['id']}/").data["documents"]["challans"] == refusal["challans"]
        assert DeliveryChallanLine.objects.get(pk=challan["lines"][0]["id"]).invoice_id == made["id"]

    def test_the_audit_logs_undo_of_its_edit_or_its_creation_is_refused(self):
        assert self.client.patch(f"/api/invoices/{self.sale['id']}/", {"invoice_date": "2026-11-18"},
                                 format="json").status_code == 200
        assert self.client.patch(f"/api/invoices/{self.sale['id']}/", {"payment_mode": "cash"},
                                 format="json").status_code == 200
        self.credit()
        entries = AuditLog.objects.filter(entity="invoice", entity_id=self.sale["id"])
        edit, mode = entries.filter(action="updated").order_by("id")
        self.refused(self.client.post(f"/api/audit-logs/{edit.id}/undo/"), "Delete its credit notes first.")
        self.refused(self.client.post(f"/api/audit-logs/{entries.get(action='created').id}/undo/"),
                     "credit note(s) CN/2026-27/1")
        assert self.client.post(f"/api/audit-logs/{mode.id}/undo/").status_code == 200
        bill = Invoice.objects.get(pk=self.sale["id"])
        assert (str(bill.invoice_date), bill.payment_mode) == ("2026-11-18", "")


def admin_form(page):
    """A Django admin change form's fields as the browser posts them, its inlines' too."""
    data = {}
    forms = [page.context["adminform"].form]
    for inline in page.context.get("inline_admin_formsets", []):
        management = inline.formset.management_form
        data.update({management.add_prefix(name): management[name].value() for name in management.fields})
        forms += inline.formset.forms
    for form in forms:
        for name in form.fields:
            value = form[name].value()
            if value is not None and value is not False:
                data[form.add_prefix(name)] = value
    return data


class AdminBillLockTests(DocumentsTestCase):
    """The Django admin keeps the bill lock as the API does (N1): it edited a
    credited bill's lines and type, and a challan bill's lines."""

    def setUp(self):
        super().setUp()
        from django.test import Client

        self.client.force_authenticate(self.admin)
        made = self.bill(number="304", customer=self.other, lines=[piece("Gold necklace 22K", "18.400", local=False),
                                                                    piece("Gold ring 22K", "5.200", local=False)])
        assert made.status_code == 201, made.data
        self.sale = made.data
        self.ring = self.sale["line_items"][1]
        self.web = Client()
        self.web.force_login(User.objects.create_superuser("root", "root@example.invalid", "x"))

    credit = BillLockTests.credit

    def lines(self, bill_id=None):
        return list(LineItem.objects.filter(invoice_id=bill_id or self.sale["id"]).order_by("id")
                    .values_list("product_name", "quantity"))

    def post(self, url, **change):
        return self.web.post(url, {**admin_form(self.web.get(url)), **change})

    def test_the_line_pages_add_change_and_delete_nothing_on_a_credited_bill(self):
        self.credit()
        before = self.lines()
        line_url = f"/admin/billing/lineitem/{self.ring['id']}/change/"
        assert self.post(line_url, quantity="1.000").status_code == 403
        assert self.web.post(f"/admin/billing/lineitem/{self.ring['id']}/delete/", {"post": "yes"}).status_code == 403
        assert self.web.post("/admin/billing/lineitem/", {"action": "delete_selected", "post": "yes",
                                                          "_selected_action": [self.ring["id"]]}).status_code == 403
        added = self.web.post("/admin/billing/lineitem/add/", {
            **admin_form(self.web.get(line_url)), "invoice": self.sale["id"], "product_name": "Silver anklets"})
        assert added.status_code == 403
        assert self.lines() == before
        # A line of a bill with nothing filed against it changes as before.
        other = self.bill(number="305").data["line_items"][0]["id"]
        assert self.post(f"/admin/billing/lineitem/{other}/change/", product_name="Gold chain 22K (re-cut)") \
            .status_code == 302

    def test_the_bills_page_changes_neither_its_fields_nor_its_lines(self):
        self.credit()
        url = f"/admin/billing/invoice/{self.sale['id']}/change/"
        prefix = "lineitem_set-1"
        for change in ({"type_of_invoice": "inward"}, {"customer": self.buyer.id}, {"invoice_date": "2026-11-18"},
                       {"invoice_number": "305"}, {f"{prefix}-quantity": "1.000"}, {f"{prefix}-DELETE": "on"},
                       {"lineitem_set-2-product_name": "Silver anklets", "lineitem_set-2-quantity": "48",
                        "lineitem_set-2-rate": "90", "lineitem_set-2-hsn_code": "711311",
                        "lineitem_set-2-gst_tax_rate": "0.03", "lineitem_set-2-amount": "4449.60",
                        "lineitem_set-2-workspace_id": "1", "lineitem_set-2-invoice": self.sale["id"]}):
            with self.subTest(change=change):
                assert self.post(url, **change).status_code == 403
        bill = Invoice.objects.get(pk=self.sale["id"])
        assert (bill.type_of_invoice, bill.customer_id, str(bill.invoice_date), bill.invoice_number) == (
            "outward", self.other.id, "2026-11-19", "304")
        assert self.lines() == [("Gold necklace 22K", Decimal("18.400")), ("Gold ring 22K", Decimal("5.200"))]
        # Save with nothing changed goes through, as a PATCH of what is there does.
        assert self.post(url).status_code == 302

    def test_a_history_revert_changes_its_payment_mode_only(self):
        assert self.client.patch(f"/api/invoices/{self.sale['id']}/", {"payment_mode": "cash"},
                                 format="json").status_code == 200
        self.credit()
        made = Invoice.objects.get(pk=self.sale["id"]).history.order_by("history_date").first()
        url = reverse("admin:billing_invoice_simple_history", args=[self.sale["id"], made.history_id])
        total = Invoice.objects.get(pk=self.sale["id"]).total_amount
        assert self.post(url, invoice_date="2026-11-18").status_code == 403
        assert str(Invoice.objects.get(pk=self.sale["id"]).invoice_date) == "2026-11-19"
        # Back to its creation's payment mode, the rest as it is: what the PATCH lets through.
        assert self.post(url).status_code == 302
        bill = Invoice.objects.get(pk=self.sale["id"])
        assert (bill.payment_mode, str(bill.invoice_date), bill.total_amount) == ("", "2026-11-19", total)

    def test_a_challan_bills_line_is_refused_in_the_locks_words(self):
        from django.contrib import admin
        from django.core.exceptions import PermissionDenied
        from django.test import RequestFactory

        from billing.admin import LineItemAdmin

        challan = self.challan()
        made = self.bill(number="212", challan_lines=[{"id": challan["lines"][0]["id"]}]).data
        line = LineItem.objects.get(invoice_id=made["id"])
        assert self.post(f"/admin/billing/lineitem/{line.id}/change/", product_name="Silver anklets").status_code == 403
        assert LineItem.objects.get(pk=line.id).product_name == "Gold chain 22K"
        request = RequestFactory().post("/admin/")
        request.user = User.objects.get(username="root")
        line.product_name = "Silver anklets"
        with self.assertRaises(PermissionDenied) as refused:
            LineItemAdmin(LineItem, admin.site).save_model(request, line, form=None, change=True)
        assert str(refused.exception) == ("Bill 212 can't be changed: it billed pieces of challan(s) DC/2026-27/1. "
                                          "Delete the bill (its pieces go back with the buyer) and bill them again "
                                          "from the challan.")


class ImportDoorsLeaveALockedBillTests(DocumentsTestCase):
    """The import doors PR 2 changed that meet a bill already on file change no credited sale (move to PR 3's head,
    step 2): bulk import (a restore, the Excel import) skips it, the GSTR-2A import's repair is for purchases only, and
    AI import's inter-firm mirror only reads it."""

    FIELDS = ("customer_id", "business_id", "invoice_number", "invoice_date", "type_of_invoice", "place_of_supply",
              "total_amount", "round_off", "payment_mode", "party_name", "party_gstin", "party_state")

    def setUp(self):
        super().setUp()
        self.client.force_authenticate(self.admin)
        made = self.bill(number="304", customer=self.other, lines=[piece("Gold necklace 22K", "18.400", local=False),
                                                                    piece("Gold ring 22K", "5.200", local=False)])
        assert made.status_code == 201, made.data
        self.sale = made.data["id"]
        assert self.client.post("/api/credit-notes/", {"invoice": self.sale, "note_date": "2026-11-20", "lines": [
            {"source_line_id": made.data["line_items"][1]["id"], "quantity": "5.200"}]}, format="json").status_code == 201
        self.before = self.stored()

    def stored(self):
        bill = Invoice.objects.nocache().get(pk=self.sale)
        return ({f: getattr(bill, f) for f in self.FIELDS}, list(
            LineItem.objects.nocache().filter(invoice_id=self.sale).order_by("id").values_list(
                "id", "product_name", "quantity", "rate", "gst_tax_rate", "cgst", "sgst", "igst", "amount")))

    def test_bulk_import_skips_it_sent_again_with_other_lines(self):
        row = {"invoiceNumber": "304", "invoice_date": "2026-11-19", "customerName": self.other.name,
               "customerGST": self.other.gst_number, "partyName": self.other.name, "partyGstin": self.other.gst_number,
               "partyState": "GUJARAT", "firmName": self.firm.name, "firmGSTIN": self.firm.gst_number, "type": "OUTWARD",
               "total": 21630, "items": [{"productName": "Gold ring 22K", "hsn": "711319", "gstRate": 3, "qty": 3,
                                          "rate": 7000, "cgst": 0, "sgst": 0, "igst": 630, "amount": 21630}]}
        data = self.client.post("/api/invoices/bulk-import/", {"invoices": [row]}, format="json").data
        assert (data["created"], data["already_on_file_count"], data["errors"]) == (0, 1, [])
        assert self.stored() == self.before

    def test_the_gstr2a_import_books_a_purchase_of_its_number_beside_it(self):
        # The buyer's own bill 304 to us, of two rates, on the day of our sale 304 to them (an old-gold exchange): a
        # repair would add the rate "left out" to whatever find_duplicate returns, which is purchases only.
        from billing.services.gstr2a_import import import_file
        from billing.tests.test_gstr2a_import import portal_file

        rows = [[self.other.gst_number, self.other.name, "304", date(2026, 11, 19), 114800, taxable, igst, 0, 0, 0,
                 "Filed", "No", "Gujarat", "08-Rajasthan"] for taxable, igst in ((100000, 3000), (10000, 1800))]
        result = import_file(portal_file(recipient_gstin=self.firm.gst_number, rows=rows), filename="2A.xlsx",
                             dry_run=False)
        assert (result.errors, result.created_invoices, result.repaired_invoices) == ([], 1, 0)
        bought = Invoice.objects.get(invoice_number="304", type_of_invoice="inward")
        assert (bought.customer_id, bought.lineitem_set.count()) == (self.other.id, 2)
        assert self.stored() == self.before

    def test_ai_imports_inter_firm_mirror_reads_it_and_writes_the_buying_firms_purchase(self):
        buying = Business.objects.create(name="SONA ORNAMENTS", gst_number=self.other.gst_number, state_name="GUJARAT",
                                         address="Ahmedabad")
        r = self.client.post(reverse("ai-invoice-create"), {
            "business_id": self.firm.id, "type_of_invoice": "outward", "inter_firm": True,
            "inter_firm_buyer_business_id": buying.id,
            "invoice_data": {"customer_name": self.other.name, "customer_gst_number": self.other.gst_number,
                             "invoice_number": "304", "invoice_date": "2026-11-19",
                             "line_items": [{"product_name": "Gold ring 22K", "hsn_code": "711319", "quantity": 3,
                                             "rate": 7000, "gst_tax_rate": 0.03}]}}, format="json")
        assert r.status_code == 200, r.data
        assert (r.data["duplicate"], r.data["invoice_id"], r.data["inward_duplicate"]) == (True, self.sale, False)
        mirror = Invoice.objects.get(pk=r.data["inward_invoice_id"])
        assert (mirror.business_id, mirror.type_of_invoice) == (buying.id, "inward")
        assert self.stored() == self.before


class NoteChecksUnderTheLockTests(DocumentsTestCase):
    """A credit note asks its bill's type and dates again under the bill's
    row lock (N3): a header edit that landed between its first asking and its
    lock made a note against a purchase, or one dated before its bill."""

    def interleaved(self, change):
        sale = self.bill(number="401", customer=self.other, lines=[piece("Gold ring 22K", "5.200", local=False)]).data
        real, edits = CreditNoteViewSet._wanted, []

        def edit_then_go_on(items):
            # Run after the note's first checks and before its lock: where a header edit committed meanwhile lands.
            edits.append(self.as_(self.admin).patch(f"/api/invoices/{sale['id']}/", change, format="json"))
            return real(items)

        with mock.patch.object(CreditNoteViewSet, "_wanted", staticmethod(edit_then_go_on)):
            made = self.client.post("/api/credit-notes/", {
                "invoice": sale["id"], "note_date": "2026-11-20",
                "lines": [{"source_line_id": sale["line_items"][0]["id"], "quantity": "5.200"}]}, format="json")
        assert edits[0].status_code == 200, edits[0].data
        assert not CreditNote.objects.exists()
        return made

    def test_a_bill_made_a_purchase_meanwhile_takes_no_note(self):
        made = self.interleaved({"type_of_invoice": "inward"})
        assert made.status_code == 400 and made.data["invoice"] == "Pick the sale the goods came back from."

    def test_a_bill_redated_after_the_note_meanwhile_takes_none(self):
        made = self.interleaved({"invoice_date": "2026-11-25"})
        assert made.status_code == 400
        assert made.data["note_date"] == "A credit note can't be dated before its bill (25 Nov 2026)."


class RestoreTests(DocumentsTestCase):
    """A deleted bill's restore takes its challan pieces back, or is refused (I2)."""

    def setUp(self):
        super().setUp()
        self.admin_client = self.as_(self.admin)
        self.made = self.challan()
        self.chain = self.made["lines"][0]["id"]
        bill = self.bill(challan_lines=[{"id": self.chain}])
        assert bill.status_code == 201, bill.data
        assert self.admin_client.delete(f"/api/invoices/{bill.data['id']}/").status_code == 204
        assert DeliveryChallanLine.objects.get(pk=self.chain).state == "with_buyer"
        self.entry = AuditLog.objects.get(entity="invoice", action="deleted")

    def test_the_restored_bill_takes_its_pieces_again(self):
        undone = self.admin_client.post(f"/api/audit-logs/{self.entry.id}/undo/")
        assert undone.status_code == 200, undone.data
        assert DeliveryChallanLine.objects.get(pk=self.chain).invoice_id == undone.data["new_id"]
        again = self.bill(number="213", challan_lines=[{"id": self.chain}])
        assert again.status_code == 409 and again.data["error"] == "challan_piece_taken"

    def test_a_piece_billed_or_back_meanwhile_stops_the_restore(self):
        assert self.bill(number="213", challan_lines=[{"id": self.chain}]).status_code == 201
        refused = self.admin_client.post(f"/api/audit-logs/{self.entry.id}/undo/")
        assert refused.status_code == 409, refused.data
        assert refused.data["detail"].startswith('"Gold chain 22K" on challan DC/2026-27/1 was billed again since')
        assert list(Invoice.objects.values_list("invoice_number", flat=True)) == ["213"]
        Invoice.objects.get().delete()
        self.client.post(f"/api/delivery-challans/{self.made['id']}/return_lines/", {"line_ids": [self.chain]},
                         format="json")
        refused = self.admin_client.post(f"/api/audit-logs/{self.entry.id}/undo/")
        assert refused.status_code == 409 and "came back since" in refused.data["detail"]
        assert not Invoice.objects.exists()

    def test_a_challan_moved_or_redated_since_stops_the_restore(self):
        # A new bill couldn't bill its pieces, and a restored one re-linked them (N4).
        url = f"/api/delivery-challans/{self.made['id']}/"
        moved = "Challan DC/2026-27/1 is Sona Ornaments's, from its own firm: the bill must be the same"
        redated = "The bill can't be dated before challan DC/2026-27/1 (25 Nov 2026)"
        for change, why in (({"customer": self.other.id}, moved), ({"challan_date": "2026-11-25"}, redated)):
            with self.subTest(change=change):
                assert self.client.patch(url, change, format="json").status_code == 200
                refused = self.admin_client.post(f"/api/audit-logs/{self.entry.id}/undo/")
                assert refused.status_code == 409, refused.data
                assert refused.data["error"] == "challan_piece_taken"
                assert refused.data["detail"] == (f'"Gold chain 22K" on challan DC/2026-27/1 doesn\'t fit the bill '
                                                  f"since ({why}), so bill 212 can't come back as it was. Make a new "
                                                  "bill for what the buyer kept.")
                assert not Invoice.objects.exists()
                assert DeliveryChallanLine.objects.get(pk=self.chain).state == "with_buyer"
                assert self.client.patch(url, {"customer": self.buyer.id, "challan_date": "2026-11-18"},
                                         format="json").status_code == 200
        assert self.admin_client.post(f"/api/audit-logs/{self.entry.id}/undo/").status_code == 200


class BadInputTests(DocumentsTestCase):
    """NaN and ids that aren't ids are 400s, not 500s (R1-F8, R2-F7)."""

    def setUp(self):
        super().setUp()
        self.client.raise_request_exception = False
        self.made = self.challan()
        self.sale = self.bill(number="208").data
        self.line = self.sale["line_items"][0]["id"]

    def note(self, **body):
        return self.client.post("/api/credit-notes/", {"invoice": self.sale["id"], "note_date": "2026-11-20",
                                                       "lines": [{"source_line_id": self.line, "quantity": "1"}],
                                                       **body}, format="json")

    def test_a_credit_notes_bad_input(self):
        for body in ({"lines": [{"source_line_id": self.line, "quantity": "NaN"}]},
                     {"lines": [{"source_line_id": self.line, "quantity": "sNaN"}]},
                     {"lines": [{"source_line_id": self.line, "quantity": "Infinity"}]},
                     {"lines": [{"source_line_id": self.line, "quantity": "1e40"}]},
                     {"lines": "x"}, {"lines": [1, 2]}, {"invoice": "abc"}, {"invoice": [1]}):
            assert self.note(**body).status_code == 400, body
        assert not CreditNote.objects.exists()

    def test_a_bills_challan_pieces_and_draft(self):
        piece_id = self.made["lines"][0]["id"]
        for extra in ({"challan_lines": [{"id": "x"}]}, {"challan_lines": 5}, {"challan_lines": ["x"]},
                      {"challan_lines": [{"id": piece_id, "quantity": "NaN"}]},
                      {"challan_lines": [{"id": piece_id, "quantity": 0}]}, {"draft_id": "abc"}):
            assert self.bill(number="209", **extra).status_code == 400, extra
        assert Invoice.objects.count() == 1
        assert DeliveryChallanLine.objects.get(pk=piece_id).state == "with_buyer"

    def test_pieces_back_and_the_lists(self):
        url = f"/api/delivery-challans/{self.made['id']}/return_lines/"
        assert self.client.post(url, {"line_ids": ["x"]}, format="json").status_code == 400
        assert self.client.post(url, {"line_ids": "x"}, format="json").status_code == 400
        for path in ("delivery-challans/?business=abc", "delivery-challans/?customer=abc", "credit-notes/?invoice=abc",
                     "credit-notes/?business=1x", "delivery-challans/next_number/?business_id=abc",
                     "credit-notes/next_number/?business_id=abc", "delivery-challans/summary/?business=abc"):
            assert self.client.get(f"/api/{path}").status_code == 400, path


class FutureDateTests(DocumentsTestCase):
    """No credit note, and no piece back, is dated after today in IST (R2-F10)."""

    TODAY = date(2026, 11, 20)

    def test_a_note_or_a_piece_back_after_today_is_refused(self):
        sale = self.bill(number="208").data
        line = sale["line_items"][0]["id"]

        def note(day):
            return self.client.post("/api/credit-notes/", {"invoice": sale["id"], "note_date": day,
                                                           "lines": [{"source_line_id": line, "quantity": "1"}]},
                                    format="json")
        late = note("2026-11-21")
        assert late.status_code == 400 and late.data["note_date"] == ("A credit note can't be dated after today "
                                                                      "(20 Nov 2026).")
        assert note("2026-11-20").status_code == 201
        made = self.challan()
        url = f"/api/delivery-challans/{made['id']}/return_lines/"
        later = self.client.post(url, {"all": True, "returned_on": "2026-11-21"}, format="json")
        assert later.status_code == 400 and "after today, 20 Nov 2026" in later.data["returned_on"]
        back = self.client.post(url, {"all": True}, format="json")
        assert {line["returned_on"] for line in back.data["lines"]} == {"2026-11-20"}


@skipUnless(connection.vendor == "postgresql", "SQLite has no row locks")
class NoteRaceTests(DocumentsSetup, TransactionTestCase):
    """Two notes at once for one line: the second reads the first (I4)."""

    def test_two_notes_at_once_credit_the_ring_once(self):
        sale = self.bill(number="401", customer=self.other, lines=[piece("Gold ring 22K", "5.200", local=False)]).data
        ring = sale["line_items"][0]["id"]
        real, barrier = CreditNoteViewSet._rows, threading.Barrier(2)

        def read_together(invoice, wanted):
            rows = real(invoice, wanted)
            # Without the bill's lock both have read the earlier notes (none) before either saves.
            with contextlib.suppress(threading.BrokenBarrierError):
                barrier.wait(timeout=3)
            return rows

        results = []

        def post(number):
            client = self.as_(self.editor)
            # Recorded anyway, so W-3's twin check lets the second by and the limit is what's tested.
            results.append(client.post("/api/credit-notes/", {
                "invoice": sale["id"], "note_date": "2026-11-20", "note_number": number, "override_warnings": True,
                "lines": [{"source_line_id": ring, "quantity": "5.200"}]}, format="json").status_code)
            connection.close()

        with mock.patch.object(CreditNoteViewSet, "_rows", staticmethod(read_together)):
            threads = [threading.Thread(target=post, args=(n,)) for n in ("CN-A", "CN-B")]
            for t in threads:
                t.start()
            for t in threads:
                t.join(30)
        assert sorted(results) == [201, 400]
        assert sum(line.quantity for note in CreditNote.objects.all() for line in note.lines.all()) == Decimal("5.200")


@skipUnless(connection.vendor == "postgresql", "SQLite has no row locks")
class NoteAndEditRaceTests(DocumentsSetup, TransactionTestCase):
    """A note and an edit of its bill can't pass each other (N3). The edit
    holds the bill's row lock from its bill-lock check to its commit: the
    header PATCH did, the line-items API and the Audit log's undo now do too.
    The note asks its bill again once it has that lock."""

    def setUp(self):
        super().setUp()
        made = self.bill(number="401", customer=self.other, client=self.as_(self.admin),
                         lines=[piece("Gold necklace 22K", "18.400", local=False),
                                piece("Gold ring 22K", "5.200", local=False)])
        assert made.status_code == 201, made.data
        self.sale = made.data
        self.ring = self.sale["line_items"][1]["id"]

    def race(self, edit, note_date="2026-11-20"):
        """`edit` passes the bill lock and waits there till the note has made
        its first checks and gone for the bill's lock; then the note runs."""
        real_locked, real_wanted = api_views.bill_locked, CreditNoteViewSet._wanted
        holding, at_lock, calls, out = threading.Event(), threading.Event(), [], {}

        def held(invoice):
            real_locked(invoice)
            calls.append(invoice.pk)
            if len(calls) == 1:
                holding.set()
                at_lock.wait(10)
                time.sleep(0.5)  # the note waits on the bill's row now, or (with no lock) is already through

        def wanted(items):
            at_lock.set()
            return real_wanted(items)

        def note():
            holding.wait(10)
            return self.as_(self.editor).post("/api/credit-notes/", {
                "invoice": self.sale["id"], "note_date": note_date,
                "lines": [{"source_line_id": self.ring, "quantity": "5.200"}]}, format="json")

        def run(name, call):
            try:
                out[name] = call()
            finally:
                connection.close()

        with mock.patch.object(api_views, "bill_locked", held), \
                mock.patch.object(CreditNoteViewSet, "_wanted", staticmethod(wanted)):
            threads = [threading.Thread(target=run, args=("edit", edit)), threading.Thread(target=run, args=("note", note))]
            for t in threads:
                t.start()
            for t in threads:
                t.join(30)
        return out["edit"], out["note"]

    def admin_call(self, method, path, body=None):
        return lambda: getattr(self.as_(self.admin), method)(path, body, format="json")

    def test_a_header_edit_first_leaves_the_note_its_bill_as_edited(self):
        for change, field, words in (({"type_of_invoice": "inward"}, "invoice", "Pick the sale the goods came back from."),
                                     ({"invoice_date": "2026-11-25"}, "note_date",
                                      "A credit note can't be dated before its bill (25 Nov 2026).")):
            with self.subTest(change=change):
                edit, note = self.race(self.admin_call("patch", f"/api/invoices/{self.sale['id']}/", change))
                assert edit.status_code == 200, edit.data
                assert (note.status_code, note.data.get(field)) == (400, words), note.data
                assert not CreditNote.objects.exists()
                Invoice.objects.filter(pk=self.sale["id"]).update(type_of_invoice="outward", invoice_date="2026-11-19")

    def test_a_line_deleted_through_the_line_items_api_first_is_credited_by_no_note(self):
        edit, note = self.race(self.admin_call("delete", f"/api/line-items/{self.ring}/"))
        assert edit.status_code == 204
        assert (note.status_code, note.data.get("lines")) == (400, "The bill changed since the form opened. Reload it.")
        assert not CreditNote.objects.exists()

    def test_an_undo_of_its_edit_first_leaves_the_note_its_bill_as_undone(self):
        admin = self.as_(self.admin)
        assert admin.patch(f"/api/invoices/{self.sale['id']}/", {"invoice_date": "2026-11-18"},
                           format="json").status_code == 200
        entry = AuditLog.objects.get(entity="invoice", entity_id=self.sale["id"], action="updated")
        edit, note = self.race(self.admin_call("post", f"/api/audit-logs/{entry.id}/undo/"), note_date="2026-11-18")
        assert edit.status_code == 200, edit.data
        assert str(Invoice.objects.get(pk=self.sale["id"]).invoice_date) == "2026-11-19"
        assert note.status_code == 400
        assert note.data["note_date"] == "A credit note can't be dated before its bill (19 Nov 2026)."
        assert not CreditNote.objects.exists()
