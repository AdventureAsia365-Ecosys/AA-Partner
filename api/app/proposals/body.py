"""The proposal text (``crm.proposal.body_enc``), opened for every reader in one place.

AA-1398 (crm-101): the body is NULL once the client of a closed trip kept for its accounting records was erased (the
proposal row stays: invoices, schedule rows and cancellation charges name it); every reader then shows an empty body.
A leaf module (no app import but the vault type) so the service, builder, public page and text proposal can share it.
"""

from __future__ import annotations

import uuid
from typing import TYPE_CHECKING

if TYPE_CHECKING:  # pragma: no cover
    from app.vault import Vault


async def open_body(vault: Vault, proposal_id: uuid.UUID | str, blob: bytes | None) -> str:
    """The proposal text, or "" when it was erased with its client."""
    if blob is None:
        return ""
    return await vault.decrypt("proposal", "body_enc", proposal_id, blob)
