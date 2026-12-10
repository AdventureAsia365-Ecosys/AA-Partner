"""AA-967 (CRM-35) portability and deletion: the ZIP builder, the export service and its job, the short-lived link, the
data-request log, the client erasure receipt, and the ``/crm/v1/data`` routes (the SQL runs on PostgreSQL in
tests/integration/test_portability_api.py).

Card R: an AA staff token on the download route is 403 (route class AGENCY); an agent is 403 ``role_forbidden``.
"""

from __future__ import annotations

import ast
import asyncio
import csv
import datetime as dt
import hashlib
import importlib
import io
import json
import re
import uuid
import zipfile
from pathlib import Path
from typing import Any

import asyncpg
import pytest
from fastapi.testclient import TestClient

from app.documents.store import MemoryDocumentStore
from app.errors import Conflict, Forbidden, Gone, Invalid, NotFound, Unavailable
from app.jobs.payload_guard import check_payload
from app.jobs.queue import Job
from app.main import create_app
from app.portability import builder, exports, requests, subject
from app.portability import tables as T
from app.routers import data as router
from tests.tokens import LocalPools
from tests.unit.fakes import ScriptedConn
from tests.unit.slice_fakes import TENANT, FakeVault, enc, fake_tx, tenant_ctx
from tests.unit.test_lifecycle import codes

EXPORT = uuid.UUID("00000000-0000-4000-8000-0000000000e7")
CLIENT = uuid.UUID("00000000-0000-4000-8000-0000000000c1")
DOC = uuid.UUID("00000000-0000-4000-8000-0000000000d1")
NOW = dt.datetime(2026, 10, 30, 9, 0, tzinfo=dt.UTC)


def run(coro: Any) -> Any:
    return asyncio.run(coro)


class DocVault(FakeVault):
    async def decrypt_bytes(self, table: str, column: str, row_id: Any, blob: bytes, **_: Any) -> bytes:
        return bytes(blob).split(b":", 2)[2]

    async def encrypt(self, table: str, column: str, row_id: Any, value: str | bytes, **_: Any) -> bytes:
        raw = value.encode() if isinstance(value, str) else bytes(value)
        return f"enc:{table}.{column}:".encode() + raw


def _catalog() -> list[dict[str, Any]]:
    return [
        {
            "name": "traveler",
            "pk": ["traveler_id"],
            "columns": ["traveler_id", "tenant_id", "display_name_enc", "email_bidx", "profile_token_enc", "notes"],
            "json_columns": [],
        },
        {
            "name": "document",
            "pk": ["document_id"],
            "columns": [
                "document_id",
                "traveler_id",
                "kind",
                "s3_key",
                "sha256",
                "size_bytes",
                "content_type",
                "filename_enc",
            ],  # fmt: skip
            "json_columns": [],
        },
        {"name": "settings_like", "pk": ["tenant_id"], "columns": ["tenant_id", "meta"], "json_columns": ["meta"]},
        {
            "name": "integration_credential",
            "pk": ["integration_credential_id"],
            "columns": ["secret_enc"],
            "json_columns": [],
        },  # fmt: skip
    ]


def _conn(sealed: bytes) -> ScriptedConn:
    conn = ScriptedConn().on("pg_catalog.pg_class c", _catalog()).on("v_schema_versions", ["crm-001", "crm-026"])
    conn.on(
        "FROM crm.traveler",
        [
            {
                "traveler_id": CLIENT,
                "tenant_id": TENANT,
                "display_name_enc": enc("traveler", "display_name_enc", "Hoa"),
                "email_bidx": b"x",
                "profile_token_enc": b"p",
                "notes": "=SUM(A1)",
            }
        ],  # fmt: skip
    )
    conn.on(
        "FROM crm.document ORDER BY",
        [
            {
                "document_id": DOC,
                "traveler_id": CLIENT,
                "kind": "passport",
                "s3_key": "documents/k",
                "sha256": None,
                "size_bytes": 5,
                "content_type": "text/plain",
                "filename_enc": enc("document", "filename_enc", "../pass port.txt"),
            }
        ],  # fmt: skip
    )
    conn.on("SELECT document_id, s3_key, sha256", [{"document_id": DOC, "s3_key": "documents/k",
                                                   "sha256": hashlib.sha256(sealed).digest()}])  # fmt: skip
    conn.on("FROM crm.settings_like", [{"tenant_id": TENANT, "meta": '{"a": 1}'}])
    return conn


def _lifecycle_ctx(conn: ScriptedConn) -> Any:
    from app.tenancy import LifecycleContext

    return LifecycleContext(conn=conn, tenant_id=TENANT, actor="job:crm_data_export", status="active")


def test_the_zip_holds_json_csv_documents_manifest_and_checksums() -> None:
    store = MemoryDocumentStore()
    sealed = b"enc:document.content:hello"
    run(store.put("documents/k", sealed))
    conn = _conn(sealed)
    steps: list[tuple[int, int]] = []

    async def progress(done: int, total: int) -> None:
        steps.append((done, total))

    built = run(builder.build(_lifecycle_ctx(conn), DocVault(), store, scope="tenant", subject_id=TENANT,  # type: ignore[arg-type]
                              export_id=EXPORT, progress=progress))  # fmt: skip
    assert built.sha256 == hashlib.sha256(built.content).hexdigest()
    zf = zipfile.ZipFile(io.BytesIO(built.content))
    names = set(zf.namelist())
    assert {"manifest.json", "SHA256SUMS", "json/traveler.json", "csv/traveler.csv", "documents/manifest.csv"} <= names
    assert not any("integration_credential" in n for n in names), "vendor secrets are never exported"
    manifest = json.loads(zf.read("manifest.json"))
    assert manifest["schema_version"] == 1 and manifest["format"] == "aa-partner-crm-export"
    assert manifest["crm_schema_versions"] == ["crm-001", "crm-026"]
    assert manifest["documents"] == {"manifest": "documents/manifest.csv", "included": 1, "skipped": 0,
                                     "max_bytes": builder.DOCUMENTS_MAX_BYTES}  # fmt: skip
    [traveler] = json.loads(zf.read("json/traveler.json"))
    assert traveler == {"traveler_id": str(CLIENT), "tenant_id": str(TENANT), "display_name": "Hoa",
                        "notes": "=SUM(A1)"}  # fmt: skip
    assert json.loads(zf.read("json/settings_like.json")) == [{"tenant_id": str(TENANT), "meta": {"a": 1}}]
    rows = list(csv.reader(io.StringIO(zf.read("csv/traveler.csv").decode("utf-8-sig"))))
    assert rows[0] == ["traveler_id", "tenant_id", "display_name", "notes"] and rows[1][3] == "'=SUM(A1)"
    [doc] = list(csv.DictReader(io.StringIO(zf.read("documents/manifest.csv").decode("utf-8-sig"))))
    assert doc["included"] == "true" and doc["path"] == f"documents/files/{DOC}/_pass port.txt"
    assert zf.read(doc["path"]) == b"hello" and doc["content_sha256"] == hashlib.sha256(b"hello").hexdigest()
    # SHA256SUMS covers every other file, in sha256sum -c format.
    sums = dict(line.split("  ", 1)[::-1] for line in zf.read("SHA256SUMS").decode().splitlines())
    assert set(sums) == names - {"SHA256SUMS"}
    assert all(hashlib.sha256(zf.read(p)).hexdigest() == d for p, d in sums.items())
    assert steps and steps[-1][0] == steps[-1][1]
    assert built.row_counts == {"document": 1, "settings_like": 1, "traveler": 1}


