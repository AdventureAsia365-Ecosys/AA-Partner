-- migrate: expand
-- Migration crm-103: AA-1399 — an authenticator reset by the agency owner or AA support ends every CRM session of the
-- person, not only their Cognito refresh tokens.
--
-- Owner: AA-Partner (api/migrations/103_crm_session_revocation.sql). AA-CIS-Infra db/migrations/crm/ holds the byte
-- copy Migration Apply runs. Key crm-103: crm-100 and crm-101 (the accounting retention migration PR) and crm-102 (the
-- accounting years setting, shipped with its reader) come first in the same wave; if main moves, renumber: file name,
-- this header, the registration below, app/db.py REQUIRED_SCHEMA_VERSIONS and the tests that name it (git grep '103_'
-- and 'crm-103').
--
-- Why: the CRM API checks Cognito access tokens locally (signature, issuer, client, expiry). After a reset the API
-- also calls AdminUserGlobalSignOut, but an access token already issued stays valid until it expires (30 minutes),
-- an older browser was seen renewing through its refresh token, and the managed-login session cookie answers a plain
-- sign-in silently (S310 live check). So the CRM keeps its own "sessions revoked at" per person and refuses a token
-- whose sign-in (auth_time) is older (401 session_revoked); the web then clears its cookies and sends the browser to
-- a full sign-in (prompt=login: password and the new authenticator).
--
-- What:
--   1. crm.session_revocation (platform table: keyed by the person, not by an agency, because one partner-pool account
--      can belong to several agencies and a reset ends every session of it): one row per (cognito_iss, cognito_sub),
--      revoked_at (the latest revocation; an older one is replaced), reason (authenticator_reset), created_by (the
--      actor of the write, member:<id> or platform:<staff sub>), updated_at. Written inside the agency context of the
--      reset (tenant_tx / platform_tx, as crm_app); read by tenant_tx() and the memberships lookup on every
--      agency request (primary key lookup). Ids, a code and times only: no personal data beyond the pseudonymous
--      Cognito subject crm.member already holds, no tenant column, no RLS (like crm.fx_rate_platform: nothing in it
--      belongs to one agency), crm_app keeps the default DML of crm-001. Every column carries a COMMENT; the person key
--      (cognito_iss, cognito_sub) is the primary key, so it stays untagged like crm.member's (iss, sub) and the
--      AA-963 index check lists it as a pseudonymous key (DM-6.1 online_id tagging of indexed (iss, sub) pairs is the
--      follow-up the AA-963 review named for crm.member).
--   2. Register crm-103.
--
-- Retention (DM-7.1, root data standards Part B §7, the row added with this key): kept, one row per person, replaced
-- by the next revocation. A row older than the partner-web refresh-token lifetime (168 h) refuses nothing any more:
-- every token signed in before it has expired by then.
--
-- Class: expand (root ADR 0017 d3): one new table with its constraints, trigger and comments; no change to an
-- existing object, no DO block. Not re-runnable by itself (plain CREATE TRIGGER); DB Migrate never applies a
-- registered key again and the test conftest skips it. Ships with the code that reads it (root ADR 0017: an expand
-- file is auto-applied by Migration Apply after its copy); the same PR raises readiness to crm-103, so Deploy Dev
-- waits until it is registered.
--
-- Rollback (a forward crm- file, after the code that reads it is reverted): DROP TABLE crm.session_revocation.
--
-- Runs as crm_owner (Migration Apply switch), one BEGIN … COMMIT block, no role DDL.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS crm.session_revocation (
    cognito_iss TEXT NOT NULL,
    cognito_sub TEXT NOT NULL,
    revoked_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    reason      TEXT NOT NULL,
    created_by  TEXT NOT NULL DEFAULT COALESCE(NULLIF(current_setting('app.actor', true), ''), current_user::text),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT session_revocation_pkey PRIMARY KEY (cognito_iss, cognito_sub),
    CONSTRAINT session_revocation_iss_chk CHECK (cognito_iss ~ '^https://[^/]+/[^/]+$'),
    CONSTRAINT session_revocation_sub_chk CHECK (length(cognito_sub) BETWEEN 1 AND 128),
    CONSTRAINT session_revocation_reason_chk CHECK (reason IN ('authenticator_reset')),
    CONSTRAINT session_revocation_actor_chk CHECK (length(created_by) BETWEEN 1 AND 120)
);
CREATE TRIGGER session_revocation_set_updated_at
    BEFORE UPDATE ON crm.session_revocation
    FOR EACH ROW EXECUTE FUNCTION crm.set_updated_at();
COMMENT ON TABLE crm.session_revocation IS 'AA-1399 (crm-103): when every CRM session of one partner-pool person was last ended (an authenticator reset by the agency owner or AA support). tenant_tx() and the memberships lookup refuse an access token whose auth_time is before revoked_at (401 session_revoked). Platform table keyed by the person (one account, several agencies): no tenant column, no RLS, ids and times only. One row per person, replaced by the next revocation; inert after the refresh-token lifetime (168 h).';
COMMENT ON COLUMN crm.session_revocation.cognito_iss IS 'issuer of the person''s access token (the partner pool URL, the same for every person)';
COMMENT ON COLUMN crm.session_revocation.cognito_sub IS 'the token''s sub: a pseudonymous id, no personal data by itself (the key crm.member holds)';
COMMENT ON COLUMN crm.session_revocation.revoked_at IS 'the latest revocation: a token signed in (auth_time) before it is refused';
COMMENT ON COLUMN crm.session_revocation.reason IS 'authenticator_reset (the owner or AA support reset the authenticator app)';
COMMENT ON COLUMN crm.session_revocation.created_by IS 'the actor of the latest revocation: member:<id> (the owner) or platform:<staff sub> (AA support)';
COMMENT ON COLUMN crm.session_revocation.updated_at IS 'when the row was last replaced (crm.set_updated_at)';

INSERT INTO shared.schema_versions (version, applied_at, description)
VALUES ('crm-103', now(), 'AA-1399: crm.session_revocation (per person: revoked_at, reason authenticator_reset); tenant_tx and the memberships lookup refuse a token signed in before it (401 session_revoked); platform table, no tenant column')
ON CONFLICT (version) DO NOTHING;

COMMIT;
