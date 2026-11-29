"""Where a supply is taxed, and under which head.

Kept apart from views and models so both the invoice write paths and the
inward-bills module decide this the same way, and so the rules can be unit
tested without a request.
"""

import re
from decimal import ROUND_HALF_UP, Decimal

PAISA = Decimal("0.01")


THOUSANDTH = Decimal("0.001")  # LineItem.quantity and rate keep 3 decimals


def unit_split(quantity, rate, taxable):
    """(quantity, rate) for a line whose taxable value is known but whose
    quantity x rate is 0 (H8).

    It keeps the weight (or the price) the line has when the other figure,
    worked out to the 3 decimals the columns hold, rounds back to the taxable
    value's paisa: 10 x 0 for Rs 10,000 is 10 x 1,000, so GSTR-1's Table 12
    still says 10 GMS. Otherwise it is one unit at the taxable value.
    """
    quantity, rate, taxable = Decimal(str(quantity or 0)), Decimal(str(rate or 0)), to_paise(taxable)
    if quantity > 0 and rate == 0:
        rate = (taxable / quantity).quantize(THOUSANDTH, rounding=ROUND_HALF_UP)
        if to_paise(quantity * rate) == taxable:
            return quantity, rate
    elif rate > 0 and quantity == 0:
        quantity = (taxable / rate).quantize(THOUSANDTH, rounding=ROUND_HALF_UP)
        if quantity > 0 and to_paise(quantity * rate) == taxable:
            return quantity, rate
    return Decimal("1"), taxable


def is_one_lot(unit, quantity, rate):
    """A GSTR-2A purchase's line: one lot, its rate the invoice's taxable value
    (services/gstr2a_import.py). One priced at nothing isn't one: its taxable
    is in its amount, as any line's. Moving its value to the round-off made it
    a bill of tax alone (review of PR 1, M2)."""
    return unit == "lot" and quantity == 1 and (rate or 0) > 0


def line_taxable(line):
    """A line's taxable value as stored, to the paisa (half up): its amount
    less its tax (B-28, review of G6). Quantity x rate summed across lines
    filed a paisa off the invoice, and rupees off a document's line kept at
    its own taxable (B-12). Two lines hold their taxable elsewhere: a GSTR-2A
    purchase, one lot whose amount is the invoice value with the supplier's
    rounding in it, is its rate; a line kept with no amount, from before
    amounts were, is quantity x rate. Mirrored by lineTaxable in
    src/utils/money.ts."""
    if is_one_lot(getattr(line, "unit", ""), line.quantity, line.rate):
        value = line.rate or 0
    elif not line.amount:
        value = (line.quantity or 0) * (line.rate or 0)
    else:
        value = line.amount - (line.cgst or 0) - (line.sgst or 0) - (line.igst or 0)
    return to_paise(value)


def line_taxable_expr(prefix=""):
    """line_taxable for a query; `prefix` reaches the line from another model."""
    from django.db.models import Case, DecimalField, F, When
    from django.db.models.functions import Round

    return Round(Case(
        When(**{f"{prefix}unit": "lot", f"{prefix}quantity": 1, f"{prefix}rate__gt": 0}, then=F(f"{prefix}rate")),
        When(**{f"{prefix}amount": 0}, then=F(f"{prefix}quantity") * F(f"{prefix}rate")),
        default=F(f"{prefix}amount") - F(f"{prefix}cgst") - F(f"{prefix}sgst") - F(f"{prefix}igst"),
        output_field=DecimalField(max_digits=24, decimal_places=6),
    ), 2)


def to_paise(value):
    """Round to the paisa, half-up (the GST convention)."""
    return Decimal(str(value or 0)).quantize(PAISA, rounding=ROUND_HALF_UP)


def rounded_bill(lines_total):
    """A sale's ``(round_off, total)``: its lines' amounts to the rupee, 50
    paise or more going up, away from zero for a credit (B-42, decided 25 Oct).
    The round-off is what is added to the lines, whose taxable value and tax
    stay exact. Mirrored by roundedBill in src/utils/money.ts."""
    lines_total = Decimal(str(lines_total or 0))
    total = lines_total.quantize(Decimal("1"), rounding=ROUND_HALF_UP)
    return total - lines_total, total


def bill_total(invoice, lines_total, before=None):
    """The bill's ``(round_off, total)`` for lines whose amounts sum to
    ``lines_total`` (B-42). A sale rounds to the rupee when it's made, and
    again when an edit changes its lines' money: ``before`` is their sum as
    the edit found it, so the same sum keeps the round-off stored and a bill
    from before round-off, edited for its payment mode, keeps the total it was
    filed with. A purchase keeps its supplier's round-off, set where its total
    is given."""
    from billing.constants import INVOICE_TYPE_OUTWARD

    lines_total = Decimal(str(lines_total or 0))
    if invoice.type_of_invoice == INVOICE_TYPE_OUTWARD and (before is None or Decimal(str(before)) != lines_total):
        return rounded_bill(lines_total)
    round_off = Decimal(str(invoice.round_off or 0))
    return round_off, lines_total + round_off


