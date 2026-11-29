"""One builder for invoice lines (audit F1).

Invoice create and update, the AI importer, the CSV importer and the model
helper each carried their own copy of "turn a payload into LineItem rows",
with different money contracts: which interstate rule decided the head, whether
the client's amount was trusted, what the default rate was. The same payload
produced different tax heads depending on which door it entered — the
mechanism behind A3, A7 and A11.

There is now one contract:

* direction comes from ``supply_interstate(invoice)``: the sale's own place of
  supply when it records one, else the buyer's State against the firm's;
* the rate goes through the slab allowlist (``normalize_rate``), so a stray
  percent or a pre-fix ``0.25`` cannot bill 25%;
* ``source="form"`` trusts the client's tax-inclusive ``amount`` (checked
  against qty x rate within ``LINE_MONEY_TOLERANCE``, and the tax against the
  rate) and re-files the client's heads on the correct side — the split is
  advisory;
* every other source derives tax = qty x rate x rate and splits it itself,
  in whole paise as the form does (``split_tax``).

Instances are returned unsaved so callers can ``bulk_create`` them and skip the
per-line resync signal; the running total comes back with them.
"""

from __future__ import annotations

from collections.abc import Iterable
from decimal import Decimal
from typing import Literal

from billing.constants import GST_TAX_RATE
from billing.tax_rules import (
    check_line_figures,
    check_line_money,
    check_tax_rate,
    no_quantity,
    no_quantity_words,
    normalize_rate,
    normalize_tax_heads,
    split_tax,
    supply_interstate,
    to_paise,
    within_weight_rounding,
)

Source = Literal["form", "ai", "csv", "api"]

ZERO = Decimal("0")


def _dec(value, default="0") -> Decimal:
    return Decimal(str(value if value not in (None, "") else default))


def rate_for_product(product) -> Decimal:
    """The product master's rate through the allowlist, or the default slab.

    Resolved so a master row still holding a pre-fix ``0.25`` does not put 25%
    tax on a new line.
    """
    if product is None:
        return GST_TAX_RATE
    return normalize_rate(product.gst_tax_rate, assume="fraction")


def known_unit(raw) -> str:
    """A unit as the app spells it ("Cts" is "ct"), or "" for none it knows (A-15)."""
    from billing.constants import UNIT_ALIASES

    return UNIT_ALIASES.get(str(raw or "").strip().lower().rstrip("."), "")


# What a bill or sheet writes where a line has no unit: kept as the unit, its
# product's was lost and GSTR-1 filed the line as OTH (review of P2-G1, N3).
_NO_UNIT = {"-", "--", "—", "–", "na", "n/a", "n.a", "nil", "none", "null"}


def given_unit(item) -> str:
    """The line's unit as given, or "" for none: a placeholder is none."""
    given = str(item.get("unit") or "").strip()
    return "" if given.lower().rstrip(".") in _NO_UNIT else given


def _default_units(items) -> tuple[dict, dict]:
    """The default units of the products named on lines with no unit:
    ``({name: unit}, {lower-cased name: unit})``, the exact name first, as bulk
    import looks a product up (A-15): read or imported, every such line was
    stored in grams, the product's carats and counts lost. One query, none
    when every line has its unit."""
    from django.db.models.functions import Lower

    from billing.models import Product

    names = {str(item.get("product_name") or "").strip().lower() for item in items if not given_unit(item)}
    names.discard("")
    if not names:
        return {}, {}
    found = list(Product.objects.annotate(lname=Lower("name")).filter(lname__in=names)
                 .order_by("name").values_list("name", "default_unit"))
    by_lower = {}
    for name, unit in found:
        by_lower.setdefault(name.lower(), unit)
    return dict(found), by_lower


def _line_unit(item, exact_units, lower_units) -> str:
    """A line's unit: as given, spelled the app's way ("Cts" is ct) or kept as
    given when the app doesn't know it ("Pkt": turned into grams, an edit
    rewrote a restored line, review of P2-G1, M4); with none, its product's,
    else grams (A-15)."""
    given = given_unit(item)
    if given:
        return known_unit(given) or given[:20]
    name = str(item.get("product_name") or "").strip()
    return exact_units.get(name) or lower_units.get(name.lower()) or "gms"


