---
id: OPS-02-crm-mobile-phase0
title: "CRM mobile Phase 0 findings: phone flows, baselines and the iOS sign-in spike"
description: What the phone measurement of the agency web found on Dev (taps, scroll depth, timings, layout breaks at 390 and 412 px), the Phase 0 baselines, how the installed iOS web app is expected to handle Cognito sign-in and how to prove it on a device, and the go / no-go for Phase 1.
type: report
status: draft
owner: nghiep
audience: [engineer, agent]
applies_to: [aa-crm-web]
last_reviewed: 2026-12-07
review_every_days: 90
related: [ARCH-06-partner]
---

# CRM mobile Phase 0 findings

Phase 0 of the "web first" mobile plan (root advisory `docs/audits/2026-12-05-S305-mobile-app-advisory/`, §4.2 item 1,
§4.4 Auth, §7). Measured on Dev on 2026-12-07 with `e2e/playwright.mobile.config.ts` (see "How it was measured").
Dev holds synthetic agencies only: the numbers describe the product's screens and Dev's speed, not how real agents
work.

## Verdict for Phase 1

**Go for Phase 1 on Android and for the phone fixes below; the iOS part of Phase 1 waits for one device check.**

- The three phone flows work at 390 px and 412 px with no page-level sideways scrolling, and taps answer in well under
  100 ms. One real layout break was found (the bell panel ran off the screen) and is fixed in this change.
- The biggest phone problem is depth, not speed: from a bell item, the e-mail composer of the trip is **7.6 to 14.6
  screen heights** down the trip page, and Tasks is **3 taps** away behind the menu and a closed sidebar group.
  Phase 1 should deep-link alerts to the place where the person acts.
