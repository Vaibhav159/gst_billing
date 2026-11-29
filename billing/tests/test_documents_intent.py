"""One intent, one record on the documents' creates (breaker walkthrough W-3, W-8's challan part and W-9; the contract
notes/pr2/walk-fixes/CONTRACT.md §1 and §4).

A challan, a credit note or a draft sent again after a lost answer was booked again: nothing tied the sends of one
intent together. Each create now takes the key its page made (`intent_key`), and a key on file answers 200 with the
record it booked. Two tabs make two keys, so a credit note also refuses the same return of the same pieces of a bill
on file, until the person records it anyway (W-3).
"""

import contextlib
import re
import threading
from decimal import Decimal
from pathlib import Path
from unittest import mock, skipUnless

from django.db import connection
from django.test import SimpleTestCase, TransactionTestCase

from billing.api import documents
from billing.api import views as api_views
from billing.api.documents import BillDraftSerializer, ChallanHeaderSerializer, CreditNoteViewSet
from billing.models import AuditLog, BillDraft, CreditNote, DeliveryChallan, DeliveryChallanLine, FiledPeriod, Invoice
from billing.tests.test_documents_api import DocumentsSetup, DocumentsTestCase, piece

KEY = "3f2c8a9e-6b1d-4c7e-9a0f-1d2e3c4b5a69"
OTHER_KEY = "9b7e1c2d-0a4f-4e8b-8c3d-5f6a7b8c9d01"
MALFORMED = (" ", "short", "a" * 65, "3f2c8a9e 6b1d", "../../etc/passwd", "key_with_underscore", "कुंजी-12345678",
             12345678, ["3f2c8a9e-6b1d"], {"k": KEY}, True)
UUID4 = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")


def malformed(what):
    return {"error": f"intent_key: send the key the page made for this {what} (letters, digits and dashes, 8 to 64)."}


@contextlib.contextmanager
def first_looks_missed(times):
    """The key's first `times` look-ups find nothing, as for the second of two sends at once: its insert meets the
    first's key, and the store's unique rule decides."""
    real, calls = documents._booked, []

    def lookup(queryset, key):
        calls.append(key)
        return None if len(calls) <= times else real(queryset, key)

    with mock.patch.object(documents, "_booked", lookup):
        yield


class KeyTestCase(DocumentsTestCase):
    URL = ""

    def assert_already_booked(self, resp, first, detail):
        """A 200 that books nothing: the record on file as its GET gives it, with `already_booked` and the words."""
        assert resp.status_code == 200, resp.data
        assert resp.data["already_booked"] is True
        assert resp.data["detail"] == detail
        on_file = self.client.get(f"{self.URL}{first['id']}/").data
        assert {k: v for k, v in resp.data.items() if k not in ("already_booked", "detail")} == on_file


# ── Challans ───────────────────────────────────────────────────────────────


class ChallanKeyTests(KeyTestCase):
    URL = "/api/delivery-challans/"
    WORDS = "Already saved: this is challan DC/2026-27/14 of 18-11-2026 for Mehta Jewels. Nothing was saved twice."

    def post(self, number="DC/2026-27/14", day="2026-11-18", customer=None, lines=None, **extra):
        return self.client.post(self.URL, {
            "business": self.firm.id, "customer": (customer or self.buyer).id, "challan_number": number,
            "challan_date": day, "note": "AWB 7741 2208", "lines": lines or [piece(), piece("Gold bangles 22K", "20.800")],
            **extra}, format="json")

    def test_the_same_key_twice_gives_one_challan(self):
        # W-8's challan: a lost answer, then Save again said "Challan not saved (409)".
        first = self.post(intent_key=KEY)
        assert first.status_code == 201, first.data
        logged = AuditLog.objects.count()
        self.assert_already_booked(self.post(intent_key=KEY), first.data, self.WORDS)
        assert DeliveryChallan.objects.count() == 1
        assert AuditLog.objects.count() == logged

    def test_the_same_key_with_other_content_is_still_one_challan(self):
        # The retry typed the next number, or changed the date, the party or the pieces; or would be refused.
        first = self.post(intent_key=KEY).data
        for extra in ({"number": "DC/2026-27/15"}, {"day": "2026-11-20"}, {"customer": self.other},
                      {"lines": [piece("Gold ring 22K", "2.000")]}, {"number": "", "lines": "not lines"}):
            self.assert_already_booked(self.post(intent_key=KEY, **extra), first, self.WORDS)
        assert DeliveryChallan.objects.count() == 1

    def test_the_key_is_kept_and_another_key_is_another_challan(self):
        first = self.post(intent_key=KEY)
        assert DeliveryChallan.objects.get(pk=first.data["id"]).intent_key == KEY
        assert "intent_key" not in first.data  # a challan's wire shape is as before
        assert self.post(intent_key=OTHER_KEY, number="DC/2026-27/15").status_code == 201
        assert DeliveryChallan.objects.count() == 2

    def test_no_key_an_empty_key_and_null_are_todays_create(self):
        for n, extra in enumerate(({}, {"intent_key": ""}, {"intent_key": None})):
            resp = self.post(number=f"DC/2026-27/{20 + n}", **extra)
            assert resp.status_code == 201, (extra, resp.data)
        assert DeliveryChallan.objects.count() == 3
        assert not DeliveryChallan.objects.filter(intent_key__isnull=False).exists()
        # A number taken is today's 409, not already_booked.
        again = self.post(number="DC/2026-27/20", intent_key="")
        assert (again.status_code, again.data["error"]) == (409, "duplicate_challan_number")

    def test_a_malformed_key_is_a_400_and_books_nothing(self):
        for key in MALFORMED:
            resp = self.post(intent_key=key)
            assert (resp.status_code, resp.data) == (400, malformed("challan")), key
        assert not DeliveryChallan.objects.exists()

    def test_a_key_whose_challan_was_deleted_books_again(self):
        first = self.post(intent_key=KEY).data
        assert self.as_(self.admin).delete(f"{self.URL}{first['id']}/").status_code == 204
        again = self.post(intent_key=KEY)
        assert again.status_code == 201, again.data
        assert DeliveryChallan.objects.get().intent_key == KEY

    def test_the_unique_rule_decides_two_at_once(self):
        # The second of two at once found no challan for the key; its insert met the first's key: the 200, not a
        # 500, a number clash or a second challan.
        first = self.post(intent_key=KEY).data
        for number in ("DC/2026-27/14", "DC/2026-27/15"):
            with first_looks_missed(1):
                self.assert_already_booked(self.post(intent_key=KEY, number=number), first, self.WORDS)
        assert DeliveryChallan.objects.count() == 1


    def test_the_page_finds_a_challan_by_its_key(self):
        # The re-walk's RW-2: a challan sent during a refresh was typed again and saved again. The page looks the key
        # it sent up when the form opens again.
        made = self.post(intent_key=KEY).data
        self.post(number="DC/2026-27/15", intent_key=OTHER_KEY)
        self.post(number="DC/2026-27/16")
        found = self.client.get(self.URL, {"intent_key": KEY}).data["results"]
        assert [c["id"] for c in found] == [made["id"]]
        assert found[0]["challan_number"] == "DC/2026-27/14"

    def test_a_key_with_no_challan_or_a_malformed_one_finds_nothing(self):
        self.post(intent_key=KEY)
        self.post(number="DC/2026-27/15")
        for key in ("8c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f", " ", "short", "a" * 65, "../../etc/passwd", "%"):
            resp = self.client.get(self.URL, {"intent_key": key})
            assert (resp.status_code, resp.data["results"]) == (200, []), key
        # No filter: every challan, as before.
        assert len(self.client.get(self.URL).data["results"]) == 2


