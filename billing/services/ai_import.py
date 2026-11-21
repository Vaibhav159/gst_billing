"""Invoice creation from AI-extracted data (audit F2), and which of our firms
a read bill is for (A-04).

Moved out of ``AIInvoiceCreateView.post`` and ``AIInvoiceProcessingView.post``
into a service with thin view adapters.
"""

import json
import logging
import re
from datetime import date
from decimal import Decimal, InvalidOperation

from django.db import transaction
from rest_framework import status
from rest_framework.exceptions import APIException
from rest_framework.response import Response

from billing.api.inward_bills_service import find_duplicate, fy_start, gstin_conflict, lock_firms
from billing.constants import INVOICE_TYPE_INWARD, INVOICE_TYPE_OUTWARD, normalize_payment_mode
from billing.gstin import validate as gstin_valid
from billing.models import AuditLog, Business, Customer, Invoice, LineItem
from billing.period_lock import assert_period_unlocked
from billing.services.line_items import build_line_items, given_unit, known_unit
from billing.tax_rules import (
    GST_SLABS,
    HEADS,
    bill_total,
    clean_gstin,
    default_place_of_supply,
    gstin_problem,
    has_gstin,
    itc_refusal,
    no_quantity,
    no_quantity_words,
    normalize_rate,
    place_code,
    place_from_heads,
    slab_names,
    state_name_from_gstin,
    worked_out_place,
)
from billing.utils import AIInvoiceProcessor, bill_date

logger = logging.getLogger(__name__)


def _tax_total(value):
    """A tax total as read off the bill, or 0 when it isn't a number."""
    try:
        return Decimal(str(value or 0))
    except (InvalidOperation, ValueError):
        return Decimal("0")


def _printed_total(value):
    """The bill's total as read and reviewed, to the paisa, or None."""
    try:
        total = Decimal(str(value)).quantize(Decimal("0.01"))
    except (InvalidOperation, ValueError):
        return None
    return total if total.is_finite() and total > 0 else None


def _figures_problem(invoice_data):
    """Why a card's figures can't be booked, or "": a line's GST rate off the slabs, a rate, quantity or total
    that isn't a finite number, or a quantity of 0 or less. 0.07 was booked at 7%, and "abc", "NaN" or "Infinity" was a 500 (full review of PR 2,
    R1-M6, concern 6's AI twin; round 4's NaN twin). Asked before anything is written, as Inward Bills asks. The card
    offers only slabs and sends numbers; a rate not given takes the door's own default."""
    def number(raw):
        try:
            figure = Decimal(str(raw))
        except (ArithmeticError, ValueError):
            return False
        return figure.is_finite()

    for n, line in enumerate(invoice_data.get("line_items") or [], start=1):
        raw = line.get("gst_tax_rate")
        if raw not in (None, ""):
            try:
                rate = normalize_rate(raw, assume="fraction")
            except (ArithmeticError, TypeError, ValueError):
                rate = None
            if rate is None or not rate.is_finite():
                return f"Line {n}'s GST rate '{raw}' isn't a rate."
            if rate * 100 not in GST_SLABS:
                return f"Line {n}'s GST rate '{raw}' isn't a GST slab ({slab_names()})."
        for field in ("quantity", "rate"):
            if line.get(field) not in (None, "") and not number(line[field]):
                return f"Line {n}'s {field} '{line[field]}' isn't a number: type digits and a decimal point only."
    # A line of 0 was booked as a Rs 0 line, an amount read with no quantity too, and a -1 from a script with negative
    # tax: W-12's twin, in its words, each line named so its card says which (the walkthrough re-check).
    if unweighed := [n for n, line in enumerate(invoice_data.get("line_items") or [], start=1)
                     if no_quantity(Decimal(str(line.get("quantity") or 0)))]:
        return no_quantity_words(unweighed)
    total = invoice_data.get("total_amount")
    if total not in (None, "") and not number(total):
        return f"The bill's total '{total}' isn't a number: type digits and a decimal point only."
    return ""


def _unchecked_half_rate(invoice_data):
    """Why a bill waits for its card, or "": a line's rate is exactly half a GST slab (1.5%, half of 3%) and the bill
    gives no tax and no total to check it against (rerun NEW 2). The CA's half-rate rule doubles a rate only when the
    bill proves it (_full_rates, at the read), else books it as read, flagged, and Create All leaves it: gold read at
    its CGST alone, with nothing read beside it, was booked at half its tax. Its card's own Create sends
    `confirm_rate`, a person having left the rate as it stands. Asked after _figures_problem: every rate is a slab."""
    if sum(_tax_total(invoice_data.get(f"{h}_total")) for h in HEADS) > 0 or _printed_total(invoice_data.get("total_amount")):
        return ""
    for n, line in enumerate(invoice_data.get("line_items") or [], start=1):
        if line.get("gst_tax_rate") in (None, ""):
            continue
        pct = normalize_rate(line["gst_tax_rate"], assume="fraction") * 100
        if pct > 0 and pct * 2 in GST_SLABS:
            return (f"Line {n}'s GST rate {pct.normalize():f}% is half of {(pct * 2).normalize():f}%, and the bill shows "
                    "no tax or total to check it: pick the rate on its card, then create it from there.")
    return ""


