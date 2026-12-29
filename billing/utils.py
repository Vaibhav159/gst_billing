import base64
import io
import json
import logging
import re
import time
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal

# AI extractor uses Google Gemini with multi-key rotation. See
# AIInvoiceProcessor docstring for the routing logic.
import google.genai as genai
import httpx
import pandas as pd
from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import transaction
from google.genai import errors as genai_errors
from google.genai import types

from billing.api.inward_bills_service import gstin_conflict
from billing.constants import GST_CODE, GST_TAX_RATE, normalize_payment_mode
from billing.gstin import validate as gstin_validate
from billing.tax_rules import (
    GST_SLABS,
    clean_gstin,
    gstin_problem,
    hsn_problem,
    place_code,
    slab_names,
    slab_rate,
    state_name_code,
    state_name_from_gstin,
    worked_out_place,
)

# A 10MB photo takes ~10-20s. Two tries and the pause between them fit inside
# gunicorn's 90s: a read that timed out at 45s took 5s when tried again (A-20).
GEMINI_TIMEOUT_MS = 38_000
_TRY_S, _PAUSE_S = GEMINI_TIMEOUT_MS / 1000, 2
# A whole read, its tries and keys together, inside nginx's 95 s: with key
# rotation on top, a brownout's three time-outs took about 118 s, nginx
# answering 504 while the thread waited on (review of P2-G4, M-4).
READ_DEADLINE_S = 80

# Register HEIC / HEIF opener on Pillow so iPhone photos can be decoded
# in the same code path as JPEG/PNG. Without this, Image.open() on a
# .heic file raises UnidentifiedImageError. Imported lazily inside a
# try block so a missing pillow-heif install only breaks HEIC, not all
# AI extraction.
try:
    from pillow_heif import register_heif_opener
    register_heif_opener()
except ImportError:  # pragma: no cover — fallback if dep missing
    logging.getLogger(__name__).warning(
        "pillow-heif not installed — HEIC uploads will fail to decode."
    )

logger = logging.getLogger(__name__)

DATE_FORMAT_YEAR_MONTH_DATE = "%Y-%m-%d"


@dataclass
class LineItemData:
    """Structured data for invoice line items"""

    product_name: str
    quantity: float
    rate: float
    hsn_code: str | None = None
    gst_tax_rate: float = 0.03
    amount: float | None = None


@dataclass
class InvoiceData:
    """Structured data for invoice extraction"""

    invoice_number: str
    invoice_date: str  # YYYY-MM-DD format
    customer_name: str
    customer_address: str | None = None
    customer_gst_number: str | None = None
    customer_pan_number: str | None = None
    customer_mobile_number: str | None = None
    line_items: list[LineItemData] = None
    total_amount: float | None = None
    cgst_total: float | None = None
    sgst_total: float | None = None
    igst_total: float | None = None

    def __post_init__(self):
        if self.line_items is None:
            self.line_items = []


def split_dates(start_date_str: str, end_date_str: str) -> list[tuple[str, str]]:
    """
    Split date range into month wise date range
    """
    start_date = datetime.strptime(start_date_str, DATE_FORMAT_YEAR_MONTH_DATE)
    end_date = datetime.strptime(end_date_str, DATE_FORMAT_YEAR_MONTH_DATE)

    result = []

    current_month_start = start_date.replace(day=1)
    while current_month_start <= end_date:
        current_month_end = (current_month_start + timedelta(days=31)).replace(
            day=1
        ) - timedelta(days=1)
        current_month_end = min(current_month_end, end_date)

        result.append(
            (
                current_month_start.strftime(DATE_FORMAT_YEAR_MONTH_DATE),
                current_month_end.strftime(DATE_FORMAT_YEAR_MONTH_DATE),
            )
        )

        current_month_start = (current_month_start + timedelta(days=32)).replace(day=1)

    return result


class CSVImportError(Exception):
    """Exception raised for errors during CSV import."""

    pass


# The headings the import pages show, beside each field's own name: the pages'
# own sample files were refused for theirs (A-09). Tally's "GSTIN/UIN" was
# dropped in silence (review of P2-G3a, S1).
CUSTOMER_HEADINGS = {
    "name": ("customer name", "party name"),
    "gst_number": ("gst number", "gstin", "gst no", "gst", "gstin uin"),
    "pan_number": ("pan", "pan number", "pan no"),
    "mobile_number": ("mobile", "mobile number", "mobile no", "phone"),
    "email": ("email", "e mail"),
    "state_name": ("state", "state name"),
    "address": (),
}
PRODUCT_HEADINGS = {
    "name": ("product name", "product", "commodity"),
    "hsn_code": ("hsn code", "hsn", "hsn sac"),
    "gst_tax_rate": ("gst rate", "gst"),
    "description": (),
}


def _heading(text):
    """A heading as compared: its case, punctuation and "₹" aside ("Rate (₹/gm)" is "rate gm")."""
    return " ".join(re.sub(r"[^a-z0-9]+", " ", str(text).lower()).split())


def _words(model, field):
    """A field as a person reads it: "Mobile Number" is "mobile number", "GST Number" "GST number"."""
    return " ".join(w if w.isupper() else w.lower() for w in str(model._meta.get_field(field).verbose_name).split())


def _sheet(file_content):
    """A file's cells as text, and what to say when it has sheets that weren't
    read. A .xlsx (a zip) is read as its first sheet, as the pages say it may be
    (A-09); a CSV as UTF-8, with or without a BOM, else as Windows saves one: an
    en dash in a name refused the file whole (review of P2-G3a, M6 and S6)."""
    if file_content[:4] == b"\xd0\xcf\x11\xe0":
        # An old .xls, or a workbook with a password, under another name: read as a CSV, its bytes were a heading, and
        # then it "couldn't be read" (review of P2-G3a's fix round 2, S-b).
        raise CSVImportError("This file is an old .xls, or a workbook locked with a password. Remove its password, or "
                             "save it as .xlsx or CSV, then upload it.")
    if file_content[:4] == b"PK\x03\x04":
        book = pd.ExcelFile(io.BytesIO(file_content), engine="openpyxl")
        first = book.sheet_names[0]
        sheets = f"Only the first sheet, '{first}', was read." if len(book.sheet_names) > 1 else ""
        return book.parse(first, header=None, dtype=str, keep_default_na=False), sheets
    try:
        text = file_content.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = file_content.decode("cp1252")
    return pd.read_csv(io.StringIO(text), header=None, dtype=str, keep_default_na=False), ""