# The legal GST rate slabs, as percents. This list is what makes a rate of
# unknown shape resolvable without guessing: no slab is a slab again when
# multiplied by 100, so at most one reading of any value is legal.
#
# The 0.25% diamond/stone slab is the case that mattered. The old heuristic
# everywhere was `value > 1 ? value / 100 : value`, which reads 0.25 as
# "already a fraction" and stores 0.25 — twenty-five percent, a hundred times
# the intended tax. 1% broke the same way (1 is not > 1, so it stored as 100%).
# 25% and 100% are not GST slabs at all, which is precisely why the allowlist
# can recover the intent instead of preserving the corruption.
GST_SLABS = (
    Decimal("0"),
    Decimal("0.1"),  # merchant exports
    Decimal("0.25"),
    Decimal("1"),
    Decimal("1.5"),
    Decimal("3"),
    Decimal("5"),
    Decimal("12"),
    Decimal("18"),
    Decimal("28"),
    Decimal("40"),  # de-merit slab, in force since 22 Sep 2025
)


def slab_names():
    """The slabs as a person reads them: "0%, 0.1%, ... or 40%"."""
    names = [f"{slab.normalize():f}%" for slab in GST_SLABS]
    return f"{', '.join(names[:-1])} or {names[-1]}"


def slab_rate(value):
    """A rate of either shape as the slab fraction it means, read as
    normalize_rate reads a stored one (0.25 is 0.25%, 1 is 1%, 0.03 and 3 are
    3%), or None when it isn't a slab (A-28: a backup's "0.0300" mapped as a
    percent came as 0.0003)."""
    try:
        rate = normalize_rate(value, assume="fraction")
    except (ArithmeticError, ValueError, TypeError):
        return None
    return rate if rate.is_finite() and rate * 100 in GST_SLABS else None


def _resolve_percent(value):
    """Return the percent this value must mean, or None if it is off-slab.

    Tries both readings and lets the slab list pick. Decimal compares
    numerically, so 0.030 and 3.000 match their slabs despite the trailing
    zeros the database hands back.
    """
    v = Decimal(str(value))
    if v == 0:
        return Decimal("0")
    for slab in GST_SLABS:
        if v == slab:
            return slab  # already a percent: 0.25, 3, 18
    scaled = v * 100
    for slab in GST_SLABS:
        if scaled == slab:
            return slab  # a stored fraction: 0.0025, 0.03, 0.18
    return None


def normalize_rate(value, assume="percent"):
    """Resolve a rate of either shape to the fraction form the DB stores.

    `assume` only decides off-slab values ("percent" or "fraction") — every
    legal slab is resolved by the allowlist regardless of what it says. Pass
    the shape the call site actually receives.

    Idempotent on all slabs: normalize_rate(normalize_rate(x)) == normalize_rate(x).
    """
    percent = _resolve_percent(value)
    if percent is None:
        v = Decimal(str(value))
        # A stored fraction can never exceed 1, so anything above 1 is a
        # percent whatever the caller assumed. Without this an off-slab 7%
        # arriving as 7 under assume="fraction" was stored as 700%.
        percent = v if (v > 1 or assume == "percent") else v * 100
    return percent / 100


def rate_as_percent(stored):
    """Stored rate -> the percent a person, a GSTR table or an export expects.

    Off-slab values are treated as the fraction the column is contracted to
    hold. On-slab values are resolved by the allowlist, so a row still holding
    a pre-fix 0.25 reads back as 0.25% rather than 25%.
    """
    percent = _resolve_percent(stored)
    if percent is None:
        v = Decimal(str(stored))
        # Above 1 it cannot be a fraction: it is a percent stored verbatim.
        return v if v > 1 else v * 100
    return percent


def is_interstate(business, customer):
    """True when the supply crosses state lines (→ IGST), else False (→ CGST+SGST).

    GSTINs are authoritative when both sides have one — the first two digits are
    the state code. Falls back to state_name for B2C / unregistered parties,
    where a GSTIN-only check silently returns "intra" and books CGST+SGST on an
    interstate sale. Unknown on both counts → intra, the safer default for a
    local shop.
    """
    # Each side resolves to a state code the same way state_code() does —
    # GSTIN prefix first, state_name second — so the head this decides and
    # the place of supply the exports file can never disagree. Comparing
    # raw state_names let a business whose GSTIN and state_name differed
    # file an inter-state row against its own state code.
    b_code, c_code = state_code(business), state_code(customer)
    if b_code and c_code:
        return b_code != c_code
    return False


