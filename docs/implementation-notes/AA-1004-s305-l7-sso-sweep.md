# AA-1004 S305 lane l7-sso-sweep: Partner tools and e2e run lines use the Identity Center profile

The tech lead's daily acc2 profile is `aa365-sso` (Identity Center, permission set AA-Admin) since S305; the MFA
IAM-user profile `aa365-admin` is the fallback. AA-CIS-Infra lets the Identity Center admin read the e2e mailbox in
the same wave.

## Decisions

- `loadtest/crm_loadtest.py` and `loadtest/get_token.py`: `--profile` defaults to `AA_AWS_PROFILE`, else `aa365-sso`
  (the root tools' order); `--profile` still wins.
- The e2e mailbox helper keeps the ambient credentials (the CI reader role has env credentials; forcing a profile in
  code would break it). Only its comments and the phase-2 run line change.
- `api/app/auth/e2e_staff.py` keeps "MFA admin role" in a comment: still true for the fallback; no backend change.

## Changed

- `loadtest/crm_loadtest.py` (`default_profile()`), `loadtest/get_token.py`, `loadtest/README.md`,
  `e2e/helpers/mailbox.ts`, `e2e/phase2/phase2-helpers.ts`, `e2e/playwright.phase2.config.ts` (comments).
- Test: `api/tests/unit/test_aa969_loadtest_runner.py` (profile default, override, `--profile`).

## Tradeoffs

- None of note: two argparse defaults and comments.

## Should know

- Merge after the Infra PR of the wave is applied for the phase-2 mailbox read; the load test needs no Infra change.
