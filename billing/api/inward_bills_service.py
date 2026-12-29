"""Pure, unit-testable helpers for the Inward Bills module.

Kept free of view/serializer concerns so the tax + validation rules can be
tested in isolation. Only ``find_duplicate`` (read-only) and ``lock_firms``
touch the DB.
"""

import re
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

from django.db.models.functions import Trim, Upper

from billing.constants import INVOICE_TYPE_INWARD
from billing.tax_rules import clean_gstin, has_gstin, split_tax

_CENT = Decimal("0.01")


def _r(value):
    """Round to 2 decimals, half-up (GST convention)."""
    return Decimal(value).quantize(_CENT, rounding=ROUND_HALF_UP)


def resolve_tax(taxable, rate, intra):
    """Split a line's tax, taxable * rate to the paisa, as every door splits it (tax_rules.split_tax).

    intra-state -> CGST its half rounded up, SGST the rest, IGST 0. Each head
    rounded apart, Rs 16.49 was 8.24 + 8.24, a paisa of credit off the same bill
    through AI import (full review of PR 2, R1-S2).
    inter-state -> IGST the tax, CGST == SGST == 0.
    Returns ``(cgst, sgst, igst)`` in whole paise.
    """
    return split_tax(Decimal(taxable) * Decimal(rate), not intra)


def compute_lines(lines, intra):
    """Compute tax + tax-inclusive amount for each line.

    Each input line is a dict with at least ``taxable`` and ``rate``. Returns
    ``(lines_out, total)`` where every line gains ``cgst/sgst/igst/amount`` and
    ``total == sum(amount)``. A printed total's rounding is the bill's
    round-off, not any line's (B-42).
    """
    out = []
    for ln in lines:
        taxable = Decimal(ln["taxable"])
        rate = Decimal(ln["rate"])
        cgst, sgst, igst = resolve_tax(taxable, rate, intra)
        amount = _r(taxable + cgst + sgst + igst)
        out.append(
            {**ln, "taxable": taxable, "rate": rate,
             "cgst": cgst, "sgst": sgst, "igst": igst, "amount": amount}
        )
    total = sum((line["amount"] for line in out), Decimal("0.00"))
    return out, total


def gstin_matches(bill_gstin, firm_gstin):
    """True only when both GSTINs are present and equal (case-insensitive).

    An empty ``bill_gstin`` (B2C / unregistered bill) never matches — that is
    what the our-GSTIN warning keys off.
    """
    return (
        bool(bill_gstin)
        and bool(firm_gstin)
        and str(bill_gstin).strip().upper() == str(firm_gstin).strip().upper()
    )


def gstin_conflict(party, gstin, given="this bill's GSTIN is", who="the supplier"):
    """Why a bill carrying `gstin` can't be booked on `party`, found by name.

    A trade name can hold a registration in each state, and a scan can misread
    a GSTIN. Booked on a record with another GSTIN, the bill's head and its
    credit followed that GSTIN instead of the bill's (review of M26).
    `given` and `who` word it for a file of customers, not a bill (re-review
    of P2-G3a's fix round 2, S-1), and `who` for a sale, whose party is its
    buyer (re-review 3 of P2-G3a, S-a).
    """
    on_file = clean_gstin(getattr(party, "gst_number", ""))
    gstin = clean_gstin(gstin)
    if gstin and on_file and gstin != on_file:
        return (
            f"{party.name} is on file with GSTIN {on_file}, but {given} {gstin}. "
            f"If the GSTIN was misread, correct it; if this is another branch, give {who} its own name."
        )
    return None


def inward_number_key(number):
    """A supplier's bill number spelt one way: upper-case letters and digits.

    "SJ-101" typed on the inward form and "SJ/101" read by AI or the GSTR-2A
    file are the same bill (M28). A separator between two digits is kept, as
    "-": with every separator stripped, 12-3 and 1-23 were one bill.
    """
    marked = re.sub(r"(?<=\d)[^0-9A-Z]+(?=\d)", "\0", str(number or "").upper())
    return re.sub(r"[^0-9A-Z\0]", "", marked).replace("\0", "-")


def supplier_key(supplier):
    """Who issued a bill: the supplier's GSTIN, or its record when it has none.

    By GSTIN so the same registration on two customer records (made by two
    different import paths) is one supplier.
    """
    gstin = clean_gstin(getattr(supplier, "gst_number", ""))
    return ("gstin", gstin) if gstin else ("id", supplier.pk)


def fy_start(day):
    """1 April of the financial year `day` falls in, or None when it won't parse."""
    if isinstance(day, str):
        from django.utils.dateparse import parse_date

        try:
            day = parse_date(day.strip())
        except ValueError:
            day = None
    if not day:
        return None
    return date(day.year if day.month >= 4 else day.year - 1, 4, 1)


def gstin_firms(business):
    """The firms whose purchases are one book with a firm's (`business`, the firm or its id): every firm of its GSTIN,
    as gstin_key reads it, since input credit is claimed by the GSTIN. With two firms of one GSTIN (RR-1's twin of a
    renamed firm, an earlier doubling, a branch under the head firm's registration), a supplier's bill on file under one
    was booked again under the other by the bill form, Add Inward Bill and Read bill photos, its credit twice, while
    bulk import refused it (the walkthrough re-check's WK-2). A firm with no GSTIN, or a placeholder, is only itself.
    Their ids, as a list or a subquery."""
    from django.db.models import Value
    from django.db.models.functions import Replace

    from billing.models import Business

    firm = (business if isinstance(business, Business)
            else Business.objects.filter(pk=business).only("id", "gst_number").first())
    if firm is None:
        return [business]
    key = gstin_key(firm.gst_number)
    if not has_gstin(key):
        return [firm.pk]
    return (Business.objects.annotate(spelt=Upper(Replace("gst_number", Value(" "), Value(""))))
            .filter(spelt=key).values_list("id", flat=True))