def direction_known(business, customer):
    """False when nothing on either side says where the supply goes.

    is_interstate answers "intra" for that case — the safe default for a
    local shop — but a caller holding heads the *file* supplied should keep
    them rather than overwrite them with a guess. Bulk import used to re-file
    an explicit IGST as CGST+SGST for exactly this reason.
    """
    return bool(state_code(business) and state_code(customer))


def recorded_place_of_supply(invoice):
    """A sale's own place of supply (B-05), or "" when it records none.

    Only a sale's: for a purchase, the supplier's State against the firm's
    decides, as before.
    """
    from billing.constants import INVOICE_TYPE_OUTWARD

    if getattr(invoice, "type_of_invoice", "") != INVOICE_TYPE_OUTWARD:
        return ""
    return (getattr(invoice, "place_of_supply", "") or "").strip()


def supply_interstate(invoice):
    """Whether an invoice's supply crosses State lines (IGST), else CGST + SGST.

    A sale that records its place of supply (B-05) goes by it: goods handed
    over at the counter are supplied in the shop's State whatever the buyer's
    home State (IGST Act s.10(1)), so a walk-in from Kerala pays CGST + SGST.
    Otherwise, as before, the buyer's State against the firm's.
    """
    pos = recorded_place_of_supply(invoice)
    if pos:
        firm = state_code(invoice.business)
        return bool(firm) and pos != firm
    return is_interstate(invoice.business, invoice.party)


def place_unsettled(invoice):
    """A sale from before its place of supply was recorded, to a buyer with no
    GSTIN from another State, billed CGST + SGST or not: right for a counter
    sale (B-05, the CA confirmed), IGST for goods sent there, and the bill
    doesn't say which. Its place, set on the bill, settles it; fix_tax_heads
    lists it and never moves it."""
    from billing.constants import INVOICE_TYPE_OUTWARD

    return (getattr(invoice, "type_of_invoice", "") == INVOICE_TYPE_OUTWARD and supply_interstate(invoice)
            and not recorded_place_of_supply(invoice) and not has_gstin(invoice.party_gstin))


def place_of_supply_problem(code):
    """Why `code` can't be a sale's place of supply (B-05), or "" when it can.

    A State's 2-digit GST code, or blank. 99 is the Centre's jurisdiction, no
    place goods are supplied in.
    """
    from billing.constants import GST_CODE

    if code and (code not in GST_CODE or code == "99"):
        return "Use a State's 2-digit GST code, as 08 for Rajasthan, or leave it blank."
    return ""


def worked_out_place(code):
    """A place of supply the app works out (from a bill's heads, a GSTIN or a State), as it is stored: one
    place_of_supply_problem refuses, the Centre's 99 above all, is none, and the server goes by the parties, as PR 3's
    form leaves a registered buyer of it. Stored, the GSTR-1 upload refused it (the place-99 ruling, full review of PR 2).
    Apply it to the end of a chain, never inside it: an IGST bill's 99 dropped inside fell back to the counter's place
    and was booked CGST + SGST. A place a file states is checked with place_of_supply_problem instead, and refused."""
    return "" if place_of_supply_problem(code) else code


def place_from_heads(business, customer, cgst, sgst, igst):
    """The place of supply a sale's own heads give (review of B-05), or "".

    A bill that charged CGST + SGST was supplied in the firm's State; one that
    charged IGST, in the buyer's, when it is known and another. A bill with
    both, or neither, or a State unknown gives none, and the buyer's State
    decides, as it did. Imports take their place from it: the bill as issued
    is what the returns must match.
    """
    local = bool(cgst or sgst)
    if local and not igst:
        return state_code(business)
    if igst and not local:
        buyer = state_code(customer)
        return buyer if buyer and buyer != state_code(business) else ""
    return ""


def default_place_of_supply(business, customer):
    """Where a sale is supplied when its heads don't say (B-05), as a State code.
    Goods handed over at the counter are supplied in the shop's State (IGST Act
    s.10(1)(a)), so a buyer with no GSTIN is local whatever their address says: a
    walk-in on file with another State's address was booked IGST (review of
    P2-G2, M5). A registered dealer from another State has the goods sent.
    Mirrors taxRules.ts defaultPlaceOfSupply."""
    firm = state_code(business)
    buyer = state_code(customer) if has_gstin(getattr(customer, "gst_number", "")) else ""
    return buyer if buyer and buyer != firm else firm


