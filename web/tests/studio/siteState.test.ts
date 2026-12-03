// AA-1372: My Tours' site state and approve / reject rules (lib/studio/siteState.ts). Run: npm test (from web/).
import { test } from "vitest";
import assert from "node:assert/strict";
import {
  SITE_BADGE,
  canDecide,
  decisionErrorCode,
  siteActions,
  siteExplainKey,
  siteStateOf,
  waitingCount,
  type SiteFields,
} from "@/lib/studio/siteState";
import { SITE_STATE_MESSAGES } from "@/app/(studio)/portal/_components/siteState.messages";
import { ERROR_MESSAGES } from "@/app/(studio)/portal/_components/errors.messages";

const waiting: SiteFields = { site_state: "waiting_approval", site_reason: null };
const live: SiteFields = { site_state: "live", site_reason: null };
const rejected: SiteFields = { site_state: "not_shown", site_reason: "rejected" };

test("the state is read from CIS, never guessed; unknown values are no state", () => {
  assert.equal(siteStateOf(waiting), "waiting_approval");
  assert.equal(siteStateOf({}), null);
  assert.equal(siteStateOf({ site_state: null }), null);
  assert.equal(siteStateOf({ site_state: "published" as never }), null);
});

test("badge vocabulary: live green, waiting amber, not shown grey", () => {
  assert.deepEqual(SITE_BADGE, { live: "approved", waiting_approval: "pending", not_shown: "dismissed" });
});

test("only the owner and editors decide; a viewer and an unknown role never see the buttons", () => {
  assert.equal(canDecide("owner"), true);
  assert.equal(canDecide("editor"), true);
  for (const role of ["viewer", "something", null, undefined]) {
    assert.equal(canDecide(role), false);
    assert.deepEqual(siteActions(waiting, role), { show: false, reject: false });
  }
});

test("Show on my site for a waiting or a rejected version; Reject for a waiting or a live one", () => {
  assert.deepEqual(siteActions(waiting, "editor"), { show: true, reject: true });
  assert.deepEqual(siteActions(live, "owner"), { show: false, reject: true });
  assert.deepEqual(siteActions(rejected, "owner"), { show: true, reject: false });
  for (const reason of ["no_site", "tour_not_live", "replaced", "not_ready"] as const) {
    assert.deepEqual(siteActions({ site_state: "not_shown", site_reason: reason }, "owner"), { show: false, reject: false });
  }
  assert.deepEqual(siteActions({}, "owner"), { show: false, reject: false }, "no state from CIS: no decision");
});

test("a refused decision maps to a sentence key: 403 role, 409 not ready, else not saved", () => {
  assert.equal(decisionErrorCode(403), "decisionForbidden");
  assert.equal(decisionErrorCode(409), "versionNotReady");
  assert.equal(decisionErrorCode(500), "decisionFailed");
  for (const code of ["decisionForbidden", "versionNotReady", "decisionFailed"] as const) {
    assert.ok(code in ERROR_MESSAGES.en && code in ERROR_MESSAGES.vi);
  }
});

test("every state and reason has its explanation in both languages", () => {
  const keys = [
    siteExplainKey(live), siteExplainKey(waiting), siteExplainKey(rejected),
    ...(["no_site", "tour_not_live", "replaced", "not_ready"] as const).map((r) =>
      siteExplainKey({ site_state: "not_shown", site_reason: r })),
    siteExplainKey({ site_state: "not_shown" }),
  ];
  assert.deepEqual(keys, ["explainLive", "explainWaiting", "explainRejected", "explainNoSite", "explainTourNotLive",
    "explainReplaced", "explainNotReady", "explainNotReady"]);
  assert.equal(siteExplainKey({}), null);
  for (const k of keys) assert.ok(k && SITE_STATE_MESSAGES.en[k] && SITE_STATE_MESSAGES.vi[k]);
});

test("the dashboard counts the tours waiting for approval", () => {
  assert.equal(waitingCount([waiting, live, rejected, waiting, {}]), 2);
  assert.equal(waitingCount([]), 0);
});

test("decision texts state TripPlanner's 30-minute refresh and never name a QA verdict", () => {
  // The public site caches catalogue reads for up to 30 minutes: no text may promise an instant change.
  for (const key of ["shownToast", "rejectedToast", "confirmShowBody"] as const) {
    assert.match(SITE_STATE_MESSAGES.en[key], /within 30 minutes/);
    assert.match(SITE_STATE_MESSAGES.vi[key], /trong vòng 30 phút/);
  }
  // A held version reads "not ready" like one still being written: the tenant never learns why (QA stays internal).
  for (const text of [SITE_STATE_MESSAGES.en.explainNotReady, ERROR_MESSAGES.en.versionNotReady]) {
    assert.doesNotMatch(text, /\b(QA|review|held|score|quality)\b/i);
  }
});