def _read_table(file_content, headings, model, required):
    """A file's rows as text by the fields its columns are read as ("" when
    blank), and notes on what wasn't read; or a refusal, said plainly. As
    numbers, a mobile came back "9000000101.0" and an HSN lost its leading 0
    (A-26).

    Two columns read as one field refuse the file: the later one won in
    silence, and "Mobile,Phone" stored no mobile when Phone was blank. So does
    a file that can't be read, its reason in the log: it was the codec's
    (review of P2-G3a, M1 and M6). Columns not read are said, and a wholly blank
    row (Excel's ",,,") is no row (S1, S2). A file with no rows, or none of the
    `required` heading, is refused, with the sheet read when it had others
    (round 2, S-d)."""
    names = {}
    for field, aliases in headings.items():
        for alias in (field.replace("_", " "), *aliases):
            names.setdefault(alias, field)
    try:
        df, sheets = _sheet(file_content)
    except CSVImportError:
        raise
    except pd.errors.EmptyDataError:
        raise CSVImportError("The file is empty") from None
    except Exception as e:
        # A line with more cells than the headings, by the parser's own count, which holds no one's details (round 2,
        # S-a): an unquoted comma in an address refused the file with no word of where.
        if isinstance(e, pd.errors.ParserError) and (line := re.search(r"Expected \d+ fields in line (\d+)", str(e))):
            raise CSVImportError(f"Line {line[1]} has more cells than the headings. Put a value with a comma in it in "
                                 "quotes, or take out the extra cell.") from None
        logger.warning("An import file couldn't be read: %s: %s", type(e).__name__, e)
        raise CSVImportError("This file couldn't be read as a CSV or an .xlsx file.") from None
    cells = [[str(value).strip() for value in row] for row in df.fillna("").itertuples(index=False)]
    headings_read = cells[0] if cells else []
    fields, unread, unheaded = {}, [], []
    for column, heading in enumerate(headings_read):
        field = names.get(_heading(heading))
        if field is None:
            (unread if heading else unheaded).append(heading or column)
        elif field in fields:
            raise CSVImportError(f"The columns '{headings_read[fields[field]]}' and '{heading}' are both read as the "
                                 f"{_words(model, field)}. Keep one of them.")
        else:
            fields[field] = column
    notes = [sheets] if sheets else []
    if unread:
        notes.append(f"Not read: the column{'s' if len(unread) > 1 else ''} {', '.join(unread)}.")
    # A column with no heading is nothing (Excel's trailing ",,") unless it holds something (round 2, N5).
    if held := sum(1 for column in unheaded if any(row[column] for row in cells[1:])):
        notes.append(f"Not read: {'a column' if held == 1 else f'{held} columns'} with no heading.")
    rows = [{field: row[column] for field, column in fields.items()} for row in cells[1:] if any(row)]
    if not rows or "name" not in fields:
        why = "The file is empty" if not rows else f"Missing required fields in the file: {required}"
        raise CSVImportError(f"{why}. {sheets}" if sheets else why)
    return rows, notes


def _too_long(model, values):
    """What a value won't fit, or "": past its column, Postgres refused the row
    and the file rolled back after the rest were counted (A-26). Shown whole
    when short, "..." only where it was cut (review of P2-G3a, S3)."""
    for name, value in values.items():
        column = model._meta.get_field(name)
        if isinstance(value, str) and column.max_length and len(value) > column.max_length:
            shown = value if len(value) <= 20 else f"{value[:20]}..."
            return f"its {column.verbose_name} '{shown}' is longer than {column.max_length} characters."
    return ""


def _gst_state(raw):
    """A State as the GST list spells it, or "" when the list doesn't know it:
    stored as typed, "Maharashtra" was refused by the API as no valid choice
    (A-26). A State code is its State: "27", or "8" as a sheet keeps 08
    (review of P2-G3a, S4). An older name is today's State's (NEW 10)."""
    if raw.isdigit():
        return GST_CODE.get(raw.zfill(2), "")
    # An older name as today's: "Orissa" is ODISHA (the audit rerun's NEW 10).
    return GST_CODE.get(state_name_code(raw), "")


def _product_rate(raw):
    """A product file's GST rate as the stored fraction, or None when it isn't a
    slab. Blank is 3%. Read once, as its text says: "3%" is a percent outright,
    and a number is read by the slab list, as the app reads one (0.25 is 0.25%,
    3 and 0.03 are 3%). Read a second time, "10%" and "10" were saved as 0.1 and
    shown as 0.1%, and "300%" as 3% (review of P2-G3a's fix round 2)."""
    if not raw:
        return GST_TAX_RATE
    if not raw.endswith("%"):
        return slab_rate(raw)
    try:
        percent = Decimal(raw[:-1].strip())
        return percent / 100 if percent in GST_SLABS else None
    except ArithmeticError:  # not a number, or a signalling NaN
        return None


def _mobile(raw):
    """A mobile as the app keeps one, or "" when it isn't one: its digits as
    the web's phoneDigits takes them ("+91 98765 43210" and "098765 43210" are
    9876543210), then 10 of them, the first 6 to 9, as its mobileProblem asks.
    "+91 98765 43210" was past the column and cost the customer; "098765
    43210", stored as typed, kept the edit form from saving it (review of
    P2-G3a, M7)."""
    digits = re.sub(r"[^0-9]", "", raw)
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    return digits if re.fullmatch(r"[6-9][0-9]{9}", digits) else ""


def _email(raw):
    """An email as the API takes one, or "": stored unchecked, "raj@mail" kept
    the customer from being saved again (review of P2-G3a, M7)."""
    try:
        validate_email(raw)
    except ValidationError:
        return ""
    return raw


def process_customer_csv(
    file_content: bytes, business_id: int
) -> dict[str, int | list[str]]:
    """
    Process a CSV or .xlsx file of customers and create them, linked to the
    business: the customer import page's headings ("Name", "GST Number",
    "Mobile", "State"...) or the fields' own (name, gst_number...).

    Returns the count of customers created, the rows refused (`errors`) and
    what was saved with a caveat (`notes`): the web shows any error as a
    failure (review of P2-G3a).
    """
    from django.db.models.functions import Lower

    from billing.models import Business, Customer

    try:
        business = Business.objects.get(id=business_id)
    except Business.DoesNotExist:
        raise CSVImportError(f"Business with ID {business_id} does not exist")

    rows, notes = _read_table(file_content, CUSTOMER_HEADINGS, Customer, "Name")
    result = {"customers_created": 0, "errors": [], "notes": notes}

    # A customer on file, by its name case-blind as a restore finds it, is
    # linked to this firm, its details left as they are: "already exists. Row
    # skipped." left it off the firm, whose bills then couldn't find it
    # (review of P2-G3a, S5). Its exact name first: beside "RAM LAL", a row
    # "Ram Lal" was linked as the other (round 2, N3).
    exact, on_file = {}, {}
    for c in Customer.objects.annotate(key=Lower("name")).filter(key__in={row["name"].lower() for row in rows}):
        exact[c.name] = c
        on_file.setdefault(c.name.lower(), c)
    linked = set(Customer.businesses.through.objects.filter(business=business, customer__in=exact.values())
                 .values_list("customer_id", flat=True))
    taken = set()  # the file's names taken so far, case-blind

    with transaction.atomic():
        for row in rows:
            customer_name = row["name"]
            if not customer_name:
                result["errors"].append("Missing customer name. Row skipped.")
                continue
            if customer_name.lower() in taken:
                result["errors"].append(f"Customer '{customer_name}': the file has it twice; the second was left out.")
                continue
            if customer := exact.get(customer_name) or on_file.get(customer_name.lower()):
                # Under another GSTIN it is another registration, as bulk import refuses it (review of M26): the Mumbai
                # branch was linked as the Jaipur record, its GSTIN dropped without a word (round 2, N3). In a
                # customer's words: "this bill's GSTIN" and "the supplier" read wrong in a customer file (S-1).
                if problem := gstin_conflict(customer, row.get("gst_number", ""), given="the file gives",
                                             who="this customer"):
                    result["errors"].append(f"Customer '{customer_name}': {problem} Row skipped.")
                    continue
                said = f"{customer.name} is on file already."
                if customer.pk not in linked:
                    customer.businesses.add(business)
                    said = f"{customer.name} is on file already; linked to {business.name}."
                result["notes"].append(said)
                taken.add(customer_name.lower())
                continue

            # A mistyped GSTIN is the row's error; stored blank like "NA",
            # the party turned B2C (review of H12).
            raw_gstin = row.get("gst_number", "")
            if problem := gstin_problem(raw_gstin):
                result["errors"].append(f"Customer '{customer_name}': {problem} Row skipped.")
                continue
            gstin = clean_gstin(raw_gstin)  # "NA"/"URP" columns are no GSTIN (H12).

            # A value the app would refuse later is left blank and said, once
            # the row is saved (review of P2-G3a, M7). With no State given, the
            # GSTIN's, as bulk import takes it (S4).
            caveats = []
            # Of a GSTIN's shape but failing its check, as AI import's card and
            # the forms check one typed (A-11): one character mistyped was saved
            # unwarned, and every B2B bill to the customer filed under it (full
            # review of PR 2, R3-I4). Saved as given, a person to check it. In
            # validate's own words: asked for its check digit again, a value of
            # another shape ("08ABCDE1234F1-Z") was a 500 for the whole file
            # (re-check RC1-1).
            if gstin and not (check := gstin_validate(gstin))[0]:
                why = ("fails its check digit, so it may be mistyped" if check[1].startswith("Check digit")
                       else f"isn't valid ({check[1].rstrip('.')})")
                caveats.append(f"Customer '{customer_name}': its GSTIN {gstin} {why}. Saved as given; check it.")
            raw_state = row.get("state_name", "")
            state = _gst_state(raw_state) if raw_state else state_name_from_gstin(gstin)
            if raw_state and not state:
                caveats.append(f"Customer '{customer_name}': its State '{raw_state}' isn't one the GST list knows; "
                               "left blank.")
            raw_mobile, raw_email = row.get("mobile_number", ""), row.get("email", "")
            mobile, email = _mobile(raw_mobile), _email(raw_email)
            if raw_mobile and not mobile:
                caveats.append(f"Customer '{customer_name}': its mobile '{raw_mobile}' isn't a 10-digit mobile number "
                               "starting with 6, 7, 8 or 9; left blank.")
            if raw_email and not email:
                caveats.append(f"Customer '{customer_name}': its email '{raw_email}' isn't an email address; "
                               "left blank.")
            values = {
                "name": customer_name,
                "address": row.get("address") or None,
                "gst_number": gstin or None,
                "mobile_number": mobile or None,
                "pan_number": row.get("pan_number") or None,
                "email": email or None,
                "state_name": state or None,
            }
            if problem := _too_long(Customer, values):
                result["errors"].append(f"Customer '{customer_name}': {problem} Row skipped.")
                continue
            try:
                with transaction.atomic():  # a savepoint a row (A-26)
                    customer = Customer.objects.create(**values, workspace_id=1)
                    customer.businesses.add(business)
            except Exception as e:
                result["errors"].append(
                    f"Error creating customer '{customer_name}': {e}"
                )
                continue
            taken.add(customer_name.lower())
            result["notes"].extend(caveats)
            result["customers_created"] += 1

    return result