def test_documents_over_the_cap_or_not_matching_their_digest_are_listed_not_included() -> None:
    store = MemoryDocumentStore()
    run(store.put("documents/k", b"tampered"))
    conn = _conn(b"enc:document.content:hello")  # the stored digest is of another object
    built = run(builder.build(_lifecycle_ctx(conn), DocVault(), store, scope="tenant", subject_id=TENANT,  # type: ignore[arg-type]
                              export_id=EXPORT))  # fmt: skip
    zf = zipfile.ZipFile(io.BytesIO(built.content))
    [doc] = list(csv.DictReader(io.StringIO(zf.read("documents/manifest.csv").decode("utf-8-sig"))))
    assert doc["included"] == "false" and doc["skipped_reason"] == "skipped_integrity"
    capped = run(builder.build(_lifecycle_ctx(_conn(b"x")), DocVault(), store, scope="tenant", subject_id=TENANT,  # type: ignore[arg-type]
                               export_id=EXPORT, documents_max_bytes=1))  # fmt: skip
    assert capped.documents_skipped == 1 and capped.documents_included == 0


def test_a_value_that_does_not_open_fails_the_export_naming_its_table_and_column() -> None:
    """S269: fail-closed (never a ZIP without what did not open), and the refusal says where: codes only."""
    conn = _conn(b"x")
    row = {"traveler_id": CLIENT, "tenant_id": TENANT, "display_name_enc": b"bad", "email_bidx": b"x",
           "profile_token_enc": b"p", "notes": "Lumi Riverbend"}  # fmt: skip
    conn.on("FROM crm.traveler", [row])
    with pytest.raises(builder.ValueDenied) as caught:
        run(builder.build(_lifecycle_ctx(conn), DocVault(), None, scope="tenant", subject_id=TENANT,  # type: ignore[arg-type]
                          export_id=EXPORT))  # fmt: skip
    denied = caught.value
    assert denied.code == "decrypt_denied" and denied.status_code == 403 and denied.reason == "integrity_check_failed"
    assert denied.failure_class == "decrypt_denied:traveler:display_name_enc"
    assert denied.body()["table"] == "traveler" and denied.body()["column"] == "display_name_enc"
    assert "Lumi" not in repr(denied.body()) and str(CLIENT) not in repr(denied.body())

    class SealedDocVault(DocVault):
        async def decrypt_bytes(self, *_: Any, **__: Any) -> bytes:
            from app.vault import DecryptionDenied

            raise DecryptionDenied("integrity_check_failed")

    store = MemoryDocumentStore()
    sealed = b"enc:document.content:hello"
    run(store.put("documents/k", sealed))
    with pytest.raises(builder.ValueDenied) as caught:
        run(builder.build(_lifecycle_ctx(_conn(sealed)), SealedDocVault(), store, scope="tenant",  # type: ignore[arg-type]
                          subject_id=TENANT, export_id=EXPORT))  # fmt: skip
    assert caught.value.failure_class == "decrypt_denied:document:content"
    # The failed row's column holds it (crm.export_job export_job_failure_chk: an identifier with colons, <= 64).
    long = builder.ValueDenied("t" * 40, "c-" * 20, "x").failure_class
    assert len(long) == 64 and re.fullmatch(r"[A-Za-z][A-Za-z0-9_:]{0,63}", long)


def test_a_client_export_reads_only_the_rows_about_the_client() -> None:
    conn = _conn(b"x")
    run(builder.build(_lifecycle_ctx(conn), DocVault(), None, scope="traveler", subject_id=CLIENT,  # type: ignore[arg-type]
                      export_id=EXPORT, profile_token=uuid.uuid4()))  # fmt: skip
    reads = [c for c in conn.calls if c[0].startswith("SELECT * FROM crm.")]
    assert reads and all("WHERE traveler_id = $1" in sql and args == (CLIENT,) for sql, args in reads)
    assert not conn.sql("FROM crm.settings_like"), "a table naming no client is left out"


def test_traveler_query_covers_tokens_relations_trips_and_messages() -> None:
    table = lambda name, *cols: T.Table(name, (f"{name}_id",), tuple(cols))  # noqa: E731
    assert T.traveler_query(table("traveler_profile", "traveler_token")) == ("traveler_token = $1", "token")
    assert T.traveler_query(table("trip_party", "traveler_token"))[1] == "token"  # type: ignore[index]
    assert "to_traveler_id" in T.traveler_query(table("traveler_relation"))[0]  # type: ignore[index]
    assert "trip_traveler" in T.traveler_query(table("trip", "trip_id"))[0]  # type: ignore[index]
    assert "crm.conversation c" in T.traveler_query(table("message"))[0]  # type: ignore[index]
    assert T.traveler_query(table("consent", "traveler_id")) == ("traveler_id = $1", "traveler")
    assert T.traveler_query(table("saved_reply", "body_enc")) is None
    assert {"tenant_key", "integration_credential", "placeholder_map", "otp_challenge", "audit_event"} <= set(
        T.NEVER_EXPORT_TABLES
    )
    assert T.Table("message", ("message_id",), ()).purpose("body_enc") == "mail"
    assert T.Table("signature_event", ("event_id",), ()).purpose("envelope_enc") == "docs"
    assert T.Table("traveler", ("traveler_id",), ()).purpose("email_enc") == "vault"


# ── The export service ────────────────────────────────────────────────────────────────────────────
def _row(**over: Any) -> dict[str, Any]:
    base = {
        "export_job_id": EXPORT, "scope": "tenant", "subject_id": TENANT, "status": "ready", "schema_version": 1,
        "progress_done": 3, "progress_total": 3, "object_key": exports.object_key(TENANT, EXPORT),
        "object_sha256": None, "content_sha256": None, "size_bytes": 4, "row_counts": '{"trip": 2, "traveler": 1}',
        "documents_included": 0, "documents_skipped": 0, "completed_at": NOW, "expires_at": NOW + dt.timedelta(days=7),
        "downloaded_at": None, "download_count": 0, "link_sha256": None, "link_expires_at": None,
        "failure_class": None, "data_request_id": None, "created_at": NOW,
    }  # fmt: skip
    base.update(over)
    return base


def test_view_counts_rows_and_reads_a_late_ready_export_as_expired() -> None:
    v = exports.view(_row(), NOW)
    assert (v["status"], v["rows"], v["tables"], v["progress"]) == ("ready", 3, 2, {"done": 3, "total": 3})
    assert exports.view(_row(), NOW + dt.timedelta(days=8))["status"] == "expired"