# Older and other names of today's States, as the GST list's code, keyed as state_name_code reads a name. Bills print
# them (each fell back to the counter's State, review of P2-G4, S-8), and old records and files hold them: a customer
# on file with "ORISSA" read as no State, so a bill to Odisha took the shop's, and C-41's check never named it (the
# audit rerun's NEW 10). The merged UT is the list's 26; its two old halves keep their own, 25 and 26, as the list has
# them (S-8). Mirrored by STATE_ALIASES in src/utils/taxRules.ts; src/test/fixtures/state-aliases.json holds both.
STATE_ALIASES = {
    "ORISSA": "21",
    "PONDICHERRY": "34",
    "UTTARANCHAL": "05",
    "DADRA AND NAGAR HAVELI AND DAMAN AND DIU": "26",
    "DAMAN AND DIU AND DADRA AND NAGAR HAVELI": "26",
    "NCT OF DELHI": "07",
    "NATIONAL CAPITAL TERRITORY OF DELHI": "07",
    "NEW DELHI": "07",
    "ANDAMAN AND NICOBAR": "35",
    "JAMMU KASHMIR": "01",
    "J AND K": "01",
    "TAMILNADU": "33",
    "CHATTISGARH": "22",
    "CHHATISGARH": "22",
    "TELENGANA": "36",
    "ANDHRA PRADESH NEW": "37",
}


def state_name_code(name):
    """A State's name as its 2-digit GST code, or "" for none: the GST list's
    own name, "&" as "AND", case, spaces, brackets, dots, commas and dashes
    aside; else an older or other name (STATE_ALIASES). Every reader of a
    State name reads it through this. Mirrored by stateNameCode in taxRules.ts."""
    from billing.constants import GST_CODE

    key = normalize_state_name(re.sub(r"[().,\-]", " ", str(name or "")))
    if not key:
        return ""
    return next((code for code, state in GST_CODE.items() if normalize_state_name(state) == key),
                STATE_ALIASES.get(key, ""))


def place_code(printed):
    """A place of supply as a bill prints it ("Gujarat", "24", "24-Gujarat",
    "Rajasthan (08)", "Orissa") as its 2-digit State code, or "" for none the GST list knows."""
    from billing.constants import GST_CODE

    text = str(printed or "").strip()
    digits = re.search(r"(?<!\d)(\d{1,2})(?!\d)", text)
    if digits and digits.group(1).zfill(2) in GST_CODE:
        return digits.group(1).zfill(2)
    return state_name_code(re.sub(r"[\d:]+", " ", text))


def hsn_problem(code):
    """Why an HSN or SAC code won't file in GSTR-1's Table 12 (C-19), or "".

    Codes are 4, 6 or 8 of the digits 0-9; "71131" or "71" went into the
    portal file unremarked. A blank code is said apart, as no HSN. The digits
    are the data-quality count's [0-9]: str.isdigit() also takes other
    scripts' digits and superscripts.
    """
    code = (code or "").strip()
    if code and not re.fullmatch(r"[0-9]{4}|[0-9]{6}|[0-9]{8}", code):
        return f"HSN {code} isn't 4, 6 or 8 digits"
    return ""


# Goods worth more than this, tax included, move with an e-way bill (CGST Rule 138).
EWAY_THRESHOLD = Decimal("50000")


def eway_exempt(hsn):
    """Whether a line of this HSN or SAC is left out of an e-way bill's value:
    Chapter 71, the precious metals, stones and jewellery (Rule 138(14)),
    except 7117, imitation jewellery (decided in PR 1); and a service (SAC
    99xx: making charges 998892, hallmarking 998346), since an e-way bill
    covers goods alone (review of B-31, M3)."""
    code = (hsn or "").strip()
    return code.startswith("99") or (code.startswith("71") and not code.startswith("7117"))


def eway_required(type_of_invoice, lines):
    """Whether a bill may need an e-way bill (B-31): a sale whose goods outside
    Chapter 71 come to more than Rs 50,000, tax included; services don't
    count (eway_exempt). Every bill over
    Rs 50,000 was said to need one, gold and purchases too. A line is worth
    its taxable as stored and its tax. Mirrored by ewayRequired in
    src/utils/taxRules.ts; src/test/fixtures/eway-required.json holds the
    cases for both."""
    from billing.constants import INVOICE_TYPE_OUTWARD

    if type_of_invoice != INVOICE_TYPE_OUTWARD:
        return False
    worth = sum((line_taxable(line) + (line.cgst or 0) + (line.sgst or 0) + (line.igst or 0)
                 for line in lines if not eway_exempt(line.hsn_code)), Decimal("0"))
    return worth > EWAY_THRESHOLD


def supply_direction_known(invoice):
    """Whether anything says where an invoice's supply goes.

    A sale's recorded place of supply does, against a firm of known State;
    otherwise, as direction_known, the firm's State and the buyer's.
    """
    if recorded_place_of_supply(invoice):
        return bool(state_code(invoice.business))
    return direction_known(invoice.business, invoice.party)


