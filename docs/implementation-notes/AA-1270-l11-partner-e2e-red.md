# AA-1270 (lane l11): AA-Partner "E2E Dev" red since 03/12/2026

The scheduled and post-deploy Playwright run on Dev failed on every run from 03/12 10:04 UTC. The failed logs, the
run artifacts (screenshots) and the CRM API log on Dev (read only) show three separate causes.

| Group | First red | Specs | Cause |
| --- | --- | --- | --- |
| A | 03/12 10:04 UTC (the AA-1358 deploy) | CRM-21b | Test out of date: the client hold now reads `confirming` |
| B | 05/12 08:37 UTC (no deploy at that time) | CRM-08, CRM-15, CRM-18, CRM-19, CRM-21a, CRM-21b | Code: the board answered 500 |
| C | 06/12 05:33 UTC, one run | CRM-19 (500 on the AA product look-up) | The planned RDS reboot, plus a misleading message |

## Decisions

- **Group B is a code bug, not Dev data.** The intake jobs ran (`crm_intake_process ... succeeded: created` in the
  log), but `GET /crm/v1/pipeline` raised `ValueError: object_ids are ids` on every load (270 such errors from
  05/12 08:37 to 06/12 05:51, all from `app/pipeline.py` `board()`). The board names every lead traveller it shows in
  one `list_view` event. It shows up to 50 cards in each of 9 stages, but one `crm.audit_event` row holds at most
  200 ids (`AuditEvent` check and the crm-006 CHECK). The E2E agency keeps the cards of earlier runs, so the board
  crossed 200 named cards on 05/12 and failed from then on. The web shows "The board could not be loaded", so every
  spec that waits for its intake card timed out after 90 s. Any real agency with more than 200 open and closed trips
  on the board would have hit the same 500.
- **Split, don't cut.** `app.audit.id_parts()` splits the ids into parts of at most `MAX_OBJECT_IDS`. Every
  context's `audit()` (six in `app/tenancy.py`, one in `app/cis/studio_audit.py`) now queues one event per part, all
  with the same action, reason, fields and request id. The access record still names every traveller whose name the
  page showed (design §4.4). Cutting the list to 200, as a few job call sites do, would leave names shown but not
  recorded.
- **Group A is the test, not the product.** AA-1358 (contract 1.17) made the client hold ask the suppliers of an
  on-request AA item. The page then offers nothing to press until every supplier says yes: hold box `confirming`, no
  accept form, accept 409 `aa_not_confirmed`. The seed tour's whole-tour component has no AA departure, so on Dev its
  hold always waits on a synthetic supplier that nobody answers during the run. CRM-21b still expected `active`. The
  spec now accepts `active` or `confirming`. For `confirming` it checks that no button and no accept form are shown,
  then sends the unaccepted trip to the trash. `active` still runs the accept path and the Lost clean-up.
- **Group C needs no code fix.** At 05:33:56 to 05:34:03 UTC on 06/12 the CRM API logged `CannotConnectNowError: the
  database system is shutting down` and then `ConnectionRefusedError`: the planned reboot. The Booking partner row is
  fine: every earlier run passed the same look-up and failed later, at the board. The assertion message always
  printed the `aa_partner_not_active` hint, so it pointed at the AA-947 setup. It now prints that hint only for that
  code, and for a 500 with no detail it points at the API log.

## Changed

- `api/app/audit.py`: `id_parts()` and `queue_event()`. One helper serves every context, which also keeps
  `tenancy.py` under its code-health line baseline.
- `api/app/tenancy.py`, `api/app/cis/studio_audit.py`: every `audit()` returns `queue_event(self.audit_events, ...)`.
  The parts are queued and the first one is returned.
- `e2e/tests/client-proposal.spec.ts` (CRM-21b steps 8 and 9), `e2e/tests/aa-lines.spec.ts` (the look-up message).
- `CONTEXT.md`: one sentence on multi-part list views.

## Tradeoffs

- With more than 200 ids, one page load now writes several `list_view` rows instead of one. The integration test
  "a board page load writes exactly one list_view" still holds for a board within 200 names. Readers of the audit log
  group the rows by request id.
- With an AA item on Dev, CRM-21b no longer reaches the client accept: the run cannot answer as a supplier from the
  Partner workflow, which has no Booking staff identity. Accept without an AA item stays covered by CRM-18. The
  confirmed path is covered on PostgreSQL with a fake Booking (`test_client_proposal_aa_confirm_api.py`) and by the
  root B2B pipeline rehearsal.

## Should know

- No migration, no setting, no new threshold: `MAX_OBJECT_IDS` mirrors an existing table CHECK.
- Guard: `tests/unit/test_aa1270_audit_id_parts.py` fails when an `audit()` that takes `object_ids` does not
  go through `queue_event` (or `id_parts`).
- Once deployed, the next E2E Dev run should be green. The proposal holds that CRM-21b leaves in `confirming` expire
  on Booking's own clock. Their synthetic supplier requests stay on the Booking desk as test data, which the desk's
  test data switch hides.
