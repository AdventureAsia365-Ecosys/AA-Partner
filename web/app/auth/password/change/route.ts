// POST /auth/password/change { current, next } — Settings > Your password (AA-1276, root ADR 0006f). Same-origin only;
// needs the everyday session with an agency picked (409 agency_needed: the audit row needs the agency) AND a live
// step-up of the same person (lib/passwordStepUp.ts). The web refuses the same password and a common one
// (lib/commonPasswords.ts), then calls Cognito ChangePassword with the step-up access token (lib/passwordChange.ts). A successful change ends the step-up (its refresh token is revoked, the cookie cleared).
// One log line and one agency audit row per attempt that reached a decision: the outcome code only, never a password.
import type { NextRequest } from "next/server";
import { requestConfig, type WebConfig } from "@/lib/config";
import { recordPasswordChange } from "@/lib/crmApi";
import { revoke } from "@/lib/oauth";
import { auditOutcome, changePassword, localRefusal, parseBody, type PasswordChangeResult } from "@/lib/passwordChange";
import { clearedStepUp, readStepUp, type StepUp } from "@/lib/passwordStepUp";
import { json, withCookies } from "@/lib/respond";
import { accessValid, readSession, type Session } from "@/lib/session";
import { refuseForeignWrite } from "@/lib/writeGuard";

export const dynamic = "force-dynamic";

/**
 * One attempt that reached the checks: the local refusals, then Cognito. Logs the outcome and records it in the agency
 * audit (best effort). Null when the body is not two passwords.
 */
async function attempt(cfg: WebConfig, session: Session, stepUp: StepUp, raw: unknown): Promise<PasswordChangeResult | null> {
  const body = parseBody(raw);
  if (!body) return null;
  const result = localRefusal(body) ?? (await changePassword(stepUp.iss, stepUp.at, body));
  console.info(JSON.stringify({ event: "crm_web_password_change", outcome: result.ok ? "changed" : result.detail }));
  // "Same password" changes nothing and is not worth a row; every other decision is recorded.
  const audited = auditOutcome(result);
  if (audited) await recordPasswordChange(cfg, session, audited);
  return result;
}

export async function POST(request: NextRequest) {
  const cfg = requestConfig(request);
  const refused = refuseForeignWrite(cfg, request);
  if (refused) return refused;
  if (!cfg.authConfigured) return json({ detail: "unavailable" }, 503);
  const session = readSession(cfg, request.cookies);
  if (!accessValid(session)) return json({ detail: "sign_in_again" }, 401);
  // Every change leaves an agency audit row, so a session with no agency picked yet cannot change the password here
  // (the Settings page itself is reachable only after the agency chooser).
  if (!session.tid) return json({ detail: "agency_needed" }, 409);
  const stepUp = readStepUp(cfg, request.cookies, session.sub);
  if (!stepUp) return json({ detail: "confirm_again" }, 401);
  const result = await attempt(cfg, session, stepUp, await request.json().catch(() => null));
  if (!result) return json({ detail: "invalid_body" }, 400);
  if (!result.ok) return json({ detail: result.detail }, result.status);
  if (stepUp.rt) await revoke(cfg, stepUp.rt);
  return withCookies(json({ ok: true }), [clearedStepUp(cfg)]);
}