def process_product_csv(file_content: bytes) -> dict[str, int | list[str]]:
    """
    Process a CSV or .xlsx file of products and create them: the product
    import page's headings ("Product Name", "HSN Code", "GST Rate (%)",
    "Description") or the fields' own (name, hsn_code, gst_tax_rate...).

    Returns the count of products created, the rows refused (`errors`) and
    what wasn't read (`notes`).
    """
    from billing.models import Product

    rows, notes = _read_table(file_content, PRODUCT_HEADINGS, Product, "Product Name")
    result = {"products_created": 0, "errors": [], "notes": notes}

    on_file = set(Product.objects.filter(name__in={row["name"] for row in rows}).values_list("name", flat=True))
    taken = set()  # the file's names taken so far

    with transaction.atomic():
        for row in rows:
            product_name = row["name"]
            if not product_name:
                result["errors"].append("Missing product name. Row skipped.")
                continue
            if product_name in taken:
                result["errors"].append(f"Product '{product_name}': the file has it twice; the second was left out.")
                continue
            if product_name in on_file:
                # A note, as a customer on file is: the same list uploaded again showed as failed.
                result["notes"].append(f"{product_name} is on file already; left as it is.")
                taken.add(product_name)  # named again, it is the file's repeat: the same note twice (round 2, S-c)
                continue

            # A slab, as the API takes one (review of P2-G1, I3): off it,
            # 0.0003, 0.3 and "7%" were saved at 0.03%, 30% and 7%.
            raw = row.get("gst_tax_rate", "")
            gst_tax_rate = _product_rate(raw)
            if gst_tax_rate is None:
                result["errors"].append(
                    f"Product '{product_name}': its GST rate '{raw}' isn't a GST slab ({slab_names()}). Row skipped."
                )
                continue
            hsn_code = row.get("hsn_code", "")
            if not hsn_code:
                # A raw database error, and the file's other rows lost (A-26).
                result["errors"].append(f"Product '{product_name}': its HSN code is blank. Row skipped.")
                continue
            # One GSTR-1 won't take (C-19) is saved and said, as the customer file says a GSTIN: refused, an old book's
            # products couldn't come back, and the products API takes any code (PR 1's hand-on to PR 2).
            wrong = hsn_problem(hsn_code)
            caveat = f"Product '{product_name}': {wrong}. Saved as given; check it." if wrong else ""
            values = {"name": product_name, "hsn_code": hsn_code, "description": row.get("description", "")}
            if problem := _too_long(Product, values):
                result["errors"].append(f"Product '{product_name}': {problem} Row skipped.")
                continue
            try:
                with transaction.atomic():  # a savepoint a row (A-26)
                    Product.objects.create(**values, gst_tax_rate=gst_tax_rate, workspace_id=1)
            except Exception as e:
                result["errors"].append(
                    f"Error creating product '{product_name}': {e}"
                )
                continue
            taken.add(product_name)
            if caveat:
                result["notes"].append(caveat)
            result["products_created"] += 1

    return result


# What the user reads when a file or the reader's reply can't be used (A-20).
_UNOPENABLE = "This file couldn't be opened. Upload a photo (JPEG, PNG, HEIC, WebP) or a PDF."
_UNREADABLE = "The bill couldn't be read. Try a clearer, straighter photo."
# Not "a straighter photo" for a PDF; and a bill cut off at the reader's output cap, about 50 lines, was "unreadable"
# too (review of P2-G4, S-11).
_UNREADABLE_PDF = "The bill couldn't be read. Try a clearer scan, or a photo of the bill."
_TOO_MANY_LINES = "The bill has too many lines to read at once. Fill it in by hand."
# A PDF goes inline, a third bigger once base64-encoded: past about 14 MB it is past Gemini's 20 MB for a request, and a
# CA's 16 MB scan went whole (review of P2-G4, M-5).
_MAX_PDF_BYTES = 14 * 1024 * 1024
_PDF_TOO_BIG = "This PDF is too big to read: upload a smaller scan, or a photo of each page."
# And when a call failed, for why: never the reader's own words, which named Gemini, its keys and quotas (A-20; review
# of P2-G4, M-2, M-3).
_TIMED_OUT = "The bill reader didn't answer in time. Try again in a minute."
_BUSY = "The bill reader is busy. Try again in a minute."
_COULDNT_READ = "The bill couldn't be read. Try again, or fill it in by hand."
# The photos the doors take, as Pillow names them (a JPEG with more than one picture opens as MPO through JPEG's);
# HEIF is pillow-heif's, for HEIC (R2-S2).
_DECODERS = ("JPEG", "PNG", "WEBP", "HEIF")
# A request no key can read (400 INVALID_ARGUMENT): the same file again fails again, so no "Try again" (the
# controller's answer to P2-G4's fix round, concern 3).
_BAD_FILE = "The bill couldn't be read from this file. Try another photo or a PDF, or fill it in by hand."
_KEYS_BUSY = "Bill reading is busy. Try again in a minute."
_NOT_WORKING = "Bill reading isn't working on this server right now: tell whoever set it up."
# A key back this soon was stopped by a per-minute limit, not the day's (review of P2-G4, M-2).
_BUSY_WITHIN_S = 120
# What a failed call was, by the code the SDK carries (each of Google's statuses has its own: 429 RESOURCE_EXHAUSTED,
# 503 UNAVAILABLE, 504 DEADLINE_EXCEEDED...), never digits in its words: a 429 whose wait read "25.503218s" held "503"
# and was tried again on its spent key (review of P2-G4, S-1). A key refused is out for a day: refused keys rarely
# recover sooner, and trying them burns the request slot.
_KIND_BY_CODE = {429: "quota", 401: "refused", 403: "refused", 500: "glitch", 503: "busy", 504: "timeout"}
# What is tried once more on the same key: it may well answer a moment later. A dropped connection and Google's
# internal error too, which Google documents as worth trying again (A-20; review of P2-G4, S-2).
_TRIED_AGAIN = ("timeout", "busy", "glitch")
# What reading the same file again may help: those, and an error nothing knows, whose words say "Try again" too.
_RETRY_HELPS = (*_TRIED_AGAIN, "unknown")
_PER_KEY_WAIT_S = {"quota": 3600, "refused": 86400}