def match_products(lines):
    """Each line read as one of the product list's goods, as the list has it: its
    name, its HSN when the bill's is blank or the list's in short (7113 of
    711319), its unit when the bill shows none. AI import stored "Gold Ornament /
    7113" where every other door stores "Gold Ornaments 22K / 711319", and the
    product counts left its bills out (A-16). Case and spacing aside; a
    different HSN stays as the bill has it. A unit the bill shows is spelt the
    app's way first ("Grams" is gms); a placeholder ("-") is none (A-15).

    A line the list has says which of its unit and HSN came from the list, not
    the bill (`from_list`, beside `hsn_as_read`): taken for the bill's own, they
    stayed under another product picked on the card, gold in carats under the
    diamonds' 710239 (re-check RC2-2)."""
    from billing.models import Product

    key = lambda name: " ".join(str(name or "").split()).casefold()  # noqa: E731
    # The exact name first, then the first in name order case aside, as the line builder's units (_default_units):
    # "Gold Ring" read took "GOLD RING"'s HSN and unit, whichever was loaded last (review of P2-G4, M-6).
    listed = list(Product.objects.only("name", "hsn_code", "default_unit").order_by("name", "id"))
    exact = {p.name: p for p in listed}
    blind = {key(p.name): p for p in reversed(listed)}
    for line in lines:
        given = given_unit(line)
        # Cut to its column, as the line builder cuts it (_line_unit): read whole, Add Inward Bill's Save of
        # "Grams (net wt, 22 KT)" was a 500 on Postgres (full review of PR 2, R2-M1).
        line["unit"] = ((known_unit(given) or given) if given else "")[:20]
        product = exact.get(line.get("product_name")) or blind.get(key(line.get("product_name")))
        if product is None:
            continue
        # What was read, kept for the card's note when the list's own is taken (board 1).
        if product.name != line.get("product_name") and not line.get("printed_name"):
            line["printed_name"] = line.get("product_name")
        line["product_name"] = product.name
        filled = []
        hsn = str(line.get("hsn_code") or "").strip()
        if product.hsn_code and product.hsn_code.startswith(hsn):
            if hsn != product.hsn_code:
                filled.append("hsn_code")
                if hsn:
                    line["hsn_as_read"] = hsn
            line["hsn_code"] = product.hsn_code
        if not line.get("unit") and product.default_unit:
            line["unit"] = product.default_unit
            filled.insert(0, "unit")
        line["from_list"] = filled
    return lines


def gstins_disagree(on_file, read):
    """Whether a party's GSTIN on file and the GSTIN read are two registrations. A name match counts only when they
    don't disagree: one trade name holds a registration in each State, and Mumbai's new SHREE JEWELLERS was given its
    Jaipur namesake's bill 1 (P2-G3a's _same_party; review of P2-G4, M-1). A GSTIN read that isn't valid is a misread,
    no GSTIN; the one on file counts as it stands, as Create's gstin_conflict reads it."""
    a, b = clean_gstin(on_file), clean_gstin(read)
    return bool(a and b and a != b and gstin_valid(b)[0])


def firm_party(business):
    """A firm's own party record, as the other firm's purchase of an inter-firm bill names it: by its GSTIN, else its
    name; None when it has none."""
    return ((business.gst_number and Customer.objects.filter(gst_number=business.gst_number).first())
            or Customer.objects.filter(name__iexact=business.name).first())


def bill_on_file(business_id, kind, read, buyer_id=None):
    """The bill on file a read is, as {"id", "message"}, or None: said once read,
    bill #53 was read and reviewed again before Create said "Already Exists"
    (A-33). A sale by its firm, number and financial year, one indexed query; a
    purchase by its supplier's own numbering (find_duplicate), the supplier found
    by the GSTIN read, else its name: one not on file has no bill on file. A date
    not read matches nothing, a number alone being next April's bill too. A sale's
    number its letters cased apart is the same number, as Create's year check reads
    it: "gt-53" beside GT-53 said nothing here and was refused there (review of
    P2-G5a, M-2).

    An inter-firm sale (`buyer_id`, the buying firm) is on file only with that
    firm's purchase beside it: Create books a missing one (ensure_inward_mirror),
    and said on file once read, KIRAN's purchase of AARAV's bill 77 and its
    credit were never booked (review of P2-G4, I-1)."""
    number = str(read.get("invoice_number") or "").strip()
    day = bill_date(read.get("invoice_date"))
    if not (business_id and kind and number and day):
        return None
    if kind == INVOICE_TYPE_OUTWARD:
        start = fy_start(day)
        bill = (Invoice.objects.filter(business_id=business_id, type_of_invoice=INVOICE_TYPE_OUTWARD,
                                       invoice_number__iexact=number,
                                       invoice_date__range=(start, date(start.year + 1, 3, 31)))
                .only("id", "invoice_number", "invoice_date", "business_id").first())
        seller = bill and buyer_id and Business.objects.filter(id=business_id).first()
        if seller:
            party = firm_party(seller)
            bill = party and find_duplicate(buyer_id, number, party, day) and bill
    else:
        gstin = clean_gstin(read.get("customer_gst_number"))
        name = " ".join(str(read.get("customer_name") or "").split())
        supplier = gstin and Customer.objects.filter(gst_number__iexact=gstin).first()
        if not supplier and name:
            # By its name when the GSTINs don't disagree: a namesake on file with none is the supplier entered before
            # its GSTIN was known, as Create takes it; another valid GSTIN is another supplier (review of P2-G4, M-1).
            namesake = Customer.objects.filter(name__iexact=name).first()
            supplier = namesake if namesake and not gstins_disagree(namesake.gst_number, gstin) else None
        bill = supplier and find_duplicate(business_id, number, supplier, day)
    if not bill:
        return None
    # A purchase on file under another firm of its GSTIN names it (WK-2).
    under = f", under {bill.business.name}" if str(bill.business_id) != str(business_id) else ""
    return {"id": bill.id, "message": f"Bill {bill.invoice_number} of {bill.invoice_date:%d-%m-%Y} is already on file{under}."}


def log_import(request, invoice, items):
    """The audit log's entry for a bill AI import created, as bulk import writes
    its own: AI import's create, the sale and the inter-firm purchase beside it,
    wrote none (PR 1's review of G7, S4). A refused or duplicate create writes
    none."""
    user = request.user if request.user and request.user.is_authenticated else None
    AuditLog.objects.create(action="imported", entity="invoice", entity_id=invoice.pk,
                            entity_name=f"#{invoice.invoice_number} - {invoice.customer.name}"[:255], user=user,
                            details=f"Imported from AI ({items} items, total: {invoice.total_amount:.2f})")