def test_request_is_owner_only_checks_the_subject_and_queues_one_job() -> None:
    ctx = tenant_ctx(role="agent")
    with pytest.raises(Forbidden):
        run(exports.request(ctx, "tenant", None))
    assert (ctx.audit_events[-1].action, ctx.audit_events[-1].outcome) == ("export_request", "denied")
    conn = ScriptedConn()
    with codes(NotFound, "client_not_found"):
        run(exports.request(tenant_ctx(conn), "traveler", CLIENT))
    conn.on("FROM crm.traveler WHERE", 1).on("INSERT INTO crm.export_job", EXPORT).on(
        "FROM crm.export_job WHERE", _row(status="queued")
    )
    conn.on("INSERT INTO crm.job", "job-1")
    ctx = tenant_ctx(conn)
    got = run(exports.request(ctx, "traveler", CLIENT))
    assert got["status"] == "queued" and conn.sql("INSERT INTO crm.export_job")[0][:2] == ("traveler", CLIENT)
    [(kind, payload, *_)] = conn.sql("INSERT INTO crm.job")
    assert kind == "crm_data_export" and json.loads(payload) == {"tenant_id": str(TENANT), "export_id": str(EXPORT)}
    check_payload(json.loads(payload))
    busy = ScriptedConn().on("INSERT INTO crm.export_job", asyncpg.UniqueViolationError("open"))
    with codes(Conflict, "export_running"):
        run(exports.request(tenant_ctx(busy), "tenant", None))
    assert busy.sql("requested_by = 'job:crm_pilot_backup'")  # it looked for a backup to take over; none


def test_the_owner_agency_export_takes_the_slot_of_an_open_pilot_backup() -> None:
    """AA-969 d16: AA's hidden nightly backup never blocks the owner's own export request."""
    inserts = iter([asyncpg.UniqueViolationError("open"), EXPORT])
    conn = (
        ScriptedConn()
        .on("INSERT INTO crm.export_job", lambda *_: next(inserts))
        .on("requested_by = 'job:crm_pilot_backup'", [{"export_job_id": REQ_ID}])
        .on("FROM crm.export_job WHERE", _row(status="queued"))
        .on("INSERT INTO crm.job", "job-1")
    )
    got = run(exports.request(tenant_ctx(conn), "tenant", None))
    assert got["status"] == "queued"
    assert len(conn.sql("INSERT INTO crm.export_job")) == 2 and conn.sql("SET status = 'cancelled'")
    assert conn.sql("INSERT INTO crm.job")
    # a client export never takes over (the backup is an agency export), and a lost race is still export_running
    client = (
        ScriptedConn()
        .on("FROM crm.traveler WHERE", 1)
        .on("INSERT INTO crm.export_job", asyncpg.UniqueViolationError("open"))
    )
    with codes(Conflict, "export_running"):
        run(exports.request(tenant_ctx(client), "traveler", CLIENT))
    assert not client.sql("requested_by = 'job:crm_pilot_backup'")
    race = (
        ScriptedConn()
        .on("INSERT INTO crm.export_job", asyncpg.UniqueViolationError("open"))
        .on("requested_by = 'job:crm_pilot_backup'", [{"export_job_id": REQ_ID}])
    )
    with codes(Conflict, "export_running"):
        run(exports.request(tenant_ctx(race), "tenant", None))


def test_the_link_is_single_use_owner_only_and_checks_both_digests() -> None:
    store = MemoryDocumentStore()
    content = b"PK-zip"
    vault = DocVault()
    sealed = run(vault.encrypt("export_job", "object", EXPORT, content))
    run(store.put(exports.object_key(TENANT, EXPORT), sealed))
    # create_link/download check the row against the real clock, so the export here is built relative to now
    # (a fixed NOW would turn the ready export into an expired one 7 days after it was written).
    now = dt.datetime.now(dt.UTC)
    digests = {
        "object_sha256": hashlib.sha256(sealed).hexdigest(),
        "content_sha256": hashlib.sha256(content).hexdigest(),
        "completed_at": now,
        "expires_at": now + dt.timedelta(days=7),
    }
    conn = ScriptedConn().on("FROM crm.export_job WHERE export_job_id = $1 FOR UPDATE", _row(**digests))
    link = run(exports.create_link(tenant_ctx(conn), EXPORT, store))
    assert link["path"].startswith(f"data/exports/{EXPORT}/download?token=")
    [(_, stored, expires)] = conn.sql("SET link_sha256")
    assert stored == hashlib.sha256(link["token"].encode()).digest() and expires > dt.datetime.now(dt.UTC)
    # Download with the token: the ZIP, the link cleared, counted.
    conn.on("FOR UPDATE", _row(**digests, link_sha256=stored, link_expires_at=expires))
    ctx = tenant_ctx(conn)
    got, name, digest = run(exports.download(ctx, vault, store, EXPORT, link["token"]))  # type: ignore[arg-type]
    assert got == content and name.endswith(".zip") and digest == digests["content_sha256"]
    assert conn.sql("download_count = download_count + 1")
    assert (ctx.audit_events[-1].action, ctx.audit_events[-1].outcome) == ("export_download", "allowed")
    # A wrong or late token: 403 link_invalid with a denied event.
    for row in (_row(**digests, link_sha256=stored, link_expires_at=now - dt.timedelta(minutes=1)),
                _row(**digests, link_sha256=hashlib.sha256(b"other").digest(), link_expires_at=expires),
                _row(**digests)):  # fmt: skip
        ctx = tenant_ctx(ScriptedConn().on("FOR UPDATE", row))
        with codes(Forbidden, "link_invalid"):
            run(exports.download(ctx, vault, store, EXPORT, link["token"]))  # type: ignore[arg-type]
        assert ctx.audit_events[-1].reason == "link_invalid"
    # An agent never downloads, even with a token.
    with codes(Forbidden, "owner_only"):
        run(exports.download(tenant_ctx(role="agent"), vault, store, EXPORT, link["token"]))  # type: ignore[arg-type]
    # Past its 7 days: 410, the object deleted.
    late_row = _row(completed_at=now - dt.timedelta(days=8), expires_at=now - dt.timedelta(days=1))
    late = ScriptedConn().on("FOR UPDATE", late_row)
    with codes(Gone, "export_expired"):
        run(exports.create_link(tenant_ctx(late), EXPORT, store))
    assert late.sql("SET status = 'expired'") and store.objects == {}
    with codes(Conflict, "export_not_ready"):
        run(exports.create_link(tenant_ctx(ScriptedConn().on("FOR UPDATE", _row(status="building"))), EXPORT, store))


