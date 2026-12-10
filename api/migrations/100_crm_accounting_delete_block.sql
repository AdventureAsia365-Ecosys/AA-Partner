-- Migration crm-100: AA-1398 — accounting records never leave through the CRM trash. A trip, a booking line or an
-- agency supplier that carries an accounting record is not deletable, and no erase but the agency erase at
-- offboarding deletes one (Vietnamese Accounting Law 88/2015 Art. 13(4), Art. 41(5); Decree 174/2016 Art. 12-15:
-- accounting vouchers are kept 5 or 10 years from the end of the fiscal year; S310 retention review section 6.3).
--
-- Owner: AA-Partner (api/migrations/100_crm_accounting_delete_block.sql). AA-CIS-Infra db/migrations/crm/ holds the
-- byte copy Migration Apply runs (Migration Copy Guard). Key crm-100; if main moves, renumber: file name, this header,
-- Guard 0, the registration below, app/db.py REQUIRED_SCHEMA_VERSIONS (code PR) and the tests that name it
-- (git grep '100_' and 'crm-100').
--
-- Why: crm.trip_delete_blockers (crm-010, never redefined) reads only the crm.trip_commitment ledger: a paid or
-- claimed invoice, a succeeded or refunded payment, a signature, a claimed or received commission, a held or confirmed
-- AA line. A trip with an open, void or expired invoice (a number from the gap-free crm.invoice_sequence), a failed
-- payment or a refund request went to the trash, and the daily crm_lifecycle purge (crm.erase_subject scope trip)
-- would have deleted the invoices, their lines, the payments and the refund requests 7 days later. crm.supplier_bill
-- and crm.supplier_bill_line went by ON DELETE CASCADE with a purged agency supplier or booking line (crm-051), and
-- partner commissions and cancellation charges with their trip (crm-049, crm-056).
--
-- What:
--   1. crm.accounting_delete_blockers(scope, subject) -> text[]: why the erase of one trip, booking line, agency
--      supplier or the agency would take an accounting record with it. Codes (sorted, distinct):
--        has_money          an invoice that is not a draft (it has a number: open, payment_claimed, paid,
--                           paid_unfulfillable, void, expired), any crm.payment row (a payment or a refund entry), an
--                           executed refund request, a cancellation charge with an amount (charged, paid or invoiced);
--        has_commission     a partner commission that is not cancelled (accrued, approved, paid), a supplier commission
--                           claimed or received;
--        has_supplier_bill  a supplier bill (any status), or a supplier bill line on one of the trip's lines / on the
--                           line.
--      Scopes: trip, booking_line (has_supplier_bill, has_commission), agency_supplier (has_supplier_bill), tenant
--      (all three, over the whole agency: the offboarding asks for the accounting export first). A draft invoice holds
--      no number and is not an accounting voucher: it never blocks. SECURITY DEFINER (crm_owner): the margin-role
--      RESTRICTIVE policies on supplier_bill, supplier_bill_line, commission and partner_commission (crm-035,
--      crm-051, crm-056) would hide those rows from an assistant or a job context, so an invoker function would say
--      "deletable" to whoever cannot see the bill. Every read names app.tenant_id explicitly (FORCE RLS applies to
--      crm_owner as well). No tenant context -> invalid_parameter_value (never "nothing blocks"). EXECUTE: crm_app.
--   2. crm.trip_delete_blockers(trip) = the crm-010 ledger codes UNION crm.accounting_delete_blockers('trip', trip).
--      Same signature, invoker rights, same grant. crm.erase_subject (crm-038 text, unchanged) calls it for scope trip
--      (CRM11 delete_blocked, dry run included), so the trash purge keeps such a trip as it keeps a paid one.
--   3. crm.guard_accounting_erase() BEFORE DELETE on crm.invoice, crm.invoice_line, crm.payment,
--      crm.refund_request, crm.cancellation_charge, crm.partner_commission, crm.commission, crm.supplier_bill and
--      crm.supplier_bill_line: inside an erase (app.erasing = 'on', set only by crm.erase_subject and
--      crm.lifecycle_purge_expired for their own transaction) a row that is an accounting record (the rule of item 1,
--      row by row) is refused with SQLSTATE CRM58 accounting_record unless its agency is offboarding (the agency erase
--      at offboarding, after the owner received the export, and the CIS tenant erasure saga, which also moves the
--      agency to offboarding first). This is the database half of the rule for the scopes crm.erase_subject does not
--      ask item 1 about (booking_line, agency_supplier: their cascades), and for any future path. Outside an erase
--      nothing changes: crm_app has no DELETE on these tables but cancellation_charge (its own guard, crm-049), and a
--      sales partner delete onto its commissions is not an erase. SECURITY DEFINER (reads crm.tenant and crm.invoice
--      of OLD.tenant_id explicitly: a foreign-key cascade fires this trigger as the owner without row security,
--      crm-058).
--
-- Behaviour on apply: a trip with a numbered invoice, a payment row, an executed refund, a cancellation charge with an
-- amount, a live partner commission or a supplier bill line is refused at the trash (409, the code API already maps
-- has_money / has_commission; has_supplier_bill comes with the code PR) and kept by the purge (CRM11). A booking line
-- or agency supplier with a supplier bill is kept by a LIVE purge (CRM58, until the code PR counts it as
-- trash_kept_accounting_record before the erase, DRY RUN included). The S310 pre-purge count found 0 accounting records
-- among the items due in the trash on Dev (10/12/2026). Nothing is deleted or rewritten by the file.
--
-- Class: contract (replaces crm.trip_delete_blockers and adds triggers to nine existing tables; no '-- migrate:'
-- directive). MIG-4: this migration-only PR, applied on Dev by Infra Migration Apply once every job table is idle, then
-- the code PR (the readiness raise, the trash pre-check for lines and suppliers, the web). No new table (no DM-7.1
-- row), no personal data, no crm.erase_subject change.
--
-- Rollback (a NEW forward migration): the crm-010 text of crm.trip_delete_blockers; DROP TRIGGER
-- <table>_accounting_guard ON each of the nine tables; DROP FUNCTION crm.guard_accounting_erase(),
-- crm.accounting_delete_blockers(text, uuid).
--
-- Runs as crm_owner (Migration Apply live-owner switch), one BEGIN … COMMIT block, no role DDL. Re-runnable (CREATE OR
-- REPLACE FUNCTION / TRIGGER, ON CONFLICT DO NOTHING).
--
-- SQLSTATE: CRM58 accounting_record (CRM57 was the last key in use, crm-089; CRM59 is the next).

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

