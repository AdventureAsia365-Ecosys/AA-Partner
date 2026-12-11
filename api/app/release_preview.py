"""Whether an agency is on preview (AA-970, R42): its own value of the settings key ``crm.release.preview`` (crm-072,
off by default; an AA administrator switches one agency on at Platform > Settings). ``/me`` answers it so the web
shows its preview features.

A module of its own (the preview-flag lint, ``api/scripts/preview_flag_lint.py``, AA-1395): ``/me`` also answers who
reads AA prices (:mod:`app.aa_prices`), and a module that reads the preview switch must not import price logic, so
the preview read lives here, apart from the price rule it never gates.
"""

from __future__ import annotations

from app import platform_settings as ps
from app.tenancy import TenantContext


async def on_preview(ctx: TenantContext) -> bool:
    """The agency's own ``crm.release.preview`` value (a failed read = the platform value)."""
    return bool(await ps.tenant_get(ctx.conn, ps.RELEASE_PREVIEW, ctx.tenant_id))
