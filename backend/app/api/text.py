"""Shared validation for single-line text and numeric limits.

PostgreSQL rejects NUL bytes in text columns, and integer columns are int4. The API
checks these limits before the database sees a value, so invalid client input is a
422 and a database error still means an unexpected failure.
"""

import re
from typing import Annotated

from pydantic import AfterValidator, StringConstraints

# C0 control characters and DEL. Single-line business text never needs them.
_CONTROL_CHARACTERS = re.compile(r"[\x00-\x1f\x7f]")

# Integer columns are PostgreSQL int4. Business limits stay well inside that range.
MAX_STOCK_QUANTITY = 1_000_000_000
MAX_ORDER_LINE_QUANTITY = 1_000_000
MAX_ORDER_LINES = 100

# Pages are 1-based and at most 100 rows. The cap keeps OFFSET inside PostgreSQL bigint,
# so an absurd page number is a 422 instead of a database error.
MAX_PAGE = 100_000


def reject_control_characters(value: str) -> str:
    if _CONTROL_CHARACTERS.search(value):
        raise ValueError("must not contain control characters")
    return value


_NoControl = AfterValidator(reject_control_characters)

# Trimmed, non-empty, single-line strings. Lengths match the database columns.
Text64 = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64), _NoControl
]
Text80 = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80), _NoControl
]
Text120 = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120), _NoControl
]
Text200 = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200), _NoControl
]
