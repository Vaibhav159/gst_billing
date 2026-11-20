"""A credit note's money: a share of the bill's line, rounded as a sale (C-30)."""

from datetime import date
from decimal import Decimal
from types import SimpleNamespace

from billing.services.credit_notes import credit_deadline, line_rest, line_share, note_total


def line(quantity, rate, cgst="0", sgst="0", igst="0", amount=None):
    taxable = Decimal(str(quantity)) * Decimal(str(rate))
    heads = Decimal(cgst) + Decimal(sgst) + Decimal(igst)
    return SimpleNamespace(quantity=Decimal(str(quantity)), rate=Decimal(str(rate)), unit="gms",
                           cgst=Decimal(cgst), sgst=Decimal(sgst), igst=Decimal(igst),
                           amount=Decimal(amount) if amount else taxable + heads)


def test_all_of_a_line_back_credits_it_as_stored():
    sold = line("18.400", "7400", igst="4084.80")
    got = line_share(sold, "18.400")
    assert got == {"taxable": Decimal("136160.00"), "cgst": 0, "sgst": 0,
                   "igst": Decimal("4084.80"), "amount": Decimal("140244.80")}


def test_part_of_a_line_credits_each_figure_in_its_share():
    sold = line("20.800", "7400", cgst="2308.80", sgst="2308.80")
    got = line_share(sold, "10.400")
    assert got["taxable"] == Decimal("76960.00")
    assert (got["cgst"], got["sgst"], got["igst"]) == (Decimal("1154.40"), Decimal("1154.40"), 0)
    assert got["amount"] == Decimal("79268.80")


def test_a_share_rounds_each_head_to_the_paisa():
    sold = line("3.000", "1000.33", cgst="45.01", sgst="45.01")
    got = line_share(sold, "1.000")
    assert got["taxable"] == Decimal("1000.33")
    assert got["cgst"] == got["sgst"] == Decimal("15.00")


def test_the_last_of_a_line_credits_what_its_earlier_notes_left():
    sold = line("3.000", "1000.444", cgst="45.02", sgst="45.02", amount="3091.372")
    first, second = line_share(sold, "1.000"), line_share(sold, "1.000")
    assert first["cgst"] == Decimal("15.01")  # a third rounded up: three of them were 45.03
    credited = [SimpleNamespace(quantity=Decimal("1"), rate=sold.rate, unit="gms", **share)
                for share in (first, second)]
    rest = line_rest(sold, credited)
    assert (rest["cgst"], rest["sgst"], rest["taxable"]) == (Decimal("15.00"), Decimal("15.00"), Decimal("1000.45"))
    assert first["taxable"] + second["taxable"] + rest["taxable"] == Decimal("3001.33")


def test_a_line_kept_at_its_own_taxable_credits_from_it():
    # A document's money stands (PR 2's ruling): the amount, not qty x rate.
    sold = line("2.000", "1000", cgst="30.15", sgst="30.15", amount="2070.30")
    got = line_share(sold, "2.000")
    assert got["taxable"] == Decimal("2010.00")
    assert got["amount"] == Decimal("2070.30")


def test_the_note_rounds_to_the_rupee_as_a_sale():
    assert note_total([Decimal("140244.80")]) == (Decimal("0.20"), Decimal("140245"))
    assert note_total([Decimal("100.49"), Decimal("0")]) == (Decimal("-0.49"), Decimal("100"))


def test_the_deadline_is_30_november_after_the_bills_financial_year():
    assert credit_deadline(date(2026, 11, 12)) == date(2027, 11, 30)
    assert credit_deadline(date(2027, 3, 31)) == date(2027, 11, 30)
    assert credit_deadline(date(2026, 4, 1)) == date(2027, 11, 30)
    assert credit_deadline(date(2026, 3, 31)) == date(2026, 11, 30)
