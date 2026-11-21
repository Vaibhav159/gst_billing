"""GST summary, GSTR-1 export and GSTR-1 portal JSON (audit F2).

Moved verbatim out of ``InvoiceViewSet`` actions; the view keeps the routing
decorators and delegates here. ``view`` is the ViewSet instance (the summary
and export use its queryset helpers).
"""

import bisect
import re
from datetime import date, timedelta
from decimal import Decimal

from django.db.models import Count, Exists, F, OuterRef, Q, Sum
from django.db.models.functions import Coalesce, ExtractMonth, ExtractYear
from django.utils import timezone
from django.utils.dateparse import parse_date
from rest_framework.response import Response

from billing.constants import GST_CODE
from billing.models import Business, FiledPeriod, Invoice, LineItem
from billing.tax_rules import (
    HEADS,
    booked_interstate,
    classify_b2c,
    clean_gstin,
    credit_chain,
    gstin_problem,
    hsn_problem,
    line_taxable,
    line_taxable_expr,
    listed_state_code,
    normalize_state_name,
    place_unsettled,
    rate_as_percent,
    recorded_place_of_supply,
    state_code,
    state_name_code,
)

TWO_PLACES = Decimal("0.01")


def _heads_fix(inv):
    """What settles a sale's heads filed the wrong way: the repair, unless the
    bill can't say where the goods went (review of G8, M7)."""
    return "set its place of supply on the bill, and its tax follows" if place_unsettled(inv) else "run fix_tax_heads"


# A filed month's bill keeps the party it was filed with, and an edit to the
# customer doesn't reach it (C-23): "correct it on the customer" fixed nothing.
FILED_FIX = "This month is filed: amend it in a later month's GSTR-1, or unlock the month first."


def _filed_local(inv, filed):
    """What is said of a sale that records no place and is filed local (classify_b2c's downgraded) while its party's
    State reads as another, or "" when the State doesn't read (C-41's words, said apart). It files as it was booked, by
    its heads (the scoped re-check's RR-2, the walkthrough re-check's WK-3). Put right on the customer, an older name
    ("ORISSA") would reach the bill and file it inter-state against its CGST + SGST; the bill's place says where the
    goods went. Each case as it is: booked CGST + SGST, or heads that don't say."""
    code = state_name_code(inv.party_state)
    if not code:
        return ""
    reads = (f"is {GST_CODE[code].title()} ({code})" if listed_state_code(inv.party)
             else f"reads as {GST_CODE[code].title()} ({code}) on new bills")
    how = (", so it is filed as it was booked: as local" if booked_interstate(inv) is False
           else " and its tax doesn't say where the goods went, so it is filed as local")
    return (f"{inv.party_name}'s State \"{inv.party_state.strip()}\" {reads}, but this sale records no place of "
            f"supply{how}. " + (FILED_FIX if filed else "If the goods were sent there, set its place of supply on the bill."))


def _hsn_tab(customer):
    """Table 12's tab for a line: supplies to a GSTIN are B2B, the rest B2C (H11)."""
    return "hsn_b2b" if clean_gstin(getattr(customer, "gst_number", "")) else "hsn_b2c"


def _is_service(hsn):
    """SAC codes start 99. The portal wants UQC "NA" and no quantity for them."""
    return (hsn or "").startswith("99")


def stray_character(number):
    """The first character of a document's number the portal refuses, in
    words ("a space", '"#"'), or None: it takes letters, digits, "-" and "/"
    only (CGST Rule 46(b); review of C-04)."""
    stray = re.search(r"[^A-Za-z0-9/-]", number or "")
    return None if stray is None else "a space" if stray.group() == " " else f'"{stray.group()}"'


# ── Credit notes in the returns (C-30) ─────────────────────────────────────
# A note is filed in its own month, against the bill it credits: CDNR when the
# bill's party has a GSTIN; CDNUR when the bill was B2CL; otherwise taken off
# its month's B2CS row for the bill's supply type, place and rate. It lowers
# Table 12's rows in the bill's tab and the month's output tax (3B 3.1(a)).
# Delivery challans and saved drafts are read nowhere here (the user's
# choice, 20 Nov 2026: challans stay out of GSTR-1, Table 13 included).

_BILL_DRILLDOWNS = ("invoice_number", "gst_rate", "segment", "payment_mode", "empty", "no_hsn", "bad_hsn", "dups")


def _takes_notes(request):
    """Whether the GST page's filters take credit notes in: a purchases-only
    view, or a drill-down into bills, takes none."""
    params = request.query_params
    return params.get("type_of_invoice") in (None, "", "outward") and not any(params.get(k) for k in _BILL_DRILLDOWNS)


def notes_for(request):
    """The credit notes the GST page's filters take in, by the note's date."""
    from billing.models import CreditNote

    params = request.query_params
    if not _takes_notes(request):
        return CreditNote.objects.none()
    notes = CreditNote.objects.select_related("business", "invoice").prefetch_related("lines")
    if params.get("business_id"):
        notes = notes.filter(business_id=params["business_id"])
    if params.get("customer_id"):
        notes = notes.filter(customer_id=params["customer_id"])
    start, end = _period(request)
    if start:
        notes = notes.filter(note_date__range=(start, end))
    return notes.order_by("note_date", "id")


def note_table(note):
    """(table, interstate, pos) a note files under, by the bill it credits:
    "cdnr", "cdnur" or "b2cs". A note is filed wholly by its bill's party as
    on the bill, its `ctin` and Table 12 tab too (C2): a GSTIN filled in on
    the customer reaches the bill, not the note."""
    table, inter, pos, _ = classify_b2c(note.business, note.invoice)
    return {"b2b": "cdnr", "b2cl": "cdnur"}.get(table, "b2cs"), inter, pos


def note_party_change(note):
    """How the party on a note's own copy, which it prints, differs from its
    bill's in what files it (GSTIN, State), in words; "" when they agree."""
    bill = note.invoice
    said, filed = clean_gstin(note.party_gstin), clean_gstin(bill.party_gstin)
    changes = []
    if said != filed:
        changes.append(f"GSTIN {said or 'none'} on the note, {filed or 'none'} on the bill")
    if normalize_state_name(note.party_state or "") != normalize_state_name(bill.party_state or ""):
        changes.append(f"State {note.party_state.strip() or 'none'} on the note, "
                       f"{bill.party_state.strip() or 'none'} on the bill")
    if not changes:
        return ""
    return (f"the party of bill {bill.invoice_number} changed after the note ({'; '.join(changes)}). The note is "
            "filed as the bill is now, but prints as it was made")


def note_slabs(note):
    """A note's lines per rate (percent): taxable value and heads, in Decimal."""
    agg = {}
    for line in note.lines.all():
        rate = float(rate_as_percent(line.gst_tax_rate))
        slab = agg.setdefault(rate, {"txval": Decimal(0), "camt": Decimal(0), "samt": Decimal(0), "iamt": Decimal(0)})
        slab["txval"] += line_taxable(line)
        slab["camt"] += line.cgst or 0
        slab["samt"] += line.sgst or 0
        slab["iamt"] += line.igst or 0
    return agg


def _note_months(note_lines):
    """{month: heads} of credit notes' tax, by the note's month."""
    rows = (
        note_lines.annotate(y=ExtractYear("note__note_date"), m=ExtractMonth("note__note_date"))
        .values("y", "m")
        .annotate(cgst=Coalesce(Sum("cgst"), Decimal("0")), sgst=Coalesce(Sum("sgst"), Decimal("0")),
                  igst=Coalesce(Sum("igst"), Decimal("0")))
        .order_by()
    )
    return {date(r["y"], r["m"], 1): {h: r[h] for h in HEADS} for r in rows}


def _less_notes(months, notes, carried=None):
    """Each month's output tax less its credit notes. A month whose notes
    exceed its sales owes nothing, and the rest lowers the next months' tax,
    as the portal's negative liability statement carries it. `carried`, if
    given, gets what is still carried on after the last month, per head."""
    by_month = {month: (dict(out), dict(credit)) for month, out, credit in months}
    for month in notes:
        by_month.setdefault(month, ({}, {}))
    owed = dict.fromkeys(HEADS, Decimal("0"))
    for month in sorted(by_month):
        out = by_month[month][0]
        for h in HEADS:
            value = Decimal(str(out.get(h) or 0)) - notes.get(month, {}).get(h, Decimal("0")) + owed[h]
            owed[h] = min(value, Decimal("0"))
            out[h] = max(value, Decimal("0"))
    if carried is not None:
        carried.update({h: -owed[h] for h in HEADS})
    return [(month, *by_month[month]) for month in sorted(by_month)]