-- ── Guard 0: runs as the owner, the money tables exist, the key is free ─────────────────────────
DO $$
BEGIN
    IF current_user <> 'crm_owner' THEN
        RAISE EXCEPTION 'crm-100: must run as crm_owner (Migration Apply live-owner switch), runs as %', current_user;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM shared.schema_versions WHERE version = 'crm-058') THEN
        RAISE EXCEPTION 'crm-100: crm-058 (AA-1085 hold guards of one agency) lands first';
    END IF;
    IF to_regclass('crm.invoice') IS NULL OR to_regclass('crm.invoice_line') IS NULL
       OR to_regclass('crm.payment') IS NULL OR to_regclass('crm.refund_request') IS NULL
       OR to_regclass('crm.cancellation_charge') IS NULL OR to_regclass('crm.partner_commission') IS NULL
       OR to_regclass('crm.commission') IS NULL OR to_regclass('crm.supplier_bill') IS NULL
       OR to_regclass('crm.supplier_bill_line') IS NULL OR to_regclass('crm.trip_commitment') IS NULL
       OR to_regprocedure('crm.trip_delete_blockers(uuid)') IS NULL THEN
        RAISE EXCEPTION 'crm-100: a money table or crm.trip_delete_blockers(uuid) is missing';
    END IF;
    IF EXISTS (SELECT 1 FROM shared.schema_versions
                WHERE version = 'crm-100' AND description NOT LIKE 'CRM accounting delete block:%') THEN
        RAISE EXCEPTION 'crm-100: the key crm-100 is already held by another migration: renumber one';
    END IF;
