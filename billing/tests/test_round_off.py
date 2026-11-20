"""A sale's total is its lines' amounts to the rupee, 50 paise or more going up (B-42, decided 25 Oct).

The PDF printed a "Rounded Off" row and the CA Excel a Round Off column that
were always empty: a bill couldn't be saved at the rupee total written on
paper. Its taxable value and tax stay exact; the round-off is what is added to
them. src/utils/money.test.ts reads the same fixture.
"""

import json
from decimal import Decimal as D
from importlib import import_module
from io import StringIO
from pathlib import Path
from unittest import mock

from django.apps import apps as django_apps
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.db.models import QuerySet
from django.test import SimpleTestCase
from django.urls import reverse

from billing.api.inward_bills_service import compute_lines
from billing.api.mixins import AuditLogMixin
from billing.models import AuditLog, Customer, FiledPeriod, Invoice, LineItem
from billing.services.gstr2a_import import import_file
from billing.tax_rules import rounded_bill
from billing.tests.test_base import BaseAPITestCase
from billing.tests.test_gstr2a_import import portal_file

FIXTURES = Path(__file__).resolve().parents[2] / "sweet-rebuild-suite-main" / "src" / "test" / "fixtures"
CASES = json.loads((FIXTURES / "round-off.json").read_text())
PURCHASES = json.loads((FIXTURES / "purchase-lines.json").read_text())


class RoundedBillTest(SimpleTestCase):
    def test_every_bill(self):
        for bill in CASES["bills"]:
            with self.subTest(case=bill["case"]):
                self.assertEqual(rounded_bill(sum((D(a) for a in bill["lines"]), D("0"))),
                                 (D(bill["round_off"]), D(bill["total"])))


# 10.125 g of gold at Rs 6,153.50 and 3%: Rs 62,304.19 taxable, Rs 934.57 + 934.56 tax, Rs 64,173.32 of lines.
GOLD = {"product_name": "Gold Chain", "hsn_code": "711319", "gst_tax_rate": "0.03", "quantity": "10.125",
        "rate": "6153.5", "unit": "gms", "cgst": "934.57", "sgst": "934.56", "igst": "0", "amount": "64173.32"}
# 10.5 g of silver at Rs 100 and 3%: Rs 1,050 taxable, Rs 15.75 + 15.75 tax, Rs 1,081.50.
SILVER = {"product_name": "Silver Payal", "hsn_code": "711311", "gst_tax_rate": "0.03", "quantity": "10.5", "rate": "100",
          "unit": "gms", "cgst": "15.75", "sgst": "15.75", "igst": "0", "amount": "1081.50"}