class ChallanClashWordsTests(DocumentsTestCase):
    """W-8's challan part: the number clash names the challan on file, as the sale's names its bill."""

    def test_a_new_challan_of_a_number_on_file_names_it(self):
        self.challan(number="DC/2026-27/14", day="2026-11-18")
        again = self.client.post("/api/delivery-challans/", {
            "business": self.firm.id, "customer": self.other.id, "challan_number": "DC/2026-27/14",
            "challan_date": "2027-01-05", "lines": [piece()]}, format="json")
        assert again.status_code == 409, again.data
        assert again.data == {"error": "duplicate_challan_number",
                              "detail": "A challan with this number already exists for this firm in the same "
                                        "financial year: challan DC/2026-27/14 of 18-11-2026 for Mehta Jewels."}

    def test_an_edit_to_a_number_on_file_names_that_challan(self):
        self.challan(number="DC/2026-27/14", day="2026-11-18")
        other = self.challan(number="DC/2026-27/15", day="2026-11-19", customer=self.other)
        resp = self.client.patch(f"/api/delivery-challans/{other['id']}/", {"challan_number": "DC/2026-27/14"},
                                 format="json")
        assert resp.status_code == 409, resp.data
        assert resp.data["detail"].endswith("year: challan DC/2026-27/14 of 18-11-2026 for Mehta Jewels."), resp.data


# ── Credit notes ───────────────────────────────────────────────────────────


class CreditNoteKeyTestCase(KeyTestCase):
    URL = "/api/credit-notes/"

    def setUp(self):
        super().setUp()
        made = self.bill(number="535", lines=[piece("Gold necklace 22K", "18.400"), piece("Gold ring 22K", "5.200")])
        assert made.status_code == 201, made.data
        self.sale = made.data["id"]
        self.necklace, self.ring = sorted(line["id"] for line in made.data["line_items"])

    def note(self, back=None, day="2026-11-21", **extra):
        """A note for `back`, {bill line: quantity back}: half the ring by default."""
        return self.client.post(self.URL, {
            "invoice": self.sale, "note_date": day,
            "lines": [{"source_line_id": line, "quantity": q} for line, q in (back or {self.ring: "2.600"}).items()],
            **extra}, format="json")

    @staticmethod
    def words(number="CN/2026-27/1"):
        return (f"Already saved: this is credit note {number} of 21-11-2026 on bill 535 for Mehta Jewels. "
                "Nothing was saved twice.")


class CreditNoteKeyTests(CreditNoteKeyTestCase):
    def test_the_same_key_twice_gives_one_note(self):
        # W-3's lost answer: the server saved CN/2026-27/5, the form said "Credit note not saved", and Confirm & Save
        # again made CN/2026-27/6.
        first = self.note(intent_key=KEY)
        assert first.status_code == 201, first.data
        logged = AuditLog.objects.count()
        self.assert_already_booked(self.note(intent_key=KEY), first.data, self.words())
        assert CreditNote.objects.count() == 1
        assert AuditLog.objects.count() == logged

    def test_the_same_key_with_other_content_is_still_one_note(self):
        first = self.note(intent_key=KEY).data
        for extra in ({"back": {self.ring: "1.000"}}, {"back": {self.necklace: "18.400"}}, {"note_number": "CN-9"},
                      {"day": "2026-11-22"}, {"lines": "not lines"}, {"invoice": "abc"}):
            self.assert_already_booked(self.note(intent_key=KEY, **extra), first, self.words())
        assert CreditNote.objects.count() == 1

    def test_the_keys_200_comes_before_more_than_billed_a_number_clash_and_a_month_filed(self):
        # A full return sent again would credit more than billed; its own number is taken; its month filed since.
        everything = {self.necklace: "18.400", self.ring: "5.200"}
        first = self.note(everything, intent_key=KEY).data
        self.assert_already_booked(self.note(everything, intent_key=KEY), first, self.words())
        self.assert_already_booked(self.note(everything, intent_key=KEY, note_number="CN/2026-27/1"), first,
                                   self.words())
        FiledPeriod.objects.create(business=self.firm, year=2026, month=11)
        self.assert_already_booked(self.note(everything, intent_key=KEY), first, self.words())
        assert CreditNote.objects.count() == 1

    def test_the_key_is_kept_and_another_key_for_other_pieces_is_another_note(self):
        first = self.note(intent_key=KEY)
        assert CreditNote.objects.get(pk=first.data["id"]).intent_key == KEY
        assert "intent_key" not in first.data  # a note's wire shape is as before
        assert self.note({self.ring: "1.000"}, intent_key=OTHER_KEY).status_code == 201
        assert CreditNote.objects.count() == 2

    def test_no_key_an_empty_key_and_null_are_todays_create(self):
        for back, extra in (({self.ring: "1.000"}, {}), ({self.ring: "1.500"}, {"intent_key": ""}),
                            ({self.necklace: "1.000"}, {"intent_key": None})):
            resp = self.note(back, **extra)
            assert resp.status_code == 201, (extra, resp.data)
        assert CreditNote.objects.count() == 3
        assert not CreditNote.objects.filter(intent_key__isnull=False).exists()

    def test_a_malformed_key_is_a_400_and_books_nothing(self):
        for key in MALFORMED:
            resp = self.note(intent_key=key)
            assert (resp.status_code, resp.data) == (400, malformed("credit note")), key
        assert not CreditNote.objects.exists()

    def test_a_key_whose_note_was_deleted_books_again(self):
        first = self.note(intent_key=KEY).data
        assert self.as_(self.admin).delete(f"{self.URL}{first['id']}/").status_code == 204
        again = self.note(intent_key=KEY)
        assert again.status_code == 201, again.data
        assert CreditNote.objects.get().intent_key == KEY

    def test_the_unique_rule_decides_two_at_once(self):
        # Both look-ups missed, before the bill's lock and after it: the insert meets the key, and the loser's
        # IntegrityError is the look-up and the 200.
        first = self.note({self.ring: "1.000"}, intent_key=KEY).data
        with first_looks_missed(2):
            self.assert_already_booked(self.note({self.ring: "2.000"}, intent_key=KEY), first, self.words())
        assert CreditNote.objects.count() == 1