def _with_total(heads):
    return {**{h: float(heads[h]) for h in HEADS}, "total": float(sum((heads[h] for h in HEADS), Decimal("0")))}


_DIGITS = re.compile(r"\d+")


def _readings(number):
    """Each way to read `number` as a series and a counter, one per run of
    digits: (series key, counter, is the last run)."""
    runs = list(_DIGITS.finditer(number))
    return [(number[:m.start()] + "\0" + number[m.end():], int(m.group()), i == len(runs) - 1)
            for i, m in enumerate(runs)]


def document_series(numbers, elsewhere=()):
    """Table 13 rows for one kind of document: the month's number series.

    The counter is the run of digits that runs through the FY's numbers: in
    "INV/2026-27/101" the last, in "101/2026-27" the first. Within a series,
    a number missing between two of the month's numbers was deleted or never
    issued, so it counts as cancelled, unless another month of the FY used it
    (`elsewhere`: a back-dated invoice); the range then splits into two rows
    there instead of counting phantom cancellations in both months (review of
    H11). A number with no digits is a series of one.
    """
    numbers = list(dict.fromkeys(numbers))
    elsewhere = [n for n in dict.fromkeys(elsewhere) if n not in set(numbers)]
    shared = {}
    for number in numbers + elsewhere:
        for key, _, _ in _readings(number):
            shared[key] = shared.get(key, 0) + 1
    used_elsewhere = {}
    for number in elsewhere:
        for key, counter, _ in _readings(number):
            used_elsewhere.setdefault(key, []).append(counter)

    series, singles = {}, []
    for number in numbers:
        readings = _readings(number)
        if not readings:
            singles.append(number)
            continue
        # The reading most numbers share; a tie goes to the last run of digits.
        key, counter, _ = max(readings, key=lambda r: (shared[r[0]], r[2], readings.index(r)))
        issued = series.setdefault(key, {})
        if counter in issued:
            singles.append(number)  # "INV/001" beside "INV/0001": keep both documents
        else:
            issued[counter] = number

    rows = []
    for key in sorted(series):
        issued = series[key]
        others = sorted(used_elsewhere.get(key, ()))
        counters = sorted(issued)
        runs, start = [], 0
        for i in range(1, len(counters)):
            lo, hi = counters[i - 1], counters[i]
            j = bisect.bisect_right(others, lo)
            if j < len(others) and others[j] < hi:
                runs.append(counters[start:i])
                start = i
        runs.append(counters[start:])
        for run in runs:
            total = run[-1] - run[0] + 1
            rows.append({"from": issued[run[0]], "to": issued[run[-1]], "totnum": total,
                         "cancel": total - len(run), "net_issue": len(run)})
    for number in sorted(singles):
        rows.append({"from": number, "to": number, "totnum": 1, "cancel": 0, "net_issue": 1})
    return [{"num": i, **row} for i, row in enumerate(rows, start=1)]


def _months(items):
    """[(month, output tax, input credit), ...] per calendar month of `items`, in order.

    `month` is the date of its first day. GSTR-3B pays each month from the
    credit on hand then (credit_chain).
    """
    rows = (
        items.annotate(y=ExtractYear("invoice__invoice_date"), m=ExtractMonth("invoice__invoice_date"))
        .values("y", "m", "invoice__type_of_invoice")
        .annotate(cgst=Coalesce(Sum("cgst"), Decimal("0")), sgst=Coalesce(Sum("sgst"), Decimal("0")),
                  igst=Coalesce(Sum("igst"), Decimal("0")))
        .order_by()
    )
    months = {}
    for r in rows:
        side = 0 if r["invoice__type_of_invoice"] == "outward" else 1
        months.setdefault(date(r["y"], r["m"], 1), ({}, {}))[side].update({h: r[h] for h in HEADS})
    return [(month, *months[month]) for month in sorted(months)]


def _period(request):
    """The period asked for, as the invoice list filters it (both dates or
    neither): (start, end), or (None, None) for the whole book."""
    start, end = (parse_date(request.query_params.get(name) or "") for name in ("start_date", "end_date"))
    return (start, end) if start and end else (None, None)


def _whole_months(start, end):
    """Whether a period is whole return months. GSTR-3B pays per month, so part
    of one has no net tax of its own: chained, a mid-month range split its
    month in two (review of C-01)."""
    return start is None or (start.day == 1 and (end + timedelta(days=1)).day == 1)


def _credit(business_id, items, start, end):
    """One firm's credit over the period whose lines are `items` (C-01, C-06).

    The period begins with the credit its earlier months left, worked out from
    the firm's whole book, or from the portal balance the firm entered, counted
    once at the start of its month (credit_chain).
    """
    from billing.models import CreditNoteLine

    business = Business.objects.filter(pk=business_id).first()
    before = (LineItem.objects.filter(invoice__business_id=business_id, invoice__invoice_date__lt=start)
              if start else LineItem.objects.none())
    opening = {h: getattr(business, f"opening_credit_{h}") for h in HEADS} if business else None
    # The firm's credit notes up to the period's end lower each month's tax (C-30).
    notes = CreditNoteLine.objects.filter(note__business_id=business_id)
    if end:
        notes = notes.filter(note__note_date__lte=end)
    carried = {}
    months = _less_notes(_months(before) + _months(items), _note_months(notes), carried)
    before_months = [m for m in months if start and m[0] < start]
    period_months = [m for m in months if not (start and m[0] < start)]
    chain = credit_chain(before_months, period_months, start, end or timezone.localdate(), opening,
                         business.opening_credit_month if business else None)
    # The notes' tax beyond the sales, carried on past the period (R1-F10).
    return {**chain, "negative_carried": _with_total(carried)}


def _figures(heads):
    return {k: float(v) for k, v in heads.items()}


def last_year_credit(business_id, today=None):
    """From 1 October to 30 November: last year's purchases carrying GST in
    months not marked filed, before their input credit closes on 30 November
    (Sec 16(4)). A month marked filed is taken as claimed. None the rest of the
    year. The readiness checks saw the period on screen only (asked for on 26
    Oct 2026). Past the cache: it doesn't see a month marked filed."""
    today = today or timezone.localdate()
    if today.month not in (10, 11):
        return None
    start, end = date(today.year - 1, 4, 1), date(today.year, 3, 31)
    taxed = LineItem.objects.filter(invoice=OuterRef("pk")).filter(Q(cgst__gt=0) | Q(sgst__gt=0) | Q(igst__gt=0))
    filed = FiledPeriod.objects.filter(business_id=OuterRef("business_id"), year=OuterRef("_year"), month=OuterRef("_month"))
    bills = (Invoice.objects.nocache().filter(type_of_invoice="inward", invoice_date__range=(start, end))
             .annotate(_year=ExtractYear("invoice_date"), _month=ExtractMonth("invoice_date"))
             .filter(Exists(taxed)).exclude(Exists(filed)))
    if business_id:
        bills = bills.filter(business_id=business_id)
    return {"fy": f"{start.year}-{end.year % 100:02d}", "closes": date(today.year, 11, 30).isoformat(),
            "purchases": bills.count()}


