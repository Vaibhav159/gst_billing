"""When a customer's edit reaches the bills made out to them (B-27, C-02, C-23).

Each bill keeps its party's name, address, GSTIN and State as the bill was
made. An edit to the customer reaches a bill only in a month not filed and
locked, only for the details that changed, and only where the bill still
carries the old value: a bill a merge moved, or one made before an earlier
change, keeps its own (review of D-04).

A fill-in reaches those bills by itself: an address that was blank, a GSTIN
that was blank, a placeholder or broken, a State that was blank or unknown.
So does the same detail written another way: in capitals, with other spaces,
"&" for "AND". A real change (a valid GSTIN or a known State for another, a
new name or address) may be a correction or a move, so it reaches them only
when the customer form says it was a mistake.
"""

from types import SimpleNamespace

from django.db.models import Exists, OuterRef
from django.db.models.functions import ExtractMonth, ExtractYear

from billing.tax_rules import clean_gstin, gstin_problem, normalize_state_name, state_name_code

# Each copied field of the bill, and the customer's field it copies.
PARTY_FIELDS = {"party_name": "name", "party_address": "address", "party_gstin": "gst_number", "party_state": "state_name"}

# Each copied detail as the customer form's question names it.
NAMES = {"party_name": "name", "party_address": "address", "party_gstin": "GSTIN", "party_state": "State"}


def is_fill(field, old):
    """Whether replacing `old` in this field fills in what was missing."""
    from billing.models import get_state_code_from_state_name

    old = (old or "").strip()
    if field == "party_address":
        return not old
    if field == "party_gstin":
        return not clean_gstin(old) or bool(gstin_problem(old))
    if field == "party_state":
        return not old or get_state_code_from_state_name(old.upper()) in ("", None)
    return False


def is_same(field, old, new):
    """Whether `old` and `new` are one detail written two ways."""
    old, new = (old or "").strip(), (new or "").strip()
    if field == "party_gstin":
        return bool(clean_gstin(old)) and clean_gstin(old) == clean_gstin(new)
    if field == "party_state":
        # An older name and today's are one State: "ORISSA" put right as "ODISHA" (the audit rerun's NEW 10).
        return normalize_state_name(old) == normalize_state_name(new) or state_name_code(old) == state_name_code(new) != ""
    return " ".join(old.split()).casefold() == " ".join(new.split()).casefold()


def needs_no_asking(field, old, new):
    """Whether replacing `old` with `new` reaches bills by itself: a fill-in, or the same detail written another way."""
    return is_fill(field, old) or is_same(field, old, new)


def changes(before, customer):
    """{bill field: (old, new)} for the copied details `customer` changed from `before` (its customer fields)."""
    found = {}
    for field, source in PARTY_FIELDS.items():
        old, new = before.get(source) or "", getattr(customer, source) or ""
        if old != new:
            found[field] = (old, new)
    return found


def on_bill(invoice):
    """The party as on the bill, with its customer's id, for the rules that
    read a customer (supplier_key, itc_refusal); the record for a bill with no
    copy. None without a customer."""
    if not invoice.customer_id:
        return None
    if not invoice.party_name:
        return invoice.customer
    return SimpleNamespace(pk=invoice.customer_id, **vars(invoice.party))


def listed(parts):
    """ "a", "a and b", "a, b and c"."""
    return parts[0] if len(parts) == 1 else f"{', '.join(parts[:-1])} and {parts[-1]}"


def undo_reach(customer, reached, changes):
    """Put back the bills a customer's edit reached, as its undo puts back the
    record (review of B-27): only those bills, in months still open, and only
    where they still carry what the edit wrote. `reached` is {bill field: ids},
    as the edit's audit entry keeps it; `changes` is that entry's
    {customer field: {"old", "new"}}."""
    from billing.cache import invalidate
    from billing.models import Invoice, LineItem

    put_back = 0
    for field, ids in reached.items():
        change = changes.get(PARTY_FIELDS[field]) or {}
        back = list(open_bills(customer).filter(id__in=ids, **{field: change.get("new") or ""}).values_list("id", flat=True))
        if back:
            put_back += Invoice.objects.filter(id__in=back).update(**{field: change.get("old") or ""})
    if put_back:
        invalidate(Invoice, LineItem)
    return put_back


def open_bills(customer):
    """The customer's bills in months not filed and locked for their firm, past cacheops."""
    from billing.models import FiledPeriod, Invoice

    filed = FiledPeriod.objects.filter(business_id=OuterRef("business_id"), year=OuterRef("_year"), month=OuterRef("_month"))
    return (
        Invoice.objects.nocache().filter(customer=customer)
        .annotate(_year=ExtractYear("invoice_date"), _month=ExtractMonth("invoice_date"))
        .filter(~Exists(filed))
    )
