# AA-1054 follow-up (S298, lane l3) — the CRM API reads the CIS pilot fence

Root ADR 0006a A15 (S297) put one switch, `cis.platform.pilot_e2e_fence`, in CIS and made CIS and Booking refuse every
Dev-only E2E staff identity while it is on; it said "Not yet: the CRM API (A10c) does not read the fence".

## Decisions

- **Read over HTTP** (`catalog.http.v1` 1.6, `GET /catalog/v1/pilot-fence`, the CIS PR of this lane): the CRM holds no
  grant on any CIS schema (root ADR 0010 decision 4), so not Booking's `catalog.v_pilot_fence_v1`. Same M2M client and
  scope as the AA tour cache and the enabled currencies (`app/catalog/currencies.py` precedent).
- **Who**: a WORKFORCE token whose `email` claim is on the E2E mailbox domain, any local part (A10b, A10c, A10d,
  A10h, a future address, a look-alike), the CIS rule. Partner-pool tokens are outside: the E2E agency members belong to
  synthetic agencies, which the pilot agency never is.
- **Fail closed**: `unknown` from CIS, CIS unreadable, an answer outside the contract, or no CIS client outside
  `test` / `local` -> 403 `e2e_pilot_fence_unknown`; `on` -> 403 `e2e_pilot_fence` (the strings CIS and Booking use).
  A confirmed `off` is kept only for its `cache_s`; a failed read is retried after 30 s (`RETRY_S`, the CIS reader's
  default window, a technical constant like `app.catalog.currencies.RETRY_S`).
- **Order in the guard**: right after the Dev-only lock (`_e2e_identities`), so outside dev the answer stays
  `e2e_read_only` and the fence is never read there; before the MFA exemption and the E2E flags.
- **No new setting**: the cache window is the CIS key's own `cache_s` (edited on CIS Platform › Settings).

## Changed

- `api/app/auth/pilot_fence.py` (new), `api/app/catalog/client.py` (`get_pilot_fence`), `api/app/auth/route_guard.py`
  (the check), `api/app/main.py` (`app.state.pilot_fence`), `CONTEXT.md`.
- Tests: `api/tests/unit/test_s298_pilot_fence.py` (who counts, the client and its contract checks, the cache and its
  retry, an app without a reader, the guard on STAFF and OPS for on / off / unknown / down / no client, real staff never
  read it, the Dev-only lock first, the lifespan wiring); `tests/aa_fakes.py` (`FakeCis.pilot_fence`,
  `pilot_fence_off()`), and the three hand-built E2E probe apps now say the fence is off.
- `api/tests/unit/test_s298_no_issue_ids_in_setting_text.py`: the S298 guard that no CRM setting label, description or
  guide names an issue id (none does today; the CIS PR of this lane fixes CIS's).

## Tradeoffs

- One CIS call per `cache_s` per task, and only when an E2E identity calls: no load on real traffic, no CIS
  dependency for real staff.
- A CIS outage locks the E2E suites out of the CRM (fail closed), as in CIS and Booking.

## Should know

- Ship after the CIS PR is deployed: before it, CIS answers 404 and every CRM E2E staff request gets
  `e2e_pilot_fence_unknown`.
- Live check: with the switch off, an A10c sign-in on Dev reaches `/crm/staff/v1`; `crm_pilot_fence_state state=off` is
  logged once per task.
