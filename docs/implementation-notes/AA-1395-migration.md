# AA-1395 — crm-105, the owner's switch "AA prices for every member" (migration-only PR)

Root ADR 0025 decision 8 and its Note S308 decision 6 (ADR 0019 d7 kept): every agency member lands on AA's tours and
AA's prices to the agency, with the CRM work of their role above them. Jira PR-38. The code PR keeps its own note, `AA-1395.md` (two files, so the migration PR and the code PR of one
wave never add the same file).

## Decisions

- **The owner's switch is a `crm.tenant_settings` column (crm-105), not a registry setting.** The settings registry
  (`crm.setting_definition` / `crm.setting_value`, crm-064) is written by AA staff only (its guard trigger refuses
  any actor but `platform:<staff sub>`); the agency owner's own switches are `crm.tenant_settings` columns
  (`show_planner_prices`, crm-086, is the same kind of price switch). The switch is not a threshold, so it needs no
  platform setting behind it.
- **crm-105 is a migration-only PR (MIG-4, class contract: an ALTER of an existing table).** The code PR raises
  readiness to crm-105 and reads the column without a fallback. No settings seed here: the switch is a column with its
  default, not a registry setting (the seed of a registry setting would go with the code that reads it).
- **Default on** for every existing agency (tech lead, Note S308 decision 6).

## Changed

- `api/migrations/105_crm_aa_prices_all_members.sql`: `crm.tenant_settings.aa_prices_all_members boolean NOT NULL
  DEFAULT true`.

## Tradeoffs

- A Content-only agency (no CRM agency) has no settings row: its studio viewers read AA prices (the default) and the
  switch is not there to turn it off until the agency has the CRM.

## Should know

- The switch never opens the agency's own margin or commission (`view_margin` stays owner and agent).