def gst_summary(view, request):
    """Server-side GST summary for GSTR-1/3B — grouped by rate slab and HSN."""
    queryset = view.get_queryset()
    invoice_ids = list(queryset.values_list("id", flat=True))
    items = LineItem.objects.filter(invoice_id__in=invoice_ids)
    # business_id from query string — used for the per-business ECRRS ledger
    # below. None when querying across all businesses.
    try:
        business_id = int(request.query_params.get("business_id") or 0) or None
    except (TypeError, ValueError):
        business_id = None

    # 1. Rate-wise breakdown (GSTR-1 style).
    #
    # Was: a for-loop over ["outward","inward"] firing two separate
    # GROUP-BY queries against LineItem. With ~100ms remote-DB round
    # trip latency that's ~200ms baseline.
    #
    # Now: a single GROUP-BY on (type_of_invoice, gst_tax_rate). One
    # query, bucketed into outward/inward in Python.
    rate_slabs = {"outward": [], "inward": []}
    slab_data = (
        items
        .values("invoice__type_of_invoice", "gst_tax_rate")
        .annotate(
            taxable=Coalesce(Sum(line_taxable_expr()), Decimal("0")),
            cgst=Coalesce(Sum("cgst"), Decimal("0")),
            sgst=Coalesce(Sum("sgst"), Decimal("0")),
            igst=Coalesce(Sum("igst"), Decimal("0")),
            total=Coalesce(Sum("amount"), Decimal("0")),
            count=Count("invoice", distinct=True),
        )
        .order_by("invoice__type_of_invoice", "gst_tax_rate")
    )
    # The query groups by the raw stored rate but the label is the resolved
    # percent, so a book holding pre-repair 0.25 rows next to repaired
    # 0.0025 rows produced two "0.25%" slabs. Merge on the resolved rate.
    merged = {}
    for row in slab_data:
        inv_type = row["invoice__type_of_invoice"]
        if inv_type not in rate_slabs:
            continue
        key = (inv_type, float(rate_as_percent(row["gst_tax_rate"])))
        slab = merged.setdefault(key, {
            "rate": key[1], "taxable": 0.0, "cgst": 0.0, "sgst": 0.0,
            "igst": 0.0, "total": 0.0, "invoice_count": 0,
        })
        for field in ("taxable", "cgst", "sgst", "igst", "total"):
            slab[field] += float(row[field])
        slab["invoice_count"] += row["count"]
    # Credit notes in the period lower their slab's sales (C-30).
    notes = notes_for(request)
    note_lines = [line for note in notes for line in note.lines.all()]
    for line in note_lines:
        key = ("outward", float(rate_as_percent(line.gst_tax_rate)))
        slab = merged.setdefault(key, {
            "rate": key[1], "taxable": 0.0, "cgst": 0.0, "sgst": 0.0,
            "igst": 0.0, "total": 0.0, "invoice_count": 0,
        })
        slab["taxable"] -= float(line_taxable(line))
        for field, value in (("cgst", line.cgst), ("sgst", line.sgst), ("igst", line.igst), ("total", line.amount)):
            slab[field] -= float(value or 0)
    for (inv_type, _rate), slab in merged.items():
        rate_slabs[inv_type].append(slab)

    # 2. HSN-wise breakdown of sales: it is GSTR-1's Table 12, and with
    #    purchases mixed in, 10 lakh sold and 8 lakh bought showed 18 (M18).
    hsn_data = (
        items
        .filter(invoice__type_of_invoice="outward")
        .values("hsn_code")
        .annotate(
            taxable=Coalesce(Sum(line_taxable_expr()), Decimal("0")),
            cgst=Coalesce(Sum("cgst"), Decimal("0")),
            sgst=Coalesce(Sum("sgst"), Decimal("0")),
            igst=Coalesce(Sum("igst"), Decimal("0")),
            total=Coalesce(Sum("amount"), Decimal("0")),
            total_qty=Coalesce(Sum("quantity"), Decimal("0")),
            count=Count("id"),
        )
        .order_by("-taxable")
    )
    hsn_summary = [
        {
            "hsn_code": h["hsn_code"] or "N/A",
            "taxable": float(h["taxable"]),
            "cgst": float(h["cgst"]),
            "sgst": float(h["sgst"]),
            "igst": float(h["igst"]),
            "total": float(h["total"]),
            "qty": float(h["total_qty"]),
            "count": h["count"],
        }
        for h in hsn_data
    ]
    # Net of the period's credit notes, as Table 12 files it (C-30).
    by_code = {row["hsn_code"]: row for row in hsn_summary}
    for line in note_lines:
        code = line.hsn_code or "N/A"
        row = by_code.get(code)
        if row is None:
            row = by_code[code] = {"hsn_code": code, "taxable": 0.0, "cgst": 0.0, "sgst": 0.0, "igst": 0.0,
                                   "total": 0.0, "qty": 0.0, "count": 0}
            hsn_summary.append(row)
        row["taxable"] -= float(line_taxable(line))
        for field, value in (("cgst", line.cgst), ("sgst", line.sgst), ("igst", line.igst),
                             ("total", line.amount), ("qty", line.quantity)):
            row[field] -= float(value or 0)

    # 3. GSTR-3B summary (net tax) — one aggregate with Q-filter
    #    pairs instead of two .filter().aggregate() round-trips.
    from django.db.models import Q as _Q
    combined = items.aggregate(
        outward_cgst=Coalesce(Sum("cgst", filter=_Q(invoice__type_of_invoice="outward")), Decimal("0")),
        outward_sgst=Coalesce(Sum("sgst", filter=_Q(invoice__type_of_invoice="outward")), Decimal("0")),
        outward_igst=Coalesce(Sum("igst", filter=_Q(invoice__type_of_invoice="outward")), Decimal("0")),
        inward_cgst=Coalesce(Sum("cgst", filter=_Q(invoice__type_of_invoice="inward")), Decimal("0")),
        inward_sgst=Coalesce(Sum("sgst", filter=_Q(invoice__type_of_invoice="inward")), Decimal("0")),
        inward_igst=Coalesce(Sum("igst", filter=_Q(invoice__type_of_invoice="inward")), Decimal("0")),
    )
    # 3.1(a) is the outward tax less the period's credit notes (C-30).
    noted = {h: sum((getattr(line, h) or 0 for line in note_lines), Decimal("0")) for h in HEADS}
    outward_tax = {h: combined[f"outward_{h}"] - noted[h] for h in HEADS}
    inward_tax = {"cgst": combined["inward_cgst"], "sgst": combined["inward_sgst"], "igst": combined["inward_igst"]}
    gstr3b = {
        "output_tax": {
            "cgst": float(outward_tax["cgst"]),
            "sgst": float(outward_tax["sgst"]),
            "igst": float(outward_tax["igst"]),
            "total": float(outward_tax["cgst"] + outward_tax["sgst"] + outward_tax["igst"]),
        },
        "input_tax_credit": {
            "cgst": float(inward_tax["cgst"]),
            "sgst": float(inward_tax["sgst"]),
            "igst": float(inward_tax["igst"]),
            "total": float(inward_tax["cgst"] + inward_tax["sgst"] + inward_tax["igst"]),
        },
        # What the output tax above is net of: the period's credit notes.
        "credit_notes": {
            "count": len(notes),
            "taxable": float(sum((line_taxable(line) for line in note_lines), Decimal("0"))),
            **{h: float(noted[h]) for h in HEADS},
            "total": float(sum(noted.values(), Decimal("0"))),
        },
        # Cash due once the period's credit is used in the legal order (Rule
        # 88A), and the credit left over. Per GSTIN only: across firms it
        # netted one firm's credit against another's tax (M29).
        "net_payable": None,
        "itc_carry_forward": None,
        # The part of the notes' tax beyond the sales, carried on to lower the
        # next month's (R1-F10): the period's own, or, for one firm's whole
        # months, what the chain carries on past the period.
        "negative_carried": _with_total({h: max(-outward_tax[h], Decimal("0")) for h in HEADS}),
    }
    # The credit the period begins with, per firm and whole months only (C-01),
    # and the portal balance when it falls inside the period (review of C-06).
    start, end = _period(request)
    whole = _whole_months(start, end)
    brought = applied = None
    if business_id and whole:
        chain = _credit(business_id, items, start, end)
        if _takes_notes(request):
            gstr3b["negative_carried"] = chain["negative_carried"]
        gstr3b["net_payable"] = _figures(chain["cash"])
        gstr3b["itc_carry_forward"] = _figures(chain["carry_forward"])
        brought = _figures(chain["brought_forward"])
        if chain["opening_applied"]:
            applied = {"month": chain["opening_applied"]["month"].isoformat(),
                       "portal": _figures(chain["opening_applied"]["portal"]),
                       "replaced": _figures(chain["opening_applied"]["replaced"])}

    # ── GSTR-3B Table 4 (current portal structure as of May 2026) ──
    # Sub-rows: 4(A)(1) imports, 4(A)(5) all other ITC (= current period
    # inward tax), 4(B)(1) non-reclaimable reversal, 4(B)(2) reclaimable
    # reversal, 4(C) Net = 4(A) - 4(B), 4(D)(1) reclaimed, 4(D)(2) ineligible.
    # The reversal/reclaim rows aren't tracked by line item yet, so they
    # default to 0 — the frontend lets the user override them per period.
    # The ECRRS opening balance comes from the ITCReclaimLedger model
    # (per-business). When the user is viewing "All Businesses" we
    # aggregate the opening balances across every ledger so the
    # carry-forward card on the frontend stays accurate — previously this
    # was just None for the All-Businesses view, which silently hid the
    # number the user came here looking for.
    from billing.models import ITCReclaimLedger
    opening_balance = None
    if business_id:
        ledger = ITCReclaimLedger.objects.filter(business_id=business_id).first()
        if ledger is None:
            # None set yet: a zero balance, not "pick a business" (review of C-31).
            opening_balance = {"cgst": 0.0, "sgst": 0.0, "igst": 0.0, "total": 0.0, "as_of": None,
                               "business_count": 1, "configured": False}
        else:
            cgst = float(ledger.opening_cgst or 0)
            sgst = float(ledger.opening_sgst or 0)
            igst = float(ledger.opening_igst or 0)
            opening_balance = {
                "cgst": cgst,
                "sgst": sgst,
                "igst": igst,
                "total": cgst + sgst + igst,
                "as_of": ledger.opening_as_of.isoformat() if ledger.opening_as_of else None,
                "business_count": 1,
                "configured": True,
            }
    else:
        agg = ITCReclaimLedger.objects.aggregate(
            c=Sum("opening_cgst"),
            s=Sum("opening_sgst"),
            i=Sum("opening_igst"),
        )
        c = float(agg["c"] or 0)
        s = float(agg["s"] or 0)
        i = float(agg["i"] or 0)
        biz_count = ITCReclaimLedger.objects.exclude(
            Q(opening_cgst=0) & Q(opening_sgst=0) & Q(opening_igst=0)
        ).count()
        # Surface even a 0-total response so the frontend can distinguish
        # "no business has a ledger" from "ledger exists but is zero".
        opening_balance = {
            "cgst": c,
            "sgst": s,
            "igst": i,
            "total": c + s + i,
            "as_of": None,
            "business_count": biz_count,
            "configured": biz_count > 0,
        }

    gstr3b_table4 = {
        # 4(A) ITC Available
        "a_1_imports_goods": {"cgst": 0.0, "sgst": 0.0, "igst": 0.0},
        "a_2_imports_services": {"cgst": 0.0, "sgst": 0.0, "igst": 0.0},
        "a_3_rcm": {"cgst": 0.0, "sgst": 0.0, "igst": 0.0},
        "a_4_isd": {"cgst": 0.0, "sgst": 0.0, "igst": 0.0},
        "a_5_all_other_itc": {
            "cgst": float(inward_tax["cgst"]),
            "sgst": float(inward_tax["sgst"]),
            "igst": float(inward_tax["igst"]),
        },
        "a_total": {
            "cgst": float(inward_tax["cgst"]),
            "sgst": float(inward_tax["sgst"]),
            "igst": float(inward_tax["igst"]),
        },
        # 4(B) ITC Reversed — kept at 0 until per-line reversal tracking lands
        "b_1_non_reclaimable": {"cgst": 0.0, "sgst": 0.0, "igst": 0.0},
        "b_2_reclaimable": {"cgst": 0.0, "sgst": 0.0, "igst": 0.0},
        "b_total": {"cgst": 0.0, "sgst": 0.0, "igst": 0.0},
        # 4(C) Net ITC available = 4(A) - 4(B)
        "c_net_itc": {
            "cgst": float(inward_tax["cgst"]),
            "sgst": float(inward_tax["sgst"]),
            "igst": float(inward_tax["igst"]),
        },
        # 4(D) Other details
        "d_1_reclaimed": {"cgst": 0.0, "sgst": 0.0, "igst": 0.0},
        "d_2_ineligible": {"cgst": 0.0, "sgst": 0.0, "igst": 0.0},
        # ECRRS reclaim ledger context
        "ecrrs_opening_balance": opening_balance,
        "ecrrs_closing_balance": opening_balance,  # opening + 4(B)(2) - 4(D)(1); both 0 for now
    }

    # ── ITC Aging (Sec 16(4) cut-off) ──
    # ITC must be claimed by Nov 30 of the FY *following* the invoice date,
    # else it's forfeit. Bucket inward invoices by days-until-cutoff and
    # surface anything within 60 days as urgent.
    from datetime import date as _date
    today = timezone.localdate()
    inward_with_dates = (
        queryset.filter(type_of_invoice="inward")
        .values("id", "invoice_number", "invoice_date", "total_amount")
        .annotate(
            tax=Coalesce(
                Sum(F("lineitem__cgst") + F("lineitem__sgst") + F("lineitem__igst")),
                Decimal("0"),
            ),
        )
    )
    aging_buckets = {
        "fresh": {"label": "≤ 60 days to cutoff", "count": 0, "tax": 0.0},
        "warning": {"label": "60–180 days", "count": 0, "tax": 0.0},
        "stale": {"label": "180+ days (still claimable)", "count": 0, "tax": 0.0},
        "expired": {"label": "Past Sec 16(4) cutoff (forfeit)", "count": 0, "tax": 0.0},
    }
    urgent_invoices = []
    for inv in inward_with_dates:
        inv_date = inv["invoice_date"]
        if not inv_date:
            continue
        # FY of invoice: Apr-Mar
        fy_start = inv_date.year if inv_date.month >= 4 else inv_date.year - 1
        cutoff = _date(fy_start + 1, 11, 30)  # Nov 30 of following FY
        days_left = (cutoff - today).days
        tax_amt = float(inv["tax"])
        if days_left < 0:
            bucket = "expired"
        elif days_left <= 60:
            bucket = "fresh"
        elif days_left <= 180:
            bucket = "warning"
        else:
            bucket = "stale"
        aging_buckets[bucket]["count"] += 1
        aging_buckets[bucket]["tax"] += tax_amt
        if bucket in ("fresh", "expired") and len(urgent_invoices) < 50:
            urgent_invoices.append({
                "id": inv["id"],
                "invoice_number": inv["invoice_number"],
                "invoice_date": inv_date.isoformat(),
                "total_amount": float(inv["total_amount"]),
                "tax": tax_amt,
                "cutoff": cutoff.isoformat(),
                "days_left": days_left,
                "bucket": bucket,
            })
    urgent_invoices.sort(key=lambda x: x["days_left"])

    # (A "GSTR-1 vs 3B" variance used to sit here. Both sides summed the same
    # outward lines, so it was always about 0 and could detect nothing: M29.)

    # ── Effective ITC + Net Tax including the credit brought forward ──
    #     Output Tax            = period output
    #     Current-period ITC    = period inward tax
    # +   Credit brought forward = what earlier months left (C-01)
    # ±   Portal balance        = an opening inside the period, less what it replaced
    # =   Effective ITC         = their sum
    # =   Effective Net Tax     = cash due after Rule 88A, month by month
    # So Output − Effective ITC = Net Tax − the credit carried on. The ECRRS
    # balance is credit reversed and not yet reclaimed: it pays no tax, and
    # counting it in every period paid the same rupees again (C-06).
    brought_total = brought["total"] if brought else 0.0
    portal_change = applied["portal"]["total"] - applied["replaced"]["total"] if applied else 0.0
    current_itc_total = gstr3b["input_tax_credit"]["total"]
    effective = {
        "brought_forward": brought_total,
        "current_itc": current_itc_total,
        "effective_itc": current_itc_total + brought_total + portal_change,
        "effective_net_tax": gstr3b["net_payable"]["total"] if gstr3b["net_payable"] else None,
        "effective_cash": gstr3b["net_payable"],
        "effective_carry_forward": gstr3b["itc_carry_forward"],
    }

    # The period's invoice values, round-off and all (B-42): the GST page's
    # Outward Supply card for a month, as the stats give it for the year. The
    # slabs' totals are their lines', so the months didn't add up to the year
    # (review of G8, M4).
    values = Invoice.objects.filter(id__in=invoice_ids).aggregate(
        outward=Coalesce(Sum("total_amount", filter=Q(type_of_invoice="outward")), Decimal("0")),
        inward=Coalesce(Sum("total_amount", filter=Q(type_of_invoice="inward")), Decimal("0")),
    )

    values["credit_notes"] = sum((note.total_amount for note in notes), Decimal("0"))
    return Response({
        "rate_slabs": rate_slabs,
        "invoice_totals": _figures(values),
        "hsn_summary": hsn_summary,
        "gstr3b": gstr3b,
        "gstr3b_table4": gstr3b_table4,
        "itc_aging": {
            "buckets": aging_buckets,
            "urgent_invoices": urgent_invoices,
        },
        "net_payable_note": (
            "Net payable is worked out per GSTIN: pick one firm to see it." if not business_id
            else "Net tax is worked out per return month: pick whole months to see it." if not whole
            else None
        ),
        # The same, for the page to word: per_gstin, per_month or None.
        "net_payable_reason": "per_gstin" if not business_id else "per_month" if not whole else None,
        # The credit the period begins with, per head; none across firms or
        # for part of a month.
        "credit_brought_forward": brought,
        "opening_applied": applied,
        "effective": effective,
        "last_year_credit": last_year_credit(business_id),
    })