END $$;

-- ── 1. Why an erase would take an accounting record ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION crm.accounting_delete_blockers(p_scope text, p_subject uuid) RETURNS text[]
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_tenant uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
    v_money boolean := false;
    v_commission boolean := false;
    v_bill boolean := false;
    v_codes text[] := '{}';
BEGIN
    IF v_tenant IS NULL OR p_subject IS NULL THEN
        RAISE EXCEPTION 'crm: accounting_delete_blockers needs app.tenant_id and a subject'
            USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF p_scope = 'trip' THEN
        v_money := EXISTS (SELECT 1 FROM crm.invoice i
                            WHERE i.tenant_id = v_tenant AND i.trip_id = p_subject AND i.status <> 'draft')
                OR EXISTS (SELECT 1 FROM crm.payment p WHERE p.tenant_id = v_tenant AND p.trip_id = p_subject)
                OR EXISTS (SELECT 1 FROM crm.refund_request r
                            WHERE r.tenant_id = v_tenant AND r.trip_id = p_subject AND r.status = 'executed')
                OR EXISTS (SELECT 1 FROM crm.cancellation_charge c
                            WHERE c.tenant_id = v_tenant AND c.trip_id = p_subject
                              AND (c.charge_amount > 0 OR c.paid_amount > 0 OR c.invoiced_amount > 0));
        v_commission := EXISTS (SELECT 1 FROM crm.partner_commission pc
                                 WHERE pc.tenant_id = v_tenant AND pc.trip_id = p_subject
                                   AND pc.status <> 'cancelled')
                     OR EXISTS (SELECT 1 FROM crm.commission cm
                                 WHERE cm.tenant_id = v_tenant AND cm.trip_id = p_subject
                                   AND cm.status IN ('claimed', 'received'));
        v_bill := EXISTS (SELECT 1 FROM crm.supplier_bill_line l
                            JOIN crm.booking_line b
                              ON b.tenant_id = l.tenant_id AND b.booking_line_id = l.booking_line_id
                           WHERE l.tenant_id = v_tenant AND b.trip_id = p_subject);
    ELSIF p_scope = 'booking_line' THEN
        v_commission := EXISTS (SELECT 1 FROM crm.commission cm
                                 WHERE cm.tenant_id = v_tenant AND cm.booking_line_id = p_subject
                                   AND cm.status IN ('claimed', 'received'));
        v_bill := EXISTS (SELECT 1 FROM crm.supplier_bill_line l
                           WHERE l.tenant_id = v_tenant AND l.booking_line_id = p_subject);
    ELSIF p_scope = 'agency_supplier' THEN
        v_bill := EXISTS (SELECT 1 FROM crm.supplier_bill s
                           WHERE s.tenant_id = v_tenant AND s.agency_supplier_id = p_subject);
    ELSIF p_scope = 'tenant' THEN
        IF p_subject <> v_tenant THEN
            RAISE EXCEPTION 'crm: accounting_delete_blockers scope tenant names the agency of app.tenant_id'
                USING ERRCODE = 'invalid_parameter_value';
        END IF;
        v_money := EXISTS (SELECT 1 FROM crm.invoice i WHERE i.tenant_id = v_tenant AND i.status <> 'draft')
                OR EXISTS (SELECT 1 FROM crm.payment p WHERE p.tenant_id = v_tenant)
                OR EXISTS (SELECT 1 FROM crm.refund_request r WHERE r.tenant_id = v_tenant AND r.status = 'executed')
                OR EXISTS (SELECT 1 FROM crm.cancellation_charge c
                            WHERE c.tenant_id = v_tenant
                              AND (c.charge_amount > 0 OR c.paid_amount > 0 OR c.invoiced_amount > 0));
        v_commission := EXISTS (SELECT 1 FROM crm.partner_commission pc
                                 WHERE pc.tenant_id = v_tenant AND pc.status <> 'cancelled')
                     OR EXISTS (SELECT 1 FROM crm.commission cm
                                 WHERE cm.tenant_id = v_tenant AND cm.status IN ('claimed', 'received'));
        v_bill := EXISTS (SELECT 1 FROM crm.supplier_bill s WHERE s.tenant_id = v_tenant);
    ELSE
        RAISE EXCEPTION 'crm: accounting_delete_blockers scope % is unknown', p_scope
            USING ERRCODE = 'invalid_parameter_value';
    END IF;
    -- Sorted codes (the API orders them for display).
    IF v_commission THEN
        v_codes := v_codes || 'has_commission'::text;
    END IF;
    IF v_money THEN
        v_codes := v_codes || 'has_money'::text;
    END IF;
    IF v_bill THEN
        v_codes := v_codes || 'has_supplier_bill'::text;
    END IF;
    RETURN v_codes;
