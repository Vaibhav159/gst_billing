import io
import json
import logging
import re
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal

# AI extractor uses Google Gemini with multi-key rotation. See
# AIInvoiceProcessor docstring for the routing logic.
import google.genai as genai
import pandas as pd
from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import transaction
from google.genai import types

from billing.api.inward_bills_service import gstin_conflict
from billing.constants import GST_CODE, GST_TAX_RATE
from billing.tax_rules import (
    GST_SLABS,
    clean_gstin,
    gstin_problem,
    normalize_state_name,
    slab_names,
    slab_rate,
    state_name_from_gstin,
)

GEMINI_TIMEOUT_MS = 45_000  # extraction of a 10MB photo takes ~10-20s; 45s is generous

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
    (review of P2-G3a, S4)."""
    if raw.isdigit():
        return GST_CODE.get(raw.zfill(2), "")
    state = normalize_state_name(raw)
    return state if state in GST_CODE.values() else ""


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
            result["products_created"] += 1

    return result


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
    # last 4 chars, never the full key) → epoch timestamp when the key
    # becomes eligible to try again. Shared across all instances in the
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
        import time
        fp = cls._key_fp(key)
        until = cls._key_cooldowns.get(fp)
        if until is None:
            return False
        if time.time() >= until:
            cls._key_cooldowns.pop(fp, None)
            return False
        return True

    @classmethod
    def _set_cooldown(cls, key: str, seconds: float) -> None:
        import time
        cls._key_cooldowns[cls._key_fp(key)] = time.time() + seconds

    @classmethod
    def _cooldown_remaining(cls, key: str) -> float:
        import time
        until = cls._key_cooldowns.get(cls._key_fp(key))
        return max(0.0, until - time.time()) if until else 0.0

    # ── public API ──────────────────────────────────────────────────

    def process_invoice_image(self, image_file, business_id: int | None = None) -> dict:
        """Extract structured data from an invoice image.

        Routing:
          1. Iterate Gemini keys in declared order, skipping any in
             cooldown. First key that succeeds wins.
          2. On 429, mark the key cooled down for the retry-after
             window the API suggests (parsed from error) and move to
             the next key.
          3. Non-quota Gemini errors (network, bad image, auth) bubble
             up immediately — trying another key won't help.
          4. If every Gemini key is cooled down, raise with a clear
             "all keys cooled down" error showing the soonest retry
             time so the user knows whether to wait or add more keys.

        `business_id` is OPTIONAL. When provided, the prompt is scoped
        to that business's customers (better match accuracy). When
        omitted, the model extracts the customer name as-it-appears and
        the caller looks up the customer + business afterwards (used by
        the auto-detect-business flow on the AI Import page).
        """
        from billing.models import Customer

        if not self.gemini_keys:
            raise AIInvoiceProcessingError(
                "No Gemini API key configured. Add GEMINI_API_KEYS "
                "(comma-separated, free keys at "
                "https://aistudio.google.com/apikey) to your .env."
            )

        customer_names = []
        if business_id:
            customer_names = list(
                Customer.objects.filter(businesses__id=business_id)
                .values_list("name", flat=True)
            )

        try:
            image_bytes = image_file.read()
        except Exception as e:
            raise AIInvoiceProcessingError(f"Could not read uploaded image: {e!s}")

        mime = getattr(image_file, "content_type", "") or "image/jpeg"
        image_bytes, mime = self._normalize_image(image_bytes, mime)
        prompt = self._build_prompt(customer_names)

        last_error: AIInvoiceProcessingError | None = None
        for idx, key in enumerate(self.gemini_keys, start=1):
            if self._is_cooled_down(key):
                continue
            try:
                extracted = self._extract_via_gemini(key, image_bytes, mime, prompt)
                result = self._convert_to_dict(extracted)
                result["_provider"] = "gemini"
                # 1-indexed for UX: "Gemini #1 of 3"
                result["_key_index"] = idx
                result["_key_total"] = len(self.gemini_keys)
                return result
            except AIInvoiceProcessingError as e:
                if self._is_per_key_error(e):
                    # Cool down this key. Quota errors usually carry a
                    # "retry in Xs" hint we honour. 403/401 don't —
                    # default to 24h since revoked/denied keys rarely
                    # recover quickly, and re-trying just burns the
                    # request slot.
                    retry_s = self._extract_retry_seconds(e)
                    if retry_s is None:
                        retry_s = 86400 if "403" in str(e) or "401" in str(e) else 3600
                    self._set_cooldown(key, retry_s)
                    logger.warning(
                        "Gemini key %s failed (%s), cooled down for %.0fs",
                        self._key_fp(key), str(e)[:80], retry_s,
                    )
                    last_error = e
                    continue
                # Non-key error (bad image / 400 / 500): trying other
                # keys would just fail the same way.
                raise

        # All keys cooled down — give a helpful error showing how long
        # until the soonest key is back online.
        soonest = min(
            (self._cooldown_remaining(k) for k in self.gemini_keys),
            default=0.0,
        )
        if soonest > 0:
            # Show seconds for short cooldowns, minutes for longer,
            # hours for daily-quota cases ("retry tomorrow").
            if soonest < 60:
                wait = f"~{int(soonest)}s"
            elif soonest < 3600:
                wait = f"~{int(soonest // 60)}min"
            else:
                wait = f"~{int(soonest // 3600)}h"
            raise AIInvoiceProcessingError(
                f"All {len(self.gemini_keys)} Gemini key{'s' if len(self.gemini_keys) != 1 else ''} "
                f"exhausted. Next reset in {wait}. Add more keys to "
                f"GEMINI_API_KEYS in .env to extend capacity."
            )

        raise last_error or AIInvoiceProcessingError("Gemini extraction failed.")

    @staticmethod
    def _extract_retry_seconds(err: Exception) -> float | None:
        """Pull the retry-after hint from a Gemini error message.
        Format: 'Please retry in 55.422993778s.' → 55.4 (seconds).
        Returns None if not present (caller picks a default).
        """
        m = re.search(r"retry\s*in\s*([\d.]+)\s*s", str(err), re.IGNORECASE)
        return float(m.group(1)) if m else None

    # ── provider impls ─────────────────────────────────────────────

    def _extract_via_gemini(self, key: str, image_bytes: bytes, mime: str, prompt: str) -> dict:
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
        # threads gone, logins and invoice saves timed out too.
        client = genai.Client(api_key=key, http_options=types.HttpOptions(timeout=GEMINI_TIMEOUT_MS))
        try:
            response = client.models.generate_content(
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
        except Exception as e:
            # Try to pull a clean message out of the raw exception.
            raise AIInvoiceProcessingError(self._format_gemini_error(e))

        text = (getattr(response, "text", "") or "").strip()
        if not text:
            raise AIInvoiceProcessingError(
                "Gemini returned an empty response — try a clearer image."
            )
        return self._parse_json_response(text)

    # ── error classification ───────────────────────────────────────

    @staticmethod
    def _is_per_key_error(err: Exception) -> bool:
        """True if the error is bound to THIS key, not the request —
        another key from the pool might succeed. Triggers rotation +
        cooldown on the failing key.

        Covers:
          - 429 / RESOURCE_EXHAUSTED / quota (daily/per-minute cap hit)
          - 403 PERMISSION_DENIED ("Your project has been denied
            access" — typically billing-state or terms violation, key
            won't work today)
          - 401 UNAUTHENTICATED / API_KEY_INVALID (key revoked / typo)

        Does NOT cover:
          - 400 INVALID_ARGUMENT (bad image / oversized prompt — would
            fail on any key)
          - 500 / 503 (Google-side transient — different keys won't help)
        """
        msg = str(err).lower()
        # Quota / rate-limit signals
        if any(s in msg for s in ("429", "resource_exhausted", "quota", "rate limit", "ratelimit")):
            return True
        # Per-key auth / access signals
        return bool(any(s in msg for s in ("403", "permission_denied", "denied access", "401", "unauthenticated", "api_key_invalid", "api key not valid")))

    @staticmethod
    def _is_quota_error(err: Exception) -> bool:
        """Backward-compat alias — narrower check (quota only, not
        all per-key errors). Kept in case external callers used it.
        """
        msg = str(err).lower()
        return any(s in msg for s in (
            "429", "resource_exhausted", "quota", "rate limit", "ratelimit",
        ))

    @staticmethod
    def _format_gemini_error(err: Exception) -> str:
        """The google-genai SDK puts the entire API response in str(err).
        Pull out the human-readable bits so toasts look like
        "Quota exceeded, retry in 55s" instead of a 2KB JSON dump.
        """
        raw = str(err)
        # Common case: 429 with retry guidance.
        if "RESOURCE_EXHAUSTED" in raw or "429" in raw:
            # Extract the suggested retry delay if present.
            m = re.search(r"retry in ([\d.]+)s", raw)
            retry_hint = f" Retry in {float(m.group(1)):.0f}s." if m else ""
            limit_match = re.search(r"limit:\s*(\d+)", raw)
            limit_hint = f" (free-tier cap: {limit_match.group(1)}/day)." if limit_match else ""
            return f"Gemini quota exceeded.{limit_hint}{retry_hint}"
        # Try to extract a clean message from the error dict shape.
        m = re.search(r"'message':\s*'([^']+)'", raw)
        if m:
            return f"Gemini: {m.group(1)[:200]}"
        return f"Gemini request failed: {raw[:200]}"

    # ── helpers ─────────────────────────────────────────────────────

    @staticmethod
    def _build_prompt(customer_names: list) -> str:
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
        return f"""Extract structured data from this Indian GST invoice image.

Rules:
1. Extract EVERY visible line item — do not summarise or skip. Never a
   row of tax (CGST, SGST, IGST, cess), round-off or total: those go in
   cgst_total, sgst_total, igst_total and total_amount.
2. NORMALIZE jewellery product names to clean category strings:
     - Anything gold (gold ornament, gold bullion, semi-finished gold,
       22ct/20ct/24ct/18ct gold, BIS hallmarked gold, etc.)
       → `"Gold Ornament"`
     - Anything silver (silver bar, silver ornament, polished silver,
       silver bullion, etc.) → `"Silver Ornament"`
     - Diamond items → `"Diamond Ornament"`
     - Platinum items → `"Platinum Ornament"`
     - For non-jewellery line items (packaging, courier, hallmarking
       charges, etc.) keep the original short description.
   STRIP all qualifiers: purity grades (22ct/916/750), finish
   descriptors (semi-finished/rough/polished/hallmarked), part/SKU
   codes. HSN code + GST rate already tell us the material breakdown
   — the product_name field is for human-readable category.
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
   included.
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
            },
            required=["invoice_number", "invoice_date", "customer_name", "line_items"],
        )

    @staticmethod
    def _parse_json_response(content: str) -> dict:
        """Defensive JSON parsing — response_schema makes valid JSON the
        norm, but we still handle ``` fences just in case.
        """
        text = (content or "").strip()
        if text.startswith("```"):
            text = re.sub(r"^```(?:json)?\s*", "", text)
            text = re.sub(r"\s*```\s*$", "", text)
        start, end = text.find("{"), text.rfind("}")
        if start == -1 or end <= start:
            raise AIInvoiceProcessingError(
                f"No JSON object in model response: {text[:300]!r}"
            )
        try:
            return json.loads(text[start : end + 1])
        except json.JSONDecodeError as e:
            raise AIInvoiceProcessingError(
                f"Invalid JSON from model ({e!s}): {text[start : end + 1][:300]!r}"
            )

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
        from PIL import Image  # lazy import — only loaded on AI path

        try:
            img = Image.open(io.BytesIO(image_bytes))
            # HEIC + some RAW formats need explicit load() to materialize
            # before the BytesIO is closed.
            img.load()
        except Exception as e:
            raise AIInvoiceProcessingError(
                f"Could not decode image (format={mime!r}): {e!s}. "
                "Supported formats: JPEG, PNG, HEIC."
            )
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

        return {
            # GSTINs emitted in upper case — GST format is uppercase and
            # the view matches exact against Business.gst_number.
            # Spaces out: "08WWUF P9975S1ZN" (review of P2-G2, S6).
            "buyer_gst_number": "".join(str(_s(data.get("buyer_gst_number"))).split()).upper(),
            "buyer_name": _s(data.get("buyer_name")),
            "seller_gst_number": "".join(str(_s(data.get("seller_gst_number"))).split()).upper(),
            "seller_name": _s(data.get("seller_name")),
            "invoice_number": _s(data.get("invoice_number")),
            "invoice_date": _s(data.get("invoice_date")),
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
    try:
        rates = [normalize_rate(li["gst_tax_rate"], assume="fraction") for li in lines]
    except (ArithmeticError, ValueError, TypeError):
        return
    shown = cgst_total + sgst_total
    read = sum(li["quantity"] * li["rate"] * float(rate) for li, rate in zip(lines, rates, strict=True))
    if abs(read - shown) <= 1 or abs(2 * read - shown) > 1:
        return
    doubled = [rate * 2 for rate in rates]
    if all(d * 100 in GST_SLABS for d in doubled):
        for li, d in zip(lines, doubled, strict=True):
            li["gst_tax_rate"] = float(d)


class AIInvoiceProcessingError(Exception):
    """Exception raised for errors during AI invoice processing."""

    pass