def gstr_export(view, request):
    """Export GSTR-1, GSTR-3B, and 2B matching data in GST portal format."""
    queryset = view.get_queryset()
    invoice_ids = list(queryset.values_list("id", flat=True))

    # Prefetch line items so the per-invoice loops below don't fire one
    # query per invoice (the previous N+1 made this endpoint take ~12s
    # for ~95 invoices over a remote-DB connection).
    outward_invoices = list(
        queryset.filter(type_of_invoice="outward")
        .select_related("customer", "business")
        .prefetch_related("lineitem_set")
    )
    inward_invoices = list(
        queryset.filter(type_of_invoice="inward")
        .select_related("customer", "business")
        .prefetch_related("lineitem_set")
    )

    # ── GSTR-1 ──

    # B2B: Invoices to registered dealers (customer has GSTIN)
    b2b_data = {}
    for inv in outward_invoices:
        cust_gst = clean_gstin(inv.party_gstin)
        if not cust_gst:
            continue  # Unregistered, or a placeholder like "NA"/"URP"
        items = inv.lineitem_set.all()
        inv_items = []
        for li in items:
            inv_items.append({
                "num": int(li.id),
                "itm_det": {
                    "txval": float(line_taxable(li)),
                    "rt": float(rate_as_percent(li.gst_tax_rate)),
                    "camt": float(li.cgst),
                    "samt": float(li.sgst),
                    "iamt": float(li.igst),
                },
            })
        if cust_gst not in b2b_data:
            b2b_data[cust_gst] = {"ctin": cust_gst, "inv": []}
        b2b_data[cust_gst]["inv"].append({
            "inum": inv.invoice_number,
            "idt": inv.invoice_date.strftime("%d-%m-%Y") if inv.invoice_date else "",
            "val": float(inv.total_amount),
            "pos": recorded_place_of_supply(inv) or cust_gst[:2],
            "rchrg": "N",
            "inv_typ": "R",
            "itms": inv_items,
        })
    b2b = list(b2b_data.values())

    # B2CS: Invoices to unregistered (no GSTIN, intra-state, <=2.5L)
    # B2C (unregistered buyers). One pass, because two independent passes
    # is how the gap appeared: the B2CS loop skipped every inter-state
    # invoice ("goes to B2CL") while the B2CL loop skipped everything at or
    # under B2CL_THRESHOLD — so an inter-state B2C sale below the threshold
    # was filed in NEITHER table and simply vanished from GSTR-1.
    #
    # The rule, matching gstr1_portal_json: inter-state above the threshold
    # is B2CL; everything else consolidates into B2CS, tagged INTER or
    # INTRA and carrying the head it was actually taxed under.
    #
    # Sums are Decimal and rounded once at the end. Accumulating with
    # `float +=` produced artifacts like 3.0000000000000004 in figures that
    # go to the portal.
    b2cs_agg = {}
    b2cl = []
    warnings = []
    flagged = set()
    filed = set(FiledPeriod.objects.filter(business_id__in={inv.business_id for inv in outward_invoices})
                .values_list("business_id", "year", "month"))
    for inv in outward_invoices:
        table, inter, pos, downgraded = classify_b2c(inv.business, inv)
        if table == "b2b":
            continue  # Registered — belongs in B2B
        in_filed = inv.invoice_date and (inv.business_id, inv.invoice_date.year, inv.invoice_date.month) in filed
        if gstin_problem(inv.party_gstin):
            warnings.append(f"{inv.invoice_number}: {inv.party_name}'s GSTIN {inv.party_gstin.strip()} "
                            f"isn't a GSTIN, so the sale is filed as B2C. {FILED_FIX if in_filed else 'Correct it on the customer.'}")
        # Filed local as it was booked, as the portal file says it (WK-3): its heads no longer read as the wrong ones.
        if downgraded and (said_local := _filed_local(inv, in_filed)):
            warnings.append(f"{inv.invoice_number}: {said_local}")

        items = inv.lineitem_set.all()

        if table == "b2cl":
            b2cl.append({
                "pos": pos,
                "inv": [{
                    # The app's own export: the tab links the bill by it (review of C-03).
                    "id": inv.id,
                    "inum": inv.invoice_number,
                    "idt": inv.invoice_date.strftime("%d-%m-%Y") if inv.invoice_date else "",
                    "val": float(inv.total_amount),
                    "itms": [{
                        "num": int(li.id),
                        "itm_det": {
                            "txval": float(line_taxable(li)),
                            "rt": float(rate_as_percent(li.gst_tax_rate)),
                            "iamt": float(li.igst),
                        },
                    } for li in items],
                }],
            })
            continue

        sply = "INTER" if inter else "INTRA"
        for li in items:
            rate = float(rate_as_percent(li.gst_tax_rate))
            key = (sply, pos, rate)
            agg = b2cs_agg.setdefault(key, {
                "sply_ty": sply, "pos": pos, "typ": "OE", "rt": rate,
                "txval": Decimal("0"), "camt": Decimal("0"),
                "samt": Decimal("0"), "iamt": Decimal("0"),
            })
            agg["txval"] += line_taxable(li)
            agg["camt"] += li.cgst or Decimal("0")
            agg["samt"] += li.sgst or Decimal("0")
            agg["iamt"] += li.igst or Decimal("0")
            # A row tagged one way but taxed the other is a pre-repair
            # line; say so, as gstr1_portal_json does, instead of handing
            # over a file the portal will reject.
            wrong = (sply == "INTER" and (li.cgst or li.sgst)) or (sply == "INTRA" and li.igst)
            if wrong and inv.id not in flagged:
                flagged.add(inv.id)
                heads = "CGST/SGST" if sply == "INTER" else "IGST"
                warnings.append(
                    f"{inv.invoice_number}: {sply.lower()}-state supply carries {heads} — {_heads_fix(inv)}"
                )

    # Credit notes in the period (C-30): CDNR, CDNUR, or off the B2CS row. With their bills' lines, which note_table's
    # classify_b2c reads (PR 2's WK-3): not a query a note (the scoped review's RW-6).
    cdnr_data, cdnur, note_list = {}, [], []
    notes = list(notes_for(request).prefetch_related("invoice__lineitem_set"))
    for note in notes:
        table, inter, pos = note_table(note)
        slabs = note_slabs(note)
        # Each note as the GSTR-1 tab lists it, with where it is filed.
        note_list.append({
            "id": note.id, "nt_num": note.note_number, "nt_dt": note.note_date.isoformat(),
            "party_name": note.party_name, "invoice_id": note.invoice_id, "inum": note.invoice.invoice_number,
            "table": table, "pos": pos, "val": float(note.total_amount),
            **{k: float(sum((slab[k] for slab in slabs.values()), Decimal("0"))) for k in ("txval", "camt", "samt", "iamt")},
        })
        entry = {
            "id": note.id, "ntty": "C", "nt_num": note.note_number, "nt_dt": note.note_date.strftime("%d-%m-%Y"),
            "val": float(note.total_amount), "pos": pos, "inum": note.invoice.invoice_number,
            "itms": [{"num": i + 1, "itm_det": {"rt": rt, **{k: float(v) for k, v in slab.items()}}}
                     for i, (rt, slab) in enumerate(sorted(slabs.items()))],
        }
        if change := note_party_change(note):
            warnings.append(f"Credit note {note.note_number}: {change}.")
        if table == "cdnr":
            ctin = clean_gstin(note.invoice.party_gstin)
            cdnr_data.setdefault(ctin, {"ctin": ctin, "nt": []})["nt"].append({**entry, "rchrg": "N", "inv_typ": "R"})
        elif table == "cdnur":
            cdnur.append({**entry, "typ": "B2CL"})
        else:
            sply = "INTER" if inter else "INTRA"
            for rate, slab in slabs.items():
                row = b2cs_agg.setdefault((sply, pos, rate), {
                    "sply_ty": sply, "pos": pos, "typ": "OE", "rt": rate,
                    "txval": Decimal("0"), "camt": Decimal("0"), "samt": Decimal("0"), "iamt": Decimal("0"),
                })
                for k in ("txval", "camt", "samt", "iamt"):
                    row[k] -= slab[k]
    b2cs = [
        {**row, **{k: float(row[k].quantize(TWO_PLACES))
                   for k in ("txval", "camt", "samt", "iamt")}}
        for row in b2cs_agg.values()
    ]

    # HSN Summary, in Table 12's two tabs (H11), as the portal file files it.
    items_all = LineItem.objects.filter(invoice_id__in=invoice_ids)
    hsn_agg = {"hsn_b2b": {}, "hsn_b2c": {}}
    for inv in outward_invoices:
        tab = hsn_agg[_hsn_tab(inv.party)]
        for li in inv.lineitem_set.all():
            code = li.hsn_code or "0"
            h = tab.setdefault(code, {"hsn_sc": code, "qty": 0, "txval": 0, "camt": 0, "samt": 0, "iamt": 0})
            h["qty"] += float(li.quantity)
            h["txval"] += float(line_taxable(li))
            h["camt"] += float(li.cgst)
            h["samt"] += float(li.sgst)
            h["iamt"] += float(li.igst)
    for note in notes:
        tab = hsn_agg[_hsn_tab(note.invoice.party)]
        for line in note.lines.all():
            code = line.hsn_code or "0"
            h = tab.setdefault(code, {"hsn_sc": code, "qty": 0, "txval": 0, "camt": 0, "samt": 0, "iamt": 0})
            h["qty"] -= float(line.quantity)
            h["txval"] -= float(line_taxable(line))
            h["camt"] -= float(line.cgst)
            h["samt"] -= float(line.sgst)
            h["iamt"] -= float(line.igst)
    hsn = {tab: list(rows.values()) for tab, rows in hsn_agg.items()}

    gstr1 = {"b2b": b2b, "b2cs": b2cs, "b2cl": b2cl, "cdnr": list(cdnr_data.values()), "cdnur": cdnur, "hsn": hsn,
             "credit_notes": note_list}

    # ── GSTR-3B ──
    outward_items = items_all.filter(invoice__type_of_invoice="outward")
    inward_items = items_all.filter(invoice__type_of_invoice="inward")

    ot = outward_items.aggregate(
        txval=Coalesce(Sum(line_taxable_expr()), Decimal("0")),
        cgst=Coalesce(Sum("cgst"), Decimal("0")),
        sgst=Coalesce(Sum("sgst"), Decimal("0")),
        igst=Coalesce(Sum("igst"), Decimal("0")),
    )
    it = inward_items.aggregate(
        txval=Coalesce(Sum(line_taxable_expr()), Decimal("0")),
        cgst=Coalesce(Sum("cgst"), Decimal("0")),
        sgst=Coalesce(Sum("sgst"), Decimal("0")),
        igst=Coalesce(Sum("igst"), Decimal("0")),
    )

    # 3.1(a) net of the period's credit notes (C-30).
    for note in notes:
        for line in note.lines.all():
            ot["txval"] -= line_taxable(line)
            for h in HEADS:
                ot[h] -= getattr(line, h) or 0
    # 3.1(a) is never below 0: the notes' tax beyond the sales is carried to
    # the next month's, as the portal's negative liability statement (R1-F10).
    if any(ot[h] < 0 for h in ("txval", *HEADS)):
        beyond = ", ".join(f"{h.upper()} ₹{-ot[h]:,.2f}" for h in HEADS if ot[h] < 0)
        warnings.append("GSTR-3B 3.1(a): the period's credit notes are more than its sales, so it shows 0"
                        + (f" and {beyond} is carried to the next month's tax." if beyond else "."))
    osup = {k: float(max(ot[h], Decimal("0"))) for k, h in (("txval", "txval"), ("camt", "cgst"), ("samt", "sgst"),
                                                            ("iamt", "igst"))}
    gstr3b = {
        "sup_details": {
            "osup_det": osup,
        },
        "itc_elg": {
            # "OTH" = all other ITC (GSTR-3B table 4(A)(5)). This used to say
            # "IMPG" (import of goods), which files every rupee of domestic
            # purchase tax under imports.
            "itc_avl": [{"ty": "OTH", "iamt": float(it["igst"]), "camt": float(it["cgst"]), "samt": float(it["sgst"])}],
        },
        "intr_ltfee": {
            "intr_details": {"iamt": 0, "camt": 0, "samt": 0},
        },
        # Cash per head after Rule 88A, for one GSTIN (M29); none across firms.
        "tax_pmt": None,
    }
    start, end = _period(request)
    if request.query_params.get("business_id") and _whole_months(start, end):
        cash = _credit(request.query_params["business_id"], items_all, start, end)["cash"]
        gstr3b["tax_pmt"] = {h: float(cash[h]) for h in HEADS}

    # ── GSTR-2B Matching (basic) ──
    # Compare inward invoices against expected data
    inward_list = []
    for inv in inward_invoices:
        items = inv.lineitem_set.all()
        total_tax = sum(float(li.cgst + li.sgst + li.igst) for li in items)
        total_taxable = sum(float(line_taxable(li)) for li in items)
        inward_list.append({
            "invoice_number": inv.invoice_number,
            "invoice_date": inv.invoice_date.strftime("%d-%m-%Y") if inv.invoice_date else "",
            "supplier_name": inv.party_name,
            "supplier_gstin": inv.party_gstin,
            "taxable_value": total_taxable,
            "tax_amount": total_tax,
            "total": float(inv.total_amount),
        })

    return Response({
        "gstr1": gstr1,
        "gstr3b": gstr3b,
        "gstr2b": {"inward_invoices": inward_list},
        "warnings": warnings,
    })



