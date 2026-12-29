"""Bulk invoice import (audit F2).

Moved verbatim out of ``BulkInvoiceImportView.post`` — a 500-line view
method — into a service with a thin view adapter, the reconciliation.py house
style. Behaviour is unchanged; the tests that reach the endpoint are the
contract.
"""

import contextlib
import logging
from datetime import date
from decimal import Decimal, InvalidOperation
from types import SimpleNamespace

from django.db import transaction
from django.utils.text import capfirst
from rest_framework import status
from rest_framework.response import Response

from billing.api.inward_bills_service import (
    firm_of_gstin,
    fy_start,
    gstin_conflict,
    gstin_key,
    inward_number_key,
    lock_firms,
    shared_gstin_words,
    supplier_key,
)
from billing.constants import INVOICE_TYPE_INWARD, INVOICE_TYPE_OUTWARD, normalize_payment_mode
from billing.models import AuditLog, Customer, Invoice, LineItem, Product
from billing.party import is_same, on_bill
from billing.period_lock import locked_period_or_none
from billing.services.line_items import given_unit, known_unit
from billing.tax_rules import (
    GST_SLABS,
    HEADS,
    LINE_MONEY_TOLERANCE,
    clean_gstin,
    default_place_of_supply,
    gstin_problem,
    has_gstin,
    is_one_lot,
    itc_refusal,
    normalize_rate,
    normalize_tax_heads,
    place_from_heads,
    place_of_supply_problem,
    rate_as_percent,
    rounded_bill,
    slab_names,
    slab_of_tax,
    split_tax,
    state_name_from_gstin,
    supply_direction_known,
    to_paise,
    unit_split,
    worked_out_place,
)

logger = logging.getLogger(__name__)


# A line's figures in words, as its messages name them: "qty 'ten'" was the row's own field (review of P2-G3a, S3).
FIGURE_WORDS = {"qty": "quantity", "taxable": "taxable value", "cgst": "CGST", "sgst": "SGST", "igst": "IGST"}


def _figure(item, key):
    """A line's figure as a Decimal ("1,00,000" reads as 100000), or a ValueError
    naming it. A value that isn't a number used to raise in the write phase: a
    500 that lost the good rows too (review of M11). Nor is "NaN" or "Infinity",
    though Decimal reads them: taken as figures, they raised in the money checks,
    "[<class 'decimal.InvalidOperation'>]" for the row (re-review 3 of P2-G3a, N-1)."""
    raw = item.get(key)
    if raw in (None, ""):
        return Decimal("0")
    try:
        figure = Decimal(str(raw).strip().replace(",", ""))
    except InvalidOperation:
        figure = None
    if figure is None or not figure.is_finite():
        raise ValueError(f"its {FIGURE_WORDS.get(key, key)} {raw!r} isn't a number")
    return figure


def _rate_in(raw):
    """A line's gstRate, the parser's percent field, as the stored fraction.
    "3%" is 3%; anything that isn't a rate is a ValueError naming it, as is
    "Infinity", which was read as off the slabs and booked at its tax's slab
    (round 4's concern; full review of PR 2)."""
    text = str(raw).strip()
    try:
        rate = normalize_rate(text[:-1].strip() if text.endswith("%") else raw, assume="percent")
    except (ArithmeticError, TypeError, ValueError):  # InvalidOperation, or a rate past Decimal's range
        rate = None
    if rate is None or not rate.is_finite():
        raise ValueError(f"its GST rate {raw!r} isn't a rate")
    return rate


def _tax_slab(item):
    """The slab a line's own tax is at (slab_of_tax), for a rate off the slabs: its CGST, SGST and IGST, when they come
    to more than 0, on its taxable value as build_lines books it (quantity x rate, else its taxable value, else its
    amount less that tax). None when it gives no tax, or a figure that isn't a number (refused as off the slabs)."""
    try:
        qty, rate, taxable, amount, *heads = (_figure(item, key) for key in ("qty", "rate", "taxable", "amount", *HEADS))
    except ValueError:
        return None
    tax = sum(heads)
    if tax <= 0:
        return None
    return slab_of_tax(qty * rate or to_paise(taxable if taxable > 0 else amount - tax), tax)


def _day(day):
    """A date as the messages give it, as the sheets type it: DD-MM-YYYY, not 2026-05-10 (review of P2-G3a, S3)."""
    return day.strftime("%d-%m-%Y")


def _row_place(inv_data, business, customer):
    """A sale row's place of supply and why it can't be used (review of B-05).

    A restored backup's own place, else the one the row's heads give: the bill
    as issued is what the returns must match. A head that isn't a number is
    left to the line checks, which name it. A row with neither is supplied
    where the goods were handed over, as AI import and the bill form take it
    (default_place_of_supply): a Kerala walk-in at a Chhattisgarh shop was
    booked IGST by its address, not CGST + SGST at the counter (P2-G4 review,
    M-7).
    """
    place = str(inv_data.get("placeOfSupply") or "").strip()
    if place:
        return place, place_of_supply_problem(place)
    heads = dict.fromkeys(HEADS, Decimal("0"))
    for item in inv_data.get("items", []):
        for head in HEADS:
            with contextlib.suppress(ValueError):
                heads[head] += _figure(item, head)
    # Worked out, a place the file doesn't state can't be refused for it: the Centre's 99 is stored as none (the
    # place-99 ruling, full review of PR 2).
    if not any(heads.values()):
        return worked_out_place(default_place_of_supply(business, customer)), ""
    return worked_out_place(place_from_heads(business, customer, heads["cgst"], heads["sgst"], heads["igst"])), ""


def _row_round_off(inv_data, lines, lots=Decimal("0"), sale=False):
    """The row's round-off (B-42), what's wrong with it, if anything, and what
    to say of its total: as the file gives it (a restore sends what the bill
    holds); else its total less its lines when that is a rounding, within Rs 1
    (a sheet's rupee totals); else, for a sale, its rounding to the rupee, as
    the bill form rounds it; else none, the total following the lines as it
    always has here.
    Plus `lots`: what its GSTR-2A lots held past their taxable value and tax,
    booked apart (build_lines). The round-off and the total it makes must fit
    their columns: bulk_create checks nothing, and past them the whole import
    was a 500 (review of G8, M5 and N3)."""
    booked = sum((line["amount"] for line in lines), Decimal("0"))
    round_off, problem, note = _file_round_off(inv_data, booked + lots, sale)
    if problem:
        return Decimal("0"), problem, ""
    round_off += lots
    limit = _column_limit(Invoice, "round_off")
    if abs(round_off) >= limit:
        return Decimal("0"), f"its round-off {round_off} is too large.", ""
    if abs(booked + round_off) >= _column_limit(Invoice, "total_amount"):
        return Decimal("0"), f"its total {booked + round_off} is too large.", ""
    return round_off, "", note


def _column_limit(model, name):
    """The first magnitude a decimal column can't hold."""
    column = model._meta.get_field(name)
    return 10 ** (column.max_digits - column.decimal_places)


