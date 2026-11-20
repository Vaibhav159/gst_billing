"""Saved drafts, delivery challans and credit notes through the API."""

from datetime import date
from decimal import Decimal

from django.contrib.auth.models import Group, User
from django.test import TestCase
from rest_framework.test import APIClient

from billing.models import (
    BillDraft,
    Business,
    CreditNote,
    Customer,
    DeliveryChallan,
    DeliveryChallanLine,
    FiledPeriod,
    Invoice,
)


def piece(name="Gold chain 22K", qty="10.000", rate="7400", local=True):
    """A bill form's line: 3% gold, heads as the form splits them."""
    taxable = Decimal(qty) * Decimal(rate)
    tax = (taxable * Decimal("0.03")).quantize(Decimal("0.01"))
    half = (tax / 2).quantize(Decimal("0.01"))
    return {"product_name": name, "hsn_code": "711319", "gst_tax_rate": "0.03", "quantity": qty, "rate": rate,
            "unit": "gms", "cgst": str(half if local else 0), "sgst": str(tax - half if local else 0),
            "igst": str(0 if local else tax), "amount": str(taxable + tax)}


class DocumentsTestCase(TestCase):
    def setUp(self):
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

    def bill(self, number="212", day="2026-11-19", lines=None, customer=None, **extra):
        return self.client.post("/api/invoices/", {
            "business": self.firm.id, "customer": (customer or self.buyer).id, "invoice_number": number,
            "invoice_date": day, "type_of_invoice": "outward", "line_items": lines or [piece()], **extra,
        }, format="json")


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
        assert stale.data["detail"].startswith("boss changed this draft at")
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
        assert self.note(["1", "0"], note_number="CN-7").status_code == 409
        assert self.note(["1", "0"], note_number="CN/2026-27/123456").status_code == 400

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