def test_withdraw_cancels_and_deletes_the_objects() -> None:
    store = MemoryDocumentStore()
    run(store.put("exports/a", b"x"))
    returned = [{"export_job_id": EXPORT, "object_key": "exports/a"}, {"export_job_id": CLIENT, "object_key": None}]
    conn = ScriptedConn().on("RETURNING stale.export_job_id, stale.object_key", returned)
    assert run(exports.withdraw(tenant_ctx(conn), store, CLIENT, dry_run=False)) == 2
    assert store.objects == {} and conn.sql("SET status = 'cancelled'")[0] == (CLIENT,)
    peek = ScriptedConn().on("SELECT export_job_id, object_key", [{"export_job_id": EXPORT, "object_key": "k"}])
    assert run(exports.withdraw(tenant_ctx(peek), None, None, dry_run=True)) == 1
    assert not peek.sql("SET status")
    # The erasures (review): the keys are only collected, the caller deletes them after its last refusing step.
    run(store.put("exports/a", b"x"))
    pending: list[str] = []
    assert run(exports.withdraw(tenant_ctx(conn), store, None, dry_run=False, pending=pending)) == 2
    assert pending == ["exports/a"] and store.objects == {"exports/a": b"x"}


def test_the_job_builds_seals_stores_and_marks_ready(monkeypatch: pytest.MonkeyPatch) -> None:
    store = MemoryDocumentStore()
    conn = ScriptedConn().on("FOR UPDATE", _row(status="queued", object_key=None))
    ctx = _lifecycle_ctx(conn)
    monkeypatch.setattr(exports, "lifecycle_tx", fake_tx(ctx))
    monkeypatch.setattr(exports, "Vault", lambda keys, ctx: DocVault())

    async def built(*_: Any, **kw: Any) -> builder.Built:
        await kw["progress"](1, 2)
        return builder.Built(b"zip!", hashlib.sha256(b"zip!").hexdigest(), {"trip": 1}, 0, 0)

    monkeypatch.setattr(exports.builder, "build", built)
    handler = exports.build_handler(keys=object(), store=store)  # type: ignore[arg-type]
    job = Job("j", "crm_data_export", {"tenant_id": str(TENANT), "export_id": str(EXPORT)}, 1, 3)
    result = run(handler(object(), job))  # type: ignore[arg-type]
    assert result == {"export_id": str(EXPORT), "status": "ready"}
    check_payload(result, what="result")
    assert store.objects[exports.object_key(TENANT, EXPORT)] == b"enc:export_job.object:zip!"
    [ready] = conn.sql("SET status = 'ready'")
    assert ready[3] == hashlib.sha256(b"zip!").hexdigest() and json.loads(ready[5]) == {"trip": 1}
    assert conn.sql("SET status = 'building'") and conn.sql("SET progress_done = $2")[0][1:] == (1, 2)
    # No bucket: failed export_not_configured; a bad payload: permanent.
    conn2 = ScriptedConn().on("FOR UPDATE", _row(status="queued", object_key=None))
    monkeypatch.setattr(exports, "lifecycle_tx", fake_tx(_lifecycle_ctx(conn2)))
    no_store = exports.build_handler(keys=object(), store=None)  # type: ignore[arg-type]
    assert run(no_store(object(), job))["status"] == "export_not_configured"  # type: ignore[arg-type]
    assert conn2.sql("SET status = 'failed'")[0][1] == "export_not_configured"
    from app.jobs.worker import PermanentError

    with pytest.raises(PermanentError):
        run(handler(object(), Job("j", "crm_data_export", {}, 1, 3)))  # type: ignore[arg-type]


def _failing_job(monkeypatch: pytest.MonkeyPatch, requested_by: str | None, error: Exception) -> ScriptedConn:
    conn = ScriptedConn().on("FOR UPDATE", _row(status="queued", object_key=None))
    conn.on("SET status = 'failed'", requested_by)
    monkeypatch.setattr(exports, "lifecycle_tx", fake_tx(_lifecycle_ctx(conn)))
    monkeypatch.setattr(exports, "Vault", lambda keys, ctx: DocVault())

    async def built(*_: Any, **__: Any) -> builder.Built:
        raise error

    monkeypatch.setattr(exports.builder, "build", built)
    return conn