def build_line_items(
    invoice,
    items: Iterable[dict],
    *,
    source: Source,
    default_rate: Decimal | None = None,
    kept: dict | None = None,
) -> tuple[list, Decimal]:
    """Return ``(unsaved LineItem rows, total)`` for ``items`` on ``invoice``.

    ``kept`` maps the id of each line the invoice holds now to that line. A form
    item naming one (``stored_line_id``) with the same quantity, rate and GST
    rate keeps that line's money (review of B-12).
    """
    from billing.models import LineItem  # models imports this module's helper

    interstate = supply_interstate(invoice)
    workspace_id = getattr(invoice, "workspace_id", None) or 1
    items = list(items)
    exact_units, lower_units = _default_units(items)
    lines: list = []
    total = ZERO
    unweighed = []
    for n, item in enumerate(items, start=1):
        qty = _dec(item.get("quantity"), "1" if source == "form" else "0")
        rate = _dec(item.get("rate"))
        raw_rate = item.get("gst_tax_rate")
        # Only a rate that is absent takes the default: an explicit 0 is an
        # exempt line, and defaulting it billed 3% (M19).
        if raw_rate in (None, "") and default_rate is not None:
            raw_rate = default_rate
        gst_rate = normalize_rate(raw_rate or 0, assume="fraction")
        net = qty * rate

        old = None
        stored_id = str(item.get("stored_line_id") or "") if source == "form" else ""
        if stored_id:
            # Each stored line once, and only this bill's: one that isn't here
            # means the bill was saved since it was opened, on another device.
            old = (kept or {}).pop(stored_id, None)
            if old is None:
                from rest_framework.exceptions import ValidationError

                raise ValidationError({"line_items": (
                    "This bill changed since you opened it, perhaps on another device. "
                    "Reload it and make your change again."
                )})
        if (
            old is not None
            and (qty, rate, gst_rate) == (old.quantity, old.rate, old.gst_tax_rate)
            and within_weight_rounding(old)
        ):
            # An edit that left this stored line as it was keeps its money. A
            # supplier's bill read with a 4-decimal weight is stored at the
            # bill's taxable while its weight rounds to 3 decimals: worked out
            # again, any edit moved it off the supplier's GSTR-1. Its tax moves
            # to the other heads only if the supply's direction changed.
            amount = old.amount
            stored_inter = bool(old.igst) and not (old.cgst or old.sgst)
            stored_intra = not old.igst
            if (stored_inter and not interstate) or (stored_intra and interstate):
                cgst, sgst, igst = normalize_tax_heads(old.cgst, old.sgst, old.igst, interstate)
            else:
                cgst, sgst, igst = old.cgst, old.sgst, old.igst
        elif source == "form" and no_quantity(qty):
            # A new or changed line of -1, from a script or an old tab, was booked with negative tax, cutting the
            # credit or the output tax, and a 0 as a Rs 0 line, as W-12 found on Add Inward Bill (the walkthrough
            # re-check's WK-5). Each named, in W-12's words, once the others are read. The page sends 1 for a 0.
            unweighed.append(n)
            continue
        elif source == "form":
            # The form asks for at most 3 decimals; anything sent with more
            # would be rounded on save while the amount kept it (B-12). A
            # document's lines keep the document's money: a supplier's bill
            # must match its GSTR-1, a sale the paper the buyer holds.
            check_line_figures(item, qty, rate)
            amount = _dec(item.get("amount"), str(net))
            check_line_money(item, qty, rate, amount)
            check_tax_rate(item, net, gst_rate)
            cgst, sgst, igst = normalize_tax_heads(
                _dec(item.get("cgst")), _dec(item.get("sgst")), _dec(item.get("igst")), interstate
            )
        else:
            # The form's arithmetic, so every door books the same paise: the
            # taxable and the tax rounded to the paisa, the tax split exactly.
            net = to_paise(net)
            cgst, sgst, igst = split_tax(net * gst_rate, interstate)
            amount = net + cgst + sgst + igst

        total += amount
        lines.append(
            LineItem(
                invoice=invoice,
                customer_id=invoice.customer_id,
                workspace_id=workspace_id,
                product_name=(item.get("product_name") or "")[:255] or "Item",
                hsn_code=item.get("hsn_code") or "",
                gst_tax_rate=gst_rate,
                quantity=qty,
                rate=rate,
                cgst=cgst,
                sgst=sgst,
                igst=igst,
                amount=amount,
                unit=_line_unit(item, exact_units, lower_units),
            )
        )
    if unweighed:
        from rest_framework.exceptions import ValidationError

        raise ValidationError({"line_items": no_quantity_words(unweighed)})
    return lines, total