class SameReturnTests(CreditNoteKeyTestCase):
    """W-3's two tabs: two keys, one return. A note on file for the same pieces of the bill is a 409 until the person
    records it anyway."""

    def refusal(self, first, number="CN/2026-27/1"):
        return {"error": "duplicate_credit_note",
                "detail": f"Credit note {number} of 21-11-2026 already credits these pieces of bill 535. If this is "
                          "another return of the same pieces, record it anyway.",
                "existing": {"id": first["id"], "note_number": number, "note_date": "2026-11-21"}}

    def test_the_same_return_from_two_tabs_is_a_409_naming_the_note_on_file(self):
        # CN/2026-27/3 and /4, Rs 979 each, on bill 535.
        first = self.note(intent_key=KEY).data
        for extra in ({"intent_key": OTHER_KEY}, {}, {"intent_key": OTHER_KEY, "day": "2026-11-25"},
                      {"intent_key": OTHER_KEY, "note_number": "CN-77"}):
            resp = self.note(**extra)
            assert (resp.status_code, resp.data) == (409, self.refusal(first)), (extra, resp.data)
        assert CreditNote.objects.count() == 1

    def test_the_same_set_in_another_order_or_split_is_the_same_return(self):
        first = self.note({self.necklace: "2.000", self.ring: "1.000"}, intent_key=KEY).data
        swapped = self.note({self.ring: "1.000", self.necklace: "2.000"}, intent_key=OTHER_KEY)
        assert (swapped.status_code, swapped.data) == (409, self.refusal(first))
        split = self.client.post(self.URL, {"invoice": self.sale, "note_date": "2026-11-21", "lines": [
            {"source_line_id": self.ring, "quantity": "0.500"}, {"source_line_id": self.necklace, "quantity": "2"},
            {"source_line_id": self.ring, "quantity": "0.500"}]}, format="json")
        assert (split.status_code, split.data) == (409, self.refusal(first))
        assert CreditNote.objects.count() == 1

    def test_record_it_anyway_books_another_note(self):
        first = self.note({self.ring: "1.000"}, intent_key=KEY).data
        for n, flag in enumerate((True, "true", "1")):
            resp = self.note({self.ring: "1.000"}, intent_key=f"tab-{n}-key-0001", override_warnings=flag)
            assert resp.status_code == 201, (flag, resp.data)
        for flag in (False, "false", "0", ""):
            resp = self.note({self.ring: "1.000"}, intent_key=OTHER_KEY, override_warnings=flag)
            assert resp.status_code == 409, (flag, resp.data)
        assert CreditNote.objects.count() == 4
        # "Record it anyway" sent again after a lost answer is its own note, already booked.
        again = self.note({self.ring: "1.000"}, intent_key="tab-0-key-0001", override_warnings=True)
        assert (again.status_code, again.data["already_booked"]) == (200, True)
        assert first["id"] != again.data["id"]
        assert CreditNote.objects.count() == 4

    def test_a_full_return_from_two_tabs_is_the_409_and_more_than_billed_still_applies_after_it(self):
        everything = {self.necklace: "18.400", self.ring: "5.200"}
        first = self.note(everything, intent_key=KEY).data
        resp = self.note(everything, intent_key=OTHER_KEY)
        assert (resp.status_code, resp.data) == (409, self.refusal(first))
        anyway = self.note(everything, intent_key=OTHER_KEY, override_warnings=True)
        assert anyway.status_code == 400, anyway.data
        assert "can come back" in anyway.data["lines"]
        assert CreditNote.objects.count() == 1

    def test_another_return_of_other_pieces_or_quantities_books(self):
        assert self.note({self.ring: "2.600"}, intent_key=KEY).status_code == 201
        for n, back in enumerate(({self.ring: "1.000"}, {self.necklace: "2.000"},
                                  {self.ring: "1.000", self.necklace: "2.000"})):
            resp = self.note(back, intent_key=f"other-return-{n}")
            assert resp.status_code == 201, (back, resp.data)
        assert CreditNote.objects.count() == 4

    def test_a_note_on_another_bill_is_no_twin(self):
        other = self.bill(number="536", lines=[piece("Gold ring 22K", "5.200")]).data
        assert self.note(intent_key=KEY).status_code == 201
        resp = self.client.post(self.URL, {"invoice": other["id"], "note_date": "2026-11-21", "lines": [
            {"source_line_id": other["line_items"][0]["id"], "quantity": "2.600"}], "intent_key": OTHER_KEY},
            format="json")
        assert resp.status_code == 201, resp.data

    def test_a_restores_body_brings_back_both_of_two_equal_returns(self):
        # The scoped review's RW-1: a ring of bill 535 back, another a week later, recorded anyway. A restore onto a
        # book without them posts each note as restoreBackup.ts's restoreCreditNotes does.
        backed_up = (("CN/2026-27/4", "2026-11-21"), ("CN/2026-27/5", "2026-11-28"))
        made = [self.note({self.ring: "1.000"}, day=day, note_number=number, override_warnings=n > 0)
                for n, (number, day) in enumerate(backed_up)]
        assert [r.status_code for r in made] == [201, 201], [r.data for r in made]

        def restore(**flag):
            CreditNote.objects.all().delete()
            return [self.client.post(self.URL, {"invoice": self.sale, "note_date": day, "note_number": number,
                                                "lines": [{"source_line_id": self.ring, "quantity": "1.000"}], **flag},
                                     format="json") for number, day in backed_up]

        # Its body before RW-1: the second, on file when the backup was taken, was refused and left out.
        before = restore()
        assert [(r.status_code, r.data.get("error")) for r in before] == [(201, None), (409, "duplicate_credit_note")]
        restored = restore(override_warnings=True)
        assert [r.status_code for r in restored] == [201, 201], [r.data for r in restored]
        # Both as they were made: their numbers, dates and money.
        on_file = [(number, str(day), total) for number, day, total in
                   CreditNote.objects.order_by("note_date").values_list("note_number", "note_date", "total_amount")]
        assert on_file == [(r.data["note_number"], r.data["note_date"], Decimal(r.data["total_amount"])) for r in made]


class CreditNoteClashWordsTests(CreditNoteKeyTestCase):
    """The credit note's number clash names the note on file (W-8's words, on the notes)."""

    def test_the_409_names_the_note_on_file_and_its_bill(self):
        assert self.note({self.ring: "1.000"}, note_number="CN-7").status_code == 201
        other = self.bill(number="536", lines=[piece("Gold ring 22K", "5.200")]).data
        for invoice, line in ((self.sale, self.ring), (other["id"], other["line_items"][0]["id"])):
            resp = self.client.post(self.URL, {"invoice": invoice, "note_date": "2027-02-01", "note_number": "CN-7",
                                               "lines": [{"source_line_id": line, "quantity": "2.000"}]},
                                    format="json")
            assert resp.status_code == 409, resp.data
            assert resp.data == {"error": "duplicate_credit_note_number",
                                 "detail": "A credit note with this number already exists for this firm in the same "
                                           "financial year: credit note CN-7 of 21-11-2026 on bill 535 for Mehta "
                                           "Jewels."}


# ── Drafts ─────────────────────────────────────────────────────────────────