def classify_b2c(business, invoice):
    """Which GSTR-1 table a sale files in, and against which place of supply.

    Returns (table, interstate, pos, downgraded): table is "b2b", "b2cl" or
    "b2cs"; downgraded is True when the sale looked inter-state but the
    customer's state is unknown, so it is filed intra rather than dropped.

    Shared by gstr_export and gstr1_portal_json. They used to carry their own
    copies of this rule, and an inter-state B2C sale under the threshold fell
    between them (audit A2). One copy cannot drift from itself.
    """
    from billing.constants import B2CL_THRESHOLD

    # The party as on the bill: a filed month files as it was filed (C-23).
    customer = invoice.party
    cust_gstin = clean_gstin(getattr(customer, "gst_number", ""))
    pos = recorded_place_of_supply(invoice)
    if cust_gstin:
        return "b2b", None, pos or cust_gstin[:2], False
    if pos:
        # The sale's own place of supply (B-05): a counter sale to a walk-in
        # from another State files as a local B2CS row.
        firm = state_code(business)
        inter = bool(firm) and pos != firm
        if inter and (invoice.total_amount or 0) > B2CL_THRESHOLD:
            return "b2cl", True, pos, False
        return "b2cs", inter, pos, False

    # A sale that records no place files as it was booked, by its heads (the
    # walkthrough re-check's WK-3). IGST was booked for another State: the
    # party's, read with the aliases (NEW 10) as a new bill reads it. CGST +
    # SGST was booked in the firm's own State, and files there: read through
    # the aliases, a sale to a walk-in on file as "ORISSA", booked CGST + SGST,
    # filed inter-state, its tax out of the file (the scoped re-check's RR-2),
    # and by the parties' States so did one to a Gujarat walk-in. Read by the
    # GST list's names alone, as RR-2 read every such sale, an IGST sale to
    # "ORISSA" filed local and its IGST dropped out of the file. Heads that
    # don't say (none, or both) still read the GST list's names, as RR-2 does.
    booked = booked_interstate(invoice)
    if booked is None:
        firm, cust_pos = listed_state_code(business), listed_state_code(customer)
    else:
        firm, cust_pos = state_code(business), state_code(customer)
    inter = booked is not False and bool(firm and cust_pos) and firm != cust_pos
    # A State name that maps to no code ("KALINGA" from an import, or "ORISSA"
    # with heads that don't say) is read as local, the safe default, and said
    # rather than filed in silence (C-41). It tested inter-state first, which
    # needs the code, so it never fired. So is a CGST + SGST sale to a party of
    # another State, filed local as it was booked.
    named = bool((getattr(customer, "state_name", "") or "").strip())
    downgraded = named and (not cust_pos or (booked is False and bool(firm) and cust_pos != firm))
    if inter and (invoice.total_amount or 0) > B2CL_THRESHOLD:
        return "b2cl", True, cust_pos, False
    return "b2cs", inter, (cust_pos if inter else firm), downgraded


def normalize_tax_heads(cgst, sgst, igst, interstate):
    """Re-file a line's tax under the correct head, preserving the total.

    The client computes the split; if it gets the direction wrong the invoice
    total still looks right, so nothing on screen reveals it — but GSTR-1 and
    GSTR-3B report the wrong heads. Keep the amount the user saw, move it to
    the right column.
    """
    return split_tax((cgst or 0) + (sgst or 0) + (igst or 0), interstate)


def split_tax(tax, interstate):
    """(cgst, sgst, igst) for one line's tax, every head in whole paise.

    Halving 16.49 gave 8.245 + 8.245, and each document rounded the half-paise
    its own way: 8.25 + 8.25 on the classic print, 8.24 + 8.24 in GSTR-1, beside
    a total of 16.49 (H13). CGST takes the half rounded up and SGST the rest, as
    halveTax in money.ts does, so the preview and the stored line agree.
    """
    tax = to_paise(tax)
    if interstate:
        return Decimal("0"), Decimal("0"), tax
    cgst = to_paise(tax / 2)
    return cgst, tax - cgst, Decimal("0")


def has_gstin(value):
    """True when `value` is a GSTIN at all: 15 characters once trimmed, the
    first two a state code's digits.

    "NA", "URP" (unregistered person) and blanks are what people type for a
    party with no registration; none of them is a GSTIN, so none makes a
    party registered (B2B), gives it a state code, or claims input tax. The
    one test every reader uses (H12; they used to disagree: == 15, >= 15, any
    non-empty). Mirrored by hasGstin in src/utils/gstin.ts. gstin.validate is
    the stricter check for what someone typed.
    """
    v = (value or "").strip()
    return len(v) == 15 and v[:2].isdigit()


# has_gstin for a database filter, matched against the trimmed value.
GSTIN_SHAPE = r"^[0-9]{2}.{13}$"