def _file_round_off(inv_data, lines_total, sale=False):
    """The round-off the row gives, else its total's rounding within Rs 1,
    else a sale's rounding, else none; what's wrong with a given one; and what
    to say of a total it doesn't use."""
    given = inv_data.get("roundOff")
    if given not in (None, ""):
        try:
            round_off = Decimal(str(given))
        except InvalidOperation:
            round_off = None
        if round_off is None or not round_off.is_finite():
            return Decimal("0"), f"its round-off '{given}' isn't a number.", ""
        if abs(round_off) >= _column_limit(Invoice, "round_off"):
            return Decimal("0"), f"its round-off '{given}' is too large.", ""
        return round_off, "", ""
    # A sale rounds to the rupee, as the bill form rounds it (B-42): a sheet's
    # sale with no total column stayed at the paisa (review of G8, S3), and so
    # did one whose total the app's Excel parser worked out from its lines, as
    # it says (P2-G1, I2). A purchase keeps its supplier's total, and has none
    # here.
    rounding = rounded_bill(lines_total)[0] if sale else Decimal("0")
    if inv_data.get("total") in (None, "") or inv_data.get("totalFromSheet") is False:
        return rounding, "", ""
    try:
        total = Decimal(str(inv_data.get("total")))
    except InvalidOperation:
        total = None
    if total is not None and total.is_finite() and abs(total - lines_total) <= 1:
        return total - lines_total, "", ""
    # Past a rupee, or not a number: booked at its lines, a sale rounded as with
    # no total, and said. It was dropped unsaid, the sale left at the paisa,
    # while the review and the import summary showed the sheet's total (full
    # review of PR 2, R1-M4). Refused, a sheet whose first row holds a line's
    # total, not the bill's, wouldn't import.
    why = (f"its total {total:.2f} is Rs {abs(total - lines_total):.2f} from its lines ({lines_total:.2f})"
           if total is not None and total.is_finite() else f"its total '{inv_data.get('total')}' isn't a number")
    return rounding, "", f"{why}. Booked at its lines{', rounded to the rupee' if sale else ''}."


# A bill's e-way details (D-05) by the names the import rows use: a restore sends what the backup holds.
# The distance column is a 32-bit integer.
MAX_DISTANCE_KM = 2**31 - 1
ROW_EWAY = {"ewayBillNumber": "eway_bill_number", "transporterName": "transporter_name",
            "transporterGstin": "transporter_gstin", "vehicleNumber": "vehicle_number", "vehicleType": "vehicle_type",
            "transportMode": "transport_mode"}
# What the e-way form's save refuses that a row leaves out, keeping its bill: how a note names it, and why.
EWAY_LEFT_OUT = {"vehicle_type": ("vehicle type", "the e-way form doesn't offer it"),
                 "transport_mode": ("transport mode", "the e-way form doesn't offer it"),
                 "transporter_gstin": ("transporter GSTIN", "it isn't a GSTIN")}


def _row_date(inv_data):
    """The row's date, and why it isn't one, if it isn't (A-02): an Excel date
    cell came as "45184-01-01", and its raw text, sent to the batch queries, was
    a 500 that refused every row of the sheet."""
    raw = str(inv_data.get("invoice_date") or "").strip()
    if not raw:
        return None, "it has no date."
    try:
        return date.fromisoformat(raw), ""
    except ValueError:
        return None, f"its date '{raw}' isn't a date. Type it in the sheet as DD-MM-YYYY."


def _row_eway(inv_data):
    """The row's e-way details as Invoice fields, what the columns can't hold, if anything, and what was left out.

    A value the e-way form's own save refuses (its serializer: a vehicle type or transport mode it doesn't offer, a
    mistyped transporter GSTIN) is left out, the column's default kept, and said. Stored, it showed in the form as
    "Regular" or "Road" while the form sent it, and the save refused a value the user couldn't see (review of G4, M5);
    refused, a backup's bill saved before that save checked them was lost on restore. bulk_create runs no checks of its
    own; a row without them (an Excel sheet) keeps the columns' defaults."""
    # Here, as the serializers module reads this one's MAX_DISTANCE_KM.
    from billing.api.serializers import EwayBillSerializer

    fields = {}
    for key, name in ROW_EWAY.items():
        value = str(inv_data.get(key) or "").strip()
        column = Invoice._meta.get_field(name)
        if len(value) > column.max_length:
            return {}, f"{capfirst(column.verbose_name)} '{value}' is longer than {column.max_length} characters.", []
        if value:
            fields[name] = value
    distance = inv_data.get("distanceKm")
    if distance not in (None, ""):
        try:
            km = int(str(distance).strip())
        except ValueError:
            return {}, f"Distance (KM) '{distance}' isn't a whole number.", []
        if km < 0:
            return {}, f"Distance (KM) '{distance}' can't be below 0.", []
        if km > MAX_DISTANCE_KM:
            return {}, f"Distance (KM) '{distance}' is too large.", []
        fields["distance_km"] = km
    left_out = []
    checked = EwayBillSerializer(data=fields, partial=True)
    if not checked.is_valid():
        for name, said in checked.errors.items():
            if name not in EWAY_LEFT_OUT:
                return {}, f"{capfirst(Invoice._meta.get_field(name).verbose_name)} {said[0]}", []
            label, why = EWAY_LEFT_OUT[name]
            left_out.append(f'{label} "{fields.pop(name)}" left out ({why}).')
        checked = EwayBillSerializer(data=fields, partial=True)
        checked.is_valid(raise_exception=True)
    # Kept as that save keeps them: a transporter GSTIN in capitals, a placeholder ("NA") as none.
    return dict(checked.validated_data), "", left_out


# The bill's own copy of its party (B-27) by the names the import rows use: a restore sends what the bill kept, which
# its record may have changed since, or a merge (review of PR 1, I4).
ROW_PARTY = {"partyName": ("party_name", "Party name"), "partyAddress": ("party_address", "Party address"),
             "partyGstin": ("party_gstin", "Party GSTIN"), "partyState": ("party_state", "Party State")}


def _row_party(invoice, inv_data):
    """Put back the party as the bill kept it, and what the columns can't
    hold, if anything. A row without it (a sheet, a backup from before the
    copy) keeps the record's, copied already. A GSTIN that isn't one stays the
    record's: it would file a B2B row the portal refuses."""
    for key, (field, label) in ROW_PARTY.items():
        if inv_data.get(key) is None:
            continue
        value = str(inv_data[key]).strip()
        longest = Invoice._meta.get_field(field).max_length
        if len(value) > longest:
            return f"{label} '{value[:40]}…' is longer than {longest} characters."
        if field == "party_gstin" and value and gstin_problem(value):
            continue
        setattr(invoice, field, value)
    return ""


def _inward_identity(business_id, supplier, number, day):
    """A purchase as find_duplicate sees it (M28), or None when it can't say."""
    key, start = inward_number_key(number), fy_start(day)
    return (business_id, supplier_key(supplier), start, key) if key and start else None


def _bill_gstin(inv_data, row_gstin, customer):
    """The GSTIN the bill will carry: a restore's own copy when it is one, else the row's, else its record's (B-27).
    Read off the record alone, a purchase whose supplier's GSTIN was corrected since was booked again, its credit
    with it (review of P2-G3a's fix round 2, N1)."""
    copy = str(inv_data.get("partyGstin") or "").strip()
    copy = "" if gstin_problem(copy) else clean_gstin(copy)
    return copy or clean_gstin(row_gstin) or clean_gstin(customer.gst_number)


def _on_file(inv, firm):
    """A bill on file as the duplicate checks read it: its party as the bill has it (its record's, for a bill with no
    copy: B-27), its firm and that firm's name, and what it was, for the message."""
    party = on_bill(inv)
    return SimpleNamespace(pk=party.pk, name=party.name, gst_number=party.gst_number, firm=firm,
                           business_id=inv.business_id,
                           said=f"{inv.invoice_number or '(no number)'} of {_day(inv.invoice_date)} from {party.name}")