def test_a_failed_export_names_the_value_and_a_failed_pilot_backup_raises_the_ops_alert(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """S269 (AA-969): the live pilot backup failed ``decrypt_denied`` for days, seen only by hand. The row now names the
    table and column; a failed nightly pilot backup raises ``pilot_backup_failed`` (once per export); an owner's own
    export fails the same way without paging AA ops."""
    from app.jobs.worker import PermanentError
    from app.observability import ops_alerts

    ops_alerts.PENDING.drain()
    job = Job("j", "crm_data_export", {"tenant_id": str(TENANT), "export_id": str(EXPORT)}, 1, 3)
    denied = builder.ValueDenied("message_delivery", "variables_enc", "integrity_check_failed")
    for requested_by, paged in ((exports.PILOT_BACKUP_ACTOR, True), ("member:owner-1", False), (None, False)):
        conn = _failing_job(monkeypatch, requested_by, denied)
        handler = exports.build_handler(keys=object(), store=MemoryDocumentStore())  # type: ignore[arg-type]
        with pytest.raises(PermanentError) as caught:
            run(handler(object(), job))  # type: ignore[arg-type]
        assert caught.value.code == "decrypt_denied"  # the crm.job row keeps the identifier code
        [failed] = conn.sql("SET status = 'failed'")
        assert failed == (EXPORT, "decrypt_denied:message_delivery:variables_enc")
        assert "RETURNING requested_by" in exports.FAILED_SQL
        findings = ops_alerts.PENDING.drain()
        if paged:
            [finding] = findings
            assert finding.check == "pilot_backup_failed" and finding.scope == str(EXPORT)
            assert finding.details == {"tenant_id": str(TENANT), "export_id": str(EXPORT),
                                       "failure": "decrypt_denied:message_delivery:variables_enc"}  # fmt: skip
        else:
            assert findings == [], requested_by
    # Any other refusal keeps its own code, and a pilot backup without a bucket pages too.
    conn = ScriptedConn().on("FOR UPDATE", _row(status="queued", object_key=None))
    conn.on("SET status = 'failed'", exports.PILOT_BACKUP_ACTOR)
    monkeypatch.setattr(exports, "lifecycle_tx", fake_tx(_lifecycle_ctx(conn)))
    assert run(exports.build_handler(keys=object(), store=None)(object(), job))["status"] == "export_not_configured"  # type: ignore[arg-type]
    assert [f.details["failure"] for f in ops_alerts.PENDING.drain()] == ["export_not_configured"]
    assert exports.failure_class(Unavailable("documents_not_configured")) == "documents_not_configured"
    # The last attempt of an unexpected error fails the row export_error and pages for a pilot backup.
    conn = _failing_job(monkeypatch, exports.PILOT_BACKUP_ACTOR, RuntimeError("boom"))
    last = Job("j", "crm_data_export", {"tenant_id": str(TENANT), "export_id": str(EXPORT)}, 3, 3)
    with pytest.raises(RuntimeError):
        run(exports.build_handler(keys=object(), store=MemoryDocumentStore())(object(), last))  # type: ignore[arg-type]
    assert conn.sql("SET status = 'failed'")[0][1] == "export_error"
    assert [f.check for f in ops_alerts.PENDING.drain()] == ["pilot_backup_failed"]


# ── The data-request log ──────────────────────────────────────────────────────────────────────────
def _request_row(**over: Any) -> dict[str, Any]:
    base = {
        "data_request_id": EXPORT, "kind": "erasure", "channel": "email", "traveler_id": CLIENT,
        "received_on": dt.date(2026, 10, 1), "due_on": dt.date(2026, 10, 31), "status": "open", "outcome": None,
        "closed_at": None, "erasure_request_id": None, "created_at": NOW,
    }  # fmt: skip
    base.update(over)
    return base


def test_the_log_defaults_the_due_date_and_refuses_bad_dates() -> None:
    conn = ScriptedConn().on("FROM crm.traveler WHERE", 1).on("INSERT INTO crm.data_request", EXPORT)
    conn.on("FROM crm.data_request WHERE", _request_row())
    got = run(requests.create(tenant_ctx(conn), kind="erasure", channel="email", received_on=dt.date(2026, 10, 1),
                              traveler_id=CLIENT))  # fmt: skip
    assert conn.sql("INSERT INTO crm.data_request")[0][3:] == (dt.date(2026, 10, 1), dt.date(2026, 10, 31))
    assert got["max_due_on"] == "2027-01-01" and got["status"] == "open"
    future = dt.date.today() + dt.timedelta(days=2)
    with codes(Invalid, "received_in_future"):
        run(requests.create(tenant_ctx(), kind="access", channel="email", received_on=future))
    with codes(Invalid, "due_out_of_range"):
        run(requests.create(tenant_ctx(), kind="access", channel="email", received_on=dt.date(2026, 10, 1),
                            due_on=dt.date(2027, 3, 1)))  # fmt: skip
    with pytest.raises(Forbidden):
        run(requests.list_requests(tenant_ctx(role="assistant")))
    assert requests.view(_request_row(), on=dt.date(2026, 11, 2))["overdue"] is True


def test_extend_and_close_check_the_dates_and_outcomes() -> None:
    conn = ScriptedConn().on("FOR UPDATE", _request_row()).on("FROM crm.data_request WHERE", _request_row())
    run(requests.extend(tenant_ctx(conn), EXPORT, dt.date(2026, 12, 15)))
    assert conn.sql("SET status = 'extended'")[0] == (EXPORT, dt.date(2026, 12, 15))
    with codes(Invalid, "due_out_of_range"):
        run(requests.extend(tenant_ctx(conn), EXPORT, dt.date(2027, 2, 1)))
    with codes(Invalid, "invalid_outcome"):
        run(requests.close(tenant_ctx(conn), EXPORT, "done", "exempt"))
    run(requests.close(tenant_ctx(conn), EXPORT, "refused", "identity_not_verified"))
    assert conn.sql("SET status = $2")[0][1:3] == ("refused", "identity_not_verified")
    closed = ScriptedConn().on("FOR UPDATE", _request_row(status="done"))
    with codes(Conflict, "data_request_closed"):
        run(requests.close(tenant_ctx(closed), EXPORT, "done", "fulfilled"))


def test_the_erasure_receipt_names_what_is_kept_and_why() -> None:
    counts = {"traveler": 1, "consent": 2, "signature_event_kept": 1, "terms_acceptance_kept": 0, "kept_trips": 2,
              "kept_trips_shared": 1, "kept_vouchers": 3}  # fmt: skip
    deleted, kept = subject.split(counts)
    assert deleted == {"traveler": 1, "consent": 2} and kept == {"signature_event": 1, "terms_acceptance": 0}
    assert subject.retained(counts) == {"trips": 2, "trips_shared": 1, "vouchers": 3}
    assert subject.exceptions(kept, []) == ["signed_agreements_claim_period"]
    assert subject.exceptions({}, []) == []
    # AA-1398 (crm-101): a kept trip is not signed evidence; the accounting exception follows crm-100's definition.
    money = {"trip_id": EXPORT, "shared": False, "codes": ["has_money"], "accounting": ["has_money"]}
    signed = {"trip_id": CLIENT, "shared": True, "codes": ["has_signature"], "accounting": []}
    assert subject.exceptions({"signature_event": 0}, [signed]) == ["closed_trip_kept", "shared_trip_content"]
    assert subject.exceptions({}, [money, signed]) == ["closed_trip_kept", "accounting_records", "shared_trip_content"]
    assert subject.accounting_view([signed], counts) is None
    view = subject.accounting_view([money, signed], counts)
    assert view is not None and (view["codes"], view["trips"], view["vouchers_kept"]) == (["has_money"], 1, 3)
    assert "invoice.bill_to_name" in view["text_kept"] and view["years"] == 10
    assert subject.trips_view([signed]) == [{"trip_id": str(CLIENT), "shared": True, "codes": ["has_signature"]}]


# ── Routes ────────────────────────────────────────────────────────────────────────────────────────
@pytest.fixture(scope="module")
def pools() -> LocalPools:
    return LocalPools()


async def _pool(_request: Any) -> object:
    return object()


def _client(pools: LocalPools, monkeypatch: pytest.MonkeyPatch, role: str = "owner") -> Any:
    settings = pools.settings()
    app = create_app(settings, verifier=pools.verifier(settings), keys=object())
    ctx = tenant_ctx(ScriptedConn(), role=role)
    monkeypatch.setattr(router, "request_pool", _pool)
    monkeypatch.setattr(router, "tenant_tx", fake_tx(ctx))
    monkeypatch.setattr(router, "Vault", lambda keys, ctx: DocVault())
    monkeypatch.setattr(router, "require_keys", lambda keys: keys)
    return app, {"Authorization": f"Bearer {pools.partner_web()}", "X-AA-Tenant-Id": str(TENANT)}


def _stub(calls: list[str], name: str, result: Any) -> Any:
    async def fn(*args: Any, **kwargs: Any) -> Any:
        calls.append(name)
        return result

    return fn


def test_every_data_route_reaches_its_helper(pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []
    for name in ("list_exports", "request", "create_link"):
        monkeypatch.setattr(exports, name, _stub(calls, name, {"ok": name}))
    monkeypatch.setattr(exports, "download", _stub(calls, "download", (b"PK", "crm-export.zip", "ab" * 32)))
    for name in ("list_requests", "create", "extend", "close"):
        monkeypatch.setattr(requests, name, _stub(calls, name, {"ok": name}))
    app, headers = _client(pools, monkeypatch)
    token = "t" * 43
    with TestClient(app) as c:
        assert c.get("/crm/v1/data/exports", headers=headers).json() == {"ok": "list_exports"}
        assert c.post("/crm/v1/data/exports", json={}, headers=headers).status_code == 201
        assert c.post("/crm/v1/data/exports", json={"scope": "traveler", "traveler_id": str(CLIENT)},
                      headers=headers).status_code == 201  # fmt: skip
        assert c.post(f"/crm/v1/data/exports/{EXPORT}/link", headers=headers).json() == {"ok": "create_link"}
        res = c.get(f"/crm/v1/data/exports/{EXPORT}/download", params={"token": token}, headers=headers)
        assert res.content == b"PK" and res.headers["content-type"] == "application/zip"
        assert res.headers["x-content-sha256"] == "ab" * 32 and res.headers["cache-control"] == "no-store"
        assert (
            c.get(f"/crm/v1/data/exports/{EXPORT}/download", params={"token": "x"}, headers=headers).status_code == 422
        )
        assert c.get("/crm/v1/data/requests", headers=headers).status_code == 200
        body = {"kind": "erasure", "channel": "aa_forwarded", "received_on": "2026-10-28"}
        assert c.post("/crm/v1/data/requests", json=body, headers=headers).status_code == 201
        assert c.post("/crm/v1/data/requests", json={**body, "kind": "complaint"}, headers=headers).status_code == 422
        assert c.post(f"/crm/v1/data/requests/{EXPORT}/extend", json={"due_on": "2026-12-01"},
                      headers=headers).status_code == 200  # fmt: skip
        assert c.post(f"/crm/v1/data/requests/{EXPORT}/close", json={"status": "done", "outcome": "fulfilled"},
                      headers=headers).status_code == 200  # fmt: skip
    assert calls == ["list_exports", "request", "request", "create_link", "download", "list_requests", "create",
                     "extend", "close"]  # fmt: skip


def test_r_agents_and_aa_staff_never_download_an_export(pools: LocalPools, monkeypatch: pytest.MonkeyPatch) -> None:
    app, headers = _client(pools, monkeypatch, role="agent")
    path = f"/crm/v1/data/exports/{EXPORT}/download"
    params = {"token": "t" * 43}
    with TestClient(app) as c:
        # The permission matrix: agency_export / client_export / data_settings are owner-only.
        for res in (
            c.get(path, params=params, headers=headers),
            c.post("/crm/v1/data/exports", json={}, headers=headers),
            c.post("/crm/v1/data/exports", json={"scope": "traveler", "traveler_id": str(CLIENT)}, headers=headers),
            c.get("/crm/v1/data/requests", headers=headers),
        ):
            assert (res.status_code, res.json()["detail"]) == (403, "role_forbidden")
        # AA staff: a CIS admin, a platform admin, a CRM support token: route class AGENCY refuses them (403).
        for token in (pools.cis_admin(), pools.cis_admin(groups=["crm-platform-admin"]),
                      pools.crm_staff(groups=["crm-support"])):  # fmt: skip
            res = c.get(
                path, params=params, headers={"Authorization": f"Bearer {token}", "X-AA-Tenant-Id": str(TENANT)}
            )
            assert res.status_code == 403
        assert c.get(path, params=params, headers={"X-AA-Tenant-Id": str(TENANT)}).status_code == 401
    # The L1 console has no export download route at all.
    assert not [r for r in app.routes if getattr(r, "path", "").startswith("/crm/ops/") and "export" in r.path
                and "download" in r.path]  # fmt: skip


# ── Review fixes (S260): coverage = the erase, memory, object deletes last ───────────────────────
MIGRATIONS = Path(__file__).resolve().parents[2] / "migrations"
STEP = re.compile(r"\[\s*'(\w+)',\s*((?:'[^']*'\s*)+),\s*'([^']*)'\s*\]")
KEPT = re.compile(r"'(\w+)_kept',\s*\(SELECT count\(\*\) FROM crm\.(\w+)\s+WHERE (.*?)\)\)?[,;]", re.S)


def _erase_traveler_block() -> str:
    text = [f for f in sorted(MIGRATIONS.glob("*.sql")) if "FUNCTION crm.erase_subject" in f.read_text()][
        -1
    ].read_text()
    start = text.index("ELSIF p_scope = 'traveler' THEN", text.index("IF NOT p_dry_run THEN"))
    return text[start : text.index("] LOOP", start)]


def _norm(where: str) -> str:
    return " ".join(where.replace("p_subject", "$1").split())


def test_the_client_export_covers_every_row_the_traveller_erase_deletes() -> None:
    """Every traveller step of the latest crm.erase_subject (and the evidence it keeps) is a client-export query with
    the same WHERE clause: a table added to the erase cannot be missed by the access / portability answer."""
    block = _erase_traveler_block()
    steps = [(m[1], "".join(re.findall(r"'([^']*)'", m[2])), m[3]) for m in STEP.finditer(block)]
    assert len(steps) >= 20 and ("proposal", steps[0][1], steps[0][2]) == steps[0]
    for name, where, _update in steps:
        if (name, where) == ("traveler", "referrer_traveler_id = $1"):
            continue  # another client's row: only its link to this one is cut
        kind = "token" if "$2" in where else "traveler"
        got = T.traveler_query(T.Table(name, (f"{name}_id",), ("traveler_id",)))
        assert got is not None, name
        # The export covers the step: the same clause, or (AA-1398, documents) the step's clause as one of its terms.
        assert got[1] == kind, name
        assert _norm(got[0]) == _norm(where.replace("$2", "$1")) or _norm(where) in _norm(got[0]), name
    kept = {m[2]: m[3] for m in KEPT.finditer(block)}
    assert set(kept) == {"terms_acceptance", "signature_event"}
    for name, where in kept.items():
        got = T.traveler_query(T.Table(name, (f"{name}_id",), ("traveler_id",)))
        assert got is not None and _norm(got[0]) == _norm(where), name


def test_a_client_export_takes_only_the_acceptance_of_a_proposal() -> None:
    proposal = T.Table("proposal", ("proposal_id",), ("proposal_id", "trip_id", "body_enc", "accepted_name_enc",
                                                      "accepted_at", "total_amount", "link_id"))  # fmt: skip
    assert T.client_columns(proposal) == ["proposal_id", "trip_id", "accepted_name_enc", "accepted_at", "link_id"]
    other = T.Table("consent", ("consent_id",), ("consent_id", "traveler_id", "email_bidx"))
    assert T.client_columns(other) == ["consent_id", "traveler_id"]


def test_memory_the_documents_cap_fits_the_512_mb_task() -> None:
    """Review S260: the ZIP is built in memory in the 512 MB API task (with the in-process worker). Peak is about three
    times the cap (ZIP + sealed copy, or sealed + open on download); keep it near 100 MB until the build streams."""
    assert builder.DOCUMENTS_MAX_BYTES <= 25 * 1024 * 1024


def test_memory_the_build_holds_about_two_copies_of_the_documents() -> None:
    import os
    import tracemalloc

    size = 3 * 1024 * 1024
    payload = os.urandom(size)  # incompressible, like a scanned passport
    sealed = b"enc:document.content:" + payload
    store = MemoryDocumentStore()
    run(store.put("documents/k", sealed))
    conn = _conn(sealed)
    conn.on("FROM crm.document ORDER BY", [{
        "document_id": DOC, "traveler_id": CLIENT, "kind": "passport", "s3_key": "documents/k", "sha256": None,
        "size_bytes": size, "content_type": "image/jpeg", "filename_enc": enc("document", "filename_enc", "p.jpg"),
    }])  # fmt: skip
    tracemalloc.start()
    try:
        built = run(builder.build(_lifecycle_ctx(conn), DocVault(), store, scope="tenant", subject_id=TENANT,  # type: ignore[arg-type]
                                  export_id=EXPORT, documents_max_bytes=size))  # fmt: skip
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert built.documents_included == 1
    manifest = json.loads(zipfile.ZipFile(io.BytesIO(built.content)).read("manifest.json"))
    assert manifest["documents"]["max_bytes"] == size
    assert any(n.startswith("documents_capped_at_") for n in manifest["notes"])
    assert peak < 4.5 * size, f"build peak {peak} bytes for a {size}-byte document"


def _erasure_conn(request: dict[str, Any] | None = None) -> ScriptedConn:
    conn = ScriptedConn().on(
        "RETURNING stale.export_job_id, stale.object_key", [{"export_job_id": EXPORT, "object_key": "exports/x"}]
    )
    conn.on("SELECT export_job_id, object_key", [{"export_job_id": EXPORT, "object_key": "exports/x"}])
    conn.on("INSERT INTO crm.erasure_request", REQ_ID)
    if request is not None:
        conn.on("FROM crm.data_request WHERE", request)
    return conn


REQ_ID = uuid.UUID("00000000-0000-4000-8000-0000000000a9")


def _fake_erase(calls: list[bool]) -> Any:
    async def fake(ctx: Any, scope: str, subject_id: uuid.UUID, *, dry_run: bool, pending: Any = None,
                   **_: Any) -> dict[str, int]:  # fmt: skip
        if dry_run and calls and calls[-1] is False:
            calls.append(dry_run)
            raise NotFound("subject_not_found")
        calls.append(dry_run)
        if not dry_run:
            assert pending is not None, "the client erase defers its document deletes"
            pending.append("documents/d")
        return {"traveler": 1, "document_object": 1}

    return fake


def _erase_client(conn: ScriptedConn, store: Any, request_id: uuid.UUID | None = None) -> Any:
    return subject.erase_client(tenant_ctx(conn), DocVault(), store, CLIENT, dry_run=False,  # type: ignore[arg-type]
                                deletion_dry_run=False, data_request_id=request_id)  # fmt: skip


def _objects() -> MemoryDocumentStore:
    store = MemoryDocumentStore()
    run(store.put("exports/x", b"zip"))
    run(store.put("documents/d", b"doc"))
    return store


@pytest.mark.parametrize(
    ("over", "code"),
    [
        ({"status": "done"}, "data_request_closed"),
        ({"status": "withdrawn"}, "data_request_closed"),
        ({"kind": "access"}, "data_request_not_erasure"),
        ({"traveler_id": uuid.uuid4()}, "data_request_other_client"),
    ],
)
def test_a_client_erasure_checks_the_logged_request_before_deleting_anything(
    monkeypatch: pytest.MonkeyPatch, over: dict[str, Any], code: str
) -> None:
    calls: list[bool] = []
    monkeypatch.setattr(subject.erase, "erase", _fake_erase(calls))
    store = _objects()
    conn = _erasure_conn(_request_row(**over))
    with codes(Conflict, code):
        run(_erase_client(conn, store, EXPORT))
    assert calls == [] and not conn.sql("SET status = 'cancelled'")
    assert set(store.objects) == {"exports/x", "documents/d"}
    with codes(NotFound, "data_request_not_found"):
        run(_erase_client(_erasure_conn(), store, EXPORT))


def test_a_client_erasure_deletes_the_files_only_after_its_last_refusing_step(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[bool] = []
    monkeypatch.setattr(subject.erase, "erase", _fake_erase(calls))
    # The receipt insert fails after the erase: the rows roll back, and no file is gone.
    store = _objects()
    conn = _erasure_conn().on("INSERT INTO crm.erasure_request", asyncpg.PostgresError("insert failed"))
    with pytest.raises(asyncpg.PostgresError):
        run(_erase_client(conn, store))
    assert set(store.objects) == {"exports/x", "documents/d"}
    # The verify fails (the client is still found): no file is gone either.
    calls.clear()

    async def still_there(ctx: Any, scope: str, subject_id: uuid.UUID, *, dry_run: bool, pending: Any = None,
                          **_: Any) -> dict[str, int]:  # fmt: skip
        if pending is not None:
            pending.append("documents/d")
        return {"traveler": 1}

    monkeypatch.setattr(subject.erase, "erase", still_there)
    with codes(Unavailable, "verify_failed"):
        run(_erase_client(_erasure_conn(), store))
    assert set(store.objects) == {"exports/x", "documents/d"}
    # A full run with an open erasure request about this client (or no client yet): closed, then the files go.
    monkeypatch.setattr(subject.erase, "erase", _fake_erase(calls))
    for traveler in (CLIENT, None):
        calls.clear()
        store = _objects()
        conn = _erasure_conn(_request_row(traveler_id=traveler))
        done = run(_erase_client(conn, store, EXPORT))
        assert done["request_id"] == str(REQ_ID) and done["exports_withdrawn"] == 1 and calls == [True, False, True]
        assert conn.sql("SET status = $2")[0][1:3] == ("done", "fulfilled") and store.objects == {}


@pytest.mark.asyncio
async def test_an_agency_erase_refused_late_keeps_every_file(monkeypatch: pytest.MonkeyPatch) -> None:
    """Review S260: the agency erase deletes the bucket objects only after the erase, the verify and the receipt; a
    refusal on the way (a hold placed in the cool-off, a failed canary) leaves the exports and documents in place."""
    from app.jobs.worker import PermanentError
    from app.lifecycle import offboarding
    from app.vault.errors import KeyDestroyed
    from tests.unit.test_lifecycle import REQ, Keys, _request, lifecycle_ctx

    async def started(*_: Any) -> bool:
        return True

    monkeypatch.setattr(offboarding, "_start", started)
    job = Job("j", "crm_offboard", {"tenant_id": str(TENANT), "request_id": str(REQ), "mode": "erase"}, 1, 3)

    def setup(erase_fn: Any, canary_opens: bool) -> tuple[MemoryDocumentStore, ScriptedConn]:
        store = MemoryDocumentStore()
        for key in ("exports/x", "documents/d", offboarding.export_key(TENANT, REQ)):
            store.objects[key] = b"x"
        request = _request(status="erasing", export_object_key=offboarding.export_key(TENANT, REQ))
        conn = ScriptedConn().on("FOR UPDATE", request)
        conn.on(
            "RETURNING stale.export_job_id, stale.object_key", [{"export_job_id": EXPORT, "object_key": "exports/x"}]
        )
        monkeypatch.setattr(offboarding, "lifecycle_tx", fake_tx(lifecycle_ctx(conn, status="offboarding")))
        monkeypatch.setattr(offboarding.erase, "erase", erase_fn)

        class CanaryVault:
            def __init__(self, *_: Any) -> None:
                pass

            async def encrypt(self, *_: Any, **__: Any) -> bytes:
                return b"canary"

            async def decrypt_bytes(self, *_: Any, **__: Any) -> bytes:
                if canary_opens:
                    return b"still readable"
                raise KeyDestroyed()

        monkeypatch.setattr(offboarding, "Vault", CanaryVault)
        return store, conn

    async def held(*_: Any, **__: Any) -> dict[str, int]:
        raise Conflict("legal_hold")

    async def erased(ctx: Any, scope: str, subject_id: Any, *, dry_run: bool, pending: Any = None,
                     **_: Any) -> dict[str, int]:  # fmt: skip
        assert pending is not None, "the agency erase defers its document deletes"
        pending.append("documents/d")
        return {"traveler": 2}

    for erase_fn, canary_opens, code in ((held, False, "legal_hold"), (erased, True, "verify_failed")):
        store, conn = setup(erase_fn, canary_opens)
        live = offboarding.build_handler(keys=Keys(), store=store, dry_run=False)  # type: ignore[arg-type]
        with pytest.raises(PermanentError, match=code):
            await live(object(), job)  # type: ignore[arg-type]
        assert len(store.objects) == 3, code
        assert conn.sql("SET status = 'active'"), "refused: the agency is given back with its files"
    store, conn = setup(erased, False)
    live = offboarding.build_handler(keys=Keys(), store=store, dry_run=False)  # type: ignore[arg-type]
    assert (await live(object(), job))["status"] == "erased"  # type: ignore[arg-type]
    assert store.objects == {}


SEALED_OBJECTS = {("document", "content"), ("export_job", "object"), ("erasure_request", "export"),
                  ("erasure_request", "verify_canary"), ("oauth_state", "state")}  # fmt: skip
SEALED_OBJECTS.add(("oauth_state", "calendar_state"))  # objects, not columns: bucket, canary, browser state


def test_every_sealed_column_opens_under_the_name_its_writer_used() -> None:
    """S260 (after AA-955): the e-sign writer seals ``signature_event.envelope_enc`` as ``envelope``; the export must
    open it under that AAD name, or every agency export with a signed envelope fails. Every literal writer in app/
    either seals a ``*_enc`` column under its own name or is mapped in ``T.COLUMN_AAD`` (or seals an object)."""
    app = Path(__file__).resolve().parents[2] / "app"
    writer = re.compile(r"\.encrypt(?:_bytes)?\(\s*\"(\w+)\",\s*\"(\w+)\"")
    found = {m.groups() for f in app.rglob("*.py") for m in writer.finditer(f.read_text(encoding="utf-8"))}
    assert ("signature_event", "envelope") in found and ("traveler", "display_name_enc") in found
    mapped = {(t, aad) for (t, _), aad in T.COLUMN_AAD.items()}
    odd = {(t, c) for t, c in found if not c.endswith("_enc")} - mapped - SEALED_OBJECTS
    assert odd == set(), f"sealed under a name that is not its column: map it in tables.COLUMN_AAD: {odd}"
    assert T.Table("signature_event", ("event_id",), ()).aad_column("envelope_enc") == "envelope"
    assert T.Table("traveler", ("traveler_id",), ()).aad_column("email_enc") == "email_enc"


def _constants(tree: ast.Module) -> dict[str, Any]:
    """The module-level string constants of a module, and the names it imports (resolved by importing them)."""
    found: dict[str, Any] = {}
    for node in tree.body:
        if (
            isinstance(node, ast.Assign)
            and len(node.targets) == 1
            and isinstance(node.targets[0], ast.Name)
            and isinstance(node.value, ast.Constant)
        ):
            found[node.targets[0].id] = node.value.value
        elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
            for alias in node.names:
                value = getattr(importlib.import_module(node.module), alias.name, None)
                if isinstance(value, str):
                    found[alias.asname or alias.name] = value
    return found


UNRESOLVED = object()


def _seal_calls() -> list[tuple[str, str, Any, Any]]:
    """Every vault seal in app/ (``.encrypt`` / ``.encrypt_bytes`` with the four positional arguments table, column,
    row id, value): (where, table, column or UNRESOLVED, purpose or UNRESOLVED; no ``purpose=`` = ``vault``)."""
    app = Path(__file__).resolve().parents[2] / "app"
    out: list[tuple[str, str, Any, Any]] = []
    for path in sorted(app.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        consts = _constants(tree)

        def value(node: ast.expr | None, consts: dict[str, Any] = consts) -> Any:
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                return node.value
            if isinstance(node, ast.Name) and isinstance(consts.get(node.id), str):
                return consts[node.id]
            return UNRESOLVED

        for node in ast.walk(tree):
            if not (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr in ("encrypt", "encrypt_bytes")
                and len(node.args) >= 4  # the AES-GCM primitives take (nonce, data, aad): not a vault seal
            ):
                continue
            table = value(node.args[0])
            assert table is not UNRESOLVED, f"{path.name}:{node.lineno}: seal a column under a literal table name"
            purpose_kw = next((k.value for k in node.keywords if k.arg == "purpose"), None)
            purpose = "vault" if purpose_kw is None else value(purpose_kw)
            out.append((f"{path.relative_to(app)}:{node.lineno}", table, value(node.args[1]), purpose))
    return out


def test_every_sealed_column_opens_under_the_purpose_its_writer_used() -> None:
    """S269 (live, AA-969 restore drill): ``message_delivery.variables_enc`` is sealed under the ``mail`` DEK
    (app.messaging.compose, app.workflows.engine) but the export opened it under ``vault``, so every agency export
    with a sent text template failed ``decrypt_denied`` for good (and with it the pilot's nightly backup);
    ``ops_release.payload_enc`` (the ``ops_release`` DEK) had the same hole. Every writer in app/ must seal a column
    under the purpose :meth:`T.Table.purpose` opens it with (``T.MAIL_TABLES`` / ``T.COLUMN_PURPOSES``)."""
    by_aad = {(t, aad): column for (t, column), aad in T.COLUMN_AAD.items()}
    calls = _seal_calls()
    seen = {(t, c, p) for _, t, c, p in calls}
    assert ("message_delivery", "variables_enc", "mail") in seen and (
        "ops_release",
        "payload_enc",
        "ops_release",
    ) in seen
    assert ("traveler", "display_name_enc", "vault") in seen and ("signature_event", "envelope", "docs") in seen
    wrong: list[str] = []
    for where, table, column, purpose in calls:
        if table in T.NEVER_EXPORT_TABLES or (table, column) in SEALED_OBJECTS or column in T.NEVER_EXPORT_COLUMNS:
            continue
        if purpose is UNRESOLVED:
            wrong.append(f"{where}: pass purpose= as a literal or a module constant")
            continue
        # A column chosen at run time (``f"{field}_enc"``): the table's default purpose must hold for it.
        db_column = "__any_enc" if column is UNRESOLVED else by_aad.get((table, column), column)
        opened = T.Table(table, ("id",), ()).purpose(db_column)
        if opened != purpose:
            wrong.append(f"{where}: {table}.{db_column} sealed under {purpose!r}, the export opens it under {opened!r}")
    assert wrong == [], "map the purpose in tables.MAIL_TABLES / COLUMN_PURPOSES:\n" + "\n".join(wrong)
    assert T.Table("message_delivery", ("message_id",), ()).purpose("variables_enc") == "mail"
    assert T.Table("ops_release", ("ops_release_id",), ()).purpose("payload_enc") == "ops_release"
    assert T.Table("ops_release", ("ops_release_id",), ()).purpose("other_enc") == "vault"
