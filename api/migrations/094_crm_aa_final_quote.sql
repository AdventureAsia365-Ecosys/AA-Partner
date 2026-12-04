-- Migration crm-094: AA-1359 (Jira PR-33 rule R3, pipeline step 3 to 4) — the agency sees and decides AA's final
-- price: once every supplier of an AA hold confirmed and one confirmed at a new net, Booking prices the hold again
-- from the confirmed nets (booking.b2b.v1 1.18, Booking bk-083). A lower price applies at once; a higher one waits
-- until the agency accepts it (or declines it: the hold goes at no charge).
--
-- Owner: AA-Partner (api/migrations/094_crm_aa_final_quote.sql). AA-CIS-Infra db/migrations/crm/ holds the byte
-- copy Migration Apply runs. Key crm-094 (owner main max crm-093 + 1); if the numbers move, renumber: file name, this
-- header, Guard 0 and the registration below, and the tests that name it (git grep '094_' and 'crm-094').
--
-- Why. The hold answer now carries final_quote (status, hash, both totals, line prices) and every change arrives as
-- the feed event hold.final_quote. The CRM keeps what the agency needs to see and decide on the AA line (after the
-- client accepted a proposal, or an AA line the agent added) and on the proposal whose client choice AA holds.
--
-- What:
--   1. crm.booking_line.aa_final jsonb (AA lines only): the hold's final quote as the last hold answer gave it,
--      {status, price_hash, b2b_price, b2b_provisional_price, currency}; NULL = AA never priced the hold again.
--      CHECK booking_line_aa_final_chk: an object with a known status, AA lines only.
--   2. crm.proposal.hold_final_status text (builder versions only): the status of the final quote of the version's
--      hold (applied, awaiting_acceptance, accepted, declined); NULL = none. The builder reads the amounts live.
--      CHECK proposal_hold_final_chk.
--   3. crm.aa_request kinds accept_final and decline_final (the agency's decision on a line's hold, sent by the
--      Booking sync like every AA ask). CHECK aa_request_kind_chk replaced.
--   4. Register crm-094.
--   No backfill: every existing row keeps NULL (no hold was priced again before bk-083).
--
-- Behaviour on apply: none for running code. Nothing writes or reads the columns or kinds until the code PR, which
-- raises readiness to crm-094. crm-014 guard_booking_line lets only a job: / platform: actor change an AA line, so a
-- member never writes aa_final; the table grants of crm_app cover the new columns.
--
-- Class: contract (ALTER TABLE of existing tables, new and replaced CHECKs; no '-- migrate:' directive). MIG-4: a
-- migration-only PR, applied on Dev by Infra Migration Apply once every job table is idle (root ADR 0017a), then the
-- code PR. No new table (no DM-7.1 row); the B2B prices are margin data (b2b_* keys, stripped by the margin serializer
-- for a role without view_margin) and no personal data; erased with the line / proposal (crm.erase_subject unchanged).
--
-- Rollback (a new forward migration, after the code PR is reverted; the old code never reads the columns): DROP the
-- two CHECKs and columns, restore the crm-035 aa_request_kind_chk once no accept_final / decline_final row is left
-- (destructive file).
--
-- Runs as crm_owner (the owner of the tables), one BEGIN … COMMIT block, no role DDL. Re-runnable (ADD COLUMN IF NOT
-- EXISTS, DROP CONSTRAINT IF EXISTS before ADD).

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '1min';

-- ── Guard 0: runs as the owner, after crm-093 ────────────────────────────────────────────────────
DO $$
BEGIN
    IF current_user <> 'crm_owner' THEN
        RAISE EXCEPTION 'crm-094: must run as crm_owner (Migration Apply live-owner switch), runs as %', current_user;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM shared.schema_versions WHERE version = 'crm-093') THEN
        RAISE EXCEPTION 'crm-094: crm-093 lands first';
    END IF;
    IF EXISTS (SELECT 1 FROM shared.schema_versions
                WHERE version = 'crm-094' AND description NOT LIKE 'AA-1359 AA final quote:%') THEN
        RAISE EXCEPTION 'crm-094: the key crm-094 is already held by another migration (not AA-1359): renumber one';
    END IF;