# With "/", "." or spaces between its parts read as "-" (bill_date).
_BILL_DATE_FORMATS = ("%Y-%m-%d", "%d-%m-%Y", "%d-%m-%y", "%d-%b-%Y", "%d-%b-%y", "%d-%B-%Y", "%d-%B-%y")


def bill_date(text):
    """A date as bills print it (15/09/2026, 15.09.2026, 15/9/26, 15-Sep-26, 15 Sept 2026, 2026/09/15, or as stored),
    or None. Read only as ISO, "15/09/2026" was an internal error and a blank one today's date (A-18); "Sept", common
    on Indian bills, "15/Sep/2026" and "2026/09/15" were no date (review of P2-G4, S-3)."""
    text = str(text or "").strip()
    if re.match(r"^\d{4}-\d{2}-\d{2}[ T]", text):
        text = text[:10]
    text = re.sub(r"[/.\s]+", "-", re.sub(r"(?i)\bsept\b", "Sep", text))
    for pattern in _BILL_DATE_FORMATS:
        try:
            return datetime.strptime(text, pattern).date()
        except ValueError:
            continue
    return None


def _wait_words(seconds):
    """A wait of over two minutes in words, rounded first and then given its unit: "20 minutes", "an hour", "3 hours".
    A cool-down of 3600 s, measured a moment after, read "60 minutes" (review of P2-G4, M-2)."""
    minutes = round(seconds / 60)
    if minutes < 60:
        return f"{minutes} minutes"
    hours = round(seconds / 3600)
    return "an hour" if hours == 1 else f"{hours} hours"