class DraftKeyTests(KeyTestCase):
    URL = "/api/bill-drafts/"
    WORDS = "Already saved: this is the draft for Anita Sharma. Nothing was saved twice."

    def body(self, **extra):
        return {"business": self.firm.id, "customer": self.buyer.id, "label": "Anita Sharma", "invoice_number": "214",
                "invoice_date": "2026-11-16", "total": "76220", "data": {"items": [piece()]}, **extra}

    def post(self, **extra):
        return self.client.post(self.URL, self.body(**extra), format="json")

    def test_the_same_key_twice_gives_one_draft(self):
        # W-9: Save draft, "Draft not saved (502)", Save draft again: drafts 4 and 5.
        first = self.post(intent_key=KEY)
        assert first.status_code == 201, first.data
        logged = AuditLog.objects.count()
        self.assert_already_booked(self.post(intent_key=KEY), first.data, self.WORDS)
        assert BillDraft.objects.count() == 1
        assert AuditLog.objects.count() == logged

    def test_the_same_key_with_other_content_is_still_one_draft(self):
        first = self.post(intent_key=KEY).data
        for extra in ({"label": "Mehta Jewels"}, {"data": {"items": []}}, {"total": "1"}, {"invoice_number": "215"},
                      {"data": "not a form"}):
            self.assert_already_booked(self.post(intent_key=KEY, **extra), first, self.WORDS)
        assert BillDraft.objects.count() == 1

    def test_a_draft_with_no_party_yet_is_this_draft(self):
        first = self.post(intent_key=KEY, label="", customer=None).data
        self.assert_already_booked(self.post(intent_key=KEY), first,
                                   "Already saved: this draft. Nothing was saved twice.")

    def test_a_draft_made_with_no_key_gets_one(self):
        # Every draft has a key to pass on to the bill made from it (contract §4).
        made = [self.post(**extra) for extra in ({}, {"intent_key": ""}, {"intent_key": None})]
        assert [r.status_code for r in made] == [201] * 3, [r.data for r in made]
        keys = [r.data["intent_key"] for r in made]
        assert all(UUID4.fullmatch(key) for key in keys), keys
        assert len(set(keys)) == 3
        assert sorted(BillDraft.objects.values_list("intent_key", flat=True)) == sorted(keys)
        self.assert_already_booked(self.post(intent_key=keys[0]), made[0].data, self.WORDS)
        assert BillDraft.objects.count() == 3

    def test_the_key_is_in_the_list_and_the_detail_and_no_save_changes_it(self):
        made = self.post(intent_key=KEY).data
        assert made["intent_key"] == KEY
        assert [d["intent_key"] for d in self.client.get(self.URL).data] == [KEY]
        assert self.client.get(f"{self.URL}{made['id']}/").data["intent_key"] == KEY
        patched = self.client.patch(f"{self.URL}{made['id']}/", {"label": "A", "version": 1, "intent_key": OTHER_KEY},
                                    format="json")
        assert (patched.status_code, patched.data["intent_key"]) == (200, KEY), patched.data
        put = self.client.put(f"{self.URL}{made['id']}/", self.body(version=2, intent_key=OTHER_KEY), format="json")
        assert (put.status_code, put.data["intent_key"]) == (200, KEY), put.data
        assert BillDraft.objects.get().intent_key == KEY

    def test_a_malformed_key_is_a_400_and_books_nothing(self):
        for key in MALFORMED:
            resp = self.post(intent_key=key)
            assert (resp.status_code, resp.data) == (400, malformed("draft")), key
        assert not BillDraft.objects.exists()

    def test_a_key_whose_draft_was_billed_books_again(self):
        made = self.post(intent_key=KEY).data
        assert self.bill(draft_id=made["id"]).status_code == 201
        again = self.post(intent_key=KEY)
        assert again.status_code == 201, again.data
        assert again.data["id"] != made["id"]
        assert BillDraft.objects.get().intent_key == KEY

    def test_the_unique_rule_decides_two_at_once(self):
        first = self.post(intent_key=KEY).data
        with first_looks_missed(1):
            self.assert_already_booked(self.post(intent_key=KEY, label="Mehta Jewels"), first, self.WORDS)
        assert BillDraft.objects.count() == 1

    # The scoped review's RW-7: a bill booked under the form's key, its answer lost, then Save draft from that form
    # kept a draft under the key, stale from the start, and its "Save as a new draft" booked the sale again (RW-3).
    # The draft's create now names the bill and keeps nothing.

    def refusal(self, bill):
        return {"error": "already_billed",
                "detail": "Already saved: this is bill 212 of 19-11-2026 for Mehta Jewels. The draft wasn't kept.",
                "bill": {"id": bill["id"], "invoice_number": "212", "invoice_date": "2026-11-19",
                         "party": "Mehta Jewels", "customer": self.buyer.id, "total_amount": "76220.00"}}

    def test_a_key_a_bill_is_booked_under_is_a_409_naming_the_bill(self):
        bill = self.bill(intent_key=KEY)
        assert bill.status_code == 201, bill.data
        logged = AuditLog.objects.count()
        # As sent, with other content, and with a form the draft's own checks would refuse.
        for extra in ({}, {"label": "Sona Ornaments", "invoice_number": "215"}, {"data": "not a form"}):
            resp = self.post(intent_key=KEY, **extra)
            assert (resp.status_code, resp.data) == (409, self.refusal(bill.data)), (extra, resp.data)
        assert not BillDraft.objects.exists()
        assert AuditLog.objects.count() == logged

    def test_a_draft_billed_under_its_own_key_is_not_kept_again(self):
        # RW-3's way once its page sends the gone draft's key: the bill made from the draft carries that key.
        made = self.post(intent_key=KEY).data
        bill = self.bill(intent_key=KEY, draft_id=made["id"])
        assert bill.status_code == 201, bill.data
        resp = self.post(intent_key=KEY)
        assert (resp.status_code, resp.data) == (409, self.refusal(bill.data))
        assert not BillDraft.objects.exists()

    def test_a_key_no_bill_is_booked_under_saves_as_today(self):
        # Bills on file under another key and under none: neither is this draft's.
        assert self.bill(intent_key=OTHER_KEY).status_code == 201
        assert self.bill(number="213").status_code == 201
        for extra in ({"intent_key": KEY}, {}, {"intent_key": ""}, {"intent_key": None}):
            resp = self.post(**extra)
            assert resp.status_code == 201, (extra, resp.data)
        assert BillDraft.objects.count() == 4
        assert BillDraft.objects.filter(intent_key=KEY).exists()

    def test_a_bill_under_the_key_is_asked_first_and_takes_a_draft_left_under_it(self):
        # The re-walk's RW-4: the bill made under the key took the draft saved under it, and Save draft sent again is
        # that bill's 409. A draft of its sale a race left under it (a Save draft and a Create at once) goes then.
        self.post(intent_key=KEY, invoice_date="2026-11-19")
        bill = self.bill(intent_key=KEY)
        assert bill.status_code == 201, bill.data
        assert not BillDraft.objects.exists()
        BillDraft.objects.create(business=self.firm, customer=self.buyer, label="Anita Sharma", data={},
                                 invoice_date="2026-11-19", total=Decimal("76220"), intent_key=KEY)
        again = self.post(intent_key=KEY)
        assert (again.status_code, again.data) == (409, self.refusal(bill.data)), again.data
        assert not BillDraft.objects.exists()

    def test_a_draft_left_under_the_key_goes_at_the_409_whatever_it_holds(self):
        # The root fix's D3: one key is one intent, so a draft under a bill's key is that bill's, whatever it holds
        # (the narrowing of FV-1 went with the guess).
        bill = self.bill(intent_key=KEY)
        BillDraft.objects.create(business=self.firm, customer=self.other, label="Sona Ornaments", data={},
                                 invoice_date="2026-11-18", total=Decimal("12360"), intent_key=KEY)
        again = self.post(intent_key=KEY, customer=self.other.id, label="Sona Ornaments")
        assert (again.status_code, again.data) == (409, self.refusal(bill.data)), again.data
        assert not BillDraft.objects.exists()

    def test_drafts_are_found_by_their_key(self):
        # The root fix's P5 (DR-13): a device copy whose Save draft went unanswered is looked up among the drafts.
        made = self.post(intent_key=KEY).data
        self.post(intent_key=OTHER_KEY)
        assert [d["id"] for d in self.client.get(self.URL, {"intent_key": KEY}).data] == [made["id"]]
        assert self.client.get(self.URL, {"intent_key": "no such key"}).data == []
        assert self.client.get(self.URL, {"intent_key": "9b7e1c2d-0000-4e8b-8c3d-5f6a7b8c9d01"}).data == []
        assert self.as_(self.viewer).get(self.URL, {"intent_key": KEY}).status_code == 403