END $$;

-- ── 1. The final quote of an AA line's hold ──────────────────────────────────────────────────────
ALTER TABLE crm.booking_line ADD COLUMN IF NOT EXISTS aa_final jsonb;
COMMENT ON COLUMN crm.booking_line.aa_final IS
    'AA-1359 (crm-094): AA lines only, the final quote of the line''s AA hold as the last hold answer gave it '
    '(booking.b2b.v1 1.18): {status, price_hash, b2b_price, b2b_provisional_price, currency}; status applied, '
    'awaiting_acceptance (the agency accepts or declines), accepted, declined. NULL = AA never priced the hold again.';

ALTER TABLE crm.booking_line DROP CONSTRAINT IF EXISTS booking_line_aa_final_chk;
ALTER TABLE crm.booking_line ADD CONSTRAINT booking_line_aa_final_chk CHECK (
    aa_final IS NULL
    OR (supplier_kind = 'aa'
        AND jsonb_typeof(aa_final) = 'object'
        AND octet_length(aa_final::text) <= 1000
        AND coalesce(aa_final->>'status', '') IN ('applied', 'awaiting_acceptance', 'accepted', 'declined'))
);

-- ── 2. The final quote status of a builder version's hold ────────────────────────────────────────
ALTER TABLE crm.proposal ADD COLUMN IF NOT EXISTS hold_final_status text;
COMMENT ON COLUMN crm.proposal.hold_final_status IS
    'AA-1359 (crm-094): builder versions only, the status of the final quote of the version''s AA hold (booking.b2b.v1 '
    '1.18 hold.final_quote): applied, awaiting_acceptance (the agency decides; the client cannot accept meanwhile), '
    'accepted, declined. NULL = none. The amounts are read live from Booking.';

ALTER TABLE crm.proposal DROP CONSTRAINT IF EXISTS proposal_hold_final_chk;
ALTER TABLE crm.proposal ADD CONSTRAINT proposal_hold_final_chk CHECK (
    hold_final_status IS NULL
    OR (kind = 'builder' AND hold_final_status IN ('applied', 'awaiting_acceptance', 'accepted', 'declined'))
);

-- ── 3. The agency's decision as an AA ask ────────────────────────────────────────────────────────
ALTER TABLE crm.aa_request DROP CONSTRAINT IF EXISTS aa_request_kind_chk;
ALTER TABLE crm.aa_request ADD CONSTRAINT aa_request_kind_chk
    CHECK (kind IN ('quote', 'requote', 'hold', 'confirm', 'release', 'refresh', 'cancel', 'accept_final',
                    'decline_final'));

-- ── Post-check ────────────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'crm' AND table_name = 'booking_line' AND column_name = 'aa_final')
       OR NOT EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_schema = 'crm' AND table_name = 'proposal' AND column_name = 'hold_final_status') THEN
        RAISE EXCEPTION 'crm-094: crm.booking_line.aa_final / crm.proposal.hold_final_status missing';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
                    WHERE conname = 'aa_request_kind_chk' AND conrelid = 'crm.aa_request'::regclass
                      AND pg_get_constraintdef(oid) LIKE '%decline_final%') THEN
        RAISE EXCEPTION 'crm-094: aa_request_kind_chk does not allow decline_final';
    END IF;
END $$;

INSERT INTO shared.schema_versions (version, applied_at, description)
VALUES ('crm-094', now(), 'AA-1359 AA final quote: crm.booking_line.aa_final + crm.proposal.hold_final_status (the final quote of an AA hold from the suppliers'' confirmed nets) + aa_request kinds accept_final / decline_final')
ON CONFLICT (version) DO NOTHING;

COMMIT;