class AIInvoiceProcessor:
    """AI-powered invoice extraction via Gemini multi-key rotation.

    Google Gemini (gemini-2.5-flash-lite by default).
      - Supports MULTIPLE API keys via GEMINI_API_KEYS (comma-separated).
        Each free-tier Gemini key has its own 20-req/day cap, so N keys
        ≈ N × 20 effective daily capacity. The rotator tries keys in
        order, marks 429'd keys as cooled down for the retry-after
        window the API suggests, and skips them on subsequent calls.
      - Per-key cooldown is process-wide (class-level dict) — restart
        Django to force-retry a key.
      - Native response_schema → server-side shape-guaranteed JSON.
        Best vision quality + Hindi handling on the free tier.

    We tried NVIDIA NIM (Llama 4 Maverick) as a fallback briefly. It
    technically worked but had meaningful OCR quality regressions on
    jewellery invoices — character confusions like O vs 0 on GSTINs,
    less reliable Hindi handling. User preferred to extend Gemini
    capacity with more keys rather than silently downgrade to NIM, so
    NIM was removed entirely. If you need a fallback later, the
    abstraction in place (`_provider` field on the result) makes
    adding one straightforward.
    """

    DEFAULT_GEMINI_MODEL = "gemini-2.5-flash-lite"
    MAX_IMAGE_DIM = 1568

    # Class-level cooldown registry. Maps key_fingerprint (first 8 +
    # last 4 chars, never the full key) → (epoch timestamp when the key
    # becomes eligible to try again, why it cooled: "quota" or "refused",
    # so its wait is said for its reason). Shared across all instances in the
    # process — every AIInvoiceProcessor() checks this before routing.
    _key_cooldowns: dict = {}

    def __init__(self):
        # Collect all configured Gemini keys (plural + single fallback)
        keys_csv = getattr(settings, "GEMINI_API_KEYS", "") or ""
        keys = [k.strip() for k in keys_csv.split(",") if k.strip()]
        single = getattr(settings, "GEMINI_API_KEY", "") or ""
        if single and single not in keys:
            keys.append(single)
        # Dedupe while preserving order
        seen = set()
        self.gemini_keys = [k for k in keys if not (k in seen or seen.add(k))]

        self.gemini_model = getattr(
            settings, "GEMINI_VISION_MODEL", self.DEFAULT_GEMINI_MODEL
        )

        # NOTE: a missing key is raised from process_invoice_image(), not here.
        # Constructing the processor must stay side-effect free: callers build
        # it and call it inside the same try block, so the user-facing error is
        # identical either way — but a raising __init__ also fires in tests that
        # patch process_invoice_image, making them pass only on machines with
        # keys in .env. That's what turned CI red on the inward-bills PR.

    # ── cooldown helpers ───────────────────────────────────────────

    @staticmethod
    def _key_fp(key: str) -> str:
        """Short fingerprint for safe logging — never log the full key."""
        return f"{key[:8]}…{key[-4:]}" if len(key) > 14 else "***"

    @classmethod
    def _is_cooled_down(cls, key: str) -> bool:
        fp = cls._key_fp(key)
        until, _ = cls._key_cooldowns.get(fp, (None, None))
        if until is None:
            return False
        if time.time() >= until:
            cls._key_cooldowns.pop(fp, None)
            return False
        return True

    @classmethod
    def _set_cooldown(cls, key: str, seconds: float, kind: str) -> None:
        cls._key_cooldowns[cls._key_fp(key)] = (time.time() + seconds, kind)

    @classmethod
    def _cooldown(cls, key: str) -> tuple:
        """(seconds until the key is back, why it cooled); (0, "quota") once it is back."""
        until, kind = cls._key_cooldowns.get(cls._key_fp(key), (0.0, "quota"))
        return max(0.0, until - time.time()), kind

    # ── public API ──────────────────────────────────────────────────

    def process_invoice_image(self, image_file, business_id: int | None = None) -> dict:
        """Extract structured data from an invoice image.

        Routing:
          1. Iterate Gemini keys in declared order, skipping any in
             cooldown. First key that succeeds wins.
          2. On 429, mark the key cooled down for the retry-after
             window the API suggests (parsed from error) and move to
             the next key; a key refused (401, 403, API_KEY_INVALID)
             likewise, for a day.
          3. Other Gemini errors (network, bad image) bubble up
             immediately — trying another key won't help.
          4. If every Gemini key is cooled down, say why in plain words:
             every key refused, reading busy (the soonest key back within
             about 2 minutes: a per-minute limit), or the day's reads used
             up and when more come.

        `business_id` is OPTIONAL. When provided, the prompt is scoped
        to that business's customers (better match accuracy). When
        omitted, the model extracts the customer name as-it-appears and
        the caller looks up the customer + business afterwards (used by
        the auto-detect-business flow on the AI Import page).
        """
        from billing.models import Customer, Product

        deadline = time.monotonic() + READ_DEADLINE_S
        if not self.gemini_keys:
            # The developer's words for the log, the user's for the screen (A-20).
            logger.error("No Gemini API key configured: add GEMINI_API_KEYS (comma-separated, free keys at "
                         "https://aistudio.google.com/apikey) to the .env.")
            raise AIInvoiceProcessingError("Bill reading isn't set up on this server yet.")

        customer_names = []
        if business_id:
            customer_names = list(
                Customer.objects.filter(businesses__id=business_id)
                .values_list("name", flat=True)
            )

        try:
            image_bytes = image_file.read()
        except Exception as e:
            logger.warning("Could not read the uploaded file: %s", e)
            raise AIInvoiceProcessingError(_UNOPENABLE)

        mime = getattr(image_file, "content_type", "") or "image/jpeg"
        heic = mime in ("image/heic", "image/heif", "application/octet-stream")
        # A PDF goes as it is, Gemini reading its pages; it was refused (A-33).
        # From its "%PDF-", which PDF readers find anywhere in the first 1024
        # bytes: one with a byte-order mark or a blank line before it "couldn't
        # be opened" (review of P2-G4, M-5).
        start = image_bytes[:1024].find(b"%PDF-")
        if start >= 0:
            image_bytes, mime = image_bytes[start:], "application/pdf"
            if len(image_bytes) > _MAX_PDF_BYTES:
                raise AIInvoiceProcessingError(_PDF_TOO_BIG)
        else:
            image_bytes, mime = self._normalize_image(image_bytes, mime)
        # The product list's names, for lines that are its goods (A-16).
        prompt = self._build_prompt(customer_names, list(Product.objects.order_by("name").values_list("name", flat=True)[:200]))

        for idx, key in enumerate(self.gemini_keys, start=1):
            if self._is_cooled_down(key):
                continue
            # No further key without the time for a whole try (M-4).
            if deadline - time.monotonic() < _TRY_S:
                raise AIInvoiceProcessingError(_TIMED_OUT, kind="timeout")
            try:
                extracted = self._extract_via_gemini(key, image_bytes, mime, prompt, deadline)
                result = self._convert_to_dict(extracted)
                result["_provider"] = "gemini"
                # A HEIC the browser can't show, as the JPEG made of it to read: it showed blank (A-31).
                if heic and mime == "image/jpeg":
                    result["_preview"] = "data:image/jpeg;base64," + base64.b64encode(image_bytes).decode()
                # 1-indexed for UX: "Gemini #1 of 3"
                result["_key_index"] = idx
                result["_key_total"] = len(self.gemini_keys)
                return result
            except AIInvoiceProcessingError as e:
                # Not the key's (a bad image, a 400, a time-out): trying
                # other keys would just fail the same way.
                if e.kind not in _PER_KEY_WAIT_S:
                    raise
                # Cooled for why it failed: a quota for the wait its answer
                # asks, else an hour; a key refused for a day.
                wait = e.retry_after if e.retry_after is not None else _PER_KEY_WAIT_S[e.kind]
                self._set_cooldown(key, wait, e.kind)
                logger.warning("Gemini key %s: %s, cooled down for %.0fs", self._key_fp(key), e.kind, wait)

        # Every key cooled, said for why, never in a key's own words: a quota
        # hint under a second showed "Gemini quota exceeded. Retry in 0s."
        # (review of P2-G4, M-2, M-3).
        waits = [left for left, kind in map(self._cooldown, self.gemini_keys) if kind == "quota"]
        if not waits:
            logger.error("Every Gemini key was refused (the warnings above say why): check GEMINI_API_KEYS in the "
                         ".env; free keys at https://aistudio.google.com/apikey.")
            raise AIInvoiceProcessingError(_NOT_WORKING)
        soonest = min(waits)
        if soonest <= _BUSY_WITHIN_S:
            raise AIInvoiceProcessingError(_KEYS_BUSY, kind="busy")
        logger.warning("All %d Gemini keys used up; the next is back in %.0f s. More keys in GEMINI_API_KEYS read "
                       "more a day.", len(self.gemini_keys), soonest)
        raise AIInvoiceProcessingError(f"Today's free bill reads are used up. More in about {_wait_words(soonest)}.")

    @staticmethod
    def _extract_retry_seconds(err: Exception) -> float | None:
        """Pull the retry-after hint from a Gemini error message.
        Format: 'Please retry in 55.422993778s.' → 55.4 (seconds).
        Returns None if not present (caller picks a default).
        """
        m = re.search(r"retry\s*in\s*([\d.]+)\s*s", str(err), re.IGNORECASE)
        return float(m.group(1)) if m else None

    # ── provider impls ─────────────────────────────────────────────

    def _extract_via_gemini(self, key: str, image_bytes: bytes, mime: str, prompt: str, deadline=None) -> dict:
        """Single Gemini call against the given API key. Raises
        AIInvoiceProcessingError with a cleaned message — the raw
        google-genai exception str() dumps the entire error dict
        which is ugly when surfaced in a toast.

        Creating a fresh client per call is fine — the SDK's startup
        cost is ~50ms (mostly auth header setup). Caching clients per
        key would marginally help under concurrent load but adds state
        management we don't need yet.
        """
        # A budget, not a hope: with none, a Gemini brownout during month-end
        # held gunicorn threads until nginx's own 60s cut them — and with all
        # threads gone, logins and invoice saves timed out too. `deadline`, on
        # time.monotonic(), is the whole read's (READ_DEADLINE_S).
        if deadline is None:
            deadline = time.monotonic() + READ_DEADLINE_S
        for attempt in (1, 2):
            client = genai.Client(api_key=key, http_options=types.HttpOptions(timeout=GEMINI_TIMEOUT_MS))
            try:
                response = self._generate(client, image_bytes, mime, prompt)
                break
            except Exception as e:
                kind = self._failure(e)
                # A time-out or a busy answer, once more on the same key: it
                # answered the user's Retry in 5s (A-20). Only when the pause
                # and a whole try fit in the read's time (review of P2-G4, M-4).
                if attempt == 1 and kind in _TRIED_AGAIN and deadline - time.monotonic() >= _PAUSE_S + _TRY_S:
                    logger.warning("Gemini key %s: %s; trying once more", self._key_fp(key), str(e)[:120])
                    time.sleep(_PAUSE_S)
                    continue
                raise self._call_error(e, kind)

        candidates = getattr(response, "candidates", None) or []
        if candidates and getattr(candidates[0], "finish_reason", None) == types.FinishReason.MAX_TOKENS:
            logger.warning("Gemini stopped at max_output_tokens: more lines than one read holds")
            raise AIInvoiceProcessingError(_TOO_MANY_LINES)
        unreadable = _UNREADABLE_PDF if mime == "application/pdf" else _UNREADABLE
        text = (getattr(response, "text", "") or "").strip()
        if not text:
            logger.warning("Gemini returned an empty response")
            raise AIInvoiceProcessingError(unreadable)
        return self._parse_json_response(text, unreadable)

    def _generate(self, client, image_bytes: bytes, mime: str, prompt: str):
        """One generate_content call: the bill and the prompt, the schema's JSON back."""
        return client.models.generate_content(
            model=self.gemini_model,
            contents=[
                {
                    "role": "user",
                    "parts": [
                        {"text": prompt},
                        {"inline_data": {"mime_type": mime, "data": image_bytes}},
                    ],
                }
            ],
            config=types.GenerateContentConfig(
                candidate_count=1,
                # 4096 is the sweet spot. Benchmark measurements:
                #   8K → 12.6s (model pads output well past need)
                #   4K →  3-5s (current — comfortable headroom)
                #   2K →  truncates on pretty-printed JSON
                max_output_tokens=4096,
                temperature=0.0,
                response_mime_type="application/json",
                response_schema=self._build_schema(),
            ),
        )

    # ── error classification ───────────────────────────────────────

    @staticmethod
    def _failure(err: Exception) -> str | None:
        """What a failed call was, by httpx's class or the SDK's own code, never
        by digits in its words (review of P2-G4, S-1):
          - "quota": 429 RESOURCE_EXHAUSTED, the key's daily or per-minute cap;
          - "refused": 401 UNAUTHENTICATED, 403 PERMISSION_DENIED, 400
            API_KEY_INVALID: the key's, another key may work;
          - "timeout": httpx's time-outs, 504 DEADLINE_EXCEEDED; "busy": 503
            UNAVAILABLE ("The model is overloaded"); "glitch": a connection
            dropped or not made (httpx.RemoteProtocolError, ConnectError), 500
            INTERNAL: the same key may answer a moment later;
          - "bad_request": 400 INVALID_ARGUMENT, a bad image or an oversized
            request, and "precondition": 400 FAILED_PRECONDITION, the reader not
            offered here, or 404 NOT_FOUND, a model it no longer serves: either
            would fail on any key;
          - None: anything else."""
        if isinstance(err, httpx.TimeoutException):
            return "timeout"
        if isinstance(err, (httpx.RemoteProtocolError, httpx.ConnectError)):
            return "glitch"
        if not isinstance(err, genai_errors.APIError):
            return None
        # A 400 is the key's when Google's own reason says so (its ErrorInfo).
        if err.code == 400 and "API_KEY_INVALID" in str(err.details):
            return "refused"
        if err.code == 400:
            return "precondition" if str(err.status or "").upper() == "FAILED_PRECONDITION" else "bad_request"
        # A model Google no longer serves (404 NOT_FOUND) is the server's setup, as FAILED_PRECONDITION is: said "Try
        # again" on every read, no try could help (full review of PR 2, R2-M4).
        if err.code == 404:
            return "precondition"
        return _KIND_BY_CODE.get(err.code)

    @classmethod
    def _call_error(cls, err: Exception, kind: str | None) -> "AIInvoiceProcessingError":
        """What a failed call raises: plain words, the detail in the log, and
        for a key's own failure its kind and the wait asked, so the rotation
        cools it for why it failed. "Request failed with status code 403" and
        .env files were shown (A-20); a refused key read "used up" (review of
        P2-G4, M-2)."""
        logger.warning("Gemini call failed (%s): %s", kind or "not the key's", str(err)[:500])
        if getattr(err, "code", None) == 404:
            logger.error("The Gemini model %r isn't served (404 NOT_FOUND): set GEMINI_VISION_MODEL in the .env to one "
                         "Google serves.", getattr(settings, "GEMINI_VISION_MODEL", AIInvoiceProcessor.DEFAULT_GEMINI_MODEL))
        if kind == "quota":
            return AIInvoiceProcessingError(_KEYS_BUSY, kind=kind, retry_after=cls._extract_retry_seconds(err))
        if kind == "refused":
            return AIInvoiceProcessingError(_NOT_WORKING, kind=kind)
        # The words and `retry` agree: "Try again" only where reading it again may help (S-5).
        words = {"timeout": _TIMED_OUT, "busy": _BUSY, "bad_request": _BAD_FILE, "precondition": _NOT_WORKING}
        return AIInvoiceProcessingError(words.get(kind, _COULDNT_READ), kind=kind or "unknown")

    # ── helpers ─────────────────────────────────────────────────────

    @staticmethod
    def _build_prompt(customer_names: list, product_names=()) -> str:
        """Terse prompt — the schema does the heavy lifting via
        response_schema, so we don't need to repeat the JSON shape here.
        """
        # Customer-name constraint is optional. When the caller already
        # knows the business (legacy flow), passing the list gives the
        # model better match accuracy. When auto-detecting business from
        # the invoice itself (new flow), we don't know which business's
        # customers to constrain to, so we pass an empty list and the
        # backend matches/auto-creates the customer post-extraction.
        if customer_names:
            # Build the joined name list OUTSIDE the f-string — Python
            # 3.10/3.11 (CI runs 3.10) doesn't allow backslashes inside
            # f-string expression parts, and `\"{n}\"` would trip that.
            # Single quotes work fine here since customer names don't
            # contain them in practice.
            quoted = ", ".join(f"'{n}'" for n in customer_names)
            names_block = (
                f"`customer_name` MUST match one of these existing "
                f"customers when a reasonable case-insensitive match "
                f"exists: {quoted}."
            )
        else:
            names_block = (
                "`customer_name` — transcribe as written on the invoice "
                "(matching to existing customers happens server-side)."
            )
        # Goods as the product list names them: "Gold Bar 24K (999)" was renamed
        # "Gold Ornament" and missed by the product counts (A-16). The list's own
        # names when a line is one of them; the bill's words otherwise. The words
        # as printed only where they aren't that name: asked on every line, they
        # took some 10-15 tokens each of max_output_tokens (review of P2-G5a, S-5).
        if product_names:
            quoted_products = ", ".join(f"'{n}'" for n in product_names)
            goods_block = (f"When a line is one of these products, set `product_name` to its name exactly as "
                           f"listed: {quoted_products}. Otherwise keep the bill's own short description.")
        else:
            goods_block = "`product_name` is the bill's own short description of the goods."
        return f"""Extract structured data from this Indian GST invoice image.

Rules:
1. Extract EVERY visible line item — do not summarise or skip. Never a
   row of tax (CGST, SGST, IGST, cess), round-off or total: those go in
   cgst_total, sgst_total, igst_total and total_amount.
2. {goods_block} Leave out part or SKU codes. `printed_name`
   is the line's description exactly as the bill prints it, only where
   that isn't the `product_name` you give; null where it is. The review
   shows it beside the name you give.
3. `gst_tax_rate` is each line's FULL GST rate: CGST and SGST together,
   or IGST. A bill showing CGST 1.5% and SGST 1.5% is 0.03, not 0.015.
   Convert percentages to decimals: 3% → 0.03, 18% → 0.18.
4. Convert dates from DD/MM/YYYY (or DD-MM-YYYY) to YYYY-MM-DD.
5. Transliterate Devanagari/Hindi names to English Roman script
   (e.g. "अमरकान्त दार्शन मुस्काना" → "Amarakant Darshan Muskana").
6. Extract BOTH parties' GSTINs separately — do not guess which is
   which based on context:
     - `buyer_gst_number` / `buyer_name`: the entity in the "Bill To"
       / "Recipient" / "Buyer" / "Consignee" section (the one
       PURCHASING the goods/services).
     - `seller_gst_number` / `seller_name`: the entity in the "From"
       / "Seller" / "Supplier" / header block (the one ISSUING the
       invoice and selling).
   Set GSTIN nulls only if a side is genuinely missing from the
   invoice. We use both server-side to figure out which side is our
   business — don't try to decide that yourself.
7. {names_block} — `customer_name` should be the OTHER party's name
   (the one that is NOT our business; usually equals seller_name on
   a purchase invoice, or buyer_name on a sale invoice).
8. `amount` for each line is the tax-inclusive line subtotal as shown
   on the invoice. If only rate × quantity is given, compute it. `unit`
   for each line is its unit as printed (gms, ct, nos, pcs, kg), or null
   if the bill shows none.
9. `total_amount` is the bill's grand total as printed, its round-off
   included. `place_of_supply` is the State (or its code) printed as the
   bill's "Place of Supply", not a party's address; null when it prints none.
   `customer_state_name` is the other party's State from their address or
   GSTIN block; `payment_mode` is how it was paid when the bill marks it
   (cash, bank, upi, cheque, credit, mixed); null when it doesn't.
10. Use null for any field genuinely absent from the invoice — do not
    guess or fabricate values."""

    @staticmethod
    def _build_schema() -> types.Schema:
        """Gemini response_schema — server-side enforcement of output
        shape. Building lazily on each request because the Schema objects
        can't be safely shared across threads in older SDK versions.
        """
        line_item = types.Schema(
            type=types.Type.OBJECT,
            properties={
                "product_name": types.Schema(type=types.Type.STRING),
                "printed_name": types.Schema(type=types.Type.STRING, nullable=True),
                "quantity": types.Schema(type=types.Type.NUMBER),
                "rate": types.Schema(type=types.Type.NUMBER),
                "hsn_code": types.Schema(type=types.Type.STRING, nullable=True),
                "gst_tax_rate": types.Schema(type=types.Type.NUMBER),
                "amount": types.Schema(type=types.Type.NUMBER, nullable=True),
                "unit": types.Schema(type=types.Type.STRING, nullable=True),
            },
            required=["product_name", "quantity", "rate", "gst_tax_rate"],
        )
        return types.Schema(
            type=types.Type.OBJECT,
            properties={
                # We ask for BOTH parties' GSTINs because "recipient" /
                # "customer" is semantically ambiguous (recipient of the
                # document = buyer; recipient of an invoice in our app
                # could be either party depending on inward/outward).
                # Backend matches each GSTIN against Business table:
                #   - if buyer matches one of our businesses → INWARD
                #     (we bought from the seller)
                #   - if seller matches → OUTWARD (we sold to the buyer)
                # This also auto-detects invoice direction so the user
                # doesn't have to toggle Sale/Purchase manually.
                "buyer_gst_number": types.Schema(type=types.Type.STRING, nullable=True),
                "buyer_name": types.Schema(type=types.Type.STRING, nullable=True),
                "seller_gst_number": types.Schema(type=types.Type.STRING, nullable=True),
                "seller_name": types.Schema(type=types.Type.STRING, nullable=True),
                "invoice_number": types.Schema(type=types.Type.STRING),
                "invoice_date": types.Schema(type=types.Type.STRING),
                "customer_name": types.Schema(type=types.Type.STRING),
                "customer_address": types.Schema(type=types.Type.STRING, nullable=True),
                "customer_gst_number": types.Schema(type=types.Type.STRING, nullable=True),
                "customer_pan_number": types.Schema(type=types.Type.STRING, nullable=True),
                "customer_mobile_number": types.Schema(type=types.Type.STRING, nullable=True),
                "line_items": types.Schema(type=types.Type.ARRAY, items=line_item),
                "total_amount": types.Schema(type=types.Type.NUMBER, nullable=True),
                "cgst_total": types.Schema(type=types.Type.NUMBER, nullable=True),
                "sgst_total": types.Schema(type=types.Type.NUMBER, nullable=True),
                "igst_total": types.Schema(type=types.Type.NUMBER, nullable=True),
                # Read apart from the address State: a walk-in's address made a
                # counter sale inter-state (review of P2-G2, M5).
                "place_of_supply": types.Schema(type=types.Type.STRING, nullable=True),
                # The State and payment mode the bill shows, for the card to show (A-30).
                "customer_state_name": types.Schema(type=types.Type.STRING, nullable=True),
                "payment_mode": types.Schema(type=types.Type.STRING, nullable=True),
            },
            required=["invoice_number", "invoice_date", "customer_name", "line_items"],
        )

    @staticmethod
    def _parse_json_response(content: str, unreadable: str = _UNREADABLE) -> dict:
        """Defensive JSON parsing — response_schema makes valid JSON the
        norm, but we still handle ``` fences just in case.
        """
        text = (content or "").strip()
        if text.startswith("```"):
            text = re.sub(r"^```(?:json)?\s*", "", text)
            text = re.sub(r"\s*```\s*$", "", text)
        start, end = text.find("{"), text.rfind("}")
        # The reply's length and where its JSON broke, never its text: it leads with the parties' names and GSTINs,
        # and 300 characters of it went into the log (the audit rerun's NEW 12).
        if start == -1 or end <= start:
            logger.warning("No JSON object in the model's reply (%d characters)", len(text))
            raise AIInvoiceProcessingError(unreadable)
        try:
            return json.loads(text[start : end + 1])
        except json.JSONDecodeError as e:
            logger.warning("Invalid JSON from the model: %s at character %d of %d", e.msg, start + e.pos, len(text))
            raise AIInvoiceProcessingError(unreadable)

    @staticmethod
    def _normalize_image(image_bytes: bytes, mime: str) -> tuple:
        """Decode → resize-if-needed → re-encode as JPEG.

        Runs on EVERY upload, not just oversized ones. Reasons:
          - HEIC (iPhone photos) isn't a Gemini-supported format inline,
            but pillow-heif registered an opener so Image.open() handles
            it; we re-encode to JPEG before upload.
          - WebP / TIFF / odd colorspaces also normalised here.
          - Downscaling to MAX_IMAGE_DIM (1568px longest side) cuts
            latency on 4000px+ phone shots without losing OCR fidelity.
          - Cost on a small image is ~50-100ms — well under the network
            + Gemini round-trip, so always-on is a fair tradeoff for
            removing the "model returned empty" failure mode that
            occasionally hit on weird formats.

        Returns `(bytes, "image/jpeg")` — always JPEG out.
        """
        from PIL import Image, ImageOps  # lazy import — only loaded on AI path

        try:
            # Only as a kind the doors take, whatever its type says: an untyped
            # upload, allowed for a HEIC, reached every Pillow decoder (full
            # review of PR 2, R2-S2).
            img = Image.open(io.BytesIO(image_bytes), formats=_DECODERS)
            # Past Pillow's decompression-bomb line, refused before it is
            # decoded: Pillow only warns up to twice it, and a 0.05 MB PNG of
            # 13000 x 13000 took about 646 MB to read (R2-S2). Past twice it,
            # Image.open refuses it itself.
            if Image.MAX_IMAGE_PIXELS and img.width * img.height > Image.MAX_IMAGE_PIXELS:
                raise ValueError(f"{img.width} x {img.height} pixels is past the decompression-bomb line")
            # HEIC + some RAW formats need explicit load() to materialize
            # before the BytesIO is closed.
            img.load()
        except Exception as e:
            logger.warning("Could not decode an upload (format=%r): %s", mime, e)
            raise AIInvoiceProcessingError(_UNOPENABLE)
        # Upright, as the phone shows it: stored on its side, a photo was read
        # sideways, the gross weight taken for the net (A-10). pillow-heif turns a
        # HEIC itself and resets its tag, so this turns it no further. In place:
        # a copy of every image, tagged or not, took a 48 MP photo's read from 44
        # to 186 MB (full review of PR 2, R2-S1).
        ImageOps.exif_transpose(img, in_place=True)
        if img.mode != "RGB":
            img = img.convert("RGB")
        max_dim = AIInvoiceProcessor.MAX_IMAGE_DIM
        if max(img.size) > max_dim:
            ratio = max_dim / max(img.size)
            img = img.resize(
                (int(img.width * ratio), int(img.height * ratio)),
                Image.Resampling.LANCZOS,
            )
        buf = io.BytesIO()
        # Quality 88 is the OCR sweet spot — sub-100KB on most invoices,
        # no visible compression artefacts on printed text.
        img.save(buf, format="JPEG", quality=88, optimize=True)
        return buf.getvalue(), "image/jpeg"

    @staticmethod
    def _convert_to_dict(data: dict) -> dict:
        """Normalise raw model output into the shape the frontend expects.

        Emits floats (not Decimals) — DRF would serialise Decimals as
        strings which forces the frontend to parseFloat() on every field.
        Floats are JSON-native and the create endpoint coerces back to
        Decimal on the way into the DB. Strings are stripped of leading/
        trailing whitespace because vision LLMs sometimes pad with newlines.
        """

        def _f(v, fallback=0.0):
            if v is None or v == "":
                return fallback
            try:
                return float(v)
            except (ValueError, TypeError):
                return fallback

        def _s(v):
            return (v or "").strip() if isinstance(v, str) else (v or "")

        line_items, left_out = [], []
        for item in data.get("line_items") or []:
            # Text, whatever came: a number crashed the rule, and the read was a 500 (review of P2-G1, S3).
            name = str(item.get("product_name") or "").strip()
            # Its spaces collapsed for the rule, which tried every split of a long run (review of P2-G1, N7).
            if _NOT_GOODS.match(" ".join(name.split())):
                left_out.append(name)
                continue
            qty = _f(item.get("quantity"))
            rate = _f(item.get("rate"))
            amount = _f(item.get("amount"))
            # Some invoices show only qty × rate without a line total —
            # fill it in so the review form has a sensible value to edit.
            if amount == 0 and qty and rate:
                amount = qty * rate
            line_items.append(
                {
                    "product_name": name,
                    # As the bill prints it, when the line took the product list's name (A-16).
                    "printed_name": str(item.get("printed_name") or "").strip(),
                    "quantity": qty,
                    "rate": rate,
                    "hsn_code": _s(item.get("hsn_code")),
                    # None when the model gave none: unknown, not a guessed
                    # 3%. The inward form leaves such a line unchosen and a
                    # purchase books 0 (C1); sales keep their own default.
                    "gst_tax_rate": _f(item.get("gst_tax_rate"), None),
                    "amount": amount,
                    # As printed; the line builder spells it the app's way (A-15).
                    "unit": _s(item.get("unit")),
                }
            )

        _full_rates(line_items, _f(data.get("cgst_total")), _f(data.get("sgst_total")), _f(data.get("igst_total")))
        read_on = bill_date(_s(data.get("invoice_date")))

        return {
            # GSTINs emitted in upper case — GST format is uppercase and
            # the view matches exact against Business.gst_number.
            # Spaces out: "08WWUF P9975S1ZN" (review of P2-G2, S6).
            "buyer_gst_number": "".join(str(_s(data.get("buyer_gst_number"))).split()).upper(),
            "buyer_name": _s(data.get("buyer_name")),
            "seller_gst_number": "".join(str(_s(data.get("seller_gst_number"))).split()).upper(),
            "seller_name": _s(data.get("seller_name")),
            "invoice_number": _s(data.get("invoice_number")),
            # As the card's date box takes it; the text kept when it isn't a
            # date, for the card to show what was read (A-18).
            "invoice_date": read_on.isoformat() if read_on else "",
            "invoice_date_as_read": "" if read_on else str(_s(data.get("invoice_date"))),
            "customer_name": _s(data.get("customer_name")),
            "customer_address": _s(data.get("customer_address")),
            "customer_gst_number": "".join(str(_s(data.get("customer_gst_number"))).split()).upper(),
            "customer_pan_number": _s(data.get("customer_pan_number")),
            "customer_mobile_number": _s(data.get("customer_mobile_number")),
            "line_items": line_items,
            # The rows left out as the bill's tax, rounding or total, for the review to say (A-06).
            "left_out": left_out,
            "total_amount": _f(data.get("total_amount")),
            "cgst_total": _f(data.get("cgst_total")),
            "sgst_total": _f(data.get("sgst_total")),
            "igst_total": _f(data.get("igst_total")),
            # As its 2-digit State code, "" when it prints none (review of P2-G2, M5), or the Centre's 99, no place
            # goods are supplied in (the place-99 ruling, full review of PR 2).
            "place_of_supply": worked_out_place(place_code(data.get("place_of_supply"))),
            # As the app keeps them: the GST list's State, never "CENTRE JURISDICTION", a payment mode it knows, else
            # "" (A-30).
            "customer_state_name": GST_CODE.get(worked_out_place(place_code(data.get("customer_state_name"))), ""),
            "payment_mode": normalize_payment_mode(data.get("payment_mode")),
        }