def clean_gstin(value):
    """The GSTIN to store: upper-cased, or "" for a placeholder (H12)."""
    return (value or "").strip().upper() if has_gstin(value) else ""


def gstin_problem(value):
    """Why `value` can't be taken as a party's GSTIN, or None.

    None for a GSTIN, a blank, or a placeholder: "NA", "URP", "-" and the
    like carry no digits (or only zeros) and mean an unregistered party, so
    they are stored blank (H12). Anything else that isn't a GSTIN is a typo.
    Stored blank like a placeholder, it made a registered buyer B2C, and the
    buyer lost the credit with nothing to say so (review of H12).
    """
    v = (value or "").strip()
    if not v or has_gstin(v) or not any(ch in "123456789" for ch in v):
        return None
    return (f"{v} isn't a GSTIN (15 characters, starting with the 2-digit state code). "
            "Correct it, or leave it blank for an unregistered party.")


NO_GSTIN_NO_ITC = (
    "the supplier has no GSTIN, so this purchase carries no input tax credit. "
    "Add the supplier's GSTIN to claim GST, or set the line to 0%."
)


def itc_refusal(supplier_gstin, items):
    """The 400 message for a purchase that charges GST without a supplier GSTIN, or None.

    With no GSTIN there is no input tax credit to claim, whatever rate the
    bill shows (C1b), and every write path for purchases asks this before
    anything is written. A line charges GST when its rate or any tax head is
    non-zero; a rate that won't parse counts, since it can't be shown to be 0.
    """
    if has_gstin(supplier_gstin):
        return None
    taxed = [str(n) for n, item in enumerate(items, start=1) if _charges_gst(item)]
    return f"Line {', '.join(taxed)}: {NO_GSTIN_NO_ITC}" if taxed else None


def _charges_gst(item):
    try:
        if normalize_rate(item.get("gst_tax_rate") or 0, assume="fraction"):
            return True
        return any(Decimal(str(item.get(head) or 0)) for head in ("cgst", "sgst", "igst"))
    except (ArithmeticError, ValueError, TypeError, AttributeError):
        return True


def state_name_from_gstin(gstin):
    """The state a GSTIN belongs to, or "" when it cannot be read.

    Import paths used to stamp every auto-created customer with the shop's own
    state, which made a Mumbai buyer look local forever — the corrected
    interstate rule would still have said "intra". A GSTIN carries its state in
    the first two digits, so it can answer this without guessing; without one,
    blank is honest and is_interstate falls back to intra, the safe default.
    """
    from billing.gstin import derive

    g = (gstin or "").strip()
    if len(g) < 2 or not g[:2].isdigit():
        return ""
    return derive(g)["state_name"]


def normalize_state_name(name):
    """One spelling per state name: upper-case, "&" read as "AND", whitespace
    collapsed. Party records and imports carry "JAMMU & KASHMIR" as often as
    "JAMMU AND KASHMIR". Mirrored by normalizeStateName in taxRules.ts (M16).
    """
    return " ".join((name or "").upper().replace("&", " AND ").split())


def booked_interstate(invoice):
    """How a stored sale was booked, by its lines' own heads (the walkthrough re-check's WK-3): True for IGST only,
    False for CGST + SGST only, None when they carry both or neither, or when it has no lines to read (one not yet
    saved, or a stand-in). Mirrors bookedInterstate in taxRules.ts."""
    if getattr(invoice, "pk", 0) is None:
        return None
    lines = getattr(invoice, "lineitem_set", None)
    if lines is None:
        return None
    rows = list(lines.all())
    local = any(li.cgst or li.sgst for li in rows)
    inter = any(li.igst for li in rows)
    return None if local == inter else inter


def listed_state_code(party):
    """A party's 2-digit State code as a stored sale that records no place of
    supply reads it (classify_b2c): its GSTIN's, else its State by the GST
    list's own names only ("&" as "AND", case and spaces aside), as every State
    was read before the aliases (NEW 10), so such a sale files as it was booked
    (the scoped re-check's RR-2). Mirrors listedStateCode in taxRules.ts."""
    from billing.constants import GST_CODE

    gstin = clean_gstin(getattr(party, "gst_number", ""))
    if gstin:
        return gstin[:2]
    name = normalize_state_name(getattr(party, "state_name", ""))
    return next((code for code, state in GST_CODE.items() if name and normalize_state_name(state) == name), "")