# ── The bill's key beside its draft and its challan pieces (POST invoices/) ─


class OneKeyRuleTests(SimpleTestCase):
    def test_the_bills_and_the_documents_creates_share_one_key_rule(self):
        # The move onto PR 2 left two copies of the key's shape, views.py's and this file's: one rule now, so the
        # bill's create and the draft or note it comes from can't come to read one key two ways.
        root = Path(documents.__file__).parents[1]
        defined = sorted(str(path.relative_to(root)) for path in root.rglob("*.py")
                         if "tests" not in path.relative_to(root).parts
                         and re.search(r"^INTENT_KEY\s*=", path.read_text(), re.MULTILINE))
        assert defined == ["api/documents.py"], defined
        assert api_views.INTENT_KEY is documents.INTENT_KEY


@contextlib.contextmanager
def first_bill_look_missed():
    """The bill's key's first look-up finds nothing, as for the second of two sends at once: its insert meets the
    first's key, and the store's unique rule decides."""
    real, calls = api_views._bill_for_key, []

    def lookup(key):
        calls.append(key)
        return None if len(calls) == 1 else real(key)

    with mock.patch.object(api_views, "_bill_for_key", lookup):
        yield


class BillKeyBesideItsSourcesTests(DocumentsTestCase):
    """PR 2's key is asked before the bill's draft is used or its challan pieces billed (consume_for_bill, after the
    insert): a create sent again with its key is the bill on file, not draft_gone or challan_piece_taken. A lost
    answer sends it again; so does the same draft open in two tabs, which share the draft's key (contract §4)."""

    WORDS = "Already saved: this is bill 212 of 19-11-2026 for Mehta Jewels. Nothing was saved twice."

    def assert_already_booked(self, resp, first):
        """The 200 of §1.3: the bill on file as its GET gives it, what is filed against it included (its challans)."""
        assert resp.status_code == 200, resp.data
        assert (resp.data["already_booked"], resp.data["id"], resp.data["detail"]) == (True, first["id"], self.WORDS)
        on_file = self.client.get(f"/api/invoices/{first['id']}/").data
        assert {k: v for k, v in resp.data.items() if k not in ("already_booked", "detail")} == on_file
        assert Invoice.objects.count() == 1

    def draft(self, **extra):
        made = self.client.post("/api/bill-drafts/", {
            "business": self.firm.id, "customer": self.buyer.id, "label": "Mehta Jewels", "invoice_number": "212",
            "invoice_date": "2026-11-19", "data": {"items": [piece()]}, **extra}, format="json")
        assert made.status_code == 201, made.data
        return made.data

    def test_a_bill_from_a_draft_sent_again_with_its_key_is_the_bill_on_file(self):
        made = self.draft(intent_key=KEY)
        first = self.bill(intent_key=KEY, draft_id=made["id"])
        assert first.status_code == 201, first.data
        assert not BillDraft.objects.exists()
        # A lost answer sent again; a restored device copy, given the next number.
        for extra in ({}, {"number": "213"}):
            self.assert_already_booked(self.bill(intent_key=KEY, draft_id=made["id"], **extra), first.data)

    def test_one_draft_open_in_two_tabs_is_one_bill(self):
        made = self.draft()  # no key from the page: the draft made its own
        tabs = [self.as_(user).get(f"/api/bill-drafts/{made['id']}/").data for user in (self.editor, self.admin)]
        assert tabs[0]["intent_key"] == tabs[1]["intent_key"] == made["intent_key"]
        first = self.bill(intent_key=tabs[0]["intent_key"], draft_id=tabs[0]["id"])
        assert first.status_code == 201, first.data
        second = self.bill(client=self.as_(self.admin), intent_key=tabs[1]["intent_key"], draft_id=tabs[1]["id"])
        self.assert_already_booked(second, first.data)
        assert Invoice.objects.get().intent_key == made["intent_key"]

    def billed_pieces(self):
        return sorted(DeliveryChallanLine.objects.values_list("id", "invoice_id", "quantity", "returned_on"))

    def test_a_bill_for_challan_pieces_sent_again_with_its_key_is_the_bill_on_file(self):
        chain, bangles = (line["id"] for line in self.challan()["lines"])
        body = {"lines": [piece(), piece("Gold bangles 22K", "10.400")],
                "challan_lines": [{"id": chain}, {"id": bangles, "quantity": "10.400"}]}
        first = self.bill(intent_key=KEY, **body)
        assert first.status_code == 201, first.data
        billed = self.billed_pieces()
        assert [invoice for _, invoice, _, _ in billed].count(first.data["id"]) == 2 and len(billed) == 3
        for extra in ({}, {"number": "213"}):
            self.assert_already_booked(self.bill(intent_key=KEY, **body, **extra), first.data)
        # Billed once: no second split of the bangles, and each piece the first bill's.
        assert self.billed_pieces() == billed

    def test_the_unique_rule_decides_before_the_draft_or_the_pieces(self):
        # The second of two at once missed the first's bill at the key's look-up: its insert meets the key, which
        # comes before its draft or pieces are asked, so it is the bill on file too.
        made = self.draft(intent_key=KEY)
        first = self.bill(intent_key=KEY, draft_id=made["id"])
        with first_bill_look_missed():
            self.assert_already_booked(self.bill(intent_key=KEY, number="213", draft_id=made["id"]), first.data)
        Invoice.objects.all().delete()
        chain = self.challan()["lines"][0]["id"]
        first = self.bill(intent_key=KEY, challan_lines=[{"id": chain}])
        assert first.status_code == 201, first.data
        with first_bill_look_missed():
            self.assert_already_booked(self.bill(intent_key=KEY, number="213", challan_lines=[{"id": chain}]),
                                       first.data)
        assert DeliveryChallanLine.objects.get(pk=chain).invoice_id == first.data["id"]