def find_duplicate(business, invoice_number, supplier=None, invoice_date=None, exclude_id=None):
    """Return an existing purchase that is really the same bill, or None.

    The one rule for every inward door: inward bills, AI import, GSTR-2A
    import and bulk import each had their own, so "SJ-101" from one and
    "SJ/101" from another both counted, ITC and all (M28). Any firm of the
    business's GSTIN (gstin_firms, WK-2), the same supplier (supplier_key),
    the same number once spelt one way, the same FY. Supplier numbering is
    the supplier's own: two suppliers' "001" are two bills, and so is next
    year's "001" when a series restarts in April. ``exclude_id`` leaves out
    the bill being edited. The bill comes with its firm, for the words: a
    refusal names the firm it is on file under.
    """
    from billing.models import Invoice

    key = inward_number_key(invoice_number)
    if not key:
        return None
    qs = Invoice.objects.defer("source_file", "source_preview").select_related("business").filter(
        business_id__in=gstin_firms(business), type_of_invoice=INVOICE_TYPE_INWARD,
    )
    if exclude_id:
        qs = qs.exclude(pk=exclude_id)
    if supplier is not None:
        kind, value = supplier_key(supplier)
        if kind == "gstin":
            # As clean_gstin reads it: a GSTIN on file with stray spaces is the
            # same supplier. The GSTIN on the bill, as the data-quality count
            # reads it: the record's may have changed since (B-27).
            qs = qs.annotate(supplier_gstin=Upper(Trim("party_gstin"))).filter(supplier_gstin=value)
        else:
            qs = qs.filter(customer=supplier)
    start = fy_start(invoice_date) if invoice_date else None
    if start:
        qs = qs.filter(invoice_date__range=(start, date(start.year + 1, 3, 31)))
    return next((inv for inv in qs.order_by("id") if inward_number_key(inv.invoice_number) == key), None)


def lock_firms(ids=None):
    """Lock firms' rows for a purchase's duplicate check and its write, and return them, by id. Every purchase door
    takes it, in one order, before it asks find_duplicate: AI import's lock (A-14) stopped only a second AI create, and
    one purchase saved on Add Inward Bill while AI import created it, or two bulk imports of one sheet, booked it twice,
    its credit twice (full review of PR 2, R1-I4). ``ids`` None locks every firm (the table is a few rows); a door
    taking two takes them together, by id, so two such doors can't wait on each other. FOR NO KEY UPDATE: the bill
    form's saves, which take no lock, don't wait on it. Inside the caller's transaction; SQLite takes no row locks.
    The other firms of each one's GSTIN are locked with it, since its duplicate check reads their purchases too (WK-2),
    and only the firms asked for are returned."""
    from billing.models import Business

    firms = Business.objects.select_for_update(no_key=True).order_by("id")
    if ids is None:
        return list(firms)
    wanted = [i for i in ids if i not in (None, "")]
    books = [pk for i in wanted for pk in gstin_firms(i)]
    asked = {str(i) for i in wanted}
    return [firm for firm in firms.filter(pk__in=[*wanted, *books]) if str(firm.pk) in asked]


def gstin_key(value):
    """A GSTIN as two are compared: upper-cased, every space out ("08vrhfa 2322d1zi" is 08VRHFA2322D1ZI)."""
    return "".join(str(value or "").split()).upper()


def firm_of_gstin(firms, gstin, name):
    """The firm on file a file's firm is by its GSTIN (the audit rerun's O-1), as (firm, sharing, clash).

    One firm of that GSTIN is that firm, whatever the file names it: a backup made before a rename names the old name,
    and the restore made a second firm of it, the firm's whole book booked again under it. But not when another firm on
    file has the file's exact name: then (None, [], (the GSTIN's firm, the named one)), and neither is taken. A
    backup's KIRAN carrying a GSTIN that is MEERA's now (copied by mistake and corrected since) was taken as MEERA, and
    KIRAN's bills were booked again under her (the scoped re-check's RR-4). Two or more firms of the GSTIN (a book
    doubled so before this rule, or a branch kept on purpose under one registration) give the one the file names
    exactly, else (None, every firm of the GSTIN, None): the newest was taken, quietly. (None, [], None) when no firm
    has it. Names compared case and spaces aside; GSTINs as gstin_key reads them. Mirrored by firmOfGstin in
    src/utils/gstin.ts."""
    key = gstin_key(gstin)
    wanted = " ".join(str(name or "").split()).casefold()
    named = [firm for firm in firms if wanted and " ".join(firm.name.split()).casefold() == wanted]
    sharing = [firm for firm in firms if key and gstin_key(firm.gst_number) == key]
    if len(sharing) > 1:
        named = [firm for firm in sharing if firm in named]
        return (named[0], [], None) if len(named) == 1 else (None, sharing, None)
    if sharing and named and sharing[0] not in named:
        return None, [], (sharing[0], named[0])
    return (sharing[0] if sharing else None), [], None


def shared_gstin_words(gstin, sharing):
    """The start of a refusal for a GSTIN several firms share: "two firms have GSTIN … (A, B)"."""
    count = "two" if len(sharing) == 2 else str(len(sharing))
    return f"{count} firms have GSTIN {gstin_key(gstin)} ({', '.join(firm.name for firm in sharing)})"