# A line that is the bill's tax, rounding or total row, not goods (A-06): bill
# #26's "CGST" and "SGST" rows were read as goods and tripled it. Only a whole
# name, and "round" only as a rounding: "Totally Gold Ring" and a "Round 1.01"
# diamond are goods (review of P2-G1, M3). Its words as bills print them:
# "C.G.S.T.", "SGST Amt", "TCS", "Invoice Total", "Integrated GST", "TDS" (S-b).
_NOT_GOODS = re.compile(
    r"^(?:(?:add|less|output|input|rs\.?|₹)\s*:?\s*)?"
    r"(?:(?:(?:c|s|u\.?t|i)\.?)?g\.?s\.?t\.?|(?:compensation\s+)?cess|t[cd]s|(?:central|state|integrated|ut)\s+(?:tax|gst)"
    r"|(?:total\s+)?tax(?:es)?(?:\s+total)?|round(?:ed)?[\s-]*off|rounding(?:[\s-]*off)?"
    r"|(?:sub|grand|net|invoice)?\s*total(?:\s+(?:amount|gst|tax|value|invoice)){0,2}|net\s+amount|taxable\s+value)"
    # No optional "." on a word here: the class takes it, and "Rs." read as
    # "rs." or as "rs" then "." doubled the time at each repeat (review of
    # P2-G1, N6).
    r"(?:[\s@:%\d.,()/+\-₹]|rs|output|input|amount|amt)*$",
    re.IGNORECASE,
)