class BillTakesItsDraftTests(DocumentsTestCase):
    """A bill made under a key takes the draft saved under it (the re-walk's RW-4): Save draft's answer was lost, so the
    form never knew the draft's id, and Create sent none. The draft stayed in Drafts, and billing it later opened the
    bill already made with "a change made since"; a sale typed into it was booked nowhere."""

    def draft(self, **extra):
        # The sale `bill()` books: Mehta Jewels, 19-11-2026, Rs 76,220.
        made = self.client.post("/api/bill-drafts/", {
            "business": self.firm.id, "customer": self.buyer.id, "label": "Mehta Jewels", "invoice_number": "",
            "invoice_date": "2026-11-19", "total": "76220", "data": {"items": [piece()]}, **extra}, format="json")
        assert made.status_code == 201, made.data
        return made.data

    def left(self, **extra):
        """A draft a race left under the key, as the server holds it: the sale `bill()` books, unless told."""
        return BillDraft.objects.create(**{"business": self.firm, "customer": self.buyer, "label": "Mehta Jewels",
                                           "invoice_date": "2026-11-19", "total": Decimal("76220"),
                                           "data": {"items": [piece()]}, "intent_key": KEY, **extra})

    def test_a_bill_under_a_drafts_key_takes_the_draft_with_it(self):
        # Save draft (its answer lost), then Create Invoice: the bill is sent with the key, and no draft_id.
        self.draft(intent_key=KEY)
        other = self.draft(intent_key=OTHER_KEY)
        made = self.bill(intent_key=KEY)
        assert made.status_code == 201, made.data
        assert list(BillDraft.objects.values_list("id", flat=True)) == [other["id"]]
        assert [d["id"] for d in self.client.get("/api/bill-drafts/").data] == [other["id"]]

    def test_with_its_draft_id_too_both_go(self):
        # A bill finished from one draft, under the key of another draft of the same sale (a Save as a new draft
        # whose answer was lost): the draft it was sent and the draft under its key.
        opened = self.draft(intent_key=OTHER_KEY)
        self.draft(intent_key=KEY)
        made = self.bill(intent_key=KEY, draft_id=opened["id"])
        assert made.status_code == 201, made.data
        assert not BillDraft.objects.exists()

    def test_a_draft_left_under_a_billed_key_goes_at_the_next_send(self):
        # A draft left by a race the server can't see (a Save draft and a Create of one key at once), or from before:
        # billing it is answered with the bill on file, and the draft goes with that answer.
        first = self.bill(intent_key=KEY)
        assert first.status_code == 201, first.data
        left = self.left()
        again = self.bill(intent_key=KEY, number="213", draft_id=left.id)
        assert (again.status_code, again.data["already_booked"], again.data["id"]) == (200, True, first.data["id"])
        assert not BillDraft.objects.exists()
        assert Invoice.objects.count() == 1

    def test_the_unique_rules_answer_takes_it_too(self):
        # The second of two sends at once missed the first's bill at the look-up; its insert met the key.
        first = self.bill(intent_key=KEY)
        self.left(data={})
        with first_bill_look_missed():
            again = self.bill(intent_key=KEY, number="213")
        assert (again.status_code, again.data["id"]) == (200, first.data["id"]), again.data
        assert not BillDraft.objects.exists()

    def test_a_bill_takes_the_draft_under_its_key_whatever_it_holds(self):
        # The check's CK-A4 (and CK-B1's row 24): Save draft's answer lost, the rate corrected, Create. The draft held
        # the old rate; the narrowing to "that bill's sale" kept it, and it was billed again. Now it goes with the bill.
        self.draft(intent_key=KEY, total="76000", data={"items": [piece(rate="7378")]})
        made = self.bill(intent_key=KEY)
        assert made.status_code == 201, made.data
        assert not BillDraft.objects.exists()
        assert AuditLog.objects.filter(entity="bill_draft", action="deleted").count() == 1

    def test_a_draft_saved_since_by_someone_turns_the_create_into_draft_changed(self):
        # The design review's DR-5: the owner's Save draft lost (version 1); a colleague opens it from Drafts and saves
        # 31 g (version 2); the owner's Create, which doesn't name the draft, would have deleted the colleague's save.
        left = self.draft(intent_key=KEY)
        saved = self.as_(self.admin).patch(f"/api/bill-drafts/{left['id']}/", {"total": "78442", "version": 1},
                                           format="json")
        assert saved.status_code == 200, saved.data
        refused = self.bill(intent_key=KEY)
        assert (refused.status_code, refused.data["error"]) == (409, "draft_changed"), refused.data
        assert refused.data["detail"].startswith("boss saved this draft at")
        assert refused.data["detail"].endswith(", after this bill's own Save draft.")
        assert refused.data["draft"] | {"updated_at": None} == {
            "id": left["id"], "version": 2, "label": "Mehta Jewels", "customer": self.buyer.id,
            "invoice_date": "2026-11-19", "total": "78442.00", "updated_by_name": "boss", "updated_at": None}
        assert not Invoice.objects.exists()
        assert BillDraft.objects.get().version == 2
        # "Create mine" names it, at the version it was shown: one bill, the draft gone.
        mine = self.bill(intent_key=KEY, draft_id=left["id"], draft_version=2)
        assert mine.status_code == 201, mine.data
        assert not BillDraft.objects.exists()

    def test_a_bill_from_a_draft_checks_the_version_it_was_opened_at(self):
        # The root fix's S3: a draft open in two tabs; B saves a correction (version 2); A Creates the version it
        # opened. The older one was billed and B's save went without a word.
        opened = self.draft(intent_key=KEY)
        assert self.as_(self.admin).patch(f"/api/bill-drafts/{opened['id']}/", {"total": "78442", "version": 1},
                                          format="json").status_code == 200
        stale = self.bill(intent_key=KEY, draft_id=opened["id"], draft_version=1)
        assert (stale.status_code, stale.data["error"], stale.data["version"]) == (409, "draft_changed", 2)
        assert not Invoice.objects.exists() and BillDraft.objects.exists()
        # A tab from before the deploy sends no version: as before.
        made = self.bill(intent_key=KEY, draft_id=opened["id"])
        assert made.status_code == 201, made.data
        assert not BillDraft.objects.exists()

    def test_a_create_that_sent_no_draft_under_its_key_isnt_given_one(self):
        # CHECK-2's fixes, 10.3: two forms meet on a derived key (Save as a new bill from one draft, in two places);
        # one Save drafts it (version 1), the other Creates. Its page says it sent no Save draft under the key, so that
        # draft isn't its own lost one (W-9): it isn't taken with the bill, it is named (S5) and nothing is booked.
        theirs = self.draft(intent_key=KEY)
        refused = self.bill(intent_key=KEY, draft_own=False)
        assert (refused.status_code, refused.data["error"], refused.data["version"]) == (409, "draft_changed", 1), refused.data
        assert "saved a draft under this bill's save key at" in refused.data["detail"], refused.data["detail"]
        assert refused.data["draft"]["id"] == theirs["id"]
        assert not Invoice.objects.exists() and BillDraft.objects.get().version == 1
        # "Create mine" names it at that version: one bill, the draft gone with it.
        mine = self.bill(intent_key=KEY, draft_id=theirs["id"], draft_version=1, draft_own=False)
        assert mine.status_code == 201, mine.data
        assert not BillDraft.objects.exists()

    def test_a_create_that_may_have_sent_the_draft_takes_it_as_before(self):
        # Its own Save draft unanswered (W-9), or a page from before the field: version 1 goes with the bill.
        self.draft(intent_key=KEY)
        made = self.bill(intent_key=KEY, draft_own=True)
        assert made.status_code == 201, made.data
        assert not BillDraft.objects.exists()

    def test_each_removal_is_in_the_audit_log(self):
        # The page's own Delete writes "deleted"; the server's removal under the key does too (FV-1).
        left = self.draft(intent_key=KEY)
        made = self.bill(intent_key=KEY)
        assert made.status_code == 201, made.data
        row = AuditLog.objects.get(entity="bill_draft", action="deleted", entity_id=left["id"])
        assert (row.user, row.entity_name) == (self.editor, f"Draft {left['id']}: Mehta Jewels")
        assert row.details == f"Deleted bill_draft: Draft {left['id']}: Mehta Jewels: it is bill 212, saved under its key"
        assert row.snapshot["intent_key"] == KEY and row.snapshot["total"] == "76220.000"

    def test_the_draft_a_bill_is_made_from_is_in_the_audit_log_too(self):
        # CHECK-2's review, FC-12: "Create mine" names another place's draft and the bill takes it; its typing went
        # with no row to undo it from, where a draft taken under the key had one (FV-1).
        made_from = self.draft(intent_key=KEY)
        made = self.bill(intent_key=KEY, draft_id=made_from["id"], draft_version=1)
        assert made.status_code == 201, made.data
        row = AuditLog.objects.get(entity="bill_draft", action="deleted", entity_id=made_from["id"])
        assert (row.user, row.entity_name) == (self.editor, f"Draft {made_from['id']}: Mehta Jewels")
        assert row.details == f"Deleted bill_draft: Draft {made_from['id']}: Mehta Jewels: it is bill 212, made from it"
        assert row.snapshot["intent_key"] == KEY and row.snapshot["total"] == "76220.000"

    def test_a_bill_with_no_key_or_another_key_leaves_the_drafts(self):
        self.draft(intent_key=KEY)
        for number, extra in (("212", {}), ("213", {"intent_key": ""}), ("214", {"intent_key": OTHER_KEY})):
            made = self.bill(number=number, **extra)
            assert made.status_code == 201, made.data
        assert list(BillDraft.objects.values_list("intent_key", flat=True)) == [KEY]

    def test_a_refused_bill_leaves_the_draft(self):
        # Nothing booked, nothing taken: a bill refused (its number another bill's) under the draft's key.
        self.bill(number="212")
        self.draft(intent_key=KEY)
        refused = self.bill(number="212", intent_key=KEY)
        assert refused.status_code == 409, refused.data
        assert list(BillDraft.objects.values_list("intent_key", flat=True)) == [KEY]


