# AA-1433 — crm-NEXT_crm, the owner's tabs per agency role (migration-only PR)

Owner meeting 17/12/2026, steps 4 and 5 of 12: each agency role sees only the tabs its work needs; the agency owner
(the agency's administrator) sees every tab and sets which tab each other role sees. The code PR keeps its own note,
`AA-1433.md` (two files, so the migration PR and the code PR of one wave never add the same file).

## Decisions

- **The owner's choice is a `crm.tenant_settings` column (`role_tabs jsonb`), not a registry setting.** The settings
  registry (`crm.setting_definition` / `crm.setting_value`) is written by AA staff only; the agency owner's own choices
  are `tenant_settings` columns (`aa_prices_all_members`, crm-105, `price_round_step`). A menu choice, not a threshold.
- **NULL = the standard tabs.** Every existing agency keeps working with no backfill: the platform's standard tabs per
  role (the setting `crm.role_tabs.standard`, seeded by crm-108 in the code PR and read by `app/role_tabs.py`) apply
  until the owner saves a choice; a role missing from the object keeps its
  standard tabs. The CHECK only asks for an object; the API validates the keys (known roles, known tabs, within the
  permission matrix), so the column holds no value the code cannot read.
- **Contract class, migration-only PR (MIG-4).** An ALTER of an existing table plus a CHECK. The number is a
  `NEXT_crm` placeholder that the root `tools/github/mig_number.py` sets at ship; the code PR raises readiness to it.

## Changed

- `api/migrations/NEXT_crm_crm_role_tabs.sql`: `crm.tenant_settings.role_tabs jsonb` (nullable) and
  `tenant_settings_role_tabs_chk` (NULL or a JSON object).
- `docs/context/migrations.md`: this file's row, and the row of crm-108 (the standard tabs setting seed, which ships
  in the code PR with its reader), kept here so the two rows do not collide when both PRs merge.

## Tradeoffs

- No size cap in the CHECK: the API accepts only the known tab keys of two roles, so a stored value is bounded by the
  tab catalogue (a cap would be a new limit that the thresholds rule wants as a setting).

## Should know

- No new table (no DM-7.1 retention row), no personal data, no `crm.erase_subject` change.