def _full_rates(lines, cgst_total, sgst_total, igst_total):
    """A line's rate read as its CGST or SGST alone (A-01, Critical): a gold
    bill showing "CGST 1.5% + SGST 1.5%" was read as 0.015 and booked half its
    3% credit, and 1.5% is itself a slab, so the rate check let it pass.

    Where every line has a rate, the bill shows CGST and SGST alike (no IGST),
    the lines' tax at their rates (each read through the slab list, so 1.5 is
    1.5%) is half of it to the rupee, and each rate doubled is a slab, the
    rates are doubled. Anything else is left as read, for the review to show
    beside the bill's own tax: a real 1.5% line beside half-read gold, half
    the pair unread, a bill too small to tell (review of P2-G1, M2)."""
    from billing.tax_rules import GST_SLABS, normalize_rate

    if igst_total or cgst_total <= 0 or sgst_total <= 0 or abs(cgst_total - sgst_total) > 1:
        return
    if not lines or any(li["gst_tax_rate"] is None for li in lines):
        return
    # In Decimal, as AGENTS.md has tax: it was added up in floats (full review of PR 2, R1-S1). A figure read that
    # isn't a finite number leaves the rates as read.
    try:
        rates = [normalize_rate(li["gst_tax_rate"], assume="fraction") for li in lines]
        shown = Decimal(str(cgst_total)) + Decimal(str(sgst_total))
        read = sum((Decimal(str(li["quantity"])) * Decimal(str(li["rate"])) * rate
                    for li, rate in zip(lines, rates, strict=True)), Decimal("0"))
        if abs(read - shown) <= 1 or abs(2 * read - shown) > 1:
            return
    except (ArithmeticError, ValueError, TypeError):
        return
    doubled = [rate * 2 for rate in rates]
    if all(d * 100 in GST_SLABS for d in doubled):
        for li, d in zip(lines, doubled, strict=True):
            li["gst_tax_rate"] = float(d)


class AIInvoiceProcessingError(Exception):
    """A bill that couldn't be read, in the words the user reads. For a call
    that failed, `kind` is what it was (AIInvoiceProcessor._failure) and
    `retry_after` the wait a quota answer asked for, in seconds: a key cools
    for why it failed (review of P2-G4, M-2, S-1)."""

    def __init__(self, message, *, kind=None, retry_after=None):
        super().__init__(message)
        self.kind, self.retry_after = kind, retry_after

    @property
    def retry(self):
        """Whether reading the same file again may help: after a time-out, a
        busy reader, a glitch or an error nothing knows; never after a file, a
        server or a day's reads that can't be read (review of P2-G4, S-5)."""
        return self.kind in _RETRY_HELPS