def state_code(party):
    """Two-digit GST state code for a Business or Customer.

    GSTIN first; otherwise derive it from state_name via the GST_CODE table, so
    unregistered (B2C) parties still get a place of supply. A placeholder
    ("NA", "URP") is no GSTIN: its first two letters were read as a state, so a
    local walk-in was booked IGST and filed with pos "NA" (H12). Empty when
    neither is known.
    """
    gstin = clean_gstin(getattr(party, "gst_number", ""))
    if gstin:
        return gstin[:2]

    from billing.models import get_state_code_from_state_name

    name = (getattr(party, "state_name", "") or "").strip().upper()
    if not name:
        return ""
    code = get_state_code_from_state_name(name)
    return f"{int(code):02d}" if code not in ("", None) else ""


# A line may disagree with itself by rounding, never by more than this.
LINE_MONEY_TOLERANCE = Decimal("1.00")


def slab_of_tax(taxable, tax):
    """The GST slab, as the stored fraction, whose tax on `taxable` (to the
    paisa) is nearest `tax`, when it is within LINE_MONEY_TOLERANCE of it, as
    check_tax_rate allows; the lower slab on a tie. None when `taxable` is 0
    or no slab is that near. A supplier's tax to the rupee is its slab: the
    GSTR-2A import stored Rs 22 + 22 on Rs 245 at their ratio, 17.96%, and no
    backup of that bill restored (re-review of P2-G3a's fix round 2, I-1).

    A tax above 0 is at no 0% slab, and a taxable value below 0 is none, as 0
    is: Rs 0.50 + 0.50 on Rs 10,000, or alone, was within a rupee of 0%'s none,
    and booked as a 0% line carrying tax (re-review 3 of P2-G3a, S-b)."""
    if taxable <= 0:
        return None
    gap, slab = min((abs(to_paise(taxable * slab / 100) - tax), slab) for slab in GST_SLABS if slab or tax <= 0)
    return slab / 100 if gap <= LINE_MONEY_TOLERANCE else None


def check_line_money(item_data, qty, rate, amount):
    """Refuse a line whose amount is not its own taxable plus its own tax.

    The server re-derived the head *direction* but took the magnitudes from
    the browser verbatim, so a float artifact — or a PATCH with any number at
    all — became a durable record. Amount-only rows (qty x rate of 0, the
    importer's shape) carry no taxable to check against and are left alone.
    """
    from rest_framework.exceptions import ValidationError

    taxable = qty * rate
    if taxable == 0:
        return
    heads = sum(Decimal(str(item_data.get(k, 0) or 0)) for k in ("cgst", "sgst", "igst"))
    if abs(amount - (taxable + heads)) > LINE_MONEY_TOLERANCE:
        raise ValidationError({
            "line_items": (
                f"'{item_data.get('product_name', '')}': amount {amount} is not "
                f"quantity x rate ({taxable}) plus tax ({heads})."
            )
        })


def no_quantity(qty):
    """Whether a line's quantity books nothing: 0 or less, or 0 at the 3 decimals its column keeps, as either store
    rounds it (Postgres takes 0.0005 up, SQLite down). A line of -1 was booked with negative tax and a 0 as a Rs 0
    line (walkthrough W-12); "0.0004", a slip for 0.4, was stored as 0.000 beside its Rs 40 (the walkthrough
    re-check's WK-6). Mirrored on Add Inward Bill's page."""
    return qty * 1000 <= Decimal("0.5")


def no_quantity_words(lines):
    """W-12's refusal, each line named: "Line 2, 4: the quantity must be more than 0." """
    return f"Line {', '.join(str(n) for n in lines)}: the quantity must be more than 0."


def within_weight_rounding(line):
    """Whether a stored line may keep its money through an edit (re-review of B-12).

    Only the gap a weight's 4th decimal leaves: a document's taxable stored
    while the weight column rounds to 3 decimals, at most half a thousandth of
    the rate away from quantity x rate, with the tax at the line's own rate.
    Any other gap is worked out again and checked, as before.
    """
    heads = line.cgst + line.sgst + line.igst
    taxable = line.amount - heads
    if abs(taxable - line.quantity * line.rate) > line.rate * Decimal("0.0005") + PAISA:
        return False
    return abs(heads - to_paise(taxable * line.gst_tax_rate)) <= LINE_MONEY_TOLERANCE


def check_line_figures(item_data, qty, rate):
    """Refuse a quantity or rate with more decimals than a line keeps (B-12).

    The columns hold 3. A fourth was rounded off on save while the amount and
    the tax kept it, so the printed line no longer added up to the total.
    """
    from rest_framework.exceptions import ValidationError

    for name, figure in (("quantity", qty), ("rate", rate)):
        exponent = figure.normalize().as_tuple().exponent
        if isinstance(exponent, int) and exponent < -3:
            raise ValidationError({
                "line_items": (
                    f"'{item_data.get('product_name', '')}': {name} {figure} has more than 3 digits "
                    "after the point. The bill keeps 3."
                )
            })


