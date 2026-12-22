"""The "simulated price" label of an AA price (AA-1471; ``booking.b2b.v1`` 1.25 ``simulated_label``).

Booking says ``"simulated - rehearsal"`` on a product, a tariff row and a quote line whose price was made up for the
pilot rehearsal (Dev only); null = a real price, absent = an older Booking. Display text, never a price, so the read is
**tolerant** (:func:`read`): a text the CRM does not know is kept as Booking sent it (the web shows it as plain text),
a longer one is cut at the contract's length, anything that is not a text reads as no label, and a quote or a tariff is
never refused by it. The contract keeps the DMC out of the label; the CRM adds nothing to it.
"""

from __future__ import annotations

from typing import Any

MAX_LENGTH = 64  # technical-constant: the contract's simulated_label maxLength (booking.b2b.v1 1.25)


def read(value: Any) -> str | None:
    """The label as one line of text, or None (null, absent, blank or not a text)."""
    if not isinstance(value, str):
        return None
    return " ".join(value.split())[:MAX_LENGTH].rstrip() or None