END;
$$;
REVOKE ALL ON FUNCTION crm.accounting_delete_blockers(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm.accounting_delete_blockers(text, uuid) TO crm_app;
COMMENT ON FUNCTION crm.accounting_delete_blockers(text, uuid) IS 'AA-1398 (crm-100, Accounting Law 88/2015 Art. 13(4), 41(5)): why erasing a trip / booking_line / agency_supplier / the tenant (scope) would take an accounting record: has_money (an invoice that is not a draft, any payment row, an executed refund, a cancellation charge with an amount), has_commission (a partner commission not cancelled, a supplier commission claimed or received), has_supplier_bill (a supplier bill, a supplier bill line on the trip''s lines / the line). Empty = no accounting record. SECURITY DEFINER (the margin-role policies would hide bills and commissions), explicit app.tenant_id; no tenant context raises.';

-- ── 2. The trip delete block: the ledger and the accounting records ──────────────────────────────
CREATE OR REPLACE FUNCTION crm.trip_delete_blockers(p_trip uuid) RETURNS text[]
    LANGUAGE sql
    STABLE
    SET search_path = pg_catalog, pg_temp
AS $$
    SELECT coalesce(array_agg(DISTINCT x.code ORDER BY x.code), '{}'::text[])
      FROM (
          SELECT CASE
                     WHEN c.kind = 'invoice' AND c.line_status IN ('payment_claimed', 'paid', 'paid_unfulfillable') THEN 'has_money'
                     WHEN c.kind = 'payment' AND c.line_status IN ('succeeded', 'refunded') THEN 'has_money'
                     WHEN c.kind = 'signature' AND c.line_status = 'signed' THEN 'has_signature'
                     WHEN c.kind = 'commission' AND c.line_status IN ('claimed', 'received') THEN 'has_commission'
                     WHEN c.kind = 'aa_line' AND c.line_status IN ('held', 'confirmed') THEN 'has_aa_line'
                 END AS code
            FROM crm.trip_commitment c
           WHERE c.trip_id = p_trip AND c.deleted_at IS NULL
          UNION ALL
          SELECT a.code FROM unnest(crm.accounting_delete_blockers('trip', p_trip)) AS a (code)
      ) x
     WHERE x.code IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION crm.trip_delete_blockers(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm.trip_delete_blockers(uuid) TO crm_app;
COMMENT ON FUNCTION crm.trip_delete_blockers(uuid) IS 'AA-942 (crm-010, design §3.5, Fix B7) + AA-1398 (crm-100): why a trip cannot be deleted: has_money (paid / claimed invoice, succeeded or refunded payment in the ledger; any invoice with a number, any payment row, an executed refund, a cancellation charge with an amount), has_signature, has_commission (claimed / received; a partner commission not cancelled), has_aa_line (held / confirmed), has_supplier_bill (a supplier bill line on one of its lines). Empty = deletable. Invoker rights; the accounting half is crm.accounting_delete_blockers.';

-- ── 3. No erase but the agency's at offboarding deletes an accounting record ─────────────────────
CREATE OR REPLACE FUNCTION crm.guard_accounting_erase() RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_record boolean := false;
BEGIN
    IF COALESCE(current_setting('app.erasing', true), '') <> 'on' THEN
        RETURN OLD;  -- not an erase: the table's own grants and guards decide
    END IF;
    -- One statement per table: a record field is read only on the branch of its own table.
    IF TG_TABLE_NAME = 'invoice' THEN
        v_record := OLD.status <> 'draft';
    ELSIF TG_TABLE_NAME = 'invoice_line' THEN
        v_record := EXISTS (SELECT 1 FROM crm.invoice i
                             WHERE i.tenant_id = OLD.tenant_id AND i.invoice_id = OLD.invoice_id
                               AND i.status <> 'draft');
    ELSIF TG_TABLE_NAME = 'refund_request' THEN
        v_record := OLD.status = 'executed';
    ELSIF TG_TABLE_NAME = 'cancellation_charge' THEN
        v_record := OLD.charge_amount > 0 OR OLD.paid_amount > 0 OR OLD.invoiced_amount > 0;
    ELSIF TG_TABLE_NAME = 'partner_commission' THEN
        v_record := OLD.status <> 'cancelled';
    ELSIF TG_TABLE_NAME = 'commission' THEN
        v_record := OLD.status IN ('claimed', 'received');
    ELSIF TG_TABLE_NAME IN ('payment', 'supplier_bill', 'supplier_bill_line') THEN
        v_record := true;
    END IF;
    IF v_record AND NOT EXISTS (SELECT 1 FROM crm.tenant t
                                 WHERE t.tenant_id = OLD.tenant_id AND t.status = 'offboarding') THEN
        RAISE EXCEPTION 'crm: accounting_record (an erase would delete a % row; only the agency erase at offboarding does)',
            TG_TABLE_NAME USING ERRCODE = 'CRM58';
    END IF;
    RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION crm.guard_accounting_erase() FROM PUBLIC;
COMMENT ON FUNCTION crm.guard_accounting_erase() IS 'AA-1398 (crm-100, SQLSTATE CRM58 accounting_record): inside an erase (app.erasing = on) a row that is an accounting record (an invoice that is not a draft and its lines, a payment row, an executed refund, a cancellation charge with an amount, a partner commission not cancelled, a supplier commission claimed or received, a supplier bill and its lines) is deleted only when its agency is offboarding. Outside an erase it allows (grants and the tables'' own guards decide). SECURITY DEFINER: reads crm.tenant / crm.invoice of OLD.tenant_id explicitly (a cascade fires it without row security).';

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['invoice', 'invoice_line', 'payment', 'refund_request', 'cancellation_charge',
                             'partner_commission', 'commission', 'supplier_bill', 'supplier_bill_line'] LOOP
        EXECUTE format('CREATE OR REPLACE TRIGGER %I BEFORE DELETE ON crm.%I '
                       'FOR EACH ROW EXECUTE FUNCTION crm.guard_accounting_erase()', t || '_accounting_guard', t);
    END LOOP;
END $$;

-- ── Post-check ────────────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
    IF to_regprocedure('crm.accounting_delete_blockers(text, uuid)') IS NULL
       OR (SELECT count(*) FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'crm' AND tg.tgname LIKE '%\_accounting\_guard' AND NOT tg.tgisinternal) <> 9 THEN
        RAISE EXCEPTION 'crm-100: the accounting delete block is not complete';
    END IF;
END $$;

INSERT INTO shared.schema_versions (version, applied_at, description)
VALUES ('crm-100', now(), 'CRM accounting delete block: accounting records block the trash and every erase but offboarding (AA-1398)')
ON CONFLICT (version) DO NOTHING;

COMMIT;
