"""CSV cells a spreadsheet won't run (B-43), as src/utils/csv.ts writes them.

Text starting with = + - @, a tab or a return gets an apostrophe before it; a
number, or text that is only a number ("-500"), stays as it is.
"""

import re

_FORMULA = re.compile(r"^[=+\-@\t\r]")
_NUMBER = re.compile(r"^-?\d+(\.\d+)?$")


def spreadsheet_safe(value):
    if isinstance(value, str) and _FORMULA.match(value) and not _NUMBER.match(value):
        return f"'{value}"
    return value