def _same_party(bill, customer, name, gstin):
    """Whether a bill on file is the row's party's: by its record, else by the bill's own copy, its name (case and
    spaces aside) or its GSTIN. After a rename or a merge the row finds the same party under a new record, and beside
    a case twin or a second record of one GSTIN, under the other: by the record alone, a restore over current data
    booked purchases again and refused the app's own sales (review of P2-G3a's fix round 2, N1 and N2). A name counts
    only when the GSTINs don't disagree: a trade name holds a registration in each State, and the Mumbai branch's bill
    1, typed under the name both branches print, was the Jaipur branch's (re-review of P2-G3a's fix round 2, M-1)."""
    on_file, row = clean_gstin(bill.gst_number), clean_gstin(gstin)
    return (bill.pk == customer.pk
            or (is_same("party_name", bill.name, name) and not (on_file and row and on_file != row))
            or is_same("party_gstin", bill.gst_number, gstin))


def _row_firm(name, gstin, firms, by_name):
    """The firm a row sent with none picked is booked under, else None and why, when it can say.

    By the GSTIN the row gives, upper-cased with the spaces out, else its name case aside. One firm of the GSTIN is
    that firm whatever the row names it, unless the name is another firm's (RR-4); two or more, the one it names
    exactly, else none, saying why (firm_of_gstin):
    the newest firm of a GSTIN took every row, and a restore after a rename booked the firm's whole book again under
    the firm its old name made (the audit rerun's O-1). A GSTIN that is none of ours is another firm's bill, by its
    exact name only (one whose GSTIN was corrected since the backup): an editor's restore of a backup holding AARAV
    JEWELLERS MUMBAI (27), a firm not in the book, booked Mumbai's sale under AARAV JEWELLERS (08), its CGST + SGST
    re-filed as IGST, with no word (full review of PR 2, R1-I2). With no GSTIN, a name inside a firm's (a tab that
    shortens it) is that firm only when it is one firm's. A name holding a firm's and more is no firm's, as the review
    reads it: the branch's row, AARAV JEWELLERS MUMBAI with no GSTIN, was booked under AARAV JEWELLERS (re-check
    RC1-2)."""
    key = name.lower()
    if has_gstin(gstin_key(gstin)):
        firm, sharing, clash = firm_of_gstin(firms, gstin, name)
        if sharing:
            return None, (f"{shared_gstin_words(gstin, sharing)}, and this row names "
                          f"{'neither' if len(sharing) == 2 else 'none of them'}: correct the firm's name in the file.")
        if clash:
            return None, (f"GSTIN {gstin_key(gstin)} is {clash[0].name}'s, but this row names {clash[1].name}, another "
                          "of your firms: correct the firm's name or GSTIN in the file.")
        firm = firm or by_name.get(key)
        return firm, "" if firm else f"its firm's GSTIN {gstin} ({name}) is none of ours. Add the firm, then import it again."
    if not key:
        return None, ""
    near = [firm for known, firm in by_name.items() if key in known]
    return by_name.get(key) or (near[0] if len(near) == 1 else None), ""


def run_bulk_import(request):
    if not request.data.get("invoices", []):
        return Response(
            {"error": "No invoices provided"},
            status=status.HTTP_400_BAD_REQUEST,
        )
    # One transaction, every firm locked before anything is looked up, as every
    # purchase door locks its firm: two imports of one sheet at once (Import
    # pressed again after a slow answer), or one beside Add Inward Bill or AI
    # import, both found no bill on file, and booked each purchase twice, its
    # credit twice. The bills on file were read before the transaction opened
    # (full review of PR 2, R1-I4).
    with transaction.atomic():
        return _import_rows(request, lock_firms())


