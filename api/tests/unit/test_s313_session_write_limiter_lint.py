"""A signed-in write route must not share the anonymous intake limiter (lesson S261, AA-953 follow-up; tech lead S313).

E2E CRM-18 got 429 on PUT stage3: ``intake_limiter`` (5 a minute per address, the inquiry form's anti-spam ceiling)
served every public write route, including the portal writes of a signed-in traveller. ``test_client_page_limits.py``
tests today's routes; this lint keeps a NEW route from going back to the anonymous bucket.

The rule, over ``app/routers/client_pages.py`` and ``app/routers/partner_pages.py``: a write route (``@router.post``,
``put``, ``patch``, ``delete``) with a ``SessionCookie`` parameter must take its slot through ``_session_write`` (or
``_code_write``, which hands a signed-in request to it) and must not call ``_write_limit`` or ``_limit(...,
"intake_limiter", ...)`` itself. A route without a session cookie (anonymous intake, the sign-in code and session
steps) keeps the intake limiter. :data:`BASELINE` lists the one route that was there on 15/12/2026 (the partner
sign-out: partner_pages has no session bucket yet); it may only shrink.
"""

from __future__ import annotations

import ast
from pathlib import Path

API = Path(__file__).resolve().parents[2]
ROUTERS = (API / "app" / "routers" / "client_pages.py", API / "app" / "routers" / "partner_pages.py")
WRITE_METHODS = frozenset({"post", "put", "patch", "delete"})
SESSION_BUCKET = frozenset({"_session_write", "_code_write"})
BASELINE = frozenset({"partner_pages.py:post_sign_out"})


def _is_write_route(fn: ast.AsyncFunctionDef | ast.FunctionDef) -> bool:
    for deco in fn.decorator_list:
        call = deco.func if isinstance(deco, ast.Call) else deco
        if isinstance(call, ast.Attribute) and call.attr in WRITE_METHODS:
            return True
    return False


def _takes_session_cookie(fn: ast.AsyncFunctionDef | ast.FunctionDef) -> bool:
    args = fn.args.args + fn.args.kwonlyargs
    return any(isinstance(a.annotation, ast.Name) and a.annotation.id == "SessionCookie" for a in args)


def _called(fn: ast.AST) -> list[ast.Call]:
    return [node for node in ast.walk(fn) if isinstance(node, ast.Call) and isinstance(node.func, ast.Name)]


def _uses_anonymous_bucket(call: ast.Call) -> bool:
    name = call.func.id  # type: ignore[attr-defined]
    if name == "_write_limit":
        return True
    return name == "_limit" and any(isinstance(a, ast.Constant) and a.value == "intake_limiter" for a in call.args)


def offences(source: str, filename: str) -> list[str]:
    """``file:route`` of every signed-in write route that takes the anonymous bucket or no session bucket."""
    found: list[str] = []
    for fn in ast.walk(ast.parse(source)):
        if not isinstance(fn, ast.AsyncFunctionDef | ast.FunctionDef):
            continue
        if not (_is_write_route(fn) and _takes_session_cookie(fn)):
            continue
        calls = _called(fn)
        anonymous = any(_uses_anonymous_bucket(c) for c in calls)
        session = any(c.func.id in SESSION_BUCKET for c in calls)  # type: ignore[attr-defined]
        if anonymous or not session:
            found.append(f"{filename}:{fn.name}")
    return found


BAD = """
@router.put("/portal/{token}/stage3")
async def put_stage3(request: Request, token: LinkToken, session: SessionCookie = None) -> JSONResponse:
    _write_limit(request)
    return _json({})
"""

BAD_DIRECT = """
@router.post("/traveller/notes")
async def post_notes(request: Request, session: SessionCookie = None) -> JSONResponse:
    _limit(request, "intake_limiter", "1.2.3.4")
    async with _session_write(request, session):
        return _json({})
"""

GOOD_SESSION = """
@router.put("/portal/{token}/stage3")
async def put_stage3(request: Request, token: LinkToken, session: SessionCookie = None) -> JSONResponse:
    async with _session_write(request, session):
        return _json({})
"""

GOOD_ANONYMOUS = """
@router.post("/r/{token}/submissions", status_code=202)
async def post_intake(request: Request, token: LinkToken) -> JSONResponse:
    _write_limit(request)
    return _json({}, 202)

@router.get("/portal/{token}")
async def get_portal(request: Request, token: LinkToken, _: PublicRateLimit, session: SessionCookie = None):
    return _json({})
"""


def test_refuses_a_signed_in_write_on_the_intake_limiter() -> None:
    assert offences(BAD, "client_pages.py") == ["client_pages.py:put_stage3"]
    assert offences(BAD_DIRECT, "client_pages.py") == ["client_pages.py:post_notes"]


def test_passes_a_session_write_and_an_anonymous_intake_post() -> None:
    assert offences(GOOD_SESSION, "client_pages.py") == []
    assert offences(GOOD_ANONYMOUS, "partner_pages.py") == []


def test_signed_in_write_routes_take_the_session_bucket() -> None:
    found = {hit for path in ROUTERS for hit in offences(path.read_text(encoding="utf-8"), path.name)}
    assert found <= BASELINE, f"signed-in write routes on the anonymous intake limiter: {sorted(found - BASELINE)}"
    assert BASELINE <= found, f"fixed, remove from BASELINE: {sorted(BASELINE - found)}"
