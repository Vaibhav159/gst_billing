"""The money of a credit note: goods that came back after a sale (C-30).

A note's line is a share of the bill's line that came back: the same rate and
the same heads, each worked out pro rata from what the bill stored and rounded
to the paisa, so a note for everything that came back credits exactly what was
charged. The last of a line, after earlier notes, credits what they left of it.
The note's total is rounded to the rupee as the bill's was.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal

from billing.tax_rules import line_taxable, rounded_bill, to_paise

ZERO = Decimal("0")


def line_share(line, quantity_back) -> dict:
    """What ``quantity_back`` of a ``line`` is worth: its taxable value,
    heads and amount. All of it back credits the line as stored; part of it,
    each figure in the same share."""
    quantity_back = Decimal(str(quantity_back or 0))
    quantity = Decimal(str(line.quantity or 0))
    taxable = line_taxable(line)
    heads = [Decimal(str(getattr(line, head) or 0)) for head in ("cgst", "sgst", "igst")]
    if quantity_back == quantity or quantity == 0:
        cgst, sgst, igst = heads
    else:
        share = quantity_back / quantity
        taxable = to_paise(taxable * share)
        cgst, sgst, igst = (to_paise(head * share) for head in heads)
    return {"taxable": taxable, "cgst": cgst, "sgst": sgst, "igst": igst,
            "amount": taxable + cgst + sgst + igst}


def line_rest(line, credited) -> dict:
    """The last of a ``line``, all that earlier notes' lines ``credited`` left
    of it: what is left of its taxable value and of each head, so its notes
    add up to the line exactly. Shares rounded each to the paisa credited
    paise more tax than was charged (R1-F7)."""
    taxable = line_taxable(line) - sum((line_taxable(c) for c in credited), ZERO)
    cgst, sgst, igst = (Decimal(str(getattr(line, head) or 0)) - sum((getattr(c, head) or 0 for c in credited), ZERO)
                        for head in ("cgst", "sgst", "igst"))
    return {"taxable": taxable, "cgst": cgst, "sgst": sgst, "igst": igst,
            "amount": taxable + cgst + sgst + igst}


def note_total(amounts) -> tuple[Decimal, Decimal]:
    """A note's ``(round_off, total)`` for its lines' amounts: to the rupee,
    as a sale is (B-42)."""
    return rounded_bill(sum((Decimal(str(a)) for a in amounts), ZERO))


def credit_deadline(bill_date: date) -> date:
    """The last day a note can lower the GST of a sale made on ``bill_date``:
    30 November after the end of its financial year (CGST Act s.34(2), as
    amended by the Finance Act 2022). The annual return, if filed sooner, ends
    it sooner; the app doesn't know when that is filed."""
    fy_end_year = bill_date.year + 1 if bill_date.month >= 4 else bill_date.year
    return date(fy_end_year, 11, 30)