def create_from_ai(request):
    """Create an invoice from AI-extracted data.

    Three latent bugs in the previous version were fixed here:
      1. `Customer.objects.get(name=...)` raised DoesNotExist (→ 500)
         when the AI returned a name that wasn't an exact match.
         Case-insensitive lookup scoped to the chosen business now,
         with a clear 400 + customer_name in the response so the
         frontend can prompt the user to create them first.
      2. `type_of_invoice` was hardcoded OUTWARD. Now respects the
         `type_of_invoice` field in the request body (defaulting to
         OUTWARD), so purchase invoices can be imported too.
      3. The `customer_data` dict was built but never used — the
         extracted address/GST/PAN/mobile from OCR was silently
         dropped. Now we backfill empty customer fields from
         extracted data (never overwrite curated values; OCR can
         misread a GSTIN).
    """
    try:
        for field in ("business_id", "invoice_data"):
            if field not in request.data:
                return Response(
                    {"error": f"Missing required field: {field}"},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        business_id = request.data["business_id"]
        # When the request comes in as multipart (AI Import sends
        # the source image alongside), nested JSON fields arrive
        # as strings. Parse on the way in so the rest of the view
        # is agnostic to wire format.
        invoice_data = request.data["invoice_data"]
        if isinstance(invoice_data, str):
            try:
                invoice_data = json.loads(invoice_data)
            except json.JSONDecodeError as e:
                return Response(
                    {"error": f"invoice_data is not valid JSON: {e!s}"},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        # Optional source image — kept as audit trail of what the
        # AI actually saw. Saved to invoice.source_file after the
        # Invoice row is created (need invoice.pk first for the
        # upload path).
        source_file = request.FILES.get("source_file")
        type_of_invoice = (
            request.data.get("type_of_invoice") or INVOICE_TYPE_OUTWARD
        )
        if type_of_invoice not in (INVOICE_TYPE_OUTWARD, INVOICE_TYPE_INWARD):
            return Response(
                {"error": "type_of_invoice must be 'outward' or 'inward'"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # The bill's own date, as it prints it, never today's: September's paper
        # bills typed in October landed in October's return (A-18).
        inv_date = bill_date(invoice_data.get("invoice_date"))
        if inv_date is None:
            return Response(
                {"error": "Its date is missing: type the bill's date on its card."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if problem := _figures_problem(invoice_data):
            return Response({"error": problem}, status=status.HTTP_400_BAD_REQUEST)
        if str(request.data.get("confirm_rate", "")).lower() not in ("true", "1") and (
                problem := _unchecked_half_rate(invoice_data)):
            return Response({"error": problem, "half_rate": True}, status=status.HTTP_400_BAD_REQUEST)

        # Inter-firm: both parties on the bill are our businesses.
        # The primary invoice (business_id/type above — the seller's
        # OUTWARD) is created as usual; then an INWARD mirror is
        # written for the buyer firm so the purchase/ITC side lands
        # from the same upload. Values arrive as strings when the
        # request is multipart.
        inter_firm = str(request.data.get("inter_firm", "")).lower() in ("true", "1")
        inter_firm_buyer_id = request.data.get("inter_firm_buyer_business_id") or None

        # Locked for this create: two at once of one purchase both passed the
        # duplicate check and booked it twice, its credit twice (A-14). The
        # inter-firm buyer too, whose purchase the mirror books, together and
        # by id, as every purchase door takes them (full review of PR 2, R1-I4).
        lock_firms([business_id, inter_firm_buyer_id if inter_firm else None])
        try:
            business = Business.objects.get(id=business_id)
        except Business.DoesNotExist:
            return Response(
                {"error": "Business not found"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # A firm doesn't sell to or buy from itself: KIRAN as both firm and buyer booked
        # Rs 11,53,600 of sales and Rs 33,600 of credit that never happened (A-13).
        if inter_firm and inter_firm_buyer_id and str(inter_firm_buyer_id) == str(business.id):
            return Response(
                {"error": f"{business.name} can't be its own inter-firm buyer: a firm doesn't sell to or buy from itself."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # Booked as a purchase, the mirror made it two purchases, the credit
        # claimed twice and no sale (review of P2-G2, S1).
        if inter_firm and inter_firm_buyer_id and type_of_invoice != INVOICE_TYPE_OUTWARD:
            return Response(
                {"error": "An inter-firm bill is booked as the selling firm's sale, the buying firm's purchase written "
                          "beside it: send it as a sale."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        extracted_name = (invoice_data.get("customer_name") or "").strip()
        if not extracted_name:
            return Response(
                {"error": "Customer name missing in extracted data."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Match strategy (in priority order):
        #   1. GSTIN exact match (most reliable — uniquely identifies
        #      the supplier even if the name varies).
        #   2. Name case-insensitive match scoped to this business.
        #   3. Auto-create if extracted GSTIN is present — matches
        #      the GSTR-2A import behaviour, lower friction than
        #      forcing the user to bounce out and create manually.
        #      Name conflicts are disambiguated with state/GSTIN
        #      suffix (mirror of GSTR-2A's logic).
        # A misread GSTIN isn't "no GSTIN": correct it in review (review of H12).
        if problem := gstin_problem(invoice_data.get("customer_gst_number")):
            return Response({"error": problem}, status=status.HTTP_400_BAD_REQUEST)
        extracted_gstin = clean_gstin(invoice_data.get("customer_gst_number"))
        # The party of an inter-firm bill is the buying firm: another typed in on
        # the card was sold to while the buyer firm's purchase was written
        # (review of P2-G2, S1).
        if inter_firm and inter_firm_buyer_id:
            buyer_firm = Business.objects.filter(id=inter_firm_buyer_id).first()
            if buyer_firm is not None:
                # No other GSTIN; with none, the buying firm named is the buying
                # firm, booked under its own: by name alone, the sale went to a
                # walk-in while the mirror claimed the credit (re-review, N2).
                if not extracted_gstin and firm_key(extracted_name) == firm_key(buyer_firm.name):
                    extracted_gstin = clean_gstin(buyer_firm.gst_number)
                    invoice_data = {**invoice_data, "customer_gst_number": extracted_gstin}
                if spaceless(extracted_gstin) != spaceless(buyer_firm.gst_number):
                    return Response(
                        {"error": f"An inter-firm bill's party is the buying firm, {buyer_firm.name}, under its GSTIN "
                                  f"{buyer_firm.gst_number}, not {extracted_gstin or extracted_name}."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
        # A bill for another of our firms, asked about first, as Add Inward Bill
        # asks: a purchase whose buyer GSTIN was KIRAN's went in under AARAV, its
        # credit claimed by the wrong firm (A-12). Ours is the buyer's side on a
        # purchase and the seller's on a sale.
        if str(request.data.get("confirm_firm", "")).lower() not in ("true", "1"):
            side = "buyer" if type_of_invoice == INVOICE_TYPE_INWARD else "seller"
            bill_firm, _ = our_firm(list(Business.objects.only("id", "name", "gst_number").order_by("id")),
                                    spaceless(invoice_data.get(f"{side}_gst_number")), invoice_data.get(f"{side}_name"))
            if bill_firm is not None and bill_firm.id != business.id:
                return Response(
                    {"error": f"This bill is {'addressed to' if side == 'buyer' else 'from'} {bill_firm.name}, not "
                              f"{business.name}. Record it under {business.name} anyway?",
                     "firm_mismatch": True, "bill_firm": {"id": bill_firm.id, "name": bill_firm.name}},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        if not extracted_gstin:
            # "NA", "URP": not a GSTIN to match, create or backfill a party
            # with, on a sale (H12) as on a purchase (C1b).
            invoice_data = {**invoice_data, "customer_gst_number": ""}
        customer = None
        if extracted_gstin:
            customer = Customer.objects.filter(gst_number=extracted_gstin).first()
        if not customer:
            customer = (
                Customer.objects.filter(
                    businesses__id=business_id, name__iexact=extracted_name
                ).first()
            )
            # A walk-in has only a name, and names are unique: another firm's
            # party of that name is this one, linked to this firm below. The card
            # said "existing", create "not found for this business", and adding
            # him "already exists" (A-05).
            if customer is None and not extracted_gstin:
                customer = Customer.objects.filter(name__iexact=extracted_name).first()
                # Not on a sale, a registered one: a walk-in's bill went in B2B
                # to a stranger's GSTIN (review of P2-G2, M2). A purchase takes
                # its supplier's GSTIN on file (C1b).
                if customer is not None and type_of_invoice == INVOICE_TYPE_OUTWARD and has_gstin(customer.gst_number) \
                        and spaceless(customer.gst_number) != spaceless(business.gst_number):  # the firm's own: below
                    return Response(
                        {"error": f"'{customer.name}' on file is registered as {customer.gst_number}. Give the bill "
                                  "that GSTIN if it's theirs, or the walk-in a name of their own."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            # A purchase's supplier where the read finds it (bill_on_file): a
            # namesake in no firm's list, when the GSTINs don't disagree, is the
            # supplier entered before its GSTIN was known. The card said its bill
            # was on file, and Create, looking only among this firm's parties,
            # made a second supplier and booked the bill again, its credit too
            # (full review of PR 2, R2-M5).
            if customer is None and extracted_gstin and type_of_invoice == INVOICE_TYPE_INWARD:
                namesake = Customer.objects.filter(name__iexact=extracted_name).first()
                if namesake is not None and not gstins_disagree(namesake.gst_number, extracted_gstin):
                    customer = namesake
            # Matched by name under another GSTIN: another branch, or a misread
            # GSTIN. Booked there, the bill followed the record's GSTIN.
            if customer is not None and (problem := gstin_conflict(
                    customer, extracted_gstin,
                    who="the supplier" if type_of_invoice == INVOICE_TYPE_INWARD else "the buyer")):
                return Response({"error": problem}, status=status.HTTP_400_BAD_REQUEST)
        # The firm itself: by the bill's GSTIN, by the GSTIN of a record found by
        # name, or a party named as the firm with no valid GSTIN (a misread one
        # is no GSTIN). A firm doesn't sell to or buy from itself (A-13); found
        # by name, its sale to and purchase from itself both went in (review of
        # P2-G2, I2, N1). A namesake under its own valid GSTIN is another party.
        own = spaceless(business.gst_number)
        party_gstin = spaceless(extracted_gstin or getattr(customer, "gst_number", ""))
        party_name = customer.name if customer is not None else extracted_name
        if (own and party_gstin == own) or (not gstin_valid(party_gstin)[0] and firm_key(party_name) == firm_key(business.name)):
            return Response(
                {"error": f"The bill's party is {business.name} itself: a firm doesn't sell to or buy from itself. "
                          "Check who the bill is with."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # C1b: no GSTIN, no input tax. The bill's GSTIN as reviewed, else the
        # supplier's on file, so a scan that missed it doesn't cost a
        # registered supplier its credit. Before anything is written.
        if type_of_invoice == INVOICE_TYPE_INWARD:
            problem = itc_refusal(
                extracted_gstin or getattr(customer, "gst_number", ""),
                invoice_data.get("line_items") or [],
            )
            if problem:
                return Response({"error": problem}, status=status.HTTP_400_BAD_REQUEST)

        if not customer:
            # Auto-create with disambiguated name if needed: a walk-in from the
            # paper book too, with no GSTIN, as Excel import creates one, where
            # this refused him (A-05, A-22). Its State is the bill's, never the
            # firm's guessed: blank is honest (state_name_from_gstin), the bill's
            # place of supply comes from its own heads, and Rule 46(f)'s
            # warnings ask for the buyer's State.
            extracted_state = (invoice_data.get("customer_state_name") or "").strip()
            final_name = extracted_name[:255]
            if Customer.objects.filter(name=final_name).exists():
                if extracted_state:
                    candidate = f"{final_name} ({extracted_state})"[:255]
                    if not Customer.objects.filter(name=candidate).exists():
                        final_name = candidate
                if Customer.objects.filter(name=final_name).exists():
                    final_name = f"{extracted_name[:230]} · {extracted_gstin}"[:255]
            customer = Customer.objects.create(
                name=final_name,
                gst_number=extracted_gstin,
                address=(invoice_data.get("customer_address") or "").strip(),
                pan_number=(invoice_data.get("customer_pan_number") or "").strip(),
                mobile_number=(invoice_data.get("customer_mobile_number") or "").strip(),
                state_name=extracted_state[:255] if extracted_state else "",
            )
            # OCR fills first; the registry completes what it missed.
            from billing.gstin import enrich_customer

            transaction.on_commit(lambda c=customer: enrich_customer(c))  # AI create is atomic; enrich after commit

        # Backfill empty customer fields — never overwrite curated
        # data because OCR can misread a GSTIN/PAN by a digit.
        dirty = False
        for db_field, extracted_key in (
            ("address", "customer_address"),
            ("gst_number", "customer_gst_number"),
            ("pan_number", "customer_pan_number"),
            ("mobile_number", "customer_mobile_number"),
        ):
            val = (invoice_data.get(extracted_key) or "").strip()
            if val and not getattr(customer, db_field, ""):
                setattr(customer, db_field, val)
                dirty = True
        # Its State too, as read or picked on the card: a party on file with none kept none, the bill's own State
        # blank and Rule 46(f)'s warnings asking for it again. A registered party's is its GSTIN's (review of
        # P2-G5a, M-11).
        if not customer.state_name:
            state = (state_name_from_gstin(customer.gst_number) if has_gstin(customer.gst_number)
                     else (invoice_data.get("customer_state_name") or "").strip())
            if state:
                customer.state_name, dirty = state[:255], True
        if dirty:
            customer.save()
        # The firm's party, as bulk import and Inward Bills link theirs: a
        # firm-filtered list showed none of AI import's (A-21).
        customer.businesses.add(business)

        # Dedup check — same natural key as GSTR-2A import: a given
        # (business, customer, invoice_number, invoice_date) tuple
        # uniquely identifies a real-world invoice. Re-uploading
        # the same image through AI Import should NOT create a
        # second DB row. Returns the existing invoice instead so
        # the frontend can still link to it.
        inv_number = invoice_data.get("invoice_number", "") or ""
        # Inter-firm mirror helper — creates (or finds) the INWARD
        # entry for the buyer firm, copying lines from the primary
        # invoice. Used on both the fresh-create path AND the
        # primary-duplicate path, so re-uploading a bill whose
        # outward already exists still completes a missing inward
        # mirror instead of silently skipping it.
        def ensure_inward_mirror(primary_invoice):
            if not (inter_firm and inter_firm_buyer_id):
                return None, False
            buyer_business = Business.objects.filter(id=inter_firm_buyer_id).first()
            if buyer_business is None:
                logger.warning("inter_firm buyer business %s not found", inter_firm_buyer_id)
                return None, False
            # The selling firm's party record, as the read finds it (bill_on_file).
            supplier_cust = firm_party(business)
            if supplier_cust is None:
                supplier_cust = Customer.objects.create(
                    name=business.name[:255],
                    gst_number=business.gst_number or "",
                    state_name=(getattr(business, "state_name", "") or "RAJASTHAN")[:255],
                    workspace_id=1,
                )
            supplier_cust.businesses.add(buyer_business)  # the buying firm's supplier (A-21)
            # The buyer's purchase, by the one inward rule (M28).
            mirror_existing = find_duplicate(buyer_business, inv_number, supplier_cust, inv_date)
            if mirror_existing is not None:
                return mirror_existing.id, True
            assert_period_unlocked(buyer_business.id, inv_date, "create")
            mirror = Invoice.objects.create(
                customer=supplier_cust,
                business=buyer_business,
                invoice_number=inv_number,
                invoice_date=inv_date,
                type_of_invoice=INVOICE_TYPE_INWARD,
                total_amount=primary_invoice.total_amount,
                # The sale's rounding is the purchase's too: its supplier billed it so (B-42).
                round_off=primary_invoice.round_off,
            )
            # bulk_create: the per-line signal would re-sum the mirror
            # once per copied line; the total is set explicitly below.
            copies = LineItem.objects.bulk_create(
                [
                    LineItem(
                        customer=supplier_cust,
                        invoice=mirror,
                        product_name=li.product_name,
                        hsn_code=li.hsn_code,
                        gst_tax_rate=li.gst_tax_rate,
                        quantity=li.quantity,
                        rate=li.rate,
                        amount=li.amount,
                        cgst=li.cgst,
                        sgst=li.sgst,
                        igst=li.igst,
                        # The sale's unit: 1.150 ct of diamonds was 1.150 gms in the buying firm's books (full review
                        # of PR 2, R1-I1; A-15's twin).
                        unit=li.unit,
                    )
                    for li in LineItem.objects.filter(invoice=primary_invoice)
                ],
                batch_size=100,
            )
            mirror.total_amount = primary_invoice.total_amount
            mirror.save()
            log_import(request, mirror, len(copies))
            # Audit image on the mirror too — same physical document.
            if source_file is not None:
                try:
                    source_file.seek(0)
                    mirror.source_file.save(
                        source_file.name, source_file, save=True
                    )
                    if primary_invoice.source_preview:
                        from django.core.files.base import ContentFile
                        with primary_invoice.source_preview.open("rb") as pf:
                            mirror.source_preview.save(
                                primary_invoice.source_preview.name.rsplit("/", 1)[-1],
                                ContentFile(pf.read()),
                                save=True,
                            )
                except Exception as e:
                    logger.warning(
                        "Could not copy source image to mirror %s: %s",
                        mirror.pk, e,
                    )
            return mirror.id, False

        if type_of_invoice == INVOICE_TYPE_INWARD:
            # A purchase already entered through another door ("SJ-101" on
            # the inward form, "SJ/101" here) is the same bill (M28).
            existing = find_duplicate(business, inv_number, customer, inv_date)
        else:
            # A sale only: the party's purchase of that number and date (an old-gold exchange) answered "already
            # exists", and the sale was never booked (full review of PR 2, R1-I3).
            existing = (
                Invoice.objects.filter(
                    business_id=business_id,
                    customer_id=customer.id,
                    type_of_invoice=type_of_invoice,
                    invoice_number__iexact=inv_number,
                    invoice_date=inv_date,
                ).first()
            )
        # A sale's number used by another bill this financial year, said with
        # that bill: it was "internal error (IntegrityError)" (A-17).
        if existing is None and type_of_invoice == INVOICE_TYPE_OUTWARD and inv_number:
            start = fy_start(inv_date)
            clash = (Invoice.objects.filter(business=business, type_of_invoice=INVOICE_TYPE_OUTWARD,
                                            invoice_number__iexact=inv_number,
                                            invoice_date__range=(start, date(start.year + 1, 3, 31)))
                     .select_related("customer").first())
            if clash is not None:
                party = clash.customer.name if clash.customer else clash.party_name
                # Refused, it leaves nothing: a walk-in made for it stayed on file with its address, and a party on
                # file took its details (review of P2-G5a, M-3). Error Responses don't raise.
                transaction.set_rollback(True)
                return Response(
                    {"error": f"{business.name} already has bill {clash.invoice_number} in {start.year}-"
                              f"{str(start.year + 1)[2:]} ({clash.invoice_date:%d-%m-%Y}, {party}). Renumber this "
                              "one, or check its date."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        if existing is not None:
            # Primary already exists — still ensure the inter-firm
            # inward mirror is present (completes half-done pairs).
            inward_invoice_id, inward_duplicate = ensure_inward_mirror(existing)
            # A purchase on file under another firm of its GSTIN names it (WK-2).
            under = f" for {existing.business.name}" if existing.business_id != business.id else ""
            return Response(
                {
                    "success": True,
                    "invoice_id": existing.id,
                    "invoice_number": existing.invoice_number,
                    "customer_name": customer.name,
                    "line_items_created": 0,
                    "total_amount": existing.total_amount,
                    "duplicate": True,
                    "inward_invoice_id": inward_invoice_id,
                    "inward_duplicate": inward_duplicate,
                    "message": (
                        f"Invoice {inv_number} from {customer.name} on "
                        f"{inv_date} already exists{under} — skipped duplicate."
                    ),
                }
            )

        assert_period_unlocked(business.id, inv_date, "create")
        # A sale's place of supply is the one its bill's heads give (review of
        # B-05): the bill as issued is what the returns must match. A purchase
        # keeps none (Invoice.save).
        place = place_from_heads(business, customer, *(_tax_total(invoice_data.get(f"{h}_total")) for h in HEADS))
        # No heads read: the Place of Supply the bill prints, else where the
        # goods were handed over (review of P2-G2, M5).
        if not place and type_of_invoice == INVOICE_TYPE_OUTWARD:
            place = place_code(invoice_data.get("place_of_supply")) or default_place_of_supply(business, customer)
        # The chain's end, not inside it: the Centre's 99 is stored as none, the
        # parties deciding, so an IGST bill to a buyer of 99 stays IGST (the
        # place-99 ruling, full review of PR 2).
        place = worked_out_place(place)
        invoice = Invoice.objects.create(
            customer=customer,
            business=business,
            invoice_number=inv_number,
            invoice_date=inv_date,
            type_of_invoice=type_of_invoice,
            place_of_supply=place,
            # As the bill marks it: the circled "Cash" was lost (A-30).
            payment_mode=normalize_payment_mode(invoice_data.get("payment_mode")),
            total_amount=invoice_data.get("total_amount", 0) or 0,
        )

        # Persist the source image as audit trail. Done AFTER
        # Invoice.objects.create() because FileField.save() with
        # save=True triggers another model save — keeps the upload
        # path deterministic regardless of pre-save signals.
        #
        # Also generate a JPEG preview alongside the original.
        # Chrome/Firefox can't render HEIC inline so without this
        # the InvoiceDetail page shows a broken-image fallback.
        # _normalize_image is the same path AIInvoiceProcessor
        # uses to prep images for Gemini (PIL + pillow-heif decode
        # → JPEG q=88), so we get a browser-safe preview for free.
        # Preview generation is best-effort — if it fails the
        # original is still there and downloadable.
        if source_file is not None:
            invoice.source_file.save(source_file.name, source_file, save=True)
            try:
                source_file.seek(0)
                original_bytes = source_file.read()
                jpeg_bytes, _ = AIInvoiceProcessor._normalize_image(
                    original_bytes,
                    source_file.content_type or "image/jpeg",
                )
                from django.core.files.base import ContentFile
                base = source_file.name.rsplit(".", 1)[0] or "preview"
                invoice.source_preview.save(
                    f"{base}.jpg", ContentFile(jpeg_bytes), save=True
                )
            except Exception as e:
                logger.warning(
                    "Could not generate preview for invoice %s: %s",
                    invoice.pk, e,
                )

        # Compute per-line tax breakdown. Previous version created
        # LineItems with cgst/sgst/igst all defaulting to 0 — the
        # invoice showed up in the UI with Total Tax: ₹0 even
        # when the AI correctly extracted gst_tax_rate=0.03.
        # User flagged this on a SOLANKI inward invoice.
        #
        # Also recompute `amount` from qty * rate * (1 + gst_rate)
        # because the AI sometimes returns the PRE-tax subtotal in
        # the supposedly-tax-inclusive `amount` slot. Recomputing
        # ensures Invoice.total_amount = sum(LineItem.amount) =
        # actual tax-inclusive total, internally consistent.
        # No 3% fallback on a purchase: the rate is the input credit claimed,
        # and Gemini answers 0 when a bill prints no per-line rate (C1). The
        # review screen shows that 0, so 0 is what gets booked.
        new_lis, running_total = build_line_items(
            invoice, invoice_data.get("line_items", []) or [], source="ai",
            default_rate=None if type_of_invoice == INVOICE_TYPE_INWARD else Decimal("0.03"),
        )
        # bulk_create skips the per-line resync signal (which would re-sum
        # the invoice once per line); the total is the running sum of the
        # recomputed amounts, so no post-hoc SELECT is needed either.
        LineItem.objects.bulk_create(new_lis, batch_size=100)
        line_items_created = len(new_lis)

        # `amount` is the tax-inclusive line subtotal (matches
        # InvoiceForm's contract), so its sum is the true total even if
        # the AI's `total_amount` was off.
        # A sale scanned from paper rounds to the rupee, as the paper does (B-42).
        invoice.round_off, invoice.total_amount = bill_total(invoice, running_total)
        printed = _printed_total(invoice_data.get("total_amount"))
        if type_of_invoice == INVOICE_TYPE_INWARD and printed is not None and abs(printed - running_total) <= 1:
            # A purchase keeps its printed total, its rounding the round-off, as
            # the inward form keeps it (A-40): a bill printed at Rs 5,73,800.00
            # was stored at Rs 5,73,800.42. Past a rupee it's a misread, which
            # the review shows beside the bill's own total.
            invoice.round_off, invoice.total_amount = printed - running_total, printed
        invoice.save()
        log_import(request, invoice, line_items_created)

        # Inter-firm: also write the INWARD mirror for the buyer firm
        # (no-op unless inter_firm was requested).
        inward_invoice_id, inward_duplicate = ensure_inward_mirror(invoice)

        return Response(
            {
                "success": True,
                "invoice_id": invoice.id,
                "invoice_number": invoice.invoice_number,
                "customer_name": customer.name,
                "line_items_created": line_items_created,
                "total_amount": invoice.total_amount,
                # Inter-firm mirror info (null when not inter-firm)
                "inward_invoice_id": inward_invoice_id,
                "inward_duplicate": inward_duplicate,
                "message": "Invoice created successfully",
            }
        )

    except APIException:
        # A refusal the API means to give (a filed month, say) is a 4xx with
        # its own reason. Raising also rolls the view's transaction back.
        raise
    except Exception as e:
        transaction.set_rollback(True)  # error Responses don't raise, so roll back explicitly
        # Full traceback to logs (with exc_info) — that's where the
        # actual exception type, line, and stack live for debugging.
        # The user sees a generic message; surfacing raw Python
        # errors like "name 'json' is not defined" is bad UX and a
        # mild info leak (tells anyone hitting the API what
        # libraries/functions are in play). The exception class
        # name is included as a small hint without the message
        # body so the user can mention it when reporting bugs.
        logger.error(
            "Error creating invoice from AI data: %s", e, exc_info=True
        )
        return Response(
            {
                "error": (
                    "Could not create invoice due to an internal error. "
                    f"(Reference: {type(e).__name__}) "
                    "Check the server logs or try again."
                ),
            },
            status=status.HTTP_500_INTERNAL_SERVER_ERROR,
        )


# How a bill addresses a firm: "M/s", "M.S.", "Ms", "Messrs", after a "To,"
# (review of P2-G2, S3).
_FIRM_PREFIX = re.compile(r"^(?:to\b[\s,.:-]*)?(?:(?:m\s*/\s*s|m\.\s*s\b|ms\b|messrs\b)\.?\s*)?", re.IGNORECASE)


def spaceless(value):
    return "".join(str(value or "").split()).upper()


def firm_key(name):
    """A firm's name as a bill and our record are compared: its case, "M/s",
    "&" or "and", and punctuation aside."""
    name = re.sub(r"&amp;", "&", str(name or "").strip(), flags=re.IGNORECASE).replace("&", " and ")
    name = _FIRM_PREFIX.sub("", name)
    return " ".join(re.sub(r"[^\w\s]", " ", name).upper().split())


def our_firm(firms, gstin, name):
    """Which of our firms a side of a bill is, and how it was known:
    (firm, "gstin" or "name"), or (None, None). By its GSTIN read, spaces taken
    out, else by its name when exactly one firm has it: the shop's own GSTIN was
    misread on 4 bills in 9 ("08WWUF P9975S1ZN", "08DLFTFT2681H1ZV"), its name
    never (A-04). Never by a GSTIN merely like a firm's, and never by name over a
    valid GSTIN that isn't ours: that is the party's own, whatever its name (a
    Surat "KIRAN GEMS" became our KIRAN, and the bill inter-firm; review of
    P2-G2, I1). Of firms sharing the GSTIN, the one the bill names, else none,
    for the card to pick: the first was taken (the audit rerun's O-1)."""
    if gstin:
        sharing = [firm for firm in firms if spaceless(firm.gst_number) == gstin]
        named = [firm for firm in sharing if firm_key(firm.name) == firm_key(name)] if len(sharing) > 1 else sharing
        if len(named) == 1:
            return named[0], "gstin"
        if sharing or gstin_valid(gstin)[0]:
            return None, None
    key = firm_key(name)
    named = [firm for firm in firms if key and firm_key(firm.name) == key]
    return (named[0], "name") if len(named) == 1 else (None, None)


def detect_firm(extracted_data):
    """Which of our firms an AI-read bill is for, and its direction. Moved out
    of AIInvoiceProcessingView.post to test it without the reader (A-04).

    We check every side the AI read (buyer, seller and the legacy customer_*
    fields, which it sometimes fills alone: the "Bill To" block is the most
    prominent on Indian bills):
      - our firm is the buyer: we bought from someone, INWARD, and the
        "customer" (in the app's sense, the other party) is the seller;
      - our firm is the seller: we sold, OUTWARD, and the customer is the buyer;
      - both sides are our firms: inter-firm, the seller's OUTWARD, the create
        endpoint writing the buyer's INWARD mirror.
    The other party goes into the customer_* fields the review binds, never our
    own name or our GSTIN as read (the review once showed the shop as its own
    supplier), and is backfilled from its record. With no firm found, the
    bill's buyer GSTIN goes back as `recipient_gst_number` for the card's hint.

    A side whose GSTIN two or more of our firms share, the bill naming none of
    them, is ours all the same: its direction is kept, and "shared_firms" lists
    them for the card to pick from. Given neither, the card said neither GSTIN
    on the bill was ours (the scoped re-check's RR-6).

    Mutates `extracted_data`; returns {"matched_business", "detected_type",
    "inter_firm_buyer"}, each None when not found, "shared_firms" ([] but for
    that case), and "firm_match": how each side found as ours was known,
    {"buyer"/"seller": "gstin" or "name"}."""
    firms = list(Business.objects.only("id", "name", "gst_number").order_by("id"))
    buyer_gstin = spaceless(extracted_data.get("buyer_gst_number"))
    seller_gstin = spaceless(extracted_data.get("seller_gst_number"))
    customer_gstin = spaceless(extracted_data.get("customer_gst_number"))
    buyer_biz, buyer_how = our_firm(firms, buyer_gstin, extracted_data.get("buyer_name"))
    seller_biz, seller_how = our_firm(firms, seller_gstin, extracted_data.get("seller_name"))
    our_read = {"buyer": (buyer_gstin, extracted_data.get("buyer_name")),
                "seller": (seller_gstin, extracted_data.get("seller_name"))}
    if buyer_biz is None and seller_biz is None:
        buyer_biz, buyer_how = our_firm(firms, customer_gstin, extracted_data.get("customer_name"))
        if buyer_biz is not None:
            our_read["buyer"] = (customer_gstin, extracted_data.get("customer_name"))
            # Kept as the bill's buyer, so the create sees whose bill it is when
            # the firm is switched, over whatever that side held: a misread buyer
            # GSTIN, a name that isn't ours (review of P2-G2, M1, N3, Q3). A
            # valid buyer GSTIN is another's, and stays.
            if not gstin_valid(buyer_gstin)[0]:
                extracted_data["buyer_name"] = extracted_data.get("customer_name") or ""
                extracted_data["buyer_gst_number"] = extracted_data.get("customer_gst_number") or ""
    if buyer_biz is not None and seller_biz is not None and buyer_biz.id == seller_biz.id:
        # One firm on both sides: ours is the side its GSTIN matched, the other
        # side's copy of our name the AI's confusion; known alike on both, which
        # side is ours can't be told (review of P2-G2, I1).
        if buyer_how == "gstin" and seller_how != "gstin":
            seller_biz = None
        elif seller_how == "gstin" and buyer_how != "gstin":
            buyer_biz = None
        else:
            buyer_biz = seller_biz = None

    def firm(biz):
        return {"id": biz.id, "name": biz.name, "gst_number": biz.gst_number}

    matched_business = detected_type = our_role = inter_firm_buyer = None
    shared_firms = []
    if buyer_biz is None and seller_biz is None:
        # One side's GSTIN two or more of our firms share, the bill naming none of them (RR-6); both sides so, it can't
        # say which is ours.
        shared = [(side, sharing) for side, gstin in (("seller", seller_gstin), ("buyer", buyer_gstin))
                  if len(sharing := [f for f in firms if gstin and spaceless(f.gst_number) == gstin]) > 1]
        if len(shared) == 1:
            our_role, shared_firms = shared[0][0], [firm(f) for f in shared[0][1]]
            detected_type = INVOICE_TYPE_OUTWARD if our_role == "seller" else INVOICE_TYPE_INWARD
    if buyer_biz and seller_biz:
        matched_business, inter_firm_buyer = firm(seller_biz), firm(buyer_biz)
        our_role, detected_type = "seller", INVOICE_TYPE_OUTWARD
        # The outward entry's customer is the buyer firm.
        extracted_data["customer_name"] = buyer_biz.name
        extracted_data["customer_gst_number"] = buyer_biz.gst_number
    elif seller_biz:
        matched_business, our_role, detected_type = firm(seller_biz), "seller", INVOICE_TYPE_OUTWARD
    elif buyer_biz:
        matched_business, our_role, detected_type = firm(buyer_biz), "buyer", INVOICE_TYPE_INWARD
    elif buyer_gstin and all(spaceless(f.gst_number) != buyer_gstin for f in firms):
        # Who the bill is addressed to; the customer fields are the other
        # party (the prompt's rule 7), not the recipient (review of P2-G2, M4).
        # Not our own GSTIN, read on both sides (S-a).
        extracted_data["recipient_gst_number"] = buyer_gstin

    us = [matched_business] if matched_business else shared_firms
    if us and not inter_firm_buyer:
        # The other side's own fields first, then the legacy customer_* ones,
        # never our firm: by its GSTIN on file or as read, or by its name on
        # file or as read on our side (M3). The other side's copy of our name,
        # with no valid GSTIN of its own, is the AI's confusion, read as
        # nothing; with its own valid GSTIN it is a namesake, the party (I1).
        our_gstin_read, our_name_read = our_read[our_role]
        ours = ({spaceless(f["gst_number"]) for f in us} | {our_gstin_read}) - {""}
        our_names = ({firm_key(f["name"]) for f in us} | {firm_key(our_name_read)}) - {""}
        if our_role == "buyer":
            other_name, other_gstin = extracted_data.get("seller_name") or "", seller_gstin
        else:
            other_name, other_gstin = extracted_data.get("buyer_name") or "", buyer_gstin
        if other_gstin in ours:
            other_gstin = ""
        if firm_key(other_name) in our_names and not gstin_valid(other_gstin)[0]:
            other_name = other_gstin = ""  # our copy, its GSTIN misread or none (re-review of P2-G2, N1)
        legacy_name = extracted_data.get("customer_name") or ""
        if not other_name and legacy_name and firm_key(legacy_name) not in our_names:
            other_name = legacy_name
        if not other_gstin and customer_gstin and customer_gstin not in ours:
            other_gstin = customer_gstin
        extracted_data["customer_name"] = other_name
        extracted_data["customer_gst_number"] = other_gstin

        # Backfill from the party's record: AI vision often misses small text
        # like GSTINs. By exact GSTIN first, then by name among this firm's
        # parties (multi-state suppliers have distinct rows; we want the one
        # this firm deals with). The record's name is the canonical one; the
        # rest only where the AI read nothing.
        existing = None
        if other_gstin:
            existing = Customer.objects.filter(gst_number=other_gstin).first()
        if existing is None and other_name:
            # By name only when the GSTINs don't disagree, as the bill on file is found (gstins_disagree): Mumbai's
            # card was filled with its Jaipur namesake's address, PAN and mobile (review of P2-G4, M-1's twin).
            namesake = Customer.objects.filter(businesses__id__in=[f["id"] for f in us], name__iexact=other_name).first()
            if namesake and not gstins_disagree(namesake.gst_number, other_gstin):
                existing = namesake
        if existing:
            extracted_data["customer_name"] = existing.name
            if not extracted_data.get("customer_gst_number") and existing.gst_number:
                extracted_data["customer_gst_number"] = existing.gst_number
            for db_field, ai_key in (("address", "customer_address"), ("pan_number", "customer_pan_number"),
                                     ("mobile_number", "customer_mobile_number")):
                if not extracted_data.get(ai_key) and getattr(existing, db_field, ""):
                    extracted_data[ai_key] = getattr(existing, db_field)

    return {"matched_business": matched_business, "detected_type": detected_type, "inter_firm_buyer": inter_firm_buyer,
            "shared_firms": shared_firms,
            # By its GSTIN or by its name alone: the card's "Not between our firms" keeps the side known by its
            # GSTIN, a namesake whose GSTIN was misread being the party (review of P2-G2, S2, S5, R9).
            "firm_match": {side: how for side, biz, how in (("buyer", buyer_biz, buyer_how),
                                                            ("seller", seller_biz, seller_how)) if biz}}
