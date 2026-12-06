# AA-1201 — the kit scale rules and axe in the agency app

Slice of AA-1201 (S300 UI/UX audit M1 / M15). The kit core (tokens, the two scale rules, the axe ratchet
`web/app/_kit/core/axe-gate.mjs`) came with the Kit Sync from AA-CIS-App; this slice switches them on in the web.

## Decisions

- **Scale rules on** (`SCALE_RULES` in `web/eslint.config.mjs`) on the CRM and studio page code and `components/**`,
  the scope of the other kit rules; the kit core copy stays out. The uses that existed are frozen in
  `web/eslint-suppressions.json` (`npx eslint --suppress-rule aa-kit/no-raw-font-size --suppress-rule
  aa-kit/no-raw-spacing`); the Partner codemod issue prunes them (CRM, then studio). Page code reads `TYPE` / `TEXT` /
  `SPACE` / `space()` from the kit barrel.
- **`web/scripts/kit-new-rules.mjs`**, ported from AA-CIS-App: CI's "Suppressions do not grow" passes `--new-rules` for
  a rule this change switches on (on at the head, off at the base for every file listing it), so it starts its baseline
  once; every other rule only shrinks. Fails closed. The port reads the app folder from git (`rev-parse
  --show-prefix`), the kit core folder is `app/_kit/core` as in CIS. Not in the kit core: it imports `eslint`.
- **Axe in the visual run**: axe (`@axe-core/playwright` 4.14.1 with `axe-core` 4.14.1 and `playwright-core` 1.59.1,
  exact pins: e2e/ has no lockfile, so the peer is pinned too, S270 lesson) on every page x 1440 / 390 x light / dark
  the run opens, before the viewport grows for the PNG; not on a redirected signed-in page or a self-test plant.
  - Queue run (`pr` job, the public pages + the kit gallery on the in-runner build): "Accessibility gate (axe)"
    `check --strict`, seeded here.
  - Deployed run (`deployed` job, the signed-in CRM and studio pages too): the same gate without `--strict` until the
    signed-in pages are seeded from its artifact (the axe records are uploaded now); the seed change adds `--strict`.
  - Lint's step "Accessibility baseline only shrinks (axe)" runs `axe-gate.mjs shrink` of the base file against the
    head (in Lint, which has no path filter: a baseline-only change touches no web/ file).

## Changed

- `web/eslint.config.mjs`, `web/eslint-suppressions.json`, `web/scripts/kit-new-rules.mjs` (new),
  `web/tests/aa1201ScaleRules.test.ts` (new: the config, a bad and a good page, `newRules`).
- `e2e/visual/axe.ts` (new), `e2e/visual/visual.spec.ts`, `e2e/visual/axe-baseline.json` (new), `e2e/package.json`.
- `scripts/pre-push.sh` (`kit_check`): passes the same `--new-rules` as CI, so the hook does not block what CI accepts
  (no node_modules or a failure = no allowance, fails closed).
- `.github/workflows/ci.yml` (`--new-rules`, the shrink step in Lint), `.github/workflows/visual.yml` (the gate step in
  both jobs, the axe records in both artifacts).

### Baselines (S306)

| Rule | Frozen | |
|---|---|---|
| `aa-kit/no-raw-font-size` | 1,894 | 308 files in all |
| `aa-kit/no-raw-spacing` | 2,477 | |

| Axe pages | Clean | Findings |
|---|---|---|
| 32 (8 public pages + the kit gallery, x 1440 / 390 x light / dark) | 26 | 6 color-contrast |

Seeded from a local run of the queue job's projects (standalone build with the workflow's fake configuration) and
checked again (`check --strict`: 0 new, 0 fixed) on a second run of three pages.

## Tradeoffs

- The signed-in pages are measured only on the deployed host (the e2e studio sign-in exists only there), so they are
  seeded after the first deployed run instead of in this change, like the CIS staff smoke.
- The gate covers the pages a run opens (the changed pages); unchanged pages are not re-checked.

## Should know

- Live step after merge: dispatch the visual workflow on main with `base_url` = the agency host and `pages=all`, download
  `visual-partner-dev-<run>`, `node web/app/_kit/core/axe-gate.mjs update --baseline e2e/visual/axe-baseline.json
  --results <a11y dir>`, commit it and add `--strict` to the deployed job's gate step in the same PR.
- `VISUAL_AXE=0` skips the recording locally.
- No new threshold or setting: the WCAG levels and impacts are the conformance target; the baselines are code-health
  ratchets.