class SaleRoundOffTest(BaseAPITestCase):
    """A sale is saved at its rupee total, its lines exact (B-42)."""

    def setUp(self):
        super().setUp()
        self.buyer = Customer.objects.create(workspace_id=1, name="LOCAL BUYER", state_name=self.business.state_name)
        self.buyer.businesses.add(self.business)

    def _sell(self, number, lines=(GOLD,)):
        r = self.client.post(reverse("invoice-list"), {
            "business": self.business.id, "customer": self.buyer.id, "invoice_number": number,
            "invoice_date": "2026-07-15", "type_of_invoice": "outward", "line_items": list(lines)}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        return Invoice.objects.get(pk=r.data["id"])

    def _edit(self, inv, lines, **invoice):
        r = self.client.post(reverse("invoice-update-line-items", args=[inv.pk]),
                             {"invoice": invoice, "line_items": lines}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        inv.refresh_from_db()
        return inv

    def test_a_sale_is_saved_at_its_rupee_total(self):
        inv = self._sell("RO-1")
        line = inv.lineitem_set.get()
        self.assertEqual((line.amount, line.cgst + line.sgst + line.igst), (D("64173.32"), D("1869.13")))
        self.assertEqual((inv.round_off, inv.total_amount), (D("-0.32"), D("64173")))
        self.assertEqual(D(self.client.get(reverse("invoice-detail", args=[inv.pk])).data["round_off"]), D("-0.32"))

    def test_an_edit_that_changes_the_money_rounds_again(self):
        # 10.2 g: Rs 62,765.70 + 941.49 + 941.48 = Rs 64,648.67, billed Rs 64,649.
        inv = self._edit(self._sell("RO-2"), [{**GOLD, "quantity": "10.2", "cgst": "941.49", "sgst": "941.48",
                                                 "amount": "64648.67"}])
        self.assertEqual((inv.round_off, inv.total_amount), (D("0.33"), D("64649")))

    def test_an_edit_that_keeps_the_money_keeps_the_total(self):
        # A bill from before round-off, edited for its payment mode: its total stays as filed.
        old = Invoice.objects.create(workspace_id=1, business=self.business, customer=self.buyer, invoice_number="RO-3",
                                     invoice_date="2026-07-15", type_of_invoice="outward", total_amount=D("64173.32"))
        line = LineItem.objects.create(workspace_id=1, invoice=old, customer=self.buyer, product_name="Gold Chain",
                                       hsn_code="711319", gst_tax_rate=D("0.03"), quantity=D("10.125"), rate=D("6153.5"),
                                       cgst=D("934.57"), sgst=D("934.56"), igst=D("0"), amount=D("64173.32"), unit="gms")
        inv = self._edit(old, [{**GOLD, "stored_line_id": line.pk}], payment_mode="cash")
        self.assertEqual((inv.payment_mode, inv.round_off, inv.total_amount), ("cash", D("0"), D("64173.32")))

    def test_the_round_off_is_the_servers_to_set(self):
        inv = self._sell("RO-4")
        r = self.client.patch(reverse("invoice-detail", args=[inv.pk]), {"round_off": "5"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        inv.refresh_from_db()
        self.assertEqual((inv.round_off, inv.total_amount), (D("-0.32"), D("64173")))

    def test_a_line_saved_from_the_shell_keeps_the_round_off(self):
        # The line signals, a safety net for one-off saves: the lines move, the round-off stays as decided.
        inv = self._sell("RO-5")
        LineItem.objects.create(workspace_id=1, invoice=inv, customer=self.buyer, product_name="Silver", hsn_code="711311",
                                gst_tax_rate=D("0.03"), quantity=D("10"), rate=D("100"), cgst=D("15"), sgst=D("15"),
                                igst=D("0"), amount=D("1030"), unit="gms")
        inv.refresh_from_db()
        self.assertEqual((inv.round_off, inv.total_amount), (D("-0.32"), D("65203")))
        inv.save(recalc_total=True)
        self.assertEqual(Invoice.objects.get(pk=inv.pk).total_amount, D("65203"))

    def _pre_round_off_bill(self, number):
        # A bill from before round-off: round-off 0, its total to the paisa.
        old = Invoice.objects.create(workspace_id=1, business=self.business, customer=self.buyer, invoice_number=number,
                                     invoice_date="2026-07-15", type_of_invoice="outward", total_amount=D("64173.32"))
        line = LineItem.objects.create(workspace_id=1, invoice=old, customer=self.buyer, product_name="Gold Chain",
                                       hsn_code="711319", gst_tax_rate=D("0.03"), quantity=D("10.125"), rate=D("6153.5"),
                                       cgst=D("934.57"), sgst=D("934.56"), igst=D("0"), amount=D("64173.32"), unit="gms")
        return old, line

    def _bill(self, inv):
        inv.refresh_from_db()
        return inv.round_off, inv.total_amount

    # Rs 64,173.32 + 1,081.50 = Rs 65,254.82 of lines, billed Rs 65,255: a line added, changed or removed on its own
    # rounds a sale again, as the bill form's edit does (review of G8, S1).
    def test_a_line_added_through_the_line_api_rounds_the_sale_again(self):
        inv = self._sell("RO-14")
        r = self.client.post(reverse("lineitem-list"), {**SILVER, "invoice": inv.pk}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(self._bill(inv), (D("0.18"), D("65255")))

    def test_a_line_added_under_the_bills_address_rounds_the_sale_again(self):
        inv = self._sell("RO-15")
        r = self.client.post(reverse("invoice-line-items", args=[inv.pk]),
                             {"product_name": "Silver Payal", "quantity": "10.5", "rate": "100"}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(self._bill(inv), (D("0.18"), D("65255")))

    def test_a_line_from_the_product_master_rounds_the_sale_again(self):
        # create_for_invoice wrote the bare line sum over the rounded total (review of G8, M2).
        inv = self._sell("RO-16")
        r = self.client.post(reverse("lineitem-create-for-invoice"),
                             {"invoice_id": inv.pk, "item_name": "Silver Payal", "qty": "10.5", "rate": "100"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(self._bill(inv), (D("0.18"), D("65255")))

    def test_a_line_changed_through_the_line_api_rounds_the_sale_again(self):
        inv = self._sell("RO-17")
        line = inv.lineitem_set.get()
        r = self.client.patch(reverse("lineitem-detail", args=[line.pk]), {
            "quantity": "10.2", "cgst": "941.49", "sgst": "941.48", "igst": "0", "amount": "64648.67"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(self._bill(inv), (D("0.33"), D("64649")))

    # cacheops never sees update(): a second line edit within its 30 minutes read the old round-off and stored a total
    # that wasn't a rupee's (review of PR 1, M1). Redis isn't in the tests, so these check that the reads go past the
    # cache and the writes drop it, each path on its own.
    @staticmethod
    def _watched(where):
        return (mock.patch.object(QuerySet, "nocache", autospec=True, side_effect=lambda qs: qs),
                mock.patch(f"billing.{where}.invalidate"))

    def test_a_rebill_reads_past_the_cache_and_drops_it(self):
        inv = self._sell("RO-28")
        nocache_patch, drops_patch = self._watched("models")
        with nocache_patch as nocache, drops_patch as drops:
            Invoice.objects.get(pk=inv.pk).rebill(D("0"))
        self.assertLessEqual({Invoice, LineItem}, {c.args[0].model for c in nocache.call_args_list})
        self.assertIn(Invoice, [m for call in drops.call_args_list for m in call.args])

    def test_a_line_saved_from_the_shell_reads_past_the_cache_and_drops_it(self):
        inv = self._sell("RO-29")
        nocache_patch, drops_patch = self._watched("signals")
        with nocache_patch as nocache, drops_patch as drops:
            LineItem.objects.create(workspace_id=1, invoice=inv, customer=self.buyer, product_name="Silver", hsn_code="711311",
                                    gst_tax_rate=D("0.03"), quantity=D("10"), rate=D("100"), cgst=D("15"), sgst=D("15"),
                                    igst=D("0"), amount=D("1030"), unit="gms")
        self.assertLessEqual({Invoice, LineItem}, {c.args[0].model for c in nocache.call_args_list})
        self.assertIn(Invoice, [m for call in drops.call_args_list for m in call.args])

    def test_a_line_removed_through_the_line_api_rounds_the_sale_again(self):
        inv = self._sell("RO-18", lines=(GOLD, SILVER))
        self.assertEqual(self._bill(inv), (D("0.18"), D("65255")))
        silver = inv.lineitem_set.get(product_name="Silver Payal")
        self.assertEqual(self.client.delete(reverse("lineitem-detail", args=[silver.pk])).status_code, 204)
        self.assertEqual(self._bill(inv), (D("-0.32"), D("64173")))

    def test_a_line_edit_that_keeps_the_money_keeps_the_total(self):
        old, line = self._pre_round_off_bill("RO-19")
        r = self.client.patch(reverse("lineitem-detail", args=[line.pk]), {"product_name": "Gold Chain 22K"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(self._bill(old), (D("0"), D("64173.32")))

    def test_a_purchase_line_added_on_its_own_keeps_the_suppliers_round_off(self):
        bill = Invoice.objects.create(workspace_id=1, business=self.business, customer=self.buyer, invoice_number="RO-20",
                                      invoice_date="2026-07-15", type_of_invoice="inward", total_amount=D("0"))
        LineItem.objects.create(workspace_id=1, invoice=bill, customer=self.buyer, **{
            k: D(v) if k in ("gst_tax_rate", "quantity", "rate", "cgst", "sgst", "igst", "amount") else v
            for k, v in GOLD.items()})
        Invoice.objects.filter(pk=bill.pk).update(round_off=D("0.68"), total_amount=D("64174"))
        r = self.client.post(reverse("lineitem-list"), {**SILVER, "invoice": bill.pk}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(self._bill(bill), (D("0.68"), D("65255.50")))

    def _admin(self):
        admin = get_user_model().objects.create_superuser("ro-admin", "ro-admin@example.com", "ro-admin-pass-1")
        self.client.force_login(admin)

    @staticmethod
    def _line_form(prefix, line):
        return {f"{prefix}-{k}": v for k, v in line.items()}

    def test_a_line_added_in_the_admin_rounds_the_sale_again(self):
        inv = self._sell("RO-21")
        line = inv.lineitem_set.get()
        self._admin()
        r = self.client.post(reverse("admin:billing_invoice_change", args=[inv.pk]), {
            "customer": self.buyer.pk, "business": self.business.pk, "invoice_number": "RO-21",
            "invoice_date": "2026-07-15", "type_of_invoice": "outward",
            "lineitem_set-TOTAL_FORMS": "2", "lineitem_set-INITIAL_FORMS": "1",
            "lineitem_set-MIN_NUM_FORMS": "0", "lineitem_set-MAX_NUM_FORMS": "1000",
            "lineitem_set-0-id": line.pk, "lineitem_set-0-invoice": inv.pk, "lineitem_set-0-workspace_id": "1",
            **self._line_form("lineitem_set-0", GOLD),
            "lineitem_set-1-invoice": inv.pk, "lineitem_set-1-workspace_id": "1", **self._line_form("lineitem_set-1", SILVER),
        })
        self.assertEqual(r.status_code, 302, r.context_data.get("errors") if hasattr(r, "context_data") else r)
        self.assertEqual(inv.lineitem_set.count(), 2)
        self.assertEqual(self._bill(inv), (D("0.18"), D("65255")))

    def test_a_line_changed_in_the_line_admin_rounds_the_sale_again(self):
        inv = self._sell("RO-22")
        line = inv.lineitem_set.get()
        self._admin()
        r = self.client.post(reverse("admin:billing_lineitem_change", args=[line.pk]), {
            "workspace_id": "1", **GOLD, "quantity": "10.2", "cgst": "941.49", "sgst": "941.48", "amount": "64648.67"})
        self.assertEqual(r.status_code, 302, r.context_data.get("errors") if hasattr(r, "context_data") else r)
        self.assertEqual(self._bill(inv), (D("0.33"), D("64649")))

    def test_lines_deleted_together_in_the_admin_round_the_sale_again(self):
        # "Delete selected" left Rs 64,173.50 with +0.18 (re-review of G8, N2).
        inv = self._sell("RO-26", lines=(GOLD, SILVER))
        silver = inv.lineitem_set.get(product_name="Silver Payal")
        self._admin()
        r = self.client.post(reverse("admin:billing_lineitem_changelist"), {
            "action": "delete_selected", "_selected_action": [silver.pk], "post": "yes"})
        self.assertEqual(r.status_code, 302)
        self.assertEqual(self._bill(inv), (D("-0.32"), D("64173")))

    def test_deleting_together_in_the_admin_keeps_to_the_filed_lock(self):
        # Only one-at-a-time deletes asked: "Delete selected" went past a filed month's lock.
        inv = self._sell("RO-27")
        FiledPeriod.objects.create(business=self.business, year=2026, month=7)
        self._admin()
        for name, pk in (("admin:billing_lineitem_changelist", inv.lineitem_set.get().pk),
                         ("admin:billing_invoice_changelist", inv.pk)):
            with self.subTest(changelist=name):
                r = self.client.post(reverse(name), {"action": "delete_selected", "_selected_action": [pk], "post": "yes"})
                self.assertEqual(r.status_code, 403)
        self.assertEqual((Invoice.objects.filter(pk=inv.pk).count(), inv.lineitem_set.count()), (1, 1))

    def test_the_admin_shows_the_round_off_and_keeps_it(self):
        inv = self._sell("RO-23")
        self._admin()
        page = self.client.get(reverse("admin:billing_invoice_change", args=[inv.pk]))
        self.assertContains(page, "Round Off")
        self.assertContains(page, "-0.320")
        self.assertNotContains(page, 'name="round_off"')

    def test_the_bills_summary_and_print_give_the_total_stored(self):
        # They worked their own rounding out from the lines: Rs 64,173 for a bill filed at Rs 64,173.32 (review of G8, M10).
        old, _line = self._pre_round_off_bill("RO-24")
        new = self._sell("RO-25")
        for inv, round_off, total in ((old, "+0.00", D("64173.32")), (new, "-0.32", D("64173"))):
            for name in ("invoice-summary", "invoice-print"):
                with self.subTest(bill=inv.invoice_number, endpoint=name):
                    data = self.client.get(reverse(name, args=[inv.pk])).data
                    self.assertEqual((data["round_off"], D(data["total_amount"])), (round_off, total))

    def test_undo_of_a_delete_brings_back_the_rounded_total(self):
        inv = self._sell("RO-6")
        self.client.delete(reverse("invoice-detail", args=[inv.pk]))
        entry = AuditLog.objects.filter(entity="invoice", action="deleted", entity_id=inv.pk).latest("timestamp")
        r = self.client.post(reverse("auditlog-undo", args=[entry.pk]))
        self.assertEqual(r.status_code, 200, r.data)
        back = Invoice.objects.get(pk=r.data["new_id"])
        self.assertEqual((back.round_off, back.total_amount), (D("-0.32"), D("64173")))

    def test_undo_of_an_old_entry_leaves_the_round_off_with_the_lines(self):
        # An entry from before `changes` were kept puts back every field it holds; the round-off stays with the lines.
        inv = self._sell("RO-9")
        before = AuditLogMixin()._full_snapshot(inv)
        self._edit(inv, [{**GOLD, "quantity": "10.2", "cgst": "941.49", "sgst": "941.48", "amount": "64648.67"}])
        entry = AuditLog.objects.create(action="updated", entity="invoice", entity_id=inv.pk, entity_name="RO-9",
                                        snapshot=before, details="an old entry")
        self.assertEqual(self.client.post(reverse("auditlog-undo", args=[entry.pk])).status_code, 200)
        inv.refresh_from_db()
        self.assertEqual((inv.round_off, inv.total_amount), (D("0.33"), D("64649")))

    def test_the_invoice_list_gives_the_round_off(self):
        # The Reports CSV works a listed bill's taxable value out as its total less tax and round-off.
        inv = self._sell("RO-13")
        rows = self.client.get(reverse("invoice-list"), {"invoice_number": "RO-13"}).data
        row = next(r for r in rows.get("results", rows) if r["id"] == inv.pk)
        self.assertEqual((D(row["round_off"]), D(row["total_amount"]), D(row["total_tax"])),
                         (D("-0.32"), D("64173"), D("1869.13")))

    def test_a_version_saved_back_keeps_the_round_off_stored(self):
        # The admin's history Revert. The create path sets the total and round-off with update(), so the creation
        # version holds 0 for both: saved back, the bill keeps its lines' total and the round-off stored with them.
        inv = self._sell("RO-11")
        created = inv.history.order_by("history_date").first()
        self.assertEqual((created.round_off, created.total_amount), (D("0"), D("0")))
        created.instance.save()
        inv.refresh_from_db()
        self.assertEqual((inv.round_off, inv.total_amount), (D("-0.32"), D("64173")))

    def test_a_later_version_saved_back_keeps_todays_round_off(self):
        # A version's round-off went with its lines then; the lines as they stand now keep theirs.
        inv = self._sell("RO-12")
        inv.save()  # a version holding round-off -0.32
        then = inv.history.latest("history_date")
        self.assertEqual(then.round_off, D("-0.32"))
        self._edit(inv, [{**GOLD, "quantity": "10.2", "cgst": "941.49", "sgst": "941.48", "amount": "64648.67"}])
        then.instance.save()
        inv.refresh_from_db()
        self.assertEqual((inv.round_off, inv.total_amount), (D("0.33"), D("64649")))

    def test_an_edit_logs_the_total_it_stores(self):
        inv = self._edit(self._sell("RO-10"), [{**GOLD, "quantity": "10.2", "cgst": "941.49", "sgst": "941.48", "amount": "64648.67"}])
        entry = AuditLog.objects.filter(entity="invoice", entity_id=inv.pk, action="updated").latest("timestamp")
        self.assertEqual(entry.changes["total_amount"], {"old": "64173.000", "new": "64649.000"})

    def test_the_reconciliation_ties_the_gross_with_its_round_off(self):
        # Sigma mode gross = GSTR-3B taxable + GST failed by the year's round-offs.
        self._sell("RO-11")
        data = self.client.get(reverse("reconciliation"), {"fy": "2026-27"}).data
        check = next(c for c in data["checks"] if c["id"] == "mode_gross")
        self.assertEqual(check["status"], "pass", check)
        self.assertEqual(data["payment_split"][0]["round_off"], "-0.32")

    def test_the_totals_repair_rounds_a_rounded_sale_again(self):
        # Edited by the image before this release, a rounded sale's total became its lines' while its round-off stayed:
        # re-summed with that round-off, 64,648.35 wasn't a rupee's (re-review of PR 1, N3).
        inv = self._sell("RO-31")
        line = inv.lineitem_set.get()
        LineItem.objects.filter(pk=line.pk).update(quantity=D("10.2"), cgst=D("941.49"), sgst=D("941.48"),
                                                   amount=D("64648.67"))
        Invoice.objects.filter(pk=inv.pk).update(total_amount=D("64648.67"))
        call_command("fix_invoice_totals", "--apply", stdout=StringIO())
        inv.refresh_from_db()
        self.assertEqual((inv.round_off, inv.total_amount), (D("0.33"), D("64649")))

    def test_the_totals_repair_leaves_a_sale_from_before_round_off_to_the_paisa(self):
        old, _line = self._pre_round_off_bill("RO-32")
        Invoice.objects.filter(pk=old.pk).update(total_amount=D("1"))
        call_command("fix_invoice_totals", "--apply", stdout=StringIO())
        self.assertEqual(self._bill(old), (D("0"), D("64173.32")))

    def test_the_totals_repair_never_zeroes_a_bill_whose_lines_went_meanwhile(self):
        # Its lines deleted between the listing and the write: from no lines, a rounded sale's total became 0 and an
        # unrounded one's its round-off, where a bill with no lines is listed and never zeroed (re-review of PR 1).
        from billing.management.commands import fix_invoice_totals as command

        rounded, (old, _line), kept = self._sell("RO-33"), self._pre_round_off_bill("RO-34"), self._sell("RO-37")
        Invoice.objects.filter(pk__in=[rounded.pk, old.pk, kept.pk]).update(total_amount=D("1"))
        real = command.filed_months

        def meanwhile():
            LineItem.objects.filter(invoice_id__in=[rounded.pk, old.pk]).delete()
            Invoice.objects.filter(pk__in=[rounded.pk, old.pk]).update(total_amount=D("1"))
            return real()

        with mock.patch.object(command, "filed_months", side_effect=meanwhile):
            call_command("fix_invoice_totals", "--apply", stdout=StringIO())
        self.assertEqual([self._bill(rounded)[1], self._bill(old)[1], self._bill(kept)[1]], [D("1"), D("1"), D("64173")])
        # Its audit entry names the bill it put right, not those it left.
        self.assertEqual(AuditLog.objects.get(entity_name="(repair) fix_invoice_totals").changes["invoices"], [kept.pk])

    def test_the_totals_repair_leaves_a_bill_whose_lines_went_while_it_waited(self):
        # Postgres checks the hold's EXISTS against the snapshot taken before it waited on the lock: a bill whose lines
        # another session deleted meanwhile came back held, and the re-sum after it zeroed it (re-review of PR 1, round 4).
        from billing.management.commands import fix_invoice_totals as command

        (old, _line), rounded = self._pre_round_off_bill("RO-35"), self._sell("RO-36")
        Invoice.objects.filter(pk__in=[old.pk, rounded.pk]).update(total_amount=D("1"))
        real = command.hold

        def held_then_gone(ids):
            held = real(ids)
            LineItem.objects.filter(invoice_id__in=[old.pk, rounded.pk]).delete()
            Invoice.objects.filter(pk__in=[old.pk, rounded.pk]).update(total_amount=D("1"))
            return held

        with mock.patch.object(command, "hold", side_effect=held_then_gone):
            call_command("fix_invoice_totals", "--apply", stdout=StringIO())
        self.assertEqual([self._bill(old)[1], self._bill(rounded)[1]], [D("1"), D("1")])
        # Nothing was written, so nothing is logged: the entry named the bills held (re-review of PR 1, round 5).
        self.assertFalse(AuditLog.objects.filter(entity_name="(repair) fix_invoice_totals").exists())

    def test_the_totals_check_counts_the_round_off(self):
        self._sell("RO-7")
        out = StringIO()
        call_command("fix_invoice_totals", stdout=out)
        self.assertIn("No invoice totals disagree with their lines.", out.getvalue())

    def test_the_gst_summary_gives_the_periods_invoice_values(self):
        # The GST page's Outward Supply card summed a month's lines and the year's totals: the months no longer added up
        # to the year once a sale was rounded (review of G8, M4).
        self._sell("RO-30")
        data = self.client.get(reverse("invoice-gst-summary"), {
            "business_id": self.business.id, "start_date": "2026-07-01", "end_date": "2026-07-31"}).data
        self.assertEqual(data["invoice_totals"], {"outward": 64173.0, "inward": 0.0, "credit_notes": 0.0})

    def test_gstr1_files_the_rounded_invoice_value(self):
        dealer = Customer.objects.create(workspace_id=1, name="LOCAL DEALER", gst_number=self.business.gst_number[:2] + "BBBBB0000B1Z5",
                                         state_name=self.business.state_name)
        dealer.businesses.add(self.business)
        r = self.client.post(reverse("invoice-list"), {
            "business": self.business.id, "customer": dealer.id, "invoice_number": "RO-8", "invoice_date": "2026-07-15",
            "type_of_invoice": "outward", "line_items": [GOLD]}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        portal = self.client.get(reverse("invoice-gstr1-portal-json"), {"business_id": self.business.id, "month": 7, "year": 2026}).data
        inv = portal["file"]["b2b"][0]["inv"][0]
        self.assertEqual((inv["val"], inv["itms"][0]["itm_det"]["txval"]), (64173.0, 62304.19))


class RowRoundOffTest(SimpleTestCase):
    def test_a_round_off_past_its_column_is_refused_whatever_the_total(self):
        # A given round-off just inside its column and a lot's rest taking it past, while a credit line keeps the total
        # inside its own: past the column the whole import was a 500 (re-review of G8, N3).
        from billing.services.bulk_import import _row_round_off

        lines = [{"amount": D("642160.48")}, {"amount": D("-721000")}]
        self.assertEqual(_row_round_off({"roundOff": "999999999.9"}, lines, D("0.52"))[:2],
                         (D("0"), "its round-off 1000000000.42 is too large."))


class PurchaseLineTest(SimpleTestCase):
    """The Inward Bills form previews a line as the server books it (review of G8, I5): money.ts purchaseLine."""

    def test_every_line(self):
        for c in PURCHASES["lines"]:
            with self.subTest(case=c["case"]):
                (line,), _total = compute_lines([{"taxable": D(c["qty"]) * D(c["rate"]), "rate": D(c["gst_rate"])}],
                                                intra=c["intra"])
                self.assertEqual([line[k] for k in ("cgst", "sgst", "igst", "amount")],
                                 [D(c[k]) for k in ("cgst", "sgst", "igst", "amount")])


class PurchaseRoundOffTest(BaseAPITestCase):
    """A purchase keeps its supplier's rounding as its round-off; its lines stay exact (B-42)."""

    def test_inward_bills_keep_the_lines_exact_and_the_rounding_apart(self):
        # Printed Rs 31,533.00 over lines of Rs 5,529.86 and 26,003.38: the round-off is -0.24, no line absorbs it.
        r = self.client.post(reverse("inward-bill-list"), {
            "business_id": self.business.id, "supplier_name": "GEM HOUSE", "supplier_gstin": "22CCCCC0000C1Z5",
            "invoice_number": "P-RO-1", "invoice_date": "2026-05-05", "bill_total": "31533.00",
            "lines": json.dumps([
                {"product_name": "Gold Bar", "hsn_code": "710813", "quantity": "1", "rate": "5368.80", "gst_tax_rate": "3"},
                {"product_name": "Gold Bar", "hsn_code": "710813", "quantity": "1", "rate": "25246.00", "gst_tax_rate": "3"},
            ]),
        })
        self.assertEqual(r.status_code, 201, r.data)
        inv = Invoice.objects.get(invoice_number="P-RO-1")
        self.assertEqual(sorted(inv.lineitem_set.values_list("amount", flat=True)), [D("5529.86"), D("26003.38")])
        self.assertEqual((inv.round_off, inv.total_amount), (D("-0.24"), D("31533.00")))

    def test_a_purchase_saved_without_a_printed_total_is_its_lines(self):
        # As the form saves it (review of G8, I5): its own float sum was stored as the supplier's rounding.
        bill = PURCHASES["bill"]
        line = {"product_name": "Silver Bar", "hsn_code": "711311", "quantity": bill["line"]["qty"], "rate": bill["line"]["rate"],
                "gst_tax_rate": bill["line"]["gst_rate"]}
        r = self.client.post(reverse("inward-bill-list"), {
            "business_id": self.business.id, "supplier_name": "GEM HOUSE", "supplier_gstin": "22CCCCC0000C1Z5",
            "invoice_number": "P-RO-5", "invoice_date": "2026-05-05", "lines": json.dumps([line] * bill["count"])})
        self.assertEqual(r.status_code, 201, r.data)
        inv = Invoice.objects.get(invoice_number="P-RO-5")
        self.assertEqual((inv.round_off, inv.total_amount), (D("0"), D(bill["total"])))

    def test_a_purchase_edited_keeps_its_suppliers_round_off(self):
        self.test_inward_bills_keep_the_lines_exact_and_the_rounding_apart()
        inv = Invoice.objects.get(invoice_number="P-RO-1")
        small, big = sorted(inv.lineitem_set.all(), key=lambda li: li.amount)

        def line(li, **money):
            return {"product_name": li.product_name, "hsn_code": li.hsn_code, "gst_tax_rate": "0.03", "quantity": str(li.quantity),
                    "rate": str(li.rate), "cgst": str(li.cgst), "sgst": str(li.sgst), "igst": "0", "amount": str(li.amount),
                    "stored_line_id": li.pk, **money}

        # Rs 25,300 for the second bar: Rs 5,529.86 + 26,059.00 of lines, the supplier's -0.24 kept.
        r = self.client.post(reverse("invoice-update-line-items", args=[inv.pk]), {"line_items": [
            line(small), line(big, rate="25300", cgst="379.50", sgst="379.50", amount="26059.00")]}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        inv.refresh_from_db()
        self.assertEqual((inv.round_off, inv.total_amount), (D("-0.24"), D("31588.62")))

    def test_the_totals_repair_keeps_a_purchases_round_off(self):
        # A supplier's TCS isn't a rupee's rounding: a purchase is re-summed, never rounded again (re-review of PR 1, N3).
        self.test_inward_bills_keep_the_lines_exact_and_the_rounding_apart()
        inv = Invoice.objects.get(invoice_number="P-RO-1")
        Invoice.objects.filter(pk=inv.pk).update(round_off=D("31.53"), total_amount=D("1"))
        call_command("fix_invoice_totals", "--apply", stdout=StringIO())
        inv.refresh_from_db()
        self.assertEqual((inv.round_off, inv.total_amount), (D("31.53"), D("31564.77")))

    def test_a_gstr2a_purchase_keeps_the_portals_value_apart_from_its_line(self):
        # The acceptance case (review of G6, M-b): 6,23,456.78 + 18,703.70 - 0.48 = 6,42,160.00.
        from datetime import date

        from billing.models import Business

        Business.objects.create(name="LODHA JEWELLERS", gst_number="08ABCDE1234A1Z5", state_name="RAJASTHAN")
        rows = [["08BBBBB0000B1Z5", "JAIPUR BULLION", "J-9", date(2026, 5, 12), 642160.00, 623456.78, 0, 9351.85, 9351.85,
                 0, "Filed", "No", "Rajasthan", "08-Rajasthan"]]
        self.assertEqual(import_file(portal_file(rows=rows), filename="2A.xlsx", dry_run=False).errors, [])
        inv = Invoice.objects.get(invoice_number="J-9")
        line = inv.lineitem_set.get()
        self.assertEqual((line.rate, line.amount), (D("623456.78"), D("642160.48")))
        self.assertEqual((inv.round_off, inv.total_amount), (D("-0.48"), D("642160.00")))

    def _old_2a(self, number, extra=None):
        supplier = Customer.objects.create(workspace_id=1, name=f"JAIPUR BULLION {number}", gst_number="22BBBBB0000B1Z5",
                                           state_name="MAHARASHTRA")
        inv = Invoice.objects.create(workspace_id=1, business=self.business, customer=supplier, invoice_number=number,
                                     invoice_date="2026-05-12", type_of_invoice="inward",
                                     total_amount=D("642160.00") + (extra or D("0")))
        lot = LineItem.objects.create(workspace_id=1, invoice=inv, customer=supplier, product_name="GSTR-2A import",
                                      hsn_code="", gst_tax_rate=D("0.03"), quantity=D("1"), rate=D("623456.78"),
                                      cgst=D("9351.85"), sgst=D("9351.85"), igst=D("0"), amount=D("642160.00"), unit="lot")
        if extra:
            LineItem.objects.create(workspace_id=1, invoice=inv, customer=supplier, product_name="Silver", hsn_code="711311",
                                    gst_tax_rate=D("0.03"), quantity=D("10"), rate=D("100"), cgst=D("15"), sgst=D("15"),
                                    igst=D("0"), amount=extra, unit="gms")
        Invoice.objects.filter(pk=inv.pk).update(total_amount=D("642160.00") + (extra or D("0")), round_off=0)
        return inv, lot

    def _migration(self):
        return import_module("billing.migrations.0046_invoice_round_off")

    def test_a_2a_lot_in_a_bill_with_another_line_is_repaired_too(self):
        # A 2A purchase edited to add a line kept the portal's value in its lot (review of G8, M6).
        inv, lot = self._old_2a("J-TWO", extra=D("1030"))
        self._migration().repair_2a_lots(django_apps, None)
        inv.refresh_from_db()
        lot.refresh_from_db()
        self.assertEqual((lot.amount, inv.round_off, inv.total_amount), (D("642160.48"), D("-0.48"), D("643190.00")))

    def test_the_repair_rolls_back_and_forward_again(self):
        # Back to 0045, each bill's total is its lines' sum again; forward again, the lots are repaired again (I1).
        inv, lot = self._old_2a("J-BACK")
        sale = Invoice.objects.create(workspace_id=1, business=self.business, customer=inv.customer, invoice_number="S-BACK",
                                      invoice_date="2026-07-15", type_of_invoice="outward", total_amount=D("0"))
        LineItem.objects.create(workspace_id=1, invoice=sale, customer=inv.customer, product_name="Gold Chain", hsn_code="711319",
                                gst_tax_rate=D("0.03"), quantity=D("10.125"), rate=D("6153.5"), cgst=D("934.57"),
                                sgst=D("934.56"), igst=D("0"), amount=D("64173.32"), unit="gms")
        Invoice.objects.filter(pk=sale.pk).update(total_amount=D("64173"), round_off=D("-0.32"))
        migration = self._migration()
        migration.repair_2a_lots(django_apps, None)
        migration.undo_round_off(django_apps, None)
        inv.refresh_from_db()
        lot.refresh_from_db()
        sale.refresh_from_db()
        self.assertEqual((lot.amount, inv.total_amount), (D("642160.00"), D("642160.00")))
        self.assertEqual((sale.total_amount, sale.lineitem_set.get().amount), (D("64173.32"), D("64173.32")))
        Invoice.objects.update(round_off=0)  # the column goes with 0045
        migration.repair_2a_lots(django_apps, None)
        inv.refresh_from_db()
        lot.refresh_from_db()
        self.assertEqual((lot.amount, inv.round_off, inv.total_amount), (D("642160.48"), D("-0.48"), D("642160.00")))

    def _post_2a(self, number, value, **row):
        # A backup from before round-off: the lot holds the portal's invoice value, and no round-off is sent.
        Customer.objects.get_or_create(workspace_id=1, name="JAIPUR BULLION", gst_number="22BBBBB0000B1Z5",
                                       state_name="MAHARASHTRA")
        return self.client.post(reverse("bulk-invoice-import"), {"business_id": self.business.id, "invoices": [{
            "invoiceNumber": number, "invoice_date": "2026-05-12", "customerName": "JAIPUR BULLION",
            "customerGST": "22BBBBB0000B1Z5", "type": "INWARD", "total": value,
            "items": [{"productName": "GSTR-2A import · JAIPUR BULLION", "hsn": "", "gstRate": 3, "qty": 1,
                       "rate": 623456.78, "cgst": 9351.85, "sgst": 9351.85, "igst": 0, "amount": value, "unit": "lot"}],
            **row}]}, format="json")

    def _restore_2a(self, number, value):
        r = self._post_2a(number, value)
        self.assertEqual((r.status_code, r.data["errors"]), (201, []))
        inv = Invoice.objects.get(invoice_number=number)
        return inv.lineitem_set.get().amount, inv.round_off, inv.total_amount

    def test_a_backup_from_before_brings_its_2a_lot_back_booked(self):
        # It came back with the portal's value in the lot and no round-off (review of G8, M6).
        self.assertEqual(self._restore_2a("J-RES", 642160.00), (D("642160.48"), D("-0.48"), D("642160.00")))

    def test_a_backup_from_before_brings_back_a_2a_lot_holding_tcs(self):
        # The supplier's TCS in the portal's value, past the Rs 1 a sheet's line may be off by: the 2A import stores it
        # unchecked, and so does the restore.
        self.assertEqual(self._restore_2a("J-TCS", 642802.16), (D("642160.48"), D("641.68"), D("642802.16")))

    def test_a_lot_past_rounding_or_tcs_is_refused(self):
        # Its rest went to the round-off unchecked: a x10 typo was kept as Rs 57,79,439.52 of other charges, and a
        # corrupt Rs 2e9 lot was a 500 for the whole import (re-review of G8, N3). TCS is 0.1%; a rupee or 1% may pass.
        for number, value in (("J-X10", 6421600.00), ("J-2E9", 2e9), ("J-LOW", 600000.00)):
            with self.subTest(value=value):
                r = self._post_2a(number, value)
                self.assertEqual(r.status_code, 201, r.data)
                self.assertEqual(len(r.data["errors"]), 1, r.data["errors"])
                self.assertIn("too far from its taxable value and tax (642160.48)", r.data["errors"][0])
                # A 2A bill of two rates kept one lot, the other rate's value beside it: the amount is the portal's, and
                # right (re-review of G8, round 3, S1).
                self.assertIn("If it's a GSTR-2A bill of more than one GST rate, restore it from a backup made after "
                              "this update, or import its month's GSTR-2A file again", r.data["errors"][0])
                self.assertFalse(Invoice.objects.filter(invoice_number=number).exists())

    def test_a_round_off_that_makes_a_total_past_the_column_is_refused(self):
        r = self._post_2a("J-TOTAL", 642160.00, roundOff="999999999")
        # Rs 6,42,160.48 of lot, the lot's -0.48 and the 99,99,99,999 given: past the total's column.
        self.assertEqual(r.data["errors"], ["Invoice J-TOTAL: its total 1000642159.00 is too large."])
        self.assertFalse(Invoice.objects.filter(invoice_number="J-TOTAL").exists())

    def test_a_lot_given_as_an_amount_alone_is_worked_out_as_any_line(self):
        # A 2A lot is priced at its taxable value. One with no rate, read as a lot, booked its tax alone and put the
        # rest, its whole taxable value, in the round-off.
        Customer.objects.get_or_create(workspace_id=1, name="JAIPUR BULLION", gst_number="22BBBBB0000B1Z5",
                                       state_name="MAHARASHTRA")
        r = self.client.post(reverse("bulk-invoice-import"), {"business_id": self.business.id, "invoices": [{
            "invoiceNumber": "J-NORATE", "invoice_date": "2026-05-12", "customerName": "JAIPUR BULLION",
            "customerGST": "22BBBBB0000B1Z5", "type": "INWARD", "total": 10300,
            "items": [{"productName": "Silver", "hsn": "711311", "gstRate": 3, "qty": 1, "rate": 0, "amount": 10300,
                       "unit": "lot"}]}]}, format="json")
        self.assertEqual((r.status_code, r.data["errors"]), (201, []))
        inv = Invoice.objects.get(invoice_number="J-NORATE")
        line = inv.lineitem_set.get()
        self.assertEqual((line.rate, line.amount, inv.round_off, inv.total_amount),
                         (D("10000"), D("10300"), D("0"), D("10300")))

    def test_undo_of_a_delete_from_before_books_the_2a_lot(self):
        inv, _lot = self._old_2a("J-UNDO")
        self.assertEqual(self.client.delete(reverse("invoice-detail", args=[inv.pk])).status_code, 204)
        entry = AuditLog.objects.filter(entity="invoice", action="deleted", entity_id=inv.pk).latest("timestamp")
        entry.snapshot.pop("round_off", None)  # a delete logged before round-off
        entry.save(update_fields=["snapshot"])
        r = self.client.post(reverse("auditlog-undo", args=[entry.pk]))
        self.assertEqual(r.status_code, 200, r.data)
        back = Invoice.objects.get(pk=r.data["new_id"])
        self.assertEqual((back.lineitem_set.get().amount, back.round_off, back.total_amount),
                         (D("642160.48"), D("-0.48"), D("642160.00")))

    def test_the_rollback_puts_a_round_off_back_in_its_2a_lot_not_a_line_added_after(self):
        # The last line of a 2A bill with a line added is that line: holding the supplier's rounding, its taxable value
        # would be off by it.
        inv, lot = self._old_2a("J-TWO-BACK", extra=D("1030"))
        migration = self._migration()
        migration.repair_2a_lots(django_apps, None)
        migration.undo_round_off(django_apps, None)
        lot.refresh_from_db()
        silver = inv.lineitem_set.get(unit="gms")
        self.assertEqual((lot.amount, silver.amount), (D("642160.00"), D("1030")))

    def test_a_lot_priced_at_nothing_is_left_as_it_is(self):
        # Its taxable is in its amount: moved to the round-off, Rs 1,030 became Rs 30 of tax and Rs 1,000 of other
        # charges (review of PR 1, M2). Neither the migration nor an undo's booking takes it for a 2A lot.
        supplier = Customer.objects.create(workspace_id=1, name="NO RATE CO", gst_number="22BBBBB0000B1Z5", state_name="MAHARASHTRA")
        inv = Invoice.objects.create(workspace_id=1, business=self.business, customer=supplier, invoice_number="J-ZERO",
                                     invoice_date="2026-05-12", type_of_invoice="inward", total_amount=D("1030"))
        lot = LineItem.objects.create(workspace_id=1, invoice=inv, customer=supplier, product_name="Silver", hsn_code="711311",
                                      gst_tax_rate=D("0.03"), quantity=D("1"), rate=D("0"), cgst=D("15"), sgst=D("15"),
                                      igst=D("0"), amount=D("1030"), unit="lot")
        self._migration().repair_2a_lots(django_apps, None)
        Invoice.objects.get(pk=inv.pk).book_lots()
        lot.refresh_from_db()
        inv.refresh_from_db()
        self.assertEqual((lot.amount, inv.round_off, inv.total_amount), (D("1030"), D("0"), D("1030")))

    def test_the_repair_takes_a_few_statements_however_many_lots(self):
        # Two queries a lot was minutes on Neon at a round trip each, the app down while it migrated (review of PR 1).
        bills = [self._old_2a(f"J-MANY-{n}")[0] for n in range(12)]
        with self.assertNumQueries(4):
            self._migration().repair_2a_lots(django_apps, None)
        for inv in bills:
            inv.refresh_from_db()
            self.assertEqual((inv.round_off, inv.total_amount), (D("-0.48"), D("642160.00")))

    def test_the_2a_lots_stored_before_are_repaired_with_their_totals_kept(self):
        supplier = Customer.objects.create(workspace_id=1, name="JAIPUR BULLION", gst_number="22BBBBB0000B1Z5", state_name="MAHARASHTRA")
        inv = Invoice.objects.create(workspace_id=1, business=self.business, customer=supplier, invoice_number="J-OLD",
                                     invoice_date="2026-05-12", type_of_invoice="inward", total_amount=D("642160.00"))
        LineItem.objects.create(workspace_id=1, invoice=inv, customer=supplier, product_name="GSTR-2A import · JAIPUR BULLION",
                                hsn_code="", gst_tax_rate=D("0.03"), quantity=D("1"), rate=D("623456.78"), cgst=D("9351.85"),
                                sgst=D("9351.85"), igst=D("0"), amount=D("642160.00"), unit="lot")
        import_module("billing.migrations.0046_invoice_round_off").repair_2a_lots(django_apps, None)
        inv.refresh_from_db()
        self.assertEqual(inv.lineitem_set.get().amount, D("642160.48"))
        self.assertEqual((inv.round_off, inv.total_amount), (D("-0.48"), D("642160.00")))


class ImportRoundOffTest(BaseAPITestCase):
    """An import keeps the file's figures: a restore's round-off as saved, a sheet's total within Rs 1 (B-42)."""

    def setUp(self):
        super().setUp()
        Customer.objects.create(workspace_id=1, name="LOCAL BUYER", state_name=self.business.state_name)

    def _import(self, number, **row):
        # Rs 10,000.39 at 3%: Rs 10,300.40 of lines.
        item = {"productName": "Gold Chain", "hsn": "711319", "gstRate": 3, "qty": 1, "rate": 10000.39}
        r = self.client.post(reverse("bulk-invoice-import"), {"business_id": self.business.id, "invoices": [{
            "invoiceNumber": number, "invoice_date": "2026-07-15", "customerName": "LOCAL BUYER", "type": "OUTWARD",
            "items": [item], **row}]}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        self.data = r.data
        inv = Invoice.objects.get(invoice_number=number)
        return inv.round_off, inv.total_amount

    def test_a_restore_brings_back_the_round_off_saved(self):
        self.assertEqual(self._import("I-1", total=10300, roundOff=-0.40), (D("-0.40"), D("10300")))

    def test_a_restore_keeps_a_round_off_past_a_rupee_as_saved(self):
        # A GSTR-2A purchase's value can hold the supplier's TCS: its round-off comes back whole.
        self.assertEqual(self._import("I-4", total=10305.40, roundOff=5), (D("5"), D("10305.40")))

    def test_a_sheets_total_within_a_rupee_is_its_rounding(self):
        self.assertEqual(self._import("I-2", total=10300), (D("-0.40"), D("10300")))

    def test_a_sheets_sale_with_no_total_is_rounded(self):
        # As the bill form rounds a sale (B-42): with no total column it stayed at the paisa (review of G8, S3).
        self.assertEqual(self._import("I-5"), (D("-0.40"), D("10300")))

    def test_a_sheets_purchase_with_no_total_stays_to_the_paisa(self):
        # A purchase keeps its supplier's total, and here there is none.
        Customer.objects.create(workspace_id=1, name="JAIPUR BULLION", gst_number="22BBBBB0000B1Z5",
                                state_name=self.business.state_name)
        self.assertEqual(self._import("I-6", type="INWARD", customerName="JAIPUR BULLION", customerGST="22BBBBB0000B1Z5"),
                         (D("0"), D("10300.40")))

    def test_a_sheets_line_with_no_unit_takes_its_products(self):
        # A-15: an Excel import's diamonds and hallmarking were stored as gms, though the product list says ct and nos.
        from billing.models import Product

        Product.objects.create(name="Gold Chain", hsn_code="711319", gst_tax_rate=D("0.03"), default_unit="pcs")
        self._import("I-7")
        self.assertEqual(Invoice.objects.get(invoice_number="I-7").lineitem_set.get().unit, "pcs")

    def test_a_sheets_sale_whose_total_the_app_worked_out_is_rounded(self):
        # The Excel parser sends the lines' sum as `total` when the sheet has none, and says so (review of P2-G1, I2).
        self.assertEqual(self._import("I-8", total=10300.40, totalFromSheet=False), (D("-0.40"), D("10300")))
        self.assertEqual(self._import("I-9", total=10300.40, totalFromSheet=True), (D("0"), D("10300.40")))

    def test_a_sheets_total_further_off_is_said_and_a_sale_rounded(self):
        # A sale typed from the paper book, its total 10,000 beside lines of Rs 10,300.40: booked at the paisa with
        # nothing said, where the review showed 10,000 (full review of PR 2, R1-M4). Refused, a sheet whose first row
        # holds a line's total wouldn't import, so it is booked at its lines and said.
        self.assertEqual(self._import("I-3", total=10000), (D("-0.40"), D("10300")))
        self.assertEqual((self.data["notes"], self.data["note_count"], self.data["errors"]), ([
            ("Invoice I-3 of 15-07-2026: its total 10000.00 is Rs 300.40 from its lines (10300.40). Booked at its "
             "lines, rounded to the rupee.")], 1, []))

    def test_a_purchases_total_further_off_is_said_and_its_lines_kept(self):
        Customer.objects.create(workspace_id=1, name="JAIPUR BULLION", gst_number="22BBBBB0000B1Z5",
                                state_name=self.business.state_name)
        self.assertEqual(self._import("I-10", type="INWARD", customerName="JAIPUR BULLION", customerGST="22BBBBB0000B1Z5",
                                      total="abc"), (D("0"), D("10300.40")))
        self.assertEqual(self.data["notes"], [("Invoice I-10 of 15-07-2026: its total 'abc' isn't a number. Booked at "
                                               "its lines.")])

    def test_a_sale_sent_with_a_blank_total_is_rounded(self):
        # "total": null was refused as "[<class 'decimal.ConversionSyntax'>]", and so was "" (R1-M5).
        for n, blank in enumerate((None, "")):
            with self.subTest(total=blank):
                self.assertEqual(self._import(f"I-1{n + 1}", total=blank), (D("-0.40"), D("10300")))
                self.assertEqual((self.data["errors"], self.data["notes"]), ([], []))