def _import_rows(request, all_businesses):
    invoices_data = request.data.get("invoices", [])
    business_id = request.data.get("business_id")

    created_count = 0
    skipped_count = 0
    # Refusals, and bills on file already apart: a restore run again over what it restored was all "errors", which
    # the Backup page shows as a failed restore (review of P2-G3a, I1).
    errors = []
    already_on_file = []
    # What is said of a bill booked: a total it doesn't use (R1-M4).
    notes = []
    # Each bill by its place in the rows sent, for created_bills (review of P2-G3a, M9).
    row_of = {id(inv_data): n for n, inv_data in enumerate(invoices_data)}

    # ---------- PHASE 1: bulk lookups (one query each) ----------

    # Every business, locked by the caller (small table, usually <10 rows)
    biz_by_id = {b.pk: b for b in all_businesses}
    biz_by_name = {(b.name or "").lower(): b for b in all_businesses}
    # The books a bill is on file in: its firm's GSTIN, else the firm. One GSTIN files one return, so the same bill
    # (number, date and party) on file under any firm of it is on file, a purchase is its supplier's bill across them,
    # and a month filed for one is filed for all. By the firm alone, a second firm of a renamed firm's old name and
    # GSTIN (an old tab's restore, "Warn, then allow", a script, an earlier doubling) took a restore's whole book
    # again, filed months included: 479 bills became 563 (the scoped re-check's RR-1). A sale's number series stays
    # each firm's, as the bill form numbers it: read across them, a branch kept under the head firm's GSTIN lost most
    # of its own book in a restore, each number the head firm used "another bill" (the walkthrough re-check's WK-1).
    books_of = {b.pk: gstin_key(b.gst_number) if has_gstin(gstin_key(b.gst_number)) else b.pk for b in all_businesses}
    firms_in = {}
    for b in all_businesses:
        firms_in.setdefault(books_of[b.pk], []).append(b.pk)

    forced_business = None
    if business_id:
        with contextlib.suppress(TypeError, ValueError):
            forced_business = biz_by_id.get(int(business_id))

    # Build customer lookup dicts in ONE query.
    # Customer table is small (~few hundred rows); fetching all is cheaper
    # than per-row .filter() calls.
    cust_by_gst = {}
    cust_by_pan = {}
    cust_by_name = {}
    for c in Customer.objects.all().only("id", "name", "gst_number", "pan_number"):
        # Only real GSTINs are keys: "URP" on file would have claimed every
        # walk-in a sheet typed "URP" for (H12).
        if has_gstin(c.gst_number):
            cust_by_gst[clean_gstin(c.gst_number)] = c
        if c.pan_number:
            cust_by_pan[c.pan_number.upper()] = c
        if c.name:
            cust_by_name[c.name.lower()] = c

    # Product master lookup. Two-tier so case-only duplicates in the
    # master (e.g. "GOLD COIN" 3% AND "gold coin" 12%) don't silently
    # apply the wrong tax rate based on DB iteration order.
    # exact-case wins → falls back to lowercase first-seen.
    product_by_exact = {}
    product_by_ci = {}
    for p in Product.objects.all().only("id", "name", "hsn_code", "gst_tax_rate", "default_unit").order_by("name"):
        if not p.name:
            continue
        if p.name not in product_by_exact:
            product_by_exact[p.name] = p
        ci_key = p.name.lower()
        if ci_key not in product_by_ci:
            product_by_ci[ci_key] = p

    def lookup_product(name):
        if not name:
            return None
        return product_by_exact.get(name) or product_by_ci.get(name.lower())

    # ---------- PRE-PASS: bulk-create new customers in ONE round-trip ----------
    # Walk all invoices, identify customer names that don't exist yet, dedupe,
    # bulk_create. Avoids N serial INSERTs when many invoices reference new
    # customers (saves ~700ms on a 10-new-customer import on Neon Singapore).
    needed_new = {}  # name_lower -> {name, gst, pan}
    # Every party this import makes, so one no bill of it took goes again: a refused row's party stayed on file,
    # linked to no firm, where AI import and Inward Bills now leave nothing (full review of PR 2, R1-M1).
    made, enrich = [], []
    for inv_data in invoices_data:
        cn = (inv_data.get("customerName") or "").strip()
        cg = (inv_data.get("customerGST") or "").strip()
        if not cn or ("(PAN)" not in cg and gstin_problem(cg)) or _row_date(inv_data)[1]:
            continue  # a mistyped GSTIN or date refuses the row below; no party for it
        key = cn.lower()
        # Already in cache (pre-existing)? skip
        if key in cust_by_name:
            continue
        clean_gst = ""
        clean_pan = ""
        if cg and cg not in ("-", ""):
            if "(PAN)" in cg:
                clean_pan = cg.replace("(PAN)", "").strip()
                if clean_pan.upper() in cust_by_pan:
                    continue
            else:
                clean_gst = clean_gstin(cg)
                if clean_gst in cust_by_gst:
                    continue
        needed_new[key] = {"name": cn, "gst": clean_gst, "pan": clean_pan}

    if needed_new:
        new_objs = [
            Customer(
                name=info["name"], gst_number=info["gst"],
                pan_number=info["pan"],
                state_name=state_name_from_gstin(info["gst"]) or None,
                workspace_id=1,
            ) for info in needed_new.values()
        ]
        Customer.objects.bulk_create(new_objs, batch_size=200)
        made.extend(new_objs)
        # Update caches with the freshly-created customers
        for c in new_objs:
            cust_by_name[c.name.lower()] = c
            if c.gst_number:
                cust_by_gst[c.gst_number] = c
            if c.pan_number:
                cust_by_pan[c.pan_number.upper()] = c

    # Bulk fetch existing invoices (for duplicate detection) keyed by
    # (business_id, invoice_number, invoice_date)
    wanted_inv_keys = set()
    for inv_data in invoices_data:
        inv_no = str(inv_data.get("invoiceNumber", "") or "")
        inv_date, problem = _row_date(inv_data)
        if not problem:
            wanted_inv_keys.add((inv_no, str(inv_date)))
    # Dedup key includes type_of_invoice — sales bill #1 and purchase bill #1
    # are different documents, even with the same number/date/firm.
    # Every bill of a key, each with its party: a sale on file of that number
    # and date to another party is a clash, not the same bill (below). Keyed
    # to one bill, the last read, two drafts of a day were each other's
    # (review of P2-G3a's fix round 2, N2).
    existing_invoice_keys = {}
    if wanted_inv_keys:
        inv_no_list = list({k[0] for k in wanted_inv_keys})
        inv_date_list = list({k[1] for k in wanted_inv_keys if k[1]})
        for inv in Invoice.objects.filter(
            invoice_number__in=inv_no_list,
            invoice_date__in=inv_date_list,
        ).select_related("customer").only("id", "invoice_number", "invoice_date", "business_id", "type_of_invoice",
                                           "party_name", "party_address", "party_gstin", "party_state",
                                           "customer__id", "customer__name", "customer__gst_number"):
            existing_invoice_keys.setdefault(
                (books_of.get(inv.business_id), str(inv.invoice_number), str(inv.invoice_date),
                 (inv.type_of_invoice or INVOICE_TYPE_OUTWARD).lower()), []
            ).append(_on_file(inv, biz_by_id[inv.business_id].name if inv.business_id in biz_by_id else ""))

    # Outward numbers on file in each FY (the database refuses a second
    # one, uniq_outward_number_per_business_fy). A row reusing one on another
    # date passed the duplicate check and failed the whole batch (M11).
    # Each firm's own series (WK-1), with the firm's name.
    numbers_used = {
        (inv.business_id, inv.invoice_number, fy_start(inv.invoice_date)):
            biz_by_id[inv.business_id].name if inv.business_id in biz_by_id else ""
        for inv in Invoice.objects.filter(
            type_of_invoice=INVOICE_TYPE_OUTWARD, invoice_number__in={k[0] for k in wanted_inv_keys if k[0]},
        ).only("business_id", "invoice_number", "invoice_date")
    }

    # Purchases already on file, by the one inward rule (M28), one query per
    # firm's books: "SJ-101" from the inward form is this sheet's "SJ/101". Each
    # with what it was, so a row skipped as a duplicate says which bill it matched.
    inward_seen = {}

    def inward_on_file(books):
        # The supplier as on each bill, as find_duplicate reads it (B-27).
        if books not in inward_seen:
            inward_seen[books] = {
                ident: f"{inv.invoice_number} of {_day(inv.invoice_date)} from {inv.party_name}"
                for inv in Invoice.objects.filter(business_id__in=firms_in[books], type_of_invoice=INVOICE_TYPE_INWARD)
                .only("invoice_number", "invoice_date", "customer", "party_name", "party_gstin")
                if (ident := _inward_identity(books, SimpleNamespace(pk=inv.customer_id, gst_number=inv.party_gstin),
                                              inv.invoice_number, inv.invoice_date))
            }
        return inward_seen[books]

    def build_lines(invoice, inv_data):
        """The invoice's lines as LineItem fields, why any can't be booked, and
        what its GSTR-2A lots held past their taxable value and tax.

        Run before the invoice is written: a line refused after its invoice had
        been created left a partial invoice counted as created, and the
        corrected sheet was then skipped as a duplicate (review of H9).
        """
        lines, problems, lots = [], [], Decimal("0")
        items = inv_data.get("items", [])
        if not items:
            problems.append(f"Invoice {inv_data.get('invoiceNumber', '?')}: it has no items.")
        is_igst = invoice.is_igst_applicable
        for item in items:
            # Excel cells can come through as numbers (e.g. HSN "711319"
            # parsed as int) — coerce to str before .strip() so one
            # numeric cell can't AttributeError the whole batch.
            product_name = str(item.get("productName") or "").strip()
            # Resolve HSN + GST rate from Product master if not supplied.
            # Never silently default — if the row has no GST rate AND
            # no matching product, fail with a clear message.
            product = lookup_product(product_name)
            hsn_code = str(item.get("hsn") or "").strip()
            gst_rate_raw_in = item.get("gstRate")
            # Only a missing rate is missing: read as one, a 0% line took the
            # product master's 3% (review of M19, whose builder fix this mirrors).
            if gst_rate_raw_in in (None, ""):
                if not product:
                    problems.append(
                        f"Invoice {inv_data.get('invoiceNumber','?')} item '{product_name}': "
                        f"product not found in Product list and no GST rate supplied. "
                        f"Add the product first or include a GST Rate column."
                    )
                    continue
                # assume="fraction": this is the stored column. The
                # slab allowlist still heals a master row written by
                # the old heuristic, so imports stop propagating it.
                gst_rate = normalize_rate(
                    product.gst_tax_rate, assume="fraction"
                )
                if not hsn_code:
                    hsn_code = product.hsn_code or ""
            else:
                # "gstRate" is the parser's percent field
                # (parseInvoiceExcel.ts), so percent is the contract
                # for anything the allowlist cannot place.
                try:
                    gst_rate = _rate_in(gst_rate_raw_in)
                except ValueError as unreadable:
                    problems.append(f"Invoice {inv_data.get('invoiceNumber', '?')} item '{product_name}': {unreadable}.")
                    continue
                # A slab as read, never read again: "1800", a tax amount in the rate column, was booked at 1800%, and
                # "7%" at 7%; the product import refuses them so (P2-G1, I3; review of P2-G3a's fix round 2). Off the
                # slabs, the slab the line's own tax is at, its tax kept: the GSTR-2A import stored Rs 22 + 22 on Rs 245
                # at 17.96%, and a backup holding that bill wasn't restored (re-review of P2-G3a's fix round 2, I-1).
                if gst_rate * 100 not in GST_SLABS and (gst_rate := _tax_slab(item)) is None:
                    problems.append(f"Invoice {inv_data.get('invoiceNumber', '?')} item '{product_name}': its GST rate "
                                    f"'{gst_rate_raw_in}' isn't a GST slab ({slab_names()}).")
                    continue
                if not hsn_code and product:
                    hsn_code = product.hsn_code or ""

            # User-supplied gross amount takes precedence — they may not have qty/rate
            try:
                qty, rate, cgst, sgst, igst, user_amount, taxable_in = (
                    _figure(item, key) for key in ("qty", "rate", "cgst", "sgst", "igst", "amount", "taxable"))
            except ValueError as unreadable:
                problems.append(f"Invoice {inv_data.get('invoiceNumber', '?')} item '{product_name}': {unreadable}.")
                continue

            # The line's own unit (D-05): saved without one, a backup's 2.5 ct of diamonds came back as 2.5 gms. Spelled
            # the app's way ("Cts" is ct) or kept as given, a placeholder ("-", "N/A") none, as AI import's are. A
            # sheet's row gives none: its product's, as the product list keeps it (A-15).
            given = given_unit(item)
            unit = (known_unit(given) or given) if given else ((product.default_unit if product else "") or "gms")
            if len(unit) > LineItem._meta.get_field("unit").max_length:
                problems.append(f"Invoice {inv_data.get('invoiceNumber', '?')} item '{product_name}': its unit "
                                f"'{unit}' is longer than {LineItem._meta.get_field('unit').max_length} characters.")
                continue
            # A GSTR-2A purchase's lot, from a backup made before round-off,
            # held the portal's invoice value: it is booked at its taxable value
            # and tax, the rest (the supplier's rounding, TCS or cess) going to
            # the round-off unchecked, as the 2A import stores it (review of G8,
            # M6). Its amount is no measure of its quantity x rate. A lot is
            # priced at its taxable value: one with no rate is worked out from
            # its amount, as any line.
            lot = invoice.type_of_invoice != INVOICE_TYPE_OUTWARD and is_one_lot(unit, qty, rate)
            if lot and user_amount > 0:
                lot_value, user_amount = user_amount, Decimal("0")
            else:
                lot_value = Decimal("0")
            net_amount = qty * rate
            # Quantity x rate must be the line's taxable value. A register
            # with no Qty/Rate columns came in as 60,000 x 900 for a
            # taxable value of 60,000, and the review screen, which shows
            # the file's taxable, looked right (H9).
            if net_amount > 0 and (taxable_in > 0 or user_amount > 0):
                if taxable_in > 0:
                    expected, what = taxable_in, f"its taxable value ({taxable_in})"
                else:
                    heads_in = cgst + sgst + igst
                    expected = user_amount - (heads_in if heads_in else user_amount * gst_rate / (1 + gst_rate))
                    what = f"its amount less tax ({to_paise(expected)})"
                if abs(net_amount - expected) > LINE_MONEY_TOLERANCE:
                    problems.append(
                        f"Invoice {inv_data.get('invoiceNumber', '?')} item '{product_name}': "
                        f"quantity x rate ({net_amount}) is not {what}. Check the Qty and Rate columns."
                    )
                    continue
            if net_amount == 0 and taxable_in > 0:
                # Keeping the weight a row has (unit_split): one unit, a 10.5 g
                # line said 1 GMS in GSTR-1's Table 12.
                net_amount = to_paise(taxable_in)
                qty, rate = unit_split(qty, rate, net_amount)
            elif net_amount == 0 and user_amount > 0:
                if cgst == 0 and sgst == 0 and igst == 0:
                    # Gross only: back the taxable value out at the
                    # row's rate. This branch used to treat the gross
                    # as the net and tax it again — Rs 309 of tax on a
                    # Rs 10,300 line that carried Rs 300.
                    net_amount = user_amount / (1 + gst_rate)
                else:
                    net_amount = user_amount - cgst - sgst - igst
                    if net_amount < 0:
                        net_amount = user_amount / (1 + gst_rate)
                # Stored as one unit at the taxable value. Kept as 0 x
                # 0, the line filed Rs 0 of taxable in GSTR-1 (B2CS,
                # HSN), the GST summary and 3B, since all of them read
                # quantity x rate (H8). As the GSTR-2A import stores it.
                net_amount = to_paise(net_amount)
                qty, rate = unit_split(qty, rate, net_amount)
            tax_amount = net_amount * gst_rate
            if cgst == 0 and sgst == 0 and igst == 0:
                cgst, sgst, igst = split_tax(tax_amount, is_igst)
            elif abs((cgst + sgst + igst) - to_paise(tax_amount)) > LINE_MONEY_TOLERANCE:
                # The file's heads aren't its own rate: a cell shown as "3%"
                # read as 0.03% put Rs 18 of tax on Rs 60,000 of a 3% line
                # (H10). Recomputed from the rate, a wrong rate rewrote the
                # bill's own tax, and a gross-only row was taxed again on top
                # of its gross, so the line is refused for a person to check.
                problems.append(
                    f"Invoice {inv_data.get('invoiceNumber', '?')} item '{product_name}': the file's tax "
                    f"{cgst + sgst + igst} isn't {rate_as_percent(gst_rate)}% of {to_paise(net_amount)} "
                    f"({to_paise(tax_amount)}). Check the GST rate and tax columns."
                )
                continue
            # Heads supplied by the file were taken verbatim, so a
            # spreadsheet carrying a local split for an interstate
            # party re-planted the exact bug fix_tax_heads repairs.
            # Re-file them when the direction is actually known.
            # When the customer has neither GSTIN nor state (every
            # auto-created B2C party), the file's heads are the
            # only signal there is and must not lose to a default.
            # A recorded place of supply says it too (B-05).
            if supply_direction_known(invoice):
                cgst, sgst, igst = normalize_tax_heads(
                    cgst, sgst, igst, is_igst
                )
            booked = to_paise(net_amount) + cgst + sgst + igst
            if lot_value:
                # What a lot holds past its taxable value and tax is the
                # supplier's rounding or TCS (0.1%): a rupee, or 1% of the lot.
                # Unchecked, a x10 typo was kept as other charges, and a corrupt
                # Rs 2e9 lot was a 500 for the whole import (re-review of G8, N3).
                if abs(lot_value - booked) > max(Decimal("1"), abs(booked) / 100):
                    problems.append(
                        f"Invoice {inv_data.get('invoiceNumber', '?')} item '{product_name}': its amount {lot_value} is "
                        f"too far from its taxable value and tax ({booked}) to be the supplier's rounding or TCS. "
                        # The 2A import keeps one lot a bill, so another rate's value sat in it (round 3, S1).
                        "If it's a GSTR-2A bill of more than one GST rate, restore it from a backup made after this "
                        "update, or import its month's GSTR-2A file again; otherwise check the amount column."
                    )
                    continue
                lots += lot_value - booked
            # A line's amount is its taxable value and tax: kept as the file
            # had it, the invoice total disagreed with what the returns file.
            if user_amount > 0 and abs(user_amount - booked) > LINE_MONEY_TOLERANCE:
                problems.append(
                    f"Invoice {inv_data.get('invoiceNumber', '?')} item '{product_name}': its amount "
                    f"{user_amount} isn't its taxable value and tax ({booked}). Check the amount column."
                )
                continue
            amount = user_amount if user_amount > 0 else booked

            # Validate per-field DB constraints BEFORE bulk_create so
            # a single bad row doesn't 500 the whole batch.
            # quantity / cgst / sgst / igst are NUMERIC(10,3) → abs < 10^7
            # rate / amount / gst_tax_rate are NUMERIC(12,3) → abs < 10^9
            OVERFLOW_10 = Decimal("10000000")
            OVERFLOW_12 = Decimal("1000000000")
            bad = next(
                (
                    (name, value)
                    for name, value, limit in (
                        ("quantity", qty, OVERFLOW_10), ("CGST", cgst, OVERFLOW_10), ("SGST", sgst, OVERFLOW_10),
                        ("IGST", igst, OVERFLOW_10), ("rate", rate, OVERFLOW_12), ("amount", amount, OVERFLOW_12),
                    )
                    if abs(value) >= limit
                ),
                None,
            )
            if bad:
                # In words, as the round-off's and total's: "cgst value ... exceeds DB limit" (review of P2-G3a, S3).
                problems.append(f"Invoice {inv_data.get('invoiceNumber','?')} item '{product_name}': its {bad[0]} "
                                f"{bad[1]} is too large.")
                continue

            lines.append({
                "product_name": product_name or "Item",
                "hsn_code": hsn_code or "",
                "unit": unit,
                "gst_tax_rate": gst_rate,
                "quantity": qty, "rate": rate,
                "cgst": cgst, "sgst": sgst, "igst": igst, "amount": amount,
                "workspace_id": 1,
            })
        return lines, problems, lots

    # ---------- PHASE 2: process invoices in a single transaction ----------
    invoices_to_create = []  # [(Invoice instance, source dict for line items)]
    line_items_to_create = []
    audit_logs_to_create = []
    # Per-invoice audit metadata (pk, display name, item count). Audit logs
    # are emitted after total_amount is recomputed from line items so the
    # message reflects the persisted total, not the stale in-memory value.
    pending_invoice_audits: list[dict] = []
    new_customers_added_to_biz = []  # (customer, business) pairs
    # The upload's own bills, apart from those on file, so a repeat in it isn't said to be on file (review of P2-G3a,
    # M3): each bill as its duplicate check reads it, and each sale's number in its FY with the bill that took it.
    bills_in_file = set()
    numbers_in_file = {}

    with transaction.atomic():
        for inv_data in invoices_data:
            try:
                # Savepoint per row: on Postgres a failed statement aborts the whole
                # outer transaction, so the documented "good rows still land"
                # only ever worked on SQLite, which is what the tests use.
                with transaction.atomic():
                    invoice_date, problem = _row_date(inv_data)
                    if problem:
                        errors.append(f"Invoice {inv_data.get('invoiceNumber', '?')}: {problem}")
                        skipped_count += 1
                        continue
                    firm_name = (inv_data.get("firmName") or "").strip()
                    firm_gstin = (inv_data.get("firmGSTIN") or "").strip()

                    # Resolve business from cache
                    business, problem = forced_business, ""
                    if not business:
                        business, problem = _row_firm(firm_name, firm_gstin, all_businesses, biz_by_name)

                    if not business:
                        errors.append(
                            f"Invoice {inv_data.get('invoiceNumber', '?')}: {problem}" if problem else
                            f"Business not found for invoice {inv_data.get('invoiceNumber', '?')}: {firm_name} ({firm_gstin})"
                        )
                        skipped_count += 1
                        continue

                    customer_name = (inv_data.get("customerName") or "").strip()
                    customer_gst = (inv_data.get("customerGST") or "").strip()

                    if not customer_name:
                        errors.append(
                            f"No customer name for invoice {inv_data.get('invoiceNumber', '?')}"
                        )
                        skipped_count += 1
                        continue
                    # A typo isn't "no GSTIN": booked as one, a registered party
                    # turned B2C (review of H12).
                    if "(PAN)" not in customer_gst and (problem := gstin_problem(customer_gst)):
                        errors.append(f"Invoice {inv_data.get('invoiceNumber', '?')}: {problem}")
                        skipped_count += 1
                        continue

                    # Resolve customer from cache
                    customer = None
                    backfill_gstin = ""
                    clean_gst = ""
                    clean_pan = ""
                    if customer_gst and customer_gst not in ("-", ""):
                        if "(PAN)" in customer_gst:
                            clean_pan = customer_gst.replace("(PAN)", "").strip()
                            customer = cust_by_pan.get(clean_pan.upper())
                        else:
                            clean_gst = clean_gstin(customer_gst)
                            customer = cust_by_gst.get(clean_gst) if clean_gst else None
                    if not customer:
                        customer = cust_by_name.get(customer_name.lower())
                        # Matched by name: under another GSTIN it is another
                        # registration (review of M26); without one, it takes
                        # the row's, as the inward form and AI import keep it.
                        if customer is not None and clean_gst:
                            if problem := gstin_conflict(
                                    customer, clean_gst,
                                    who="the supplier" if inv_data.get("type") == "INWARD" else "the buyer"):
                                errors.append(f"Invoice {inv_data.get('invoiceNumber', '?')}: {problem}")
                                skipped_count += 1
                                continue
                            if not has_gstin(customer.gst_number):
                                backfill_gstin = clean_gst  # once the row is accepted, below

                    if not customer:
                        # Should not happen — pre-pass should have bulk-created
                        # everything. Defensive fallback.
                        customer = Customer.objects.create(
                            name=customer_name, gst_number=clean_gst,
                            pan_number=clean_pan,
                            state_name=state_name_from_gstin(clean_gst) or None,
                            workspace_id=1,
                        )
                        made.append(customer)
                        enrich.append(customer)
                        # Update ALL lookup caches so a later row referencing the
                        # same GST/PAN under a different name resolves to this
                        # customer instead of creating a duplicate.
                        cust_by_name[customer_name.lower()] = customer
                        if clean_gst:
                            cust_by_gst[clean_gst] = customer
                        if clean_pan:
                            cust_by_pan[clean_pan.upper()] = customer

                    if business and business.pk and customer.pk:
                        # Track for M2M attach (idempotent — .add() is a no-op if exists)
                        new_customers_added_to_biz.append((customer, business))

                    # Resolve invoice type first so duplicate key includes it.
                    invoice_number = str(inv_data.get("invoiceNumber", ""))
                    inv_type = inv_data.get("type", "OUTWARD")
                    type_of_invoice = (
                        INVOICE_TYPE_INWARD
                        if inv_type == "INWARD"
                        else INVOICE_TYPE_OUTWARD
                    )
                    bill = f"Invoice {invoice_number or '(no number)'} of {_day(invoice_date)}"

                    # Duplicate check: business + bill# + date AND type, and the same party, by the bill's own copy
                    # of it as a restore sends it back (review of P2-G3a's fix round 2, N1 and N2). Said, not
                    # silent: "0 imported, 1 skipped" gave no reason (A-23). A bill on file is no refusal (review
                    # of P2-G3a, I1).
                    bill_name = str(inv_data.get("partyName") or "").strip() or customer_name
                    bill_gstin = _bill_gstin(inv_data, customer_gst, customer)
                    books = books_of[business.pk]
                    dup_key = (books, invoice_number, str(invoice_date), type_of_invoice.lower())
                    filed = existing_invoice_keys.get(dup_key, [])
                    match = next((b for b in filed if _same_party(b, customer, bill_name, bill_gstin)), None)
                    inward_ident = None
                    if type_of_invoice == INVOICE_TYPE_INWARD:
                        # A purchase is also its supplier's bill by the one inward rule (M28), "SJ/101" the inward
                        # form's "SJ-101": by number and date alone, two suppliers' bill 1 of one day were one, and a
                        # restore lost the second and its credit (review of P2-G3a, I4). By the GSTIN the bill will
                        # carry, as the bills on file are read.
                        supplier = SimpleNamespace(pk=customer.pk, gst_number=bill_gstin)
                        inward_ident = _inward_identity(books, supplier, invoice_number, str(invoice_date))
                        said = inward_on_file(books).get(inward_ident) if inward_ident else None
                        if said or match:
                            # A number read as another bill's would otherwise lose its credit without a trace. A bill
                            # with no number is named so: "Invoice : ... as  of" (re-review of P2-G3a's fix round 2, M-2).
                            already_on_file.append(f"Invoice {invoice_number or '(no number)'}: skipped, already on "
                                                   f"file as {said or match.said}.")
                            skipped_count += 1
                            continue
                    elif match:
                        already_on_file.append(f"{bill}: skipped, already on file for {match.firm}.")
                        skipped_count += 1
                        continue
                    elif invoice_number and (clash := next((b for b in filed if b.business_id == business.pk), None)):
                        # Another party's: a typo, 54 typed as 53, was "already on file", and the sale never booked. A
                        # draft with no number has none to clash. In the firm's own series (WK-1): another firm of the
                        # GSTIN numbers its own.
                        errors.append(f"{bill}: {clash.firm} has another bill {invoice_number} of that date "
                                      f"on file, to {clash.name}. Renumber it in the sheet.")
                        skipped_count += 1
                        continue
                    # The upload's own repeat: a sale is one bill a number, date, party and firm (A-03, WK-1); a
                    # purchase its supplier's bill across the GSTIN.
                    same_bill = inward_ident or (business.pk, *dup_key[1:], customer.pk)
                    if same_bill in bills_in_file:
                        errors.append(f"{bill}: the file has it twice; the second was left out.")
                        skipped_count += 1
                        continue
                    # C1b at this door too: no supplier GSTIN, no input tax.
                    # The row's GSTIN, else the supplier's on file, as AI import
                    # reads it; each line at the rate it will be booked at.
                    if type_of_invoice == INVOICE_TYPE_INWARD:
                        def booked_rate(item):
                            raw = item.get("gstRate")
                            if raw not in (None, ""):  # a 0% line is 0%, not "no rate"
                                return _rate_in(raw)
                            product = lookup_product(str(item.get("productName") or "").strip())
                            return normalize_rate(product.gst_tax_rate, assume="fraction") if product else 0
                        problem = itc_refusal(
                            clean_gstin(customer_gst) or clean_gstin(customer.gst_number),
                            [{"gst_tax_rate": booked_rate(i), "cgst": i.get("cgst"), "sgst": i.get("sgst"),
                              "igst": i.get("igst")} for i in inv_data.get("items", [])],
                        )
                        if problem:
                            errors.append(f"Invoice {invoice_number}: {problem}")
                            skipped_count += 1
                            continue
                    number_key = (business.pk, invoice_number, fy_start(str(invoice_date)))
                    if type_of_invoice == INVOICE_TYPE_OUTWARD and invoice_number and number_key in numbers_used:
                        errors.append(
                            f"Invoice {invoice_number}: {numbers_used[number_key]} already used this number in the "
                            "same financial year, on another date. Renumber it in the sheet."
                        )
                        skipped_count += 1
                        continue
                    if type_of_invoice == INVOICE_TYPE_OUTWARD and (first := numbers_in_file.get(number_key)):
                        errors.append(f"{bill} for {customer_name}: the file numbers another bill {invoice_number} "
                                      f"in the same financial year ({first}). Renumber one of them.")
                        skipped_count += 1
                        continue

                    # Filed-and-locked month: never silently mutate a filed
                    # period from a bulk sheet — surface it as a row error.
                    # For any firm of its books.
                    locked = next(filter(None, (locked_period_or_none(pk, str(invoice_date))
                                                for pk in firms_in[books])), None)
                    if locked:
                        skipped_count += 1
                        errors.append(
                            f"Invoice {invoice_number}: its month is filed & locked "
                            f"for {biz_by_id[locked.business_id].name} — unlock on the GST page to import it."
                        )
                        continue

                    eway, problem, eway_left_out = _row_eway(inv_data)
                    if problem:
                        errors.append(f"Invoice {invoice_number}: {problem}")
                        skipped_count += 1
                        continue

                    # Build invoice in memory; bulk_create later
                    invoice = Invoice(
                        invoice_number=invoice_number,
                        invoice_date=invoice_date,
                        customer=customer,
                        business=business,
                        type_of_invoice=type_of_invoice,
                        # Worked out from its lines and round-off once they are written (phase 3): read here,
                        # "total": null or "" was refused as "[<class 'decimal.ConversionSyntax'>]" (full review
                        # of PR 2, R1-M5).
                        total_amount=Decimal("0"),
                        payment_mode=normalize_payment_mode(inv_data.get("paymentMode")),
                        workspace_id=1,
                        **eway,
                    )
                    # The bill's GSTIN decides the head too, so the party carries
                    # it while the lines are built; it is saved only if they are.
                    on_file = customer.gst_number
                    if backfill_gstin:
                        customer.gst_number = backfill_gstin
                    # bulk_create skips save(): the bill keeps its party's details
                    # here (B-27), and its heads are worked out from them.
                    invoice.copy_party()
                    problem = _row_party(invoice, inv_data)
                    if problem:
                        customer.gst_number = on_file
                        errors.append(f"Invoice {invoice_number}: {problem}")
                        skipped_count += 1
                        continue
                    if type_of_invoice == INVOICE_TYPE_OUTWARD:
                        # By the bill's own party, put back above: read off the record, an old sale's place
                        # moved with a State changed since (re-review of PR 1, N1).
                        invoice.place_of_supply, problem = _row_place(inv_data, business, invoice.party)
                        if problem:
                            customer.gst_number = on_file
                            errors.append(f"Invoice {invoice_number}: {problem}")
                            skipped_count += 1
                            continue
                    lines, problems, lots = build_lines(invoice, inv_data)
                    if problems:
                        customer.gst_number = on_file
                        errors.extend(problems)
                        skipped_count += 1
                        continue
                    invoice.round_off, problem, note = _row_round_off(inv_data, lines, lots,
                                                                      sale=type_of_invoice == INVOICE_TYPE_OUTWARD)
                    if problem:
                        customer.gst_number = on_file
                        errors.append(f"Invoice {invoice_number}: {problem}")
                        skipped_count += 1
                        continue
                    invoices_to_create.append((invoice, inv_data, lines))
                    if note:
                        notes.append(f"{bill}: {note}")
                    notes.extend(f"{bill}: {said}" for said in eway_left_out)
                    if backfill_gstin:
                        customer.save(update_fields=["gst_number"])
                        cust_by_gst[backfill_gstin] = customer
                    # Mark as seen so a repeat in the same payload is said as one
                    bills_in_file.add(same_bill)
                    if type_of_invoice == INVOICE_TYPE_OUTWARD and invoice_number:
                        numbers_in_file[number_key] = f"{_day(invoice_date)}, {customer_name}"
                    created_count += 1

            except Exception as e:
                logger.error(
                    f"Error importing invoice {inv_data.get('invoiceNumber', '?')}: {e}",
                    exc_info=True,
                )
                errors.append(
                    f"Error importing invoice {inv_data.get('invoiceNumber', '?')}: {e!s}"
                )
                skipped_count += 1

        # ---------- PHASE 3: bulk writes ----------
        # Bulk-create invoices in ONE round-trip. PostgreSQL fills in PKs.
        # If bulk_create raises for one bad row (e.g. malformed date), we
        # don't want the whole batch to 500. Try the bulk path first; on
        # failure, fall back to per-row create so good rows still land
        # and bad rows surface as per-row errors.
        if invoices_to_create:
            invoice_objs = [entry[0] for entry in invoices_to_create]
            try:
                with transaction.atomic():  # savepoint, see above
                    Invoice.objects.bulk_create(invoice_objs, batch_size=200)
            except Exception as bulk_err:
                logger.warning(
                    "bulk_create failed (%s); falling back to per-row create", bulk_err
                )
                surviving = []
                for invoice, inv_data, lines in invoices_to_create:
                    try:
                        # A savepoint each: without one, the first failure
                        # aborted the outer transaction on Postgres, and the
                        # import was a 500 with nothing saved (M11).
                        with transaction.atomic():
                            invoice.save()
                        surviving.append((invoice, inv_data, lines))
                    except Exception as row_err:
                        errors.append(
                            f"Invoice {inv_data.get('invoiceNumber','?')}: "
                            f"could not create — {row_err}"
                        )
                        created_count -= 1
                        skipped_count += 1
                invoices_to_create = surviving
                invoice_objs = [entry[0] for entry in surviving]
            # Now invoice.pk is populated; its lines were built in phase 2.
            for invoice, _inv_data, lines in invoices_to_create:
                line_items_to_create.extend(
                    LineItem(invoice=invoice, customer=invoice.customer, **fields) for fields in lines)
                # Stash the metadata we need for the audit log; the actual
                # AuditLog row is appended below after total_amount has been
                # recomputed from line items, so the logged total isn't stale.
                pending_invoice_audits.append({
                    "pk": invoice.pk,
                    "name": f"#{invoice.invoice_number} - {invoice.customer.name}",
                    "item_count": len(lines),
                })

        if line_items_to_create:
            LineItem.objects.bulk_create(line_items_to_create, batch_size=200)

        # If any invoices ended up with NO line items (all their items errored
        # out during product/GST resolution), they must be removed — leaving
        # stub invoices behind would corrupt counters and confuse downstream
        # reports. (total_amount defaults to 0 so NULL isn't the failure mode.)
        empty_inv_ids: list[int] = []
        if invoices_to_create:
            from django.db.models import DecimalField, F, OuterRef, Subquery, Sum
            from django.db.models.functions import Coalesce
            invoice_ids = [inv.pk for inv, *_ in invoices_to_create if inv.pk]
            if invoice_ids:
                # Find invoices with no line items and decrement counters
                empty_inv_ids = list(
                    Invoice.objects.filter(pk__in=invoice_ids, lineitem__isnull=True)
                    .values_list("pk", flat=True)
                )
                if empty_inv_ids:
                    # Roll back stub invoices and adjust counters
                    Invoice.objects.filter(pk__in=empty_inv_ids).delete()
                    invoice_ids = [pk for pk in invoice_ids if pk not in empty_inv_ids]
                    created_count -= len(empty_inv_ids)
                    skipped_count += len(empty_inv_ids)

                # Safety net: recompute Invoice.total_amount = SUM(line_items)
                # and the round-off for the surviving invoices. bulk_create skips
                # the post_save signal that normally keeps total in sync, so we
                # re-derive.
                if invoice_ids:
                    sub = (LineItem.objects
                           .filter(invoice=OuterRef("pk"))
                           .values("invoice")
                           .annotate(s=Sum("amount"))
                           .values("s"))
                    Invoice.objects.filter(pk__in=invoice_ids).update(
                        total_amount=Coalesce(
                            Subquery(sub, output_field=DecimalField()),
                            Decimal("0"),
                            output_field=DecimalField(),
                        ) + F("round_off")
                    )

        # Emit the deferred per-invoice audit logs now that total_amount
        # has been recomputed from line items (and dropped invoices that
        # were rolled back as empty).
        if pending_invoice_audits:
            empty_set = set(empty_inv_ids)
            surviving_pks = [a["pk"] for a in pending_invoice_audits if a["pk"] not in empty_set]
            live_totals = dict(
                Invoice.objects.filter(pk__in=surviving_pks).values_list("pk", "total_amount")
            )
            for meta in pending_invoice_audits:
                if meta["pk"] in empty_set:
                    continue
                audit_logs_to_create.append(AuditLog(
                    action="imported", entity="invoice",
                    entity_id=meta["pk"],
                    entity_name=meta["name"],
                    user=request.user if request.user and request.user.is_authenticated else None,
                    details=(
                        f"Imported from Excel ({meta['item_count']} items, "
                        f"total: {live_totals.get(meta['pk'], 0)})"
                    ),
                ))

        # Add per-row error entries to the audit log so failures are
        # visible in the UI's audit log page (not just Django logs).
        if errors:
            for err_msg in errors[:50]:  # cap to avoid runaway
                audit_logs_to_create.append(AuditLog(
                    action="imported", entity="invoice",
                    entity_id=0, entity_name="(failed row)",
                    user=request.user if request.user and request.user.is_authenticated else None,
                    details=f"Import error: {err_msg[:500]}",
                ))

        if audit_logs_to_create:
            AuditLog.objects.bulk_create(audit_logs_to_create, batch_size=200)

        # The parties made for rows that booked nothing go again (R1-M1). One made a row at a time is filled from the
        # registry once committed, if kept.
        emptied = set(empty_inv_ids)
        kept = {inv.customer_id for inv, *_ in invoices_to_create if inv.pk and inv.pk not in emptied}
        unused = {c.pk for c in made if c.pk not in kept}
        if unused:
            Customer.objects.filter(pk__in=unused).delete()
        from billing.gstin import enrich_customer

        for c in enrich:
            if c.pk not in unused:
                transaction.on_commit(lambda c=c: enrich_customer(c))  # not inside the import's transaction

        # Link new customers to businesses via M2M — bulk_create the through-table
        # rows instead of N individual .add() calls (each is its own round-trip).
        if new_customers_added_to_biz:
            Through = Customer.businesses.through
            # Dedupe pairs (customer_id, business_id) — a customer might appear
            # in multiple invoices for the same business.
            seen_pairs = set()
            m2m_rows = []
            for cust, biz in new_customers_added_to_biz:
                if not cust.pk or not biz.pk or cust.pk in unused:
                    continue
                key = (cust.pk, biz.pk)
                if key in seen_pairs:
                    continue
                seen_pairs.add(key)
                m2m_rows.append(Through(customer_id=cust.pk, business_id=biz.pk))
            if m2m_rows:
                Through.objects.bulk_create(m2m_rows, ignore_conflicts=True, batch_size=200)

    # The bills created, for the summary to total: it added up skipped and
    # failed rows too (A-24).
    gone = set(empty_inv_ids)
    created_bills = [
        {"row": row_of[id(inv_data)], "id": inv.pk, "invoiceNumber": inv.invoice_number,
         "invoice_date": str(inv.invoice_date), "firmName": inv.business.name,
         "type": "INWARD" if inv.type_of_invoice == INVOICE_TYPE_INWARD else "OUTWARD"}
        for inv, inv_data, _lines in invoices_to_create if inv.pk and inv.pk not in gone
    ]
    return Response(
        {
            "created": created_count,
            "created_bills": created_bills,
            "skipped": skipped_count,
            # 20 of each, with their totals: 20 bills on file hid the refusal after them (review of P2-G3a, I1).
            "errors": errors[:20],
            "error_count": len(errors),
            "already_on_file": already_on_file[:20],
            "already_on_file_count": len(already_on_file),
            "notes": notes[:20],
            "note_count": len(notes),
            "message": f"Successfully imported {created_count} invoices. {skipped_count} skipped.",
        },
        status=status.HTTP_201_CREATED,
    )


