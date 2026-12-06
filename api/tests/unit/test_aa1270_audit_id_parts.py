"""AA-1270: a list view that showed more ids than one ``crm.audit_event`` row holds (CHECK: at most 200) is queued as
several events, never refused. Dev E2E went red when the E2E agency's pipeline board named more than 200 lead
travellers: ``board()`` queued one ``list_view`` event with every id and ``AuditEvent`` raised ``object_ids are ids``
(the board answered 500 on every load). Every context's ``audit()`` now queues through
:func:`app.audit.queue_event`, which splits with :func:`app.audit.id_parts`.
"""

from __future__ import annotations

import ast
import uuid
from pathlib import Path

import pytest

from app.audit import MAX_OBJECT_IDS, AuditEvent, id_parts
from app.cis.studio_audit import StudioMemberContext
from app.tenancy import SystemContext, TenantContext

APP = Path(__file__).resolve().parents[2] / "app"
TENANT = uuid.UUID("00000000-0000-4000-8000-00000000127a")
MEMBER = uuid.UUID("00000000-0000-4000-8000-00000000127b")


def _ids(n: int) -> tuple[str, ...]:
    return tuple(str(uuid.UUID(int=i + 1)) for i in range(n))


@pytest.mark.parametrize(
    ("n", "sizes"),
    [
        (0, [0]),
        (1, [1]),
        (MAX_OBJECT_IDS, [MAX_OBJECT_IDS]),
        (MAX_OBJECT_IDS + 1, [MAX_OBJECT_IDS, 1]),
        (450, [200, 200, 50]),
    ],
)
def test_id_parts_keep_every_id_in_order_at_most_the_check_per_part(n: int, sizes: list[int]) -> None:
    ids = _ids(n)
    parts = id_parts(ids)
    assert [len(p) for p in parts] == sizes
    assert tuple(i for p in parts for i in p) == ids


def test_id_parts_take_any_iterable_once() -> None:
    assert id_parts(iter(_ids(3))) == [_ids(3)]


def _tenant_ctx() -> TenantContext:
    return TenantContext(conn=None, tenant_id=TENANT, member_id=MEMBER, member_role="owner")  # type: ignore[arg-type]


def _system_ctx() -> SystemContext:
    return SystemContext(conn=None, tenant_id=TENANT, actor="job:crm_test")  # type: ignore[arg-type]


def _studio_ctx() -> StudioMemberContext:
    return StudioMemberContext(conn=None, tenant_id=TENANT, actor=f"studio-member:{MEMBER}")  # type: ignore[arg-type]


@pytest.mark.parametrize("make", [_tenant_ctx, _system_ctx, _studio_ctx], ids=["tenant", "system", "studio_member"])
def test_a_board_of_more_than_one_event_of_names_is_queued_in_parts(make) -> None:  # noqa: ANN001
    ctx = make()
    shown = _ids(2 * MAX_OBJECT_IDS + 17)
    first = ctx.audit(
        "list_view", "allowed", "pipeline", None, fields=("display_name",), reason="board", object_ids=shown
    )
    events: list[AuditEvent] = ctx.audit_events
    assert [len(e.object_ids) for e in events] == [MAX_OBJECT_IDS, MAX_OBJECT_IDS, 17]
    assert first is events[0]
    assert tuple(i for e in events for i in e.object_ids) == shown
    assert {(e.action, e.object_kind, e.reason, e.fields, e.request_id, e.actor_ref) for e in events} == {
        (first.action, first.object_kind, first.reason, first.fields, first.request_id, first.actor_ref)
    }


@pytest.mark.parametrize("make", [_tenant_ctx, _system_ctx, _studio_ctx], ids=["tenant", "system", "studio_member"])
def test_an_event_without_ids_or_within_the_check_stays_one_event(make) -> None:  # noqa: ANN001
    ctx = make()
    ctx.audit("view", "allowed", "trip", str(TENANT))
    ctx.audit("list_view", "allowed", "pipeline", None, object_ids=_ids(MAX_OBJECT_IDS))
    assert [len(e.object_ids) for e in ctx.audit_events] == [0, MAX_OBJECT_IDS]


def test_a_value_that_is_not_an_id_is_still_refused() -> None:
    with pytest.raises(ValueError, match="object_ids are ids"):
        _tenant_ctx().audit("list_view", "allowed", "pipeline", None, object_ids=("not an id",))


def _audit_methods() -> list[tuple[str, ast.FunctionDef]]:
    found = []
    for path in sorted(APP.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for cls in (n for n in ast.walk(tree) if isinstance(n, ast.ClassDef)):
            for fn in cls.body:
                if isinstance(fn, ast.FunctionDef) and fn.name == "audit":
                    found.append((f"{path.relative_to(APP)}:{cls.name}", fn))
    return found


def test_every_context_audit_that_takes_object_ids_splits_them() -> None:
    """Guard (AA-1270): a context ``audit(..., object_ids=...)`` that builds one ``AuditEvent`` from every id instead of
    going through ``queue_event`` would bring the 500 back on the first list view longer than the CHECK."""
    methods = _audit_methods()
    assert len(methods) >= 7, "the context audit() methods moved: point this guard at them"
    missing = []
    for where, fn in methods:
        args = [a.arg for a in (*fn.args.args, *fn.args.kwonlyargs)]
        if "object_ids" not in args:
            continue
        calls = {n.func.id for n in ast.walk(fn) if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)}
        if "queue_event" not in calls and "id_parts" not in calls:
            missing.append(where)
    assert missing == []
