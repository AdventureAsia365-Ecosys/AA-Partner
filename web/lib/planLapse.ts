// web/lib/planLapse.ts
// AA-1189 D6 — the agency's CRM plan ended. The API answers it on GET /crm/v1/me as `plan_lapse` (app/plan_lapse.py):
//   grace  the plan ended but the grace days (setting crm.plan.lapse_grace_days) still run: every CRM page shows the
//          amber banner (components/plan/PlanGraceBanner.tsx) with the end of the grace period and the renewal message;
//   ended  the grace period is over: every CRM agency route answers 403 crm_not_entitled except the ones in
//          app.plan_lapse.EXEMPT_ROUTES: the session bootstrap (GET /me), the sign-in and password-change records,
//          the data export and data-request log (/data/*), leaving AA Partner (/lifecycle/offboarding*), the add-ons
//          and the add-on request, a client's erasure (POST /travelers/{id}/erasure), and the member's own calendar
//          connections with their disconnect (GET /calendar/connections,
//          POST /calendar/connections/{id}/disconnect). lib/crmContext.ts sends every CRM page to PLAN_ENDED_PATH,
//          which shows "Your CRM plan has ended", the renewal message (setting crm.plan.renew_message, one text per
//          language), for the owner the renewal request, the data export and leaving AA Partner, and for every member
//          their calendar disconnect.
// A route answering 403 crm_not_entitled mid-session (the grace ended while the page was open) is the same state.
// Pure helpers here (tests/planLapse.test.ts).
import type { Lang } from "./i18n";

export const PLAN_ENDED_PATH = "/plan-ended";
export const CRM_NOT_ENTITLED = "crm_not_entitled";

export interface PlanLapse {
  state: "grace" | "ended";
  lapsed_at: string;
  grace_ends_at: string;
  renew_message: { en: string; vi: string };
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The renewal message `{en, vi}` (Vietnamese falls back to English). */
function messageOf(raw: unknown): PlanLapse["renew_message"] {
  const msg = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const en = text(msg.en);
  return { en, vi: text(msg.vi) || en };
}

/** The lapse from /me (null for a live plan, an older API, or anything malformed). */
export function planLapseOf(me: { plan_lapse?: unknown } | null | undefined): PlanLapse | null {
  const raw = me?.plan_lapse;
  if (!raw || typeof raw !== "object") return null;
  const v = raw as Record<string, unknown>;
  if (v.state !== "grace" && v.state !== "ended") return null;
  if (!text(v.lapsed_at) || !text(v.grace_ends_at)) return null;
  return { state: v.state, lapsed_at: text(v.lapsed_at), grace_ends_at: text(v.grace_ends_at), renew_message: messageOf(v.renew_message) };
}

/** The CRM is closed for this agency: /me says ended. */
export function planEnded(me: { plan_lapse?: unknown } | null | undefined): boolean {
  return planLapseOf(me)?.state === "ended";
}

/** A refused API answer that means "the CRM plan ended" (show the plan-ended page, not an error). */
export function isPlanEndedRefusal(status: number, detail: string | null | undefined): boolean {
  return status === 403 && detail === CRM_NOT_ENTITLED;
}

/** The renewal message in the person's language (English when the setting has no text for it). */
export function renewText(lapse: PlanLapse, lang: Lang): string {
  return (lang === "vi" ? lapse.renew_message.vi : lapse.renew_message.en) || lapse.renew_message.en;
}