- The installed iOS web app could not be tested by an agent (it needs a real iPhone). The code for the check is in
  place behind the preview switch, with log lines that prove the outcome. If the check fails, the fallback named in the
  issue (system browser, then deep-link back) does not exist for iOS home-screen web apps, so the plan must be redone
  before the iOS part of Phase 1 (the issue's own rule).

## How it was measured

- `e2e/mobile/phone-flows.spec.ts`, two profiles: **iPhone 13** (390 x 664 CSS px, touch, DPR 3, iPhone user agent;
  rendered by Chromium because WebKit does not run on the measuring machine) and **Pixel 7** (412 x 839, Chromium).
  No CPU or network throttling: real phones are slower to run scripts than this desktop CPU.
- Signed in through Cognito managed login with the synthetic e2e users (agent of "Sen Vang", agent of "Southern
  Cross", agent of the pilot rehearsal agency, owner of "Sen Vang"). The task flow tapped Done once on one task and
  reopened it; nothing was sent to a client. The AI draft is off in every synthetic agency, so the drawer and its notice
  were not opened (re-run with `MOBILE_AI_DRAFT=1` once an administrator turns AI on for one synthetic agency).
- Per step: taps from the flow's start; scroll depth to the target (screen heights); TTFB, FCP, LCP, CLS, the longest
  interaction (Event Timing, the INP proxy), the script's own tap-to-ready time; and a layout audit: elements off the
  screen, tap targets under 24 / 44 / 48 px (WCAG 2.2 AA / Apple / Material), text fields under 16 px (iOS zooms the
  page when one is focused), tall fixed layers. Output: `e2e/results/mobile/<run>/` (gitignored), one screenshot per
  step.

## Results (agent of Sen Vang, the agency with bell items and tasks)

| Flow | Step | iPhone 13 taps | Pixel 7 taps | Scroll to target (iPhone / Pixel) | Tap to ready (iPhone / Pixel) |
|---|---|---|---|---|---|
| Bell | open the bell | 1 | 1 | on screen | 60 ms / 65 ms |
| Bell | open the trip from the first item | 2 | 2 | e-mail composer 9.3 / 7.6 screens down | 1.9 s / 1.9 s |
| Reply | AI draft panel on the trip | 2 | 2 | 4.4 / 3.3 screens down | - |
| Reply | focus the e-mail composer | 3 | 3 | (scrolled) | - |
| Reply | to sent: paste, Send | 5 | 5 | - | not sent |
| Task | menu, the "CRM" group, Tasks | 3 | 3 | first Done button on screen | 0.9 s / 0.9 s |
| Task | Done | 4 | 4 | - | 4.5 s / 1.2 s (refresh of the list) |
| Sign-in | managed login: e-mail, Next, password, Sign in, code, Verify | 6 | 6 | - | - |

Pilot rehearsal agency (iPhone): the same tap counts; the composer was **14.6 screens** down a longer trip page.

Timings (first load of each page, from the measuring machine to Dev):

| Page | iPhone 13 TTFB / LCP | Pixel 7 TTFB / LCP |
|---|---|---|
| Managed login (Cognito) | 2.7 s / 2.9 s | 1.9 s / 2.1 s |
| Home right after sign-in | 2.2 s / 3.3 s | 1.5 s / 1.8 s |
| Home, signed in | 0.6-2.2 s / 0.7-2.5 s across runs | 0.6-1.3 s / 0.7-1.3 s |
| Tasks | 0.8-1.1 s / 0.9-1.2 s | 0.7 s / 0.8 s |

CLS stayed at or under 0.073 on every step (good is under 0.1). The longest interaction was 32 ms everywhere; headless
Chromium rounds Event Timing to frames, so treat it only as "no slow tap", not as a real-phone INP. One slow home load
(TTFB 6.8 s) showed a lost tap: the bell was tapped before the page was hydrated and did nothing; the script tapped
again. Real people do the same, which is one more reason to keep first loads light.

## Phase 0 questions

### 1. "My trip" counters (installed, opened standalone, offline view)

Not in this stage: the traveller page already registers its service worker and install state (AA-954), but the
PII-free counters need an API counter and a small table or metric; they belong with the Phase 1 data work.

### 2. 390 px review of the three flows: the fix list

Fixed here:

1. **The bell panel left the screen.** Right-aligned under the bell, which is not the right-most button (theme and
   sign-out are), the panel ran **57 px** (iPhone) and **35 px** (Pixel) off the left edge, cutting the start of every
   line and "Mark all as seen". On a narrow screen it is now fixed to the screen with 16 px margins
   (`lib/bell.ts` `bellPanelPlacement`, tests `aa1386*`).

For Phase 1 (listed, not done here):

2. **Alerts must land where the person acts.** A bell or push item for a client message should open the trip at the
   messages panel (an anchor or a "Reply" view), not the top of a 8-15 screen page; the AI draft panel is 3-5 screens
   down. Same for "hold expiring" (the hold row) and tasks (the task line).
3. **Tasks is 3 taps away.** Menu, then the closed "CRM" group, then Tasks. A phone bottom bar or a Tasks shortcut on
   Home would make it 1 tap (kit core: a CIS kit change, then kit-sync).
4. **Text fields under 16 px zoom the page on iPhone.** The e-mail composer's Subject and Message (13 px), the trip's
   "Waiting on" select (13 px), and Cognito's managed login e-mail field (14 px) zoom when focused. Kit core inputs
   should use 16 px on coarse pointers (CIS kit change); the managed login font is a Cognito branding setting (Infra).
5. **Small tap targets** (under 24 px tall): "Back to the board" (20 px), the trip links on task lines (18 px), "Mark
   all as seen" (18 px), the footer "Terms of use" (17 px). Under Apple's 44 pt: most controls (about 9 in 10 on each
   screen), which is the kit's desktop density; a coarse-pointer size step in the kit would fix all at once.
6. **The search box shows "Ctrl K"** on a phone, where there is no keyboard shortcut. Hide the hint on coarse pointers.
7. **Taps before hydration are lost** on a slow first load. Keep the shell's first load light, or render the bell as a
   link to a bell page that works without JavaScript.

### 3. Baselines

| Baseline | Value | Source | Note |
|---|---|---|---|
| First reply, median | **4.4 min** (last 90 days) | `GET /crm/v1/reports/summary` (owner, Sen Vang) | synthetic E2E traffic, not agent behaviour; the pilot agency's own value is the real baseline |
| Conversations unanswered for 24 h | **9** | same report, `team.unanswered_24h` | same caveat |
| Quiet leads | 0 | same report | |
| Holds that expired with no action | **not measured** | no product route counts them | needs a count per agency in `crm.ops.v1` (or a read-only DB Migrate `run-script`); Phase 1 |
| Reminder e-mail open rate | **not measurable today** | the CRM's mail has no open tracking | adding it means a tracking pixel or SES open events, a privacy decision; propose to skip and use push open rate instead |

The script reads these numbers again on every run (`baselines.json`), so the pilot agency's values can be taken on its
first week.

### 4. iOS installed web app sign-in (spike)

What is built (behind the preview switch `home.installable-app`, off by default): the manifest `/app.webmanifest`
(`display: standalone`, `scope: /`, start URL `/home?launch=app`), the iPhone tags, and log lines that follow a sign-in
that starts from the installed app (`launch: "app"`). See "Installable agency app" in
[`docs/context/support-access-and-hosts.md`](../context/support-access-and-hosts.md) (a detail page of CONTEXT.md).

What iOS is expected to do, from WebKit's documented behaviour and developer reports (not yet proven on a device):

- A home-screen web app has **its own cookie store**, separate from Safari
  ([WebKit bug 181849](https://bugs.webkit.org/show_bug.cgi?id=181849)). So the first launch is always signed out,
  even when Safari is signed in. That is fine: the start URL goes through the normal sign-in.
- The sign-in redirects leave the app's scope (`/auth/sign-in` -> the Cognito managed login host). Since iOS 12.2 such
  a redirect stays inside the standalone window (shown with a small browser bar) and the redirect back to
  `/auth/callback` returns to the app; before 12.2 it opened Safari and the session ended up there
  ([Apple developer forums](https://developer.apple.com/forums/thread/100407),
  [Auth0 community](https://community.auth0.com/t/universal-login-broken-on-homescreen-app-in-ios-12-2/25787)).
  Reports up to 2026 still describe cookie losses in OAuth flows in standalone mode, so it must be checked.
- MFA: the authenticator code means switching to another app and back. iOS may reload a standalone app it evicted from
  memory; the reload starts at the start URL, which starts a fresh sign-in (no broken state, one more round).

How to prove it (tech lead, one iPhone on iOS 16.4 or later, about 10 minutes):

1. An AA administrator turns on `crm.release.preview` for one synthetic agency (CIS Platform > Settings, CRM tab).
2. Sign in to that agency in Safari on the iPhone, open Home, tap Share, then Add to Home Screen.
3. Open the new icon. It must open full screen at the managed login. Sign in (password, code from the authenticator).
4. Expected: the CRM home opens inside the installed app, and opening it again later does not ask to sign in.
5. Evidence in the CRM web's CloudWatch logs: `crm_web_sign_in_started {launch: "app"}` then
   `crm_web_sign_in_done {launch: "app"}`. A `crm_web_sign_in_failed {code: "tx_missing", launch: "app"}` means the
   callback arrived in another cookie store (the failure mode). `state_mismatch` means a second sign-in started in
   between.

Fallback if it fails: the issue's fallback (sign in through the system browser, then deep-link back) does **not** work
for an iOS home-screen web app: no link can open an installed web app, so the session would stay in Safari. A real
fallback would be a hand-off code (sign in in Safari, show a short one-time code, type it in the installed app), which
is new auth design (risky change, review first). Per the issue, a failed spike with no working fallback means the plan
is redone before Phase 1's iOS part; Android does not depend on it.

### 5. Test push to two phones, and 6. the push ADR draft

Not in this stage: no Web Push code yet (the task said so), and the push test needs the tech lead's two phones. Both
stay open on the issue.

## Re-running

```bash
cd e2e
E2ECRMMOBILE=1 E2ECRMPARTNER=https://<partner host> E2ECRMEMAIL=... E2ECRMPASSWORD=... E2ECRMTOTP=... npx playwright test -c playwright.mobile.config.ts
```

The credentials are the e2e users' Secrets Manager entries (`crm/<env>/e2e-test-crm/<agency>-<role>`), read by the
operator at run time, never written to a file. Options: `MOBILE_WRITE=1`, `MOBILE_AI_DRAFT=1` (one paid gateway call
per device), `MOBILE_WEBKIT=1`, `MOBILE_RUN=<name>`.