# ── At once, on Postgres ───────────────────────────────────────────────────


def _held(real, barrier):
    """`real`, then a wait for the other request to get as far: both are past the key's first look-up."""

    def wrapper(*args, **kwargs):
        found = real(*args, **kwargs)
        with contextlib.suppress(threading.BrokenBarrierError):
            barrier.wait(timeout=3)
        return found

    return wrapper


@skipUnless(connection.vendor == "postgresql", "two requests at once need a database that runs them at once")
class AtOnceTests(DocumentsSetup, TransactionTestCase):
    """Two sends at once, both held past the key's first look-up (at a check each makes after it), so what decides
    is the store's unique rule, or a credit note's lock on its bill: one record, and never a 500."""

    def at_once(self, url, bodies, owner, name, static=False):
        barrier, answers = threading.Barrier(2), []

        def go(body):
            try:
                answers.append(self.as_(self.editor).post(url, body, format="json"))
            finally:
                connection.close()

        held = _held(getattr(owner, name), barrier)
        with mock.patch.object(owner, name, staticmethod(held) if static else held):
            threads = [threading.Thread(target=go, args=(body,)) for body in bodies]
            for t in threads:
                t.start()
            for t in threads:
                t.join(60)
        return sorted(answers, key=lambda r: r.status_code)

    def test_a_challan_sent_twice_at_once_is_one_challan(self):
        for numbers in (("DC/2026-27/14", "DC/2026-27/14"), ("DC/2026-27/21", "DC/2026-27/22")):
            DeliveryChallan.objects.all().delete()
            bodies = [{"business": self.firm.id, "customer": self.buyer.id, "challan_number": n,
                       "challan_date": "2026-11-18", "lines": [piece()], "intent_key": KEY} for n in numbers]
            answers = self.at_once("/api/delivery-challans/", bodies, ChallanHeaderSerializer, "validate_challan_number")
            assert [r.status_code for r in answers] == [200, 201], [r.data for r in answers]
            assert answers[0].data["id"] == answers[1].data["id"]
            assert DeliveryChallan.objects.count() == 1

    def test_a_draft_sent_twice_at_once_is_one_draft(self):
        body = {"business": self.firm.id, "label": "Anita Sharma", "data": {"items": [piece()]}, "intent_key": KEY}
        answers = self.at_once("/api/bill-drafts/", [body, body], BillDraftSerializer, "validate_data")
        assert [r.status_code for r in answers] == [200, 201], [r.data for r in answers]
        assert BillDraft.objects.count() == 1

    def sale(self):
        made = self.bill(number="535", lines=[piece("Gold ring 22K", "5.200")])
        assert made.status_code == 201, made.data
        return made.data["id"], made.data["line_items"][0]["id"]

    def test_a_note_sent_twice_at_once_is_one_note(self):
        sale, ring = self.sale()
        body = {"invoice": sale, "note_date": "2026-11-21", "intent_key": KEY,
                "lines": [{"source_line_id": ring, "quantity": "2.600"}]}
        answers = self.at_once("/api/credit-notes/", [body, body], CreditNoteViewSet, "_wanted", static=True)
        assert [r.status_code for r in answers] == [200, 201], [r.data for r in answers]
        assert answers[0].data["already_booked"] is True
        assert CreditNote.objects.count() == 1

    def test_one_return_from_two_tabs_at_once_is_one_note_and_a_409(self):
        sale, ring = self.sale()
        bodies = [{"invoice": sale, "note_date": "2026-11-21", "intent_key": key,
                   "lines": [{"source_line_id": ring, "quantity": "2.600"}]} for key in (KEY, OTHER_KEY)]
        answers = self.at_once("/api/credit-notes/", bodies, CreditNoteViewSet, "_wanted", static=True)
        assert [r.status_code for r in answers] == [201, 409], [r.data for r in answers]
        assert answers[1].data["error"] == "duplicate_credit_note"
        assert answers[1].data["existing"]["id"] == answers[0].data["id"]
        assert CreditNote.objects.count() == 1

    def test_a_save_draft_and_a_create_of_one_key_at_once_end_as_one_bill(self):
        # The root fix's S2, RW-4's known race: Save draft looks for a bill under the key (none yet), and a Create of
        # the key books its bill and takes the drafts under it before that draft is written. Under one lock per key
        # they go one after the other. The Save draft is held after its look, until the Create has taken the drafts
        # (or 3 s, when the lock keeps the Create waiting).
        inside, took = threading.Event(), threading.Event()
        real_booked, real_drop = documents._booked, documents.drop_drafts_under

        def held_booked(*args, **kwargs):
            inside.set()
            took.wait(timeout=3)
            return real_booked(*args, **kwargs)

        def dropping(*args, **kwargs):
            real_drop(*args, **kwargs)
            took.set()

        answers = {}

        def send(name, url, body):
            try:
                answers[name] = self.as_(self.editor).post(url, body, format="json")
            finally:
                connection.close()

        draft = {"business": self.firm.id, "customer": self.buyer.id, "label": "Mehta Jewels", "invoice_date": "2026-11-19",
                 "total": "76220", "data": {"items": [piece()]}, "intent_key": KEY}
        bill = {"business": self.firm.id, "customer": self.buyer.id, "invoice_number": "212", "invoice_date": "2026-11-19",
                "type_of_invoice": "outward", "line_items": [piece()], "intent_key": KEY}
        with mock.patch.object(documents, "_booked", held_booked), mock.patch.object(documents, "drop_drafts_under", dropping):
            first = threading.Thread(target=send, args=("draft", "/api/bill-drafts/", draft))
            first.start()
            assert inside.wait(timeout=10)
            second = threading.Thread(target=send, args=("bill", "/api/invoices/", bill))
            second.start()
            for t in (first, second):
                t.join(60)
        assert answers["bill"].status_code == 201, answers["bill"].data
        assert answers["draft"].status_code == 201, answers["draft"].data
        assert Invoice.objects.count() == 1
        assert not BillDraft.objects.exists()

    def test_a_create_holding_the_key_makes_a_save_draft_of_it_wait_and_see_the_bill(self):
        # The other order: the Create holds the key's lock while it takes the drafts; the Save draft waits, then sees
        # the bill and is its 409. Without the lock it was "Draft saved", and the draft went with the bill unseen.
        inside = threading.Event()
        real_drop = documents.drop_drafts_under

        def held_drop(*args, **kwargs):
            inside.set()
            threading.Event().wait(timeout=1.5)
            return real_drop(*args, **kwargs)

        answers = {}

        def send(name, url, body):
            try:
                answers[name] = self.as_(self.editor).post(url, body, format="json")
            finally:
                connection.close()

        bill = {"business": self.firm.id, "customer": self.buyer.id, "invoice_number": "212", "invoice_date": "2026-11-19",
                "type_of_invoice": "outward", "line_items": [piece()], "intent_key": KEY}
        draft = {"business": self.firm.id, "customer": self.buyer.id, "label": "Mehta Jewels", "data": {"items": [piece()]},
                 "intent_key": KEY}
        with mock.patch.object(documents, "drop_drafts_under", held_drop):
            first = threading.Thread(target=send, args=("bill", "/api/invoices/", bill))
            first.start()
            assert inside.wait(timeout=10)
            second = threading.Thread(target=send, args=("draft", "/api/bill-drafts/", draft))
            second.start()
            for t in (first, second):
                t.join(60)
        assert answers["bill"].status_code == 201, answers["bill"].data
        assert (answers["draft"].status_code, answers["draft"].data["error"]) == (409, "already_billed"), answers["draft"].data
        assert not BillDraft.objects.exists()

    def test_a_bill_from_one_draft_sent_twice_at_once_is_one_bill(self):
        # Both held past the bill's key's first look-up: the second's insert waits on the first's key, never on the
        # draft, so it is already_booked, not draft_gone. With the next number too (a restored device copy), where
        # only the key's unique rule can stop it before the draft.
        for numbers in (("212", "213"), ("212", "212")):
            Invoice.objects.all().delete()
            draft = self.as_(self.editor).post("/api/bill-drafts/", {
                "business": self.firm.id, "customer": self.buyer.id, "label": "Mehta Jewels",
                "data": {"items": [piece()]}}, format="json").data
            bodies = [{"business": self.firm.id, "customer": self.buyer.id, "invoice_number": n,
                       "invoice_date": "2026-11-19", "type_of_invoice": "outward", "line_items": [piece()],
                       "intent_key": draft["intent_key"], "draft_id": draft["id"]} for n in numbers]
            answers = self.at_once("/api/invoices/", bodies, api_views, "_bill_for_key")
            assert [r.status_code for r in answers] == [200, 201], [r.data for r in answers]
            assert answers[0].data["already_booked"] is True
            assert answers[0].data["id"] == answers[1].data["id"]
            assert Invoice.objects.count() == 1
            assert not BillDraft.objects.exists()

    def test_a_bill_for_challan_pieces_sent_twice_at_once_bills_them_once(self):
        for numbers in (("212", "213"), ("212", "212")):
            Invoice.objects.all().delete()
            DeliveryChallan.objects.all().delete()
            chain, bangles = (line["id"] for line in self.challan()["lines"])
            bodies = [{"business": self.firm.id, "customer": self.buyer.id, "invoice_number": n,
                       "invoice_date": "2026-11-19", "type_of_invoice": "outward", "intent_key": KEY,
                       "line_items": [piece(), piece("Gold bangles 22K", "10.400")],
                       "challan_lines": [{"id": chain}, {"id": bangles, "quantity": "10.400"}]} for n in numbers]
            answers = self.at_once("/api/invoices/", bodies, api_views, "_bill_for_key")
            assert [r.status_code for r in answers] == [200, 201], [r.data for r in answers]
            assert answers[0].data["already_booked"] is True
            bill = answers[1].data["id"]
            assert answers[0].data["id"] == bill and Invoice.objects.count() == 1
            # The chain and 10.400 of the bangles billed by the one bill; the rest of the bangles split off once.
            pieces = list(DeliveryChallanLine.objects.order_by("product_name", "id")
                          .values_list("product_name", "quantity", "invoice_id"))
            assert pieces == [("Gold bangles 22K", Decimal("10.400"), bill), ("Gold bangles 22K", Decimal("10.400"), None),
                              ("Gold chain 22K", Decimal("10.000"), bill)], pieces