def check_tax_rate(item_data, taxable, gst_rate):
    """Refuse a line whose tax isn't its taxable value at its own rate.

    check_line_money ties the amount to the taxable plus the tax, but nothing
    tied the tax to the rate: a 3% line carrying no tax on Rs 1,00,000 went in
    and filed as 3% with Rs 0 (M14). Amount-only rows have no taxable to test.
    """
    from rest_framework.exceptions import ValidationError

    if taxable == 0:
        return
    heads = sum(Decimal(str(item_data.get(k, 0) or 0)) for k in ("cgst", "sgst", "igst"))
    expected = to_paise(taxable * gst_rate)
    if abs(heads - expected) > LINE_MONEY_TOLERANCE:
        raise ValidationError({
            "line_items": (
                f"'{item_data.get('product_name', '')}': tax {heads} is not "
                f"{rate_as_percent(gst_rate)}% of {to_paise(taxable)} ({expected})."
            )
        })


HEADS = ("cgst", "sgst", "igst")


def utilise_itc(liability, credit):
    """Pay a period's output tax from input credit in the legal order (M29).

    Section 49(5) and Rule 88A: IGST credit goes to IGST first, then to CGST
    and SGST, and must be used up before any CGST or SGST credit is; CGST and
    SGST credit then pay their own head and after that IGST, never each other.
    Subtracting head by head, as the summary did, showed Rs 18,000 + 18,000
    payable beside Rs 30,000 of unused IGST credit.

    Where IGST credit may go to CGST or SGST "in any proportion", it goes first
    to whichever own credit can't cover, so the least cash is paid.

    `liability` and `credit` map cgst/sgst/igst to amounts. Returns the cash
    due and the credit left to carry forward, each with a total.
    """
    due = {h: Decimal(str(liability.get(h) or 0)) for h in HEADS}
    left = {h: Decimal(str(credit.get(h) or 0)) for h in HEADS}

    def pay(source, head, cap=None):
        amount = min(left[source], due[head] if cap is None else min(due[head], cap))
        left[source] -= amount
        due[head] -= amount

    pay("igst", "igst")
    for head in ("cgst", "sgst"):  # where the head's own credit falls short
        pay("igst", head, cap=max(due[head] - left[head], Decimal("0")))
    for head in ("cgst", "sgst"):  # IGST credit must still be used up first
        pay("igst", head)
    for head in ("cgst", "sgst"):
        pay(head, head)
        pay(head, "igst")

    return {"cash": _with_total(due), "carry_forward": _with_total(left)}


def _with_total(heads):
    return {**heads, "total": sum(heads.values(), Decimal("0"))}


def credit_chain(before, period, start=None, end=None, opening=None, opening_month=None):
    """Rule 88A month by month over a firm's book, as GSTR-3B is filed (C-01, C-06).

    `before` and `period` are [(month, liability, credit), ...] in date order:
    the firm's months before `start` and the period's own, each `month` the
    date of its first day; `end` is the period's last day. Each month's tax is
    paid from the credit on hand then: what earlier months left plus its own
    (review of M29). The credit on hand starts at nothing and, at the start of
    `opening_month`, becomes `opening`: the balance the portal's credit ledger
    showed then, which holds all that came before it. A period that started at
    nothing showed tax to pay that earlier months' credit covered (C-01).

    Returns the credit brought forward to the period, the period's cash due
    and the credit left after it, each per head with a total; and, when the
    opening falls inside the period, `opening_applied`: its month, the portal's
    heads and the heads they replaced. Else None.
    """
    carry = dict.fromkeys(HEADS, Decimal("0"))
    opened = opening_month is None
    applied = None
    in_period = False

    def reach(when):
        nonlocal carry, opened, applied
        if not opened and when >= opening_month:
            portal = {h: Decimal(str((opening or {}).get(h) or 0)) for h in HEADS}
            if in_period:
                applied = {"month": opening_month, "portal": _with_total(portal), "replaced": _with_total(dict(carry))}
            carry = portal
            opened = True

    def pay(months):
        cash = dict.fromkeys(HEADS, Decimal("0"))
        for month, liability, credit in months:
            reach(month)
            paid = utilise_itc(liability, {h: carry[h] + Decimal(str(credit.get(h) or 0)) for h in HEADS})
            for h in HEADS:
                cash[h] += paid["cash"][h]
                carry[h] = paid["carry_forward"][h]
        return cash

    pay(before)
    if start is not None:
        reach(start)
    brought = dict(carry)
    in_period = True
    cash = pay(period)
    # An opening dated after the period's last bill still counts by its end:
    # entered for a month whose bills aren't keyed yet, it did nothing (review
    # of C-06).
    if end is not None:
        reach(end)
    return {"brought_forward": _with_total(brought), "cash": _with_total(cash), "carry_forward": _with_total(carry),
            "opening_applied": applied}