def gstr1_portal_json(view, request):
    """GSTR-1 as the GST portal offline tool's import JSON.

    One business, one month — that's the granularity the portal files at,
    so unlike gstr_export this endpoint refuses to run without both.
    Returns {"file": <upload as-is>, "meta": {counts, skipped, warnings}}:
    only `file` goes to the portal; extra keys inside it break the import,
    which is why the diagnostics live outside it.

    Differences from the gstr_export shape that the portal cares about:
    - gstin/fp header present, values quantized to exactly 2 decimals
      (float artifacts like 0.30000000000000004 fail schema validation)
    - b2cs carries the mandatory sply_ty, and inter-state B2C sales at or
      under the B2CL threshold are filed here as INTER rows — previously
      they fell through both sections and were silently missing
    - b2cl groups invoices under one entry per place of supply
    - per-invoice items are aggregated per rate slab with serial nums
    - HSN summary (table 12, mandatory since 2021) is included
    """
    try:
        business = Business.objects.get(id=int(request.query_params.get("business_id") or 0))
    except (ValueError, Business.DoesNotExist):
        return Response({"error": "A valid business_id is required."}, status=400)
    try:
        month = int(request.query_params.get("month") or 0)
        year = int(request.query_params.get("year") or 0)
        assert 1 <= month <= 12 and 2017 <= year <= 2099
    except (ValueError, AssertionError):
        return Response({"error": "month (1-12) and year are required."}, status=400)

    gstin = clean_gstin(business.gst_number)
    if not gstin:
        return Response(
            {"error": f"Business '{business.name}' has no 15-character GSTIN — "
                      "set it before generating a portal file."},
            status=400,
        )

    def r2(x):
        return float(Decimal(x or 0).quantize(TWO_PLACES))

    def rate_pct(li):
        r = li.gst_tax_rate or Decimal(0)
        return float(rate_as_percent(r))

    # The portal's unit codes; the app's other units, tola and ounce, are OTH.
    # A set, a pair or a dozen filed as OTH (review of P2-G1, with A-15).
    UQC = {"gms": "GMS", "gm": "GMS", "g": "GMS", "kg": "KGS", "kgs": "KGS",
           "pcs": "PCS", "pc": "PCS", "nos": "NOS", "carat": "CTM", "ct": "CTM",
           "set": "SET", "pair": "PRS", "box": "BOX", "dozen": "DOZ", "mtr": "MTR",
           "ltr": "LTR", "ml": "MLT", "unit": "UNT"}

    invoices = (
        Invoice.objects.filter(
            business=business, type_of_invoice="outward",
            invoice_date__year=year, invoice_date__month=month,
        )
        .select_related("customer")
        .prefetch_related("lineitem_set")
        .order_by("invoice_date", "id")
    )

    skipped, warnings, issues = [], [], []
    said = set()
    filed = FiledPeriod.objects.filter(business=business, year=year, month=month).exists()

    def issue(level, title, detail, inv=None, customer=None, link="bill", amount=None):
        """Something the file left out ("skipped") or to check before uploading
        it ("check"), naming where to fix it, for the GSTR-1 tab to list (C-04).
        skipped and warnings keep the same words as text for other readers.
        A bill is named once for one problem, however many lines have it."""
        if (level, inv.id if inv else None, detail) in said:
            return
        said.add((level, inv.id if inv else None, detail))
        (skipped if level == "skipped" else warnings).append(f"{title}: {detail}")
        issues.append({
            "level": level, "title": title, "detail": detail, "link": link,
            "invoice_id": inv.id if inv else None,
            "date": inv.invoice_date.isoformat() if inv and inv.invoice_date else None,
            "customer_id": customer.id if customer else None,
            # A bill with no number is told apart by its amount.
            "amount": f"{amount:.2f}" if amount is not None else None,
        })

    b2b_data, b2cl_data, b2cs_agg = {}, {}, {}
    hsn_agg = {"hsn_b2b": {}, "hsn_b2c": {}}
    counts = {"b2b": 0, "b2cl": 0, "b2cs": 0}

    def slabs(items):
        """Aggregate an invoice's lines into per-rate slabs (portal itms)."""
        agg = {}
        for li in items:
            rt = rate_pct(li)
            s = agg.setdefault(rt, {"txval": Decimal(0), "camt": Decimal(0),
                                    "samt": Decimal(0), "iamt": Decimal(0)})
            s["txval"] += line_taxable(li)
            s["camt"] += li.cgst or 0
            s["samt"] += li.sgst or 0
            s["iamt"] += li.igst or 0
        return agg

    for inv in invoices:
        items = list(inv.lineitem_set.all())
        label = inv.invoice_number or "Bill with no number"
        if not inv.invoice_number or not inv.invoice_date:
            issue("skipped", label, "missing invoice number or date, so it can't be filed", inv,
                  amount=None if inv.invoice_number else (inv.total_amount or 0))
            continue
        if not items:
            issue("skipped", label, "has no items, so it can't be filed", inv)
            continue
        if len(inv.invoice_number) > 16:
            # CGST Rule 46(b): the portal rejects a longer number.
            issue("check", label, f"the number is {len(inv.invoice_number)} characters; the portal takes 16 at most "
                  "(CGST Rule 46(b))", inv)
        if char := stray_character(inv.invoice_number):
            # ...and letters, digits, "-" and "/" only (review of C-04).
            issue("check", label, f'the number has {char}; the portal takes letters, digits, "-" and "/" only '
                  "(CGST Rule 46(b))", inv)

        agg = slabs(items)
        idt = inv.invoice_date.strftime("%d-%m-%Y")
        val = r2(inv.total_amount)
        # The party as on the bill: a filed month files as it was filed (C-23).
        cust_gstin = clean_gstin(inv.party_gstin)
        if gstin_problem(inv.party_gstin):
            # On file from before the API refused typos: filed as B2C, the
            # buyer gets no credit, so say so before it goes up.
            issue("check", label, f"{inv.party_name}'s GSTIN {inv.party_gstin.strip()} isn't a GSTIN, "
                  "so the sale is filed as B2C and the buyer gets no credit. "
                  + (FILED_FIX if filed else "Correct it on the customer, then download again."),
                  inv, inv.customer, link="bill" if filed else "customer")

        if cust_gstin:
            itms = [
                {"num": i + 1, "itm_det": {
                    "txval": r2(s["txval"]), "rt": rt,
                    "camt": r2(s["camt"]), "samt": r2(s["samt"]),
                    "iamt": r2(s["iamt"]), "csamt": 0,
                }}
                for i, (rt, s) in enumerate(sorted(agg.items()))
            ]
            pos = recorded_place_of_supply(inv) or cust_gstin[:2]
            b2b_data.setdefault(cust_gstin, {"ctin": cust_gstin, "inv": []})["inv"].append({
                "inum": inv.invoice_number, "idt": idt, "val": val,
                "pos": pos, "rchrg": "N", "inv_typ": "R", "itms": itms,
            })
            counts["b2b"] += 1
            firm = state_code(business)
            local = any(s["camt"] or s["samt"] for s in agg.values())
            if firm and pos != firm and local:
                # Heads that contradict the row's place: the portal refuses
                # CGST/SGST on an inter-state row and IGST on a local one
                # (review of PR 1, I3). A walk-in whose GSTIN was filled in
                # later takes an open month's bills here. Which heads are wrong
                # depends on where the goods went, so both remedies are named.
                issue("check", label, "an inter-state sale to a registered dealer carries CGST/SGST. If the goods "
                      "were sent to them, run fix_tax_heads; if they bought at the counter, set its place of supply "
                      "on the bill to the firm's State, and its tax follows.", inv)
            elif firm and pos == firm and any(s["iamt"] for s in agg.values()):
                issue("check", label, "a local sale to a registered dealer carries IGST. If they bought at the "
                      "counter, run fix_tax_heads; if the goods were sent to another State, set that State as its "
                      "place of supply on the bill, and its tax follows.", inv)
            elif pos == firm != cust_gstin[:2]:
                # A counter sale to a dealer registered elsewhere (review of
                # B-05): their credit for CGST + SGST charged here is refused.
                issue("check", label, f"{inv.party_name} is registered in another State and can't claim the "
                      "CGST + SGST of a sale at the counter. If the goods were sent to them, make it IGST.", inv)
            continue

        table, inter, pos, downgraded = classify_b2c(business, inv)
        if downgraded and (said_local := _filed_local(inv, filed)):
            issue("check", label, said_local, inv, inv.customer, link="bill")
        elif downgraded:
            issue("check", label, f"{inv.party_name}'s State \"{inv.party_state.strip()}\" isn't one the "
                  "app knows, so the sale is filed as local. "
                  + (FILED_FIX if filed else "Correct the State on the customer."),
                  inv, inv.customer, link="bill" if filed else "customer")

        if table == "b2cl":
            itms = [
                {"num": i + 1, "itm_det": {
                    "txval": r2(s["txval"]), "rt": rt,
                    "iamt": r2(s["iamt"]), "csamt": 0,
                }}
                for i, (rt, s) in enumerate(sorted(agg.items()))
            ]
            b2cl_data.setdefault(pos, {"pos": pos, "inv": []})["inv"].append({
                "inum": inv.invoice_number, "idt": idt, "val": val, "itms": itms,
            })
            counts["b2cl"] += 1
            if any(s["camt"] or s["samt"] for s in agg.values()):
                # B2CL files IGST only: the rest dropped out in silence (review of C-03).
                issue("check", label, "a sale to another State over ₹1 lakh carries CGST/SGST, which B2CL can't "
                      f"file: {_heads_fix(inv)}", inv)
            continue

        # Consolidated B2C: intra-state at any value, inter-state <= threshold.
        sply = "INTER" if inter else "INTRA"
        for rt, s in agg.items():
            b = b2cs_agg.setdefault((sply, pos, rt), {
                "sply_ty": sply, "pos": pos, "typ": "OE", "rt": rt,
                "txval": Decimal(0), "camt": Decimal(0),
                "samt": Decimal(0), "iamt": Decimal(0),
            })
            b["txval"] += s["txval"]
            b["camt"] += s["camt"]
            b["samt"] += s["samt"]
            b["iamt"] += s["iamt"]
            if sply == "INTRA" and s["iamt"]:
                issue("check", label, "a local sale carries IGST: run fix_tax_heads", inv)
            if sply == "INTER" and (s["camt"] or s["samt"]):
                issue("check", label, f"an inter-state sale carries CGST/SGST: {_heads_fix(inv)}", inv)
        counts["b2cs"] += 1

    # Credit notes of the month (C-30): CDNR for a registered buyer, CDNUR
    # against a B2CL bill, else taken off the month's B2CS row.
    from billing.models import CreditNote

    # With their bills' lines, as the GST page's export reads them (RW-6).
    notes = list(CreditNote.objects.filter(business=business, note_date__year=year, note_date__month=month)
                 .select_related("business", "invoice").prefetch_related("lines", "invoice__lineitem_set")
                 .order_by("note_date", "id"))
    cdnr_data, cdnur_data = {}, []
    counts.update(cdnr=0, cdnur=0, b2cs_notes=0)
    for note in notes:
        table, inter, pos = note_table(note)
        rates = note_slabs(note)
        head = {"ntty": "C", "nt_num": note.note_number, "nt_dt": note.note_date.strftime("%d-%m-%Y"),
                "val": r2(note.total_amount)}
        if change := note_party_change(note):
            issue("check", f"Credit note {note.note_number}", f"{change}. " + (
                FILED_FIX if filed else "To print it the same, an admin deletes the note and makes it again."),
                note.invoice)
        if table == "cdnr":
            ctin = clean_gstin(note.invoice.party_gstin)
            itms = [{"num": i + 1, "itm_det": {"txval": r2(s["txval"]), "rt": rt, "camt": r2(s["camt"]),
                                               "samt": r2(s["samt"]), "iamt": r2(s["iamt"]), "csamt": 0}}
                    for i, (rt, s) in enumerate(sorted(rates.items()))]
            cdnr_data.setdefault(ctin, {"ctin": ctin, "nt": []})["nt"].append(
                {**head, "pos": pos, "rchrg": "N", "inv_typ": "R", "itms": itms})
        elif table == "cdnur":
            itms = [{"num": i + 1, "itm_det": {"txval": r2(s["txval"]), "rt": rt, "iamt": r2(s["iamt"]), "csamt": 0}}
                    for i, (rt, s) in enumerate(sorted(rates.items()))]
            cdnur_data.append({"typ": "B2CL", **head, "pos": pos, "itms": itms})
        else:
            sply = "INTER" if inter else "INTRA"
            for rt, slab in rates.items():
                b = b2cs_agg.setdefault((sply, pos, rt), {
                    "sply_ty": sply, "pos": pos, "typ": "OE", "rt": rt,
                    "txval": Decimal(0), "camt": Decimal(0), "samt": Decimal(0), "iamt": Decimal(0),
                })
                for k in ("txval", "camt", "samt", "iamt"):
                    b[k] -= slab[k]
        counts[{"cdnr": "cdnr", "cdnur": "cdnur"}.get(table, "b2cs_notes")] += 1
    # A row the month's notes took to nothing is no row.
    b2cs_agg = {key: b for key, b in b2cs_agg.items() if any(b[k] for k in ("txval", "camt", "samt", "iamt"))}

    # HSN summary (table 12) over everything that made it into the file, in
    # its B2B and B2C tabs: since the April/May 2025 periods the portal takes
    # them separately and ties each tab to its own sections (H11).
    for inv in invoices:
        if not inv.invoice_number or not inv.invoice_date:
            continue
        tab = hsn_agg[_hsn_tab(inv.party)]
        for li in inv.lineitem_set.all():
            hsn = (li.hsn_code or "").strip()
            service = _is_service(hsn)
            uqc = "NA" if service else UQC.get((li.unit or "").strip().lower(), "OTH")
            rt = rate_pct(li)
            h = tab.setdefault((hsn, uqc, rt), {
                "hsn_sc": hsn, "desc": (li.product_name or "")[:30], "uqc": uqc,
                "rt": rt, "qty": Decimal(0), "txval": Decimal(0),
                "camt": Decimal(0), "samt": Decimal(0), "iamt": Decimal(0),
            })
            h["qty"] += 0 if service else (li.quantity or 0)
            h["txval"] += line_taxable(li)
            h["camt"] += li.cgst or 0
            h["samt"] += li.sgst or 0
            h["iamt"] += li.igst or 0
            if not hsn:
                issue("check", inv.invoice_number, f'the line "{li.product_name}" has no HSN code', inv)
            elif problem := hsn_problem(hsn):
                issue("check", inv.invoice_number, f'the line "{li.product_name}": {problem}', inv)
    # Net of the month's credit notes, in the tab of the bill each credits (C-30, C2).
    for note in notes:
        tab = hsn_agg[_hsn_tab(note.invoice.party)]
        for li in note.lines.all():
            hsn = (li.hsn_code or "").strip()
            service = _is_service(hsn)
            uqc = "NA" if service else UQC.get((li.unit or "").strip().lower(), "OTH")
            rt = rate_pct(li)
            h = tab.setdefault((hsn, uqc, rt), {
                "hsn_sc": hsn, "desc": (li.product_name or "")[:30], "uqc": uqc,
                "rt": rt, "qty": Decimal(0), "txval": Decimal(0),
                "camt": Decimal(0), "samt": Decimal(0), "iamt": Decimal(0),
            })
            h["qty"] -= 0 if service else (li.quantity or 0)
            h["txval"] -= line_taxable(li)
            h["camt"] -= li.cgst or 0
            h["samt"] -= li.sgst or 0
            h["iamt"] -= li.igst or 0

    fp = f"{month:02d}{year}"
    file_obj = {"gstin": gstin, "fp": fp, "version": "GST3.2.1", "hash": "hash"}
    if b2b_data:
        file_obj["b2b"] = list(b2b_data.values())
    if b2cl_data:
        file_obj["b2cl"] = list(b2cl_data.values())
    if cdnr_data:
        file_obj["cdnr"] = list(cdnr_data.values())
    if cdnur_data:
        file_obj["cdnur"] = cdnur_data
    if b2cs_agg:
        file_obj["b2cs"] = [
            {"sply_ty": b["sply_ty"], "pos": b["pos"], "typ": b["typ"], "rt": b["rt"],
             "txval": r2(b["txval"]),
             **({"iamt": r2(b["iamt"])} if b["sply_ty"] == "INTER"
                else {"camt": r2(b["camt"]), "samt": r2(b["samt"])}),
             "csamt": 0}
            for b in b2cs_agg.values()
        ]
    hsn_tabs = {
        tab: [
            {"num": i + 1, "hsn_sc": h["hsn_sc"], "desc": h["desc"], "uqc": h["uqc"],
             "qty": r2(h["qty"]), "rt": h["rt"], "txval": r2(h["txval"]),
             "camt": r2(h["camt"]), "samt": r2(h["samt"]),
             "iamt": r2(h["iamt"]), "csamt": 0}
            for i, h in enumerate(rows.values())
        ]
        for tab, rows in hsn_agg.items() if rows
    }
    if hsn_tabs:
        file_obj["hsn"] = hsn_tabs
    # Table 13, documents issued (mandatory): doc_num 1 is "invoices for
    # outward supply"; one row per number series of the month (H11).
    fy_from = date(year if month >= 4 else year - 1, 4, 1)
    elsewhere = (
        Invoice.objects.filter(business=business, type_of_invoice="outward",
                               invoice_date__gte=fy_from, invoice_date__lt=date(fy_from.year + 1, 4, 1))
        .exclude(invoice_date__year=year, invoice_date__month=month)
        .exclude(invoice_number="")
        .values_list("invoice_number", flat=True)
    )
    docs = document_series([inv.invoice_number for inv in invoices if inv.invoice_number], elsewhere)
    # doc_num 5, credit notes (C-30). Delivery challans are left out: the user
    # chose to leave that row to the CA (20 Nov 2026).
    notes_elsewhere = (
        CreditNote.objects.filter(business=business, note_date__gte=fy_from, note_date__lt=date(fy_from.year + 1, 4, 1))
        .exclude(note_date__year=year, note_date__month=month)
        .values_list("note_number", flat=True)
    )
    note_docs = document_series([note.note_number for note in notes], notes_elsewhere)
    doc_det = [{"doc_num": num, "docs": rows} for num, rows in ((1, docs), (5, note_docs)) if rows]
    if doc_det:
        file_obj["doc_issue"] = {"doc_det": doc_det}
    for d in docs:
        if d["cancel"] > max(10, d["net_issue"]):
            issue("check", "Table 13", f"numbers {d['from']} to {d['to']} leave {d['cancel']} unused, filed as "
                  "cancelled. If a number was mistyped, correct it before filing.", link="bills")

    # The file's own taxable value, by table, for the tab to set against the
    # books (review of C-03); each row is rounded to the paisa.
    by_table = {
        "b2b": sum(i["itm_det"]["txval"] for g in b2b_data.values() for v in g["inv"] for i in v["itms"]),
        "b2cl": sum(i["itm_det"]["txval"] for g in b2cl_data.values() for v in g["inv"] for i in v["itms"]),
        "b2cs": sum(r2(b["txval"]) for b in b2cs_agg.values()),
        # Notes lower the month's taxable value: as minus figures (C-30).
        "cdnr": -sum(i["itm_det"]["txval"] for g in cdnr_data.values() for n in g["nt"] for i in n["itms"]),
        "cdnur": -sum(i["itm_det"]["txval"] for n in cdnur_data for i in n["itms"]),
    }
    rows = (sum(len(v["itms"]) for g in [*b2b_data.values(), *b2cl_data.values()] for v in g["inv"])
            + len(b2cs_agg)
            + sum(len(n["itms"]) for g in cdnr_data.values() for n in g["nt"])
            + sum(len(n["itms"]) for n in cdnur_data))
    total_txval = sum(by_table.values())

    return Response({
        "file": file_obj,
        "meta": {
            "business": business.name, "gstin": gstin, "fp": fp,
            "invoice_counts": counts,
            "taxable_total": round(total_txval, 2),
            "taxable_by_table": {table: round(value, 2) for table, value in by_table.items()},
            "rows": rows,
            "skipped": skipped, "warnings": warnings, "issues": issues,
        },
    })

